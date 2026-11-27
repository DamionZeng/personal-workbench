use crate::{db, util, AppState};
use rusqlite::{params, Connection, Row};
use serde_json::{json, Value};
use tauri::State;

fn row_to_task(r: &Row) -> rusqlite::Result<Value> {
    let subtasks_str: String = r.get("subtasks")?;
    let subtasks: Value = serde_json::from_str(&subtasks_str).unwrap_or(json!([]));
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "title": r.get::<_, String>("title")?,
        "notes": r.get::<_, String>("notes")?,
        "list_id": r.get::<_, Option<String>>("list_id")?,
        "priority": r.get::<_, i64>("priority")?,
        "due_date": r.get::<_, Option<String>>("due_date")?,
        "due_time": r.get::<_, Option<String>>("due_time")?,
        "remind_offset": r.get::<_, i64>("remind_offset")?,
        "repeat_rule": r.get::<_, Option<String>>("repeat_rule")?,
        "status": r.get::<_, String>("status")?,
        "subtasks": subtasks,
        "sort_order": r.get::<_, f64>("sort_order")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
        "completed_at": r.get::<_, Option<String>>("completed_at")?,
        "deleted_at": r.get::<_, Option<String>>("deleted_at")?,
        "archived": r.get::<_, i64>("archived")?,
        "ref_type": r.get::<_, Option<String>>("ref_type")?,
        "ref_id": r.get::<_, Option<String>>("ref_id")?,
    }))
}

fn attach_tags(conn: &Connection, task: &mut Value) {
    if let Some(id) = task.get("id").and_then(|v| v.as_str()) {
        let tags = db::record_tags(conn, "task", id);
        if let Some(obj) = task.as_object_mut() {
            obj.insert("tags".into(), json!(tags));
        }
    }
}

const SELECT_ALL: &str = "SELECT * FROM tasks";

fn query_tasks(conn: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Vec<Value> {
    let mut out = vec![];
    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(_) => return out,
    };
    let rows = stmt.query_map(args, |r| row_to_task(r));
    if let Ok(iter) = rows {
        for row in iter.flatten() {
            out.push(row);
        }
    }
    out
}

fn priority_rank(p: i64) -> i64 {
    p
}

fn sort_tasks(tasks: &mut Vec<Value>, sort: &str) {
    match sort {
        "manual" => tasks.sort_by(|a, b| {
            let sa = a["sort_order"].as_f64().unwrap_or(0.0);
            let sb = b["sort_order"].as_f64().unwrap_or(0.0);
            sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
        }),
        "priority" => tasks.sort_by(|a, b| {
            let pa = priority_rank(a["priority"].as_i64().unwrap_or(0));
            let pb = priority_rank(b["priority"].as_i64().unwrap_or(0));
            pb.cmp(&pa).then_with(|| {
                let da = a["due_date"].as_str().unwrap_or("9999");
                let db_ = b["due_date"].as_str().unwrap_or("9999");
                da.cmp(db_)
            })
        }),
        "created" => tasks.sort_by(|a, b| {
            let ca = a["created_at"].as_str().unwrap_or("");
            let cb = b["created_at"].as_str().unwrap_or("");
            cb.cmp(ca)
        }),
        _ => tasks.sort_by(|a, b| {
            let da = a["due_date"].as_str().unwrap_or("9999-99-99");
            let db_ = b["due_date"].as_str().unwrap_or("9999-99-99");
            da.cmp(db_).then_with(|| {
                let ca = a["created_at"].as_str().unwrap_or("");
                let cb = b["created_at"].as_str().unwrap_or("");
                cb.cmp(ca)
            })
        }),
    }
}

