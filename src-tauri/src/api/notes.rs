use crate::{db, util, AppState};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use tauri::State;

fn derive_title(body: &str) -> String {
    for line in body.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("# ") {
            let rest = rest.trim();
            if !rest.is_empty() {
                return rest.chars().take(200).collect();
            }
        }
        if !t.is_empty() {
            break;
        }
    }
    let first = body
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .unwrap_or("");
    first.chars().take(40).collect()
}

fn row_to_note(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let body: String = r.get("body")?;
    let summary: String = body
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "title": r.get::<_, String>("title")?,
        "body": body,
        "summary": summary,
        "pinned": r.get::<_, i64>("pinned")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
        "deleted_at": r.get::<_, Option<String>>("deleted_at")?,
    }))
}

fn note_tags(conn: &Connection, id: &str) -> Vec<String> {
    db::record_tags(conn, "note", id)
}

#[tauri::command(async)]
pub fn note_list(state: State<'_, AppState>, filter: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let view = filter.get("view").and_then(|v| v.as_str()).unwrap_or("all");
    let mut sql = String::from("SELECT * FROM notes");
    match view {
        "trash" => sql.push_str(" WHERE deleted_at IS NOT NULL"),
        "pinned" => sql.push_str(" WHERE deleted_at IS NULL AND pinned = 1"),
        _ => sql.push_str(" WHERE deleted_at IS NULL"),
    }
    sql.push_str(" ORDER BY pinned DESC, updated_at DESC");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| row_to_note(r))
        .map_err(|e| e.to_string())?;
    let mut notes: Vec<Value> = rows.flatten().collect();
    if let Some(tag) = filter.get("tag").and_then(|v| v.as_str()) {
        if !tag.is_empty() {
            notes.retain(|n| {
                n["id"]
                    .as_str()
                    .map(|id| db::has_tag(&conn, "note", id, tag))
                    .unwrap_or(false)
            });
        }
    }
    for n in notes.iter_mut() {
        let id = n["id"].as_str().unwrap_or("").to_string();
        let tags = note_tags(&conn, &id);
        if let Some(obj) = n.as_object_mut() {
            obj.insert("tags".into(), json!(tags));
        }
    }
    if let Some(q) = filter.get("q").and_then(|v| v.as_str()) {
        if !q.is_empty() {
            let q = q.to_lowercase();
            notes.retain(|n| {
                let tags = n["tags"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "))
                    .unwrap_or_default();
                n["title"].as_str().unwrap_or("").to_lowercase().contains(&q)
                    || n["body"].as_str().unwrap_or("").to_lowercase().contains(&q)
                    || tags.to_lowercase().contains(&q)
            });
        }
    }
    Ok(json!(notes))
}

