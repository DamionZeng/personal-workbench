use crate::api::settings::resolve_data_dir;
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use tauri::AppHandle;

const SHELL_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_OUTPUT: usize = 20_000;

fn clip(text: String, max: usize) -> String {
    if text.chars().count() <= max {
        text
    } else {
        let mut s: String = text.chars().take(max).collect();
        s.push_str("\n…（输出已截断）");
        s
    }
}

fn plain_path(path: &Path) -> String {
    let raw = path.to_string_lossy().to_string();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw
    }
}

fn run_ps(
    script: &str,
    cwd: Option<&str>,
    envs: &[(&str, String)],
    timeout: Duration,
) -> Result<(i32, String, String), String> {
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 PowerShell：{}", e))?;
    let mut out = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取命令输出".to_string())?;
    let mut err = child
        .stderr
        .take()
        .ok_or_else(|| "无法读取命令错误".to_string())?;
    let out_handle = thread::spawn(move || {
        let mut s = String::new();
        let _ = out.read_to_string(&mut s);
        s
    });
    let err_handle = thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s
    });

    let start = Instant::now();
    let code;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                code = status.code().unwrap_or(-1);
                break;
            }
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            code = -1;
            break;
        }
        thread::sleep(Duration::from_millis(60));
    }

    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    Ok((code, stdout, stderr))
}

#[tauri::command(async)]
pub fn computer_list_processes() -> Result<Value, String> {
    let script = r#"Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress"#;
    let (code, stdout, stderr) = run_ps(script, None, &[], Duration::from_secs(15))?;
    if code != 0 {
        return Err(format!("查询进程失败：{}", clip(stderr, 300)));
    }
    let text = stdout.trim();
    if text.is_empty() {
        return Ok(json!({ "ok": true, "items": [] }));
    }
    let parsed: Value = serde_json::from_str(text).unwrap_or(json!([]));
    let mut items = match parsed {
        Value::Array(a) => a,
        v => vec![v],
    };
    items.truncate(80);
    Ok(json!({ "ok": true, "items": items }))
}

#[tauri::command(async)]
pub fn computer_open_app(target: String) -> Result<Value, String> {
    let t = target.trim().to_string();
    if t.is_empty() || t.contains('\n') || t.contains('\r') {
        return Err("打开目标无效".to_string());
    }
    if t.starts_with("http://") || t.starts_with("https://") {
        tauri_plugin_opener::open_url(&t, None::<&str>)
            .map_err(|e| format!("无法打开链接：{}", e))?;
        return Ok(json!({ "ok": true }));
    }
    let path = Path::new(&t);
    if path.exists() {
        tauri_plugin_opener::open_path(&t, None::<&str>)
            .map_err(|e| format!("无法打开路径：{}", e))?;
        return Ok(json!({ "ok": true }));
    }
    Command::new(&t)
        .spawn()
        .map_err(|e| format!("无法启动应用「{}」：{}", t, e))?;
    Ok(json!({ "ok": true }))
}

#[tauri::command(async)]
pub fn computer_focus_window(title: String) -> Result<Value, String> {
    let t = title.trim().to_string();
    if t.is_empty() {
        return Err("窗口标题不能为空".to_string());
    }
    let script = r#"$t=$env:PWB_WIN_TITLE; $w=New-Object -ComObject WScript.Shell; if($w.AppActivate($t)){'ok'}else{'not-found'}"#;
    let (code, stdout, stderr) = run_ps(
        script,
        None,
        &[("PWB_WIN_TITLE", t.clone())],
        Duration::from_secs(10),
    )?;
    if code != 0 {
        return Err(format!("聚焦窗口失败：{}", clip(stderr, 300)));
    }
    if stdout.trim() == "ok" {
        Ok(json!({ "ok": true }))
    } else {
        Err(format!("未找到窗口「{}」", t))
    }
}

