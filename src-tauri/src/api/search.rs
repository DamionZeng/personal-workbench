use crate::api::vault;
use crate::{db, util, AppState};
use rusqlite::params;
use serde_json::{json, Value};
use tauri::State;

pub fn mask_title(title: &str) -> String {
    let chars: Vec<char> = title.chars().collect();
    if chars.len() <= 2 {
        format!("{}*", chars.first().map(|c| c.to_string()).unwrap_or_default())
    } else {
        format!("{}***{}", chars[0], chars[chars.len() - 1])
    }
}

fn snippet(text: &str, q: &str) -> Option<String> {
    let ql = q.to_lowercase();
    for line in text.lines() {
        if line.to_lowercase().contains(&ql) {
            let s: String = line.trim().chars().take(80).collect();
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    None
}

fn score_of(title: &str, body: &str, tags: &[String], q: &str) -> Option<(i64, Option<String>)> {
    let ql = q.to_lowercase();
    let tl = title.to_lowercase();
    if tl == ql {
        return Some((100, None));
    }
    if tl.starts_with(&ql) {
        return Some((80, None));
    }
    if tl.contains(&ql) {
        return Some((60, None));
    }
    if let Some(s) = snippet(body, q) {
        return Some((40, Some(s)));
    }
    if tags.iter().any(|t| t.to_lowercase().contains(&ql)) {
        return Some((20, None));
    }
    None
}

fn field_value(item: &Value, key: &str) -> Option<String> {
    item.get("fields")
        .and_then(|f| f.as_array())
        .and_then(|arr| arr.iter().find(|x| x.get("key").and_then(|k| k.as_str()) == Some(key)))
        .and_then(|x| x.get("value"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

pub fn vault_search_text(item: &Value) -> (String, Vec<String>) {
    let body = item
        .get("fields")
        .and_then(|f| f.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|x| x.get("kind").and_then(|k| k.as_str()) != Some("password"))
                .map(|x| {
                    format!(
                        "{} {}",
                        x.get("label").and_then(|v| v.as_str()).unwrap_or(""),
                        x.get("value").and_then(|v| v.as_str()).unwrap_or("")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    let extra = item
        .get("notes")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    (format!("{}\n{}", body, extra), vec![])
}

#[tauri::command]
pub fn global_search(state: State<'_, AppState>, q: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let q = q.trim().to_string();
    if q.is_empty() {
        return Ok(json!({
            "tasks": [], "notes": [], "vault": [], "expiry": [], "clipboard": [], "tags": [],
            "sheets": [], "files": [],
            "vault_locked": !vault::is_unlocked(&state),
            "vault_count": vault::vault_count(&conn),
        }));
    }
    let mut tasks: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, notes, updated_at FROM tasks WHERE deleted_at IS NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        }) {
            for (id, title, notes, updated) in rows.flatten() {
                let tags = db::record_tags(&conn, "task", &id);
                if let Some((score, snip)) = score_of(&title, &notes, &tags, &q) {
                    tasks.push(json!({ "id": id, "title": title, "snippet": snip, "score": score, "updated_at": updated, "tags": tags }));
                }
            }
        }
    }
    tasks.sort_by(|a, b| {
        b["score"].as_i64().cmp(&a["score"].as_i64()).then_with(|| {
            b["updated_at"].as_str().cmp(&a["updated_at"].as_str())
        })
    });
    tasks.truncate(50);

    let mut notes: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, body, updated_at FROM notes WHERE deleted_at IS NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        }) {
            for (id, title, body, updated) in rows.flatten() {
                let tags = db::record_tags(&conn, "note", &id);
                if let Some((score, snip)) = score_of(&title, &body, &tags, &q) {
                    notes.push(json!({ "id": id, "title": title, "snippet": snip, "score": score, "updated_at": updated, "tags": tags }));
                }
            }
        }
    }
    notes.sort_by(|a, b| {
        b["score"].as_i64().cmp(&a["score"].as_i64()).then_with(|| {
            b["updated_at"].as_str().cmp(&a["updated_at"].as_str())
        })
    });
    notes.truncate(50);

    let mut vault_hits: Vec<Value> = vec![];
    let unlocked = vault::is_unlocked(&state);
    if unlocked {
        if let Ok(items) = vault::vault_list_inner(&conn, &state) {
            for item in items {
                let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("");
                let tags = item
                    .get("tags")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect::<Vec<_>>())
                    .unwrap_or_default();
                let (body, _) = vault_search_text(&item);
                if let Some((score, snip)) = score_of(title, &body, &tags, &q) {
                    vault_hits.push(json!({
                        "id": item.get("id"),
                        "title": title,
                        "snippet": if snip.is_some() { json!("包含匹配内容") } else { json!(null) },
                        "score": score,
                        "type": item.get("type"),
                        "updated_at": item.get("updated_at"),
                        "tags": tags,
                    }));
                }
            }
        }
    }
    vault_hits.sort_by(|a, b| b["score"].as_i64().cmp(&a["score"].as_i64()));
    vault_hits.truncate(50);

    let mut expiries: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, notes, date FROM expiry_items WHERE deleted_at IS NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        }) {
            for (id, title, notes, date) in rows.flatten() {
                let tags = db::record_tags(&conn, "expiry", &id);
                if let Some((score, snip)) = score_of(&title, &notes, &tags, &q) {
                    expiries.push(json!({ "id": id, "title": title, "snippet": snip, "score": score, "date": date, "tags": tags }));
                }
            }
        }
    }
    expiries.sort_by(|a, b| b["score"].as_i64().cmp(&a["score"].as_i64()));
    expiries.truncate(50);

    let mut clips: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, content, created_at FROM clipboard ORDER BY created_at DESC LIMIT 500",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        }) {
            for (id, content, created) in rows.flatten() {
                if content.to_lowercase().contains(&q.to_lowercase()) {
                    clips.push(json!({
                        "id": id,
                        "title": content.chars().take(40).collect::<String>(),
                        "snippet": content.chars().take(80).collect::<String>(),
                        "score": 40,
                        "created_at": created,
                    }));
                }
            }
        }
    }
    clips.truncate(50);

    let mut tags: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare("SELECT id, name FROM tags WHERE name LIKE ?1 LIMIT 20") {
        if let Ok(rows) = stmt.query_map(params![format!("%{}%", q)], |r| {
            Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)? }))
        }) {
            tags.extend(rows.flatten());
        }
    }

    // 表格：匹配表名，或表内任意单元格
    let mut sheets: Vec<Value> = vec![];
    let ql = q.to_lowercase();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, columns, updated_at FROM sheet_tables WHERE deleted_at IS NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        }) {
            for (id, title, cols_json, updated) in rows.flatten() {
                let mut score = 0i64;
                let mut snip: Option<String> = None;
                if title.to_lowercase().contains(&ql) {
                    score = 60;
                } else {
                    let columns: Value = serde_json::from_str(&cols_json).unwrap_or(json!([]));
                    let mut names: std::collections::HashMap<String, String> =
                        std::collections::HashMap::new();
                    if let Some(arr) = columns.as_array() {
                        for c in arr {
                            if let (Some(k), Some(n)) =
                                (c["key"].as_str(), c["name"].as_str())
                            {
                                names.insert(k.to_string(), n.to_string());
                            }
                        }
                    }
                    if let Ok(mut rstmt) = conn.prepare(
                        "SELECT cells FROM sheet_rows WHERE table_id = ?1
                         AND deleted_at IS NULL ORDER BY sort_order LIMIT 2000",
                    ) {
                        if let Ok(cells_rows) =
                            rstmt.query_map(params![id], |r| r.get::<_, String>(0))
                        {
                            'scan: for cells in cells_rows.flatten() {
                                let parsed: Value =
                                    serde_json::from_str(&cells).unwrap_or(json!({}));
                                if let Some(map) = parsed.as_object() {
                                    for (k, v) in map {
                                        let text = v.as_str().unwrap_or("");
                                        if text.to_lowercase().contains(&ql) {
                                            let col = names
                                                .get(k)
                                                .cloned()
                                                .unwrap_or_else(|| k.clone());
                                            let val: String = text.chars().take(50).collect();
                                            snip = Some(format!("{}：{}", col, val));
                                            score = 40;
                                            break 'scan;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if score == 0 {
                    continue;
                }
                let row_count: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sheet_rows WHERE table_id = ?1 AND deleted_at IS NULL",
                        params![id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                sheets.push(json!({
                    "id": id,
                    "title": title,
                    "snippet": snip,
                    "score": score,
                    "updated_at": updated,
                    "row_count": row_count,
                }));
            }
        }
    }
    sheets.sort_by(|a, b| {
        b["score"].as_i64().cmp(&a["score"].as_i64()).then_with(|| {
            b["updated_at"].as_str().cmp(&a["updated_at"].as_str())
        })
    });
    sheets.truncate(50);

    // 文件：匹配名称、路径或备注
    let mut files: Vec<Value> = vec![];
    let no_tags: Vec<String> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, name, path, notes, ext, updated_at FROM files WHERE deleted_at IS NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        }) {
            for (id, name, path, notes, ext, updated) in rows.flatten() {
                let body = format!("{}\n{}", path, notes);
                if let Some((score, snip)) = score_of(&name, &body, &no_tags, &q) {
                    files.push(json!({
                        "id": id,
                        "name": name,
                        "snippet": snip,
                        "score": score,
                        "path": path,
                        "ext": ext,
                        "updated_at": updated,
                    }));
                }
            }
        }
    }
    files.sort_by(|a, b| {
        b["score"].as_i64().cmp(&a["score"].as_i64()).then_with(|| {
            b["updated_at"].as_str().cmp(&a["updated_at"].as_str())
        })
    });
    files.truncate(50);

    Ok(json!({
        "tasks": tasks,
        "notes": notes,
        "vault": vault_hits,
        "expiry": expiries,
        "clipboard": clips,
        "tags": tags,
        "sheets": sheets,
        "files": files,
        "vault_locked": !unlocked,
        "vault_count": vault::vault_count(&conn),
    }))
}

#[tauri::command]
pub fn search_history_add(state: State<'_, AppState>, query: String) -> Result<Value, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Ok(json!({ "ok": true }));
    }
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM search_history WHERE query=?1", params![query])
        .ok();
    conn.execute(
        "INSERT INTO search_history(id, query, created_at) VALUES(?1, ?2, ?3)",
        params![util::new_id(), query, util::now()],
    )
    .ok();
    conn.execute(
        "DELETE FROM search_history WHERE id NOT IN (SELECT id FROM search_history ORDER BY created_at DESC LIMIT 10)",
        [],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub fn search_history_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare("SELECT id, query FROM search_history ORDER BY created_at DESC LIMIT 10")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok(json!({ "id": r.get::<_, String>(0)?, "query": r.get::<_, String>(1)? })))
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.flatten().collect::<Vec<_>>()))
}

