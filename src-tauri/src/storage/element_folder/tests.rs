//! SPEC_ELEMENT_NAMING.md, ЭН7: the move of the folder of elements on
//! temporary spaces (ЭН-Т13–ЭН-Т19, ЭН-Т21, ЭН-Т23). The old name of the
//! folder comes from the module of old names (ЭН6.1).

use std::collections::BTreeMap;

use super::*;
use crate::storage::{db, reconcile};
use mine_core::legacy_names::LEGACY_LAYOUT_ELEMENTS_KEY;

const OLD: &str = LEGACY_ELEMENTS_DIR;
const NEW: &str = DEFAULT_ELEMENTS_DIR;

/// A space with its derived store beside it and its index, as the app
/// holds it.
struct Space {
    _dir: tempfile::TempDir,
    vault: VaultLayout,
    conn: Connection,
}

const NO_EDITS: MoveChecks<'static> = MoveChecks { unsaved_edits: &|| false };

impl Space {
    /// A space laid out by an earlier Mine: the old folder of elements, the
    /// layout with the old key only.
    fn earlier() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::with_derived_root(dir.path().join("space"), dir.path().join("vaults/space-id"));
        for folder in ["Collections", "Media", OLD, ".mine"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
        }
        let space = Self {
            conn: db::open_or_create(&vault.index_db_path()).unwrap(),
            vault,
            _dir: dir,
        };
        space.write_layout(OLD);
        space
    }

    fn write_layout(&self, target: &str) {
        std::fs::write(
            self.vault.write_layout_path(),
            format!(r#"{{"{LEGACY_LAYOUT_ELEMENTS_KEY}":"{target}","media":"Media","collections":"Collections"}}"#),
        )
        .unwrap();
    }

    fn write(&self, relative: &str, text: &str) {
        let path = self.vault.root().join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn reconcile(&self) {
        reconcile::reconcile_runtime_vault_with_progress(&self.conn, &self.vault, &|_, _| {}).unwrap();
    }

    fn run(&self) -> MoveOutcome {
        let hold = hold_exclusive(&self.vault).unwrap();
        move_locked(&hold, &self.vault, &self.conn, &NO_EDITS).unwrap()
    }

    /// Every file of the space below the root, by its path, with its bytes.
    fn files(&self) -> BTreeMap<String, Vec<u8>> {
        fn walk(dir: &Path, root: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                let kind = entry.file_type().unwrap();
                if kind.is_symlink() {
                    out.insert(relative_to(root, &path), b"link".to_vec());
                } else if kind.is_dir() {
                    walk(&path, root, out);
                } else {
                    out.insert(relative_to(root, &path), std::fs::read(&path).unwrap());
                }
            }
        }
        let mut out = BTreeMap::new();
        walk(self.vault.root(), self.vault.root(), &mut out);
        out
    }

    fn layout_json(&self) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(self.vault.write_layout_path()).unwrap()).unwrap()
    }

    fn ids(&self) -> BTreeMap<String, i64> {
        let mut statement = self.conn.prepare("SELECT slug, id FROM elements").unwrap();
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }
}

fn relative_to(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap().to_string_lossy().into_owned()
}

fn note(title: &str) -> String {
    format!("---\ntype: article\n---\n# {title}\n")
}

fn moved(outcome: MoveOutcome) -> MoveReport {
    match outcome {
        MoveOutcome::Moved(report) => report,
        other => panic!("the folder did not move: {other:?}"),
    }
}

/// The same files, the old folder named as the new one.
fn renamed(files: &BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
    files
        .iter()
        .map(|(path, bytes)| {
            let path = path
                .strip_prefix(&format!("{OLD}/"))
                .map_or_else(|| path.clone(), |rest| format!("{NEW}/{rest}"));
            (path, bytes.clone())
        })
        .filter(|(path, _)| path != ".mine/layout.json")
        .collect()
}

fn without_layout(files: &BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
    files.iter().filter(|(path, _)| *path != ".mine/layout.json").map(|(path, bytes)| (path.clone(), bytes.clone())).collect()
}

// ─── ЭН-Т13: case А ─────────────────────────────────────────────────────────

