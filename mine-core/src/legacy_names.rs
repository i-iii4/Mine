//! The old names of an element in data an earlier Mine wrote
//! (SPEC_ELEMENT_NAMING.md, ЭН5 and ЭН6).
//!
//! An element was called `card` and `block` in the code until 25.11.2026, and
//! files written before then carry those words. The rule is one: the new name
//! is written, the old one is read. This module is the only Rust code that
//! names the old words; code elsewhere reads them through these constants and
//! functions. The readers stay for good (ЭН6.2): a space that nobody opened for
//! years still holds what its last Mine wrote.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::domain::vault::VaultWriteLayout;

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

/// Whether the transition term of ЭН6.3 lasts: the things only earlier
/// versions need are kept while it is `true`. Part Ч8 ends the term by the
/// user's decision and removes them with this flag. Its reflection in
/// TypeScript is `TRANSITION_OPEN` of `extension/popup/lib/legacyNames.ts`,
/// whose test reads this line.
pub const TRANSITION_OPEN: bool = true;

/// The folder of elements an earlier Mine made in a space: the standard
/// layout until part Ч5 (SPEC_ELEMENT_NAMING.md, ЭН7). A space whose layout
/// still points at it moves to `DEFAULT_ELEMENTS_DIR` once (ЭН7.3, case А),
/// and while the transition term lasts a folder of this name that comes back
/// moves again (case В). The move reads it for good (ЭН6.2).
pub const LEGACY_ELEMENTS_DIR: &str = "Cards";

/// The key of the folder of elements in `.mine/layout.json` and in this
/// Mac's copy of it, as an earlier Mine and an earlier extension read and
/// write it (ЭН5.1).
pub const LEGACY_LAYOUT_ELEMENTS_KEY: &str = "cards";

/// `.mine/layout.json` as it is on disk (ЭН5.1). Reading takes `elements`,
/// and without it the old key; writing puts both with one value while the
/// transition term lasts: a Mine of another Mac and an extension in the
/// mode of a browser folder that came before part Ч5 read only the old key,
/// and without it would write new elements at the space root. Both keys are
/// there and differ only after an edit by hand; `elements` wins.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct StoredLayout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    elements: Option<String>,
    #[serde(default, rename = "cards", skip_serializing_if = "Option::is_none")]
    old_elements: Option<String>,
    #[serde(default)]
    media: String,
    #[serde(default)]
    collections: String,
}

impl StoredLayout {
    /// What is written for `layout`.
    #[must_use]
    pub fn of(layout: &VaultWriteLayout) -> Self {
        Self {
            elements: Some(layout.elements.clone()),
            old_elements: TRANSITION_OPEN.then(|| layout.elements.clone()),
            media: layout.media.clone(),
            collections: layout.collections.clone(),
        }
    }

    /// The layout this text means.
    #[must_use]
    pub fn layout(self) -> VaultWriteLayout {
        VaultWriteLayout {
            elements: self.elements.or(self.old_elements).unwrap_or_default(),
            media: self.media,
            collections: self.collections,
        }
    }
}

/// Where a saved path to an element is now, after the folder moved
/// (ЭН5.4): `path`, relative to the space, starts with the old folder, the
/// space's folder of elements is the new standard one, nothing is at `path`
/// and the file at the same place inside the new folder is there. Then that
/// path, otherwise `None`. It only looks; it writes nothing. Every place
/// that opens a path it kept uses it: a tab coming back, the outcome of a
/// Save in the journals of the helper and the extension, `mine restore`,
/// and a slug given to the CLI or MCP. Without it a Save that lost its
/// answer before the move would count itself unwritten after it and write a
/// duplicate.
#[must_use]
pub fn moved_element_path(path: &str, layout: &VaultWriteLayout, exists: impl Fn(&str) -> bool) -> Option<String> {
    let rest = path.strip_prefix(LEGACY_ELEMENTS_DIR)?.strip_prefix('/')?;
    if rest.is_empty() || layout.elements != crate::domain::vault::DEFAULT_ELEMENTS_DIR || exists(path) {
        return None;
    }
    let moved = format!("{}/{rest}", crate::domain::vault::DEFAULT_ELEMENTS_DIR);
    exists(&moved).then_some(moved)
}