#[tauri::command(async)]
pub fn computer_screenshot(app: AppHandle) -> Result<Value, String> {
    let dir = resolve_data_dir(&app).join("agent").join("screenshots");
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建截图目录：{}", e))?;
    let name = format!(
        "{}.png",
        chrono::Local::now().format("%Y%m%d-%H%M%S-%3f")
    );
    let path = dir.join(name);
    let safe = path.to_string_lossy().replace('\'', "''");
    let script = format!(
        r#"Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $bmp.Save('{}',[System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose(); Write-Output "$($b.Width)x$($b.Height)""#,
        safe
    );
    let (code, stdout, stderr) = run_ps(&script, None, &[], Duration::from_secs(20))?;
    if code != 0 || !path.is_file() {
        return Err(format!("截图失败：{}", clip(stderr, 300)));
    }
    let size = stdout.trim().to_string();
    let (width, height) = size
        .split_once('x')
        .and_then(|(w, h)| Some((w.parse::<i64>().ok()?, h.parse::<i64>().ok()?)))
        .unwrap_or((0, 0));
    Ok(json!({
        "ok": true,
        "path": plain_path(&path),
        "width": width,
        "height": height,
    }))
}

#[tauri::command(async)]
pub fn computer_run_shell(command: String, cwd: Option<String>) -> Result<Value, String> {
    let cmd = command.trim().to_string();
    if cmd.is_empty() {
        return Err("命令不能为空".to_string());
    }
    let lower = cmd.to_lowercase();
    let blocked = [
        "format ",
        "diskpart",
        "bcdedit",
        "shutdown",
        "reg delete",
        "net user",
        "takeown",
        "icacls",
        "remove-item -recurse",
        "rm -rf",
        "del /f",
        "rd /s",
    ];
    if let Some(hit) = blocked.iter().find(|k| lower.contains(*k)) {
        return Err(format!("命令包含受限制的操作「{}」，已拒绝执行", hit.trim()));
    }
    if let Some(dir) = cwd.as_deref() {
        if !Path::new(dir).is_dir() {
            return Err("工作目录不存在".to_string());
        }
    }
    let (code, stdout, stderr) = run_ps(&cmd, cwd.as_deref(), &[], SHELL_TIMEOUT)?;
    let timed_out = code == -1 && stdout.trim().is_empty();
    if timed_out {
        return Err("命令执行超过 30 秒已终止".to_string());
    }
    Ok(json!({
        "ok": code == 0,
        "code": code,
        "stdout": clip(stdout, MAX_OUTPUT),
        "stderr": clip(stderr, MAX_OUTPUT),
    }))
}

/// 简单的通配符匹配：支持 * 与 ?
fn wildcard_match(name: &str, pattern: &str) -> bool {
    let n: Vec<char> = name.to_lowercase().chars().collect();
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let mut dp = vec![vec![false; n.len() + 1]; p.len() + 1];
    dp[0][0] = true;
    for i in 0..p.len() {
        if p[i] == '*' {
            dp[i + 1][0] = dp[i][0];
        }
        for j in 0..n.len() {
            dp[i + 1][j + 1] = match p[i] {
                '*' => dp[i][j + 1] || dp[i + 1][j],
                '?' => dp[i][j],
                c => dp[i][j] && c == n[j],
            };
        }
    }
    dp[p.len()][n.len()]
}

