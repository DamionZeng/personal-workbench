use rusqlite::Connection;
use std::path::Path;

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    migrate(&mut conn)?;
    Ok(conn)
}

/// 当前 schema 版本；每次新增迁移片段时 +1
const SCHEMA_VERSION: i32 = 2;

/// 为旧表补充新增字段
fn ensure_column(conn: &Connection, table: &str, column: &str, ddl: &str) -> rusqlite::Result<()> {
    let exists: i64 = conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM pragma_table_info('{}') WHERE name = ?1",
            table
        ),
        [column],
        |r| r.get(0),
    )?;
    if exists == 0 {
        conn.execute_batch(&format!("ALTER TABLE {} ADD COLUMN {}", table, ddl))?;
    }
    Ok(())
}

/// 按 `PRAGMA user_version` 逐版本升级，整个升级过程放在一个事务里
fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let version: i32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version < SCHEMA_VERSION {
        let tx = conn.transaction()?;
        if version < 1 {
            migrate_v1(&tx)?;
        }
        if version < 2 {
            migrate_v2(&tx)?;
        }
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        tx.commit()?;
    }
    // 默认设置每轮都补齐，保证新增配置项在旧库上也能生效
    seed_defaults(conn)?;
    Ok(())
}

/// v1：基础表结构
fn migrate_v1(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
CREATE TABLE IF NOT EXISTS settings(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lists(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  list_id TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  due_date TEXT,
  due_time TEXT,
  remind_offset INTEGER NOT NULL DEFAULT 0,
  repeat_rule TEXT,
  status TEXT NOT NULL DEFAULT 'todo',
  subtasks TEXT NOT NULL DEFAULT '[]',
  sort_order REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  deleted_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  ref_type TEXT,
  ref_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, deleted_at);

CREATE TABLE IF NOT EXISTS notes(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at);

CREATE TABLE IF NOT EXISTS tags(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  color INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS record_tags(
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY(record_type, record_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_record_tags_record ON record_tags(record_type, record_id);
CREATE INDEX IF NOT EXISTS idx_record_tags_tag ON record_tags(tag_id);

CREATE TABLE IF NOT EXISTS vault_meta(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  salt BLOB NOT NULL,
  nonce BLOB NOT NULL,
  wrapped_dek BLOB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_items(
  id TEXT PRIMARY KEY,
  payload BLOB NOT NULL,
  nonce BLOB NOT NULL,
  expires_on TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vault_expires ON vault_items(expires_on);

CREATE TABLE IF NOT EXISTS expiry_items(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '其他',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS clipboard(
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clip_created ON clipboard(created_at);

CREATE TABLE IF NOT EXISTS reminders(
  id TEXT PRIMARY KEY,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT,
  due_at TEXT NOT NULL,
  fired_at TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(record_type, record_id, kind, due_at)
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(due_at);

CREATE TABLE IF NOT EXISTS search_history(
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_search_history_created ON search_history(created_at);

CREATE TABLE IF NOT EXISTS files(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  ext TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  last_opened_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_files_deleted ON files(deleted_at);

CREATE TABLE IF NOT EXISTS sheet_tables(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  columns TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS sheet_rows(
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL,
  cells TEXT NOT NULL DEFAULT '{}',
  sort_order REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sheet_rows_table ON sheet_rows(table_id, sort_order);

CREATE TABLE IF NOT EXISTS agent_sessions(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '新会话',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_messages(
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_messages_session ON agent_messages(session_id, created_at);

CREATE TABLE IF NOT EXISTS mcp_servers(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL,
  command TEXT NOT NULL DEFAULT '',
  args TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  url TEXT NOT NULL DEFAULT '',
  headers TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 0,
  auto_approve INTEGER NOT NULL DEFAULT 0,
  tools TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills(
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'market',
  source_url TEXT NOT NULL DEFAULT '',
  market_id TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0,
  icon TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_files(
  skill_id TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY(skill_id, path)
);
"#,
    )
}

/// v2：技能 / MCP 的图标与描述字段，并清理早期空 ID 的保险库记录
fn migrate_v2(conn: &Connection) -> rusqlite::Result<()> {
    ensure_column(conn, "skills", "icon", "icon TEXT NOT NULL DEFAULT ''")?;
    ensure_column(
        conn,
        "mcp_servers",
        "description",
        "description TEXT NOT NULL DEFAULT ''",
    )?;
    ensure_column(conn, "mcp_servers", "icon", "icon TEXT NOT NULL DEFAULT ''")?;
    conn.execute("DELETE FROM vault_items WHERE id = ''", [])?;
    Ok(())
}

/// 补齐默认设置项（INSERT OR IGNORE，不会覆盖用户已有值）
fn seed_defaults(conn: &Connection) -> rusqlite::Result<()> {
    let defaults: Vec<(&str, &str)> = vec![
        ("theme", "system"),
        ("auto_lock_minutes", "10"),
        ("clipboard_enabled", "true"),
        ("clipboard_clear_secs", "20"),
        ("clipboard_notice_seen", "false"),
        ("clipboard_paused_until", ""),
        ("startup", "window"),
        ("close_action", "tray"),
        ("autostart", "false"),
        ("dnd_enabled", "true"),
        ("dnd_start", "22:00"),
        ("dnd_end", "08:00"),
        ("quick_capture_enabled", "true"),
        ("quick_capture_allow_fullscreen", "false"),
        ("screenshot_protect", "true"),
        ("clear_clipboard_on_lock", "true"),
        ("backup_auto", "false"),
        ("backup_dir", ""),
        ("reminder_time", "09:00"),
        ("last_exit_clean", "true"),
        ("pending_import", ""),
        ("plugins_github_token", ""),
        ("voice_shortcut", "Ctrl+Alt+Space"),
        ("voice_auto_end_secs", "60"),
        ("voice_brief_chars", "40"),
        ("tts_provider", "auto"),
        ("tts_base", ""),
        ("tts_model", "tts-1"),
        ("tts_voice", "alloy"),
        ("tts_key", ""),
        ("tts_rate", "1"),
    ];
    for (k, v) in defaults {
        conn.execute(
            "INSERT OR IGNORE INTO settings(key, value) VALUES(?1, ?2)",
            rusqlite::params![k, v],
        )?;
    }
    Ok(())
}

pub fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        rusqlite::params![key],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings(key, value) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![key, value],
    )?;
    Ok(())
}

pub fn bool_setting(conn: &Connection, key: &str) -> bool {
    get_setting(conn, key).map(|v| v == "true").unwrap_or(false)
}

pub fn int_setting(conn: &Connection, key: &str, fallback: i64) -> i64 {
    get_setting(conn, key)
        .and_then(|v| v.parse().ok())
        .unwrap_or(fallback)
}

/// 记录关联标签（tag_names 为标签名数组）
pub fn set_record_tags(
    conn: &Connection,
    record_type: &str,
    record_id: &str,
    tag_names: &[String],
) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM record_tags WHERE record_type = ?1 AND record_id = ?2",
        rusqlite::params![record_type, record_id],
    )?;
    for name in tag_names.iter().take(10) {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 20 {
            continue;
        }
        let tag_id = match conn.query_row(
            "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
            rusqlite::params![name],
            |r| r.get::<_, String>(0),
        ) {
            Ok(id) => id,
            Err(_) => {
                let id = crate::util::new_id();
                conn.execute(
                    "INSERT OR IGNORE INTO tags(id, name, color, created_at) VALUES(?1, ?2, 0, ?3)",
                    rusqlite::params![id, name, crate::util::now()],
                )?;
                conn.query_row(
                    "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
                    rusqlite::params![name],
                    |r| r.get::<_, String>(0),
                )?
            }
        };
        conn.execute(
            "INSERT OR IGNORE INTO record_tags(record_type, record_id, tag_id) VALUES(?1, ?2, ?3)",
            rusqlite::params![record_type, record_id, tag_id],
        )?;
    }
    // 清理无引用标签
    conn.execute(
        "DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM record_tags)",
        [],
    )?;
    Ok(())
}

pub fn record_tags(conn: &Connection, record_type: &str, record_id: &str) -> Vec<String> {
    let mut stmt = match conn.prepare(
        "SELECT t.name FROM record_tags rt JOIN tags t ON t.id = rt.tag_id
         WHERE rt.record_type = ?1 AND rt.record_id = ?2 ORDER BY t.name COLLATE NOCASE",
    ) {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    let rows = stmt.query_map(rusqlite::params![record_type, record_id], |r| {
        r.get::<_, String>(0)
    });
    match rows {
        Ok(iter) => iter.filter_map(|x| x.ok()).collect(),
        Err(_) => vec![],
    }
}

/// 检查一条记录是否带指定标签（用于标签筛选）
pub fn has_tag(conn: &Connection, record_type: &str, record_id: &str, tag: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM record_tags rt JOIN tags t ON t.id = rt.tag_id
         WHERE rt.record_type = ?1 AND rt.record_id = ?2 AND t.name = ?3 COLLATE NOCASE",
        rusqlite::params![record_type, record_id, tag],
        |_| Ok(()),
    )
    .is_ok()
}
