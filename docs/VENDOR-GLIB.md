# Keeping `src-tauri/vendor/glib` current

`src-tauri/vendor/glib` is glib 0.18.5 with a two-line safety backport
(RUSTSEC-2024-0429). `[patch.crates-io]` in [src-tauri/Cargo.toml](../src-tauri/Cargo.toml)
points every `glib` dependency at it. What the patch is and why it exists is
in [SECURITY-BACKPORT.md](../src-tauri/vendor/glib/SECURITY-BACKPORT.md).

## What watches it, and what does not

| Check | Sees the vendored copy? |
| --- | --- |
| `cargo audit` (weekly, [audit.yml](../.github/workflows/audit.yml)) | **No.** A path dependency has no registry source in `Cargo.lock`, so advisories filed against `glib` are not matched. The audit does cover every other crate. |
| Dependabot (cargo) | **No.** `glib` and `glib-sys` are ignored in [dependabot.yml](../.github/dependabot.yml), because a version bump would be silently overridden by the path patch. |
| [glib-regression.yml](../.github/workflows/glib-regression.yml) | Yes, for the one bug it was written for. It runs when the vendored files change. |

So nothing tells us when upstream ships something new. This page is the
reminder.

## Review, every quarter and whenever `cargo audit` reports a new advisory on a `gtk-rs` crate

1. Look at what Tauri's Linux stack needs now:
   `cargo tree --manifest-path src-tauri/Cargo.toml -i glib --target x86_64-unknown-linux-gnu`.
   If it no longer asks for glib 0.18, the patch has no job left.
2. Search <https://rustsec.org/packages/glib.html> and the
   [gtk-rs-core releases](https://github.com/gtk-rs/gtk-rs-core/releases) for
   anything after 0.18.5 that touches 0.18, or for advisories newer than
   RUSTSEC-2024-0429.
3. Check whether `wry` / `tao` / `tauri` have moved to GTK 4 or to glib 0.20 or
   later (their changelogs, and `cargo update --dry-run`). When they have,
   delete `vendor/glib`, the `[patch.crates-io]` entry, and the regression
   workflow, then run `cargo check` and the desktop build on Linux.
4. If a new fix exists for 0.18 only, port it into the vendored copy, add a
   regression test next to `tests/regressions/glib-variant/`, and record it in
   SECURITY-BACKPORT.md.
5. Write the date and outcome below, even when nothing changed.

## Review log

| Date | Result |
| --- | --- |
| 2026-12-06 | Page created. Vendored copy still 0.18.5 plus the one backport. No review of upstream done yet: the first one is due by 2027-03-06. |
