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
}

/// ЭН6.3, item 2: after part Ч8 a request of protocol 1 is known as one, to
/// be refused; a request that names protocol 2, or none, is not.
#[test]
fn a_request_of_protocol_1_is_known_as_one() {
    assert!(speaks_save_protocol_1("save_block", &json!({})));
    assert!(speaks_save_protocol_1("save_block", &json!({ "save_protocol": 2 })));
    assert!(speaks_save_protocol_1("get_save_operation", &json!({ "save_protocol": 1 })));
    assert!(!speaks_save_protocol_1("save_element", &json!({ "save_protocol": 2 })));
    assert!(!speaks_save_protocol_1("get_status", &json!({})));
    assert!(!speaks_save_protocol_1("get_status", &json!({ "save_protocol": "1" })));
}

/// ЭН5.1, ЭН6.2, ЭН6.3: a layout written before part Ч5 names the folder of
/// elements by the old key only, and reads as the same layout; a layout
/// written before part Ч8 with both keys reads too; a new layout is written
/// with `elements` only; both keys that differ (an edit by hand) read as
/// `elements`.
#[test]
fn the_layout_reads_the_old_key_and_writes_only_the_new_one() {
    let earlier: VaultWriteLayout =
        serde_json::from_value(json!({ "cards": "Cards", "media": "Media", "collections": "Collections" })).unwrap();
    assert_eq!(earlier.elements, "Cards");
    assert_eq!(
        serde_json::to_value(&earlier).unwrap(),
        json!({ "elements": "Cards", "media": "Media", "collections": "Collections" })
    );
    let of_the_term: VaultWriteLayout = serde_json::from_value(
        json!({ "elements": "Elements", "cards": "Elements", "media": "Media", "collections": "Collections" }),
    )
    .unwrap();
    assert_eq!(of_the_term, VaultWriteLayout::standard());
    assert!(serde_json::to_value(&of_the_term).unwrap().get(LEGACY_LAYOUT_ELEMENTS_KEY).is_none());
    let by_hand: VaultWriteLayout =
        serde_json::from_value(json!({ "elements": "Elements", "cards": "Notes", "media": "", "collections": "" })).unwrap();
    assert_eq!(by_hand.elements, "Elements");
    let partial: VaultWriteLayout = serde_json::from_value(json!({ "media": "Media" })).unwrap();
    assert_eq!(partial, VaultWriteLayout { elements: String::new(), media: "Media".into(), collections: String::new() });
    let round: VaultWriteLayout = serde_json::from_value(serde_json::to_value(VaultWriteLayout::standard()).unwrap()).unwrap();
    assert_eq!(round, VaultWriteLayout::standard());
}

/// ЭН5.4, ЭН-Т22: a path kept from before the move names the element in
/// its new place; a space that did not move, a path whose file is still
/// there and a path outside the old folder stay as they are.
#[test]
fn a_kept_path_finds_the_moved_element() {
    let moved_space = VaultWriteLayout::standard();
    let present = |paths: &'static [&'static str]| move |path: &str| paths.contains(&path);
    assert_eq!(
        moved_element_path("Cards/Sub/Note.md", &moved_space, present(&["Elements/Sub/Note.md"])),
        Some("Elements/Sub/Note.md".to_string())
    );
    assert_eq!(moved_element_slug("Cards/Note", &moved_space, present(&["Elements/Note.md"])), Some("Elements/Note".into()));
    let not_moved = VaultWriteLayout { elements: LEGACY_ELEMENTS_DIR.into(), ..VaultWriteLayout::standard() };
    assert_eq!(moved_element_path("Cards/Note.md", &not_moved, present(&["Elements/Note.md"])), None);
    assert_eq!(moved_element_path("Cards/Note.md", &moved_space, present(&["Cards/Note.md", "Elements/Note.md"])), None);
    assert_eq!(moved_element_path("Cards/Note.md", &moved_space, present(&[])), None);
    assert_eq!(moved_element_path("Notes/Note.md", &moved_space, present(&["Elements/Note.md"])), None);
    assert_eq!(moved_element_path("Cardsx/Note.md", &moved_space, present(&["Elements/Note.md"])), None);
}