/// One rename: the same files and folders under the new name, both keys of
/// the layout with the new value, the rows of the index with their ids and
/// the new slugs, the stamps of the notes with them.
#[test]
fn case_a_renames_the_folder_with_everything_in_it() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/One.md"), &note("One"));
    space.write(&format!("{OLD}/Sub/Two.md"), &note("Two"));
    space.write(&format!("{OLD}/Sub/Deeper/Three.md"), &note("Three"));
    space.write(&format!("{OLD}/Sub/picture.png"), "png");
    space.write("Media/Kept.png", "media");
    space.write("Collections/Art.md", "---\ntype: channel\n---\n");
    space.reconcile();
    let before = space.files();
    let ids = space.ids();
    assert_eq!(classify(&space.vault).unwrap(), MoveCase::Rename);

    let report = moved(space.run());

    assert_eq!(report.case, MoveCase::Rename);
    assert_eq!(report.files, 3);
    assert!(!space.vault.root().join(OLD).exists());
    assert_eq!(without_layout(&space.files()), renamed(&before));
    assert_eq!(
        space.layout_json(),
        serde_json::json!({ "elements": NEW, LEGACY_LAYOUT_ELEMENTS_KEY: NEW, "media": "Media", "collections": "Collections" })
    );
    let after = space.ids();
    for (slug, id) in ids {
        let now = slug.strip_prefix(&format!("{OLD}/")).map_or(slug.clone(), |rest| format!("{NEW}/{rest}"));
        assert_eq!(after.get(&now), Some(&id), "{slug} keeps its row as {now}");
    }
    // The next pass reads no note again: their stamps moved with them.
    let stamps: i64 = space
        .conn
        .query_row("SELECT count(*) FROM source_index_state WHERE substr(slug, 1, 9) = 'Elements/'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(stamps, 3);
    space.reconcile();
    assert_eq!(space.ids(), after);
    // Again: nothing more to do.
    assert!(matches!(space.run(), MoveOutcome::Nothing(MoveCase::Moved)));
}

/// The previews of the moved elements go with them, as a folder.
#[test]
fn the_previews_follow_the_folder() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/One.md"), &note("One"));
    space.reconcile();
    let thumb = space.vault.thumb_path(&format!("{OLD}/One"));
    std::fs::create_dir_all(thumb.parent().unwrap()).unwrap();
    std::fs::write(&thumb, "jpg").unwrap();

    moved(space.run());

    assert!(!thumb.exists());
    assert_eq!(std::fs::read(space.vault.thumb_path(&format!("{NEW}/One"))).unwrap(), b"jpg");
}

// ─── ЭН-Т14: case А′ ────────────────────────────────────────────────────────

/// An empty `Elements/`, or one with only the Finder's file, is taken over;
/// the Finder's file goes to the Trash.
#[test]
fn an_empty_target_or_one_with_the_finders_file_counts_as_empty() {
    for finder in [false, true] {
        let space = Space::earlier();
        space.write(&format!("{OLD}/One.md"), &note("One"));
        std::fs::create_dir_all(space.vault.root().join(NEW)).unwrap();
        if finder {
            space.write(&format!("{NEW}/{FINDER_FILE}"), "finder");
        }
        space.reconcile();
        assert_eq!(classify(&space.vault).unwrap(), MoveCase::RenameOverEmpty);

        let report = moved(space.run());

        assert_eq!(report.case, MoveCase::RenameOverEmpty);
        assert_eq!(std::fs::read_to_string(space.vault.root().join(format!("{NEW}/One.md"))).unwrap(), note("One"));
        assert!(!space.vault.root().join(format!("{NEW}/{FINDER_FILE}")).exists());
        assert!(!space.vault.root().join(OLD).exists());
    }
}

// ─── ЭН-Т15: case Б ─────────────────────────────────────────────────────────

/// A `Elements/` that holds files of the person stays theirs: nothing changes.
#[test]
fn a_target_with_files_leaves_the_space_as_it_is() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/One.md"), &note("One"));
    space.write(&format!("{NEW}/Mine of the person.md"), "theirs");
    let before = space.files();

    assert_eq!(classify(&space.vault).unwrap(), MoveCase::TargetTaken);
    assert!(matches!(space.run(), MoveOutcome::Nothing(MoveCase::TargetTaken)));
    assert_eq!(space.files(), before);
}

// ─── ЭН-Т16: case В ─────────────────────────────────────────────────────────