#[tauri::command]
pub fn search_history_clear(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM search_history", []).ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub fn search_history_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM search_history WHERE id=?1", params![id])
        .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub fn dashboard(state: State<'_, AppState>, days: Option<u32>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let today = util::today();

    let mut today_tasks: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, due_date, due_time, priority, status, sort_order FROM tasks
         WHERE deleted_at IS NULL AND (
           (status='todo' AND due_date IS NOT NULL AND due_date <= ?1)
           OR (status='done' AND substr(completed_at,1,10) = ?1)
         )
         ORDER BY (status='done') ASC,
           CASE WHEN status='todo' THEN sort_order END ASC,
           completed_at DESC LIMIT 12",
    ) {
        if let Ok(rows) = stmt.query_map(params![today], |r| {
            let due_date: String = r.get(2)?;
            let status: String = r.get(5)?;
            let overdue = status == "todo" && due_date < today;
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "due_date": due_date,
                "due_time": r.get::<_, Option<String>>(3)?,
                "priority": r.get::<_, i64>(4)?,
                "status": status,
                "sort_order": r.get::<_, f64>(6)?,
                "overdue": overdue,
            }))
        }) {
            today_tasks.extend(rows.flatten());
        }
    }
    let overdue_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM tasks WHERE status='todo' AND deleted_at IS NULL AND due_date IS NOT NULL AND due_date < ?1",
            params![today],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let mut upcoming: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, date, category FROM expiry_items WHERE deleted_at IS NULL AND archived=0",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        }) {
            for (id, title, date, category) in rows.flatten() {
                if let Some(days) = util::days_left(&date) {
                    if (-30..=7).contains(&days) {
                        upcoming.push(json!({ "id": id, "kind": "open", "title": title, "date": date, "category": category, "days": days }));
                    }
                }
            }
        }
    }
    let mut vault_upcoming_count = 0;
    let unlocked = vault::is_unlocked(&state);
    if unlocked {
        if let Ok(items) = vault::vault_list_inner(&conn, &state) {
            for item in items {
                if let Some(date) = item.get("expires_on").and_then(|v| v.as_str()) {
                    if date.is_empty() {
                        continue;
                    }
                    if let Some(days) = util::days_left(date) {
                        if (-30..=7).contains(&days) {
                            upcoming.push(json!({
                                "id": item.get("id"),
                                "kind": "vault",
                                "title": item.get("title"),
                                "date": date,
                                "category": "保险库",
                                "days": days,
                            }));
                        }
                    }
                }
            }
        }
    } else if let Ok(mut stmt) = conn.prepare(
        "SELECT expires_on FROM vault_items WHERE deleted_at IS NULL AND expires_on IS NOT NULL AND expires_on <> ''",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for date in rows.flatten() {
                if let Some(days) = util::days_left(&date) {
                    if (-30..=7).contains(&days) {
                        vault_upcoming_count += 1;
                    }
                }
            }
        }
    }
    upcoming.sort_by_key(|x| x["days"].as_i64().unwrap_or(0));
    upcoming.truncate(5);

    let mut recent_notes: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, updated_at FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 5",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(json!({ "id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?, "updated_at": r.get::<_, String>(2)? }))
        }) {
            recent_notes.extend(rows.flatten());
        }
    }

    let vault_count = vault::vault_count(&conn);
    let recent_vault = if unlocked {
        let items = vault::vault_list_inner(&conn, &state).unwrap_or_default();
        items
            .into_iter()
            .take(3)
            .map(|i| {
                json!({
                    "id": i.get("id"),
                    "title": mask_title(i.get("title").and_then(|v| v.as_str()).unwrap_or("")),
                    "type": i.get("type"),
                })
            })
            .collect::<Vec<_>>()
    } else {
        vec![]
    };

    // 全量数据统计
    let stat = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap_or(0) };
    let stats = json!({
        "tasks_open": stat("SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL AND status='todo'"),
        "tasks_done": stat("SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL AND status='done'"),
        "notes": stat("SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL"),
        "sheets": stat("SELECT COUNT(*) FROM sheet_tables WHERE deleted_at IS NULL"),
        "files": stat("SELECT COUNT(*) FROM files WHERE deleted_at IS NULL"),
        "vault": vault_count,
        "expiry": stat("SELECT COUNT(*) FROM expiry_items WHERE deleted_at IS NULL AND archived=0"),
        "tags": stat("SELECT COUNT(*) FROM tags"),
        "clipboard": stat("SELECT COUNT(*) FROM clipboard"),
    });

    // 近 N 天的新建 / 完成任务数，用于首页图表
    let span = days.unwrap_or(7).clamp(3, 30) as i64;
    let today_date = chrono::Local::now().date_naive();
    let mut weekly: Vec<Value> = Vec::new();
    for i in (0..span).rev() {
        let d = (today_date - chrono::Duration::days(i))
            .format("%Y-%m-%d")
            .to_string();
        let done: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks WHERE status='done' AND deleted_at IS NULL AND substr(completed_at,1,10)=?1",
                params![d],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let created: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL AND substr(created_at,1,10)=?1",
                params![d],
                |r| r.get(0),
            )
            .unwrap_or(0);
        weekly.push(json!({ "date": d, "done": done, "created": created }));
    }

    Ok(json!({
        "today_tasks": today_tasks,
        "overdue_count": overdue_count,
        "upcoming": upcoming,
        "vault_upcoming_count": vault_upcoming_count,
        "recent_notes": recent_notes,
        "weekly": weekly,
        "stats": stats,
        "vault": {
            "initialized": vault::is_initialized(&conn),
            "unlocked": unlocked,
            "count": vault_count,
            "recent": recent_vault,
        },
    }))
}
