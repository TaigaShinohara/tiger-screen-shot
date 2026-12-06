//! Secrets in the operating system's keychain.
//!
//! Store keys, API keys, sign-in tokens and the like used to sit in the
//! webview's localStorage, readable by anything that could read the profile
//! folder. The desktop app now keeps them in the macOS Keychain, the Windows
//! Credential Manager or the Secret Service, through the `keyring` crate, and
//! the page only ever asks for a value by name (src/lib/secretStore.ts).
//!
//! Only an editor window may ask. The hidden assistant windows load third-party
//! sites, and a page there must not be able to read a store key.
//!
//! A Windows credential holds at most 2560 bytes, which is less than a Google
//! Play service-account file. A value too long for one item is therefore cut
//! into pieces: the pieces go first and the item named `name` is written last,
//! so a half-finished write leaves the old value readable, not a torn one.

use tauri::Window;

/// The keychain service every item here lives under.
const SERVICE: &str = "com.dotnetdreamer.openscreenshotgenerator.secrets";
/// How many characters go into one keychain item. Windows stores UTF-16, so
/// 1000 characters stay under its 2560 byte limit with room to spare.
const CHUNK_CHARS: usize = 1000;
/// A value kept whole starts with this, so no value can be mistaken for a header.
const WHOLE: &str = "v:";
/// The header of a value kept in pieces: `c:<count>`.
const PIECES: &str = "c:";
/// What names may be made of. The page picks them, so they are held to a plain set.
const MAX_NAME: usize = 80;

/// What a keychain has to do. A trait so the piece handling is tested without a real keychain.
trait Backend {
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

struct Keychain;

impl Keychain {
    fn entry(key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, key).map_err(|error| error.to_string())
    }
}

impl Backend for Keychain {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        match Self::entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        Self::entry(key)?.set_password(value).map_err(|error| error.to_string())
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

fn piece_key(name: &str, index: usize) -> String {
    format!("{name}#{index}")
}

fn split(value: &str) -> Vec<String> {
    let chars: Vec<char> = value.chars().collect();
    chars.chunks(CHUNK_CHARS).map(|part| part.iter().collect()).collect()
}

fn piece_count(header: &str) -> Option<usize> {
    header.strip_prefix(PIECES)?.parse().ok()
}

fn read<B: Backend>(backend: &B, name: &str) -> Result<Option<String>, String> {
    let Some(stored) = backend.get(name)? else { return Ok(None) };
    if let Some(whole) = stored.strip_prefix(WHOLE) {
        return Ok(Some(whole.to_string()));
    }
    let count = piece_count(&stored).ok_or_else(|| "the stored value is not in a known format".to_string())?;
    let mut joined = String::new();
    for index in 0..count {
        let piece = backend
            .get(&piece_key(name, index))?
            .ok_or_else(|| "a piece of the stored value is missing".to_string())?;
        joined.push_str(&piece);
    }
    Ok(Some(joined))
}

fn write<B: Backend>(backend: &B, name: &str, value: &str) -> Result<(), String> {
    // How many pieces the old value had, to clear the ones the new value does not reuse.
    let old_count = backend
        .get(name)?
        .and_then(|stored| piece_count(&stored))
        .unwrap_or(0);

    let new_count = if value.chars().count() <= CHUNK_CHARS {
        backend.set(name, &format!("{WHOLE}{value}"))?;
        0
    } else {
        let pieces = split(value);
        for (index, piece) in pieces.iter().enumerate() {
            backend.set(&piece_key(name, index), piece)?;
        }
        backend.set(name, &format!("{PIECES}{}", pieces.len()))?;
        pieces.len()
    };

    for index in new_count..old_count {
        backend.delete(&piece_key(name, index))?;
    }
    Ok(())
}

fn remove<B: Backend>(backend: &B, name: &str) -> Result<(), String> {
    let count = backend
        .get(name)?
        .and_then(|stored| piece_count(&stored))
        .unwrap_or(0);
    // The header goes first: after that the value reads as absent, whatever happens to the pieces.
    backend.delete(name)?;
    for index in 0..count {
        backend.delete(&piece_key(name, index))?;
    }
    Ok(())
}

fn check(window: &Window, name: &str) -> Result<(), String> {
    if !crate::settings::is_editor_window(window.label()) {
        return Err("this window cannot use the keychain".to_string());
    }
    let allowed = !name.is_empty()
        && name.len() <= MAX_NAME
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-' | '_'));
    if allowed {
        Ok(())
    } else {
        Err("the secret name is not valid".to_string())
    }
}

/// A keychain call can wait on a permission prompt, so it never runs on the thread that draws the UI.
async fn blocking<T: Send + 'static>(job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn abs_secret_get(window: Window, name: String) -> Result<Option<String>, String> {
    check(&window, &name)?;
    blocking(move || read(&Keychain, &name)).await
}