/// The old folder came back after the move: free names move one by one,
/// a taken one stays with its folder, and the next pass moves it once its
/// name is free.
#[test]
fn case_b_moves_back_the_free_names_and_leaves_the_taken_one() {
    let space = Space::earlier();
    space.write_layout(NEW);
    space.write(&format!("{NEW}/Taken.md"), "new");
    space.write(&format!("{NEW}/Sub/Kept.md"), "kept");
    space.write(&format!("{OLD}/Free.md"), "free");
    space.write(&format!("{OLD}/Taken.md"), "old");
    space.write(&format!("{OLD}/Sub/Inside.md"), "inside");
    space.write(&format!("{OLD}/Other/Whole.md"), "whole");
    space.reconcile();
    assert_eq!(classify(&space.vault).unwrap(), MoveCase::MoveBack);

    let report = moved(space.run());

    assert_eq!(report.case, MoveCase::MoveBack);
    assert_eq!(report.left, vec![format!("{OLD}/Taken.md")]);
    assert_eq!(report.files, 3);
    let files = space.files();
    assert_eq!(files[&format!("{NEW}/Free.md")], b"free");
    assert_eq!(files[&format!("{NEW}/Taken.md")], b"new");
    assert_eq!(files[&format!("{OLD}/Taken.md")], b"old");
    assert_eq!(files[&format!("{NEW}/Sub/Inside.md")], b"inside");
    assert_eq!(files[&format!("{NEW}/Sub/Kept.md")], b"kept");
    assert_eq!(files[&format!("{NEW}/Other/Whole.md")], b"whole");
    assert!(!space.vault.root().join(format!("{OLD}/Sub")).exists());

    // The name is free again: the next pass moves the rest and the old
    // folder goes.
    std::fs::rename(space.vault.root().join(format!("{NEW}/Taken.md")), space.vault.root().join(format!("{NEW}/Renamed.md"))).unwrap();
    let report = moved(space.run());
    assert!(report.left.is_empty());
    assert_eq!(std::fs::read(space.vault.root().join(format!("{NEW}/Taken.md"))).unwrap(), b"old");
    assert!(!space.vault.root().join(OLD).exists());
}

/// After the transition term there is no case В (ЭН6.3): the flag is the one
/// place that says so.
#[test]
fn case_b_lives_only_while_the_transition_term_lasts() {
    let space = Space::earlier();
    space.write_layout(NEW);
    space.write(&format!("{OLD}/Late.md"), "late");
    let expected = if TRANSITION_OPEN { MoveCase::MoveBack } else { MoveCase::Moved };
    assert_eq!(classify(&space.vault).unwrap(), expected);
}

// ─── ЭН-Т17: cases Г, Д, Ж ──────────────────────────────────────────────────

#[test]
fn case_g_writes_only_the_layout() {
    let space = Space::earlier();
    std::fs::remove_dir(space.vault.root().join(OLD)).unwrap();
    space.write("Note.md", "root");
    let before = space.files();
    assert_eq!(classify(&space.vault).unwrap(), MoveCase::LayoutOnly);

    let report = moved(space.run());

    assert_eq!(report.case, MoveCase::LayoutOnly);
    assert_eq!(without_layout(&space.files()), without_layout(&before));
    assert_eq!(space.layout_json()["elements"], NEW);
    assert!(!space.vault.root().join(NEW).exists(), "the folder comes with the first new element (П4)");
}

/// Another target, no layout, a flat space: not Mine's to move.
#[test]
fn case_d_leaves_a_target_the_person_chose_and_a_space_without_layout() {
    let inside_old = format!("{OLD}/Sub");
    for layout in [Some("Notes/Clips"), Some(""), Some(inside_old.as_str()), None] {
        let space = Space::earlier();
        space.write(&format!("{OLD}/One.md"), &note("One"));
        match layout {
            Some(target) => space.write_layout(target),
            None => std::fs::remove_file(space.vault.write_layout_path()).unwrap(),
        }
        let before = space.files();
        assert_eq!(classify(&space.vault).unwrap(), MoveCase::NotOurs, "{layout:?}");
        assert!(matches!(space.run(), MoveOutcome::Nothing(MoveCase::NotOurs)));
        assert_eq!(space.files(), before, "{layout:?}");
    }
}

