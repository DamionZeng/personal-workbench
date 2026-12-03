use crate::{db, util, AppState};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

const BACKUP_FORMAT: &str = "pwb-backup";
const BACKUP_VERSION: i64 = 2;

/// 去掉 Windows 扩展长度路径前缀，避免界面显示 `\\?\D:\...`
fn plain_path_str(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

fn plain_path(path: &Path) -> String {
    plain_path_str(&path.to_string_lossy())
}

#[tauri::command(async)]
pub fn settings_get(state: State<'_, AppState>) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let mut map = serde_json::Map::new();
    if let Ok(mut stmt) = conn.prepare("SELECT key, value FROM settings") {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
            for (k, v) in rows.flatten() {
                map.insert(k, json!(v));
            }
        }
    }
    Ok(json!({
        "settings": map,
        "vault_initialized": crate::api::vault::is_initialized(&conn),
        "vault_unlocked": crate::api::vault::is_unlocked(&state),
        "vault_count": crate::api::vault::vault_count(&conn),
    }))
}

fn validate_setting(key: &str, value: &str) -> Result<(), String> {
    let allowed = [
        "theme", "auto_lock_minutes", "clipboard_enabled", "clipboard_clear_secs",
        "clipboard_notice_seen", "clipboard_paused_until", "startup", "close_action",
        "autostart", "dnd_enabled", "dnd_start", "dnd_end", "quick_capture_enabled",
        "quick_capture_allow_fullscreen", "screenshot_protect", "clear_clipboard_on_lock",
        "backup_auto", "backup_dir", "reminder_time", "quick_shortcut",
        "profile_name", "profile_title", "profile_email", "profile_avatar",
        "ai_provider", "ai_base_url", "ai_model", "ai_api_key", "ai_models", "ai_default",
        "ai_stt_base", "ai_stt_model", "ai_stt_key", "plugins_github_token",
        "voice_shortcut", "voice_auto_end_secs", "voice_brief_chars",
        "tts_provider", "tts_base", "tts_model", "tts_voice", "tts_key", "tts_rate",
    ];
    if !allowed.contains(&key) {
        return Err("不支持的设置项".to_string());
    }
    match key {
        "theme" if !["light", "dark", "system"].contains(&value) => Err("主题值无效".into()),
        "auto_lock_minutes" if !["0", "1", "5", "10", "15", "30", "60"].contains(&value) => {
            Err("自动锁定时长无效".into())
        }
        "clipboard_clear_secs" if !["0", "10", "20", "60"].contains(&value) => {
            Err("剪贴板清空时长无效".into())
        }
        "startup" if !["window", "tray"].contains(&value) => Err("启动方式无效".into()),
        "close_action" if !["tray", "quit"].contains(&value) => Err("关闭行为无效".into()),
        "profile_name" if value.chars().count() > 40 => Err("昵称不能超过 40 个字符".into()),
        "profile_title" if value.chars().count() > 60 => Err("签名不能超过 60 个字符".into()),
        "profile_email" if value.chars().count() > 120 => Err("邮箱不能超过 120 个字符".into()),
        "ai_models" if value.chars().count() > 40000 => Err("模型配置过长".into()),
        "ai_stt_base" if value.chars().count() > 300 => Err("语音接口地址过长".into()),
        "ai_stt_model" if value.chars().count() > 120 => Err("语音模型名称过长".into()),
        "ai_stt_key" if value.chars().count() > 300 => Err("语音 API Key 过长".into()),
        "plugins_github_token" if value.chars().count() > 300 => {
            Err("GitHub Token 过长".into())
        }
        "voice_shortcut" if value.chars().count() > 60 => Err("快捷键过长".into()),
        "voice_auto_end_secs" if !["30", "60", "90", "120", "180"].contains(&value) => {
            Err("静默超时值无效".into())
        }
        "voice_brief_chars" if value.parse::<u32>().map(|n| !(10..=200).contains(&n)).unwrap_or(true) => {
            Err("播报字数无效".into())
        }
        "tts_provider" if !["auto", "system", "cloud"].contains(&value) => {
            Err("语音播报方式无效".into())
        }
        "tts_base" if value.chars().count() > 300 => Err("语音合成接口地址过长".into()),
        "tts_model" if value.chars().count() > 120 => Err("语音合成模型名称过长".into()),
        "tts_voice" if value.chars().count() > 60 => Err("语音音色名称过长".into()),
        "tts_key" if value.chars().count() > 300 => Err("语音合成 Key 过长".into()),
        "tts_rate" if value
            .parse::<f32>()
            .map(|n| !(0.5..=2.0).contains(&n))
            .unwrap_or(true) =>
        {
            Err("语速值无效".into())
        }
        _ => Ok(()),
    }
}

