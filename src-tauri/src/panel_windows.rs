//! Detached panel windows (docs/decisions/0017-detached-board-mapping-window.md).
//!
//! Rust owns the guest windows so no webview needs the window-creation
//! permission (Tauri recommends exposing window creation to highly privileged
//! windows only), and relays the JSON messages through which the main window
//! stays the single authority over the project document. The relay validates
//! message shape only: every sender is local app content, and the main window
//! re-validates each operation against its own allowlist before applying it.

use crate::project::error::{ProjectError, ProjectResult};
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

pub const MAIN_WINDOW: &str = "main";
/// The Board Mapping guest window; the only relay target besides main.
const MAPPING_PANEL: &str = "mapping";
/// Event carrying `panel-link` messages between windows.
pub const LINK_EVENT: &str = "panel-link";
/// Event telling main that a guest window was destroyed.
pub const CLOSED_EVENT: &str = "panel-window-closed";

fn panel_error(message: &str) -> ProjectError {
    ProjectError::new("invalid_panel", message)
}

fn window_error(message: &str, error: impl std::fmt::Display) -> ProjectError {
    ProjectError::with_detail("window_failed", message, error.to_string())
}

/// Maps a panel id to its window label; unknown panels (and main, which is
/// never a guest) are rejected.
pub fn panel_label(panel: &str) -> ProjectResult<&'static str> {
    match panel {
        MAPPING_PANEL => Ok(MAPPING_PANEL),
        _ => Err(panel_error("Unknown panel window.")),
    }
}

fn panel_title(panel: &str) -> &'static str {
    if panel == MAPPING_PANEL {
        "Board Mapping"
    } else {
        "Panel"
    }
}

/// The window a relay may address: main or a known guest, never the sender.
pub fn relay_target(sender: &str, target: &str) -> ProjectResult<String> {
    if target == sender {
        return Err(panel_error(
            "A window cannot send a panel message to itself.",
        ));
    }
    if target == MAIN_WINDOW || panel_label(target).is_ok() {
        return Ok(target.to_string());
    }
    Err(panel_error("Unknown panel message target."))
}

/// Messages must be JSON objects with a string `kind`.
pub fn validate_message(message: &Value) -> ProjectResult<()> {
    match message {
        Value::Object(fields) if fields.get("kind").is_some_and(Value::is_string) => Ok(()),
        _ => Err(panel_error("The panel message is not a valid object.")),
    }
}

fn show(window: &WebviewWindow) -> ProjectResult<()> {
    window
        .unminimize()
        .and_then(|()| window.set_focus())
        .map_err(|error| window_error("The window could not be shown.", error))
}

/// Opens (or shows) the guest window hosting `panel`. The guest loads the
/// same frontend entry and picks its role from its window label.
#[tauri::command]
pub fn panel_window_open(app: AppHandle, panel: String) -> ProjectResult<()> {
    let label = panel_label(&panel)?;
    if let Some(existing) = app.get_webview_window(label) {
        return show(&existing);
    }
    WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
        .title(format!("PCB RE Studio — {}", panel_title(label)))
        .inner_size(1200.0, 800.0)
        .min_inner_size(800.0, 600.0)
        .decorations(false)
        .build()
        .map_err(|error| window_error("The window could not be opened.", error))?;
    Ok(())
}

/// Closes a guest window; main reports it as closed and re-attaches the panel.
#[tauri::command]
pub fn panel_window_close(app: AppHandle, panel: String) -> ProjectResult<()> {
    let label = panel_label(&panel)?;
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| panel_error("The panel window is not open."))?;
    window
        .destroy()
        .map_err(|error| window_error("The window could not be closed.", error))
}

/// Brings the main window forward, e.g. from a guest's "Open the Projects tab".
#[tauri::command]
pub fn main_window_focus(app: AppHandle) -> ProjectResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| panel_error("The main window is not available."))?;
    show(&window)
}

/// Relays one message from the calling window to `target`. The payload is
/// forwarded as-is (already parsed JSON); the main window validates ops.
#[tauri::command]
pub fn panel_link_send(window: WebviewWindow, target: String, message: Value) -> ProjectResult<()> {
    let target = relay_target(window.label(), &target)?;
    validate_message(&message)?;
    window
        .app_handle()
        .emit_to(target, LINK_EVENT, message)
        .map_err(|error| window_error("The message could not be delivered.", error))
}

/// Window lifecycle: a destroyed guest is reported to main so it re-attaches
/// the panel; a destroyed main takes every guest with it, because without the
/// authority a guest has nothing left to mirror.
pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    let WindowEvent::Destroyed = event else {
        return;
    };
    let app = window.app_handle();
    let label = window.label();
    if label == MAIN_WINDOW {
        for (guest_label, guest) in app.webview_windows() {
            if guest_label != MAIN_WINDOW {
                let _ = guest.destroy();
            }
        }
        return;
    }
    if panel_label(label).is_ok() {
        let _ = app.emit_to(MAIN_WINDOW, CLOSED_EVENT, label);
    }
}

#[cfg(test)]
mod tests {
    use super::{panel_label, relay_target, validate_message};
    use serde_json::json;

    #[test]
    fn only_known_panels_are_guests() {
        assert_eq!(panel_label("mapping").unwrap(), "mapping");
        assert!(panel_label("main").is_err());
        assert!(panel_label("").is_err());
        assert!(panel_label("Mapping").is_err());
    }

    #[test]
    fn relay_addresses_main_or_a_guest_but_never_the_sender() {
        assert_eq!(relay_target("mapping", "main").unwrap(), "main");
        assert_eq!(relay_target("main", "mapping").unwrap(), "mapping");
        assert!(relay_target("main", "main").is_err());
        assert!(relay_target("mapping", "mapping").is_err());
        assert!(relay_target("main", "other").is_err());
    }

    #[test]
    fn messages_are_objects_with_a_string_kind() {
        assert!(validate_message(&json!({ "kind": "op" })).is_ok());
        assert!(validate_message(&json!({ "kind": 3 })).is_err());
        assert!(validate_message(&json!("op")).is_err());
        assert!(validate_message(&json!({ "op": true })).is_err());
    }
}
