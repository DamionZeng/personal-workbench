use crate::api::net;
use crate::db;
use crate::util;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::AppState;

const SKILL_MAX_FILES: usize = 50;
const SKILL_MAX_BYTES: usize = 2 * 1024 * 1024;
const SKILL_MAX_FILE_BYTES: usize = 512 * 1024;

/// 技能落盘目录（位于应用数据目录下）
pub const SKILLS_DIR: &str = "skills";

/// 技能市场列表（官网同源接口，支持服务端分类筛选与搜索）
const MS_SKILL_LIST_API: &str = "https://www.modelscope.cn/api/v1/dolphin/skills";
const MS_CATALOGUES_API: &str = "https://www.modelscope.cn/api/v1/catalogues?Business=skills";
const MS_SKILL_ARCHIVE: &str = "https://www.modelscope.cn/skills";
const MS_SKILL_ZIP_MAX: u64 = 64 * 1024 * 1024;
const MS_MCP_SITEMAP: &str = "https://www.modelscope.cn/sitemap-mcp.xml";
const MS_MCP_DETAIL: &str = "https://www.modelscope.cn/openapi/v1/mcp/servers/";
const MS_MCP_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const MS_MCP_CONCURRENCY: usize = 4;
const MS_MCP_CACHE_FILE: &str = "modelscope_mcp.json";

static MS_MCP_MEM: Mutex<Option<(Instant, Vec<Value>)>> = Mutex::new(None);
static MS_MCP_BUILDING: AtomicBool = AtomicBool::new(false);
static MS_MCP_LAST_FAIL: Mutex<Option<Instant>> = Mutex::new(None);

/// 技能市场来源：GitHub 公开技能仓库（魔搭不可用时的兜底）
const SKILL_MARKET_REPOS: &[&str] = &["anthropics/skills", "vercel-labs/skills"];
const SKILL_MARKET_TTL: Duration = Duration::from_secs(10 * 60);
const SKILL_MARKET_CONCURRENCY: usize = 6;

static SKILL_MARKET_CACHE: Mutex<Option<(Instant, Vec<Value>)>> = Mutex::new(None);

const TEXT_EXTS: &[&str] = &[
    "md", "txt", "json", "yaml", "yml", "js", "ts", "jsx", "tsx", "py", "sh", "ps1", "html",
    "css", "csv",
];

