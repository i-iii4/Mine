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

// ─── The pictures in the derived store (26.11.2026) ─────────────────────────

/// A space laid out by an earlier Mine whose previews are made: a gallery
/// of three pictures, a picture in a folder of its own inside the old
/// folder, and a text.
fn earlier_with_previews() -> Space {
    use crate::storage::derived_preview::fixtures::{picture, Colour};
    let space = Space::earlier();
    picture(&space.vault.root().join("Media/red.jpg"), Colour::Red);
    picture(&space.vault.root().join("Media/green.jpg"), Colour::Green);
    picture(&space.vault.root().join(format!("{OLD}/Sub/blue.jpg")), Colour::Blue);
    space.write(
        &format!("{OLD}/Gallery.md"),
        "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nText.\n\n![[red.jpg]]\n\n![[green.jpg]]\n\n![[blue.jpg]]\n",
    );
    space.write(&format!("{OLD}/Sub/Blue.md"), "---\nsaved_at: 2026-04-21T00:00:00Z\n---\n![[blue.jpg]]\n");
    space.write(&format!("{OLD}/Words.md"), &note("Words"));
    space.reconcile();
    let made = crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert!(made.regenerated >= 2 && made.failed.is_empty(), "{made:?}");
    space
}

/// Every path the previews of the index name in the derived store, and
/// whether the file is there.
fn preview_files(space: &Space) -> Vec<(String, bool)> {
    let mut statement = space.conn.prepare("SELECT preview_manifest FROM elements WHERE preview_manifest IS NOT NULL").unwrap();
    let manifests: Vec<String> = statement.query_map([], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
    let mut files = Vec::new();
    for manifest in manifests {
        let value: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        let mut paths = vec![value["primary_preview_path"].as_str().map(str::to_owned)];
        paths.extend(value["tiles"].as_array().into_iter().flatten().map(|tile| tile["preview_path"].as_str().map(str::to_owned)));
        for path in paths.into_iter().flatten() {
            let there = space.vault.thumbs_dir().join(&path).is_file();
            files.push((path, there));
        }
    }
    files.sort();
    files
}

/// ЭН7.4, step 5: the previews follow their elements, and the rows name
/// them where they are: the next preview pass makes nothing again and no
/// picture stays under the old folder. On 26.11.2026 the rows kept the old
/// paths: the feed drew empty frames and the pass made 708 previews again.
#[test]
fn the_previews_follow_their_elements_and_nothing_is_made_again() {
    let space = earlier_with_previews();
    let before = preview_files(&space);
    assert!(before.iter().all(|(path, there)| *there && path.starts_with(&format!("{OLD}/"))), "{before:?}");
    // The poster of a video the feed plays is named the same way.
    space
        .conn
        .execute(
            "UPDATE elements SET feed_playback = ?1 WHERE slug = ?2",
            [format!(r#"{{"poster_preview_path":"{OLD}/Gallery.jpg","source_path":"Media/clip.mp4"}}"#), format!("{OLD}/Gallery")],
        )
        .unwrap();

    moved(space.run());

    let playback: String = space
        .conn
        .query_row("SELECT feed_playback FROM elements WHERE slug = ?1", [format!("{NEW}/Gallery")], |row| row.get(0))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&playback).unwrap(),
        serde_json::json!({ "poster_preview_path": format!("{NEW}/Gallery.jpg"), "source_path": "Media/clip.mp4" })
    );

    let after = preview_files(&space);
    assert_eq!(after.len(), before.len());
    assert!(after.iter().all(|(path, there)| *there && path.starts_with(&format!("{NEW}/"))), "{after:?}");
    assert!(!space.vault.thumbs_dir().join(OLD).exists());
    let again = crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(again.regenerated, 0, "{again:?}");
    assert!(again.failed.is_empty(), "{again:?}");
    assert!(!space.vault.thumbs_dir().join(OLD).exists());
}

/// ЭН7.5: a sweep of thumbnails that listed the elements before the move
/// and makes their pictures after it makes nothing under the old paths:
/// its element is under a new slug now, with its picture. On 26.11.2026 the
/// sweep of the opening made 801 pictures again in a new folder of
/// pictures named as the old folder.
#[test]
fn a_sweep_listed_before_the_move_makes_nothing_under_the_old_folder() {
    use crate::watcher::handler::{thumb_job_hooks, thumb_sweep};
    let space = earlier_with_previews();
    // The sweep waits at its first element until the folder moved.
    let (release, released) = std::sync::mpsc::channel::<()>();
    let released = std::sync::Mutex::new(Some(released));
    thumb_job_hooks::before_job_in(space.vault.root(), move |_| {
        if let Some(released) = released.lock().unwrap().take() {
            released.recv().unwrap();
        }
    });
    let (finished, generated) = std::sync::mpsc::channel();
    thumb_job_hooks::on_finished_in(space.vault.root(), finished);
    // A picture the folder took with it: the sweep finds none at the old path.
    let listed = thumb_sweep(&space.conn, &space.vault, None, None).unwrap();
    assert!(listed >= 3);

    moved(space.run());
    release.send(()).unwrap();

    assert_eq!(generated.recv_timeout(std::time::Duration::from_secs(20)).unwrap(), 0);
    assert!(!space.vault.thumbs_dir().join(OLD).exists(), "the sweep made pictures under the old folder");
    let again = crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(again.regenerated, 0, "{again:?}");
}

/// A writer of pictures that holds the lock for its element holds the move
/// off until its picture is written; the picture then moves with the folder.
#[test]
fn a_picture_being_made_holds_the_move_until_it_is_written() {
    let space = earlier_with_previews();
    let making = hold_shared(&space.vault).unwrap();
    let late = space.vault.thumb_path(&format!("{OLD}/Words"));
    std::fs::write(&late, b"made during the move").unwrap();
    let vault = space.vault.clone();
    let (done, finished) = std::sync::mpsc::channel();
    let mover = std::thread::spawn(move || {
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let hold = hold_exclusive(&vault).unwrap();
        let outcome = move_locked(&hold, &vault, &conn, &NO_EDITS).unwrap();
        done.send(()).unwrap();
        outcome
    });
    assert!(finished.recv_timeout(std::time::Duration::from_millis(300)).is_err());
    drop(making);
    finished.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
    assert!(matches!(mover.join().unwrap(), MoveOutcome::Moved(_)));
    assert_eq!(std::fs::read(space.vault.thumb_path(&format!("{NEW}/Words"))).unwrap(), b"made during the move");
    assert!(!space.vault.thumbs_dir().join(OLD).exists());
}

/// A new `thumbs/Elements/` made by a pass while the move ran takes the
/// moved pictures file by file; a picture of the same name already there
/// stays and the old one goes.
#[test]
fn pictures_go_file_by_file_into_a_new_folder_made_meanwhile() {
    let space = earlier_with_previews();
    let made_meanwhile = space.vault.thumb_path(&format!("{NEW}/Gallery"));
    std::fs::create_dir_all(made_meanwhile.parent().unwrap()).unwrap();
    std::fs::write(&made_meanwhile, b"made meanwhile").unwrap();

    let report = moved(space.run());

    assert!(!report.derived.whole_folder);
    assert!(report.derived.moved > 0 && report.derived.dropped == 1, "{:?}", report.derived);
    assert_eq!(std::fs::read(&made_meanwhile).unwrap(), b"made meanwhile");
    assert!(!space.vault.thumbs_dir().join(OLD).exists());
    assert!(preview_files(&space).iter().all(|(_, there)| *there));
}

/// A space a build before this one moved: pictures made again under the
/// old folder and rows naming them there. Its next opening puts both in the
/// new folder; nothing is made again, and a second settling does nothing.
#[test]
fn a_space_moved_by_an_earlier_build_is_settled_at_its_next_opening() {
    let space = earlier_with_previews();
    moved(space.run());
    // What the build of 26.11.2026 left.
    let stray = space.vault.thumb_path(&format!("{OLD}/Gallery"));
    std::fs::create_dir_all(stray.parent().unwrap()).unwrap();
    std::fs::write(&stray, b"made again under the old path").unwrap();
    space
        .conn
        .execute(
            &format!("UPDATE elements SET preview_manifest = replace(preview_manifest, '\"{NEW}/', '\"{OLD}/')"),
            [],
        )
        .unwrap();
    assert!(preview_files(&space).iter().any(|(_, there)| !there));
    assert!(needs_settling(&space.vault, &space.conn));

    let hold = hold_exclusive(&space.vault).unwrap();
    let settled = settle_moved(&hold, &space.vault, &space.conn).unwrap();
    drop(hold);

    assert!(settled.changed());
    assert!(settled.index_paths >= 2, "{settled:?}");
    assert_eq!(settled.derived.dropped, 1, "{settled:?}");
    assert!(!space.vault.thumbs_dir().join(OLD).exists());
    assert!(preview_files(&space).iter().all(|(path, there)| *there && path.starts_with(&format!("{NEW}/"))));
    let again = crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(again.regenerated, 0, "{again:?}");
    assert!(!needs_settling(&space.vault, &space.conn));
    let hold = hold_exclusive(&space.vault).unwrap();
    assert!(!settle_moved(&hold, &space.vault, &space.conn).unwrap().changed());
}

/// Case В: an element moved alone takes its pictures and its preview's
/// tiles, and its row names them where they are.
#[test]
fn case_b_moves_the_pictures_of_each_element_it_moves() {
    use crate::storage::derived_preview::fixtures::{picture, Colour};
    let space = Space::earlier();
    space.write_layout(NEW);
    std::fs::remove_dir(space.vault.root().join(OLD)).unwrap();
    picture(&space.vault.root().join("Media/red.jpg"), Colour::Red);
    picture(&space.vault.root().join("Media/green.jpg"), Colour::Green);
    space.write(&format!("{OLD}/Late.md"), "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nText.\n\n![[red.jpg]]\n\n![[green.jpg]]\n");
    space.reconcile();
    crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert!(preview_files(&space).iter().all(|(path, there)| *there && path.starts_with(&format!("{OLD}/"))));

    assert_eq!(moved(space.run()).case, MoveCase::MoveBack);

    let after = preview_files(&space);
    assert!(!after.is_empty() && after.iter().all(|(path, there)| *there && path.starts_with(&format!("{NEW}/"))), "{after:?}");
    let again = crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(again.regenerated, 0, "{again:?}");
}

/// A space that moved already settles while its layout's contents are in
/// iCloud: this Mac's copy of the layout says where the folder is.
#[test]
fn a_moved_space_settles_while_its_layout_is_in_icloud() {
    let space = earlier_with_previews();
    moved(space.run());
    space
        .conn
        .execute(&format!("UPDATE elements SET preview_manifest = replace(preview_manifest, '\"{NEW}/', '\"{OLD}/')"), [])
        .unwrap();
    let layout = space.vault.write_layout_path();
    cloud_files::test_seam::mark_offloaded(&layout);
    assert_eq!(classify(&space.vault).unwrap(), MoveCase::InCloud);
    assert!(moved_already(&space.vault).unwrap());

    let hold = hold_exclusive(&space.vault).unwrap();
    let settled = settle_moved(&hold, &space.vault, &space.conn).unwrap();
    drop(hold);
    cloud_files::test_seam::mark_downloaded(&layout);

    assert!(settled.index_paths >= 2, "{settled:?}");
    assert!(preview_files(&space).iter().all(|(path, there)| *there && path.starts_with(&format!("{NEW}/"))));
}

// ─── The opening of a space whose files are in iCloud (27.11.2026) ──────────

/// SPEC_CLOUD_STORAGE.md, Х24, «Отказ чтения», О3; ЭН7.2: a space laid out
/// by an earlier Mine opens while its layout and some of its notes are in
/// iCloud. The first build of its index reads the notes itself, after
/// counting the first of them for the notice of progress, and never waits
/// for the layout; the folder moves when the layout arrives, and no preview
/// is made again. On 27.11.2026 the history of files read the notes of NSFV
/// one by one before the pass of the index, about one a second, and the
/// feed stood empty for 88 s with no number in the notice.
#[test]
fn an_opening_with_notes_and_layout_in_icloud_builds_the_index_then_moves() {
    use crate::storage::derived_preview::fixtures::{picture, Colour};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    let space = Space::earlier();
    picture(&space.vault.root().join("Media/red.jpg"), Colour::Red);
    space.write(&format!("{OLD}/Gallery.md"), "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nText.\n\n![[red.jpg]]\n");
    space.write(&format!("{OLD}/Away.md"), &note("Away"));
    space.write(&format!("{OLD}/Later.md"), &note("Later"));
    // This Mac keeps a copy of the layout; then iCloud takes its contents and
    // those of two notes no history or index of this Mac has read.
    files::load_vault_write_layout(&space.vault).unwrap();
    let layout = space.vault.write_layout_path();
    let away = space.vault.root().join(format!("{OLD}/Away.md"));
    let later = space.vault.root().join(format!("{OLD}/Later.md"));
    for path in [&layout, &away, &later] {
        cloud_files::test_seam::mark_offloaded(path);
    }

    let hold = cloud_files::test_seam::hold_reads_of(&away);
    let counted = Arc::new(AtomicUsize::new(0));
    let opening = {
        let vault = space.vault.clone();
        let counted = Arc::clone(&counted);
        std::thread::spawn(move || {
            let conn = db::open_or_create(&vault.index_db_path()).unwrap();
            let progress = move |_: usize, _: usize| {
                counted.fetch_add(1, Ordering::SeqCst);
            };
            reconcile::reconcile_runtime_vault_with_progress(&conn, &vault, &progress).map(|_| ())
        })
    };
    assert!(hold.reached_within(Duration::from_secs(20)), "the opening never read the note");
    assert!(
        counted.load(Ordering::SeqCst) > 0,
        "a note in iCloud was read before the pass of the index asked iCloud for all of them"
    );
    drop(hold);
    opening.join().unwrap().unwrap();

    assert!(db::index_is_ready(&space.conn).unwrap());
    let slugs: Vec<String> = space.ids().into_keys().collect();
    assert_eq!(slugs, [format!("{OLD}/Away"), format!("{OLD}/Gallery"), format!("{OLD}/Later")]);
    assert_eq!(cloud_files::test_seam::reads_of(&layout), 0, "the opening read the layout in iCloud");
    let made = crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert!(made.regenerated >= 1 && made.failed.is_empty(), "{made:?}");

    // The move waits for the layout, then goes, and makes no preview again.
    assert!(matches!(space.run(), MoveOutcome::Nothing(MoveCase::InCloud)));
    cloud_files::test_seam::mark_downloaded(&layout);
    assert_eq!(moved(space.run()).case, MoveCase::Rename);
    let again = crate::storage::derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(again.regenerated, 0, "{again:?}");
    assert!(again.failed.is_empty(), "{again:?}");
}