#[tauri::command(async)]
pub fn settings_set(state: State<'_, AppState>, key: String, value: String) -> Result<Value, String> {
    validate_setting(&key, &value)?;
    let conn = state.db.lock().unwrap();
    db::set_setting(&conn, &key, &value).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn app_info(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let custom = app
        .path()
        .app_data_dir()
        .map(|d| d != state.data_dir)
        .unwrap_or(false);
    Ok(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "data_dir": plain_path(&state.data_dir),
        "db_path": plain_path(&state.data_dir.join("workbench.db")),
        "custom": custom,
    }))
}

#[tauri::command(async)]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<Value, String> {
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|e| e.to_string())?;
    } else {
        manager.disable().map_err(|e| e.to_string())?;
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn quick_capture_save(app: AppHandle, state: State<'_, AppState>, payload: Value) -> Result<Value, String> {
    let kind = payload.get("kind").and_then(|v| v.as_str()).unwrap_or("task");
    let title = payload.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if title.is_empty() {
        return Err("标题不能为空".to_string());
    }
    let conn = state.db.lock().unwrap();
    if kind == "note" {
        let id = util::new_id();
        let now = util::now();
        let body = payload.get("body").and_then(|v| v.as_str()).unwrap_or(&title).to_string();
        conn.execute(
            "INSERT INTO notes(id, title, body, pinned, created_at, updated_at) VALUES(?1,?2,?3,0,?4,?4)",
            params![id, title.chars().take(40).collect::<String>(), body, now],
        )
        .map_err(|e| e.to_string())?;
        if let Ok(mut last) = state.last_capture.lock() {
            *last = Some(("note".to_string(), id.clone()));
        }
        drop(conn);
        app.emit("data-changed", json!({ "kind": "note" })).ok();
        Ok(json!({ "id": id, "kind": "note" }))
    } else {
        let id = util::new_id();
        let now = util::now();
        let order: f64 = conn
            .query_row("SELECT COALESCE(MAX(sort_order),0)+1 FROM tasks", [], |r| r.get(0))
            .unwrap_or(1.0);
        conn.execute(
            "INSERT INTO tasks(id,title,notes,list_id,priority,due_date,due_time,remind_offset,status,subtasks,sort_order,created_at,updated_at)
             VALUES(?1,?2,'',NULL,?3,?4,?5,0,'todo','[]',?6,?7,?7)",
            params![
                id,
                title,
                payload.get("priority").and_then(|v| v.as_i64()).unwrap_or(0),
                payload.get("due_date").and_then(|v| v.as_str()),
                payload.get("due_time").and_then(|v| v.as_str()),
                order,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        let tags: Vec<String> = payload
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        db::set_record_tags(&conn, "task", &id, &tags).ok();
        crate::api::reminders::sync(&conn).ok();
        if let Ok(mut last) = state.last_capture.lock() {
            *last = Some(("task".to_string(), id.clone()));
        }
        drop(conn);
        app.emit("data-changed", json!({ "kind": "task" })).ok();
        Ok(json!({ "id": id, "kind": "task" }))
    }
}

#[tauri::command(async)]
pub fn quick_capture_undo(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let last = state.last_capture.lock().unwrap().clone();
    if let Some((kind, id)) = last {
        let conn = state.db.lock().unwrap();
        if kind == "note" {
            conn.execute("DELETE FROM notes WHERE id=?1", params![id]).ok();
        } else {
            conn.execute("DELETE FROM tasks WHERE id=?1", params![id]).ok();
        }
        conn.execute("DELETE FROM record_tags WHERE record_id=?1", params![id]).ok();
        drop(conn);
        if let Ok(mut l) = state.last_capture.lock() {
            *l = None;
        }
        app.emit("data-changed", json!({ "kind": "undo" })).ok();
        Ok(json!({ "ok": true }))
    } else {
        Err("没有可撤销的录入".to_string())
    }
}

// ---------------- 备份 ----------------

/// 备份与导入涉及的全部数据表（新增表需同步补充，避免恢复后数据缺失）
fn data_tables() -> &'static [&'static str] {
    &[
        "lists",
        "tasks",
        "notes",
        "tags",
        "record_tags",
        "vault_meta",
        "vault_items",
        "expiry_items",
        "settings",
        "clipboard",
        "reminders",
        "files",
        "sheet_tables",
        "sheet_rows",
        "agent_sessions",
        "agent_messages",
        "mcp_servers",
        "skills",
        "skill_files",
    ]
}

/// 合并模式下以较新记录为准的表
fn newer_wins_tables() -> &'static [&'static str] {
    &["tasks", "notes", "vault_items", "expiry_items"]
}

fn src_table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM src.sqlite_master WHERE type='table' AND name=?1",
        params![table],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

fn table_columns(conn: &Connection, schema: &str, table: &str) -> Vec<String> {
    let sql = format!("PRAGMA {}.table_info('{}')", schema, table);
    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = match stmt.query_map([], |r| r.get::<_, String>(1)) {
        Ok(rows) => rows,
        Err(_) => return Vec::new(),
    };
    rows.flatten().collect()
}

/// 备份可能来自旧版本，仅复制主库与备份库共有的列，避免列数不匹配导致导入失败
fn common_columns(conn: &Connection, table: &str) -> Vec<String> {
    let main_cols = table_columns(conn, "main", table);
    let src_cols = table_columns(conn, "src", table);
    main_cols
        .into_iter()
        .filter(|c| src_cols.iter().any(|s| s == c))
        .collect()
}

fn snapshot_path(data_dir: &Path) -> PathBuf {
    let dir = data_dir.join("snapshots");
    let _ = fs::create_dir_all(&dir);
    dir.join(format!(
        "snapshot-{}.db",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ))
}

fn marker_path(data_dir: &Path) -> PathBuf {
    data_dir.join("import.marker")
}

/// 导入前快照的保留份数，避免每次导入都留下整库文件
const MAX_IMPORT_SNAPSHOTS: usize = 10;

fn prune_import_snapshots(dir: &Path) {
    let read = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    let mut items: Vec<(std::time::SystemTime, PathBuf)> = read
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("snapshot-") || !name.ends_with(".db") {
                return None;
            }
            let time = entry.metadata().and_then(|m| m.modified()).ok()?;
            Some((time, entry.path()))
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in items.into_iter().skip(MAX_IMPORT_SNAPSHOTS) {
        fs::remove_file(path).ok();
    }
}

fn vacuum_into(conn: &Connection, path: &Path) -> Result<(), String> {
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    let p = path.to_string_lossy().replace('\'', "''");
    conn.execute(&format!("VACUUM INTO '{}'", p), [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn encrypt_blob(key: &[u8; 32], context: &[u8], plain: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    crate::crypto::seal(key, context, plain)
}

fn write_envelope(
    path: &Path,
    kdf: &str,
    salt: &[u8],
    nonce: &[u8],
    ct: &[u8],
    skills: Option<(&[u8], &[u8])>,
) -> Result<(), String> {
    let mut envelope = json!({
        "format": BACKUP_FORMAT,
        "version": BACKUP_VERSION,
        "kdf": kdf,
        "salt": B64.encode(salt),
        "nonce": B64.encode(nonce),
        "created_at": util::now(),
        "data": B64.encode(ct),
    });
    if let Some((skills_nonce, skills_ct)) = skills {
        if let Some(obj) = envelope.as_object_mut() {
            obj.insert("skills_nonce".into(), json!(B64.encode(skills_nonce)));
            obj.insert("skills_data".into(), json!(B64.encode(skills_ct)));
        }
    }
    let text = serde_json::to_string(&envelope).map_err(|e| e.to_string())?;
    fs::write(path, text).map_err(|e| format!("写入备份失败：{}", e))
}

/// 收集 skills/ 目录内容（文本直接存，二进制转 base64）
fn collect_skills_payload(root: &Path) -> Value {
    fn walk(base: &Path, dir: &Path, depth: usize, map: &mut serde_json::Map<String, Value>) {
        if depth > 8 {
            return;
        }
        let read = match fs::read_dir(dir) {
            Ok(r) => r,
            Err(_) => return,
        };
        for entry in read.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(".tmp-") || name.starts_with(".old-") {
                continue;
            }
            if path.is_dir() {
                walk(base, &path, depth + 1, map);
                continue;
            }
            let rel = match path.strip_prefix(base) {
                Ok(r) => r.to_string_lossy().replace('\\', "/"),
                Err(_) => continue,
            };
            let bytes = match fs::read(&path) {
                Ok(b) => b,
                Err(_) => continue,
            };
            if bytes.len() > 4 * 1024 * 1024 {
                continue;
            }
            match String::from_utf8(bytes) {
                Ok(text) => {
                    map.insert(rel, json!({ "text": text }));
                }
                Err(e) => {
                    map.insert(rel, json!({ "b64": B64.encode(e.into_bytes()) }));
                }
            }
        }
    }
    let mut map = serde_json::Map::new();
    walk(root, root, 0, &mut map);
    Value::Object(map)
}

fn count_payload_skills(payload: &Value) -> usize {
    payload
        .as_object()
        .map(|obj| {
            obj.keys()
                .filter(|key| {
                    let mut parts = key.split('/');
                    let top = parts.next();
                    let second = parts.next();
                    top.is_some()
                        && second
                            .map(|s| s.eq_ignore_ascii_case("SKILL.md"))
                            .unwrap_or(false)
                        && parts.next().is_none()
                })
                .count()
        })
        .unwrap_or(0)
}

fn restore_skills_payload(data_dir: &Path, payload: &Value, overwrite: bool) -> Result<usize, String> {
    let root = data_dir.join(crate::api::plugins::SKILLS_DIR);
    if overwrite && root.exists() {
        fs::remove_dir_all(&root).map_err(|e| format!("清理技能目录失败：{}", e))?;
    }
    fs::create_dir_all(&root).map_err(|e| format!("创建技能目录失败：{}", e))?;
    let obj = match payload.as_object() {
        Some(o) => o,
        None => return Ok(0),
    };
    let mut written = 0usize;
    for (rel, val) in obj {
        let rel_path = crate::api::plugins::safe_rel_path(rel)?;
        let dest = root.join(rel_path);
        if !overwrite && dest.exists() {
            continue;
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建技能目录失败：{}", e))?;
        }
        let bytes = if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
            text.as_bytes().to_vec()
        } else if let Some(b64) = val.get("b64").and_then(|v| v.as_str()) {
            B64.decode(b64)
                .map_err(|_| "备份中的技能文件已损坏".to_string())?
        } else {
            continue;
        };
        fs::write(&dest, bytes).map_err(|e| format!("写入技能文件失败：{}", e))?;
        written += 1;
    }
    Ok(written)
}

fn verify_password(conn: &Connection, password: &str) -> Result<(), String> {
    if !crate::api::vault::is_initialized(conn) {
        if password.chars().count() < 10 {
            return Err("备份密码至少 10 个字符".to_string());
        }
        return Ok(());
    }
    let row: Option<(Vec<u8>, Vec<u8>, Vec<u8>)> = conn
        .query_row(
            "SELECT salt, nonce, wrapped_dek FROM vault_meta WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();
    let (salt, nonce, wrapped) = row.ok_or_else(|| "保险库元数据缺失".to_string())?;
    let kek = crate::crypto::derive_kek(password, &salt)?;
    crate::crypto::open(&kek, b"pwb-dek-v1", &nonce, &wrapped).map_err(|_| "密码不正确".to_string())?;
    Ok(())
}

#[tauri::command(async)]
pub fn backup_export(app: AppHandle, state: State<'_, AppState>, path: String, password: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    verify_password(&conn, &password)?;
    let tmp = state.data_dir.join("export-tmp.db");
    vacuum_into(&conn, &tmp)?;
    let bytes = fs::read(&tmp).map_err(|e| e.to_string())?;
    fs::remove_file(&tmp).ok();
    let salt = crate::crypto::random_bytes(16);
    let kek = crate::crypto::derive_kek(&password, &salt)?;
    let skills_payload = collect_skills_payload(
        &state
            .data_dir
            .join(crate::api::plugins::SKILLS_DIR),
    );
    let skills_count = count_payload_skills(&skills_payload);
    let skills_bytes = serde_json::to_vec(&skills_payload).map_err(|e| e.to_string())?;
    let (nonce, ct) = encrypt_blob(&*kek, b"pwb-backup", &bytes)?;
    let (skills_nonce, skills_ct) = encrypt_blob(&*kek, b"pwb-backup-skills", &skills_bytes)?;
    write_envelope(
        Path::new(&path),
        "argon2id",
        &salt,
        &nonce,
        &ct,
        Some((&skills_nonce, &skills_ct)),
    )?;
    drop(conn);
    app.emit("data-changed", json!({ "kind": "backup" })).ok();
    Ok(json!({
        "ok": true,
        "size": bytes.len() + skills_bytes.len(),
        "skills": skills_count,
    }))
}

fn decrypt_backup(path: &str, password: &str) -> Result<(Vec<u8>, Option<Value>), String> {
    let text = fs::read_to_string(path).map_err(|_| "无法读取备份文件".to_string())?;
    let env: Value = serde_json::from_str(&text).map_err(|_| "备份文件已损坏".to_string())?;
    if env.get("format").and_then(|v| v.as_str()) != Some(BACKUP_FORMAT) {
        return Err("不是有效的备份文件".to_string());
    }
    let version = env.get("version").and_then(|v| v.as_i64()).unwrap_or(0);
    if version > BACKUP_VERSION {
        return Err("备份文件版本过新".to_string());
    }
    let kdf = env.get("kdf").and_then(|v| v.as_str()).unwrap_or("argon2id");
    let salt = B64.decode(env.get("salt").and_then(|v| v.as_str()).unwrap_or("")).map_err(|_| "备份文件已损坏".to_string())?;
    let nonce = B64.decode(env.get("nonce").and_then(|v| v.as_str()).unwrap_or("")).map_err(|_| "备份文件已损坏".to_string())?;
    let ct = B64.decode(env.get("data").and_then(|v| v.as_str()).unwrap_or("")).map_err(|_| "备份文件已损坏".to_string())?;
    let _ = kdf;
    let kek = crate::crypto::derive_kek(password, &salt)?;
    let db =
        crate::crypto::open(&kek, b"pwb-backup", &nonce, &ct).map_err(|_| "密码不正确".to_string())?;

    // 版本 2 起附带技能目录
    let skills = match (
        env.get("skills_nonce").and_then(|v| v.as_str()),
        env.get("skills_data").and_then(|v| v.as_str()),
    ) {
        (Some(nonce), Some(ct)) => {
            let sn = B64.decode(nonce).map_err(|_| "备份文件已损坏".to_string())?;
            let sc = B64.decode(ct).map_err(|_| "备份文件已损坏".to_string())?;
            let plain = crate::crypto::open(&kek, b"pwb-backup-skills", &sn, &sc)
                .map_err(|_| "备份文件已损坏".to_string())?;
            Some(
                serde_json::from_slice::<Value>(&plain)
                    .map_err(|_| "备份文件已损坏".to_string())?,
            )
        }
        _ => None,
    };
    Ok((db, skills))
}

fn inspect_db(path: &Path) -> Result<Value, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "备份文件已损坏".to_string())?;
    let has_tasks: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='tasks'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if has_tasks == 0 {
        return Err("备份数据不完整".to_string());
    }
    let count = |table: &str| -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
            .unwrap_or(0)
    };
    Ok(json!({
        "vault_items": count("vault_items"),
        "tasks": count("tasks"),
        "notes": count("notes"),
        "expiry_items": count("expiry_items"),
        "skills": count("skills"),
    }))
}

