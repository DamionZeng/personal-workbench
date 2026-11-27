use crate::{util, AppState};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

const DEFAULT_TITLE: &str = "新会话";
const MAX_PAYLOAD: usize = 200_000;
const MAX_TURN_SNAPSHOTS: usize = 60;

fn clean_title(raw: &str) -> String {
    let t: String = raw.trim().chars().take(60).collect();
    if t.is_empty() {
        DEFAULT_TITLE.to_string()
    } else {
        t
    }
}

fn text_of(message: &Value) -> String {
    message
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

#[tauri::command]
pub fn agent_session_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.title, s.updated_at,
                (SELECT COUNT(*) FROM agent_messages m WHERE m.session_id = s.id)
             FROM agent_sessions s ORDER BY s.updated_at DESC, s.rowid DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "updated_at": r.get::<_, String>(2)?,
                "message_count": r.get::<_, i64>(3)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.flatten().collect::<Vec<Value>>()))
}

#[tauri::command]
pub fn agent_session_create(
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<Value, String> {
    let now = util::now();
    let id = util::new_id();
    let title = clean_title(title.as_deref().unwrap_or(""));
    let conn = state.db.lock().unwrap();
    conn.execute(
        "INSERT INTO agent_sessions(id, title, created_at, updated_at) VALUES(?1, ?2, ?3, ?3)",
        params![id, title, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({
        "id": id,
        "title": title,
        "updated_at": now,
        "message_count": 0,
    }))
}

#[tauri::command]
pub fn agent_session_rename(state: State<'_, AppState>, id: String, title: String) -> Result<Value, String> {
    let title = clean_title(&title);
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE agent_sessions SET title = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, title, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "title": title }))
}

#[tauri::command]
pub fn agent_session_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM agent_messages WHERE session_id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM agent_sessions WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub fn agent_session_clear(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM agent_messages WHERE session_id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE agent_sessions SET updated_at = ?2 WHERE id = ?1",
        params![id, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub fn agent_message_list(state: State<'_, AppState>, session_id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare("SELECT payload FROM agent_messages WHERE session_id = ?1 ORDER BY rowid ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![session_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out: Vec<Value> = vec![];
    for payload in rows.flatten() {
        out.push(serde_json::from_str(&payload).unwrap_or_else(|_| json!({ "role": "assistant", "content": "" })));
    }
    Ok(json!(out))
}

#[tauri::command]
pub fn agent_message_append(
    state: State<'_, AppState>,
    session_id: String,
    message: Value,
) -> Result<Value, String> {
    let role = message
        .get("role")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if !["user", "assistant", "tool", "system"].contains(&role.as_str()) {
        return Err("不支持的消息角色".to_string());
    }
    let payload = serde_json::to_string(&message).map_err(|e| e.to_string())?;
    if payload.len() > MAX_PAYLOAD {
        return Err("单条消息过长，已拒绝保存".to_string());
    }
    let now = util::now();
    let id = util::new_id();
    let conn = state.db.lock().unwrap();
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE id = ?1",
            params![session_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if exists == 0 {
        return Err("会话不存在".to_string());
    }
    conn.execute(
        "INSERT INTO agent_messages(id, session_id, role, payload, created_at)
         VALUES(?1, ?2, ?3, ?4, ?5)",
        params![id, session_id, role, payload, now],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE agent_sessions SET updated_at = ?2 WHERE id = ?1",
        params![session_id, now],
    )
    .map_err(|e| e.to_string())?;

    // 首条用户消息自动生成会话标题
    let mut title: Option<String> = None;
    if role == "user" {
        let current: Option<String> = conn
            .query_row(
                "SELECT title FROM agent_sessions WHERE id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .ok();
        if current.as_deref() == Some(DEFAULT_TITLE) {
            let text = text_of(&message);
            if !text.is_empty() {
                let t: String = text.chars().take(24).collect();
                conn.execute(
                    "UPDATE agent_sessions SET title = ?2 WHERE id = ?1",
                    params![session_id, t],
                )
                .map_err(|e| e.to_string())?;
                title = Some(t);
            }
        }
    }
    Ok(json!({ "ok": true, "id": id, "title": title }))
}

// ---------------------------------------------------------------------------
// 对话回退：每轮发送前快照（数据库 + 技能目录）
// ---------------------------------------------------------------------------

fn snapshots_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("snapshots")
}

fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败：{}", e))?;
    let entries = fs::read_dir(src).map_err(|e| format!("读取目录失败：{}", e))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(".tmp-") || name.starts_with(".old-") {
            continue;
        }
        let dest = dst.join(entry.file_name());
        if path.is_dir() {
            copy_dir_all(&path, &dest)?;
        } else if path.is_file() {
            fs::copy(&path, &dest).map_err(|e| format!("复制文件失败：{}", e))?;
        }
    }
    Ok(())
}

fn prune_turn_snapshots(dir: &Path) {
    let read = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    let mut items: Vec<(std::time::SystemTime, String)> = read
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            let id = name.strip_prefix("turn-")?.strip_suffix(".db")?.to_string();
            let time = entry.metadata().and_then(|m| m.modified()).ok()?;
            Some((time, id))
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, id) in items.into_iter().skip(MAX_TURN_SNAPSHOTS) {
        fs::remove_file(dir.join(format!("turn-{}.db", id))).ok();
        fs::remove_dir_all(dir.join(format!("turn-{}.skills", id))).ok();
    }
}

