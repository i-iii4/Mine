//! SPEC_COLLECTION_ORDER.md: the file on this Mac, on temporary spaces.

use std::os::unix::fs::PermissionsExt;

use super::*;
use crate::storage::{cloud_files, db, reconcile};

/// A space with a collections folder, its derived store beside it, and its
/// index.
struct Space {
    _dir: tempfile::TempDir,
    vault: VaultLayout,
    conn: Connection,
}

impl Space {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::with_derived_root(dir.path().join("space"), dir.path().join("derived"))
            .with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.root().join("Collections")).unwrap();
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        Self { _dir: dir, vault, conn }
    }

    fn page(&self, name: &str, text: &str) -> PathBuf {
        let path = self.vault.element_path(&format!("Collections/{name}"));
        std::fs::write(&path, text).unwrap();
        path
    }

    /// The pass the app runs, with this Mac's history of moved files.
    fn reconcile(&self) {
        reconcile::reconcile_runtime_vault_with_progress(&self.conn, &self.vault, &|_, _| {}).unwrap();
    }

    fn listed(&self) -> Vec<String> {
        index::list_channels(&self.conn).unwrap().into_iter().map(|channel| channel.tag).collect()
    }

    fn order_bytes(&self) -> Option<Vec<u8>> {
        std::fs::read(order_path(&self.vault)).ok()
    }

    fn order_names(&self) -> Vec<String> {
        rule::parse(&self.order_bytes().unwrap()).unwrap().names()
    }

    fn write_order(&self, text: &str) {
        std::fs::create_dir_all(self.vault.mine_dir()).unwrap();
        std::fs::write(order_path(&self.vault), text).unwrap();
    }
}

fn page_text(position: Option<i64>, saved_at: &str) -> String {
    match position {
        Some(position) => format!("---\ntype: channel\nposition: {position}\nsaved_at: {saved_at}\n---\n"),
        None => format!("---\ntype: channel\nsaved_at: {saved_at}\n---\n"),
    }
}

// ─── КП-Т11, КП-Т12: the move from `position` ───────────────────────────────

/// The user's space of 24.11.2026 as it was: 31 collection pages, each with
/// a distinct `saved_at` and a `position`, the positions with gaps and below
/// zero.
fn thirty_one_pages(space: &Space) -> Vec<(String, String)> {
    let mut pages = Vec::new();
    for number in 0..31_i64 {
        let name = format!("Collection {number:02}");
        // Gaps and repeats: the order is by position, then by name.
        let position = (number * 7) % 19 - 3;
        let text = format!(
            "---\ntype: channel\n# kept comment\ndescription: Number {number}\nposition: {position}\nsaved_at: 2026-0{}-1{}T0{}:00:00Z\naliases:\n  - Alias {number}\n---\n# Body {number}\n\nText that stays.\n",
            1 + number % 9,
            number % 10,
            number % 10,
        );
        space.page(&name, &text);
        pages.push((name, text));
    }
    pages
}