#[tauri::command(async)]
pub fn backup_inspect(state: State<'_, AppState>, path: String, password: String) -> Result<Value, String> {
    let (bytes, skills) = decrypt_backup(&path, &password)?;
    let tmp = state.data_dir.join("inspect-tmp.db");
    fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    let summary = inspect_db(&tmp);
    fs::remove_file(&tmp).ok();
    let mut summary = summary?;
    if let Some(obj) = summary.as_object_mut() {
        obj.insert("ok".into(), json!(true));
        obj.insert(
            "skills".into(),
            json!(skills.as_ref().map(count_payload_skills).unwrap_or(0)),
        );
    }
    Ok(summary)
}

fn apply_import(conn: &Connection, tmp: &Path, mode: &str) -> Result<(), String> {
    conn.execute("ATTACH DATABASE ?1 AS src", params![tmp.to_string_lossy()])
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        // 整个导入放入单个事务，任一步失败整体回滚，避免留下半套脏数据
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| format!("开启导入事务失败：{}", e))?;
        let inner = (|| -> Result<(), String> {
            for table in data_tables() {
                // 旧备份可能没有该表，缺失时跳过，避免覆盖模式清空主库现有数据
                if !src_table_exists(conn, table) {
                    continue;
                }
                let cols = common_columns(conn, table);
                if cols.is_empty() {
                    continue;
                }
                let col_list = cols.join(", ");
                if mode == "overwrite" {
                    conn.execute(&format!("DELETE FROM main.{}", table), [])
                        .map_err(|e| e.to_string())?;
                    conn.execute(
                        &format!(
                            "INSERT INTO main.{table} ({cols}) SELECT {cols} FROM src.{table}",
                            table = table,
                            cols = col_list
                        ),
                        [],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    // 合并模式：部分表以较新记录为准，其余仅补齐缺失记录
                    if newer_wins_tables().contains(table) && cols.iter().any(|c| c == "updated_at")
                    {
                        conn.execute(
                            &format!(
                                "DELETE FROM main.{t} WHERE id IN (SELECT s.id FROM src.{t} s JOIN main.{t} m ON m.id=s.id WHERE s.updated_at > m.updated_at)",
                                t = table
                            ),
                            [],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    conn.execute(
                        &format!(
                            "INSERT OR IGNORE INTO main.{table} ({cols}) SELECT {cols} FROM src.{table}",
                            table = table,
                            cols = col_list
                        ),
                        [],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            Ok(())
        })();
        match inner {
            Ok(_) => conn
                .execute_batch("COMMIT")
                .map_err(|e| format!("提交导入失败：{}", e)),
            Err(e) => {
                conn.execute_batch("ROLLBACK").ok();
                Err(e)
            }
        }
    })();
    conn.execute("DETACH DATABASE src", []).ok();
    result
}

#[tauri::command(async)]
pub fn backup_import(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    password: String,
    mode: String,
) -> Result<Value, String> {
    if mode != "overwrite" && mode != "merge" {
        return Err("导入方式无效".to_string());
    }
    let (bytes, skills) = decrypt_backup(&path, &password)?;
    let tmp = state.data_dir.join("import-tmp.db");
    fs::write(&tmp, &bytes).map_err(|e| format!("写入临时文件失败：{}", e))?;
    let summary = match inspect_db(&tmp) {
        Ok(s) => s,
        Err(e) => {
            fs::remove_file(&tmp).ok();
            return Err(e);
        }
    };
    let conn = state.db.lock().unwrap();
    let snap = snapshot_path(&state.data_dir);
    if let Err(e) = vacuum_into(&conn, &snap) {
        fs::remove_file(&tmp).ok();
        return Err(format!("生成快照失败：{}", e));
    }
    fs::write(marker_path(&state.data_dir), snap.to_string_lossy().as_bytes()).ok();
    prune_import_snapshots(&state.data_dir.join("snapshots"));
    let apply_result = apply_import(&conn, &tmp, &mode);
    fs::remove_file(&tmp).ok();
    match apply_result {
        Ok(_) => {
            fs::remove_file(marker_path(&state.data_dir)).ok();
            if let Some(payload) = &skills {
                if let Err(e) =
                    restore_skills_payload(&state.data_dir, payload, mode == "overwrite")
                {
                    eprintln!("恢复技能目录失败：{}", e);
                }
            }
            crate::api::plugins::sync_skills(&conn, &state.data_dir);
            crate::api::reminders::sync(&conn).ok();
            drop(conn);
            crate::lock_vault(&app, &state);
            Ok(json!({ "ok": true, "summary": summary, "snapshot": snap.to_string_lossy() }))
        }
        Err(e) => {
            // 回滚
            fs::remove_file(marker_path(&state.data_dir)).ok();
            Err(format!("导入失败：{}", e))
        }
    }
}

#[tauri::command(async)]
pub fn backup_dir_default(state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.data_dir.join("backups");
    fs::create_dir_all(&dir).ok();
    Ok(plain_path(&dir))
}

#[tauri::command(async)]
pub fn save_avatar(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let src = PathBuf::from(&path);
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "webp", "gif", "bmp"].contains(&ext.as_str()) {
        return Err("请选择 PNG / JPG / WEBP 等图片文件".to_string());
    }
    let bytes = fs::read(&src).map_err(|e| format!("读取图片失败：{}", e))?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("图片大小不能超过 8MB".to_string());
    }
    if let Ok(entries) = fs::read_dir(&state.data_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("avatar.") {
                fs::remove_file(entry.path()).ok();
            }
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dest = state.data_dir.join(format!("avatar.{}.{}", stamp, ext));
    fs::write(&dest, bytes).map_err(|e| format!("保存头像失败：{}", e))?;
    Ok(plain_path(&dest))
}

#[tauri::command(async)]
pub fn open_dir(app: AppHandle, path: String) -> Result<Value, String> {
    let dir = PathBuf::from(&path);
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("目录不可用：{}", e))?;
    }
    app.opener()
        .open_path(path, None::<String>)
        .map_err(|e| format!("无法打开目录：{}", e))?;
    Ok(json!({ "ok": true }))
}

