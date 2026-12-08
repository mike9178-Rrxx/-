use std::{io, os::windows::io::{FromRawHandle, OwnedHandle}, ptr, thread, time::Duration};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_ABANDONED, WAIT_OBJECT_0},
        System::Threading::{CreateMutexW, WaitForSingleObject},
        UI::WindowsAndMessaging::{
            FindWindowW, GetLastActivePopup, IsIconic, IsWindowVisible, SetForegroundWindow,
            ShowWindowAsync, SW_RESTORE,
        },
    },
};

// The named mutex covers the time before WebView2 creates a window. Windows
// releases it on process exit, including after an unexpected shutdown.
pub(crate) fn acquire() -> io::Result<Option<OwnedHandle>> {
    let handle = unsafe { CreateMutexW(ptr::null(), 1, w!("Local\\io.gundampaintlab.desktop.Editor")) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let already_open = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let guard = unsafe { OwnedHandle::from_raw_handle(handle) };
    if !already_open {
        return Ok(Some(guard));
    }
    // Match the stable native class, including when the document title changes.
    // During a cold launch the first process can still be creating the WebView.
    for _ in 0..60 {
        // A rapid restart can overlap the primary process's final shutdown.
        if matches!(unsafe { WaitForSingleObject(handle, 0) }, WAIT_OBJECT_0 | WAIT_ABANDONED) {
            return Ok(Some(guard));
        }
        let window = unsafe { FindWindowW(w!("GundamPaintLab.Editor"), ptr::null()) };
        if !window.is_null() {
            unsafe {
                if IsIconic(window) != 0 {
                    ShowWindowAsync(window, SW_RESTORE);
                }
                let popup = GetLastActivePopup(window);
                SetForegroundWindow(if !popup.is_null() && IsWindowVisible(popup) != 0 { popup } else { window });
            }
            break;
        }
        thread::sleep(Duration::from_millis(75));
    }
    Ok(None)
}
