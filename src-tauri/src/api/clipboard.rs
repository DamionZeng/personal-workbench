use crate::{db, util, AppState};
use arboard::Clipboard;
use rusqlite::params;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_LEN: usize = 10000;

fn looks_like_credential(s: &str) -> bool {
    let len = s.chars().count();
    if len < 20 || s.chars().any(|c| c.is_whitespace()) {
        return false;
    }
    let mut cats = 0;
    if s.chars().any(|c| c.is_lowercase()) {
        cats += 1;
    }
    if s.chars().any(|c| c.is_uppercase()) {
        cats += 1;
    }
    if s.chars().any(|c| c.is_ascii_digit()) {
        cats += 1;
    }
    if s.chars().any(|c| !c.is_alphanumeric()) {
        cats += 1;
    }
    cats >= 3
}

fn pause_until(minutes: i64) -> String {
    let now = chrono::Local::now().naive_local();
    if minutes < 0 {
        let end = now.date().and_hms_opt(23, 59, 59).unwrap();
        end.format("%Y-%m-%dT%H:%M:%S").to_string()
    } else {
        (now + chrono::Duration::minutes(minutes))
            .format("%Y-%m-%dT%H:%M:%S")
            .to_string()
    }
}

pub fn is_paused(conn: &rusqlite::Connection) -> bool {
    let until = db::get_setting(conn, "clipboard_paused_until").unwrap_or_default();
    !until.is_empty() && until > util::now()
}

pub fn poll(app: &AppHandle) {
    let st = app.state::<AppState>();
    let mut cb = match Clipboard::new() {
        Ok(c) => c,
        Err(_) => return,
    };
    let text = match cb.get_text() {
        Ok(t) => t,
        Err(_) => return,
    };
    if text.is_empty() {
        return;
    }
    {
        let mut last = st.last_clip.lock().unwrap();
        if *last == text {
            return;
        }
        *last = text.clone();
    }
    let conn = match st.db.lock() {
        Ok(c) => c,
        Err(_) => return,
    };
    if db::get_setting(&conn, "clipboard_enabled").as_deref() != Some("true") {
        return;
    }
    if is_paused(&conn) {
        return;
    }
    if st
        .suppressed
        .lock()
        .map(|list| list.iter().any(|s| s == &text))
        .unwrap_or(false)
    {
        return;
    }
    if looks_like_credential(&text) {
        app.emit("clipboard-skipped", json!({})).ok();
        return;
    }
    record_text(&conn, &text);
    app.emit("clipboard-changed", json!({})).ok();
}

fn record_text(conn: &rusqlite::Connection, text: &str) {
    let (content, truncated) = if text.chars().count() > MAX_LEN {
        (text.chars().take(MAX_LEN).collect::<String>(), 1)
    } else {
        (text.to_string(), 0)
    };
    let now = util::now();
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM clipboard WHERE content=?1 LIMIT 1",
            params![content],
            |r| r.get(0),
        )
        .ok();
    if let Some(id) = existing {
        conn.execute(
            "UPDATE clipboard SET created_at=?1, truncated=?2 WHERE id=?3",
            params![now, truncated, id],
        )
        .ok();
        return;
    }
    conn.execute(
        "INSERT INTO clipboard(id, content, truncated, source, pinned, created_at) VALUES(?1,?2,?3,NULL,0,?4)",
        params![util::new_id(), content, truncated, now],
    )
    .ok();
    // 保留最近 100 条非固定记录
    conn.execute(
        "DELETE FROM clipboard WHERE pinned=0 AND id NOT IN
         (SELECT id FROM clipboard WHERE pinned=0 ORDER BY created_at DESC LIMIT 100)",
        [],
    )
    .ok();
    // 24 小时过期（固定项不受影响）
    let cutoff = (chrono::Local::now().naive_local() - chrono::Duration::hours(24))
        .format("%Y-%m-%dT%H:%M:%S")
        .to_string();
    conn.execute(
        "DELETE FROM clipboard WHERE pinned=0 AND created_at < ?1",
        params![cutoff],
    )
    .ok();
}

pub fn copy_to_clipboard(text: &str) -> Result<(), String> {
    let mut cb = Clipboard::new().map_err(|_| "复制失败".to_string())?;
    cb.set_text(text.to_string())
        .map_err(|_| "复制失败".to_string())
}

#[tauri::command(async)]
pub fn clipboard_status(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let paused_until = db::get_setting(&conn, "clipboard_paused_until").unwrap_or_default();
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM clipboard", [], |r| r.get(0))
        .unwrap_or(0);
    Ok(json!({
        "enabled": db::get_setting(&conn, "clipboard_enabled").as_deref() == Some("true"),
        "paused_until": paused_until,
        "paused": is_paused(&conn),
        "notice_seen": db::get_setting(&conn, "clipboard_notice_seen").as_deref() == Some("true"),
        "count": count,
        "clear_secs": db::int_setting(&conn, "clipboard_clear_secs", 20),
    }))
}

