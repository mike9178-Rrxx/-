use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use rfd::AsyncFileDialog;
use serde::{Deserialize, Serialize};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    State, WebviewWindow,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FileKind {
    Image,
    Project,
    Png,
}

impl FileKind {
    fn dialog(self, parent: &WebviewWindow) -> AsyncFileDialog {
        let dialog = AsyncFileDialog::new().set_parent(parent);
        match self {
            Self::Image => dialog
                .add_filter(
                    "图片",
                    &[
                        "png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "avif", "svg", "ico",
                    ],
                )
                .add_filter("所有文件", &["*"]),
            Self::Project => dialog.add_filter("涂装工坊工程", &["gundam-paint.json", "json"]),
            Self::Png => dialog.add_filter("PNG 图片", &["png"]),
        }
    }

    fn check_extension(self, path: &Path) -> Result<(), String> {
        let extension = path
            .extension()
            .and_then(|part| part.to_str())
            .unwrap_or("");
        match self {
            Self::Project if !extension.eq_ignore_ascii_case("json") => {
                Err("请选择 .gundam-paint.json 或 .json 工程文件".into())
            }
            Self::Png if !extension.eq_ignore_ascii_case("png") => {
                Err("请选择扩展名为 .png 的文件".into())
            }
            _ => Ok(()),
        }
    }
}

#[derive(Clone)]
struct FileGrant {
    path: PathBuf,
    kind: FileKind,
    opened: bool,
}

impl FileGrant {
    fn write(&self, contents: &[u8]) -> Result<(), String> {
        if self.kind == FileKind::Image || (self.opened && self.kind != FileKind::Project) {
            return Err("原始图片仅可读取，请选择导出位置".into());
        }
        if contents.is_empty()
            || (self.kind == FileKind::Png && !contents.starts_with(b"\x89PNG\r\n\x1a\n"))
        {
            return Err("文件内容为空或 PNG 格式无效".into());
        }
        atomic_write(&self.path, contents).map_err(|error| format!("无法保存文件：{error}"))
    }
}

#[derive(Serialize)]
pub(crate) struct FileSelection {
    handle: String,
    name: String,
}

#[derive(Default)]
pub(crate) struct SelectedFiles(Mutex<HashMap<String, FileGrant>>);

impl SelectedFiles {
    pub(crate) fn clear(&self) {
        if let Ok(mut files) = self.0.lock() {
            files.clear();
        }
    }

    fn register(
        &self,
        selection: Option<rfd::FileHandle>,
        kind: FileKind,
        opened: bool,
    ) -> Result<Option<FileSelection>, String> {
        let Some(selection) = selection else {
            return Ok(None);
        };
        let path = selection.path().to_path_buf();
        kind.check_extension(&path)?;
        let name = path
            .file_name()
            .ok_or("请选择一个文件")?
            .to_string_lossy()
            .into_owned();
        let handle = Uuid::new_v4().to_string();
        self.0
            .lock()
            .map_err(|_| "文件状态不可用")?
            .insert(handle.clone(), FileGrant { path, kind, opened });
        Ok(Some(FileSelection { handle, name }))
    }

    fn get(&self, handle: &str) -> Result<FileGrant, String> {
        self.0
            .lock()
            .map_err(|_| "文件状态不可用")?
            .get(handle)
            .cloned()
            .ok_or_else(|| "文件未选择或已关闭，请重新选择".into())
    }
}

#[tauri::command]
pub(crate) async fn pick_file(
    window: WebviewWindow,
    files: State<'_, SelectedFiles>,
    kind: FileKind,
) -> Result<Option<FileSelection>, String> {
    let title = match kind {
        FileKind::Project => "打开涂装工坊工程",
        FileKind::Image => "打开模型图片",
        FileKind::Png => "打开辅助 PNG 图片",
    };
    let selection = kind.dialog(&window).set_title(title).pick_file().await;
    files.register(selection, kind, true)
}

#[tauri::command]
pub(crate) async fn choose_save_file(
    window: WebviewWindow,
    files: State<'_, SelectedFiles>,
    kind: FileKind,
    suggested_name: String,
    save_as: Option<bool>,
) -> Result<Option<FileSelection>, String> {
    let (title, fallback) = match kind {
        FileKind::Project if save_as == Some(true) => ("工程另存为", "未命名-副本.gundam-paint.json"),
        FileKind::Project => ("保存工程", "未命名.gundam-paint.json"),
        FileKind::Png => ("导出 PNG 图片", "涂装作品.png"),
        FileKind::Image => return Err("请选择工程或 PNG 作为保存类型".into()),
    };
    let suggested = Path::new(&suggested_name);
    let name = suggested
        .file_name()
        .and_then(|part| part.to_str())
        .filter(|name| {
            kind.check_extension(Path::new(name)).is_ok()
                && !name
                    .chars()
                    .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        });
    let selection = kind
        .dialog(&window)
        .set_title(title)
        .set_file_name(name.unwrap_or(fallback))
        .save_file()
        .await;
    files.register(selection, kind, false)
}

#[tauri::command]
pub(crate) async fn read_file(
    files: State<'_, SelectedFiles>,
    handle: String,
) -> Result<Response, String> {
    let grant = files.get(&handle)?;
    if !grant.opened {
        return Err("请通过打开对话框选择要读取的文件".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(grant.path))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| format!("无法读取文件：{error}"))?;
    Ok(Response::new(bytes))
}

pub(crate) fn atomic_write(path: &Path, contents: &[u8]) -> io::Result<()> {
    let folder = path
        .parent()
        .ok_or_else(|| io::Error::other("缺少目标目录"))?;
    let mut staged = NamedTempFile::new_in(folder)?;
    staged.write_all(contents)?;
    staged.as_file().sync_all()?;
    staged.persist(path)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn write_file(
    files: State<'_, SelectedFiles>,
    request: Request<'_>,
) -> Result<(), String> {
    let handle = request
        .headers()
        .get("x-file-handle")
        .and_then(|header| header.to_str().ok())
        .ok_or("缺少目标文件")?;
    let grant = files.get(handle)?;
    let InvokeBody::Raw(contents) = request.body() else {
        return Err("文件内容必须是二进制数据".into());
    };
    // The async command runs off the UI thread. Borrow the IPC bytes so large
    // projects do not need a second allocation during the write.
    grant.write(contents)
}

#[tauri::command]
pub(crate) fn release_file(files: State<'_, SelectedFiles>, handle: String) -> Result<(), String> {
    files
        .inner()
        .0
        .lock()
        .map_err(|_| "文件状态不可用")?
        .remove(&handle);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opening_an_image_never_grants_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("底图.png");
        fs::write(&path, b"original").unwrap();
        for kind in [FileKind::Image, FileKind::Png] {
            let grant = FileGrant {
                path: path.clone(),
                kind,
                opened: true,
            };
            assert!(grant.write(b"\x89PNG\r\n\x1a\nchanged").is_err());
            assert_eq!(fs::read(&path).unwrap(), b"original");
        }
    }

    #[test]
    fn saving_replaces_the_whole_existing_project() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("工程.gundam-paint.json");
        fs::write(&path, b"original long contents").unwrap();
        let grant = FileGrant {
            path: path.clone(),
            kind: FileKind::Project,
            opened: true,
        };
        grant.write(b"{}").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"{}");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn locked_destination_keeps_original_after_failed_replace() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked.json");
        fs::write(&path, b"original").unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert!(atomic_write(&path, b"new").is_err());
        drop(lock);
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