/// An old folder that is a link or a file stays as it is.
#[test]
fn case_zh_leaves_a_link_or_a_file() {
    for link in [true, false] {
        let space = Space::earlier();
        std::fs::remove_dir(space.vault.root().join(OLD)).unwrap();
        if link {
            std::fs::create_dir_all(space.vault.root().join("Elsewhere")).unwrap();
            std::os::unix::fs::symlink(space.vault.root().join("Elsewhere"), space.vault.root().join(OLD)).unwrap();
        } else {
            space.write(OLD, "a file");
        }
        let before = space.files();
        assert_eq!(classify(&space.vault).unwrap(), MoveCase::NotAFolder);
        assert!(matches!(space.run(), MoveOutcome::Nothing(MoveCase::NotAFolder)));
        assert_eq!(space.files(), before);
    }
}

// ─── ЭН-Т18: case Е ─────────────────────────────────────────────────────────

/// A layout whose contents are in iCloud holds the move until they arrive;
/// their arrival lets it go.
#[test]
fn a_layout_in_icloud_waits_and_its_arrival_starts_the_move() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/One.md"), &note("One"));
    space.reconcile();
    let layout = space.vault.write_layout_path();
    cloud_files::test_seam::mark_offloaded(&layout);
    let before = space.files();

    assert_eq!(classify(&space.vault).unwrap(), MoveCase::InCloud);
    assert!(matches!(space.run(), MoveOutcome::Nothing(MoveCase::InCloud)));
    assert_eq!(space.files(), before);

    cloud_files::test_seam::mark_downloaded(&layout);
    assert_eq!(moved(space.run()).case, MoveCase::Rename);
}

// ─── ЭН-Т19: a failure after each step ──────────────────────────────────────

/// A move broken after any step and the next pass end where a move without
/// a break ends.
#[test]
fn a_failure_after_each_step_ends_where_an_unbroken_move_ends() {
    let reference = Space::earlier();
    reference.write(&format!("{OLD}/One.md"), &note("One"));
    reference.write(&format!("{OLD}/Sub/Two.md"), &note("Two"));
    reference.reconcile();
    moved(reference.run());
    let expected_files = reference.files();
    let expected_slugs: Vec<String> = reference.ids().into_keys().collect();

    for step in [Step::Folder, Step::Layout, Step::Index] {
        let space = Space::earlier();
        space.write(&format!("{OLD}/One.md"), &note("One"));
        space.write(&format!("{OLD}/Sub/Two.md"), &note("Two"));
        space.reconcile();
        hooks::fail_next_after(step);
        let hold = hold_exclusive(&space.vault).unwrap();
        assert!(move_locked(&hold, &space.vault, &space.conn, &NO_EDITS).is_err(), "{step:?}");
        drop(hold);
        // The next reason: the move and the usual pass.
        let _ = space.run();
        space.reconcile();
        assert_eq!(space.files(), expected_files, "{step:?}");
        assert_eq!(space.ids().into_keys().collect::<Vec<_>>(), expected_slugs, "{step:?}");
    }
}

// ─── ЭН7.4, step 1 and ЭН-Т21: what the move waits for ─────────────────────

#[test]
fn an_unsaved_edit_holds_the_move() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/One.md"), &note("One"));
    let hold = hold_exclusive(&space.vault).unwrap();
    let editing = MoveChecks { unsaved_edits: &|| true };
    assert!(matches!(
        move_locked(&hold, &space.vault, &space.conn, &editing).unwrap(),
        MoveOutcome::Waits(MoveWait::UnsavedEdit)
    ));
    assert!(space.vault.root().join(OLD).is_dir());
}

/// An unfinished record of the helper's journal whose note is in the old
/// folder holds the move; a finished one does not.
#[test]
fn an_unfinished_save_into_the_old_folder_holds_the_move() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/One.md"), &note("One"));
    let binding = save_operations::legacy_binding_id(&space.vault).unwrap();
    let journal = space.vault.derived_root().parent().unwrap().join("operations/v1").join(&binding);
    std::fs::create_dir_all(&journal).unwrap();
    let record = |phase: serde_json::Value| {
        serde_json::json!({
            "version": 1, "operation_id": "op-1", "binding_id": binding, "fingerprint": "f",
            "reserved_name": null, "phase": phase,
        })
    };
    let artifact = serde_json::json!({ "relative_path": format!("{OLD}/Clip.md"), "sha256": "0" });
    std::fs::write(
        journal.join("op-1.json"),
        serde_json::to_vec(&record(serde_json::json!({
            "phase": "publishing", "markdown": artifact, "media": [], "response": {},
        })))
        .unwrap(),
    )
    .unwrap();

    let hold = hold_exclusive(&space.vault).unwrap();
    assert!(matches!(
        move_locked(&hold, &space.vault, &space.conn, &NO_EDITS).unwrap(),
        MoveOutcome::Waits(MoveWait::UnfinishedSave { operation_id }) if operation_id == "op-1"
    ));
    drop(hold);

    std::fs::write(
        journal.join("op-1.json"),
        serde_json::to_vec(&record(serde_json::json!({ "phase": "committed", "response": {} }))).unwrap(),
    )
    .unwrap();
    assert_eq!(moved(space.run()).case, MoveCase::Rename);
}