fn enc(raw: &str) -> String {
    let mut out = String::new();
    for b in raw.bytes() {
        let c = b as char;
        if c.is_ascii_alphanumeric() || "-_.~".contains(c) {
            out.push(c);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn enc_path(raw: &str) -> String {
    raw.split('/')
        .map(|seg| enc(seg))
        .collect::<Vec<_>>()
        .join("/")
}

fn is_text_path(path: &str) -> bool {
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    TEXT_EXTS.contains(&ext.as_str())
}

fn github_headers(conn: &Connection) -> Vec<(String, String)> {
    let mut headers = vec![
        ("User-Agent".to_string(), "personal-workbench".to_string()),
        (
            "Accept".to_string(),
            "application/vnd.github+json".to_string(),
        ),
    ];
    if let Some(token) = db::get_setting(conn, "plugins_github_token") {
        let token = token.trim();
        if !token.is_empty() {
            headers.push(("Authorization".to_string(), format!("Bearer {}", token)));
        }
    }
    headers
}

// ---------------------------------------------------------------------------
// 市场
// ---------------------------------------------------------------------------

/// 官方 MCP Registry（魔搭目录不可用时的兜底）
fn market_mcp_search_registry(
    query: String,
    cursor: Option<String>,
    limit: i64,
) -> Result<Value, String> {
    let mut url = format!(
        "https://registry.modelcontextprotocol.io/v0/servers?limit={}",
        limit
    );
    if !query.trim().is_empty() {
        url.push_str(&format!("&search={}", enc(query.trim())));
    }
    if let Some(c) = cursor {
        if !c.trim().is_empty() {
            url.push_str(&format!("&cursor={}", enc(c.trim())));
        }
    }
    let data = net::get_json(&url, &[])?;
    let items: Vec<Value> = data
        .get("servers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|row| row.get("server"))
                .map(|s| {
                    let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    json!({
                        "id": name,
                        "name": name,
                        "title": s.get("title").and_then(|v| v.as_str()).unwrap_or(name),
                        "description": s.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                        "version": s.get("version").and_then(|v| v.as_str()).unwrap_or(""),
                        "packages": s.get("packages").cloned().unwrap_or(json!([])),
                        "remotes": s.get("remotes").cloned().unwrap_or(json!([])),
                        "repository": s.get("repository").cloned().unwrap_or(Value::Null),
                        "source": "registry",
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({
        "items": items,
        "nextCursor": data.pointer("/metadata/nextCursor").cloned().unwrap_or(Value::Null),
        "total": Value::Null,
        "source": "registry",
    }))
}

fn url_seg(raw: &str) -> String {
    raw.split('/')
        .map(|seg| {
            seg.bytes()
                .map(|b| {
                    let c = b as char;
                    if c.is_ascii_alphanumeric() || "-_.~@".contains(c) {
                        c.to_string()
                    } else {
                        format!("%{:02X}", b)
                    }
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn ms_cache_path(data_dir: &Path) -> PathBuf {
    data_dir.join("cache").join(MS_MCP_CACHE_FILE)
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn extract_mcp_ids(xml: &str) -> Vec<String> {
    let marker = "/mcp/servers/";
    let mut out: Vec<String> = Vec::new();
    for seg in xml.split("<loc>").skip(1) {
        let url = seg.split("</loc>").next().unwrap_or("").trim();
        if let Some(pos) = url.find(marker) {
            let id = url[pos + marker.len()..].trim_matches('/').to_string();
            if !id.is_empty() && !out.contains(&id) {
                out.push(id);
            }
        }
    }
    out
}

fn parse_ms_mcp_item(id: &str, d: &Value) -> Value {
    let name = d.get("name").and_then(|v| v.as_str()).unwrap_or(id);
    let chinese = d
        .get("chinese_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let title = if chinese.is_empty() { name } else { chinese };
    let source_url = d
        .get("source_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let repository = if source_url.is_empty() {
        Value::Null
    } else {
        json!({ "url": source_url })
    };
    json!({
        "id": id,
        "name": name,
        "title": title,
        "description": d.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "version": "",
        "packages": [],
        "remotes": [],
        "repository": repository,
        "serverConfig": d.get("server_config").cloned().unwrap_or(json!([])),
        "categories": d.get("categories").cloned().unwrap_or(json!([])),
        "author": d.get("owner").and_then(|v| v.as_str()).unwrap_or(""),
        "views": d.get("view_count").cloned().unwrap_or(json!(0)),
        "isHosted": d.get("is_hosted").cloned().unwrap_or(json!(false)),
        "sourceUrl": format!("https://www.modelscope.cn/mcp/servers/{}", id),
        "source": "modelscope",
        "readme": d.get("readme").and_then(|v| v.as_str()).unwrap_or(""),
        "logoUrl": d.get("logo_url").and_then(|v| v.as_str()).unwrap_or(""),
    })
}

/// 详情接口限流较严（429），这里做几次退避重试
fn fetch_ms_mcp_item(id: &str) -> Option<Value> {
    let url = format!("{}{}", MS_MCP_DETAIL, url_seg(id));
    for attempt in 0..3 {
        match net::get_json(&url, &[]) {
            Ok(data) => {
                let d = data.get("data")?;
                return Some(parse_ms_mcp_item(id, d));
            }
            Err(err) => {
                if err.contains("（429）") {
                    std::thread::sleep(Duration::from_millis(400 * (attempt + 1)));
                    continue;
                }
                return None;
            }
        }
    }
    None
}

/// 魔搭 MCP 列表接口固定返回 20 条热门服务（含中文说明）
fn fetch_ms_mcp_hot() -> Result<Vec<Value>, String> {
    let data = net::put_json(
        "https://www.modelscope.cn/openapi/v1/mcp/servers",
        &[],
        "{}",
    )?;
    let rows = data
        .pointer("/data/mcp_server_list")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let items: Vec<Value> = rows
        .iter()
        .map(|s| {
            let id = s.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = s.get("name").and_then(|v| v.as_str()).unwrap_or(id);
            let chinese = s
                .get("chinese_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let title = if chinese.is_empty() { name } else { chinese };
            json!({
                "id": id,
                "name": name,
                "title": title,
                "description": s.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                "version": "",
                "packages": [],
                "remotes": [],
                "repository": Value::Null,
                "serverConfig": json!([]),
                "categories": s.get("categories").cloned().unwrap_or(json!([])),
                "author": s.get("publisher").and_then(|v| v.as_str()).unwrap_or(""),
                "views": s.get("view_count").cloned().unwrap_or(json!(0)),
                "isHosted": false,
                "sourceUrl": format!("https://www.modelscope.cn/mcp/servers/{}", id),
                "source": "modelscope",
                "logoUrl": s.get("logo_url").and_then(|v| v.as_str()).unwrap_or(""),
            })
        })
        .collect();
    if items.is_empty() {
        return Err("魔搭热门 MCP 列表为空".to_string());
    }
    Ok(items)
}

fn build_ms_mcp_catalog(data_dir: &Path) -> Result<Vec<Value>, String> {
    let xml = net::get_text(MS_MCP_SITEMAP, &[])?;
    let ids = extract_mcp_ids(&xml);
    if ids.is_empty() {
        return Err("魔搭 MCP 目录为空".to_string());
    }

    let mut slots: Vec<Option<Value>> = vec![None; ids.len()];
    std::thread::scope(|scope| {
        for (chunk, out) in ids
            .chunks(MS_MCP_CONCURRENCY)
            .zip(slots.chunks_mut(MS_MCP_CONCURRENCY))
        {
            scope.spawn(move || {
                for (i, id) in chunk.iter().enumerate() {
                    out[i] = fetch_ms_mcp_item(id);
                }
            });
        }
    });

    let items: Vec<Value> = slots.into_iter().flatten().collect();
    if items.is_empty() {
        return Err("魔搭 MCP 详情加载失败".to_string());
    }

    let path = ms_cache_path(data_dir);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let payload = json!({ "fetched_at": now_secs(), "items": items.clone() });
    let _ = fs::write(&path, payload.to_string());

    *MS_MCP_MEM.lock().unwrap() = Some((Instant::now(), items.clone()));
    Ok(items)
}

/// 目录同步较慢（约 1 分钟），放到后台线程执行，避免阻塞界面
fn ensure_ms_mcp_build(data_dir: &Path) {
    {
        let last = MS_MCP_LAST_FAIL.lock().unwrap();
        if let Some(time) = last.as_ref() {
            if time.elapsed() < Duration::from_secs(300) {
                return;
            }
        }
    }
    if MS_MCP_BUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let dir = data_dir.to_path_buf();
    std::thread::spawn(move || {
        let ok = build_ms_mcp_catalog(&dir).is_ok();
        MS_MCP_BUILDING.store(false, Ordering::SeqCst);
        if !ok {
            *MS_MCP_LAST_FAIL.lock().unwrap() = Some(Instant::now());
        }
    });
}

fn load_ms_mcp_catalog(data_dir: &Path) -> Result<Vec<Value>, String> {
    {
        let guard = MS_MCP_MEM.lock().unwrap();
        if let Some((time, items)) = guard.as_ref() {
            if time.elapsed() < MS_MCP_TTL && !items.is_empty() {
                return Ok(items.clone());
            }
        }
    }

    let path = ms_cache_path(data_dir);
    if let Ok(text) = fs::read_to_string(&path) {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if let Some(items) = value.get("items").and_then(|v| v.as_array()) {
                if !items.is_empty() {
                    let items = items.clone();
                    let fetched = value
                        .get("fetched_at")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let age = now_secs() - fetched;
                    if fetched > 0 && age >= 0 && age < MS_MCP_TTL.as_secs() as i64 {
                        *MS_MCP_MEM.lock().unwrap() = Some((Instant::now(), items.clone()));
                        return Ok(items);
                    }
                    // 过期时先用旧缓存，同时在后台刷新
                    ensure_ms_mcp_build(data_dir);
                    return Ok(items);
                }
            }
        }
    }

    ensure_ms_mcp_build(data_dir);
    Err("魔搭目录正在同步".to_string())
}

fn item_matches(item: &Value, keys: &[&str], q: &str) -> bool {
    keys.iter().any(|key| match item.get(*key) {
        Some(Value::String(s)) => s.to_lowercase().contains(q),
        Some(Value::Array(arr)) => arr
            .iter()
            .any(|v| v.as_str().map(|s| s.to_lowercase().contains(q)).unwrap_or(false)),
        _ => false,
    })
}

fn filter_page(items: Vec<Value>, query: &str, offset: i64, limit: i64) -> (Vec<Value>, i64) {
    let q = query.trim().to_lowercase();
    let filtered: Vec<Value> = if q.is_empty() {
        items
    } else {
        items
            .into_iter()
            .filter(|item| {
                item_matches(item, &["title", "name", "description", "id", "author"], &q)
            })
            .collect()
    };
    let total = filtered.len() as i64;
    let page = filtered
        .into_iter()
        .skip(offset.max(0) as usize)
        .take(limit.max(1) as usize)
        .collect();
    (page, total)
}

/// MCP 市场：魔搭精选目录（中文说明、国内可直连），目录同步中先用热门 20 条；
/// 魔搭不可用时回退官方 Registry
#[tauri::command(async)]
pub fn market_mcp_search(
    state: State<'_, AppState>,
    query: String,
    cursor: Option<String>,
    limit: Option<i64>,
) -> Result<Value, String> {
    let limit = limit.unwrap_or(20).clamp(1, 60);
    let offset = cursor
        .as_deref()
        .and_then(|c| c.trim().parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);

    if let Ok(catalog) = load_ms_mcp_catalog(&state.data_dir) {
        let (items, total) = filter_page(catalog, &query, offset, limit);
        let next = offset + items.len() as i64;
        return Ok(json!({
            "items": items,
            "nextCursor": if next < total { Some(next.to_string()) } else { None },
            "total": total,
            "offset": offset,
            "source": "modelscope",
            "warming": false,
        }));
    }

    match fetch_ms_mcp_hot() {
        Ok(hot) => {
            let (items, total) = filter_page(hot, &query, offset, limit);
            let next = offset + items.len() as i64;
            Ok(json!({
                "items": items,
                "nextCursor": if next < total { Some(next.to_string()) } else { None },
                "total": total,
                "offset": offset,
                "source": "modelscope",
                "warming": true,
            }))
        }
        Err(_) => market_mcp_search_registry(query, cursor, limit),
    }
}

/// 单个服务的完整配置（用于点击「添加」时预填命令/参数）
#[tauri::command(async)]
pub fn mcp_market_detail(id: String) -> Result<Value, String> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err("缺少服务标识".to_string());
    }
    fetch_ms_mcp_item(&id).ok_or_else(|| "获取服务配置失败，请稍后重试".to_string())
}

fn fetch_skill_frontmatter(repo: &str, branch: &str, path: &str) -> Option<(String, String)> {
    let raw = format!(
        "https://raw.githubusercontent.com/{}/{}/{}",
        repo,
        enc_path(branch),
        enc_path(path)
    );
    let text = net::get_text(&raw, &[]).ok()?;
    let (name, desc) = parse_frontmatter(&text);
    Some((name.unwrap_or_default(), desc.unwrap_or_default()))
}

/// 通过 GitHub 公共仓库构建技能市场列表
fn fetch_repo_skills(repo: &str, headers: &[(String, String)]) -> Result<Vec<Value>, String> {
    let info = net::get_json(&format!("https://api.github.com/repos/{}", repo), headers)?;
    let branch = info
        .get("default_branch")
        .and_then(|v| v.as_str())
        .unwrap_or("main")
        .to_string();
    let tree = net::get_json(
        &format!(
            "https://api.github.com/repos/{}/git/trees/{}?recursive=1",
            repo,
            enc_path(&branch)
        ),
        headers,
    )?;

    let mut paths: Vec<String> = tree
        .get("tree")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|node| {
                    let path = node.get("path").and_then(|v| v.as_str())?;
                    if node.get("type").and_then(|v| v.as_str()) != Some("blob") {
                        return None;
                    }
                    if !path
                        .rsplit('/')
                        .next()
                        .map(|f| f.eq_ignore_ascii_case("SKILL.md"))
                        .unwrap_or(false)
                    {
                        return None;
                    }
                    let segs: Vec<&str> = path.split('/').collect();
                    if segs.iter().any(|s| s.starts_with('.')) {
                        return None;
                    }
                    // 只收录 skills/ 下的技能，跳过 template 等目录
                    if !segs.iter().any(|s| s.eq_ignore_ascii_case("skills")) {
                        return None;
                    }
                    Some(path.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    paths.sort();
    paths.dedup();

    // 并发读取 SKILL.md frontmatter，避免逐个串行下载
    let mut metas: Vec<(String, String)> = vec![(String::new(), String::new()); paths.len()];
    {
        let repo_ref: &str = repo;
        let branch_ref: &str = &branch;
        std::thread::scope(|scope| {
            for (chunk, out) in paths
                .chunks(SKILL_MARKET_CONCURRENCY)
                .zip(metas.chunks_mut(SKILL_MARKET_CONCURRENCY))
            {
                scope.spawn(move || {
                    for (i, path) in chunk.iter().enumerate() {
                        if let Some(meta) = fetch_skill_frontmatter(repo_ref, branch_ref, path) {
                            out[i] = meta;
                        }
                    }
                });
            }
        });
    }

    let owner = repo.split('/').next().unwrap_or(repo);
    let mut items = Vec::new();
    for (i, path) in paths.iter().enumerate() {
        let dir = match path.rsplit_once('/') {
            Some((d, _)) => d,
            None => continue,
        };
        if dir.is_empty() {
            continue;
        }
        let folder = dir.rsplit('/').next().unwrap_or(dir);
        let slug = slugify(folder);
        let (fm_name, fm_desc) = metas[i].clone();
        let name = if fm_name.trim().is_empty() {
            folder.to_string()
        } else {
            fm_name
        };
        items.push(json!({
            "id": format!("{}:{}", repo, dir),
            "slug": slug,
            "name": name,
            "author": owner,
            "description": fm_desc,
            "category": repo,
            "installs": 0,
            "sourceUrl": format!("https://github.com/{}/tree/{}/{}", repo, branch, dir),
        }));
    }
    Ok(items)
}

fn build_skill_market(headers: &[(String, String)]) -> Result<Vec<Value>, String> {
    let mut items: Vec<Value> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    for repo in SKILL_MARKET_REPOS {
        match fetch_repo_skills(repo, headers) {
            Ok(mut list) => items.append(&mut list),
            Err(e) => errors.push(format!("{}（{}）", repo, e)),
        }
    }
    if items.is_empty() {
        return Err(if errors.is_empty() {
            "技能市场暂无可用的公开技能".to_string()
        } else {
            format!(
                "技能市场加载失败：{}。可在插件中心配置 GitHub Token 提高接口额度",
                errors.join("；")
            )
        });
    }
    Ok(items)
}

fn modelscope_skill_page(
    query: &str,
    page: i64,
    size: i64,
    category: Option<&str>,
) -> Result<(Vec<Value>, i64), String> {
    let mut criterion: Vec<Value> = Vec::new();
    if let Some(cat) = category.map(|c| c.trim()).filter(|c| !c.is_empty()) {
        criterion.push(json!({
            "Category": "L1",
            "Predicate": "contains",
            "StringValues": [cat],
        }));
    }

    let body = json!({
        "PageSize": size.clamp(1, 100),
        "PageNumber": page.max(1),
        "Query": query.trim(),
        "Sort": "Default",
        "Criterion": criterion,
        "WithTopCollection": false,
    })
    .to_string();
    let data = net::put_json(MS_SKILL_LIST_API, &[], &body)?;
    let code = data.get("Code").and_then(|v| v.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(format!(
            "技能市场返回错误（{}）{}",
            code,
            data.get("Message").and_then(|v| v.as_str()).unwrap_or("")
        ));
    }

    let total = data
        .pointer("/Data/TotalCount")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let rows = data
        .pointer("/Data/SkillList")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if rows.is_empty() {
        return Ok((Vec::new(), total));
    }

    let items = rows
        .iter()
        .map(|s| {
            let name = s.get("Name").and_then(|v| v.as_str()).unwrap_or("");
            let display = s
                .get("DisplayName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let path = s.get("Path").and_then(|v| v.as_str()).unwrap_or("").trim();
            let id = if path.is_empty() {
                name.to_string()
            } else {
                format!("{}/{}", path, name)
            };
            let title = if display.is_empty() { name } else { display };
            let l1 = s.get("L1");
            let category_name = l1
                .and_then(|v| v.get("ChineseName"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let category_id = l1
                .and_then(|v| v.get("CatalogID"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let org = s.get("Organization");
            let author = org
                .and_then(|v| v.get("FullName"))
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .or_else(|| org.and_then(|v| v.get("Name")).and_then(|v| v.as_str()))
                .or_else(|| s.get("Owner").and_then(|v| v.as_str()))
                .unwrap_or("");
            let raw_src = s.get("SourceURL").and_then(|v| v.as_str()).unwrap_or("");
            let source_url = if raw_src.trim().is_empty() {
                format!("https://www.modelscope.cn/skills/{}", id)
            } else {
                raw_src.to_string()
            };
            let slug_src = format!("{}-{}", path.trim_start_matches('@'), name);
            let logo = s
                .get("CoverImages")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .or_else(|| {
                    s.get("SourceAvatar")
                        .and_then(|v| v.as_str())
                        .filter(|v| !v.trim().is_empty())
                })
                .unwrap_or("");
            json!({
                "id": id,
                "marketId": id,
                "slug": slugify(&slug_src),
                "name": title,
                "author": author,
                "description": s.get("Description").and_then(|v| v.as_str()).unwrap_or(""),
                "category": category_name,
                "categoryId": category_id,
                "installs": s.get("DownloadCount").and_then(|v| v.as_i64()).unwrap_or(0),
                "views": s.get("Visits").and_then(|v| v.as_i64()).unwrap_or(0),
                "logoUrl": logo,
                "sourceUrl": source_url,
                "source": "modelscope",
            })
        })
        .collect();
    Ok((items, total))
}

fn github_skill_fallback(
    state: &AppState,
    query: &str,
    limit: i64,
    offset: i64,
) -> Result<(Vec<Value>, i64), String> {
    let cached = {
        let guard = SKILL_MARKET_CACHE.lock().unwrap();
        match guard.as_ref() {
            Some((time, items)) if time.elapsed() < SKILL_MARKET_TTL => Some(items.clone()),
            _ => None,
        }
    };
    let all = match cached {
        Some(items) => items,
        None => {
            let headers = {
                let conn = state.db.lock().map_err(|e| e.to_string())?;
                github_headers(&conn)
            };
            let items = build_skill_market(&headers)?;
            *SKILL_MARKET_CACHE.lock().unwrap() = Some((Instant::now(), items.clone()));
            items
        }
    };

    let q = query.trim().to_lowercase();
    let filtered: Vec<Value> = if q.is_empty() {
        all
    } else {
        all.into_iter()
            .filter(|item| item_matches(item, &["name", "description", "slug", "category", "author"], &q))
            .collect()
    };
    let total = filtered.len() as i64;
    let items: Vec<Value> = filtered
        .into_iter()
        .skip(offset.max(0) as usize)
        .take(limit.max(1) as usize)
        .map(|mut item| {
            if let Some(obj) = item.as_object_mut() {
                obj.insert("source".to_string(), json!("github"));
            }
            item
        })
        .collect();
    Ok((items, total))
}

/// 技能市场：优先魔搭（中文、国内直连、服务端分类筛选），失败时回退 GitHub
#[tauri::command(async)]
pub fn market_skill_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<i64>,
    offset: Option<i64>,
    category: Option<String>,
) -> Result<Value, String> {
    let limit = limit.unwrap_or(24).clamp(1, 100);
    let offset = offset.unwrap_or(0).max(0);
    let page = offset / limit + 1;
    let skip = offset % limit;

    match modelscope_skill_page(&query, page, limit, category.as_deref()) {
        Ok((mut items, total)) => {
            let items: Vec<Value> = items.drain(..).skip(skip as usize).collect();
            Ok(json!({
                "items": items,
                "total": total,
                "limit": limit,
                "offset": offset,
                "source": "modelscope",
            }))
        }
        Err(err) => {
            let (items, total) = github_skill_fallback(&state, &query, limit, offset)?;
            Ok(json!({
                "items": items,
                "total": total,
                "limit": limit,
                "offset": offset,
                "source": "github",
                "warning": format!("技能市场暂不可用（{}），已切换到 GitHub 备用源", err),
            }))
        }
    }
}

/// 技能市场的一级分类（服务端筛选用）
#[tauri::command(async)]
pub fn skill_categories() -> Result<Value, String> {
    let data = net::get_json(MS_CATALOGUES_API, &[])?;
    let rows = data
        .pointer("/Data/Catalogues")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let items: Vec<Value> = rows
        .iter()
        .filter_map(|c| {
            let id = c.get("CatalogID").and_then(|v| v.as_str())?;
            if id.trim().is_empty() {
                return None;
            }
            let name = c
                .get("ChineseName")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .or_else(|| c.get("Name").and_then(|v| v.as_str()))
                .unwrap_or(id);
            Some(json!({ "id": id, "name": name }))
        })
        .collect();
    Ok(json!(items))
}

// ---------------------------------------------------------------------------
// 技能存储（文件夹 + 数据库索引）
// ---------------------------------------------------------------------------

const SKILL_COLUMNS: &str = "id, slug, name, description, source, source_url, market_id, version, enabled, created_at, updated_at, icon";

pub(crate) fn skills_root(data_dir: &Path) -> PathBuf {
    data_dir.join(SKILLS_DIR)
}

fn safe_slug(slug: &str) -> Result<&str, String> {
    let s = slug.trim();
    if s.is_empty()
        || s.contains('/')
        || s.contains('\\')
        || s.contains("..")
        || s.contains(':')
        || s.starts_with('.')
    {
        return Err("非法技能标识".to_string());
    }
    Ok(s)
}

/// 校验技能目录内的相对路径，拒绝绝对路径与 `..`
pub(crate) fn safe_rel_path(raw: &str) -> Result<PathBuf, String> {
    let cleaned = raw.replace('\\', "/");
    let cleaned = cleaned.trim_start_matches("./");
    if cleaned.is_empty() || cleaned.starts_with('/') || cleaned.contains(':') {
        return Err("非法文件路径".to_string());
    }
    let mut out = PathBuf::new();
    for seg in cleaned.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err("非法文件路径".to_string());
        }
        out.push(seg);
    }
    Ok(out)
}

fn write_dir_files(root: &Path, files: &BTreeMap<String, String>) -> Result<(), String> {
    for (rel, content) in files {
        let rel_path = safe_rel_path(rel)?;
        let dest = root.join(rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建技能目录失败：{}", e))?;
        }
        fs::write(&dest, content).map_err(|e| format!("写入技能文件失败：{}", e))?;
    }
    Ok(())
}

/// 原子写入技能目录：先写临时目录，再整体替换旧目录
fn install_skill_dir(
    root: &Path,
    slug: &str,
    files: &BTreeMap<String, String>,
) -> Result<(), String> {
    let slug = safe_slug(slug)?;
    fs::create_dir_all(root).map_err(|e| format!("创建技能目录失败：{}", e))?;
    let target = root.join(slug);
    let tmp = root.join(format!(".tmp-{}", util::new_id()));
    fs::create_dir_all(&tmp).map_err(|e| format!("创建临时目录失败：{}", e))?;
    if let Err(e) = write_dir_files(&tmp, files) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(e);
    }
    let backup = root.join(format!(".old-{}", util::new_id()));
    let had_old = target.is_dir();
    if had_old {
        fs::rename(&target, &backup).map_err(|e| format!("替换技能目录失败：{}", e))?;
    }
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_dir_all(&tmp);
        if had_old {
            let _ = fs::rename(&backup, &target);
        }
        return Err(format!("保存技能目录失败：{}", e));
    }
    if had_old {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

fn remove_skill_dir(data_dir: &Path, slug: &str) {
    if let Ok(slug) = safe_slug(slug) {
        let _ = fs::remove_dir_all(skills_root(data_dir).join(slug));
    }
}

fn walk_files(base: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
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
            walk_files(base, &path, depth + 1, out);
        } else if let Ok(rel) = path.strip_prefix(base) {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
}

fn list_skill_files(data_dir: &Path, slug: &str) -> Vec<String> {
    let slug = match safe_slug(slug) {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    let dir = skills_root(data_dir).join(slug);
    let mut files = Vec::new();
    walk_files(&dir, &dir, 0, &mut files);
    files.sort();
    files
}

fn read_skill_body(data_dir: &Path, slug: &str) -> Option<String> {
    let slug = safe_slug(slug).ok()?;
    fs::read_to_string(skills_root(data_dir).join(slug).join("SKILL.md")).ok()
}

fn icon_extension(url: &str) -> &'static str {
    let path = url.split('?').next().unwrap_or("");
    match path.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "png" => "png",
        "jpg" | "jpeg" => "jpg",
        "webp" => "webp",
        "gif" => "gif",
        "svg" => "svg",
        _ => "png",
    }
}

/// 下载图标并保存到技能目录，返回本地文件路径
fn save_skill_icon(data_dir: &Path, slug: &str, url: &str) -> Option<String> {
    let url = url.trim();
    if url.is_empty() {
        return None;
    }
    let slug = safe_slug(slug).ok()?;
    let dir = skills_root(data_dir).join(&slug);
    fs::create_dir_all(&dir).ok()?;
    let dest = dir.join(format!("icon.{}", icon_extension(url)));
    net::download_file(url, &dest, &[], 5 * 1024 * 1024).ok()?;
    Some(dest.to_string_lossy().to_string())
}

fn skill_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>(0)?,
        "slug": row.get::<_, String>(1)?,
        "name": row.get::<_, String>(2)?,
        "description": row.get::<_, String>(3)?,
        "body": "",
        "source": row.get::<_, String>(4)?,
        "source_url": row.get::<_, String>(5)?,
        "market_id": row.get::<_, String>(6)?,
        "version": row.get::<_, String>(7)?,
        "enabled": row.get::<_, i64>(8)?,
        "created_at": row.get::<_, String>(9)?,
        "updated_at": row.get::<_, String>(10)?,
        "icon": row.get::<_, String>(11)?,
        "file_count": 0,
    }))
}

#[tauri::command(async)]
pub fn skill_list(state: State<'_, AppState>) -> Result<Value, String> {
    let mut out: Vec<Value> = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let sql = format!("SELECT {} FROM skills ORDER BY updated_at DESC", SKILL_COLUMNS);
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], skill_from_row)
            .map_err(|e| e.to_string())?;
        let mut out: Vec<Value> = Vec::new();
        for mut row in rows.flatten() {
            let slug = row
                .get("slug")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let count = list_skill_files(&state.data_dir, &slug).len();
            if let Some(obj) = row.as_object_mut() {
                obj.insert("file_count".to_string(), json!(count));
            }
            out.push(row);
        }
        out
    };

    // 旧安装缺少图标时，按市场标识补拉一次并落到技能目录
    let mut filled = 0;
    for row in out.iter_mut() {
        if filled >= 5 {
            break;
        }
        let icon = row
            .get("icon")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if !icon.trim().is_empty() {
            continue;
        }
        let market_id = row
            .get("market_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let slug = row
            .get("slug")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if market_id.trim().is_empty() || slug.is_empty() {
            continue;
        }
        let url = format!(
            "https://www.modelscope.cn/api/v1/skills/{}",
            url_seg(market_id.trim())
        );
        let Ok(data) = net::get_json(&url, &[]) else {
            continue;
        };
        let logo = data
            .pointer("/Data/CoverImages")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .or_else(|| {
                data.pointer("/Data/SourceAvatar")
                    .and_then(|v| v.as_str())
                    .filter(|v| !v.trim().is_empty())
            })
            .unwrap_or("");
        if logo.is_empty() {
            continue;
        }
        let Some(path) = save_skill_icon(&state.data_dir, &slug, logo) else {
            continue;
        };
        {
            let conn = state.db.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE skills SET icon = ?2 WHERE slug = ?1",
                params![slug, path],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(obj) = row.as_object_mut() {
            obj.insert("icon".to_string(), json!(path));
        }
        filled += 1;
    }

    Ok(json!(out))
}

#[tauri::command(async)]
pub fn skill_get(
    state: State<'_, AppState>,
    id: String,
    with_files: Option<bool>,
) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let sql = format!("SELECT {} FROM skills WHERE id = ?1", SKILL_COLUMNS);
    let mut row = conn
        .query_row(&sql, params![id], skill_from_row)
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "技能不存在".to_string())?;
    let slug = row
        .get("slug")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // 正文以磁盘上的 SKILL.md 为准，旧数据回退到数据库
    let body = read_skill_body(&state.data_dir, &slug).unwrap_or_else(|| {
        conn.query_row("SELECT body FROM skills WHERE id = ?1", params![id], |r| {
            r.get::<_, String>(0)
        })
        .unwrap_or_default()
    });
    let files = list_skill_files(&state.data_dir, &slug);
    let (files, count) = if files.is_empty() {
        // 目录缺失时回退到旧版数据库内容
        let mut stmt = conn
            .prepare("SELECT path FROM skill_files WHERE skill_id = ?1 ORDER BY path")
            .map_err(|e| e.to_string())?;
        let legacy: Vec<String> = stmt
            .query_map(params![id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        let count = legacy.len();
        (legacy, count)
    } else {
        let count = files.len();
        (files, count)
    };

    if let Some(obj) = row.as_object_mut() {
        obj.insert("body".to_string(), json!(body));
        obj.insert("file_count".to_string(), json!(count));
        if with_files.unwrap_or(false) {
            obj.insert("files".to_string(), json!(files));
        }
    }
    Ok(row)
}

#[tauri::command(async)]
pub fn skill_file_read(state: State<'_, AppState>, skill_id: String, path: String) -> Result<String, String> {
    let rel = safe_rel_path(&path)?;
    let conn = state.db.lock().unwrap();
    let slug: Option<String> = conn
        .query_row(
            "SELECT slug FROM skills WHERE id = ?1",
            params![skill_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let slug = slug.ok_or_else(|| "技能不存在".to_string())?;

    let rel_text = rel.to_string_lossy().replace('\\', "/");
    let target = skills_root(&state.data_dir).join(safe_slug(&slug)?).join(&rel);
    if let Ok(text) = fs::read_to_string(&target) {
        return Ok(text.chars().take(20_000).collect());
    }

    // 旧版数据回退
    let content: Option<String> = conn
        .query_row(
            "SELECT content FROM skill_files WHERE skill_id = ?1 AND path = ?2",
            params![skill_id, rel_text],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let content = content.ok_or_else(|| "文件不存在".to_string())?;
    Ok(content.chars().take(20_000).collect())
}

#[tauri::command(async)]
pub fn skill_set_enabled(state: State<'_, AppState>, id: String, enabled: bool) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE skills SET enabled = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, if enabled { 1 } else { 0 }, util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn skill_delete(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let conn = state.db.lock().unwrap();
    let slug: Option<String> = conn
        .query_row(
            "SELECT slug FROM skills WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM skill_files WHERE skill_id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM skills WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    if let Some(slug) = slug {
        remove_skill_dir(&state.data_dir, &slug);
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn skill_update(
    state: State<'_, AppState>,
    id: String,
    name: String,
    description: String,
) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("技能名称不能为空".to_string());
    }
    let conn = state.db.lock().unwrap();
    conn.execute(
        "UPDATE skills SET name = ?2, description = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, name, description.trim(), util::now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

fn upsert_skill(
    conn: &Connection,
    data_dir: &Path,
    slug: &str,
    name: &str,
    description: &str,
    source: &str,
    source_url: &str,
    market_id: &str,
    version: &str,
    files: &BTreeMap<String, String>,
    icon: &str,
) -> Result<String, String> {
    let slug = safe_slug(slug)?;
    // 先落盘，再更新索引；正文以磁盘 SKILL.md 为准
    install_skill_dir(&skills_root(data_dir), slug, files)?;

    let now = util::now();
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM skills WHERE slug = ?1",
            params![slug],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let id = existing.unwrap_or_else(util::new_id);

    conn.execute(
        "INSERT INTO skills(id, slug, name, description, body, source, source_url, market_id,
            version, enabled, icon, created_at, updated_at)
         VALUES(?1, ?2, ?3, ?4, '', ?5, ?6, ?7, ?8, 0, ?9, ?10, ?10)
         ON CONFLICT(slug) DO UPDATE SET
            name = excluded.name,
            description = excluded.description,
            body = '',
            source = excluded.source,
            source_url = excluded.source_url,
            market_id = excluded.market_id,
            version = excluded.version,
            icon = CASE WHEN excluded.icon <> '' THEN excluded.icon ELSE skills.icon END,
            updated_at = excluded.updated_at",
        params![
            id, slug, name, description, source, source_url, market_id, version, icon, now
        ],
    )
    .map_err(|e| e.to_string())?;

    // 清理旧版数据库中的文件副本
    conn.execute("DELETE FROM skill_files WHERE skill_id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(id)
}

/// 启动时同步技能目录：
/// 1. 旧版本存在数据库里的技能导出为文件夹；
/// 2. 手工放进 skills/ 的目录登记到索引。
pub fn sync_skills(conn: &Connection, data_dir: &Path) {
    let root = skills_root(data_dir);
    let _ = fs::create_dir_all(&root);

    let legacy: Vec<(String, String, String)> = conn
        .prepare("SELECT id, slug, body FROM skills")
        .and_then(|mut stmt| {
            stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();

    for (id, slug, body) in legacy {
        let slug = match safe_slug(&slug) {
            Ok(s) => s.to_string(),
            Err(_) => continue,
        };
        if root.join(&slug).join("SKILL.md").exists() {
            continue;
        }
        let mut files = BTreeMap::new();
        if !body.trim().is_empty() {
            files.insert("SKILL.md".to_string(), body);
        }
        if let Ok(mut stmt) = conn.prepare("SELECT path, content FROM skill_files WHERE skill_id = ?1")
        {
            if let Ok(rows) = stmt.query_map(params![id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            }) {
                for (path, content) in rows.flatten() {
                    if path.eq_ignore_ascii_case("SKILL.md") {
                        continue;
                    }
                    files.insert(path, content);
                }
            }
        }
        if !files.is_empty() {
            let _ = install_skill_dir(&root, &slug, &files);
        }
    }

    let entries = match fs::read_dir(&root) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !path.is_dir() || name.starts_with('.') {
            continue;
        }
        let skill_md = path.join("SKILL.md");
        if !skill_md.is_file() {
            continue;
        }
        let slug = match safe_slug(&name) {
            Ok(s) => s.to_string(),
            Err(_) => continue,
        };
        let exists = conn
            .query_row("SELECT 1 FROM skills WHERE slug = ?1", params![slug], |_| {
                Ok(true)
            })
            .optional()
            .unwrap_or(None)
            .unwrap_or(false);
        if exists {
            continue;
        }
        let body = fs::read_to_string(&skill_md).unwrap_or_default();
        let (fm_name, fm_desc) = parse_frontmatter(&body);
        let display = fm_name.unwrap_or_else(|| name.clone());
        let now = util::now();
        conn.execute(
            "INSERT OR IGNORE INTO skills(id, slug, name, description, body, source, source_url,
                market_id, version, enabled, created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, '', 'local', ?5, '', '', 0, ?6, ?6)",
            params![
                util::new_id(),
                slug,
                display,
                fm_desc.unwrap_or_default(),
                path.to_string_lossy(),
                now
            ],
        )
        .ok();
    }

    // 目录已被删除的技能从索引中清理（仍有旧版正文的保留，避免误删）
    let rows: Vec<(String, String, String)> = conn
        .prepare("SELECT id, slug, body FROM skills")
        .and_then(|mut stmt| {
            stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    for (id, slug, body) in rows {
        let slug = match safe_slug(&slug) {
            Ok(s) => s,
            Err(_) => continue,
        };
        if root.join(slug).join("SKILL.md").exists() || !body.trim().is_empty() {
            continue;
        }
        conn.execute("DELETE FROM skill_files WHERE skill_id = ?1", params![id])
            .ok();
        conn.execute("DELETE FROM skills WHERE id = ?1", params![id])
            .ok();
    }
}

fn slugify(raw: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for ch in raw.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            dash = false;
        } else if !dash && !out.is_empty() {
            out.push('-');
            dash = true;
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        format!("skill-{}", &util::new_id()[..8])
    } else {
        out.chars().take(60).collect()
    }
}

fn parse_frontmatter(body: &str) -> (Option<String>, Option<String>) {
    let text = body.strip_prefix('\u{feff}').unwrap_or(body);
    let rest = match text.strip_prefix("---") {
        Some(r) => r,
        None => return (None, None),
    };
    let rest = rest
        .strip_prefix("\r\n")
        .or_else(|| rest.strip_prefix('\n'))
        .unwrap_or(rest);
    let end = match rest.find("\n---") {
        Some(e) => e,
        None => return (None, None),
    };
    let block = &rest[..end];
    let mut name = None;
    let mut desc = None;
    for line in block.lines() {
        let line = line.trim();
        if let Some(v) = line.strip_prefix("name:") {
            name = Some(v.trim().trim_matches('"').trim_matches('\'').to_string());
        } else if let Some(v) = line.strip_prefix("description:") {
            desc = Some(v.trim().trim_matches('"').trim_matches('\'').to_string());
        }
    }
    (
        name.filter(|s| !s.trim().is_empty()),
        desc.filter(|s| !s.trim().is_empty()),
    )
}

// ---------------------------------------------------------------------------
// 技能安装（GitHub）
// ---------------------------------------------------------------------------

fn parse_github(source: &str) -> Result<(String, String, Option<String>, Option<String>), String> {
    let raw = source.trim().trim_end_matches('/');
    let raw = raw.split('?').next().unwrap_or(raw);
    let raw = raw.split('#').next().unwrap_or(raw);
    if raw.is_empty() {
        return Err("来源地址为空".to_string());
    }
    let rest = if let Some(r) = raw.strip_prefix("https://") {
        r
    } else if let Some(r) = raw.strip_prefix("http://") {
        r
    } else {
        raw
    };
    let rest = rest.strip_prefix("github.com/").unwrap_or(rest);
    let rest = rest.trim_end_matches(".git");
    let parts: Vec<&str> = rest.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() < 2 {
        return Err("暂只支持 GitHub 来源（owner/repo）".to_string());
    }
    let owner = parts[0].to_string();
    let repo = parts[1].to_string();
    let mut branch = None;
    let mut subpath = None;
    if parts.len() >= 4 && (parts[2] == "tree" || parts[2] == "blob") {
        branch = Some(parts[3].to_string());
        if parts.len() > 4 {
            let tail = &parts[4..];
            let sub = if parts[2] == "blob" && tail.len() > 1 {
                tail[..tail.len() - 1].join("/")
            } else {
                tail.join("/")
            };
            if !sub.is_empty() {
                subpath = Some(sub);
            }
        }
    }
    Ok((owner, repo, branch, subpath))
}

fn parent_name(path: &str) -> String {
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() >= 2 {
        parts[parts.len() - 2].to_string()
    } else {
        String::new()
    }
}

#[tauri::command(async)]
pub fn skill_install_github(
    state: State<'_, AppState>,
    source_url: String,
    slug: String,
    name: String,
    description: String,
    subpath: Option<String>,
) -> Result<Value, String> {
    let (owner, repo, url_branch, url_subpath) = parse_github(&source_url)?;
    let headers = {
        let conn = state.db.lock().unwrap();
        github_headers(&conn)
    };

    let repo_info = net::get_json(
        &format!("https://api.github.com/repos/{}/{}", owner, repo),
        &headers,
    )?;
    let branch = url_branch
        .or_else(|| {
            repo_info
                .get("default_branch")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| "main".to_string());

    let tree = net::get_json(
        &format!(
            "https://api.github.com/repos/{}/{}/git/trees/{}?recursive=1",
            owner,
            repo,
            enc_path(&branch)
        ),
        &headers,
    )?;
    let entries: Vec<(String, String)> = tree
        .get("tree")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|n| {
                    let path = n.get("path").and_then(|v| v.as_str())?;
                    let kind = n.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    Some((path.to_string(), kind.to_string()))
                })
                .collect()
        })
        .unwrap_or_default();

    let want_sub = subpath
        .filter(|s| !s.trim().is_empty())
        .or(url_subpath)
        .map(|s| s.trim_matches('/').to_string());

    let mut candidates: Vec<String> = entries
        .iter()
        .filter(|(p, k)| {
            k == "blob"
                && p.rsplit('/')
                    .next()
                    .map(|f| f.eq_ignore_ascii_case("SKILL.md"))
                    .unwrap_or(false)
        })
        .map(|(p, _)| p.clone())
        .collect();

    if let Some(sub) = &want_sub {
        let prefix = format!("{}/", sub);
        candidates.retain(|p| p == &format!("{}SKILL.md", prefix) || p.starts_with(&prefix));
    }

    if candidates.is_empty() {
        return Err("该仓库中未找到 SKILL.md".to_string());
    }

    let want_slug = slugify(if slug.trim().is_empty() { &name } else { &slug });
    let mut chosen: Option<String> = candidates
        .iter()
        .find(|p| slugify(&parent_name(p)) == want_slug)
        .cloned();

    if chosen.is_none() && !name.trim().is_empty() {
        for path in candidates.iter().take(20) {
            let raw = format!(
                "https://raw.githubusercontent.com/{}/{}/{}/{}",
                owner,
                repo,
                enc_path(&branch),
                enc_path(path)
            );
            if let Ok(text) = net::get_text(&raw, &[]) {
                let (fm_name, _) = parse_frontmatter(&text);
                if fm_name
                    .map(|n| n.to_lowercase() == name.trim().to_lowercase())
                    .unwrap_or(false)
                {
                    chosen = Some(path.clone());
                    break;
                }
            }
        }
    }
    if chosen.is_none() {
        if candidates.len() == 1 {
            chosen = candidates.first().cloned();
        } else if let Some(root) = candidates
            .iter()
            .find(|p| p.eq_ignore_ascii_case("SKILL.md"))
        {
            chosen = Some(root.clone());
        }
    }
    let skill_md = chosen.ok_or_else(|| {
        "该仓库包含多个技能，请在手动安装中填写具体子路径（owner/repo/tree/分支/目录）".to_string()
    })?;

    let folder = parent_name(&skill_md);
    let prefix = if folder.is_empty() || skill_md.eq_ignore_ascii_case("SKILL.md") {
        String::new()
    } else {
        format!("{}/", folder)
    };

    let mut files: BTreeMap<String, String> = BTreeMap::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut total = 0usize;

    let body_url = format!(
        "https://raw.githubusercontent.com/{}/{}/{}/{}",
        owner,
        repo,
        enc_path(&branch),
        enc_path(&skill_md)
    );
    let body = net::get_text(&body_url, &[]).map_err(|e| format!("下载 SKILL.md 失败：{}", e))?;
    if body.len() > SKILL_MAX_FILE_BYTES || body.len() > SKILL_MAX_BYTES {
        return Err("SKILL.md 体积过大".to_string());
    }
    total += body.len();
    files.insert(skill_md[prefix.len()..].to_string(), body.clone());

    for (path, _kind) in entries.iter() {
        if !path.starts_with(&prefix) {
            continue;
        }
        let rel = path[prefix.len()..].to_string();
        if rel.is_empty() || !is_text_path(&rel) {
            continue;
        }
        if rel
            .rsplit('/')
            .next()
            .map(|f| f.eq_ignore_ascii_case("SKILL.md"))
            .unwrap_or(false)
        {
            continue;
        }
        if files.len() >= SKILL_MAX_FILES {
            skipped.push(path.clone());
            continue;
        }
        let raw = format!(
            "https://raw.githubusercontent.com/{}/{}/{}/{}",
            owner,
            repo,
            enc_path(&branch),
            enc_path(path)
        );
        let text = match net::get_text(&raw, &[]) {
            Ok(t) => t,
            Err(_) => {
                skipped.push(path.clone());
                continue;
            }
        };
        if text.len() > SKILL_MAX_FILE_BYTES || total + text.len() > SKILL_MAX_BYTES {
            skipped.push(path.clone());
            continue;
        }
        total += text.len();
        files.insert(rel, text);
    }

    if body.is_empty() {
        return Err("未能下载 SKILL.md 内容".to_string());
    }

    let (fm_name, fm_desc) = parse_frontmatter(&body);
    let display_name = fm_name
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if name.trim().is_empty() {
                None
            } else {
                Some(name.trim().to_string())
            }
        })
        .or_else(|| {
            if folder.is_empty() {
                None
            } else {
                Some(folder.clone())
            }
        })
        .unwrap_or_else(|| "未命名技能".to_string());
    let display_desc = fm_desc
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if description.trim().is_empty() {
                None
            } else {
                Some(description.trim().to_string())
            }
        })
        .unwrap_or_default();
    let final_slug = slugify(if slug.trim().is_empty() {
        &display_name
    } else {
        slug.trim()
    });

    let id = {
        let conn = state.db.lock().unwrap();
        upsert_skill(
            &conn,
            &state.data_dir,
            &final_slug,
            &display_name,
            &display_desc,
            if source_url.contains("github.com") {
                "github"
            } else {
                "market"
            },
            &source_url,
            "",
            "",
            &files,
            "",
        )?
    };

    Ok(json!({
        "ok": true,
        "id": id,
        "slug": final_slug,
        "name": display_name,
        "description": display_desc,
        "files": files.len(),
        "skipped": skipped,
    }))
}

// ---------------------------------------------------------------------------
// 技能安装（魔搭）
// ---------------------------------------------------------------------------

fn run_hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// 解压 zip：优先使用系统 tar（Windows 10+ 自带 bsdtar），失败时回退 PowerShell
fn extract_zip(zip: &Path, dest: &Path) -> Result<(), String> {
    let tar_ok = run_hidden(Command::new("tar.exe").args(["-xf"]).arg(zip).arg("-C").arg(dest))
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if tar_ok {
        return Ok(());
    }

    let script = format!(
        "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
        zip.to_string_lossy().replace('\'', "''"),
        dest.to_string_lossy().replace('\'', "''")
    );
    let out = run_hidden(
        Command::new("powershell.exe").args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &script,
        ]),
    )
    .output()
    .map_err(|e| format!("解压失败：{}", e))?;
    if out.status.success() {
        Ok(())
    } else {
        let detail = String::from_utf8_lossy(&out.stderr);
        Err(format!(
            "解压失败：{}",
            detail.chars().take(200).collect::<String>()
        ))
    }
}

/// 技能详情：直接读取官方详情接口的 SKILL.md 内容，无需下载技能包
#[tauri::command(async)]
pub fn skill_market_preview(id: String) -> Result<Value, String> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err("缺少技能标识".to_string());
    }
    let url = format!("https://www.modelscope.cn/api/v1/skills/{}", url_seg(&id));
    let data = net::get_json(&url, &[])?;
    let code = data.get("Code").and_then(|v| v.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(format!(
            "获取技能详情失败（{}）{}",
            code,
            data.get("Message").and_then(|v| v.as_str()).unwrap_or("")
        ));
    }
    let d = data
        .get("Data")
        .ok_or_else(|| "技能详情为空".to_string())?;
    let readme = d
        .get("ReadMeContent")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let logo = d
        .get("CoverImages")
        .and_then(|v| v.as_str())
        .filter(|v| !v.trim().is_empty())
        .or_else(|| {
            d.get("SourceAvatar")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
        })
        .unwrap_or("");
    Ok(json!({
        "readme": readme.chars().take(30_000).collect::<String>(),
        "logoUrl": logo,
    }))
}

#[tauri::command(async)]
pub fn skill_install_modelscope(
    state: State<'_, AppState>,
    id: String,
    slug: String,
    name: String,
    description: String,
    logo_url: Option<String>,
) -> Result<Value, String> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err("缺少魔搭技能标识".to_string());
    }

    let tmp = std::env::temp_dir().join(format!("pw-skill-{}", util::new_id()));
    fs::create_dir_all(&tmp).map_err(|e| format!("创建临时目录失败：{}", e))?;

    let result = (|| -> Result<Value, String> {
        let zip_path = tmp.join("skill.zip");
        let archive = format!("{}/{}/archive/zip/master", MS_SKILL_ARCHIVE, url_seg(&id));
        net::download_file(&archive, &zip_path, &[], MS_SKILL_ZIP_MAX)?;

        let extract_dir = tmp.join("content");
        fs::create_dir_all(&extract_dir).map_err(|e| format!("创建解压目录失败：{}", e))?;
        extract_zip(&zip_path, &extract_dir)?;

        let skill_md = find_skill_md(&extract_dir)
            .ok_or_else(|| "技能包中未找到 SKILL.md".to_string())?;
        let skill_dir = skill_md
            .parent()
            .map(|p| p.to_path_buf())
            .ok_or_else(|| "无法确定技能目录".to_string())?;

        let mut files: BTreeMap<String, String> = BTreeMap::new();
        let mut skipped: Vec<String> = vec![];
        let mut total = 0usize;
        collect_files(&skill_dir, &skill_dir, 0, &mut files, &mut skipped, &mut total);
        if files.is_empty() {
            return Err("技能包中没有可导入的文本文件".to_string());
        }

        let tail = id.rsplit('/').next().unwrap_or(&id).to_string();
        let display_name = if name.trim().is_empty() {
            tail
        } else {
            name.trim().to_string()
        };
        let display_desc = if description.trim().is_empty() {
            String::new()
        } else {
            description.trim().to_string()
        };
        let final_slug = slugify(if slug.trim().is_empty() {
            &display_name
        } else {
            slug.trim()
        });
        let source_url = format!("https://www.modelscope.cn/skills/{}", id);

        let id_out = {
            let conn = state.db.lock().map_err(|e| e.to_string())?;
            let id_out = upsert_skill(
                &conn,
                &state.data_dir,
                &final_slug,
                &display_name,
                &display_desc,
                "modelscope",
                &source_url,
                &id,
                "",
                &files,
                "",
            )?;
            if let Some(icon) = logo_url
                .as_deref()
                .and_then(|u| save_skill_icon(&state.data_dir, &final_slug, u))
            {
                conn.execute(
                    "UPDATE skills SET icon = ?2 WHERE id = ?1",
                    params![id_out, icon],
                )
                .map_err(|e| e.to_string())?;
            }
            id_out
        };

        Ok(json!({
            "ok": true,
            "id": id_out,
            "slug": final_slug,
            "name": display_name,
            "description": display_desc,
            "files": files.len(),
            "skipped": skipped,
        }))
    })();

    let _ = fs::remove_dir_all(&tmp);
    result
}

// ---------------------------------------------------------------------------
// 本地导入
// ---------------------------------------------------------------------------

fn find_skill_md(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join("SKILL.md");
    if direct.is_file() {
        return Some(direct);
    }
    let mut found: Vec<PathBuf> = vec![];
    if let Ok(read) = std::fs::read_dir(dir) {
        for entry in read.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let candidate = p.join("SKILL.md");
                if candidate.is_file() {
                    found.push(candidate);
                }
            }
        }
    }
    if found.len() == 1 {
        found.pop()
    } else {
        None
    }
}

fn collect_files(
    root: &Path,
    dir: &Path,
    depth: usize,
    files: &mut BTreeMap<String, String>,
    skipped: &mut Vec<String>,
    total: &mut usize,
) {
    if depth > 6 {
        return;
    }
    let read = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    for entry in read.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        if path.is_dir() {
            collect_files(root, &path, depth + 1, files, skipped, total);
            continue;
        }
        if !path.is_file() {
            continue;
        }
        let rel = match path.strip_prefix(root) {
            Ok(r) => r.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };
        if !is_text_path(&rel) {
            continue;
        }
        if files.len() >= SKILL_MAX_FILES {
            skipped.push(rel);
            continue;
        }
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => t,
            Err(_) => {
                skipped.push(rel);
                continue;
            }
        };
        if text.len() > SKILL_MAX_FILE_BYTES || *total + text.len() > SKILL_MAX_BYTES {
            skipped.push(rel);
            continue;
        }
        *total += text.len();
        files.insert(rel, text);
    }
}

