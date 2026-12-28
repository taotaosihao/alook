use alook_mac_control::{request_permissions, serve, socket_path, Engine, MacOwner, MacScreen, Server};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{menu::CheckMenuItem, AppHandle, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

pub const MENU_ID: &str = "screen-control";

/// Screen control is off at every launch and changes only here, so neither a web page nor a bot can turn it on.
struct ScreenControl {
    item: CheckMenuItem<Wry>,
    enabled: Arc<AtomicBool>,
    server: Mutex<Option<Server>>,
}

pub fn menu_item(app: &tauri::App) -> tauri::Result<CheckMenuItem<Wry>> {
    let label = "Allow Bots to Control This Mac";
    let item = CheckMenuItem::with_id(app, MENU_ID, label, true, false, None::<&str>)?;
    app.manage(ScreenControl {
        item: item.clone(),
        enabled: Arc::default(),
        server: Mutex::default(),
    });
    Ok(item)
}

pub fn toggle(app: &AppHandle) {
    let control = app.state::<ScreenControl>();
    let on = !control.enabled.load(Ordering::SeqCst);
    let mut server = control.server.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    control.enabled.store(on, Ordering::SeqCst);
    *server = None;
    if on {
        match start(app, control.enabled.clone()) {
            Ok(started) => {
                *server = Some(started);
                request_permissions();
            }
            Err(error) => {
                control.enabled.store(false, Ordering::SeqCst);
                app.dialog()
                    .message(format!("Screen control could not start: {error}"))
                    .title("Alook")
                    .kind(MessageDialogKind::Error)
                    .show(|_| {});
            }
        }
    }
    let _ = control.item.set_checked(control.enabled.load(Ordering::SeqCst));
}

fn start(app: &AppHandle, enabled: Arc<AtomicBool>) -> Result<Server, Box<dyn std::error::Error>> {
    let path = socket_path(&app.path().home_dir()?);
    let folder = path.parent().ok_or("no folder")?.to_path_buf();
    let engine = Engine::new(MacScreen::new(folder), Arc::new(MacOwner), enabled);
    Ok(serve(path, Arc::new(move |request| engine.call(request)))?)
}