#[tauri::command(async)]
pub fn task_list(state: State<'_, AppState>, filter: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let view = filter.get("view").and_then(|v| v.as_str()).unwrap_or("today");
    let sort = filter
        .get("sort")
        .and_then(|v| v.as_str())
        .unwrap_or("due");
    let today = util::today();
    let week_end = util::date_add_days(&today, 7).unwrap_or_else(|| today.clone());
    let mut tasks: Vec<Value> = match view {
        "trash" => query_tasks(&conn, &format!("{} WHERE deleted_at IS NOT NULL ORDER BY updated_at DESC", SELECT_ALL), &[]),
        "completed" => query_tasks(
            &conn,
            &format!(
                "{} WHERE status = 'done' AND deleted_at IS NULL AND completed_at >= ?1",
                SELECT_ALL
            ),
            &[&util::date_add_days(&today, -30).unwrap_or_default()],
        ),
        "inbox" => query_tasks(
            &conn,
            &format!(
                "{} WHERE status = 'todo' AND deleted_at IS NULL AND list_id IS NULL",
                SELECT_ALL
            ),
            &[],
        ),
        "week" => query_tasks(
            &conn,
            &format!(
                "{} WHERE status = 'todo' AND deleted_at IS NULL AND due_date IS NOT NULL AND due_date >= ?1 AND due_date <= ?2",
                SELECT_ALL
            ),
            &[&today, &week_end],
        ),
        "all" => query_tasks(
            &conn,
            &format!("{} WHERE status = 'todo' AND deleted_at IS NULL", SELECT_ALL),
            &[],
        ),
        "list" => {
            let list_id = filter
                .get("list_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            query_tasks(
                &conn,
                &format!(
                    "{} WHERE status = 'todo' AND deleted_at IS NULL AND list_id = ?1",
                    SELECT_ALL
                ),
                &[&list_id],
            )
        }
        _ => query_tasks(
            &conn,
            &format!(
                "{} WHERE status = 'todo' AND deleted_at IS NULL AND (due_date IS NULL OR due_date <= ?1)",
                SELECT_ALL
            ),
            &[&today],
        ),
    };

    if let Some(tag) = filter.get("tag").and_then(|v| v.as_str()) {
        if !tag.is_empty() {
            tasks.retain(|t| {
                t.get("id")
                    .and_then(|v| v.as_str())
                    .map(|id| db::has_tag(&conn, "task", id, tag))
                    .unwrap_or(false)
            });
        }
    }
    if let Some(q) = filter.get("q").and_then(|v| v.as_str()) {
        if !q.is_empty() {
            let q = q.to_lowercase();
            tasks.retain(|t| {
                t["title"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&q)
                    || t["notes"]
                        .as_str()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains(&q)
            });
        }
    }

    sort_tasks(&mut tasks, sort);
    for t in tasks.iter_mut() {
        attach_tags(&conn, t);
    }
    Ok(json!(tasks))
}

#[tauri::command(async)]
pub fn task_get(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut tasks = query_tasks(
        &conn,
        &format!("{} WHERE id = ?1", SELECT_ALL),
        &[&id],
    );
    let mut task = tasks.pop().ok_or_else(|| "任务不存在".to_string())?;
    attach_tags(&conn, &mut task);
    Ok(task)
}

fn next_sort_order(conn: &Connection) -> f64 {
    conn.query_row(
        "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tasks",
        [],
        |r| r.get(0),
    )
    .unwrap_or(1.0)
}

