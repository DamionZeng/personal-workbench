use crate::{db, util, AppState};
use rusqlite::params;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

fn add(conn: &rusqlite::Connection, rt: &str, rid: &str, kind: &str, title: Option<&str>, due_at: &str) {
    conn.execute(
        "INSERT OR IGNORE INTO reminders(id, record_type, record_id, kind, title, due_at, created_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![util::new_id(), rt, rid, kind, title, due_at, util::now()],
    )
    .ok();
}

/// 根据当前任务与到期项重建未触发的提醒
pub fn sync(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM reminders WHERE fired_at IS NULL AND record_type IN ('task','vault','expiry')",
        [],
    )?;

    let default_time = db::get_setting(conn, "reminder_time").unwrap_or_else(|| "09:00".to_string());
    let today = util::today();

    // 任务
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, due_date, due_time, remind_offset FROM tasks
         WHERE status='todo' AND deleted_at IS NULL AND due_date IS NOT NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, i64>(4)?,
            ))
        }) {
            for (id, title, date, time, offset) in rows.flatten() {
                let time_ref = time.as_deref().unwrap_or(default_time.as_str());
                if let Some(dt) = util::parse_dt(&date, Some(time_ref)) {
                    let due_at = util::fmt_dt(util::add_minutes(dt, -offset));
                    add(conn, "task", &id, "task", Some(&title), &due_at);
                }
            }
        }
    }

    // 保险库到期项：30/7/1/0 天
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, expires_on FROM vault_items
         WHERE deleted_at IS NULL AND expires_on IS NOT NULL AND expires_on <> ''",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
            for (id, date) in rows.flatten() {
                for offset in [30_i64, 7, 1, 0] {
                    if let Some(d) = util::date_add_days(&date, -offset) {
                        // 已经过去的提醒节点不再补发，避免新建条目时一次性涌入多条
                        if d < today {
                            continue;
                        }
                        if let Some(dt) = util::parse_dt(&d, Some("09:00")) {
                            add(conn, "vault", &id, &format!("d{}", offset), None, &util::fmt_dt(dt));
                        }
                    }
                }
            }
        }
    }

    // 普通区到期项
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, date FROM expiry_items WHERE deleted_at IS NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        }) {
            for (id, title, date) in rows.flatten() {
                for offset in [30_i64, 7, 1, 0] {
                    if let Some(d) = util::date_add_days(&date, -offset) {
                        // 已经过去的提醒节点不再补发，避免新建条目时一次性涌入多条
                        if d < today {
                            continue;
                        }
                        if let Some(dt) = util::parse_dt(&d, Some("09:00")) {
                            add(conn, "expiry", &id, &format!("d{}", offset), Some(&title), &util::fmt_dt(dt));
                        }
                    }
                }
                // 已过期：每 7 天一次，最多 3 次
                let days = util::days_left(&date).unwrap_or(0);
                if days < 0 {
                    for i in 1..=3_i64 {
                        if let Some(d) = util::date_add_days(&date, 7 * i) {
                            if let Some(dt) = util::parse_dt(&d, Some("09:00")) {
                                add(conn, "expiry", &id, &format!("overdue{}", i), Some(&title), &util::fmt_dt(dt));
                            }
                        }
                    }
                }
            }
        }
    }

    // 清理 7 天前的已读提醒
    if let Some(cutoff) = util::date_add_days(&util::today(), -7) {
        conn.execute(
            "DELETE FROM reminders WHERE read_at IS NOT NULL AND read_at < ?1",
            params![format!("{}T00:00:00", cutoff)],
        )
        .ok();
    }
    Ok(())
}

/// 扫描到点且未触发的提醒
pub fn take_due(conn: &rusqlite::Connection) -> Vec<Value> {
    let now = util::now();
    let mut out = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, record_type, record_id, title, due_at FROM reminders
         WHERE fired_at IS NULL AND due_at <= ?1 ORDER BY due_at ASC LIMIT 50",
    ) {
        if let Ok(rows) = stmt.query_map(params![now], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "record_type": r.get::<_, String>(1)?,
                "record_id": r.get::<_, String>(2)?,
                "title": r.get::<_, Option<String>>(3)?,
                "due_at": r.get::<_, String>(4)?,
            }))
        }) {
            out.extend(rows.flatten());
        }
    }
    out
}

pub fn mark_fired(conn: &rusqlite::Connection, id: &str) {
    conn.execute(
        "UPDATE reminders SET fired_at=?1 WHERE id=?2",
        params![util::now(), id],
    )
    .ok();
}

#[tauri::command(async)]
pub fn reminder_list(state: State<'_, AppState>, filter: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let unread_only = filter.get("unread_only").and_then(|v| v.as_bool()).unwrap_or(false);
    let kind = filter.get("kind").and_then(|v| v.as_str()).unwrap_or("all");
    let now = util::now();
    let mut sql = String::from(
        "SELECT id, record_type, record_id, title, due_at, read_at, fired_at FROM reminders WHERE due_at <= ?1",
    );
    if unread_only {
        sql.push_str(" AND read_at IS NULL");
    }
    if kind == "task" {
        sql.push_str(" AND record_type='task'");
    } else if kind == "vault" {
        sql.push_str(" AND record_type='vault'");
    } else if kind == "expiry" {
        sql.push_str(" AND record_type='expiry'");
    }
    sql.push_str(" ORDER BY due_at DESC LIMIT 200");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![now], |r| {
            let rt: String = r.get(1)?;
            let title: Option<String> = r.get(3)?;
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "record_type": rt,
                "record_id": r.get::<_, String>(2)?,
                "title": title.clone().unwrap_or_else(|| if rt == "vault" { "保险库项目".to_string() } else { "提醒".to_string() }),
                "generic": title.is_none(),
                "due_at": r.get::<_, String>(4)?,
                "read": r.get::<_, Option<String>>(5)?.is_some(),
                "fired": r.get::<_, Option<String>>(6)?.is_some(),
            }))
        })
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.flatten().collect::<Vec<_>>()))
}

#[tauri::command(async)]
pub fn reminder_mark_read(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE reminders SET read_at=?1 WHERE id=?2 AND read_at IS NULL",
        params![util::now(), id],
    )
    .ok();
    drop(conn);
    app.emit("reminders-changed", json!({})).ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn reminder_mark_all_read(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE reminders SET read_at=?1 WHERE read_at IS NULL AND due_at <= ?1",
        params![util::now()],
    )
    .ok();
    drop(conn);
    app.emit("reminders-changed", json!({})).ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn reminder_unread_count(state: State<'_, AppState>) -> Result<i64, String> {
    let conn = state.db.lock().unwrap();
    let now = util::now();
    Ok(conn
        .query_row(
            "SELECT COUNT(*) FROM reminders WHERE read_at IS NULL AND due_at <= ?1",
            params![now],
            |r| r.get(0),
        )
        .unwrap_or(0))
}

#[tauri::command(async)]
pub fn reminder_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM reminders WHERE id=?1", params![id])
        .ok();
    drop(conn);
    app.emit("reminders-changed", json!({})).ok();
    Ok(json!({ "ok": true }))
}
