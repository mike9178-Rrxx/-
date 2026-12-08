use std::{env, ffi::OsString, fs, io, path::{Path, PathBuf}};

use rfd::{FileDialog, MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
use tauri::{App, Manager, WebviewWindowBuilder};
use winreg::{enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE}, RegKey};

const RECOVERY_TITLE: &str = "涂装工坊启动恢复";
const PREFERENCE_KEY: &str = r"Software\Gundam Paint Lab";
const PREFERENCE_VALUE: &str = "WebViewDataFolder";

pub(crate) fn show_error(message: String) {
    MessageDialog::new()
        .set_level(MessageLevel::Error)
        .set_title(RECOVERY_TITLE)
        .set_description(message)
        .show();
}

fn fallback_file(executable: &Path, local_data: &Path) -> PathBuf {
    // FNV-1a is stable across versions; this distinguishes users of a shared
    // installation by their Windows Known Folder without storing its name.
    let hash = local_data.to_string_lossy().to_lowercase().bytes().fold(
        0xcbf29ce484222325_u64,
        |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3),
    );
    executable.with_file_name(format!("gundam-paint-lab.profile-{hash:016x}.txt"))
}

fn parse_folder(value: &Path) -> io::Result<PathBuf> {
    if value.is_absolute() {
        Ok(value.to_owned())
    } else {
        Err(io::Error::new(io::ErrorKind::InvalidData, "已保存的位置不是绝对路径"))
    }
}

fn saved_folder(fallback: &Path) -> io::Result<Option<PathBuf>> {
    // An active sidecar was saved after a registry write failed, so the
    // registry may still contain an older, apparently valid folder.
    match fs::read_to_string(fallback) {
        Ok(value) => return parse_folder(Path::new(&value)).map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let value = user.open_subkey_with_flags(PREFERENCE_KEY, KEY_QUERY_VALUE)
        .and_then(|key| key.get_value::<OsString, _>(PREFERENCE_VALUE));
    match value {
        Ok(value) => parse_folder(Path::new(&value)).map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn remember_folder(folder: &Path, fallback: &Path) -> io::Result<()> {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let registry_result = user.create_subkey_with_flags(PREFERENCE_KEY, KEY_SET_VALUE)
        .and_then(|(key, _)| key.set_value(PREFERENCE_VALUE, &folder.as_os_str()));
    if let Err(registry_error) = registry_result {
        let path = folder.to_str().ok_or_else(|| io::Error::other("无法记录此路径的字符"))?;
        return crate::files::atomic_write(fallback, path.as_bytes()).map_err(|error| {
            io::Error::other(format!("用户设置：{registry_error}\n备用记录 {}：{error}", fallback.display()))
        });
    }
    // Only retire the previous fallback once the new registry path is durable.
    match fs::remove_file(fallback) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io::Error::other(format!("旧备用记录仍然有效：{}\n{error}", fallback.display()))),
    }
}

fn create_window(app: &App, folder: &Path) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, LoadImageW, SendMessageW, GWLP_HINSTANCE, ICON_BIG, IMAGE_ICON,
        LR_DEFAULTSIZE, LR_SHARED, WM_SETICON,
    };

    let config = &app.config().app.windows[0];
    let window = WebviewWindowBuilder::from_config(app, config)?
        .data_directory(folder.to_path_buf())
        .build()?;
    let hwnd = window.hwnd()?.0;
    // Tao sets the title-bar icon. Windows also asks for a large icon for the taskbar and Alt+Tab.
    let icon_id = tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID;
    unsafe {
        let instance = GetWindowLongPtrW(hwnd, GWLP_HINSTANCE) as *mut _;
        let icon = LoadImageW(instance, usize::from(icon_id) as *const u16, IMAGE_ICON, 0, 0, LR_DEFAULTSIZE | LR_SHARED);
        if !icon.is_null() {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize);
        }
    }
    Ok(())
}

fn choose_folder(problem: &str, original: &Path) -> Option<PathBuf> {
    let choice = MessageDialog::new()
        .set_level(MessageLevel::Warning)
        .set_title(RECOVERY_TITLE)
        .set_description(format!(
            "{problem}\n\n原草稿的数据位置：\n{}\n\n点“确定”选择可长期使用的专用文件夹。选回原数据文件夹可继续使用其中的草稿；选择空文件夹将从空白开始，原草稿会保留在原处。请避开临时文件夹。\n\n点“取消”退出。",
            original.display()
        ))
        .set_buttons(MessageButtons::OkCancel)
        .show();
    if choice != MessageDialogResult::Ok {
        return None;
    }
    FileDialog::new().set_title("选择涂装工坊的长期数据文件夹").pick_folder()
}

pub(crate) fn open_editor(app: &App) -> Result<bool, String> {
    // A deployment policy or an isolated test owns its chosen WebView2 folder.
    // Such a run neither reads nor changes the user's saved preference.
    if let Some(external) = env::var_os("WEBVIEW2_USER_DATA_FOLDER").filter(|value| !value.is_empty()) {
        let path = PathBuf::from(external);
        return create_window(app, &path)
            .map(|_| true)
            .map_err(|error| format!("WebView2 无法打开外部设置的数据文件夹：\n{}\n\n请检查 WEBVIEW2_USER_DATA_FOLDER 和文件夹权限后重新启动。\n\n{error}", path.display()));
    }

    let default = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let executable = env::current_exe().map_err(|e| e.to_string())?;
    let fallback = fallback_file(&executable, &default);
    let remembered = saved_folder(&fallback).map_err(|e| format!("无法读取当前用户的草稿位置设置：\n{e}"))?;
    let original = remembered.as_deref().unwrap_or(&default);
    let mut candidate = original.to_path_buf();
    loop {
        // A removed disk or renamed profile must not be silently recreated as
        // an empty profile. Only the initial default can be freshly created.
        let problem = if (remembered.is_some() || candidate != original) && !candidate.is_dir() {
            format!("找不到已选择的数据文件夹：\n{}", candidate.display())
        } else {
            match create_window(app, &candidate) {
                Ok(()) => {
                    if candidate != original {
                        if let Err(error) = remember_folder(&candidate, &fallback) {
                            show_error(format!("编辑器已打开，草稿将存放在：\n{}\n\n无法记住此位置，下次启动时请再次选择它。\n{error}", candidate.display()));
                        }
                    }
                    return Ok(true);
                }
                Err(error @ tauri::Error::Runtime(tauri_runtime::Error::CreateWebview(_)))
                | Err(error @ tauri::Error::Io(_)) => {
                    format!("WebView2 无法在此数据文件夹启动：\n{}\n\n{error}", candidate.display())
                }
                Err(error) => return Err(format!("无法打开涂装工坊窗口：\n{error}")),
            }
        };
        let Some(folder) = choose_folder(&problem, original) else {
            return Ok(false);
        };
        candidate = folder;
    }
}