fn tags_from(value: &Value) -> Vec<String> {
    value
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

#[tauri::command(async)]
pub fn task_create(state: State<'_, AppState>, payload: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let title = payload
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if title.is_empty() {
        return Err("标题不能为空".to_string());
    }
    if title.chars().count() > 200 {
        return Err("标题不能超过 200 字".to_string());
    }
    let id = util::new_id();
    let now = util::now();
    let subtasks = payload
        .get("subtasks")
        .cloned()
        .unwrap_or_else(|| json!([]));
    conn.execute(
        "INSERT INTO tasks(id, title, notes, list_id, priority, due_date, due_time, remind_offset, repeat_rule, status, subtasks, sort_order, created_at, updated_at, ref_type, ref_id)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'todo',?10,?11,?12,?12,?13,?14)",
        params![
            id,
            title,
            payload.get("notes").and_then(|v| v.as_str()).unwrap_or(""),
            payload.get("list_id").and_then(|v| v.as_str()),
            payload.get("priority").and_then(|v| v.as_i64()).unwrap_or(0),
            payload.get("due_date").and_then(|v| v.as_str()),
            payload.get("due_time").and_then(|v| v.as_str()),
            payload.get("remind_offset").and_then(|v| v.as_i64()).unwrap_or(0),
            payload.get("repeat_rule").and_then(|v| v.as_str()),
            subtasks.to_string(),
            next_sort_order(&conn),
            now,
            payload.get("ref_type").and_then(|v| v.as_str()),
            payload.get("ref_id").and_then(|v| v.as_str()),
        ],
    )
    .map_err(|e| e.to_string())?;
    db::set_record_tags(&conn, "task", &id, &tags_from(&payload)).map_err(|e| e.to_string())?;
    crate::api::reminders::sync(&conn).ok();
    let mut tasks = query_tasks(&conn, &format!("{} WHERE id = ?1", SELECT_ALL), &[&id]);
    let mut task = tasks.pop().unwrap();
    attach_tags(&conn, &mut task);
    Ok(task)
}

#[tauri::command(async)]
pub fn task_update(state: State<'_, AppState>, id: String, payload: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let existing: Option<String> = conn
        .query_row("SELECT title FROM tasks WHERE id = ?1", params![id], |r| {
            r.get(0)
        })
        .ok();
    if existing.is_none() {
        return Err("任务不存在".to_string());
    }
    let title = payload
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if title.is_empty() {
        return Err("标题不能为空".to_string());
    }
    if title.chars().count() > 200 {
        return Err("标题不能超过 200 字".to_string());
    }
    let subtasks = payload
        .get("subtasks")
        .cloned()
        .unwrap_or_else(|| json!([]));
    conn.execute(
        "UPDATE tasks SET title=?1, notes=?2, list_id=?3, priority=?4, due_date=?5, due_time=?6,
         remind_offset=?7, repeat_rule=?8, subtasks=?9, updated_at=?10 WHERE id=?11",
        params![
            title,
            payload.get("notes").and_then(|v| v.as_str()).unwrap_or(""),
            payload.get("list_id").and_then(|v| v.as_str()),
            payload.get("priority").and_then(|v| v.as_i64()).unwrap_or(0),
            payload.get("due_date").and_then(|v| v.as_str()),
            payload.get("due_time").and_then(|v| v.as_str()),
            payload.get("remind_offset").and_then(|v| v.as_i64()).unwrap_or(0),
            payload.get("repeat_rule").and_then(|v| v.as_str()),
            subtasks.to_string(),
            util::now(),
            id,
        ],
    )
    .map_err(|e| e.to_string())?;
    db::set_record_tags(&conn, "task", &id, &tags_from(&payload)).map_err(|e| e.to_string())?;
    crate::api::reminders::sync(&conn).ok();
    let mut tasks = query_tasks(&conn, &format!("{} WHERE id = ?1", SELECT_ALL), &[&id]);
    let mut task = tasks.pop().unwrap();
    attach_tags(&conn, &mut task);
    Ok(task)
}

#[tauri::command(async)]
pub fn task_toggle(state: State<'_, AppState>, id: String, done: bool) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let now = util::now();
    if done {
        let (repeat_rule, due_date, due_time, title, notes, list_id, priority, remind_offset, subtasks, ref_type, ref_id):
            (Option<String>, Option<String>, Option<String>, String, String, Option<String>, i64, i64, String, Option<String>, Option<String>) =
            conn.query_row(
                "SELECT repeat_rule, due_date, due_time, title, notes, list_id, priority, remind_offset, subtasks, ref_type, ref_id FROM tasks WHERE id=?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?)),
            ).map_err(|_| "任务不存在".to_string())?;
        conn.execute(
            "UPDATE tasks SET status='done', completed_at=?1, updated_at=?1 WHERE id=?2",
            params![now, id],
        )
        .map_err(|e| e.to_string())?;
        let mut next_id: Option<String> = None;
        if let (Some(rule), Some(due)) = (repeat_rule, due_date) {
            if let Some(next_date) = util::next_repeat(&due, &rule) {
                let nid = util::new_id();
                let mut sub: Value = serde_json::from_str(&subtasks).unwrap_or(json!([]));
                if let Some(arr) = sub.as_array_mut() {
                    for s in arr.iter_mut() {
                        if let Some(obj) = s.as_object_mut() {
                            obj.insert("done".into(), json!(false));
                        }
                    }
                }
                conn.execute(
                    "INSERT INTO tasks(id,title,notes,list_id,priority,due_date,due_time,remind_offset,repeat_rule,status,subtasks,sort_order,created_at,updated_at,ref_type,ref_id)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'todo',?10,?11,?12,?12,?13,?14)",
                    params![nid, title, notes, list_id, priority, next_date, due_time, remind_offset, rule, sub.to_string(), next_sort_order(&conn), now, ref_type, ref_id],
                ).ok();
                let tags = db::record_tags(&conn, "task", &id);
                db::set_record_tags(&conn, "task", &nid, &tags).ok();
                next_id = Some(nid);
            }
        }
        crate::api::reminders::sync(&conn).ok();
        Ok(json!({ "ok": true, "next_id": next_id }))
    } else {
        conn.execute(
            "UPDATE tasks SET status='todo', completed_at=NULL, updated_at=?1 WHERE id=?2",
            params![now, id],
        )
        .map_err(|e| e.to_string())?;
        crate::api::reminders::sync(&conn).ok();
        Ok(json!({ "ok": true }))
    }
}

#[tauri::command(async)]
pub fn task_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE tasks SET deleted_at=?1, updated_at=?1 WHERE id=?2",
        params![util::now(), id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM reminders WHERE record_type='task' AND record_id=?1 AND fired_at IS NULL",
        params![id],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn task_restore(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let list_id: Option<String> = conn
        .query_row("SELECT list_id FROM tasks WHERE id=?1", params![id], |r| {
            r.get(0)
        })
        .unwrap_or(None);
    let valid_list = list_id.filter(|l| {
        conn.query_row("SELECT 1 FROM lists WHERE id=?1", params![l], |_| Ok(()))
            .is_ok()
    });
    conn.execute(
        "UPDATE tasks SET deleted_at=NULL, list_id=?1, updated_at=?2 WHERE id=?3",
        params![valid_list, util::now(), id],
    )
    .map_err(|e| e.to_string())?;
    crate::api::reminders::sync(&conn).ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn task_purge(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM tasks WHERE id=?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM record_tags WHERE record_type='task' AND record_id=?1",
        params![id],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn task_reorder(state: State<'_, AppState>, id: String, sort_order: f64) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE tasks SET sort_order=?1, updated_at=?2 WHERE id=?3",
        params![sort_order, util::now(), id],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn lists_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT l.id, l.name, l.sort_order,
                (SELECT COUNT(*) FROM tasks t WHERE t.list_id=l.id AND t.status='todo' AND t.deleted_at IS NULL) as cnt
             FROM lists l ORDER BY l.sort_order ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "sort_order": r.get::<_, f64>(2)?,
                "count": r.get::<_, i64>(3)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.filter_map(|x| x.ok()).collect::<Vec<_>>()))
}

#[tauri::command(async)]
pub fn list_create(state: State<'_, AppState>, name: String) -> Result<Value, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("清单名不能为空".to_string());
    }
    let conn = state.db.lock().unwrap();
    let id = util::new_id();
    let order: f64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM lists",
            [],
            |r| r.get(0),
        )
        .unwrap_or(1.0);
    conn.execute(
        "INSERT INTO lists(id, name, sort_order, created_at) VALUES(?1, ?2, ?3, ?4)",
        params![id, name, order, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "id": id, "name": name, "sort_order": order, "count": 0 }))
}

