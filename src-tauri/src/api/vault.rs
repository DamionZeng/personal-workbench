use crate::{crypto, db, util, AppState};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::State;
use zeroize::Zeroizing;

pub struct VaultState {
    pub dek: Mutex<Option<Zeroizing<[u8; 32]>>>,
    pub kek: Mutex<Option<Zeroizing<[u8; 32]>>>,
    pub salt: Mutex<Option<Vec<u8>>>,
    pub failed: Mutex<u32>,
    pub lock_until: Mutex<Option<chrono::NaiveDateTime>>,
}

impl Default for VaultState {
    fn default() -> Self {
        Self {
            dek: Mutex::new(None),
            kek: Mutex::new(None),
            salt: Mutex::new(None),
            failed: Mutex::new(0),
            lock_until: Mutex::new(None),
        }
    }
}

pub fn is_initialized(conn: &Connection) -> bool {
    conn.query_row("SELECT 1 FROM vault_meta WHERE id = 1", [], |_| Ok(()))
        .is_ok()
}

const DEFAULT_PASSWORD: &str = "123456";

/// 首次启动即用默认主密码初始化保险库，用户无需先手动创建
pub fn ensure_initialized(conn: &Connection) -> Result<(), String> {
    if is_initialized(conn) {
        return Ok(());
    }
    let salt = crypto::random_bytes(16);
    let kek = crypto::derive_kek(DEFAULT_PASSWORD, &salt)?;
    let dek_bytes = crypto::random_bytes(32);
    let (nonce, wrapped) = crypto::seal(&kek, b"pwb-dek-v1", &dek_bytes)?;
    conn.execute(
        "INSERT INTO vault_meta(id, salt, nonce, wrapped_dek, created_at) VALUES(1, ?1, ?2, ?3, ?4)",
        params![salt, nonce, wrapped, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn is_unlocked(state: &AppState) -> bool {
    state.vault.dek.lock().unwrap().is_some()
}

pub fn dek_of(state: &AppState) -> Result<Zeroizing<[u8; 32]>, String> {
    state
        .vault
        .dek
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "保险库已锁定".to_string())
}

pub fn cooldown_secs(state: &AppState) -> i64 {
    let guard = state.vault.lock_until.lock().unwrap();
    if let Some(t) = *guard {
        let now = chrono::Local::now().naive_local();
        if t > now {
            return (t - now).num_seconds().max(0);
        }
    }
    0
}

fn register_failure(state: &AppState) {
    let mut failed = state.vault.failed.lock().unwrap();
    *failed += 1;
    if *failed >= 5 {
        let exponent = (*failed - 5).min(10);
        let secs = (30_i64 << exponent).min(300);
        *state.vault.lock_until.lock().unwrap() =
            Some(chrono::Local::now().naive_local() + chrono::Duration::seconds(secs));
    }
}

fn reset_failure(state: &AppState) {
    *state.vault.failed.lock().unwrap() = 0;
    *state.vault.lock_until.lock().unwrap() = None;
}

pub fn vault_count(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM vault_items WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

pub fn status_value(conn: &Connection, state: &AppState) -> Value {
    json!({
        "initialized": is_initialized(conn),
        "unlocked": is_unlocked(state),
        "count": vault_count(conn),
        "cooldown": cooldown_secs(state),
        "failed": *state.vault.failed.lock().unwrap(),
    })
}

#[tauri::command(async)]
pub fn vault_status(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    Ok(status_value(&conn, &state))
}

#[tauri::command(async)]
pub fn vault_init(state: State<'_, AppState>, password: String) -> Result<Value, String> {
    if password.chars().count() < 6 {
        return Err("主密码至少 6 个字符".to_string());
    }
    let conn = state.db.lock().unwrap();
    if is_initialized(&conn) {
        return Err("保险库已初始化".to_string());
    }
    let salt = crypto::random_bytes(16);
    let kek = crypto::derive_kek(&password, &salt)?;
    let dek_bytes = crypto::random_bytes(32);
    let mut dek = Zeroizing::new([0u8; 32]);
    dek.copy_from_slice(&dek_bytes);
    let (nonce, wrapped) = crypto::seal(&kek, b"pwb-dek-v1", &dek_bytes)?;
    conn.execute(
        "INSERT INTO vault_meta(id, salt, nonce, wrapped_dek, created_at) VALUES(1, ?1, ?2, ?3, ?4)",
        params![salt, nonce, wrapped, util::now()],
    )
    .map_err(|e| e.to_string())?;
    *state.vault.dek.lock().unwrap() = Some(dek);
    *state.vault.kek.lock().unwrap() = Some(kek.clone());
    *state.vault.salt.lock().unwrap() = Some(salt);
    reset_failure(&state);
    drop(conn);
    if let Ok(mut c) = state.db.lock() {
        crate::api::subscriptions::sync(&mut c, &state);
    }
    let conn = state.db.lock().unwrap();
    Ok(status_value(&conn, &state))
}

#[tauri::command(async)]
pub fn vault_unlock(state: State<'_, AppState>, password: String) -> Result<Value, String> {
    let wait = cooldown_secs(&state);
    if wait > 0 {
        return Err(format!("尝试过于频繁，请 {} 秒后再试", wait));
    }
    let conn = state.db.lock().unwrap();
    let row: Option<(Vec<u8>, Vec<u8>, Vec<u8>)> = conn
        .query_row(
            "SELECT salt, nonce, wrapped_dek FROM vault_meta WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (salt, nonce, wrapped) = match row {
        Some(v) => v,
        None => return Err("保险库尚未设置主密码".to_string()),
    };
    let kek = match crypto::derive_kek(&password, &salt) {
        Ok(k) => k,
        Err(_) => {
            register_failure(&state);
            return Err("密码不正确".to_string());
        }
    };
    match crypto::open(&kek, b"pwb-dek-v1", &nonce, &wrapped) {
        Ok(dek_vec) => {
            if dek_vec.len() != 32 {
                return Err("数据损坏".to_string());
            }
            let mut dek = Zeroizing::new([0u8; 32]);
            dek.copy_from_slice(&dek_vec);
            *state.vault.dek.lock().unwrap() = Some(dek);
            *state.vault.kek.lock().unwrap() = Some(kek);
            *state.vault.salt.lock().unwrap() = Some(salt);
            reset_failure(&state);
            drop(conn);
            if let Ok(mut c) = state.db.lock() {
                crate::api::subscriptions::sync(&mut c, &state);
            }
            let conn = state.db.lock().unwrap();
            Ok(status_value(&conn, &state))
        }
        Err(_) => {
            register_failure(&state);
            Err("密码不正确".to_string())
        }
    }
}

#[tauri::command(async)]
pub fn vault_lock(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    crate::lock_vault(&app, &state);
    let conn = state.db.lock().unwrap();
    Ok(status_value(&conn, &state))
}

#[tauri::command(async)]
pub fn vault_change_password(
    state: State<'_, AppState>,
    old_password: String,
    new_password: String,
) -> Result<Value, String> {
    if new_password.chars().count() < 6 {
        return Err("新主密码至少 6 个字符".to_string());
    }
    let conn = state.db.lock().unwrap();
    let row: Option<(Vec<u8>, Vec<u8>, Vec<u8>)> = conn
        .query_row(
            "SELECT salt, nonce, wrapped_dek FROM vault_meta WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (salt, nonce, wrapped) = match row {
        Some(v) => v,
        None => return Err("保险库尚未设置主密码".to_string()),
    };
    let old_kek = crypto::derive_kek(&old_password, &salt)?;
    let dek_vec = match crypto::open(&old_kek, b"pwb-dek-v1", &nonce, &wrapped) {
        Ok(v) => v,
        Err(_) => {
            register_failure(&state);
            return Err("当前密码不正确".to_string());
        }
    };
    if dek_vec.len() != 32 {
        return Err("数据损坏".to_string());
    }
    let new_salt = crypto::random_bytes(16);
    let new_kek = crypto::derive_kek(&new_password, &new_salt)?;
    let (new_nonce, new_wrapped) = crypto::seal(&new_kek, b"pwb-dek-v1", &dek_vec)?;
    conn.execute(
        "UPDATE vault_meta SET salt = ?1, nonce = ?2, wrapped_dek = ?3 WHERE id = 1",
        params![new_salt, new_nonce, new_wrapped],
    )
    .map_err(|e| e.to_string())?;
    if is_unlocked(&state) {
        *state.vault.kek.lock().unwrap() = Some(new_kek);
        *state.vault.salt.lock().unwrap() = Some(new_salt);
    }
    reset_failure(&state);
    Ok(json!({ "ok": true }))
}

pub fn load_payload(id: &str, conn: &Connection, state: &AppState) -> Result<Value, String> {
    let dek = dek_of(state)?;
    let row: Option<(Vec<u8>, Vec<u8>, Option<String>, String, String)> = conn
        .query_row(
            "SELECT payload, nonce, expires_on, updated_at, created_at FROM vault_items WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (payload, nonce, expires_on, updated_at, created_at) =
        row.ok_or_else(|| "条目不存在".to_string())?;
    let plain = crypto::open(&dek, id.as_bytes(), &nonce, &payload)?;
    let mut val: Value =
        serde_json::from_slice(&plain).map_err(|_| "条目数据损坏".to_string())?;
    if let Some(obj) = val.as_object_mut() {
        obj.insert("id".into(), json!(id));
        obj.insert("expires_on".into(), json!(expires_on));
        obj.insert("updated_at".into(), json!(updated_at));
        obj.insert("created_at".into(), json!(created_at));
        obj.insert("tags".into(), json!(db::record_tags(conn, "vault", id)));
    }
    Ok(val)
}

pub fn store_payload(
    id: &str,
    payload: &Value,
    expires_on: Option<&str>,
    conn: &Connection,
    state: &AppState,
) -> Result<(), String> {
    let dek = dek_of(state)?;
    let mut clean = payload.clone();
    if let Some(obj) = clean.as_object_mut() {
        obj.remove("id");
        obj.remove("tags");
        obj.remove("updated_at");
        obj.remove("created_at");
    }
    let bytes = serde_json::to_vec(&clean).map_err(|e| e.to_string())?;
    let (nonce, ct) = crypto::seal(&dek, id.as_bytes(), &bytes)?;
    let now = util::now();
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM vault_items WHERE id = ?1",
            params![id],
            |_| Ok(()),
        )
        .is_ok();
    if exists {
        conn.execute(
            "UPDATE vault_items SET payload = ?1, nonce = ?2, expires_on = ?3, updated_at = ?4, deleted_at = NULL WHERE id = ?5",
            params![ct, nonce, expires_on, now, id],
        )
        .map_err(|e| e.to_string())?;
    } else {
        conn.execute(
            "INSERT INTO vault_items(id, payload, nonce, expires_on, created_at, updated_at) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, ct, nonce, expires_on, now, now],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn vault_list_inner(conn: &Connection, state: &AppState) -> Result<Vec<Value>, String> {
    if !is_unlocked(state) {
        return Err("保险库已锁定".to_string());
    }
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM vault_items WHERE deleted_at IS NULL ORDER BY updated_at DESC")
            .map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        iter.filter_map(|x| x.ok()).collect()
    };
    let mut out = vec![];
    for id in ids {
        if let Ok(item) = load_payload(&id, conn, state) {
            out.push(item);
        }
    }
    Ok(out)
}

#[tauri::command(async)]
pub fn vault_list(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let items = vault_list_inner(&conn, &state)?;
    Ok(json!(items))
}

#[tauri::command(async)]
pub fn vault_get(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    load_payload(&id, &conn, &state)
}

#[tauri::command(async)]
pub fn vault_save(state: State<'_, AppState>, item: Value) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    if !is_unlocked(&state) {
        return Err("保险库已锁定".to_string());
    }
    let title = item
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
    let id = item
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(util::new_id);
    let expires_on = item
        .get("expires_on")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let mut payload = item.clone();
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("title".into(), json!(title));
        obj.insert("expires_on".into(), json!(expires_on));
    }
    store_payload(&id, &payload, expires_on.as_deref(), &conn, &state)?;
    let tags: Vec<String> = item
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    db::set_record_tags(&conn, "vault", &id, &tags).map_err(|e| e.to_string())?;
    crate::api::reminders::sync(&conn).ok();
    drop(conn);
    if let Ok(mut c) = state.db.lock() {
        crate::api::subscriptions::sync(&mut c, &state);
    }
    let conn = state.db.lock().unwrap();
    load_payload(&id, &conn, &state)
}

#[tauri::command(async)]
pub fn vault_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE vault_items SET deleted_at = ?1 WHERE id = ?2",
        params![util::now(), id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM reminders WHERE record_type = 'vault' AND record_id = ?1 AND fired_at IS NULL",
        params![id],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn vault_restore(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE vault_items SET deleted_at = NULL WHERE id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    crate::api::reminders::sync(&conn).ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn vault_purge(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM vault_items WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM record_tags WHERE record_type = 'vault' AND record_id = ?1",
        params![id],
    )
    .ok();
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn vault_recent(state: State<'_, AppState>, limit: i64) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    if !is_unlocked(&state) {
        return Ok(json!([]));
    }
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM vault_items WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?1")
            .map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map(params![limit], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        iter.filter_map(|x| x.ok()).collect()
    };
    let mut out = vec![];
    for id in ids {
        if let Ok(item) = load_payload(&id, &conn, &state) {
            out.push(json!({
                "id": item.get("id"),
                "title": item.get("title"),
                "type": item.get("type"),
                "updated_at": item.get("updated_at"),
            }));
        }
    }
    Ok(json!(out))
}
