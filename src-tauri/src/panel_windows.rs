//! Detached panel windows (docs/decisions/0017-detached-board-mapping-window.md,
//! generalized to every detachable panel by ADR 0018).
//!
//! Rust owns the guest windows so no webview needs the window-creation
//! permission (Tauri recommends exposing window creation to highly privileged
//! windows only), and relays the JSON messages through which the main window
//! stays the single authority over the project document. The relay validates
//! message shape only: every sender is local app content, and the main window
//! re-validates each operation against its own allowlist before applying it.
//!
//! Every message is addressed: it is emitted on an event named after its
//! recipient, so a window only ever receives what was sent to it. With several
//! guests open, one guest's operations cannot reach another guest's listener.

use crate::project::error::{ProjectError, ProjectResult};
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

pub const MAIN_WINDOW: &str = "main";
/// The Board Mapping guest window.
const MAPPING_PANEL: &str = "mapping";
/// The Schematic guest window.
const SCHEMATIC_PANEL: &str = "schematic";
/// The detachable panels with their window titles; the label is also the
/// frontend's role marker (it picks its panel from the window label).
const PANELS: [(&str, &str); 2] = [
    (MAPPING_PANEL, "Board Mapping"),
    (SCHEMATIC_PANEL, "Schematic"),
];
/// Prefix of the event carrying `panel-link` messages; the recipient's label
/// completes it (see `link_event`).
pub const LINK_EVENT_PREFIX: &str = "panel-link:";
/// Event telling main that a guest window was destroyed.
pub const CLOSED_EVENT: &str = "panel-window-closed";

fn panel_error(message: &str) -> ProjectError {
    ProjectError::new("invalid_panel", message)
}

fn window_error(message: &str, error: impl std::fmt::Display) -> ProjectError {
    ProjectError::with_detail("window_failed", message, error.to_string())
}

/// The event a window listens on to receive the messages addressed to it.
pub fn link_event(target: &str) -> String {
    format!("{LINK_EVENT_PREFIX}{target}")
}

/// Maps a panel id to its window label; unknown panels (and main, which is
/// never a guest) are rejected.
pub fn panel_label(panel: &str) -> ProjectResult<&'static str> {
    PANELS
        .iter()
        .find(|(label, _)| *label == panel)
        .map(|(label, _)| *label)
        .ok_or_else(|| panel_error("Unknown panel window."))
}

fn panel_title(panel: &str) -> &'static str {
    PANELS
        .iter()
        .find(|(label, _)| *label == panel)
        .map(|(_, title)| *title)
        .unwrap_or("Panel")
}

/// The window a relay may address, never the sender: the main window may
/// address any guest; a guest may address only the main window, so nothing a
/// guest says can reach another guest (no guest can pose as the authority
/// that produces frames).
pub fn relay_target(sender: &str, target: &str) -> ProjectResult<String> {
    if target == sender {
        return Err(panel_error(
            "A window cannot send a panel message to itself.",
        ));
    }
    if sender == MAIN_WINDOW {
        return if panel_label(target).is_ok() {
            Ok(target.to_string())
        } else {
            Err(panel_error("Unknown panel message target."))
        };
    }
    if target == MAIN_WINDOW {
        return Ok(target.to_string());
    }
    Err(panel_error(
        "A panel window can only send messages to the main window.",
    ))
}

/// Messages must be JSON objects with a string `kind`.
pub fn validate_message(message: &Value) -> ProjectResult<()> {
    match message {
        Value::Object(fields) if fields.get("kind").is_some_and(Value::is_string) => Ok(()),
        _ => Err(panel_error("The panel message is not a valid object.")),
    }
}

/// Stamps the sending window's label onto a message as `from`, replacing
/// whatever the sender wrote there: with several guests the main window
/// routes by sender, so only Rust's own knowledge of the caller counts.
pub fn addressed(message: Value, sender: &str) -> Value {
    match message {
        Value::Object(mut fields) => {
            fields.insert("from".to_string(), Value::String(sender.to_string()));
            Value::Object(fields)
        }
        other => other,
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
    let event = link_event(&target);
    window
        .app_handle()
        .emit_to(target, &event, addressed(message, window.label()))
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
    use super::{addressed, link_event, panel_label, panel_title, relay_target, validate_message};
    use serde_json::json;

    #[test]
    fn only_known_panels_are_guests() {
        assert_eq!(panel_label("mapping").unwrap(), "mapping");
        assert_eq!(panel_label("schematic").unwrap(), "schematic");
        assert!(panel_label("main").is_err());
        assert!(panel_label("").is_err());
        assert!(panel_label("Mapping").is_err());
        assert!(panel_label("bom").is_err());
    }

    #[test]
    fn every_guest_has_its_own_title() {
        assert_eq!(panel_title("mapping"), "Board Mapping");
        assert_eq!(panel_title("schematic"), "Schematic");
        assert_eq!(panel_title("other"), "Panel");
    }

    #[test]
    fn relay_addresses_main_or_a_guest_but_never_the_sender() {
        assert_eq!(relay_target("mapping", "main").unwrap(), "main");
        assert_eq!(relay_target("main", "mapping").unwrap(), "mapping");
        assert_eq!(relay_target("schematic", "main").unwrap(), "main");
        // A guest never reaches another guest, whichever way it names it.
        assert!(relay_target("schematic", "mapping").is_err());
        assert!(relay_target("mapping", "mapping").is_err());
        assert!(relay_target("mapping", "other").is_err());
        assert!(relay_target("main", "main").is_err());
        assert!(relay_target("main", "other").is_err());
    }

    #[test]
    fn messages_are_addressed_per_recipient() {
        assert_eq!(link_event("main"), "panel-link:main");
        assert_eq!(link_event("mapping"), "panel-link:mapping");
        assert_eq!(link_event("schematic"), "panel-link:schematic");
        assert_ne!(link_event("mapping"), link_event("schematic"));
    }

    #[test]
    fn messages_are_objects_with_a_string_kind() {
        assert!(validate_message(&json!({ "kind": "op" })).is_ok());
        assert!(validate_message(&json!({ "kind": 3 })).is_err());
        assert!(validate_message(&json!("op")).is_err());
        assert!(validate_message(&json!({ "op": true })).is_err());
    }

    #[test]
    fn relayed_messages_name_their_real_sender() {
        // A guest that claims to be another one is corrected, not trusted.
        let forged = addressed(json!({ "kind": "hello", "from": "schematic" }), "mapping");
        assert_eq!(forged, json!({ "kind": "hello", "from": "mapping" }));
        let fresh = addressed(json!({ "kind": "op", "method": "undo" }), "schematic");
        assert_eq!(
            fresh,
            json!({ "kind": "op", "method": "undo", "from": "schematic" })
        );
        // Nothing else passes through the relay, so nothing else is stamped.
        assert_eq!(addressed(json!("op"), "mapping"), json!("op"));
    }
}