// ─── ЭН7.5: the lock ────────────────────────────────────────────────────────

/// A writer that holds the lock shared holds the move off until it is done;
/// a writer that comes during the move waits for its end and finds the new
/// layout. The lock is a file lock: two descriptors in one process meet the
/// way two processes do (the real helper: `tests/native_host_requests.rs`).
#[test]
fn a_writer_holds_the_move_off_and_a_later_one_waits_for_it() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/One.md"), &note("One"));
    space.reconcile();

    let writer = hold_shared(&space.vault).unwrap();
    let (moving, done) = std::sync::mpsc::channel();
    let vault = space.vault.clone();
    let mover = std::thread::spawn(move || {
        let hold = hold_exclusive(&vault).unwrap();
        moving.send(()).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let outcome = move_locked(&hold, &vault, &conn, &NO_EDITS).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        drop(hold);
        outcome
    });
    // The move waits for the writer, who writes where the layout points.
    assert!(done.recv_timeout(std::time::Duration::from_millis(300)).is_err());
    let layout = files::load_vault_write_layout(&space.vault).unwrap();
    assert_eq!(layout.elements, OLD);
    space.write(&format!("{}.md", layout.new_element_slug("Written before")), "before");
    drop(writer);
    done.recv_timeout(std::time::Duration::from_secs(5)).unwrap();

    // A writer that starts during the move waits for it.
    let started = std::time::Instant::now();
    let later = hold_shared(&space.vault).unwrap();
    let layout = files::load_vault_write_layout(&space.vault).unwrap();
    assert_eq!(layout.elements, NEW);
    space.write(&format!("{}.md", layout.new_element_slug("Written after")), "after");
    drop(later);
    assert!(matches!(mover.join().unwrap(), MoveOutcome::Moved(_)));
    assert!(started.elapsed() >= std::time::Duration::from_millis(100));
    assert!(space.vault.root().join(format!("{NEW}/Written before.md")).is_file());
    assert!(space.vault.root().join(format!("{NEW}/Written after.md")).is_file());
    assert!(!space.vault.root().join(OLD).exists());
}

// ─── ЭН-Т23: links by full path ─────────────────────────────────────────────

/// After the move and the history of files, a link by full path names the
/// new folder, and the rest of the note is the same bytes. The name is not
/// unique in the space, so the usual rule of the history keeps the folder in
/// the link; a unique name gets the shortest link, as after any move.
#[test]
fn a_link_by_full_path_follows_the_move() {
    let space = Space::earlier();
    space.write(&format!("{OLD}/Target.md"), &note("Target"));
    space.write("Collections/Target.md", &note("Another target"));
    let linking = format!("---\ntype: article\n---\n# Linking\n\nSee [[{OLD}/Target]] and keep this.\n");
    space.write("Linking.md", &linking);
    space.reconcile();

    moved(space.run());
    crate::storage::file_identity::reconcile(&space.vault).unwrap();

    let now = std::fs::read_to_string(space.vault.root().join("Linking.md")).unwrap();
    assert_eq!(now, linking.replace(&format!("[[{OLD}/Target]]"), &format!("[[{NEW}/Target]]")));
}

// ─── ЭН-Т25: a new space ────────────────────────────────────────────────────

#[test]
fn a_new_space_gets_the_three_folders_with_elements() {
    let standard = VaultWriteLayout::standard();
    assert_eq!(
        [standard.collections.as_str(), standard.elements.as_str(), standard.media.as_str()],
        ["Collections", NEW, "Media"]
    );
}
