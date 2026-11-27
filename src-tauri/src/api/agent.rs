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

#[tauri::command(async)]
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

#[tauri::command(async)]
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

#[tauri::command(async)]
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

#[tauri::command(async)]
pub fn agent_session_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM agent_messages WHERE session_id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM agent_sessions WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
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

#[tauri::command(async)]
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

#[tauri::command(async)]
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

    let keep: Vec<String> = items
        .iter()
        .take(MAX_TURN_SNAPSHOTS)
        .map(|(_, id)| id.clone())
        .collect();
    for (_, id) in items.into_iter().skip(MAX_TURN_SNAPSHOTS) {
        fs::remove_file(dir.join(format!("turn-{}.db", id))).ok();
        fs::remove_file(dir.join(format!("turn-{}.skills-ref", id))).ok();
    }

    // 技能目录快照可能被多轮共享，只删除已无任何快照引用的目录
    let mut referenced: std::collections::HashSet<String> = std::collections::HashSet::new();
    for id in &keep {
        // 旧格式快照：技能目录与快照 id 同名
        referenced.insert(format!("turn-{}.skills", id));
        if let Ok(text) = fs::read_to_string(dir.join(format!("turn-{}.skills-ref", id))) {
            let target = text.trim();
            if !target.is_empty() {
                referenced.insert(target.to_string());
            }
        }
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("turn-")
                && name.ends_with(".skills")
                && entry.path().is_dir()
                && !referenced.contains(&name)
            {
                fs::remove_dir_all(entry.path()).ok();
            }
        }
    }
}

/// 计算技能目录的轻量指纹（相对路径 + 大小 + 修改时间），用于判断内容是否变化
fn skills_fingerprint(root: &Path) -> Option<String> {
    if !root.is_dir() {
        return None;
    }
    fn walk(base: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
        if depth > 8 {
            return;
        }
        let read = match fs::read_dir(dir) {
            Ok(r) => r,
            Err(_) => return,
        };
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(".tmp-") || name.starts_with(".old-") {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                walk(base, &path, depth + 1, out);
            } else if let Ok(meta) = entry.metadata() {
                let rel = path
                    .strip_prefix(base)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                out.push(format!("{}|{}|{}", rel, meta.len(), mtime));
            }
        }
    }
    let mut parts = Vec::new();
    walk(root, root, 0, &mut parts);
    if parts.is_empty() {
        return None;
    }
    parts.sort();
    // FNV-1a：只需判断目录内容是否变化，不需要密码学强度
    let mut hash: u64 = 0xcbf29ce484222325;
    for part in &parts {
        for byte in part.as_bytes() {
            hash ^= *byte as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    Some(format!("{:016x}", hash))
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
    let state_path = dir.join("skills-state.json");
    let previous: Option<(String, String)> = fs::read_to_string(&state_path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| {
            Some((
                v.get("fingerprint")?.as_str()?.to_string(),
                v.get("dir")?.as_str()?.to_string(),
            ))
        });

    // 每轮完整复制技能目录会快速占用磁盘：内容未变化时复用上一份目录快照
    let skills_ref = match skills_fingerprint(&skills_src) {
        None => String::new(),
        Some(fp) => {
            let reusable = previous
                .as_ref()
                .filter(|(prev_fp, prev_dir)| prev_fp == &fp && dir.join(prev_dir).is_dir());
            match reusable {
                Some((_, prev_dir)) => prev_dir.clone(),
                None => {
                    let name = format!("{}.skills", id);
                    copy_dir_all(&skills_src, &dir.join(&name))?;
                    let _ = fs::write(
                        &state_path,
                        json!({ "fingerprint": fp, "dir": name }).to_string(),
                    );
                    name
                }
            }
        }
    };
    let _ = fs::write(dir.join(format!("{}.skills-ref", id)), &skills_ref);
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
    let skills_ref_path = dir.join(format!("{}.skills-ref", id));
    let skills_snap = match fs::read_to_string(&skills_ref_path) {
        // 新格式：引用可能指向更早的共享目录快照
        Ok(text) if !text.trim().is_empty() => dir.join(text.trim()),
        Ok(_) => PathBuf::new(),
        // 兼容升级前的快照：技能目录与快照 id 同名
        Err(_) => dir.join(format!("{}.skills", id)),
    };
    let db_path = state.data_dir.join("workbench.db");
    let restore_tmp = state.data_dir.join("workbench-restore.db");

    // 先复制到临时文件，避免快照本身有问题时破坏当前数据库
    fs::copy(&db_snap, &restore_tmp).map_err(|e| format!("读取快照失败：{}", e))?;

    // 整个恢复过程持有数据库锁，避免其它命令读到中间状态
    let mut conn = state.db.lock().map_err(|e| e.to_string())?;
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    *conn = Connection::open_in_memory().map_err(|e| e.to_string())?;

    // 先把当前数据库改名保留，等临时文件就位后再删除，避免 rename 失败时丢库
    let old_db = state.data_dir.join("workbench.db.rollback-old");
    fs::remove_file(&old_db).ok();
    let moved_old = fs::rename(&db_path, &old_db).is_ok();
    fs::remove_file(state.data_dir.join("workbench.db-wal")).ok();
    fs::remove_file(state.data_dir.join("workbench.db-shm")).ok();
    if let Err(e) = fs::rename(&restore_tmp, &db_path) {
        fs::remove_file(&restore_tmp).ok();
        // 失败时把旧库改回原名，保证应用仍能以原数据启动
        if moved_old {
            fs::rename(&old_db, &db_path).ok();
        }
        if let Ok(opened) = crate::db::open(&db_path) {
            *conn = opened;
        }
        return Err(format!("恢复数据库失败：{}", e));
    }
    fs::remove_file(&old_db).ok();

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
    fs::remove_file(&skills_ref_path).ok();
    fs::remove_file(&restore_tmp).ok();
    // 技能目录快照可能被更早的快照共用，交给清理逻辑按引用关系删除
    prune_turn_snapshots(&dir);

    app.emit("data-changed", json!({ "kind": "agent-rollback" }))
        .ok();
    Ok(json!({ "ok": true }))
}
