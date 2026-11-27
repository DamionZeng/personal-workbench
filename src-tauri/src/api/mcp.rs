use crate::api::net;
use crate::{util, AppState};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::State;

const PROTOCOL_LATEST: &str = "2025-11-25";
const PROTOCOL_FALLBACK: &str = "2025-06-18";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

struct StdioConn {
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>,
    next_id: AtomicU64,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
}

struct HttpConn {
    url: String,
    headers: Vec<(String, String)>,
    session_id: Mutex<Option<String>>,
    protocol_version: Mutex<String>,
    next_id: AtomicU64,
}

enum Conn {
    Stdio(Arc<StdioConn>),
    Http(Arc<HttpConn>),
}

impl Conn {
    fn shutdown(&self) {
        if let Conn::Stdio(c) = self {
            let mut child = match c.child.lock() {
                Ok(c) => c,
                Err(_) => return,
            };
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let pid = child.id().to_string();
                let _ = Command::new("taskkill")
                    .args(["/T", "/F", "/PID", &pid])
                    .creation_flags(0x0800_0000)
                    .output();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Default)]
pub struct McpManager {
    conns: Mutex<HashMap<String, Arc<Conn>>>,
    status: Mutex<HashMap<String, (String, Option<String>)>>,
}

impl McpManager {
    fn get(&self, id: &str) -> Option<Arc<Conn>> {
        self.conns.lock().ok()?.get(id).cloned()
    }

    fn set_status(&self, id: &str, status: &str, error: Option<String>) {
        if let Ok(mut map) = self.status.lock() {
            map.insert(id.to_string(), (status.to_string(), error));
        }
    }

    fn status_of(&self, id: &str) -> (String, Option<String>) {
        if let Ok(map) = self.status.lock() {
            if let Some((s, e)) = map.get(id) {
                return (s.clone(), e.clone());
            }
        }
        if self.get(id).is_some() {
            ("ready".to_string(), None)
        } else {
            ("stopped".to_string(), None)
        }
    }

    fn remove(&self, id: &str) {
        let conn = self.conns.lock().ok().and_then(|mut m| m.remove(id));
        if let Some(c) = conn {
            c.shutdown();
        }
        if let Ok(mut map) = self.status.lock() {
            map.remove(id);
        }
    }

