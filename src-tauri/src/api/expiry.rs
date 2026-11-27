use crate::api::vault;
use crate::api::subscriptions;
use crate::{db, util, AppState};
use rusqlite::params;
use serde_json::{json, Value};
use tauri::State;

fn expiry_row(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>(0)?,
        "title": r.get::<_, String>(1)?,
        "date": r.get::<_, String>(2)?,
        "category": r.get::<_, String>(3)?,
        "notes": r.get::<_, String>(4)?,
        "archived": r.get::<_, i64>(5)?,
        "kind": "open",
    }))
}

fn group_name(days: i64) -> &'static str {
    if days < 0 {
        "已过期"
    } else if days == 0 {
        "今天"
    } else if days <= 7 {
        "7 天内"
    } else if days <= 30 {
        "30 天内"
    } else {
        "更远"
    }
}

#[tauri::command(async)]
pub fn expiry_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut open: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, date, category, notes, archived FROM expiry_items WHERE deleted_at IS NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| expiry_row(r)) {
            for mut row in rows.flatten() {
                if let Some(date) = row["date"].as_str() {
                    let days = util::days_left(date).unwrap_or(0);
                    let id = row["id"].as_str().unwrap_or("").to_string();
                    let tags = db::record_tags(&conn, "expiry", &id);
                    if let Some(obj) = row.as_object_mut() {
                        obj.insert("days".into(), json!(days));
                        obj.insert("group".into(), json!(group_name(days)));
                        obj.insert("tags".into(), json!(tags));
                    }
                }
                open.push(row);
            }
        }
    }
    open.sort_by_key(|x| x["days"].as_i64().unwrap_or(0));

    let unlocked = vault::is_unlocked(&state);
    let mut secure: Vec<Value> = vec![];
    let mut secure_groups: Vec<Value> = vec![];
    if unlocked {
        if let Ok(items) = vault::vault_list_inner(&conn, &state) {
            for item in items {
                if item.get("type").and_then(|v| v.as_str()) != Some("subscription") {
                    // 订阅另在订阅页展示，这里同样纳入到期视图
                }
                if let Some(date) = item.get("expires_on").and_then(|v| v.as_str()) {
                    if date.is_empty() {
                        continue;
                    }
                    let days = util::days_left(date).unwrap_or(0);
                    secure.push(json!({
                        "id": item.get("id"),
                        "title": item.get("title"),
                        "date": date,
                        "category": item.get("type").and_then(|v| v.as_str()).unwrap_or("vault"),
                        "notes": "",
                        "archived": 0,
                        "kind": "vault",
                        "days": days,
                        "group": group_name(days),
                        "tags": item.get("tags"),
                    }));
                }
            }
            secure.sort_by_key(|x| x["days"].as_i64().unwrap_or(0));
        }
    } else {
        use std::collections::BTreeMap;
        let mut groups: BTreeMap<i64, i64> = BTreeMap::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT expires_on FROM vault_items WHERE deleted_at IS NULL AND expires_on IS NOT NULL AND expires_on <> ''",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for date in rows.flatten() {
                    if let Some(days) = util::days_left(&date) {
                        *groups.entry(days).or_insert(0) += 1;
                    }
                }
            }
        }
        for (days, count) in groups {
            secure_groups.push(json!({
                "days": days,
                "count": count,
                "group": group_name(days),
            }));
        }
    }

    Ok(json!({
        "open": open,
        "secure": secure,
        "secure_groups": secure_groups,
        "vault_locked": !unlocked,
        "vault_count": vault::vault_count(&conn),
    }))
}

