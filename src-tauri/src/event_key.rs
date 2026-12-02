//! A key that proves an event came from the shell and not from a page.
//!
//! The hidden assistant windows load third-party sites (claude.ai, chatgpt.com
//! and so on) and must be able to `emit`, so any page in them can fire any event
//! name at the editor. Events that carry an instruction (the update state, a
//! tab command) are therefore sent as `{ k, d }`, where `k` is this key. Only
//! the editor windows can ask for it, through `abs_event_key`, so a page that
//! forges the event name cannot forge the key.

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

/// Only an editor window (main, or a tab moved to its own window) gets the key.
#[tauri::command]
pub fn abs_event_key(window: Window, key: State<'_, EventKey>) -> Result<String, String> {
    if crate::settings::is_editor_window(window.label()) {
        Ok(key.0.clone())
    } else {
        Err("this window does not take shell events".to_string())
    }
}
