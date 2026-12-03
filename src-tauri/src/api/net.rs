use base64::Engine as _;
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

const MAX_BODY: usize = 8 * 1024 * 1024;

fn check_url(url: &str) -> Result<(), String> {
    let target = url.trim();
    if !(target.starts_with("http://") || target.starts_with("https://")) {
        return Err("地址必须以 http:// 或 https:// 开头".to_string());
    }
    Ok(())
}

fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
}

fn curl_error(stderr: &[u8], code: Option<i32>) -> String {
    let msg = String::from_utf8_lossy(stderr).trim().to_string();
    let msg: String = msg.chars().take(300).collect();
    if msg.is_empty() {
        format!("请求失败（退出码 {:?}）", code)
    } else {
        format!("请求失败：{}", msg)
    }
}

/// 用系统 curl 发起 GET 请求，返回 (状态码, 响应体)
fn curl_get(url: &str, headers: &[(String, String)]) -> Result<(i32, String), String> {
    check_url(url)?;
    let mut cmd = Command::new("curl.exe");
    cmd.args([
        "-sS",
        "-L",
        "--compressed",
        "--connect-timeout",
        "15",
        "--max-time",
        "60",
        "--max-filesize",
        "8388608",
        url.trim(),
    ]);
    if !headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
    {
        cmd.arg("-H")
            .arg("User-Agent: personal-workbench/1.0");
    }
    if !headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("connection"))
    {
        cmd.arg("-H").arg("Connection: close");
    }
    for (k, v) in headers {
        if k.trim().is_empty() {
            continue;
        }
        cmd.arg("-H").arg(format!("{}: {}", k.trim(), v));
    }
    cmd.args(["-w", "\n%{http_code}"]);
    hide_console(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("无法启动 curl：{}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if stdout.len() > MAX_BODY {
        return Err("响应内容过大".to_string());
    }
    let (body, code_text) = match stdout.rsplit_once('\n') {
        Some((b, c)) => (b, c),
        None => (stdout.as_str(), "0"),
    };
    let status = code_text.trim().parse::<i32>().unwrap_or(0);
    if !out.status.success() {
        // curl 28：连接未关闭导致超时，但 JSON 可能已经完整收到
        let complete_json = serde_json::from_str::<Value>(body.trim()).is_ok();
        if status == 0 || !complete_json {
            return Err(curl_error(&out.stderr, out.status.code()));
        }
    }
    if status == 0 {
        return Err("请求未返回状态码".to_string());
    }
    Ok((status, body.to_string()))
}

pub fn get_json(url: &str, headers: &[(String, String)]) -> Result<Value, String> {
    let (status, body) = curl_get(url, headers)?;
    if !(200..300).contains(&status) {
        let hint: String = body.chars().take(200).collect();
        return Err(format!("请求失败（{}）{}", status, hint));
    }
    serde_json::from_str(&body).map_err(|_| "接口返回了无法解析的内容".to_string())
}

pub fn get_text(url: &str, headers: &[(String, String)]) -> Result<String, String> {
    let (status, body) = curl_get(url, headers)?;
    if !(200..300).contains(&status) {
        let hint: String = body.chars().take(200).collect();
        return Err(format!("请求失败（{}）{}", status, hint));
    }
    Ok(body)
}