#[tauri::command(async)]
pub fn note_get(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare("SELECT * FROM notes WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    let note = stmt
        .query_row(params![id], |r| row_to_note(r))
        .map_err(|_| "备忘不存在".to_string())?;
    Ok(note)
}

#[tauri::command(async)]
pub fn note_create(state: State<'_, AppState>, body: Option<String>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let id = util::new_id();
    let now = util::now();
    let body = body.unwrap_or_default();
    let title = derive_title(&body);
    conn.execute(
        "INSERT INTO notes(id, title, body, pinned, created_at, updated_at) VALUES(?1,?2,?3,0,?4,?4)",
        params![id, title, body, now],
    )
    .map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT * FROM notes WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    let mut note = stmt
        .query_row(params![id], |r| row_to_note(r))
        .map_err(|e| e.to_string())?;
    if let Some(obj) = note.as_object_mut() {
        obj.insert("tags".into(), json!([]));
    }
    Ok(note)
}

#[tauri::command(async)]
pub fn note_update(
    state: State<'_, AppState>,
    id: String,
    body: String,
    tags: Option<Vec<String>>,
) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let title = derive_title(&body);
    conn.execute(
        "UPDATE notes SET title=?1, body=?2, updated_at=?3 WHERE id=?4",
        params![title, body, util::now(), id],
    )
    .map_err(|e| e.to_string())?;
    if let Some(tags) = tags {
        db::set_record_tags(&conn, "note", &id, &tags).map_err(|e| e.to_string())?;
    }
    let mut stmt = conn
        .prepare("SELECT * FROM notes WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    let mut note = stmt
        .query_row(params![id], |r| row_to_note(r))
        .map_err(|e| e.to_string())?;
    if let Some(obj) = note.as_object_mut() {
        obj.insert("tags".into(), json!(note_tags(&conn, &id)));
    }
    Ok(note)
}

#[tauri::command(async)]
pub fn note_set_pinned(state: State<'_, AppState>, id: String, pinned: bool) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE notes SET pinned=?1, updated_at=?2 WHERE id=?3",
        params![if pinned { 1 } else { 0 }, util::now(), id],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn note_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE notes SET deleted_at=?1 WHERE id=?2",
        params![util::now(), id],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn note_restore(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE notes SET deleted_at=NULL WHERE id=?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

/// 从正文中提取 `asset://<文件名>` 引用的图片文件名
pub fn asset_names_in(body: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut rest = body;
    while let Some(pos) = rest.find("asset://") {
        rest = &rest[pos + 8..];
        let name: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
            .collect();
        if !name.is_empty() && !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

fn save_image_to_dir(dir: &std::path::Path, data: &str, ext: &str) -> Result<String, String> {
    let ext = ext.trim().trim_start_matches('.').to_lowercase();
    let ext = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" => ext,
        _ => return Err("不支持的图片格式".to_string()),
    };
    let bytes = B64
        .decode(data.as_bytes())
        .map_err(|_| "图片数据无效".to_string())?;
    if bytes.len() > 10 * 1024 * 1024 {
        return Err("图片不能超过 10MB".to_string());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = format!("{}.{}", util::new_id(), ext);
    std::fs::write(dir.join(&name), &bytes).map_err(|e| e.to_string())?;
    Ok(name)
}

#[tauri::command(async)]
pub fn note_save_image(
    state: State<'_, AppState>,
    data: String,
    ext: String,
) -> Result<Value, String> {
    let dir = state.data_dir.join("assets");
    let name = save_image_to_dir(&dir, &data, &ext)?;
    Ok(json!({ "name": name }))
}

fn extract_links(body: &str) -> Vec<String> {
    let mut out = vec![];
    let bytes: Vec<char> = body.chars().collect();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == '[' && bytes[i + 1] == '[' {
            let mut j = i + 2;
            let mut title = String::new();
            while j + 1 < bytes.len() {
                if bytes[j] == ']' && bytes[j + 1] == ']' {
                    break;
                }
                title.push(bytes[j]);
                j += 1;
            }
            if j + 1 < bytes.len() && !title.trim().is_empty() {
                out.push(title.trim().to_string());
                i = j + 2;
                continue;
            }
        }
        i += 1;
    }
    out
}

#[tauri::command(async)]
pub fn note_links(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let body: String = conn
        .query_row("SELECT body FROM notes WHERE id=?1", params![id], |r| r.get(0))
        .unwrap_or_default();
    let outgoing: Vec<Value> = extract_links(&body)
        .into_iter()
        .map(|title| {
            let found: Option<String> = conn
                .query_row(
                    "SELECT id FROM notes WHERE title=?1 AND deleted_at IS NULL LIMIT 1",
                    params![title],
                    |r| r.get(0),
                )
                .ok();
            json!({ "title": title, "id": found, "exists": found.is_some() })
        })
        .collect();
    let mut backlinks: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare("SELECT id, title, body FROM notes WHERE deleted_at IS NULL AND id<>?1") {
        if let Ok(rows) = stmt.query_map(params![id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        }) {
            for (nid, ntitle, nbody) in rows.flatten() {
                if extract_links(&nbody).iter().any(|t| t == &ntitle) {
                    backlinks.push(json!({ "id": nid, "title": ntitle }));
                }
            }
        }
    }
    Ok(json!({ "outgoing": outgoing, "backlinks": backlinks }))
}

#[tauri::command(async)]
pub fn note_titles(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare("SELECT id, title FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({ "id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)? }))
        })
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.filter_map(|x| x.ok()).collect::<Vec<_>>()))
}

#[tauri::command(async)]
pub fn tag_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, color,
                (SELECT COUNT(*) FROM record_tags rt WHERE rt.tag_id = tags.id) AS cnt,
                (SELECT COUNT(*) FROM record_tags rt JOIN tasks t ON t.id = rt.record_id
                 WHERE rt.tag_id = tags.id AND rt.record_type = 'task' AND t.deleted_at IS NULL) AS task_cnt
             FROM tags ORDER BY name COLLATE NOCASE",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "color": r.get::<_, i64>(2)?,
                "count": r.get::<_, i64>(3)?,
                "task_count": r.get::<_, i64>(4)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.filter_map(|x| x.ok()).collect::<Vec<_>>()))
}

#[tauri::command(async)]
pub fn tag_rename(state: State<'_, AppState>, id: String, name: String) -> Result<Value, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("标签名不能为空".to_string());
    }
    if name.chars().count() > 20 {
        return Err("标签名不能超过 20 字".to_string());
    }
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE tags SET name=?1 WHERE id=?2",
        params![name, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn tag_set_color(state: State<'_, AppState>, id: String, color: i64) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE tags SET color=?1 WHERE id=?2", params![color, id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn tag_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM record_tags WHERE tag_id=?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tags WHERE id=?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_supported_image_and_rejects_bad_input() {
        let dir = std::env::temp_dir().join(format!("wb-assets-{}", util::new_id()));
        let name = save_image_to_dir(&dir, "aGVsbG8=", ".PNG").expect("应能保存图片");
        assert!(name.ends_with(".png"));
        let data = std::fs::read(dir.join(&name)).unwrap();
        assert_eq!(data, b"hello");
        assert!(save_image_to_dir(&dir, "aGVsbG8=", "exe").is_err());
        assert!(save_image_to_dir(&dir, "!!!", "png").is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn extracts_asset_names() {
        let body = "文字\n![a](asset://abc-123.png)\n![b](asset://abc-123.png)\n![c](asset://x_2.webp)";
        assert_eq!(
            asset_names_in(body),
            vec!["abc-123.png".to_string(), "x_2.webp".to_string()]
        );
    }
}
