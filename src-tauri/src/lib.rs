mod api;
mod crypto;
mod db;
mod util;

use api::vault::VaultState;
use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

pub struct AppState {
    pub db: Mutex<Connection>,
    pub vault: VaultState,
    pub data_dir: PathBuf,
    pub suppressed: Mutex<Vec<String>>,
    pub last_clip: Mutex<String>,
    pub clip_gen: AtomicU64,
    pub last_sensitive: Mutex<Option<String>>,
    pub last_capture: Mutex<Option<(String, String)>>,
    pub mcp: api::mcp::McpManager,
}

pub fn lock_vault(app: &tauri::AppHandle, state: &AppState) {
    *state.vault.dek.lock().unwrap() = None;
    *state.vault.kek.lock().unwrap() = None;
    *state.vault.salt.lock().unwrap() = None;
    if let Ok(mut l) = state.suppressed.lock() {
        l.clear();
    }
    let should_clear = state
        .db
        .lock()
        .map(|c| db::bool_setting(&c, "clear_clipboard_on_lock"))
        .unwrap_or(true);
    if should_clear {
        let last = state.last_sensitive.lock().unwrap().clone();
        if let Some(text) = last {
            if let Ok(mut cb) = arboard::Clipboard::new() {
                if let Ok(cur) = cb.get_text() {
                    if cur == text {
                        cb.clear().ok();
                    }
                }
            }
            if let Ok(mut l) = state.last_sensitive.lock() {
                *l = None;
            }
        }
    }
    app.emit("vault-locked", serde_json::json!({})).ok();
    app.emit("data-changed", serde_json::json!({ "kind": "vault" })).ok();
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn present_pet(app: &tauri::AppHandle, focus: bool) {
    if let Some(w) = app.get_webview_window("pet") {
        let _ = w.show();
        // show() 会按窗口标志重算样式，必须在显示后再标记为工具窗口
        #[cfg(windows)]
        mark_tool_window(&w);
        let _ = w.set_skip_taskbar(true);
        if focus {
            let _ = w.set_focus();
            let _ = w.emit("pet-focus", ());
        }
    }
}

fn show_pet(app: &tauri::AppHandle) {
    present_pet(app, true);
}

/// 比较两个快捷键字符串：优先按解析后的快捷键比较，失败时忽略大小写与空格
fn same_shortcut(a: &str, b: &str) -> bool {
    use std::str::FromStr;
    use tauri_plugin_global_shortcut::Shortcut;
    if let (Ok(x), Ok(y)) = (Shortcut::from_str(a.trim()), Shortcut::from_str(b.trim())) {
        return x == y;
    }
    let norm = |s: &str| {
        s.chars()
            .filter(|c| !c.is_whitespace())
            .collect::<String>()
            .to_ascii_lowercase()
    };
    norm(a) == norm(b)
}

/// 按当前设置重新注册全局快捷键，返回失败信息
fn register_shortcuts(app: &tauri::AppHandle) -> Vec<String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let (quick, voice) = {
        let st = app.state::<AppState>();
        let guard = match st.db.lock() {
            Ok(g) => g,
            Err(e) => return vec![format!("读取快捷键配置失败：{}", e)],
        };
        (
            db::get_setting(&guard, "quick_shortcut")
                .unwrap_or_else(|| "Alt+Space".to_string()),
            db::get_setting(&guard, "voice_shortcut")
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Ctrl+Alt+Space".to_string()),
        )
    };
    let mut errors = Vec::new();
    if let Err(e) = app.global_shortcut().register(quick.as_str()) {
        errors.push(format!("注册快捷输入快捷键失败：{}", e));
    }
    if !same_shortcut(&voice, &quick) {
        if let Err(e) = app.global_shortcut().register(voice.as_str()) {
            errors.push(format!("注册连续对话快捷键失败：{}", e));
        }
    }
    errors
}

#[tauri::command]
fn pet_show(app: tauri::AppHandle) {
    present_pet(&app, false);
}