#[tauri::command]
pub async fn abs_secret_set(window: Window, name: String, value: String) -> Result<(), String> {
    check(&window, &name)?;
    blocking(move || write(&Keychain, &name, &value)).await
}

#[tauri::command]
pub async fn abs_secret_delete(window: Window, name: String) -> Result<(), String> {
    check(&window, &name)?;
    blocking(move || remove(&Keychain, &name)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Memory(RefCell<HashMap<String, String>>);

    impl Backend for Memory {
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            Ok(self.0.borrow().get(key).cloned())
        }
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            self.0.borrow_mut().insert(key.to_string(), value.to_string());
            Ok(())
        }
        fn delete(&self, key: &str) -> Result<(), String> {
            self.0.borrow_mut().remove(key);
            Ok(())
        }
    }

    #[test]
    fn a_short_value_is_kept_whole() {
        let memory = Memory::default();
        write(&memory, "a", "hello").unwrap();
        assert_eq!(read(&memory, "a").unwrap().as_deref(), Some("hello"));
        assert_eq!(memory.0.borrow().len(), 1);
    }

    #[test]
    fn an_empty_value_and_a_missing_one_differ() {
        let memory = Memory::default();
        assert_eq!(read(&memory, "a").unwrap(), None);
        write(&memory, "a", "").unwrap();
        assert_eq!(read(&memory, "a").unwrap().as_deref(), Some(""));
    }

    #[test]
    fn a_long_value_is_cut_and_joined_again() {
        let memory = Memory::default();
        let value: String = "鍵abc".repeat(1200);
        write(&memory, "play", &value).unwrap();
        assert_eq!(read(&memory, "play").unwrap().as_deref(), Some(value.as_str()));
        assert!(memory.0.borrow().keys().any(|key| key == "play#1"));
        assert!(memory.0.borrow().values().all(|stored| stored.chars().count() <= CHUNK_CHARS + 2));
    }

    #[test]
    fn a_value_that_looks_like_a_header_is_still_a_value() {
        let memory = Memory::default();
        write(&memory, "a", "c:3").unwrap();
        assert_eq!(read(&memory, "a").unwrap().as_deref(), Some("c:3"));
    }

    #[test]
    fn a_shorter_value_clears_the_pieces_it_no_longer_uses() {
        let memory = Memory::default();
        write(&memory, "a", &"x".repeat(3500)).unwrap();
        write(&memory, "a", &"y".repeat(1500)).unwrap();
        assert_eq!(read(&memory, "a").unwrap().unwrap().len(), 1500);
        assert!(memory.0.borrow().get("a#2").is_none());
        write(&memory, "a", "short").unwrap();
        assert_eq!(memory.0.borrow().len(), 1);
    }

    #[test]
    fn removing_clears_the_header_and_every_piece() {
        let memory = Memory::default();
        write(&memory, "a", &"x".repeat(3500)).unwrap();
        remove(&memory, "a").unwrap();
        assert!(memory.0.borrow().is_empty());
        assert_eq!(read(&memory, "a").unwrap(), None);
    }

    #[test]
    fn a_missing_piece_is_an_error_not_a_short_value() {
        let memory = Memory::default();
        write(&memory, "a", &"x".repeat(3500)).unwrap();
        memory.0.borrow_mut().remove("a#1");
        assert!(read(&memory, "a").is_err());
    }

    /// Needs a real, unlocked keychain (and on macOS may show a permission prompt), so it is
    /// not part of the normal run: `cargo test -- --ignored the_real_keychain`.
    #[test]
    #[ignore]
    fn the_real_keychain_round_trips_a_long_value() {
        let name = "test-round-trip";
        let value: String = "鍵abc".repeat(1200);
        remove(&Keychain, name).unwrap();
        write(&Keychain, name, &value).unwrap();
        assert_eq!(read(&Keychain, name).unwrap().as_deref(), Some(value.as_str()));
        write(&Keychain, name, "short").unwrap();
        assert_eq!(read(&Keychain, name).unwrap().as_deref(), Some("short"));
        remove(&Keychain, name).unwrap();
        assert_eq!(read(&Keychain, name).unwrap(), None);
    }
}