#[test]
fn the_move_from_position_keeps_the_order_and_changes_only_the_position_line() {
    let space = Space::new();
    let pages = thirty_one_pages(&space);
    space.reconcile();
    let before = space.listed();
    assert_eq!(before.len(), 31);

    let first = migrate_file(&space.conn, &space.vault).unwrap();
    assert!(first.file_written && !first.file_refused);
    assert_eq!(space.order_names(), before);
    let written = rule::parse(&space.order_bytes().unwrap()).unwrap();
    assert!(written.collections.iter().all(|entry| entry.placed_at.is_none() && entry.saved_at.is_some()));
    // The file is there now: step 1 does not run again.
    assert_eq!(migrate_file(&space.conn, &space.vault).unwrap(), MigrationPass::default());

    // In iCloud, step 2 waits until iCloud has the file.
    let waiting = clear_page_positions(&space.conn, &space.vault, true, |_| Some(false)).unwrap();
    assert_eq!(waiting, MigrationPass::default());
    let silent = clear_page_positions(&space.conn, &space.vault, true, |_| None).unwrap();
    assert_eq!(silent, MigrationPass::default());
    for (name, text) in &pages {
        let path = space.vault.element_path(&format!("Collections/{name}"));
        assert_eq!(&std::fs::read_to_string(path).unwrap(), text);
    }

    // One page is in iCloud, another changes while it is cleared.
    let in_cloud = space.vault.element_path("Collections/Collection 03");
    cloud_files::test_seam::mark_offloaded(&in_cloud);
    let edited = space.vault.element_path("Collections/Collection 07");
    let edited_once = std::cell::Cell::new(false);
    let edited_path = edited.clone();
    test_seam::on_after_page_read(move |path| {
        if path == edited_path && !edited_once.replace(true) {
            let text = std::fs::read_to_string(path).unwrap();
            std::fs::write(path, text.replace("Text that stays.", "Text edited meanwhile.")).unwrap();
        }
    });
    let second = clear_page_positions(&space.conn, &space.vault, true, |_| Some(true)).unwrap();
    test_seam::clear_hooks();
    assert_eq!(second.pages_cleared.len(), 29, "{second:?}");
    let mut skipped = second.pages_skipped.clone();
    skipped.sort();
    assert_eq!(skipped, ["Collection 03", "Collection 07"]);
    assert!(!second.marked);
    assert!(!space.vault.derived_root().join(MIGRATION_MARK_NAME).exists());

    cloud_files::test_seam::mark_downloaded(&in_cloud);
    let third = clear_page_positions(&space.conn, &space.vault, true, |_| Some(true)).unwrap();
    let mut cleared = third.pages_cleared.clone();
    cleared.sort();
    assert_eq!(cleared, ["Collection 03", "Collection 07"]);
    assert!(third.marked);
    // After the mark, step 2 no longer runs on this Mac.
    assert_eq!(
        clear_page_positions(&space.conn, &space.vault, true, |_| Some(true)).unwrap(),
        MigrationPass::default()
    );

    for (name, text) in &pages {
        let path = space.vault.element_path(&format!("Collections/{name}"));
        let now = std::fs::read_to_string(&path).unwrap();
        let without_position: String = text
            .split_inclusive('\n')
            .filter(|line| !line.starts_with("position:"))
            .collect();
        let expected = if path == edited {
            without_position.replace("Text that stays.", "Text edited meanwhile.")
        } else {
            without_position
        };
        assert_eq!(now, expected, "{name}");
    }
    space.reconcile();
    assert_eq!(space.listed(), before);
    assert!(index::list_channels(&space.conn).unwrap().iter().all(|channel| channel.legacy_position.is_none()));
}

#[test]
fn a_move_that_does_not_read_back_goes_to_the_trash_and_leaves_the_pages() {
    let space = Space::new();
    let texts: Vec<(PathBuf, String)> = ["Art", "Cities", "Games"]
        .iter()
        .enumerate()
        .map(|(position, name)| {
            let text = page_text(Some(i64::try_from(position).unwrap()), "2026-04-25T14:00:40Z");
            (space.page(name, &text), text)
        })
        .collect();
    space.reconcile();
    let before = space.listed();
    test_seam::reread_next(
        br#"{"version":1,"collections":[{"name":"Games"},{"name":"Art"},{"name":"Cities"}]}"#.to_vec(),
    );

    let pass = migrate_file(&space.conn, &space.vault).unwrap();

    assert!(pass.file_written && pass.file_refused);
    assert!(!order_path(&space.vault).exists());
    assert!(!has_copy(&space.vault));
    for (path, text) in &texts {
        assert_eq!(&std::fs::read_to_string(path).unwrap(), text);
    }
    assert_eq!(space.listed(), before);
}

