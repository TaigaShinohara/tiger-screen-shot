//! A key that proves an event came from the shell and not from a page.
//!
//! The hidden assistant windows load third-party sites (claude.ai, chatgpt.com
//! and so on) and must be able to `emit`, so any page in them can fire any event
//! name at the editor. Events that carry an instruction (the update state, a
//! tab command) are therefore sent as `{ k, d }`, where `k` is this key. Only
//! the app's own windows (the editors and the detached panels) can ask for it,
//! through `abs_event_key`, so a page that forges the event name cannot forge
//! the key. The assistant windows get neither the command nor `emit`: the agent
//! reports through `abs_web_agent_event` (web_session.rs).
//!
//! Every event the shell sends to a window of its own goes through here. A bare
//! `app.emit` also reaches the assistant windows (third-party sites), so it is
//! not used for anything but an event that carries nothing.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Window};

pub struct EventKey(String);

impl EventKey {
    pub fn generate() -> Self {
        let mut bytes = [0u8; 32];
        // A shell without system randomness cannot be trusted with a secret, so
        // this stops the app rather than start with a guessable key.
        getrandom::fill(&mut bytes).expect("the system random source is unavailable");
        Self(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
    }
}

#[derive(Serialize)]
struct Sealed<'a, T: Serialize> {
    k: &'a str,
    d: &'a T,
}

/// `emit_to`, with the key sealed into the payload.
pub fn emit_to<R: Runtime, T: Serialize>(
    app: &AppHandle<R>,
    label: &str,
    event: &str,
    payload: &T,
) -> tauri::Result<()> {
    let key = app.state::<EventKey>();
    // A `Value` is `Clone`, which `emit_to` needs; the sealed struct is not.
    let sealed = serde_json::to_value(Sealed { k: &key.0, d: payload })
        .map_err(|error| tauri::Error::Anyhow(error.into()))?;
    app.emit_to(label, event, sealed)
}

/// `emit_to` for every editor window (main, and each tab moved to its own).
pub fn emit_to_editors<R: Runtime, T: Serialize>(app: &AppHandle<R>, event: &str, payload: &T) {
    for label in app.webview_windows().into_keys() {
        if crate::settings::is_editor_window(&label) {
            let _ = emit_to(app, &label, event, payload);
        }
    }
}

/// Whether a window may hold the key: the editors and the detached panels, all
/// of which load the app's own pages. Never an assistant window.
pub(crate) fn may_hold_key(label: &str) -> bool {
    crate::settings::is_editor_window(label) || label.starts_with("panel-")
}

/// Only the app's own windows get the key.
#[tauri::command]
pub fn abs_event_key(window: Window, key: State<'_, EventKey>) -> Result<String, String> {
    if may_hold_key(window.label()) {
        Ok(key.0.clone())
    } else {
        Err("this window does not take shell events".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_apps_own_windows_hold_the_key() {
        for label in ["main", "editor-ab12", "panel-properties"] {
            assert!(may_hold_key(label), "{label}");
        }
        for label in ["assistant-claude", "splash", "growth-browser", "other", ""] {
            assert!(!may_hold_key(label), "{label}");
        }
    }

    #[test]
    fn the_key_is_64_hex_digits_and_not_repeated() {
        let (a, b) = (EventKey::generate(), EventKey::generate());
        assert_eq!(a.0.len(), 64);
        assert!(a.0.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(a.0, b.0);
    }
}