    pub fn stop_all(&self) {
        if let Ok(mut map) = self.conns.lock() {
            for (_, c) in map.drain() {
                c.shutdown();
            }
        }
        if let Ok(mut map) = self.status.lock() {
            map.clear();
        }
    }
}

// ---------------------------------------------------------------------------
// 配置读取
// ---------------------------------------------------------------------------

struct McpConfig {
    transport: String,
    command: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
    url: String,
    headers: Vec<(String, String)>,
}

fn parse_list(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn parse_map(raw: &str) -> Vec<(String, String)> {
    serde_json::from_str::<HashMap<String, String>>(raw)
        .unwrap_or_default()
        .into_iter()
        .collect()
}

fn load_config(state: &AppState, id: &str) -> Result<McpConfig, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.query_row(
        "SELECT transport, command, args, env, url, headers
         FROM mcp_servers WHERE id = ?1",
        params![id],
        |r| {
            Ok(McpConfig {
                transport: r.get(0)?,
                command: r.get(1)?,
                args: parse_list(&r.get::<_, String>(2)?),
                env: parse_map(&r.get::<_, String>(3)?),
                url: r.get(4)?,
                headers: parse_map(&r.get::<_, String>(5)?),
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "MCP 服务不存在".to_string())
}

fn row_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let id: String = row.get(0)?;
    let args: String = row.get(4)?;
    let env: String = row.get(5)?;
    let headers: String = row.get(7)?;
    let tools: String = row.get(10)?;
    Ok(json!({
        "id": id,
        "name": row.get::<_, String>(1)?,
        "transport": row.get::<_, String>(2)?,
        "command": row.get::<_, String>(3)?,
        "args": serde_json::from_str::<Value>(&args).unwrap_or(json!([])),
        "env": serde_json::from_str::<Value>(&env).unwrap_or(json!({})),
        "url": row.get::<_, String>(6)?,
        "headers": serde_json::from_str::<Value>(&headers).unwrap_or(json!({})),
        "enabled": row.get::<_, i64>(8)?,
        "auto_approve": row.get::<_, i64>(9)?,
        "tools": serde_json::from_str::<Value>(&tools).unwrap_or(json!([])),
        "description": row.get::<_, String>(11)?,
        "icon": row.get::<_, String>(12)?,
        "created_at": row.get::<_, String>(13)?,
        "updated_at": row.get::<_, String>(14)?,
    }))
}

fn server_row(state: &AppState, id: &str) -> Result<Value, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let mut row = conn
        .query_row(
            "SELECT id, name, transport, command, args, env, url, headers, enabled,
                auto_approve, tools, description, icon, created_at, updated_at
             FROM mcp_servers WHERE id = ?1",
            params![id],
            row_value,
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "MCP 服务不存在".to_string())?;
    let (status, error) = state.mcp.status_of(id);
    if let Some(obj) = row.as_object_mut() {
        obj.insert("status".to_string(), json!(status));
        obj.insert("error".to_string(), json!(error));
    }
    Ok(row)
}

fn save_tools(state: &AppState, id: &str, tools: &Value) {
    if let Ok(conn) = state.db.lock() {
        let _ = conn.execute(
            "UPDATE mcp_servers SET tools = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, tools.to_string(), util::now()],
        );
    }
}

// ---------------------------------------------------------------------------
// stdio 传输
// ---------------------------------------------------------------------------

fn spawn_stdio(cfg: &McpConfig) -> Result<Conn, String> {
    if cfg.command.trim().is_empty() {
        return Err("启动命令不能为空".to_string());
    }
    let mut cmd = build_stdio_command(cfg);
    for (k, v) in &cfg.env {
        if !k.trim().is_empty() {
            cmd.env(k.trim(), v);
        }
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 MCP 进程：{}", e))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法打开 MCP 进程输入".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法打开 MCP 进程输出".to_string())?;
    let stderr = child.stderr.take();

    let pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let pending_reader = pending.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().flatten() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if let Ok(msg) = serde_json::from_str::<Value>(line) {
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    if let Some(tx) = pending_reader.lock().ok().and_then(|mut m| m.remove(&id)) {
                        let _ = tx.send(msg);
                    }
                }
            }
        }
    });

    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    if let Some(err) = stderr {
        let tail = stderr_tail.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(err);
            for line in reader.lines().flatten() {
                if let Ok(mut q) = tail.lock() {
                    if q.len() >= 40 {
                        q.pop_front();
                    }
                    q.push_back(line);
                }
            }
        });
    }

    Ok(Conn::Stdio(Arc::new(StdioConn {
        child: Mutex::new(child),
        stdin: Mutex::new(stdin),
        pending,
        next_id: AtomicU64::new(1),
        stderr_tail,
    })))
}

fn build_stdio_command(cfg: &McpConfig) -> Command {
    #[cfg(windows)]
    {
        let trimmed = cfg.command.trim();
        if !trimmed.to_lowercase().ends_with(".exe") {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/C", trimmed]);
            cmd.args(&cfg.args);
            return cmd;
        }
    }
    let mut cmd = Command::new(cfg.command.trim());
    cmd.args(&cfg.args);
    cmd
}

fn stdio_write(conn: &StdioConn, msg: &Value) -> Result<(), String> {
    let line = serde_json::to_string(msg).map_err(|e| e.to_string())?;
    let mut stdin = conn.stdin.lock().map_err(|e| e.to_string())?;
    stdin
        .write_all(line.as_bytes())
        .map_err(|e| format!("写入 MCP 进程失败：{}", e))?;
    stdin
        .write_all(b"\n")
        .map_err(|e| format!("写入 MCP 进程失败：{}", e))?;
    stdin.flush().map_err(|e| e.to_string())
}