/// 用系统 curl 下载二进制文件到本地路径
pub fn download_file(
    url: &str,
    dest: &Path,
    headers: &[(String, String)],
    max_bytes: u64,
) -> Result<(), String> {
    check_url(url)?;
    let mut cmd = Command::new("curl.exe");
    cmd.args([
        "-sS",
        "-L",
        "--compressed",
        "--connect-timeout",
        "15",
        "--max-time",
        "180",
        "--max-filesize",
        &max_bytes.to_string(),
        url.trim(),
    ]);
    if !headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
    {
        cmd.arg("-H").arg("User-Agent: personal-workbench/1.0");
    }
    for (k, v) in headers {
        if k.trim().is_empty() {
            continue;
        }
        cmd.arg("-H").arg(format!("{}: {}", k.trim(), v));
    }
    // 尾部输出状态码，便于判断是否真的下载成功
    cmd.arg("-o").arg(dest.as_os_str());
    cmd.args(["-w", "%{http_code}"]);
    hide_console(&mut cmd);
    let out = cmd.output().map_err(|e| format!("无法启动 curl：{}", e))?;
    let code = String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<i32>()
        .unwrap_or(0);
    let ok = out.status.success() && (200..300).contains(&code);
    if !ok {
        let _ = std::fs::remove_file(dest);
        if code == 0 && !out.status.success() {
            return Err(curl_error(&out.stderr, out.status.code()));
        }
        if !out.status.success() {
            return Err(format!(
                "下载失败（HTTP {}，退出码 {:?}，可能超过大小限制）",
                code,
                out.status.code()
            ));
        }
        return Err(format!("下载失败（HTTP {}）", code));
    }
    Ok(())
}