#[tauri::command(async)]
pub fn expiry_create(state: State<'_, AppState>, payload: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let title = payload.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let date = payload.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if title.is_empty() {
        return Err("标题不能为空".to_string());
    }
    if util::parse_date(&date).is_none() {
        return Err("到期日期无效".to_string());
    }
    let id = util::new_id();
    let now = util::now();
    conn.execute(
        "INSERT INTO expiry_items(id, title, date, category, notes, created_at, updated_at) VALUES(?1,?2,?3,?4,?5,?6,?6)",
        params![id, title, date, payload.get("category").and_then(|v| v.as_str()).unwrap_or("其他"), payload.get("notes").and_then(|v| v.as_str()).unwrap_or(""), now],
    ).map_err(|e| e.to_string())?;
    let tags: Vec<String> = payload.get("tags").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
    db::set_record_tags(&conn, "expiry", &id, &tags).ok();
    crate::api::reminders::sync(&conn).ok();
    Ok(json!({ "id": id }))
}

#[tauri::command(async)]
pub fn expiry_update(state: State<'_, AppState>, id: String, payload: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let title = payload.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let date = payload.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if title.is_empty() {
        return Err("标题不能为空".to_string());
    }
    if util::parse_date(&date).is_none() {
        return Err("到期日期无效".to_string());
    }
    conn.execute(
        "UPDATE expiry_items SET title=?1, date=?2, category=?3, notes=?4, updated_at=?5 WHERE id=?6",
        params![title, date, payload.get("category").and_then(|v| v.as_str()).unwrap_or("其他"), payload.get("notes").and_then(|v| v.as_str()).unwrap_or(""), util::now(), id],
    ).map_err(|e| e.to_string())?;
    if let Some(tags) = payload.get("tags") {
        let tags: Vec<String> = tags.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
        db::set_record_tags(&conn, "expiry", &id, &tags).ok();
    }
    crate::api::reminders::sync(&conn).ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn expiry_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE expiry_items SET deleted_at=?1 WHERE id=?2", params![util::now(), id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn expiry_restore(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE expiry_items SET deleted_at=NULL WHERE id=?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn expiry_archive(state: State<'_, AppState>, id: String, kind: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    if kind == "vault" {
        conn.execute("UPDATE vault_items SET archived=1 WHERE id=?1", params![id])
            .map_err(|e| e.to_string())?;
    } else {
        conn.execute("UPDATE expiry_items SET archived=1 WHERE id=?1", params![id])
            .map_err(|e| e.to_string())?;
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn expiry_to_task(state: State<'_, AppState>, id: String, kind: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let (title, date) = if kind == "vault" {
        let item = vault::load_payload(&id, &conn, &state)?;
        (
            format!("处理到期：{}", item.get("title").and_then(|v| v.as_str()).unwrap_or("保险库项目")),
            item.get("expires_on").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        )
    } else {
        conn.query_row("SELECT title, date FROM expiry_items WHERE id=?1", params![id], |r| {
            Ok((format!("处理到期：{}", r.get::<_, String>(0)?), r.get::<_, String>(1)?))
        })
        .map_err(|_| "到期项不存在".to_string())?
    };
    let task_id = util::new_id();
    let now = util::now();
    conn.execute(
        "INSERT INTO tasks(id,title,notes,priority,due_date,status,subtasks,sort_order,created_at,updated_at,ref_type,ref_id)
         VALUES(?1,?2,'由到期项生成',1,?3,'todo','[]',100,?4,?4,?5,?6)",
        params![task_id, title, if date.is_empty() { None } else { Some(date) }, now, kind, id],
    ).map_err(|e| e.to_string())?;
    crate::api::reminders::sync(&conn).ok();
    Ok(json!({ "id": task_id }))
}

#[tauri::command(async)]
pub fn subscription_action(state: State<'_, AppState>, id: String, action: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let result = subscriptions::apply_action(&conn, &state, &id, &action);
    drop(conn);
    if let Ok(c) = state.db.lock() {
        subscriptions::sync(&c, &state);
    }
    result
}

#[tauri::command(async)]
pub fn subscription_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    if !vault::is_unlocked(&state) {
        return Ok(json!({ "locked": true, "items": [] }));
    }
    let items = vault::vault_list_inner(&conn, &state)?;
    let subs: Vec<Value> = items
        .into_iter()
        .filter(|i| i.get("type").and_then(|v| v.as_str()) == Some("subscription"))
        .collect();
    Ok(json!({ "locked": false, "items": subs }))
}