/// 受限的文件搜索：只在用户给定目录内按文件名匹配，拒绝盘符根和系统敏感目录。
#[tauri::command(async)]
pub fn file_search(scope: String, pattern: String, limit: Option<usize>) -> Result<Value, String> {
    let raw_scope = scope.trim();
    if raw_scope.is_empty() {
        return Err("请提供要搜索的目录".to_string());
    }
    let path = Path::new(raw_scope);
    if !path.is_dir() {
        return Err("目录不存在或不可访问".to_string());
    }
    let lower = raw_scope.to_lowercase().replace('/', "\\");
    let forbidden = [
        "\\appdata\\",
        "\\appdata",
        "\\users\\public",
        "\\windows\\system32",
        "\\$recycle.bin",
    ];
    if forbidden.iter().any(|k| lower.contains(k)) {
        return Err("出于安全考虑，禁止递归扫描 AppData 或系统目录".to_string());
    }
    // 盘符根（如 C:\）与用户目录根本身不允许递归扫描
    if path.parent().is_none() {
        return Err("出于安全考虑，禁止从盘符根目录开始递归搜索".to_string());
    }
    if let Some(home) = dirs_home() {
        let h = home.to_lowercase().replace('/', "\\");
        if lower == h || lower == format!("{}\\", h) {
            return Err("出于安全考虑，禁止从用户目录根部递归搜索".to_string());
        }
    }

    let max = limit.unwrap_or(30).clamp(1, 100);
    let mut files: Vec<Value> = Vec::new();
    let mut visited = 0usize;
    let mut truncated = false;
    let mut stack: Vec<(std::path::PathBuf, usize)> = vec![(path.to_path_buf(), 0)];

    while let Some((dir, depth)) = stack.pop() {
        if files.len() >= max || depth > 6 || visited > 20_000 {
            truncated = true;
            break;
        }
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > 20_000 {
                truncated = true;
                break;
            }
            let file_name = entry.file_name().to_string_lossy().to_string();
            let file_type = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            let matched = if pattern.contains('*') || pattern.contains('?') {
                wildcard_match(&file_name, &pattern)
            } else {
                file_name.to_lowercase().contains(&pattern.to_lowercase())
            };
            if matched {
                let meta = entry.metadata().ok();
                files.push(json!({
                    "path": plain_path(&entry.path()),
                    "name": file_name,
                    "is_dir": file_type.is_dir(),
                    "size": meta.map(|m| m.len()).unwrap_or(0),
                }));
                if files.len() >= max {
                    truncated = true;
                    break;
                }
            }
            if file_type.is_dir() {
                stack.push((entry.path(), depth + 1));
            }
        }
    }

    Ok(json!({
        "ok": true,
        "scope": plain_path(path),
        "pattern": pattern,
        "count": files.len(),
        "truncated": truncated,
        "files": files,
    }))
}

fn dirs_home() -> Option<String> {
    std::env::var("USERPROFILE").ok().or_else(|| {
        let drive = std::env::var("HOMEDRIVE").ok()?;
        let path = std::env::var("HOMEPATH").ok()?;
        Some(format!("{}{}", drive, path))
    })
}

/// 受限读取文本文件：拒绝 AppData、系统目录、盘符根与用户目录根，最多读取 200KB。
#[tauri::command(async)]
pub fn file_read(path: String, max_bytes: Option<usize>) -> Result<Value, String> {
    let p = Path::new(path.trim());
    if !p.is_file() {
        return Err("文件不存在或不是普通文件".to_string());
    }
    let display = plain_path(p);
    let lower = display.to_lowercase().replace('/', "\\");
    let forbidden = [
        "\\appdata\\",
        "\\appdata",
        "\\windows\\",
        "\\program files",
        "\\programdata",
        "\\$recycle.bin",
        "\\system volume information",
    ];
    if forbidden.iter().any(|k| lower.contains(k)) {
        return Err("该目录不允许读取，请换一个文件".to_string());
    }
    if let Some(parent) = p.parent() {
        if parent.parent().is_none() {
            return Err("不允许读取盘符根目录下的文件".to_string());
        }
    }
    if let Some(home) = dirs_home() {
        let h = home.to_lowercase().replace('/', "\\");
        if lower == h || lower == format!("{}\\", h) {
            return Err("不允许读取用户目录根".to_string());
        }
    }

    let max = max_bytes.unwrap_or(200_000).clamp(1, 200_000);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    let size = meta.len();
    let mut file = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; max.min(size as usize)];
    let mut read = 0usize;
    while read < buf.len() {
        match file.read(&mut buf[read..]) {
            Ok(0) => break,
            Ok(n) => read += n,
            Err(e) => return Err(e.to_string()),
        }
    }
    buf.truncate(read);
    if buf.iter().take(4096).any(|b| *b == 0) {
        return Err("目标看起来不是文本文件".to_string());
    }
    let text = String::from_utf8_lossy(&buf).to_string();
    Ok(json!({
        "ok": true,
        "path": display,
        "content": text,
        "size": size,
        "bytes_read": read,
        "truncated": (size as usize) > read,
    }))
}