fn stdio_notify(conn: &StdioConn, method: &str) -> Result<(), String> {
    stdio_write(conn, &json!({ "jsonrpc": "2.0", "method": method }))
}

fn stdio_request(
    conn: &StdioConn,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<Value, String> {
    let id = conn.next_id.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    conn.pending
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, tx);
    if let Err(e) = stdio_write(
        conn,
        &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
    ) {
        if let Ok(mut m) = conn.pending.lock() {
            m.remove(&id);
        }
        return Err(e);
    }
    match rx.recv_timeout(timeout) {
        Ok(msg) => {
            if let Some(err) = msg.get("error") {
                return Err(rpc_error(err));
            }
            Ok(msg.get("result").cloned().unwrap_or(Value::Null))
        }
        Err(_) => {
            if let Ok(mut m) = conn.pending.lock() {
                m.remove(&id);
            }
            let tail = conn
                .stderr_tail
                .lock()
                .map(|q| q.iter().cloned().collect::<Vec<_>>().join(" | "))
                .unwrap_or_default();
            Err(if tail.is_empty() {
                "MCP 服务响应超时".to_string()
            } else {
                format!("MCP 服务响应超时：{}", tail.chars().take(300).collect::<String>())
            })
        }
    }
}

// ---------------------------------------------------------------------------
// HTTP 传输
// ---------------------------------------------------------------------------

fn http_headers(conn: &HttpConn) -> Vec<(String, String)> {
    let mut headers = vec![
        ("Content-Type".to_string(), "application/json".to_string()),
        (
            "Accept".to_string(),
            "application/json, text/event-stream".to_string(),
        ),
    ];
    headers.extend(conn.headers.clone());
    if let Ok(sid) = conn.session_id.lock() {
        if let Some(sid) = sid.as_ref() {
            headers.push(("Mcp-Session-Id".to_string(), sid.clone()));
        }
    }
    if let Ok(pv) = conn.protocol_version.lock() {
        if !pv.is_empty() {
            headers.push(("MCP-Protocol-Version".to_string(), pv.clone()));
        }
    }
    headers
}

fn parse_rpc_body(body: &str) -> Result<Value, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err("MCP 服务返回空响应".to_string());
    }
    if trimmed.starts_with("data:") || trimmed.contains("\ndata:") {
        let mut fallback: Option<Value> = None;
        for line in trimmed.lines() {
            let line = line.trim();
            let data = match line.strip_prefix("data:") {
                Some(d) => d.trim(),
                None => continue,
            };
            if data.is_empty() || data == "[DONE]" {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(data) {
                if v.get("id").is_some() || v.get("result").is_some() || v.get("error").is_some() {
                    return Ok(v);
                }
                fallback = Some(v);
            }
        }
        return fallback.ok_or_else(|| "无法解析 MCP SSE 响应".to_string());
    }
    serde_json::from_str(trimmed).map_err(|_| "无法解析 MCP 响应".to_string())
}

fn http_request(
    conn: &HttpConn,
    method: &str,
    params: Value,
    timeout: u64,
) -> Result<Value, String> {
    let id = conn.next_id.fetch_add(1, Ordering::SeqCst);
    let body = serde_json::to_string(
        &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
    )
    .map_err(|e| e.to_string())?;
    let headers = http_headers(conn);
    let (status, resp_headers, resp_body) = net::http_post(&conn.url, &headers, &body, timeout)?;

    for line in resp_headers.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("mcp-session-id") {
                if let Ok(mut sid) = conn.session_id.lock() {
                    *sid = Some(v.trim().to_string());
                }
            }
        }
    }

    let parsed = parse_rpc_body(&resp_body);
    if !(200..300).contains(&status) {
        if let Ok(v) = &parsed {
            if let Some(err) = v.get("error") {
                return Err(rpc_error(err));
            }
        }
        let text: String = resp_body.chars().take(200).collect();
        return Err(format!("MCP 服务返回 {}{}", status, text));
    }
    let value = parsed?;
    if let Some(err) = value.get("error") {
        return Err(rpc_error(err));
    }
    Ok(value.get("result").cloned().unwrap_or(Value::Null))
}

