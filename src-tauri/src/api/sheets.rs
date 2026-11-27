use crate::{db, util, AppState};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use tauri::State;

fn parse_json(raw: &str, fallback: Value) -> Value {
    serde_json::from_str(raw).unwrap_or(fallback)
}

fn table_row(conn: &Connection, r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let id: String = r.get("id")?;
    let columns: String = r.get("columns")?;
    let row_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sheet_rows WHERE table_id = ?1 AND deleted_at IS NULL",
            params![id],
            |x| x.get(0),
        )
        .unwrap_or(0);
    Ok(json!({
        "id": id,
        "title": r.get::<_, String>("title")?,
        "columns": parse_json(&columns, json!([])),
        "row_count": row_count,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
        "deleted_at": r.get::<_, Option<String>>("deleted_at")?,
        "tags": db::record_tags(conn, "sheet", &id),
    }))
}

fn row_row(conn: &Connection, r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let cells: String = r.get("cells")?;
    let _ = conn;
    Ok(json!({
        "id": r.get::<_, String>("id")?,
        "table_id": r.get::<_, String>("table_id")?,
        "cells": parse_json(&cells, json!({})),
        "sort_order": r.get::<_, f64>("sort_order")?,
        "created_at": r.get::<_, String>("created_at")?,
        "updated_at": r.get::<_, String>("updated_at")?,
        "deleted_at": r.get::<_, Option<String>>("deleted_at")?,
    }))
}

fn clean_title(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        "未命名表格".to_string()
    } else {
        t.chars().take(100).collect()
    }
}

fn clean_columns(v: Option<&Value>) -> Value {
    let mut out: Vec<Value> = vec![];
    if let Some(arr) = v.and_then(|x| x.as_array()) {
        for (i, c) in arr.iter().take(30).enumerate() {
            let name = c
                .get("name")
                .and_then(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("列 {}", i + 1));
            let key = c
                .get("key")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| util::new_id());
            let kind = c.get("type").and_then(|x| x.as_str()).unwrap_or("text");
            let kind = match kind {
                "number" | "date" | "check" | "link" => kind,
                _ => "text",
            };
            out.push(json!({
                "key": key,
                "name": name.chars().take(40).collect::<String>(),
                "type": kind,
            }));
        }
    }
    json!(out)
}

fn table_columns(conn: &Connection, id: &str) -> Result<Value, String> {
    let raw: String = conn
        .query_row(
            "SELECT columns FROM sheet_tables WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .map_err(|_| "表格不存在".to_string())?;
    Ok(parse_json(&raw, json!([])))
}

#[tauri::command(async)]
pub fn sheet_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT * FROM sheet_tables WHERE deleted_at IS NULL
             ORDER BY updated_at DESC, created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| table_row(&conn, r))
        .map_err(|e| e.to_string())?;
    Ok(json!(rows.flatten().collect::<Vec<Value>>()))
}

#[tauri::command(async)]
pub fn sheet_get(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut tstmt = conn
        .prepare("SELECT * FROM sheet_tables WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    let table = tstmt
        .query_row(params![id], |r| table_row(&conn, r))
        .map_err(|_| "表格不存在".to_string())?;
    let mut rstmt = conn
        .prepare(
            "SELECT * FROM sheet_rows WHERE table_id = ?1 AND deleted_at IS NULL
             ORDER BY sort_order, created_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = rstmt
        .query_map(params![id], |r| row_row(&conn, r))
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "table": table,
        "rows": rows.flatten().collect::<Vec<Value>>(),
    }))
}

