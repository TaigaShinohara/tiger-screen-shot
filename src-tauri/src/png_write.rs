//! Writing an exported PNG to disk, for the MCP export and the Export dialog.
//!
//! Both arrive as base64 over IPC, so the bytes are checked here and not taken
//! on trust: they must be a PNG (signature, IHDR first, IEND last) under a size
//! cap, and the file is written through a temporary name and renamed over the
//! target. A link (or anything but a plain file) already at the target is
//! refused, and the rename never follows one.
//! Where it may land is the caller's decision (`in_picked_scope`): only a
//! folder the user chose in the native dialog, or the app's own default one.

use std::io::Write;
use std::path::{Path, PathBuf};

use base64::Engine;
use tauri::{AppHandle, Runtime};
use tauri_plugin_fs::FsExt;

/// Larger than any board the editor exports (a 4K board is a few MB).
pub const MAX_PNG_BYTES: usize = 64 * 1024 * 1024;

const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
const IEND: [u8; 12] = [0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xae, 0x42, 0x60, 0x82];

/// The bytes of a base64 PNG, or why they are not one.
pub fn decode_png(data_base64: &str) -> Result<Vec<u8>, String> {
    // Refused before decoding, so a huge string costs nothing.
    if data_base64.len() > MAX_PNG_BYTES / 3 * 4 + 8 {
        return Err(too_large());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("the image data was not valid base64: {e}"))?;
    if bytes.len() > MAX_PNG_BYTES {
        return Err(too_large());
    }
    let is_png = bytes.len() >= 8 + 25 + 12
        && bytes[..8] == SIGNATURE
        && bytes[8..12] == [0, 0, 0, 13]
        && &bytes[12..16] == b"IHDR"
        && bytes[bytes.len() - 12..] == IEND;
    if is_png {
        Ok(bytes)
    } else {
        Err("the image data was not a PNG".to_string())
    }
}

fn too_large() -> String {
    format!("the image is larger than {} MB", MAX_PNG_BYTES / 1024 / 1024)
}

/// Whether `dir` is inside a folder the user picked in the export dialog
/// (`abs_pick_export_path` adds each pick to the fs scope).
pub fn in_picked_scope<R: Runtime>(app: &AppHandle<R>, dir: &Path) -> bool {
    app.try_fs_scope().is_some_and(|scope| scope.is_allowed(dir))
}

/// A bare file stem: no separators or traversal, no Windows-reserved characters.
pub fn png_stem(file_name: &str) -> String {
    let base = file_name.rsplit(['/', '\\']).next().unwrap_or_default();
    // `is_char_boundary` is not optional: slicing 4 bytes off the end of a name
    // like "Écran.png" would land mid-codepoint and panic, and the release
    // profile aborts on panic, so one artboard named in a non-ASCII language
    // would take the whole app down.
    let base = match base.len().checked_sub(4) {
        Some(cut) if base.is_char_boundary(cut) && base[cut..].eq_ignore_ascii_case(".png") => &base[..cut],
        _ => base,
    };
    let stem = base.replace([':', '*', '?', '"', '<', '>', '|'], "_");
    let stem = stem.trim_matches(|c: char| c == '.' || c.is_whitespace() || c.is_control());
    if stem.is_empty() {
        "artboard".to_string()
    } else {
        stem.to_string()
    }
}

/// Writes `<dir>/<stem>.png` and returns the path. `own_leaf` says the last
/// folder of `dir` is one the app makes (the default export folder, or a
/// language subfolder): it must not already be a link, or a link would carry
/// every export somewhere else. A folder the user picked may be a link.
pub fn write_png(dir: &Path, own_leaf: bool, file_name: &str, data_base64: &str) -> Result<String, String> {
    let bytes = decode_png(data_base64)?;
    if own_leaf && std::fs::symlink_metadata(dir).is_ok_and(|meta| meta.file_type().is_symlink()) {
        return Err(format!("{} is a link, so nothing is exported into it", dir.display()));
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    let path = dir.join(format!("{}.png", png_stem(file_name)));
    if std::fs::symlink_metadata(&path).is_ok_and(|meta| !meta.file_type().is_file()) {
        return Err(format!("{} is not a plain file, so it is not overwritten", path.display()));
    }
    let temporary = dir.join(format!(".{}.tmp-{}", png_stem(file_name), random_suffix()));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .and_then(|mut file| file.write_all(&bytes).and_then(|()| file.sync_all()))
        .and_then(|()| std::fs::rename(&temporary, &path));
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("could not write {}: {error}", path.display()));
    }
    Ok(path.to_string_lossy().into_owned())
}