#[tauri::command(async)]
pub fn list_rename(state: State<'_, AppState>, id: String, name: String) -> Result<Value, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("清单名不能为空".to_string());
    }
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE lists SET name=?1 WHERE id=?2", params![name, id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn list_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE tasks SET list_id=NULL WHERE list_id=?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM lists WHERE id=?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn trash_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut out: Vec<Value> = vec![];
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, deleted_at FROM tasks WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "type": "task",
                "type_label": "任务",
                "deleted_at": r.get::<_, String>(2)?,
            }))
        }) {
            out.extend(rows.flatten());
        }
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, deleted_at FROM notes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "type": "note",
                "type_label": "备忘",
                "deleted_at": r.get::<_, String>(2)?,
            }))
        }) {
            out.extend(rows.flatten());
        }
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, expires_on, deleted_at FROM vault_items WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": "保险库条目",
                "type": "vault",
                "type_label": "保险库",
                "deleted_at": r.get::<_, Option<String>>(2)?,
            }))
        }) {
            out.extend(rows.flatten());
        }
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, deleted_at FROM expiry_items WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "type": "expiry",
                "type_label": "到期项",
                "deleted_at": r.get::<_, String>(2)?,
            }))
        }) {
            out.extend(rows.flatten());
        }
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, deleted_at FROM sheet_tables WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "type": "sheet",
                "type_label": "表格",
                "deleted_at": r.get::<_, String>(2)?,
            }))
        }) {
            out.extend(rows.flatten());
        }
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, name, deleted_at FROM files WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "type": "file",
                "type_label": "文件",
                "deleted_at": r.get::<_, String>(2)?,
            }))
        }) {
            out.extend(rows.flatten());
        }
    }
    Ok(json!(out))
}

