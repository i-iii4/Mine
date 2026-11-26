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

/// ЭН5.3: a request of protocol 1 reads as the same request of protocol 2,
/// and an answer goes back to protocol 1 with the same names it always had.
#[test]
fn protocol_1_and_2_differ_only_by_names() {
    let mut old = json!({
        "action": "save_block", "save_protocol": 1, "block_type": "link", "title": "A",
        "receipt": { "block_type": "link" }, "channels": [{ "tag": "Art", "block_count": 2 }]
    });
    let original = old.clone();
    save_protocol_1_to_2(&mut old);
    assert_eq!(
        old,
        json!({
            "action": "save_element", "save_protocol": 2, "frontmatter_type": "link", "title": "A",
            "receipt": { "frontmatter_type": "link" }, "channels": [{ "tag": "Art", "element_count": 2 }]
        })
    );
    save_protocol_2_to_1(&mut old);
    assert_eq!(old, original);
}

#[test]
fn a_value_already_in_protocol_2_stays() {
    let mut new = json!({ "action": "save_element", "frontmatter_type": "image", "slug": "block_type" });
    let before = new.clone();
    save_protocol_1_to_2(&mut new);
    assert_eq!(new, before);
    assert_eq!(save_action_of_protocol_2("save_block"), "save_element");
    assert_eq!(save_action_of_protocol_2("list_channels"), "list_channels");
}
