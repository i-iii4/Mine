//! The clipper's save protocol 2 beside protocol 1 (SPEC_ELEMENT_NAMING.md,
//! ЭН5.3): the journal of a Save made before part Ч4 still recognises the
//! same Save after it.

use super::*;
use mine_lib::domain::vault::VaultWriteLayout;
use tempfile::TempDir;

/// A space with the standard layout.
fn space() -> (TempDir, VaultLayout) {
    let tmp = TempDir::new().unwrap();
    let layout = VaultWriteLayout::standard();
    let vault = VaultLayout::with_derived_root(tmp.path().join("space"), tmp.path().join("derived"))
        .with_write_layout(layout.clone());
    for folder in [&layout.elements, &layout.collections, &layout.media] {
        std::fs::create_dir_all(vault.root().join(folder)).unwrap();
    }
    (tmp, vault)
}

fn link(id: &str, title: &str) -> serde_json::Value {
    serde_json::json!({
        "operation_id": id, "frontmatter_type": "link", "title": title,
        "url": "https://example.com/journal", "body": "", "tags": [], "saved_at": "2026-11-26T10:00:00",
    })
}

/// A receipt whose fingerprint a helper before part Ч4 made over the names
/// of protocol 1 answers the same Save after the update, and still refuses
/// another clip under its operation id. Before, the new fingerprint of the
/// same request differed and the Save that lost its answer was refused as a
/// reuse of its id.
#[test]
fn a_receipt_fingerprinted_in_protocol_1_names_answers_the_same_save() {
    let (_tmp, vault) = space();
    let request = link("before-the-update", "Journal");
    let first = save_element_response(&vault, request.clone());
    assert_eq!(first["outcome"], "committed", "{first}");

    let binding = save_operations::binding_id(&vault).unwrap();
    let store = operation_store(&vault).unwrap();
    {
        let locked = store.lock(&binding).unwrap();
        let mut record = locked.load("before-the-update").unwrap().unwrap();
        let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
        let mut earlier = capture_identity(&p, &binding);
        mine_core::legacy_names::save_protocol_2_to_1(&mut earlier);
        record.fingerprint = mine_core::save::request_fingerprint(&earlier);
        assert_ne!(record.fingerprint, fingerprint_capture(&p, &binding));
        locked.store(&record).unwrap();
    }

    let again = save_element_response(&vault, request);
    assert_eq!(again["outcome"], "committed", "{again}");
    assert_eq!(again["slug"], first["slug"], "{again}");
    let other = save_element_response(&vault, link("before-the-update", "Another clip"));
    assert_eq!(other["code"], "operation_conflict", "{other}");
}

/// An answer goes out in the names of its request's protocol: a receipt kept
/// with the names of protocol 1 reaches a sender of protocol 2 in the new
/// names, and an answer of this build reaches a sender of protocol 1 in the
/// old ones.
#[test]
fn an_answer_takes_the_names_of_its_request() {
    let mut kept = serde_json::json!({ "ok": true, "slug": "Notes/A", "frontmatter_type": "link" });
    mine_core::legacy_names::save_protocol_2_to_1(&mut kept);
    set_current_save_protocol(mine_lib::runtime_protocol::SAVE_PROTOCOL);
    let new: serde_json::Value = serde_json::from_str(&serialize_response(&kept)).unwrap();
    assert_eq!(new, serde_json::json!({ "ok": true, "slug": "Notes/A", "frontmatter_type": "link" }));
    set_current_save_protocol(mine_lib::runtime_protocol::BASE_SAVE_PROTOCOL);
    let old: serde_json::Value = serde_json::from_str(&serialize_response(&new)).unwrap();
    assert_eq!(old, kept);
    set_current_save_protocol(mine_lib::runtime_protocol::SAVE_PROTOCOL);
}