fn http_notify(conn: &HttpConn, method: &str) -> Result<(), String> {
    let body = serde_json::to_string(&json!({ "jsonrpc": "2.0", "method": method }))
        .map_err(|e| e.to_string())?;
    let _ = net::http_post(&conn.url, &http_headers(conn), &body, 30)?;
    Ok(())
}

fn rpc_error(err: &Value) -> String {
    let code = err.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
    let msg = err
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("未知错误");
    format!("MCP 错误（{}）：{}", code, msg)
}

// ---------------------------------------------------------------------------
// 初始化 / 工具
// ---------------------------------------------------------------------------

fn init_params(version: &str) -> Value {
    json!({
        "protocolVersion": version,
        "capabilities": {},
        "clientInfo": { "name": "personal-workbench", "version": env!("CARGO_PKG_VERSION") },
    })
}

fn is_version_error(err: &str) -> bool {
    let e = err.to_lowercase();
    e.contains("protocol") || e.contains("version")
}

fn connect_conn(cfg: &McpConfig) -> Result<Conn, String> {
    match cfg.transport.as_str() {
        "http" => {
            if cfg.url.trim().is_empty() {
                return Err("远程 MCP 地址不能为空".to_string());
            }
            let conn = Arc::new(HttpConn {
                url: cfg.url.trim().to_string(),
                headers: cfg.headers.clone(),
                session_id: Mutex::new(None),
                protocol_version: Mutex::new(String::new()),
                next_id: AtomicU64::new(1),
            });
            let mut version = PROTOCOL_LATEST.to_string();
            let mut result = http_request(&conn, "initialize", init_params(&version), 60);
            if let Err(e) = &result {
                if is_version_error(e) {
                    version = PROTOCOL_FALLBACK.to_string();
                    result = http_request(&conn, "initialize", init_params(&version), 60);
                }
            }
            let value = result?;
            if let Ok(mut pv) = conn.protocol_version.lock() {
                *pv = value
                    .get("protocolVersion")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&version)
                    .to_string();
            }
            http_notify(&conn, "notifications/initialized").ok();
            Ok(Conn::Http(conn))
        }
        _ => {
            let conn = match spawn_stdio(cfg)? {
                Conn::Stdio(c) => c,
                _ => return Err("MCP 传输类型错误".to_string()),
            };
            let mut version = PROTOCOL_LATEST.to_string();
            let mut result = stdio_request(&conn, "initialize", init_params(&version), REQUEST_TIMEOUT);
            if let Err(e) = &result {
                if is_version_error(e) {
                    version = PROTOCOL_FALLBACK.to_string();
                    result = stdio_request(&conn, "initialize", init_params(&version), REQUEST_TIMEOUT);
                }
            }
            result?;
            stdio_notify(&conn, "notifications/initialized").ok();
            Ok(Conn::Stdio(conn))
        }
    }
}

fn conn_request(conn: &Conn, method: &str, params: Value) -> Result<Value, String> {
    match conn {
        Conn::Stdio(c) => stdio_request(c, method, params, REQUEST_TIMEOUT),
        Conn::Http(c) => http_request(c, method, params, 60),
    }
}

fn list_tools(conn: &Conn) -> Result<Value, String> {
    let result = conn_request(conn, "tools/list", json!({}))?;
    Ok(result.get("tools").cloned().unwrap_or(json!([])))
}

fn flatten_call_result(result: &Value) -> Value {
    let is_error = result
        .get("isError")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut texts: Vec<String> = vec![];
    if let Some(arr) = result.get("content").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                texts.push(t.to_string());
            }
        }
    }
    if texts.is_empty() {
        texts.push(result.to_string());
    }
    json!({ "ok": !is_error, "text": texts.join("\n"), "raw": result })
}