#[tauri::command(async)]
pub fn trash_restore(state: State<'_, AppState>, id: String, record_type: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    match record_type.as_str() {
        "task" => crate::api::tasks::task_restore_inner(&conn, &id),
        "note" => conn.execute(
            "UPDATE notes SET deleted_at=NULL WHERE id=?1",
            params![id],
        ).map(|_| ()).map_err(|e| e.to_string()),
        "vault" => conn.execute(
            "UPDATE vault_items SET deleted_at=NULL WHERE id=?1",
            params![id],
        ).map(|_| ()).map_err(|e| e.to_string()),
        "expiry" => conn.execute(
            "UPDATE expiry_items SET deleted_at=NULL WHERE id=?1",
            params![id],
        ).map(|_| ()).map_err(|e| e.to_string()),
        "file" => conn.execute(
            "UPDATE files SET deleted_at=NULL WHERE id=?1",
            params![id],
        ).map(|_| ()).map_err(|e| e.to_string()),
        "sheet" => {
            conn.execute(
                "UPDATE sheet_tables SET deleted_at=NULL WHERE id=?1",
                params![id],
            ).map(|_| ()).map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE sheet_rows SET deleted_at=NULL WHERE table_id=?1",
                params![id],
            ).map(|_| ()).map_err(|e| e.to_string())
        }
        _ => Err("未知类型".to_string()),
    }?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn trash_purge(state: State<'_, AppState>, id: String, record_type: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    match record_type.as_str() {
        "task" => { conn.execute("DELETE FROM tasks WHERE id=?1", params![id]).ok(); }
        "note" => {
            if let Ok(body) = conn.query_row(
                "SELECT body FROM notes WHERE id=?1",
                params![id],
                |r| r.get::<_, String>(0),
            ) {
                for name in crate::api::notes::asset_names_in(&body) {
                    std::fs::remove_file(state.data_dir.join("assets").join(name)).ok();
                }
            }
            conn.execute("DELETE FROM notes WHERE id=?1", params![id]).ok();
        }
        "vault" => { conn.execute("DELETE FROM vault_items WHERE id=?1", params![id]).ok(); }
        "expiry" => { conn.execute("DELETE FROM expiry_items WHERE id=?1", params![id]).ok(); }
        "file" => { conn.execute("DELETE FROM files WHERE id=?1", params![id]).ok(); }
        "sheet" => {
            conn.execute("DELETE FROM sheet_rows WHERE table_id=?1", params![id]).ok();
            conn.execute("DELETE FROM sheet_tables WHERE id=?1", params![id]).ok();
        }
        _ => {}
    };
    conn.execute(
        "DELETE FROM record_tags WHERE record_id=?1",
        params![id],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

pub fn task_restore_inner(conn: &Connection, id: &str) -> Result<(), String> {
    let list_id: Option<String> = conn
        .query_row("SELECT list_id FROM tasks WHERE id=?1", params![id], |r| {
            r.get(0)
        })
        .unwrap_or(None);
    let valid_list = list_id.filter(|l| {
        conn.query_row("SELECT 1 FROM lists WHERE id=?1", params![l], |_| Ok(()))
            .is_ok()
    });
    conn.execute(
        "UPDATE tasks SET deleted_at=NULL, list_id=?1, updated_at=?2 WHERE id=?3",
        params![valid_list, util::now(), id],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}