fn data_location_file(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("data-location.txt"))
}

fn write_data_location(app: &AppHandle, dir: &Path) -> Result<(), String> {
    let file = data_location_file(app).ok_or("无法获取本地配置目录")?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建配置目录：{}", e))?;
    }
    fs::write(&file, plain_path(dir).as_bytes())
        .map_err(|e| format!("无法保存数据目录配置：{}", e))
}

/// 读取自定义数据目录；不可用时回退到默认目录
pub fn resolve_data_dir(app: &AppHandle) -> PathBuf {
    let default_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    if let Some(file) = data_location_file(app) {
        if let Ok(raw) = fs::read_to_string(&file) {
            let clean = plain_path_str(raw.trim());
            if !clean.is_empty() && Path::new(&clean).is_dir() {
                return PathBuf::from(clean);
            }
        }
    }
    default_dir
}

fn copy_path(src: &Path, dst: &Path) -> std::io::Result<()> {
    if src.is_dir() {
        fs::create_dir_all(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_path(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        fs::copy(src, dst)?;
    }
    Ok(())
}

fn move_path(src: &Path, dst: &Path) -> Result<(), String> {
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    if let Err(e) = copy_path(src, dst) {
        if dst.is_dir() {
            fs::remove_dir_all(dst).ok();
        } else {
            fs::remove_file(dst).ok();
        }
        return Err(format!("迁移 {} 失败：{}", src.display(), e));
    }
    let removed = if src.is_dir() {
        fs::remove_dir_all(src)
    } else {
        fs::remove_file(src)
    };
    removed.map_err(|e| format!("清理 {} 失败：{}", src.display(), e))
}

fn rollback_data(moved: &[(PathBuf, PathBuf)]) {
    for (src, dst) in moved.iter().rev() {
        if let Err(e) = move_path(dst, src) {
            eprintln!("回滚数据目录失败 {}：{}", dst.display(), e);
        }
    }
}

fn reopen_db(state: &AppState, dir: &Path) {
    if let Ok(conn) = db::open(&dir.join("workbench.db")) {
        if let Ok(mut guard) = state.db.lock() {
            *guard = conn;
        }
    }
}

/// 延迟重启，等待单实例锁释放后由系统重新拉起新进程
fn relaunch(app: &AppHandle) -> ! {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(exe) = tauri::process::current_binary(&app.env()) {
            let cmd = format!(
                "timeout /t 2 /nobreak >NUL & start \"\" \"{}\"",
                exe.display()
            );
            std::process::Command::new("cmd")
                .args(["/C", &cmd])
                .creation_flags(0x0800_0000)
                .spawn()
                .ok();
        }
        std::process::exit(0)
    }
    #[cfg(not(target_os = "windows"))]
    {
        tauri::process::restart(&app.env())
    }
}

/// 数据目录切换完成后的收尾：开发模式下提示手动重启，避免拉起失效的 dev 窗口
fn finish_switch(app: &AppHandle) -> Result<Value, String> {
    if tauri::is_dev() {
        return Ok(json!({ "ok": true, "restart_required": true }));
    }
    relaunch(app)
}

#[tauri::command(async)]
pub fn set_data_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Value, String> {
    let raw = PathBuf::from(path.trim());
    if !raw.is_absolute() {
        return Err("请选择绝对路径".to_string());
    }
    fs::create_dir_all(&raw).map_err(|e| format!("无法创建目标目录：{}", e))?;
    let target = fs::canonicalize(&raw).map_err(|e| format!("目标目录不可用：{}", e))?;
    let current = fs::canonicalize(&state.data_dir).unwrap_or_else(|_| state.data_dir.clone());

    if target == current {
        return Err("目标目录与当前数据目录相同".to_string());
    }
    if target.starts_with(&current) || current.starts_with(&target) {
        return Err("数据目录不能与当前目录互相嵌套".to_string());
    }

    // 目标目录已有工作台数据：直接切换并使用该目录的数据
    if target.join("workbench.db").exists() {
        write_data_location(&app, &target)?;
        return finish_switch(&app);
    }

    // 先释放数据库文件句柄，避免 Windows 下无法移动
    {
        let mut conn = state
            .db
            .lock()
            .map_err(|_| "数据库忙，请稍后再试".to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        *conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    }

    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for name in [
        "workbench.db",
        "workbench.db-wal",
        "workbench.db-shm",
        "assets",
        "skills",
        "backups",
        "snapshots",
    ] {
        let src = current.join(name);
        if !src.exists() {
            continue;
        }
        let dst = target.join(name);
        if dst.exists() {
            rollback_data(&moved);
            reopen_db(&state, &current);
            return Err(format!("目标目录已存在同名文件：{}", name));
        }
        if let Err(e) = move_path(&src, &dst) {
            rollback_data(&moved);
            reopen_db(&state, &current);
            return Err(e);
        }
        moved.push((src, dst));
    }

    for name in [
        "import.marker",
        "export-tmp.db",
        "inspect-tmp.db",
        "import-tmp.db",
        "auto-tmp.db",
    ] {
        fs::remove_file(current.join(name)).ok();
    }

    if let Err(e) = write_data_location(&app, &target) {
        rollback_data(&moved);
        reopen_db(&state, &current);
        return Err(e);
    }

    // 移动完成后立即在新位置重开数据库，避免界面在重启前处于空库状态
    reopen_db(&state, &target);

    finish_switch(&app)
}

/// 退出时自动备份
pub fn run_auto_backup(app: &AppHandle) {
    let st = app.state::<AppState>();
    let conn = match st.db.lock() {
        Ok(c) => c,
        Err(_) => return,
    };
    if !db::bool_setting(&conn, "backup_auto") {
        return;
    }
    let kek = match st.vault.kek.lock().unwrap().clone() {
        Some(k) => k,
        None => return,
    };
    let salt = match st.vault.salt.lock().unwrap().clone() {
        Some(s) => s,
        None => return,
    };
    let dir = db::get_setting(&conn, "backup_dir").unwrap_or_default();
    let dir = if dir.is_empty() {
        st.data_dir.join("backups").to_string_lossy().to_string()
    } else {
        dir
    };
    let dir_path = PathBuf::from(&dir);
    if fs::create_dir_all(&dir_path).is_err() {
        return;
    }
    let tmp = st.data_dir.join("auto-tmp.db");
    if vacuum_into(&conn, &tmp).is_err() {
        return;
    }
    if let Ok(bytes) = fs::read(&tmp) {
        let skills_payload = collect_skills_payload(
            &st.data_dir
                .join(crate::api::plugins::SKILLS_DIR),
        );
        let skills_bytes =
            serde_json::to_vec(&skills_payload).unwrap_or_else(|_| b"{}".to_vec());
        let db_sealed = encrypt_blob(&*kek, b"pwb-backup", &bytes);
        let skills_sealed = encrypt_blob(&*kek, b"pwb-backup-skills", &skills_bytes);
        if let (Ok((nonce, ct)), Ok((skills_nonce, skills_ct))) = (db_sealed, skills_sealed) {
            let file = dir_path.join(format!(
                "workbench-auto-{}.pwb",
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            ));
            write_envelope(
                &file,
                "kek",
                &salt,
                &nonce,
                &ct,
                Some((&skills_nonce, &skills_ct)),
            )
            .ok();
            // 保留最近 7 份
            if let Ok(entries) = fs::read_dir(&dir_path) {
                let mut files: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.file_name()
                            .and_then(|n| n.to_str())
                            .map(|n| n.starts_with("workbench-auto-") && n.ends_with(".pwb"))
                            .unwrap_or(false)
                    })
                    .collect();
                files.sort();
                while files.len() > 7 {
                    if let Some(old) = files.first().cloned() {
                        fs::remove_file(old).ok();
                        files.remove(0);
                    } else {
                        break;
                    }
                }
            }
        }
    }
    fs::remove_file(&tmp).ok();
}