#[tauri::command(async)]
pub fn sheet_create(state: State<'_, AppState>, title: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let id = util::new_id();
    let now = util::now();
    let columns = json!([
        { "key": util::new_id(), "name": "名称", "type": "text" },
        { "key": util::new_id(), "name": "备注", "type": "text" },
    ]);
    conn.execute(
        "INSERT INTO sheet_tables(id, title, columns, created_at, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?4)",
        params![id, clean_title(&title), columns.to_string(), now],
    )
    .map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT * FROM sheet_tables WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    let out = stmt
        .query_row(params![id], |r| table_row(&conn, r))
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[tauri::command(async)]
pub fn sheet_update(
    state: State<'_, AppState>,
    id: String,
    payload: Value,
) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    if let Some(title) = payload.get("title").and_then(|v| v.as_str()) {
        conn.execute(
            "UPDATE sheet_tables SET title = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, clean_title(title), util::now()],
        )
        .map_err(|e| e.to_string())?;
    }
    if payload.get("columns").is_some() {
        let columns = clean_columns(payload.get("columns"));
        conn.execute(
            "UPDATE sheet_tables SET columns = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, columns.to_string(), util::now()],
        )
        .map_err(|e| e.to_string())?;
    }
    let mut stmt = conn
        .prepare("SELECT * FROM sheet_tables WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    stmt.query_row(params![id], |r| table_row(&conn, r))
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn sheet_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let now = util::now();
    conn.execute(
        "UPDATE sheet_tables SET deleted_at = ?2 WHERE id = ?1",
        params![id, now],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE sheet_rows SET deleted_at = ?2 WHERE table_id = ?1 AND deleted_at IS NULL",
        params![id, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn sheet_restore(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE sheet_tables SET deleted_at = NULL WHERE id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE sheet_rows SET deleted_at = NULL WHERE table_id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn sheet_purge(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM sheet_rows WHERE table_id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM sheet_tables WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn sheet_row_add(state: State<'_, AppState>, table_id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let _ = table_columns(&conn, &table_id)?;
    let order: f64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM sheet_rows
             WHERE table_id = ?1 AND deleted_at IS NULL",
            params![table_id],
            |r| r.get(0),
        )
        .unwrap_or(1.0);
    let id = util::new_id();
    let now = util::now();
    conn.execute(
        "INSERT INTO sheet_rows(id, table_id, cells, sort_order, created_at, updated_at)
         VALUES(?1, ?2, '{}', ?3, ?4, ?4)",
        params![id, table_id, order, now],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE sheet_tables SET updated_at = ?2 WHERE id = ?1",
        params![table_id, util::now()],
    )
    .ok();
    let mut stmt = conn
        .prepare("SELECT * FROM sheet_rows WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    stmt.query_row(params![id], |r| row_row(&conn, r))
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn sheet_row_update(
    state: State<'_, AppState>,
    id: String,
    cells: Value,
) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let body = if cells.is_object() {
        cells.to_string()
    } else {
        "{}".to_string()
    };
    if body.chars().count() > 200_000 {
        return Err("单行内容过长".to_string());
    }
    let table_id: String = conn
        .query_row(
            "SELECT table_id FROM sheet_rows WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .map_err(|_| "数据行不存在".to_string())?;
    conn.execute(
        "UPDATE sheet_rows SET cells = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, body, util::now()],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE sheet_tables SET updated_at = ?2 WHERE id = ?1",
        params![table_id, util::now()],
    )
    .ok();
    let mut stmt = conn
        .prepare("SELECT * FROM sheet_rows WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    stmt.query_row(params![id], |r| row_row(&conn, r))
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn sheet_row_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let table_id: String = conn
        .query_row(
            "SELECT table_id FROM sheet_rows WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .map_err(|_| "数据行不存在".to_string())?;
    conn.execute(
        "UPDATE sheet_rows SET deleted_at = ?2 WHERE id = ?1",
        params![id, util::now()],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE sheet_tables SET updated_at = ?2 WHERE id = ?1",
        params![table_id, util::now()],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

/// 搜索表名与表内数据，返回命中的表格及首个命中片段
#[tauri::command(async)]
pub fn sheet_search(state: State<'_, AppState>, q: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let key = q.trim().to_lowercase();
    if key.is_empty() {
        return Ok(json!([]));
    }
    let tables: Vec<Value> = {
        let mut stmt = conn
            .prepare(
                "SELECT * FROM sheet_tables WHERE deleted_at IS NULL
                 ORDER BY updated_at DESC, created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| table_row(&conn, r))
            .map_err(|e| e.to_string())?;
        rows.flatten().collect()
    };

    let mut out: Vec<Value> = vec![];
    for mut table in tables {
        let id = table["id"].as_str().unwrap_or("").to_string();
        let title = table["title"].as_str().unwrap_or("").to_string();
        if title.to_lowercase().contains(&key) {
            table["match"] = Value::Null;
            out.push(table);
            continue;
        }
        let mut names: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        if let Some(cols) = table["columns"].as_array() {
            for c in cols {
                if let (Some(k), Some(n)) = (c["key"].as_str(), c["name"].as_str()) {
                    names.insert(k.to_string(), n.to_string());
                }
            }
        }
        let mut hit: Option<Value> = None;
        {
            let mut stmt = conn
                .prepare(
                    "SELECT cells FROM sheet_rows WHERE table_id = ?1 AND deleted_at IS NULL
                     ORDER BY sort_order, created_at",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            'rows: for cells in rows.flatten() {
                let parsed: Value = serde_json::from_str(&cells).unwrap_or(json!({}));
                if let Some(map) = parsed.as_object() {
                    for (k, v) in map {
                        let text = v.as_str().unwrap_or("").to_string();
                        if text.to_lowercase().contains(&key) {
                            let snippet: String = text.chars().take(60).collect();
                            hit = Some(json!({
                                "column": names.get(k).cloned().unwrap_or_else(|| k.clone()),
                                "value": snippet,
                            }));
                            break 'rows;
                        }
                    }
                }
            }
        }
        if let Some(h) = hit {
            table["match"] = h;
            out.push(table);
        }
    }
    Ok(json!(out))
}

/// 用新内容替换已有表格（保留 id 与名称）
#[tauri::command(async)]
pub fn sheet_replace(
    state: State<'_, AppState>,
    id: String,
    columns: Value,
    rows: Vec<Value>,
) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let cols = clean_columns(Some(&columns));
    if cols.as_array().map(|a| a.is_empty()).unwrap_or(true) {
        return Err("没有可导入的列".to_string());
    }
    let now = util::now();
    conn.execute(
        "UPDATE sheet_tables SET columns = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, cols.to_string(), now],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM sheet_rows WHERE table_id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    let mut order = 0f64;
    for row in rows.iter().take(10_000) {
        if !row.is_object() {
            continue;
        }
        let body = row.to_string();
        if body.chars().count() > 200_000 {
            continue;
        }
        order += 1.0;
        conn.execute(
            "INSERT INTO sheet_rows(id, table_id, cells, sort_order, created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?5)",
            params![util::new_id(), id, body, order, now],
        )
        .map_err(|e| e.to_string())?;
    }
    let mut stmt = conn
        .prepare("SELECT * FROM sheet_tables WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    stmt.query_row(params![id], |r| table_row(&conn, r))
        .map_err(|e| e.to_string())
}
#[tauri::command(async)]
pub fn sheet_import(
    state: State<'_, AppState>,
    title: String,
    columns: Value,
    rows: Vec<Value>,
) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let cols = clean_columns(Some(&columns));
    if cols.as_array().map(|a| a.is_empty()).unwrap_or(true) {
        return Err("没有可导入的列".to_string());
    }
    let id = util::new_id();
    let now = util::now();
    conn.execute(
        "INSERT INTO sheet_tables(id, title, columns, created_at, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?4)",
        params![id, clean_title(&title), cols.to_string(), now],
    )
    .map_err(|e| e.to_string())?;
    let mut order = 0f64;
    for row in rows.iter().take(10_000) {
        if !row.is_object() {
            continue;
        }
        let body = row.to_string();
        if body.chars().count() > 200_000 {
            continue;
        }
        order += 1.0;
        conn.execute(
            "INSERT INTO sheet_rows(id, table_id, cells, sort_order, created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?5)",
            params![util::new_id(), id, body, order, now],
        )
        .map_err(|e| e.to_string())?;
    }
    let mut stmt = conn
        .prepare("SELECT * FROM sheet_tables WHERE id = ?1")
        .map_err(|e| e.to_string())?;
    stmt.query_row(params![id], |r| table_row(&conn, r))
        .map_err(|e| e.to_string())
}