fn random_suffix() -> String {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("the system random source is unavailable");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The app's own export folder, used when a caller names none.
pub fn default_export_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .download_dir()
        .map(|dir| dir.join("Open Screenshot Generator"))
        .map_err(|e| format!("could not find your Downloads folder: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png() -> Vec<u8> {
        let mut bytes = SIGNATURE.to_vec();
        bytes.extend([0, 0, 0, 13]);
        bytes.extend(b"IHDR");
        bytes.extend([0u8; 13 + 4]);
        bytes.extend(IEND);
        bytes
    }

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("osg-png-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_png_passes_and_anything_else_is_refused() {
        assert_eq!(decode_png(&b64(&png())).unwrap(), png());
        assert!(decode_png(&b64(b"#!/bin/sh\necho hi\n")).unwrap_err().contains("not a PNG"));
        assert!(decode_png("not base64!!").unwrap_err().contains("base64"));
        let mut truncated = png();
        truncated.truncate(truncated.len() - 1);
        assert!(decode_png(&b64(&truncated)).is_err());
        let mut no_header = png();
        no_header[12] = b'X';
        assert!(decode_png(&b64(&no_header)).is_err());
    }

    #[test]
    fn a_huge_payload_is_refused_before_it_is_decoded() {
        let huge = "A".repeat(MAX_PNG_BYTES / 3 * 4 + 100);
        assert!(decode_png(&huge).unwrap_err().contains("larger than"));
    }

    #[test]
    fn the_stem_keeps_to_a_bare_name() {
        assert_eq!(png_stem("../../etc/passwd"), "passwd");
        assert_eq!(png_stem("a\\b\\shot.PNG"), "shot");
        assert_eq!(png_stem("Écran.png"), "Écran");
        assert_eq!(png_stem("..png"), "artboard");
        assert_eq!(png_stem("   "), "artboard");
        assert_eq!(png_stem("a:b*c.png"), "a_b_c");
    }

    #[test]
    fn it_writes_the_file_and_replaces_an_earlier_one() {
        let dir = scratch("write");
        let first = write_png(&dir, false, "shot.png", &b64(&png())).unwrap();
        assert_eq!(std::fs::read(&first).unwrap(), png());
        write_png(&dir, false, "shot", &b64(&png())).unwrap();
        let names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names.len(), 1, "no temporary file is left behind: {names:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_but_a_png_reaches_the_disk() {
        let dir = scratch("reject");
        assert!(write_png(&dir, false, "x", &b64(b"hello")).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_the_target_is_refused_and_never_followed() {
        let dir = scratch("link-target");
        let victim = dir.join("victim.txt");
        std::fs::write(&victim, "keep me").unwrap();
        std::os::unix::fs::symlink(&victim, dir.join("shot.png")).unwrap();
        assert!(write_png(&dir, false, "shot", &b64(&png())).unwrap_err().contains("not a plain file"));
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep me");
        assert!(std::fs::symlink_metadata(dir.join("shot.png")).unwrap().file_type().is_symlink());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_where_the_app_makes_the_folder_is_refused() {
        let dir = scratch("link-dir");
        let elsewhere = scratch("link-dir-elsewhere");
        let link = dir.join("de-DE");
        std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
        assert!(write_png(&link, true, "shot", &b64(&png())).unwrap_err().contains("is a link"));
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
        // A folder the user picked may itself be a link.
        assert!(write_png(&link, false, "shot", &b64(&png())).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn a_folder_in_the_way_of_the_file_is_not_overwritten() {
        let dir = scratch("dir-target");
        std::fs::create_dir(dir.join("shot.png")).unwrap();
        assert!(write_png(&dir, false, "shot", &b64(&png())).unwrap_err().contains("not a plain file"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