/// 确保已连接；已连接直接返回
fn ensure_connected(state: &AppState, id: &str) -> Result<Arc<Conn>, String> {
    if let Some(c) = state.mcp.get(id) {
        return Ok(c);
    }
    let cfg = load_config(state, id)?;
    state.mcp.set_status(id, "connecting", None);
    match connect_conn(&cfg) {
        Ok(conn) => {
            let arc = Arc::new(conn);
            let tools = list_tools(&arc).unwrap_or_else(|_| json!([]));
            save_tools(state, id, &tools);
            if let Ok(mut map) = state.mcp.conns.lock() {
                map.insert(id.to_string(), arc.clone());
            }
            state.mcp.set_status(id, "ready", None);
            Ok(arc)
        }
        Err(e) => {
            state.mcp.set_status(id, "error", Some(e.clone()));
            Err(e)
        }
    }
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

#[tauri::command(async)]
pub fn mcp_server_list(state: State<'_, AppState>) -> Result<Value, String> {
    let rows: Vec<Value> = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, transport, command, args, env, url, headers, enabled,
                    auto_approve, tools, description, icon, created_at, updated_at
                 FROM mcp_servers ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let iter = stmt.query_map([], row_value).map_err(|e| e.to_string())?;
        iter.flatten().collect()
    };
    let mut out: Vec<Value> = vec![];
    for mut row in rows {
        let id = row
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let (status, error) = state.mcp.status_of(&id);
        if let Some(obj) = row.as_object_mut() {
            obj.insert("status".to_string(), json!(status));
            obj.insert("error".to_string(), json!(error));
        }
        out.push(row);
    }
    Ok(json!(out))
}

/// 下载 MCP 图标到数据目录，返回本地路径
fn save_mcp_icon(data_dir: &std::path::Path, id: &str, url: &str) -> Option<String> {
    let url = url.trim();
    if url.is_empty() {
        return None;
    }
    let ext = match url
        .split('?')
        .next()
        .unwrap_or("")
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "png" => "png",
        "jpg" | "jpeg" => "jpg",
        "webp" => "webp",
        "gif" => "gif",
        "svg" => "svg",
        _ => "png",
    };
    let dir = data_dir.join("icons");
    std::fs::create_dir_all(&dir).ok()?;
    let dest = dir.join(format!("mcp-{}.{}", id, ext));
    crate::api::net::download_file(url, &dest, &[], 5 * 1024 * 1024).ok()?;
    Some(dest.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn mcp_save(state: State<'_, AppState>, config: Value) -> Result<Value, String> {    let name = config
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return Err("名称不能为空".to_string());
    }
    let transport = config
        .get("transport")
        .and_then(|v| v.as_str())
        .unwrap_or("stdio")
        .to_string();
    if !["stdio", "http"].contains(&transport.as_str()) {
        return Err("传输方式无效".to_string());
    }
    let id = config
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let id = if id.is_empty() { util::new_id() } else { id };
    let command = config
        .get("command")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let url = config
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if transport == "stdio" && command.is_empty() {
        return Err("stdio 服务需要填写启动命令".to_string());
    }
    if transport == "http" && !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("远程地址必须以 http:// 或 https:// 开头".to_string());
    }
    let args = config.get("args").cloned().unwrap_or(json!([]));
    let args = if args.is_array() { args } else { json!([]) };
    let env = config.get("env").cloned().unwrap_or(json!({}));
    let env = if env.is_object() { env } else { json!({}) };
    let headers = config.get("headers").cloned().unwrap_or(json!({}));
    let headers = if headers.is_object() { headers } else { json!({}) };
    let enabled = config.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    let auto_approve = config
        .get("auto_approve")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let description = config
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let logo_url = config
        .get("logoUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let icon = save_mcp_icon(&state.data_dir, &id, &logo_url).unwrap_or_default();

    state.mcp.remove(&id);

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let now = util::now();
        conn.execute(
            "INSERT INTO mcp_servers(id, name, transport, command, args, env, url, headers,
                enabled, auto_approve, tools, description, icon, created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, '[]', ?11, ?12, ?13, ?13)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                transport = excluded.transport,
                command = excluded.command,
                args = excluded.args,
                env = excluded.env,
                url = excluded.url,
                headers = excluded.headers,
                enabled = excluded.enabled,
                auto_approve = excluded.auto_approve,
                tools = '[]',
                description = CASE WHEN excluded.description <> '' THEN excluded.description ELSE description END,
                icon = CASE WHEN excluded.icon <> '' THEN excluded.icon ELSE icon END,
                updated_at = excluded.updated_at",
            params![
                id,
                name,
                transport,
                command,
                args.to_string(),
                env.to_string(),
                url,
                headers.to_string(),
                if enabled { 1 } else { 0 },
                if auto_approve { 1 } else { 0 },
                description,
                icon,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    server_row(&state, &id)
}

#[tauri::command(async)]
pub fn mcp_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    state.mcp.remove(&id);
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM mcp_servers WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn mcp_set_enabled(
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<Value, String> {
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE mcp_servers SET enabled = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, if enabled { 1 } else { 0 }, util::now()],
        )
        .map_err(|e| e.to_string())?;
    }
    if !enabled {
        state.mcp.remove(&id);
    }
    server_row(&state, &id)
}

