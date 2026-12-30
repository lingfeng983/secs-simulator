//! 首次点窗口 X 隐藏到托盘时的原生提示。
//!
//! 只提示一次（标记文件落在应用数据目录，跨重启也不重复打扰）：
//! 优先走 Windows WinRT Toast 气泡；若系统策略或未注册 AppUserModelID 导致 Toast 失败，
//! 退回普通信息框，保证用户一定知道「程序没退出，右键托盘图标选退出才完全关闭」。

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::Manager;

static IN_FLIGHT: AtomicBool = AtomicBool::new(false);

pub fn show_once_after_hide(app: &tauri::AppHandle) {
    if IN_FLIGHT.swap(true, Ordering::SeqCst) {
        return;
    }

    let marker = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("tray-hide-hint-shown"));

    if let Some(path) = marker.as_ref() {
        if path.exists() {
            return;
        }
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
    }

    #[cfg(windows)]
    std::thread::spawn(move || {
        if let Some(path) = marker.as_ref() {
            let _ = fs::write(path, b"1");
        }
        if windows_toast().is_err() {
            fallback_message_box();
        }
    });

    #[cfg(not(windows))]
    let _ = marker;
}

#[cfg(windows)]
fn windows_toast() -> windows::core::Result<()> {
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    unsafe {
        /* 后台线程先初始化 COM/MTA；若宿主已初始化过返回 S_FALSE/RPC_E_CHANGED_MODE，
           后续 WinRT 调用照常尝试，不在这里直接中止。 */
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let app_id = HSTRING::from("com.shimizukenta.secs-simulator");
        let _ = SetCurrentProcessExplicitAppUserModelID(&app_id);

        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(
            "<toast duration=\"long\"><visual><binding template=\"ToastGeneric\">\
             <text>SECS Simulator 仍在后台运行</text>\
             <text>设备端口保持监听；右键托盘图标选「退出」可完全关闭。</text>\
             </binding></visual></toast>",
        ))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&app_id)?;
        notifier.Show(&toast)?;
    }
    Ok(())
}

#[cfg(windows)]
fn fallback_message_box() {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK};

    let title: Vec<u16> = std::ffi::OsStr::new("SECS Simulator 仍在后台运行")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let body: Vec<u16> = std::ffi::OsStr::new("设备端口保持监听；右键托盘图标选「退出」可完全关闭。")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        MessageBoxW(None, windows::core::PCWSTR(body.as_ptr()), windows::core::PCWSTR(title.as_ptr()), MB_OK | MB_ICONINFORMATION);
    }
}