#[tauri::command(async)]
pub fn clipboard_note_seen(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    db::set_setting(&conn, "clipboard_notice_seen", "true").ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_list(state: State<'_, AppState>, q: Option<String>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut sql = String::from("SELECT id, content, truncated, pinned, created_at FROM clipboard");
    if let Some(q) = q.filter(|q| !q.is_empty()) {
        sql.push_str(" WHERE content LIKE ?1 ESCAPE '\\'");
        sql.push_str(" ORDER BY pinned DESC, created_at DESC LIMIT 200");
        let escaped = format!(
            "%{}%",
            q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![escaped], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "content": r.get::<_, String>(1)?,
                    "truncated": r.get::<_, i64>(2)?,
                    "pinned": r.get::<_, i64>(3)?,
                    "created_at": r.get::<_, String>(4)?,
                }))
            })
            .map_err(|e| e.to_string())?;
        return Ok(json!(rows.flatten().collect::<Vec<_>>()));
    }
    sql.push_str(" ORDER BY pinned DESC, created_at DESC LIMIT 200");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "content": r.get::<_, String>(1)?,
                "truncated": r.get::<_, i64>(2)?,
                "pinned": r.get::<_, i64>(3)?,
                "created_at": r.get::<_, String>(4)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.flatten().collect::<Vec<_>>()))
}

#[tauri::command(async)]
pub fn clipboard_copy(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let content: String = conn
        .query_row("SELECT content FROM clipboard WHERE id=?1", params![id], |r| {
            r.get(0)
        })
        .map_err(|_| "记录不存在".to_string())?;
    drop(conn);
    copy_to_clipboard(&content)?;
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE clipboard SET created_at=?1 WHERE id=?2",
        params![util::now(), id],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_copy_text(
    app: AppHandle,
    state: State<'_, AppState>,
    text: String,
    sensitive: bool,
) -> Result<Value, String> {
    if text.is_empty() {
        return Ok(json!({ "ok": true }));
    }
    if sensitive {
        if let Ok(mut list) = state.suppressed.lock() {
            list.push(text.clone());
            if list.len() > 20 {
                list.remove(0);
            }
        }
        if let Ok(mut last) = state.last_sensitive.lock() {
            *last = Some(text.clone());
        }
    }
    copy_to_clipboard(&text)?;
    if sensitive {
        let conn = state.db.lock().unwrap();
        let secs = db::int_setting(&conn, "clipboard_clear_secs", 20);
        drop(conn);
        if secs > 0 {
            let gen = state.clip_gen.fetch_add(1, Ordering::SeqCst) + 1;
            let app2 = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(secs as u64));
                let st = app2.state::<AppState>();
                if st.clip_gen.load(Ordering::SeqCst) == gen {
                    if let Ok(mut cb) = Clipboard::new() {
                        if let Ok(cur) = cb.get_text() {
                            if cur == text {
                                cb.clear().ok();
                            }
                        }
                    }
                    if let Ok(mut last) = st.last_sensitive.lock() {
                        *last = None;
                    }
                }
            });
        }
    } else {
        state.clip_gen.fetch_add(1, Ordering::SeqCst);
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_pin(state: State<'_, AppState>, id: String, pinned: bool) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    if pinned {
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM clipboard WHERE pinned=1", [], |r| r.get(0))
            .unwrap_or(0);
        if count >= 20 {
            return Err("固定条目已达上限 20 条".to_string());
        }
    }
    conn.execute(
        "UPDATE clipboard SET pinned=?1 WHERE id=?2",
        params![if pinned { 1 } else { 0 }, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM clipboard WHERE id=?1", params![id])
        .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_clear(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM clipboard", []).ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_pause(state: State<'_, AppState>, minutes: i64) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let until = pause_until(minutes);
    db::set_setting(&conn, "clipboard_paused_until", &until).ok();
    Ok(json!({ "paused_until": until }))
}

#[tauri::command(async)]
pub fn clipboard_resume(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    db::set_setting(&conn, "clipboard_paused_until", "").ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_set_enabled(state: State<'_, AppState>, enabled: bool, clear: bool) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    db::set_setting(&conn, "clipboard_enabled", if enabled { "true" } else { "false" }).ok();
    if !enabled && clear {
        conn.execute("DELETE FROM clipboard", []).ok();
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn clipboard_clear_last_if_sensitive(state: State<'_, AppState>) -> Result<Value, String> {
    let last = state.last_sensitive.lock().unwrap().clone();
    if let Some(text) = last {
        if let Ok(mut cb) = Clipboard::new() {
            if let Ok(cur) = cb.get_text() {
                if cur == text {
                    cb.clear().ok();
                }
            }
        }
        if let Ok(mut l) = state.last_sensitive.lock() {
            *l = None;
        }
    }
    Ok(json!({ "ok": true }))
}