#[tauri::command(async)]
pub fn mcp_connect(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    if let Some(conn) = state.mcp.get(&id) {
        let tools = list_tools(&conn).unwrap_or_else(|_| json!([]));
        save_tools(&state, &id, &tools);
        let (status, error) = state.mcp.status_of(&id);
        return Ok(json!({ "status": status, "tools": tools, "error": error }));
    }
    let conn = ensure_connected(&state, &id)?;
    let tools = list_tools(&conn).unwrap_or_else(|_| json!([]));
    save_tools(&state, &id, &tools);
    Ok(json!({ "status": "ready", "tools": tools }))
}

#[tauri::command(async)]
pub fn mcp_disconnect(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    state.mcp.remove(&id);
    Ok(json!({ "status": "stopped" }))
}

#[tauri::command(async)]
pub fn mcp_tools(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    match ensure_connected(&state, &id) {
        Ok(conn) => match list_tools(&conn) {
            Ok(tools) => {
                save_tools(&state, &id, &tools);
                Ok(json!({ "tools": tools, "stale": false }))
            }
            Err(e) => {
                let cached = cached_tools(&state, &id);
                Ok(json!({ "tools": cached, "stale": true, "error": e }))
            }
        },
        Err(e) => {
            let cached = cached_tools(&state, &id);
            if !cached.as_array().map(|a| a.is_empty()).unwrap_or(true) {
                Ok(json!({ "tools": cached, "stale": true, "error": e }))
            } else {
                Err(e)
            }
        }
    }
}

fn cached_tools(state: &AppState, id: &str) -> Value {
    let conn = match state.db.lock() {
        Ok(c) => c,
        Err(_) => return json!([]),
    };
    conn.query_row(
        "SELECT tools FROM mcp_servers WHERE id = ?1",
        params![id],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
    .unwrap_or(json!([]))
}

#[tauri::command(async)]
pub fn mcp_call(
    state: State<'_, AppState>,
    id: String,
    tool: String,
    args: Value,
) -> Result<Value, String> {
    let conn = ensure_connected(&state, &id)?;
    let args = if args.is_object() { args } else { json!({}) };
    let params = json!({ "name": tool, "arguments": args });
    let mut result = conn_request(&conn, "tools/call", params.clone());
    if let Err(e) = &result {
        let lower = e.to_lowercase();
        if lower.contains("session") || lower.contains("404") {
            state.mcp.remove(&id);
            let conn = ensure_connected(&state, &id)?;
            result = conn_request(&conn, "tools/call", params);
        }
    }
    Ok(flatten_call_result(&result?))
}