/// 录制快捷键时暂停全局快捷键，结束后按最新设置重新注册
#[tauri::command]
fn shortcut_capture_mode(app: tauri::AppHandle, active: bool) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if active {
        app.global_shortcut()
            .unregister_all()
            .map_err(|e| e.to_string())
    } else {
        let errors = register_shortcuts(&app);
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("；"))
        }
    }
}

/// 把窗口标记为工具窗口，彻底避免在任务栏生成按钮（Alt+Tab 中也不显示）
#[cfg(windows)]
fn mark_tool_window(window: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };

    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let ex_style =
                (ex_style & !(WS_EX_APPWINDOW.0 as isize)) | WS_EX_TOOLWINDOW.0 as isize;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style);
        }
    }
}

fn in_dnd(conn: &Connection) -> bool {
    if !db::bool_setting(conn, "dnd_enabled") {
        return false;
    }
    let start = db::get_setting(conn, "dnd_start").unwrap_or_else(|| "22:00".to_string());
    let end = db::get_setting(conn, "dnd_end").unwrap_or_else(|| "08:00".to_string());
    let now = chrono::Local::now().format("%H:%M").to_string();
    if start <= end {
        now >= start && now < end
    } else {
        now >= start || now < end
    }
}

fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};

    let open = MenuItem::with_id(app, "open", "打开工作台", true, None::<&str>)?;
    let pet = MenuItem::with_id(app, "pet", "显示桌宠", true, None::<&str>)?;
    let voice = MenuItem::with_id(app, "voice", "连续对话", true, None::<&str>)?;
    let lock = MenuItem::with_id(app, "lock", "锁定保险库", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &pet, &voice, &lock, &quit])?;

    let mut builder = tauri::tray::TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "pet" => show_pet(app),
            "voice" => {
                pet_show(app.clone());
                app.emit("voice-toggle", serde_json::json!({})).ok();
            }
            "lock" => {
                let st = app.state::<AppState>();
                lock_vault(app, &st);
            }
            "quit" => {
                api::settings::run_auto_backup(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::Click {
                button: tauri::tray::MouseButton::Left,
                button_state: tauri::tray::MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn start_clipboard_thread(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        api::clipboard::poll(&app);
        std::thread::sleep(std::time::Duration::from_millis(900));
    });
}

fn start_reminder_thread(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(6));
        loop {
            let st = app.state::<AppState>();
            let (due, dnd) = {
                let conn = match st.db.lock() {
                    Ok(c) => c,
                    Err(_) => {
                        std::thread::sleep(std::time::Duration::from_secs(30));
                        continue;
                    }
                };
                api::reminders::sync(&conn).ok();
                api::subscriptions::sync(&conn, &st);
                (api::reminders::take_due(&conn), in_dnd(&conn))
            };
            if !dnd && !due.is_empty() {
                let mut open_titles: Vec<String> = vec![];
                let mut vault_count = 0;
                if let Ok(conn) = st.db.lock() {
                    for r in &due {
                        if r["record_type"].as_str() == Some("vault") {
                            vault_count += 1;
                        } else if let Some(t) = r["title"].as_str() {
                            if !open_titles.contains(&t.to_string()) {
                                open_titles.push(t.to_string());
                            }
                        }
                        api::reminders::mark_fired(&conn, r["id"].as_str().unwrap_or(""));
                    }
                }
                let mut parts: Vec<String> = vec![];
                if !open_titles.is_empty() {
                    parts.push(open_titles.iter().take(4).cloned().collect::<Vec<_>>().join("、"));
                }
                if vault_count > 0 {
                    parts.push(format!("{} 项保险库项目即将到期", vault_count));
                }
                if !parts.is_empty() {
                    use tauri_plugin_notification::NotificationExt;
                    app.notification()
                        .builder()
                        .title("个人工作台提醒")
                        .body(parts.join("；"))
                        .show()
                        .ok();
                }
                app.emit("reminders-changed", serde_json::json!({})).ok();
            }
            std::thread::sleep(std::time::Duration::from_secs(30));
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        let voice_shortcut = {
                            let st = app.state::<AppState>();
                            let guard = st.db.lock().ok();
                            guard
                                .and_then(|c| db::get_setting(&c, "voice_shortcut"))
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or_else(|| "Ctrl+Alt+Space".to_string())
                        };
                        if same_shortcut(&shortcut.to_string(), &voice_shortcut) {
                            pet_show(app.clone());
                            app.emit("voice-toggle", serde_json::json!({})).ok();
                        } else {
                            show_pet(app);
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            let data_dir = api::settings::resolve_data_dir(app.handle());
            std::fs::create_dir_all(&data_dir)?;
            app.asset_protocol_scope()
                .allow_directory(&data_dir, true)
                .ok();
            let db_path = data_dir.join("workbench.db");

            // 上次导入未完成则回滚
            let marker = data_dir.join("import.marker");
            if marker.exists() {
                if let Ok(snap) = std::fs::read_to_string(&marker) {
                    let snap = snap.trim();
                    if !snap.is_empty() && std::path::Path::new(snap).exists() {
                        std::fs::remove_file(&db_path).ok();
                        std::fs::remove_file(data_dir.join("workbench.db-wal")).ok();
                        std::fs::remove_file(data_dir.join("workbench.db-shm")).ok();
                        std::fs::copy(snap, &db_path).ok();
                    }
                }
                std::fs::remove_file(&marker).ok();
            }

            let conn = db::open(&db_path)?;
            api::vault::ensure_initialized(&conn).ok();
            api::plugins::sync_skills(&conn, &data_dir);
            let start_in_tray =
                db::get_setting(&conn, "startup").as_deref() == Some("tray");
            app.manage(AppState {
                db: Mutex::new(conn),
                vault: VaultState::default(),
                data_dir: data_dir.clone(),
                suppressed: Mutex::new(vec![]),
                last_clip: Mutex::new(String::new()),
                clip_gen: AtomicU64::new(0),
                last_sensitive: Mutex::new(None),
                last_capture: Mutex::new(None),
                mcp: api::mcp::McpManager::default(),
            });

            setup_tray(app)?;

            for msg in register_shortcuts(app.handle()) {
                eprintln!("{}", msg);
            }

            if start_in_tray {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }

            if let Some(win) = app.get_webview_window("main") {
                let app_handle = app.handle().clone();
                win.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        let quit = app_handle
                            .state::<AppState>()
                            .db
                            .lock()
                            .map(|c| db::get_setting(&c, "close_action").as_deref() == Some("quit"))
                            .unwrap_or(false);
                        if quit {
                            api::settings::run_auto_backup(&app_handle);
                            app_handle.exit(0);
                        } else {
                            api.prevent_close();
                            if let Some(w) = app_handle.get_webview_window("main") {
                                let _ = w.hide();
                            }
                        }
                    }
                });
            }

            // 启动时同步一次提醒
            if let Ok(conn) = app.state::<AppState>().db.lock() {
                api::reminders::sync(&conn).ok();
            }

            start_clipboard_thread(app.handle().clone());
            start_reminder_thread(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pet_show,
            shortcut_capture_mode,
            api::vault::vault_status,
            api::vault::vault_init,
            api::vault::vault_unlock,
            api::vault::vault_lock,
            api::vault::vault_change_password,
            api::vault::vault_list,
            api::vault::vault_get,
            api::vault::vault_save,
            api::vault::vault_delete,
            api::vault::vault_restore,
            api::vault::vault_purge,
            api::vault::vault_recent,
            api::tasks::task_list,
            api::tasks::task_get,
            api::tasks::task_create,
            api::tasks::task_update,
            api::tasks::task_toggle,
            api::tasks::task_delete,
            api::tasks::task_restore,
            api::tasks::task_purge,
            api::tasks::task_reorder,
            api::tasks::lists_list,
            api::tasks::list_create,
            api::tasks::list_rename,
            api::tasks::list_delete,
            api::tasks::trash_list,
            api::tasks::trash_restore,
            api::tasks::trash_purge,
            api::notes::note_list,
            api::notes::note_get,
            api::notes::note_create,
            api::notes::note_update,
            api::notes::note_set_pinned,
            api::notes::note_delete,
            api::notes::note_restore,
            api::notes::note_links,
            api::notes::note_titles,
            api::notes::note_save_image,
            api::notes::tag_list,
            api::notes::tag_rename,
            api::notes::tag_set_color,
            api::notes::tag_delete,
            api::expiry::expiry_list,
            api::expiry::expiry_create,
            api::expiry::expiry_update,
            api::expiry::expiry_delete,
            api::expiry::expiry_restore,
            api::expiry::expiry_archive,
            api::expiry::expiry_to_task,
            api::expiry::subscription_action,
            api::expiry::subscription_list,
            api::reminders::reminder_list,
            api::reminders::reminder_mark_read,
            api::reminders::reminder_mark_all_read,
            api::reminders::reminder_unread_count,
            api::reminders::reminder_delete,
            api::clipboard::clipboard_status,
            api::clipboard::clipboard_note_seen,
            api::clipboard::clipboard_list,
            api::clipboard::clipboard_copy,
            api::clipboard::clipboard_copy_text,
            api::clipboard::clipboard_pin,
            api::clipboard::clipboard_delete,
            api::clipboard::clipboard_clear,
            api::clipboard::clipboard_pause,
            api::clipboard::clipboard_resume,
            api::clipboard::clipboard_set_enabled,
            api::clipboard::clipboard_clear_last_if_sensitive,
            api::search::global_search,
            api::search::search_history_add,
            api::search::search_history_list,
            api::search::search_history_clear,
            api::search::search_history_delete,
            api::search::dashboard,
            api::files::file_list,
            api::files::file_add,
            api::files::file_update,
            api::files::file_delete,
            api::files::file_restore,
            api::files::file_purge,
            api::files::file_open,
            api::files::file_reveal,
            api::files::file_read_base64,
            api::sheets::sheet_list,
            api::sheets::sheet_get,
            api::sheets::sheet_create,
            api::sheets::sheet_update,
            api::sheets::sheet_delete,
            api::sheets::sheet_restore,
            api::sheets::sheet_purge,
            api::sheets::sheet_row_add,
            api::sheets::sheet_row_update,
            api::sheets::sheet_row_delete,
            api::sheets::sheet_import,
            api::sheets::sheet_search,
            api::sheets::sheet_replace,
            api::settings::settings_get,
            api::settings::settings_set,
            api::settings::app_info,
            api::settings::set_autostart,
            api::settings::quick_capture_save,
            api::settings::quick_capture_undo,
            api::settings::backup_export,
            api::settings::backup_inspect,
            api::settings::backup_import,
            api::settings::backup_dir_default,
            api::settings::open_dir,
            api::settings::set_data_dir,
            api::settings::save_avatar,
            api::agent::agent_session_list,
            api::agent::agent_session_create,
            api::agent::agent_session_rename,
            api::agent::agent_session_delete,
            api::agent::agent_session_clear,
            api::agent::agent_message_list,
            api::agent::agent_message_append,
            api::agent::agent_turn_snapshot,
            api::agent::agent_turn_rollback,
            api::computer::computer_list_processes,
            api::computer::computer_open_app,
            api::computer::computer_focus_window,
            api::computer::computer_screenshot,
            api::computer::computer_run_shell,
            api::computer::file_search,
            api::computer::file_read,
            api::net::llm_chat,
            api::net::tts_speech,
            api::plugins::market_mcp_search,
            api::plugins::mcp_market_detail,
            api::plugins::market_skill_search,
            api::plugins::skill_categories,
            api::plugins::skill_list,
            api::plugins::skill_get,
            api::plugins::skill_file_read,
            api::plugins::skill_set_enabled,
            api::plugins::skill_delete,
            api::plugins::skill_update,
            api::plugins::skill_install_github,
            api::plugins::skill_install_modelscope,
            api::plugins::skill_market_preview,
            api::plugins::skill_install_local,
            api::mcp::mcp_server_list,
            api::mcp::mcp_save,
            api::mcp::mcp_delete,
            api::mcp::mcp_set_enabled,
            api::mcp::mcp_connect,
            api::mcp::mcp_disconnect,
            api::mcp::mcp_tools,
            api::mcp::mcp_call,
        ])
        .build(tauri::generate_context!())
        .expect("启动个人工作台失败")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<AppState>().mcp.stop_all();
                api::settings::run_auto_backup(app);
            }
        });
}
