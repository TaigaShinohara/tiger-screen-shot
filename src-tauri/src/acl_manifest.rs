//! Keeps `generate_handler!` (lib.rs), the app manifest (build.rs) and the
//! capability files in step. A command missing from the manifest is not
//! callable by anyone once a manifest exists; one granted to the wrong kind of
//! window is the hole the manifest is there to close.

use std::collections::BTreeSet;

const LIB: &str = include_str!("lib.rs");
const BUILD: &str = include_str!("../build.rs");
const DEFAULT: &str = include_str!("../capabilities/default.json");
const PANELS: &str = include_str!("../capabilities/panels.json");
const ASSISTANT: &str = include_str!("../capabilities/assistant.json");

fn quoted_commands(text: &str) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    let mut rest = text;
    while let Some(at) = rest.find("abs_") {
        let tail = &rest[at..];
        let end = tail.find(|c: char| !(c.is_ascii_lowercase() || c == '_')).unwrap_or(tail.len());
        found.insert(tail[..end].to_string());
        rest = &tail[end..];
    }
    found
}

fn handler_commands() -> BTreeSet<String> {
    let start = LIB.find("generate_handler![").expect("the handler list");
    let list = &LIB[start..];
    quoted_commands(&list[..list.find(']').unwrap()])
}

fn manifest_commands() -> BTreeSet<String> {
    let start = BUILD.find("const COMMANDS").expect("the manifest list");
    let list = &BUILD[start..];
    quoted_commands(&list[..list.find("];").unwrap()])
}

fn granted(capability: &str) -> BTreeSet<String> {
    let json: serde_json::Value = serde_json::from_str(capability).expect("a capability file");
    json["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|permission| permission.as_str())
        .filter_map(|id| id.strip_prefix("allow-abs-"))
        .map(|name| format!("abs_{}", name.replace('-', "_")))
        .collect()
}

#[test]
fn every_command_is_listed_in_the_manifest() {
    assert_eq!(handler_commands(), manifest_commands(), "lib.rs generate_handler! and build.rs COMMANDS differ");
}

#[test]
fn the_editor_windows_hold_every_command_but_the_agents() {
    let mut expected = handler_commands();
    expected.remove("abs_web_agent_event");
    assert_eq!(granted(DEFAULT), expected);
}

#[test]
fn a_detached_panel_gets_the_key_and_nothing_else() {
    let expected: BTreeSet<String> = ["abs_event_key".to_string()].into();
    assert_eq!(granted(PANELS), expected);
}

#[test]
fn an_assistant_page_gets_its_report_command_and_no_events() {
    let expected: BTreeSet<String> = ["abs_web_agent_event".to_string()].into();
    assert_eq!(granted(ASSISTANT), expected);
    let json: serde_json::Value = serde_json::from_str(ASSISTANT).unwrap();
    let permissions = json["permissions"].as_array().unwrap();
    assert!(
        permissions.iter().all(|permission| !permission.as_str().is_some_and(|id| id.starts_with("core:"))),
        "a page on a third-party site must hold no core permission (emit would let it forge events)"
    );
}

#[test]
fn the_http_scope_names_hosts_and_never_every_host() {
    let json: serde_json::Value = serde_json::from_str(DEFAULT).unwrap();
    let http = json["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|permission| permission["identifier"] == "http:default")
        .expect("the http permission");
    let urls: Vec<&str> = http["allow"].as_array().unwrap().iter().map(|entry| entry["url"].as_str().unwrap()).collect();
    assert!(urls.len() > 10);
    for url in urls {
        let (scheme, rest) = url.split_once("://").expect(url);
        let host = rest.split(['/', ':']).next().unwrap();
        // `*.apple.com` is a family of one owner's hosts; a bare `*` or `*.com` is anyone's.
        assert!(host != "*" && host.trim_start_matches("*.").contains('.') || host == "localhost", "{url} is too broad");
        if scheme == "http" {
            assert!(host == "localhost" || host == "127.0.0.1", "plain http is for this machine only: {url}");
        }
    }
}