fn valid_snapshot_id(id: &str) -> bool {
    let rest = match id.strip_prefix("turn-") {
        Some(r) => r,
        None => return false,
    };
    !rest.is_empty()
        && rest.len() <= 64
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
}

#[tauri::command(async)]
pub fn agent_turn_snapshot(state: State<'_, AppState>) -> Result<Value, String> {
    let dir = snapshots_dir(&state.data_dir);
    fs::create_dir_all(&dir).map_err(|e| format!("创建快照目录失败：{}", e))?;
    let id = format!("turn-{}", util::new_id());
    let db_snap = dir.join(format!("{}.db", id));

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if db_snap.exists() {
            fs::remove_file(&db_snap).ok();
        }
        let path = db_snap.to_string_lossy().replace('\'', "''");
        conn.execute(&format!("VACUUM INTO '{}'", path), [])
            .map_err(|e| format!("生成回退快照失败：{}", e))?;
    }

    let skills_src = state.data_dir.join(crate::api::plugins::SKILLS_DIR);
    if skills_src.is_dir() {
        copy_dir_all(&skills_src, &dir.join(format!("{}.skills", id)))?;
    }
    prune_turn_snapshots(&dir);
    Ok(json!({ "id": id }))
}

#[tauri::command(async)]
pub fn agent_turn_rollback(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    if !valid_snapshot_id(&id) {
        return Err("回退标识无效".to_string());
    }
    let dir = snapshots_dir(&state.data_dir);
    let db_snap = dir.join(format!("{}.db", id));
    if !db_snap.is_file() {
        return Err("回退快照不存在或已过期".to_string());
    }
    let skills_snap = dir.join(format!("{}.skills", id));
    let db_path = state.data_dir.join("workbench.db");
    let restore_tmp = state.data_dir.join("workbench-restore.db");

    // 先复制到临时文件，避免快照本身有问题时破坏当前数据库
    fs::copy(&db_snap, &restore_tmp).map_err(|e| format!("读取快照失败：{}", e))?;

    // 整个恢复过程持有数据库锁，避免其它命令读到中间状态
    let mut conn = state.db.lock().map_err(|e| e.to_string())?;
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    *conn = Connection::open_in_memory().map_err(|e| e.to_string())?;

    fs::remove_file(&db_path).ok();
    fs::remove_file(state.data_dir.join("workbench.db-wal")).ok();
    fs::remove_file(state.data_dir.join("workbench.db-shm")).ok();
    if let Err(e) = fs::rename(&restore_tmp, &db_path) {
        fs::remove_file(&restore_tmp).ok();
        if let Ok(opened) = crate::db::open(&db_path) {
            *conn = opened;
        }
        return Err(format!("恢复数据库失败：{}", e));
    }

    // 恢复技能目录（快照中没有则清空）
    let skills_dir = state.data_dir.join(crate::api::plugins::SKILLS_DIR);
    if skills_dir.exists() {
        fs::remove_dir_all(&skills_dir).ok();
    }
    if skills_snap.is_dir() {
        if let Err(e) = copy_dir_all(&skills_snap, &skills_dir) {
            eprintln!("恢复技能目录失败：{}", e);
        }
    }

    let opened = crate::db::open(&db_path).map_err(|e| format!("重新打开数据库失败：{}", e))?;
    *conn = opened;
    drop(conn);

    fs::remove_file(&db_snap).ok();
    fs::remove_dir_all(&skills_snap).ok();
    fs::remove_file(&restore_tmp).ok();

    app.emit("data-changed", json!({ "kind": "agent-rollback" }))
        .ok();
    Ok(json!({ "ok": true }))
}
