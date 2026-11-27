use crate::{db, util, AppState};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;

fn file_row(conn: &Connection, r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let id: String = r.get("id")?;
    let path: String = r.get("path")?;
    Ok(json!({
        "id": id,
        "name": r.get::<_, String>("name")?,
        "path": path,
        "ext": r.get::<_, String>("ext")?,
        "size": r.get::<_, i64>("size")?,
        "notes": r.get::<_, String>("notes")?,
        "last_opened_at": r.get::<_, Option<String>>("last_opened_at")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
        "deleted_at": r.get::<_, Option<String>>("deleted_at")?,
        "exists": Path::new(&path).is_file(),
        "tags": db::record_tags(conn, "file", &id),
    }))
}

fn path_meta(path: &str) -> (String, String, i64) {
    let p = Path::new(path);
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string());
    let ext = p
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let size = std::fs::metadata(p).map(|m| m.len() as i64).unwrap_or(0);
    (name, ext, size)
}

#[tauri::command(async)]
pub fn file_list(state: State<'_, AppState>, q: Option<String>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT * FROM files WHERE deleted_at IS NULL
             ORDER BY last_opened_at IS NULL, last_opened_at DESC, created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| file_row(&conn, r))
        .map_err(|e| e.to_string())?;
    let mut items: Vec<Value> = rows.flatten().collect();
    if let Some(q) = q.filter(|q| !q.trim().is_empty()) {
        let q = q.to_lowercase();
        items.retain(|it| {
            let tags = it["tags"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "))
                .unwrap_or_default();
            it["name"].as_str().unwrap_or("").to_lowercase().contains(&q)
                || it["path"].as_str().unwrap_or("").to_lowercase().contains(&q)
                || it["notes"].as_str().unwrap_or("").to_lowercase().contains(&q)
                || tags.to_lowercase().contains(&q)
        });
    }
    Ok(json!(items))
}

#[derive(serde::Deserialize)]
pub struct FileAddItem {
    pub path: String,
    #[serde(default)]
    pub name: Option<String>,
}

#[tauri::command(async)]
pub fn file_add(state: State<'_, AppState>, items: Vec<FileAddItem>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let now = util::now();
    let mut added: Vec<Value> = vec![];
    for item in items {
        let path = item.path.trim().to_string();
        if path.is_empty() || !Path::new(&path).is_file() {
            continue;
        }
        let dup: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM files WHERE path = ?1 AND deleted_at IS NULL",
                params![path],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if dup > 0 {
            continue;
        }
        let (derived, ext, size) = path_meta(&path);
        let name = item
            .name
            .map(|s| s.trim().chars().take(200).collect::<String>())
            .filter(|s| !s.is_empty())
            .unwrap_or(derived);
        let id = util::new_id();
        conn.execute(
            "INSERT INTO files(id, name, path, ext, size, notes, created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, '', ?6, ?6)",
            params![id, name, path, ext, size, now],
        )
        .map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT * FROM files WHERE id = ?1")
            .map_err(|e| e.to_string())?;
        if let Ok(v) = stmt.query_row(params![id], |r| file_row(&conn, r)) {
            added.push(v);
        }
    }
    Ok(json!(added))
}

#[tauri::command(async)]
pub fn file_update(state: State<'_, AppState>, id: String, payload: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let current: (String, String) = conn
        .query_row(
            "SELECT name, path FROM files WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "文件记录不存在".to_string())?;
    let name = payload
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(current.0);
    let path = payload
        .get("path")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(current.1);
    let notes = payload
        .get("notes")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let notes = notes.unwrap_or_else(|| {
        conn.query_row(
            "SELECT notes FROM files WHERE id = ?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .unwrap_or_default()
    });
    let (_, ext, size) = path_meta(&path);
    conn.execute(
        "UPDATE files SET name = ?2, path = ?3, ext = ?4, size = ?5, notes = ?6, updated_at = ?7
         WHERE id = ?1",
        params![id, name.chars().take(200).collect::<String>(), path, ext, size, notes, util::now()],
    )
    .map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT * FROM files WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    let out = stmt
        .query_row(params![id], |r| file_row(&conn, r))
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[tauri::command(async)]
pub fn file_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE files SET deleted_at = ?2 WHERE id = ?1",
        params![id, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn file_restore(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE files SET deleted_at = NULL WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn file_purge(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM files WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

fn file_path_of(conn: &Connection, id: &str) -> Result<String, String> {
    conn.query_row(
        "SELECT path FROM files WHERE id = ?1 AND deleted_at IS NULL",
        params![id],
        |r| r.get(0),
    )
    .map_err(|_| "文件记录不存在".to_string())
}

#[tauri::command(async)]
pub fn file_open(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let path = file_path_of(&conn, &id)?;
    if !Path::new(&path).is_file() {
        return Err("文件不存在或已被移动，请重新定位".to_string());
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE files SET last_opened_at = ?2 WHERE id = ?1",
        params![id, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn file_reveal(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let path = file_path_of(&conn, &id)?;
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

/// 读取本地文件为 base64，用于前端解析导入（仅在导入流程使用）
#[tauri::command(async)]
pub fn file_read_base64(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    if !p.is_file() {
        return Err("文件不存在".to_string());
    }
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.len() > 30 * 1024 * 1024 {
        return Err("文件超过 30 MB，暂不支持导入".to_string());
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    Ok(B64.encode(bytes))
}
