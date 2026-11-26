use serde_json::json;

use super::*;

#[test]
fn an_old_key_takes_its_new_name_at_any_depth() {
    let mut saved = json!({
        "windows": [{ "tabs": [{ "view": { "open_card": { "slug": "Cards/Kura" } } }] }]
    });
    rename_keys(&mut saved, SAVED_WINDOWS_KEYS);
    assert_eq!(
        saved,
        json!({ "windows": [{ "tabs": [{ "view": { "open_element": { "slug": "Cards/Kura" } } }] }] })
    );
}

#[test]
fn the_new_key_wins_over_the_old_one() {
    let mut record = json!([{ "card": { "device": 1, "inode": 2 }, "element": { "device": 3, "inode": 4 } }]);
    rename_keys(&mut record, KEPT_DOWNLOAD_KEYS);
    assert_eq!(record, json!([{ "element": { "device": 3, "inode": 4 } }]));
}

#[test]
fn values_and_other_keys_stay_as_they_are() {
    let mut record = json!({ "slug": "card", "title": "open_card", "list": ["card"] });
    let before = record.clone();
    rename_keys(&mut record, KEPT_DOWNLOAD_KEYS);
    rename_keys(&mut record, SAVED_WINDOWS_KEYS);
    assert_eq!(record, before);
}

#[test]
fn renaming_twice_changes_nothing_more() {
    let mut once = json!({ "open_card": null });
    rename_keys(&mut once, SAVED_WINDOWS_KEYS);
    let mut twice = once.clone();
    rename_keys(&mut twice, SAVED_WINDOWS_KEYS);
    assert_eq!(once, twice);
}
