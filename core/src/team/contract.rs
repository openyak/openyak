//! One example of the team state, shared with the desktop's type check
//! (app/test/teamContract.test.ts). It fails here when Core renames, drops or
//! adds a field, and there when the TypeScript types no longer describe it.
//! After an intended change: UPDATE_CONTRACT=1 cargo test contract
use super::*;

#[test]
fn the_desktop_contract_is_current() {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../app/test/fixtures/team-contract.json");
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let mut state = saved["snapshot"].clone();
    // Never sent to the desktop.
    for attempt in state["attempts"].as_array_mut().unwrap() {
        attempt["instruction"] = json!("");
    }
    let team: Team = serde_json::from_value(state).unwrap();
    assert_eq!(team.unknown_word(), None);
    let words: serde_json::Map<_, _> = WORDS
        .iter()
        .map(|(name, words)| ((*name).to_owned(), json!(words)))
        .collect();
    let current = json!({
        "snapshot": desktop_view(&team, &["codex".into()]).unwrap(),
        "words": words,
    });
    if std::env::var_os("UPDATE_CONTRACT").is_some() {
        let text = serde_json::to_string_pretty(&current).unwrap();
        std::fs::write(&path, text + "\n").unwrap();
        return;
    }
    assert_eq!(current, saved, "run UPDATE_CONTRACT=1 cargo test contract");
}
