//! The old names of an element in data an earlier Mine wrote
//! (SPEC_ELEMENT_NAMING.md, ЭН5 and ЭН6).
//!
//! An element was called `card` and `block` in the code until 25.11.2026, and
//! files written before then carry those words. The rule is one: the new name
//! is written, the old one is read. This module is the only Rust code that
//! names the old words; code elsewhere reads them through these constants and
//! functions. The readers stay for good (ЭН6.2): a space that nobody opened for
//! years still holds what its last Mine wrote.

use serde_json::Value;

/// `windows.json`, the saved windows and tabs of the app: a tab saved before
/// 25.11.2026 names its open element `open_card` (ЭН5, «Открытый элемент
/// вкладки»).
pub const SAVED_WINDOWS_KEYS: &[(&str, &str)] = &[("open_card", "open_element")];

/// `source-videos/kept.json` of a space's derived store: a kept download
/// written before 25.11.2026 names the file key of its element `card` (ЭН5,
/// the rule for every file on disk).
pub const KEPT_DOWNLOAD_KEYS: &[(&str, &str)] = &[("card", "element")];

/// The marker of the first saved element in a space's derived store, as
/// written before 25.11.2026 (ЭН5, «Пометка первого элемента»). Its presence
/// alone means the sentence about the first element was shown.
pub const LEGACY_FIRST_ELEMENT_MARKER: &str = "first-card.json";

/// `source` of an element a merge wrote before 25.11.2026, in the `.md` file
/// itself (ЭН5, the rule for every file on disk). The preview of a merged
/// element is planned from every part of its body, whichever name it carries.
pub const LEGACY_ELEMENT_MERGE_SOURCE: &str = "card-merge";

/// The content of `space-onboarding.json` written before 25.11.2026 (ЭН5,
/// «Пометка онбординга»). The onboarding reads only whether the file is
/// there, so the old content needs no reader; the text is kept for the test
/// that proves it.
pub const LEGACY_ONBOARDING_RECORD: &str = r#"{"had_cards":true}"#;

/// Give every object of `value` the new name of a key it holds under an old
/// name of `renames`, `(old, new)`. An object that already has the new key
/// keeps it and drops the old one: the new name wins, as it does when a file
/// holds both.
pub fn rename_keys(value: &mut Value, renames: &[(&str, &str)]) {
    match value {
        Value::Object(map) => {
            for (old, new) in renames {
                if let Some(old_value) = map.remove(*old) {
                    map.entry((*new).to_owned()).or_insert(old_value);
                }
            }
            for child in map.values_mut() {
                rename_keys(child, renames);
            }
        }
        Value::Array(items) => {
            for item in items {
                rename_keys(item, renames);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests;