/// [`moved_element_path`] for the slug of an element, a path without `.md`.
#[must_use]
pub fn moved_element_slug(slug: &str, layout: &VaultWriteLayout, exists: impl Fn(&str) -> bool) -> Option<String> {
    let moved = moved_element_path(&format!("{slug}.md"), layout, exists)?;
    moved.strip_suffix(".md").map(str::to_owned)
}

/// The clipper save protocol whose requests and answers carry the old names
/// (ЭН5.3). The helper still accepts it from an extension the browser has not
/// reloaded, and an extension chooses it with a helper that declares no
/// other (ЭН6.3, item 2).
pub const SAVE_PROTOCOL_1: u32 = 1;

/// The protocol of the new names, which replaced protocol 1:
/// `SAVE_PROTOCOL` of the helper (src-tauri/src/runtime_protocol.rs).
pub const SAVE_PROTOCOL_2: u32 = 2;

/// The action of a Save in protocol 1, by the action of protocol 2 (ЭН5.3).
pub const SAVE_PROTOCOL_1_ACTIONS: &[(&str, &str)] = &[("save_block", "save_element")];

/// The fields of protocol 1, by the field of protocol 2 that replaces each
/// (ЭН5.3): the type of a capture in a Save request, its journal and its
/// answer, and the count of a collection in the answer of a collection list.
/// A record of the helper's Save journal written before part Ч4 holds them
/// too: its fingerprint was made over a request with `block_type`.
pub const SAVE_PROTOCOL_1_KEYS: &[(&str, &str)] =
    &[("block_type", "frontmatter_type"), ("block_count", "element_count")];

/// The action of protocol 2 for `action`: a protocol 1 action gets its new
/// name, any other stays.
#[must_use]
pub fn save_action_of_protocol_2(action: &str) -> &str {
    SAVE_PROTOCOL_1_ACTIONS
        .iter()
        .find(|(old, _)| *old == action)
        .map_or(action, |(_, new)| new)
}

/// A request, journal record or answer of protocol 1 in the names of
/// protocol 2: each field of [`SAVE_PROTOCOL_1_KEYS`] at any depth, an
/// `action` of [`SAVE_PROTOCOL_1_ACTIONS`] and a `save_protocol` of 1. A
/// value already in protocol 2 stays as it is. The same rule as
/// `fromSaveProtocol1` of `extension/popup/lib/legacyNames.ts`.
pub fn save_protocol_1_to_2(value: &mut Value) {
    rename_keys(value, SAVE_PROTOCOL_1_KEYS);
    rename_top(value, SAVE_PROTOCOL_1_ACTIONS.iter().map(|(old, new)| (*old, *new)), (SAVE_PROTOCOL_1, SAVE_PROTOCOL_2));
}

/// An answer or request of protocol 2 in the names of protocol 1, for a
/// sender that speaks protocol 1, and for the fingerprint of a journal
/// record written before part Ч4.
pub fn save_protocol_2_to_1(value: &mut Value) {
    let reversed: Vec<(&str, &str)> = SAVE_PROTOCOL_1_KEYS.iter().map(|(old, new)| (*new, *old)).collect();
    rename_keys(value, &reversed);
    rename_top(value, SAVE_PROTOCOL_1_ACTIONS.iter().map(|(old, new)| (*new, *old)), (SAVE_PROTOCOL_2, SAVE_PROTOCOL_1));
}

/// The fields of the top object of `value` that name its protocol: the
/// `action` renamed by `(from, to)` and `save_protocol` from `protocols.0`
/// to `protocols.1`.
fn rename_top<'a>(value: &mut Value, renames: impl Iterator<Item = (&'a str, &'a str)>, protocols: (u32, u32)) {
    let Value::Object(map) = value else { return };
    if map.get("save_protocol").and_then(Value::as_u64) == Some(u64::from(protocols.0)) {
        map.insert("save_protocol".to_owned(), Value::from(protocols.1));
    }
    let Some(Value::String(action)) = map.get_mut("action") else { return };
    for (from, to) in renames {
        if action == from {
            to.clone_into(action);
            return;
        }
    }
}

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
