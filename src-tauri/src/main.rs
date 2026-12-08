#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod instance;
mod startup;

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{webview::PageLoadEvent, Emitter, Manager, State, WebviewWindow, WindowEvent};

#[derive(Default)]
struct CloseGuard {
    ready: AtomicBool,
}

#[tauri::command]
fn close_guard_ready(guard: State<'_, CloseGuard>) {
    guard.ready.store(true, Ordering::Release);
}

#[tauri::command]
fn finish_close(window: WebviewWindow) -> Result<(), String> {
    // The editor has finished saving, confirmed discard, or has a clean project.
    window.destroy().map_err(|error| error.to_string())
}

fn main() {
    let _instance = match instance::acquire() {
        Ok(Some(guard)) => guard,
        Ok(None) => return,
        Err(error) => {
            startup::show_error(format!("无法检查已打开的涂装工坊窗口：{error}"));
            return;
        }
    };
    tauri::Builder::default()
        .manage(files::SelectedFiles::default())
        .manage(CloseGuard::default())
        .setup(|app| {
            match startup::open_editor(app) {
                Ok(true) => {}
                Ok(false) => app.handle().exit(0),
                Err(error) => {
                    startup::show_error(error);
                    app.handle().exit(1);
                }
            }
            Ok(())
        })
        .on_page_load(|webview, page| {
            if matches!(page.event(), PageLoadEvent::Started) {
                webview.state::<files::SelectedFiles>().clear();
                webview.state::<CloseGuard>().ready.store(false, Ordering::Release);
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<CloseGuard>().ready.load(Ordering::Acquire) {
                    api.prevent_close();
                    let _ = window.emit("desktop-close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            files::pick_file,
            files::choose_save_file,
            files::read_file,
            files::write_file,
            files::release_file,
            close_guard_ready,
            finish_close,
        ])
        .run(tauri::generate_context!())
        .expect("涂装工坊无法启动");
}
