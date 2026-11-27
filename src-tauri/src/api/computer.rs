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
    let mut code = -1i32;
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
