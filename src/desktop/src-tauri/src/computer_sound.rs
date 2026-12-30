use tauri::ipc::Channel;
use tauri::WebviewWindow;

/// Sends what this Mac plays to the page, as 16 kHz frames of 80 ms in base64, until the page stops it or goes away.
#[tauri::command]
pub async fn computer_sound_start(
    window: WebviewWindow,
    channel: Channel<String>,
) -> Result<(), &'static str> {
    crate::native_command_guard::guard(&window)?;
    start(channel)
}

#[tauri::command]
pub async fn computer_sound_stop(window: WebviewWindow) -> Result<(), &'static str> {
    crate::native_command_guard::guard(&window)?;
    stop();
    Ok(())
}

/// A page that is replaced can no longer stop it.
pub fn retire_page_state() {
    std::thread::spawn(stop);
}

#[cfg(target_os = "macos")]
static LISTENING: std::sync::Mutex<Option<alook_mac_control::Listening>> =
    std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
fn start(channel: Channel<String>) -> Result<(), &'static str> {
    use base64::Engine;
    let mut listening = LISTENING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *listening = None;
    *listening = Some(alook_mac_control::listen(move |frame| {
        let _ = channel.send(base64::engine::general_purpose::STANDARD.encode(frame));
    })?);
    Ok(())
}

#[cfg(target_os = "macos")]
fn stop() {
    *LISTENING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

#[cfg(not(target_os = "macos"))]
fn start(_channel: Channel<String>) -> Result<(), &'static str> {
    Err("unsupported")
}

#[cfg(not(target_os = "macos"))]
fn stop() {}