#[tauri::command(async)]
pub fn skill_install_local(state: State<'_, AppState>, path: String) -> Result<Value, String> {
    let input = PathBuf::from(path.trim());
    if !input.exists() {
        return Err("路径不存在".to_string());
    }
    let root = if input.is_dir() {
        input.clone()
    } else {
        if !input
            .file_name()
            .map(|n| n.to_string_lossy().eq_ignore_ascii_case("SKILL.md"))
            .unwrap_or(false)
        {
            return Err("请选择包含 SKILL.md 的文件夹或 SKILL.md 文件".to_string());
        }
        input
            .parent()
            .map(|p| p.to_path_buf())
            .ok_or_else(|| "无法确定技能目录".to_string())?
    };

    let skill_md = find_skill_md(&root)
        .ok_or_else(|| "目录中未找到 SKILL.md（支持根目录或一层子目录）".to_string())?;
    let skill_dir = skill_md.parent().unwrap_or(&root).to_path_buf();
    let body = std::fs::read_to_string(&skill_md).map_err(|e| e.to_string())?;
    if body.len() > SKILL_MAX_FILE_BYTES {
        return Err("SKILL.md 体积过大".to_string());
    }

    let mut files: BTreeMap<String, String> = BTreeMap::new();
    let mut skipped: Vec<String> = vec![];
    let mut total = 0usize;
    collect_files(&skill_dir, &skill_dir, 0, &mut files, &mut skipped, &mut total);

    let (fm_name, fm_desc) = parse_frontmatter(&body);
    let fallback = skill_dir
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "未命名技能".to_string());
    let display_name = fm_name.unwrap_or(fallback);
    let display_desc = fm_desc.unwrap_or_default();
    let slug = slugify(&display_name);

    let id = {
        let conn = state.db.lock().unwrap();
        upsert_skill(
            &conn,
            &state.data_dir,
            &slug,
            &display_name,
            &display_desc,
            "local",
            &skill_dir.to_string_lossy(),
            "",
            "",
            &files,
            "",
        )?
    };

    Ok(json!({
        "ok": true,
        "id": id,
        "slug": slug,
        "name": display_name,
        "description": display_desc,
        "files": files.len(),
        "skipped": skipped,
    }))
}