/// 用系统 curl 发起 PUT JSON 请求
pub fn put_json(
    url: &str,
    headers: &[(String, String)],
    body: &str,
) -> Result<Value, String> {
    check_url(url)?;
    let mut cmd = Command::new("curl.exe");
    cmd.args([
        "-sS",
        "-L",
        "--compressed",
        "--connect-timeout",
        "15",
        "--max-time",
        "60",
        "-X",
        "PUT",
        url.trim(),
        "-H",
        "Content-Type: application/json",
        "--data-binary",
        "@-",
        "-w",
        "\n%{http_code}",
    ]);
    if !headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
    {
        cmd.arg("-H").arg("User-Agent: personal-workbench/1.0");
    }
    for (k, v) in headers {
        if k.trim().is_empty() {
            continue;
        }
        cmd.arg("-H").arg(format!("{}: {}", k.trim(), v));
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| format!("无法启动 curl：{}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(body.as_bytes())
            .map_err(|e| format!("写入请求失败：{}", e))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("请求失败：{}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if stdout.len() > MAX_BODY {
        return Err("响应内容过大".to_string());
    }
    let (payload, code_text) = match stdout.rsplit_once('\n') {
        Some((p, c)) => (p.to_string(), c),
        None => (stdout.clone(), "0"),
    };
    let status = code_text.trim().parse::<i32>().unwrap_or(0);
    if !(200..300).contains(&status) {
        let hint: String = payload.chars().take(200).collect();
        return Err(format!("请求失败（{}）{}", status, hint));
    }
    serde_json::from_str(&payload).map_err(|_| "接口返回了无法解析的内容".to_string())
}

/// POST JSON-RPC，返回 (状态码, 响应头原文, 响应体)
pub fn http_post(
    url: &str,
    headers: &[(String, String)],
    body: &str,
    timeout_secs: u64,
) -> Result<(i32, String, String), String> {
    check_url(url)?;
    let mut cmd = Command::new("curl.exe");
    cmd.args([
        "-sS",
        "--max-time",
        &timeout_secs.to_string(),
        "-X",
        "POST",
        url.trim(),
        "-D",
        "-",
        "--data-binary",
        "@-",
        "-w",
        "\n%{http_code}",
    ]);
    for (k, v) in headers {
        if k.trim().is_empty() {
            continue;
        }
        cmd.arg("-H").arg(format!("{}: {}", k.trim(), v));
    }
    if !headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
    {
        cmd.arg("-H").arg("User-Agent: personal-workbench/1.0");
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 curl：{}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(body.as_bytes())
            .map_err(|e| format!("写入请求失败：{}", e))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("请求失败：{}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if stdout.len() > MAX_BODY {
        return Err("响应内容过大".to_string());
    }
    let (head_body, status_text) = match stdout.rsplit_once('\n') {
        Some((body, status)) => (body, status),
        None => (stdout.as_str(), "0"),
    };
    let status = status_text.trim().parse::<i32>().unwrap_or(0);
    if status == 0 {
        return Err(if !out.status.success() {
            curl_error(&out.stderr, out.status.code())
        } else {
            "MCP 服务未返回状态码".to_string()
        });
    }
    // curl 可能因 SSE 长连接超时而退出，但响应体已经收到，仍按状态码返回
    match head_body.split_once("\r\n\r\n") {
        Some((head, rest)) => Ok((status, head.to_string(), rest.to_string())),
        None => Ok((status, String::new(), head_body.to_string())),
    }
}

/// 通过系统 curl 转发 POST 请求，绕过 WebView 的 CORS / 混合内容限制（例如本地模型服务）
#[tauri::command(async)]
pub fn llm_chat(url: String, key: String, body: String) -> Result<Value, String> {
    let target = url.trim().to_string();
    if !(target.starts_with("http://") || target.starts_with("https://")) {
        return Err("接口地址必须以 http:// 或 https:// 开头".to_string());
    }
    if body.len() > 2_000_000 {
        return Err("请求内容过大".to_string());
    }

    let mut cmd = Command::new("curl.exe");
    cmd.args([
        "-sS",
        "--max-time",
        "120",
        "-X",
        "POST",
        target.as_str(),
        "-H",
        "Content-Type: application/json",
        "--data-binary",
        "@-",
        "-w",
        "\n%{http_code}",
    ]);
    let k = key.trim();
    if !k.is_empty() {
        cmd.arg("-H").arg(format!("Authorization: Bearer {}", k));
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
        .map_err(|e| format!("无法启动 curl：{}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(body.as_bytes())
            .map_err(|e| format!("写入请求失败：{}", e))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("请求失败：{}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();

    if !out.status.success() {
        return Err(if stderr.is_empty() {
            format!("请求失败（退出码 {:?}）", out.status.code())
        } else {
            format!("请求失败：{}", stderr)
        });
    }

    let (payload, status) = match stdout.rsplit_once('\n') {
        Some((p, code)) => (p.to_string(), code.trim().parse::<i32>().unwrap_or(0)),
        None => (stdout, 0),
    };
    Ok(json!({
        "ok": (200..300).contains(&status),
        "status": status,
        "body": payload,
    }))
}

/// 通过系统 curl 请求云端语音合成，返回 base64 音频，绕过 WebView 的 CORS 限制
#[tauri::command(async)]
pub fn tts_speech(url: String, key: String, body: String) -> Result<Value, String> {
    check_url(&url)?;
    if body.len() > 200_000 {
        return Err("请求内容过大".to_string());
    }

    let tmp = std::env::temp_dir().join(format!("pw-tts-{}.bin", uuid::Uuid::new_v4()));
    let mut cmd = Command::new("curl.exe");
    cmd.args([
        "-sS",
        "--max-time",
        "120",
        "--max-filesize",
        "8388608",
        "-X",
        "POST",
        url.trim(),
        "-H",
        "Content-Type: application/json",
        "--data-binary",
        "@-",
        "-o",
    ]);
    cmd.arg(tmp.as_os_str());
    cmd.arg("-w").arg("%{http_code}");
    let k = key.trim();
    if !k.is_empty() {
        cmd.arg("-H").arg(format!("Authorization: Bearer {}", k));
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("无法启动 curl：{}", e)
    })?;
    if let Some(mut stdin) = child.stdin.take() {
        if let Err(e) = stdin.write_all(body.as_bytes()) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("写入请求失败：{}", e));
        }
    }
    let out = child.wait_with_output().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("请求失败：{}", e)
    })?;

    let status = String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<i32>()
        .unwrap_or(0);
    let bytes = std::fs::read(&tmp).unwrap_or_default();
    let _ = std::fs::remove_file(&tmp);

    if !out.status.success() || !(200..300).contains(&status) {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let detail: String = if stderr.is_empty() {
            String::from_utf8_lossy(&bytes).chars().take(200).collect()
        } else {
            stderr.chars().take(300).collect()
        };
        return Ok(json!({
            "ok": false,
            "status": status,
            "audio_b64": "",
            "content_type": "",
            "error": detail,
        }));
    }

    let audio = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(json!({
        "ok": true,
        "status": status,
        "audio_b64": audio,
        "content_type": "audio/mpeg",
    }))
}