#[test]
fn no_move_without_positions_or_with_a_copy_of_this_mac() {
    let space = Space::new();
    space.page("Art", &page_text(None, "2026-04-25T14:00:40Z"));
    space.reconcile();
    assert_eq!(migrate_file(&space.conn, &space.vault).unwrap(), MigrationPass::default());
    assert!(!order_path(&space.vault).exists());

    space.page("Cities", &page_text(Some(0), "2026-04-25T14:00:41Z"));
    space.reconcile();
    space.write_order(r#"{"version":1,"collections":[]}"#);
    current(&space.vault, CopyUpdate::Keep).unwrap();
    std::fs::remove_file(order_path(&space.vault)).unwrap();
    // A copy means the file existed: it is restored, not moved again (КП14).
    assert_eq!(migrate_file(&space.conn, &space.vault).unwrap(), MigrationPass::default());
}

// ─── КП-Т13: the lock and another version ───────────────────────────────────

#[test]
fn two_writers_keep_each_others_moves() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C", "D"].iter().enumerate() {
        space.page(name, &page_text(Some(i64::try_from(index).unwrap()), &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    migrate_file(&space.conn, &space.vault).unwrap();

    let vault = space.vault.clone();
    let other = std::thread::spawn(move || {
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        move_collection(&conn, &vault, "D", None).unwrap()
    });
    assert!(move_collection(&space.conn, &space.vault, "A", Some("C")).unwrap());
    assert!(other.join().unwrap());

    let names = space.order_names();
    assert_eq!(names.first().map(String::as_str), Some("D"));
    let a = names.iter().position(|name| name == "A").unwrap();
    let c = names.iter().position(|name| name == "C").unwrap();
    assert_eq!(a, c + 1, "{names:?}");
}

#[test]
fn another_version_met_at_publication_stays_and_the_write_reads_again() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C"].iter().enumerate() {
        space.page(name, &page_text(Some(i64::try_from(index).unwrap()), &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    migrate_file(&space.conn, &space.vault).unwrap();

    // Once: the write reads the other version and moves within it.
    let once = std::cell::Cell::new(false);
    test_seam::on_before_publish(move |path| {
        if !once.replace(true) {
            std::fs::write(path, r#"{"version":1,"collections":[{"name":"C"},{"name":"B"},{"name":"A"}]}"#).unwrap();
        }
    });
    assert!(move_collection(&space.conn, &space.vault, "A", Some("C")).unwrap());
    test_seam::clear_hooks();
    assert_eq!(space.order_names(), ["C", "A", "B"]);

    // Every time: after three attempts the move refuses and the other
    // version is whole.
    let foreign = r#"{"version":1,"collections":[{"name":"B"},{"name":"C"},{"name":"A"}],"from":"elsewhere"}"#;
    let attempts = std::rc::Rc::new(std::cell::Cell::new(0));
    let counted = attempts.clone();
    test_seam::on_before_publish(move |path| {
        counted.set(counted.get() + 1);
        std::fs::write(path, format!("{foreign}{}", " ".repeat(counted.get()))).unwrap();
    });
    let refused = move_collection(&space.conn, &space.vault, "B", None);
    test_seam::clear_hooks();
    assert!(matches!(refused, Err(CollectionOrderError::Changing { .. })), "{refused:?}");
    assert_eq!(attempts.get(), COLLECTION_ORDER_WRITE_ATTEMPTS);
    assert_eq!(
        String::from_utf8(space.order_bytes().unwrap()).unwrap(),
        format!("{foreign}{}", " ".repeat(COLLECTION_ORDER_WRITE_ATTEMPTS))
    );
}

// ─── КП-Т19: the file in iCloud ─────────────────────────────────────────────

#[test]
fn a_file_in_icloud_is_read_from_this_macs_copy_and_written_over_its_stamp() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C"].iter().enumerate() {
        space.page(name, &page_text(None, &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    space.write_order(
        r#"{"version":1,"collections":[{"name":"B"},{"name":"A"},{"name":"C"}]}"#,
    );
    current(&space.vault, CopyUpdate::Keep).unwrap();
    let path = order_path(&space.vault);
    cloud_files::test_seam::mark_offloaded(&path);

    let reads_before = cloud_files::test_seam::reads_of(&path);
    let read = current(&space.vault, CopyUpdate::Keep).unwrap();
    assert_eq!(read.order.unwrap().names(), ["B", "A", "C"]);
    assert_eq!(cloud_files::test_seam::reads_of(&path), reads_before, "the reader waited for iCloud");

    // The stamp matches: the move writes.
    assert!(move_collection(&space.conn, &space.vault, "C", None).unwrap());
    cloud_files::test_seam::mark_downloaded(&path);
    assert_eq!(space.order_names(), ["C", "B", "A"]);

    // Another device changed it: another stamp, and the move refuses.
    std::fs::write(&path, r#"{"version":1,"collections":[{"name":"A"},{"name":"B"},{"name":"C"}]}"#).unwrap();
    cloud_files::test_seam::mark_offloaded(&path);
    let refused = move_collection(&space.conn, &space.vault, "A", Some("B"));
    cloud_files::test_seam::mark_downloaded(&path);
    assert!(matches!(refused, Err(CollectionOrderError::InCloud { .. })), "{refused:?}");
}

// ─── КП-Т20: a deleted, damaged file ────────────────────────────────────────

#[test]
fn a_deleted_file_comes_back_from_this_macs_copy() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C"].iter().enumerate() {
        space.page(name, &page_text(None, &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    space.write_order(r#"{"version":1,"collections":[{"name":"B"},{"name":"C"},{"name":"A"}]}"#);
    apply_current(&space.conn, &space.vault).unwrap();
    std::fs::remove_file(order_path(&space.vault)).unwrap();

    // Readers take the copy meanwhile.
    assert_eq!(current(&space.vault, CopyUpdate::Leave).unwrap().order.unwrap().names(), ["B", "C", "A"]);
    assert!(restore_from_copy(&space.conn, &space.vault).unwrap());
    assert_eq!(space.order_names(), ["B", "C", "A"]);
    assert!(!restore_from_copy(&space.conn, &space.vault).unwrap());
}

#[test]
fn a_damaged_file_is_kept_and_written_over_from_the_copy() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C"].iter().enumerate() {
        space.page(name, &page_text(None, &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    space.write_order(r#"{"version":1,"collections":[{"name":"B"},{"name":"C"},{"name":"A"}]}"#);
    apply_current(&space.conn, &space.vault).unwrap();
    let damaged = b"{\"version\":1,\"collec";
    std::fs::write(order_path(&space.vault), damaged).unwrap();
    // Readers take the copy.
    assert_eq!(current(&space.vault, CopyUpdate::Leave).unwrap().order.unwrap().names(), ["B", "C", "A"]);

    assert!(move_collection(&space.conn, &space.vault, "A", None).unwrap());

    assert_eq!(space.order_names(), ["A", "B", "C"]);
    let kept: Vec<Vec<u8>> = std::fs::read_dir(space.vault.derived_root())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(DAMAGED_PREFIX))
        .map(|entry| std::fs::read(entry.path()).unwrap())
        .collect();
    assert_eq!(kept, [damaged.to_vec()]);
}

// ─── КП-Т21: renames outside Mine ───────────────────────────────────────────

#[test]
fn a_rename_in_finder_with_saved_at_keeps_the_place_without_a_write() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C"].iter().enumerate() {
        space.page(name, &page_text(None, &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    move_collection(&space.conn, &space.vault, "A", None).unwrap();
    move_collection(&space.conn, &space.vault, "C", Some("A")).unwrap();
    assert_eq!(space.listed(), ["A", "C", "B"]);
    let order_before = space.order_bytes().unwrap();

    std::fs::rename(
        space.vault.element_path("Collections/C"),
        space.vault.element_path("Collections/Renamed"),
    )
    .unwrap();
    space.reconcile();

    assert_eq!(space.listed(), ["A", "Renamed", "B"]);
    assert_eq!(space.order_bytes().unwrap(), order_before);
}

#[test]
fn a_rename_this_mac_saw_of_a_page_without_saved_at_is_written_into_the_file() {
    let space = Space::new();
    for name in ["A", "B", "C"] {
        space.page(name, &format!("---\ntype: channel\ndescription: {name}\n---\n"));
    }
    space.reconcile();
    move_collection(&space.conn, &space.vault, "A", None).unwrap();
    move_collection(&space.conn, &space.vault, "C", Some("A")).unwrap();
    assert_eq!(space.listed(), ["A", "C", "B"]);

    std::fs::rename(
        space.vault.element_path("Collections/C"),
        space.vault.element_path("Collections/Renamed"),
    )
    .unwrap();
    space.reconcile();

    // Without `saved_at` only this Mac's history knows the page moved.
    assert_eq!(space.listed(), ["A", "Renamed", "B"]);
    assert!(write_pending_renames(&space.conn, &space.vault).unwrap());
    assert_eq!(space.order_names(), ["A", "Renamed", "B"]);
    assert!(index::pending_collection_renames(&space.conn).unwrap().is_empty());
}

// ─── КП-Т22: the file changed outside ───────────────────────────────────────

#[test]
fn the_order_file_and_its_copies_are_events_of_their_own() {
    let space = Space::new();
    let mine = space.vault.mine_dir();
    assert!(is_order_path(&space.vault, &mine.join("collection-order.json")));
    assert!(is_order_path(&space.vault, &mine.join("collection-order 2.json")));
    assert!(!is_order_path(&space.vault, &mine.join("collection-order 1.json")));
    assert!(!is_order_path(&space.vault, &mine.join("layout.json")));
    assert!(!is_order_path(&space.vault, &space.vault.root().join("collection-order.json")));
    assert!(!is_order_path(&space.vault, &mine.join("collection-order.json.tmp.1.2.3")));
}

#[test]
fn an_outside_write_of_the_file_places_the_collections_again() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C"].iter().enumerate() {
        space.page(name, &page_text(None, &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    space.write_order(r#"{"version":1,"collections":[{"name":"A"},{"name":"B"},{"name":"C"}]}"#);
    assert!(apply_current(&space.conn, &space.vault).unwrap());
    assert_eq!(space.listed(), ["A", "B", "C"]);

    space.write_order(r#"{"version":1,"collections":[{"name":"C"},{"name":"A"},{"name":"B"}]}"#);
    assert!(apply_current(&space.conn, &space.vault).unwrap());
    assert_eq!(space.listed(), ["C", "A", "B"]);

    // The layout is another file: the order does not change with it.
    std::fs::write(space.vault.write_layout_path(), r#"{"elements":"Elements","media":"Media","collections":"Collections"}"#).unwrap();
    assert!(!apply_current(&space.conn, &space.vault).unwrap());
    assert_eq!(space.listed(), ["C", "A", "B"]);
}

// ─── КП-Т18: merging versions with a stand-in helper ───────────────────────

const HELPER: &str = r#"#!/bin/sh
dir='@DIR@'
case "$1" in
scan)
  cat > /dev/null
  cat "$dir/scan.jsonl"
  ;;
read)
  cp "$dir/versions/$3" "$4"
  echo '{"sha256":"0"}'
  ;;
settle)
  if [ -f "$dir/settle-fails" ]; then
    rm "$dir/settle-fails"
    echo '{"error":"remove_failed","message":"refused"}'
    exit 1
  fi
  shift
  path="$1"
  shift
  echo "$path $*" >> "$dir/settled.log"
  printf '{"settled":['
  sep=''
  for token in "$@"; do printf '%s"%s"' "$sep" "$token"; sep=','; done
  printf '],"missing":[]}\n'
  ;;
*)
  exit 2
  ;;
esac
"#;

struct StandIn {
    dir: PathBuf,
    helper: ConflictsHelper,
}

impl StandIn {
    fn new(space: &Space) -> Self {
        let dir = space.vault.derived_root().parent().unwrap().join("helper");
        std::fs::create_dir_all(dir.join("versions")).unwrap();
        let script = dir.join("icloud-conflicts-helper");
        std::fs::write(&script, HELPER.replace("@DIR@", &dir.to_string_lossy())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(dir.join("scan.jsonl"), "{\"done\":true,\"checked\":1,\"failed\":[]}\n").unwrap();
        Self {
            helper: ConflictsHelper::new(script),
            dir,
        }
    }

    fn versions(&self, path: &Path, versions: &[(&str, &str, &str)]) {
        let listed: Vec<serde_json::Value> = versions
            .iter()
            .map(|(token, modified, text)| {
                std::fs::write(self.dir.join("versions").join(token), text).unwrap();
                serde_json::json!({ "token": token, "modified": modified, "device": null })
            })
            .collect();
        let conflict = serde_json::json!({
            "path": path.to_string_lossy(),
            "current": { "modified": "2026-11-24T12:00:00Z", "device": null },
            "versions": listed,
        });
        std::fs::write(
            self.dir.join("scan.jsonl"),
            format!("{conflict}\n{{\"done\":true,\"checked\":1,\"failed\":[]}}\n"),
        )
        .unwrap();
    }

    fn settled(&self) -> String {
        std::fs::read_to_string(self.dir.join("settled.log")).unwrap_or_default()
    }
}

#[test]
fn versions_merge_into_the_file_and_leave_no_trace() {
    let space = Space::new();
    for (index, name) in ["A", "B", "C", "D"].iter().enumerate() {
        space.page(name, &page_text(None, &format!("2026-04-25T14:00:4{index}Z")));
    }
    space.reconcile();
    // In the folder: D moved to the top at t1.
    space.write_order(
        r#"{"version":1,"collections":[{"name":"D","saved_at":null,"placed_at":"2026-11-24T10:00:00Z"},{"name":"A"},{"name":"B"},{"name":"C"}]}"#,
    );
    let stand_in = StandIn::new(&space);
    let path = order_path(&space.vault);
    stand_in.versions(
        &path,
        &[
            // Another device: A under C at t2 > t1.
            (
                "tok-b",
                "2026-11-24T11:00:00Z",
                r#"{"version":1,"collections":[{"name":"B"},{"name":"C"},{"name":"A","saved_at":null,"placed_at":"2026-11-24T11:00:00Z"},{"name":"D"}]}"#,
            ),
            // Unusable: kept in the derived store, takes no part.
            ("tok-a", "2026-11-24T09:00:00Z", "{not json"),
        ],
    );
    // Both devices created the file: iCloud kept the other as a copy.
    let copy = space.vault.mine_dir().join("collection-order 2.json");
    std::fs::write(&copy, r#"{"version":1,"collections":[{"name":"B"},{"name":"E"}]}"#).unwrap();
    space.page("E", &page_text(None, "2026-01-01T00:00:00Z"));
    space.reconcile();

    std::fs::write(stand_in.dir.join("settle-fails"), "").unwrap();
    let failed = merge_versions(&space.conn, &space.vault, &stand_in.helper);
    assert!(failed.is_err());
    let after_failure = space.order_bytes().unwrap();
    assert_eq!(rule::parse(&after_failure).unwrap().names(), ["D", "B", "E", "C", "A"]);

    // The next check merges again into the same bytes.
    let pass = merge_versions(&space.conn, &space.vault, &stand_in.helper).unwrap();
    assert!(!pass.written);
    assert_eq!(space.order_bytes().unwrap(), after_failure);
    assert_eq!(pass.settled, ["tok-a", "tok-b"]);
    assert!(stand_in.settled().contains("tok-a tok-b"), "{}", stand_in.settled());
    assert_eq!(pass.trashed, std::slice::from_ref(&copy));
    assert!(!copy.exists());
    assert!(std::fs::read_dir(space.vault.derived_root()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(DAMAGED_PREFIX)));
    assert_eq!(space.listed(), ["D", "B", "E", "C", "A"]);
    assert!(crate::storage::vault_conflicts::list_conflict_paths(&space.conn).unwrap().is_empty());
}
