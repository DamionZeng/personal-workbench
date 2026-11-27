use crate::api::vault;
use crate::{util, AppState};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

pub fn field(item: &Value, key: &str) -> Option<String> {
    item.get("fields")
        .and_then(|f| f.as_array())
        .and_then(|arr| {
            arr.iter().find(|x| {
                x.get("key").and_then(|k| k.as_str()) == Some(key)
            })
        })
        .and_then(|x| x.get("value"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

pub fn set_field(item: &mut Value, key: &str, value: &str) {
    if let Some(arr) = item.get_mut("fields").and_then(|f| f.as_array_mut()) {
        for f in arr.iter_mut() {
            if f.get("key").and_then(|k| k.as_str()) == Some(key) {
                if let Some(obj) = f.as_object_mut() {
                    obj.insert("value".into(), json!(value));
                }
                return;
            }
        }
        arr.push(json!({ "key": key, "label": key, "kind": "text", "value": value }));
    }
}

fn ensure_task(conn: &Connection, id: &str, title: &str, due: &str) {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM tasks WHERE ref_type='subscription' AND ref_id=?1 AND status='todo' AND deleted_at IS NULL LIMIT 1",
            params![id],
            |r| r.get(0),
        )
        .ok();
    let task_title = format!("确认续费：{}", title);
    if let Some(tid) = existing {
        conn.execute(
            "UPDATE tasks SET title=?1, due_date=?2, updated_at=?3 WHERE id=?4",
            params![task_title, due, util::now(), tid],
        )
        .ok();
    } else {
        let tid = util::new_id();
        let now = util::now();
        conn.execute(
            "INSERT INTO tasks(id,title,notes,priority,due_date,status,subtasks,sort_order,created_at,updated_at,ref_type,ref_id)
             VALUES(?1,?2,'订阅续费确认',2,?3,'todo','[]',50,?4,?4,'subscription',?5)",
            params![tid, task_title, due, now, id],
        )
        .ok();
    }
}

fn close_task(conn: &Connection, id: &str) {
    conn.execute(
        "UPDATE tasks SET status='done', completed_at=?1, updated_at=?1 WHERE ref_type='subscription' AND ref_id=?2 AND status='todo'",
        params![util::now(), id],
    )
    .ok();
}

pub fn sync(conn: &Connection, state: &AppState) {
    if !vault::is_unlocked(state) {
        return;
    }
    let ids: Vec<String> = {
        let mut stmt = match conn.prepare(
            "SELECT id FROM vault_items WHERE deleted_at IS NULL",
        ) {
            Ok(s) => s,
            Err(_) => return,
        };
        let mut out: Vec<String> = vec![];
        match stmt.query_map([], |r| r.get::<_, String>(0)) {
            Ok(rows) => {
                for r in rows.flatten() {
                    out.push(r);
                }
            }
            Err(_) => return,
        }
        out
    };
    for id in ids {
        let mut item = match vault::load_payload(&id, conn, state) {
            Ok(i) => i,
            Err(_) => continue,
        };
        if item.get("type").and_then(|v| v.as_str()) != Some("subscription") {
            continue;
        }
        let next_charge = field(&item, "next_charge").unwrap_or_default();
        if next_charge.is_empty() {
            continue;
        }
        let auto = field(&item, "auto_renew")
            .map(|v| v == "true")
            .unwrap_or(true);
        let mut status = field(&item, "status").unwrap_or_else(|| "normal".to_string());
        let days = util::days_left(&next_charge).unwrap_or(0);
        if status == "normal" && days < 0 {
            status = if auto { "pending".to_string() } else { "expired".to_string() };
            set_field(&mut item, "status", &status);
            vault::store_payload(&id, &item, Some(&next_charge), conn, state).ok();
        }
        if (status == "normal" && days <= 7) || status == "pending" {
            ensure_task(conn, &id, item.get("title").and_then(|v| v.as_str()).unwrap_or("订阅"), &next_charge);
        }
    }
}

fn advance(date: &str, cycle: &str, cycle_days: i64) -> String {
    match cycle {
        "monthly" => util::next_repeat(date, "monthly").unwrap_or_else(|| date.to_string()),
        "quarterly" => {
            let mut d = date.to_string();
            for _ in 0..3 {
                if let Some(n) = util::next_repeat(&d, "monthly") {
                    d = n;
                }
            }
            d
        }
        "yearly" => util::next_repeat(date, "yearly").unwrap_or_else(|| date.to_string()),
        _ => util::date_add_days(date, cycle_days.max(1)).unwrap_or_else(|| date.to_string()),
    }
}

pub fn apply_action(
    conn: &Connection,
    state: &AppState,
    id: &str,
    action: &str,
) -> Result<Value, String> {
    let mut item = vault::load_payload(id, conn, state)?;
    if item.get("type").and_then(|v| v.as_str()) != Some("subscription") {
        return Err("该条目不是订阅".to_string());
    }
    let next_charge = field(&item, "next_charge").unwrap_or_default();
    let cycle = field(&item, "cycle").unwrap_or_else(|| "monthly".to_string());
    let cycle_days: i64 = field(&item, "cycle_days")
        .and_then(|v| v.parse().ok())
        .unwrap_or(30);
    let today = util::today();
    let mut new_expiry = next_charge.clone();
    match action {
        "renewed" | "renew" => {
            let base = if next_charge.is_empty() || next_charge < today {
                today.clone()
            } else {
                next_charge.clone()
            };
            let next = advance(&base, &cycle, cycle_days);
            new_expiry = next.clone();
            set_field(&mut item, "next_charge", &next);
            set_field(&mut item, "status", "normal");
            set_field(&mut item, "auto_renew", "true");
            close_task(conn, id);
        }
        "cancelled" => {
            set_field(&mut item, "status", "cancelled");
            set_field(&mut item, "auto_renew", "false");
            close_task(conn, id);
        }
        "resume" => {
            set_field(&mut item, "status", "normal");
            set_field(&mut item, "auto_renew", "true");
        }
        "pause" => {
            set_field(&mut item, "status", "paused");
            close_task(conn, id);
        }
        _ => return Err("未知操作".to_string()),
    }
    vault::store_payload(
        id,
        &item,
        if new_expiry.is_empty() { None } else { Some(&new_expiry) },
        conn,
        state,
    )?;
    crate::api::reminders::sync(conn).ok();
    Ok(json!({ "ok": true }))
}
