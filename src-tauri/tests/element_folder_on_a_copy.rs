//! The move of the folder of elements on a copy of a real space
//! (SPEC_ELEMENT_NAMING.md, «Проверка на реальных пространствах»).
//!
//! Ignored in the usual runs: it works on the folder `MINE_MOVE_SPACE`
//! names, with a derived store of its own in `MINE_MOVE_DERIVED`, never on
//! the person's spaces or Mine's data. Two phases, `MINE_MOVE_PHASE`:
//!
//! - `index` builds the index of the copy the way the app's opening does;
//! - `settle` settles a space an earlier build moved, with a copy of its
//!   derived store: pictures and index paths left in the old folder;
//! - `move` takes a picture of the files, runs the move as the app runs it
//!   (the lock alone, steps 3–5, then the history of files, step 8), takes
//!   the picture again and prints both with what changed.
//!
//! The picture reads only what `stat` says of a file (its size, its inode
//! and whether its contents are in iCloud) unless `MINE_MOVE_READ=1`, which
//! hashes every file too: for a copy outside iCloud. Reading a file whose
//! contents are in iCloud would bring it down.
//!
//! ```sh
//! MINE_MOVE_SPACE=… MINE_MOVE_DERIVED=… MINE_MOVE_PHASE=index \
//!   cargo test -p mine --test element_folder_on_a_copy -- --ignored --nocapture
//! ```

use std::collections::BTreeMap;
use std::os::macos::fs::MetadataExt;
use std::path::{Path, PathBuf};

use mine_core::domain::vault::DEFAULT_ELEMENTS_DIR;
use mine_core::legacy_names::LEGACY_ELEMENTS_DIR;
use mine_lib::domain::vault::VaultLayout;
use mine_lib::domain::windows::{OpenElement, SavedWindows, ScreenArea, ScrollAnchor, TabId, TabSpace, WindowId};
use mine_lib::storage::element_folder::{classify, hold_exclusive, move_locked, MoveChecks, MoveOutcome};
use mine_lib::storage::{cloud_files, db, file_identity, reconcile};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq)]
struct Seen {
    size: u64,
    inode: u64,
    in_icloud: bool,
    hash: Option<String>,
}

fn picture(root: &Path, read: bool) -> BTreeMap<String, Seen> {
    fn walk(dir: &Path, root: &Path, read: bool, out: &mut BTreeMap<String, Seen>) {
        let mut entries: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let path = entry.path();
            let metadata = std::fs::symlink_metadata(&path).unwrap();
            if metadata.is_dir() {
                walk(&path, root, read, out);
                continue;
            }
            let relative = path.strip_prefix(root).unwrap().to_string_lossy().into_owned();
            out.insert(
                relative,
                Seen {
                    size: metadata.len(),
                    inode: metadata.st_ino(),
                    in_icloud: cloud_files::flags_mark_dataless(metadata.st_flags()),
                    hash: read.then(|| format!("{:x}", Sha256::digest(std::fs::read(&path).unwrap()))),
                },
            );
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, read, &mut out);
    out
}

fn moved_path(path: &str) -> String {
    path.strip_prefix(&format!("{LEGACY_ELEMENTS_DIR}/"))
        .map_or_else(|| path.to_string(), |rest| format!("{DEFAULT_ELEMENTS_DIR}/{rest}"))
}

fn vault() -> VaultLayout {
    let root = PathBuf::from(std::env::var("MINE_MOVE_SPACE").expect("MINE_MOVE_SPACE"));
    let derived = PathBuf::from(std::env::var("MINE_MOVE_DERIVED").expect("MINE_MOVE_DERIVED"));
    assert!(
        !derived.to_string_lossy().contains("Library/Application Support/com.mine.app"),
        "the derived store of the check is its own"
    );
    VaultLayout::with_derived_root(root, derived)
}

fn ids(conn: &rusqlite::Connection) -> BTreeMap<String, i64> {
    let mut statement = conn.prepare("SELECT slug, id FROM elements").unwrap();
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn walk_count(folder: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(folder) else { return 0 };
    entries
        .flatten()
        .map(|entry| if entry.file_type().is_ok_and(|kind| kind.is_dir()) { walk_count(&entry.path()) } else { 1 })
        .sum()
}

/// Every path the previews of the index name in the derived store.
fn preview_paths(conn: &rusqlite::Connection) -> Vec<String> {
    let mut statement = conn.prepare("SELECT preview_manifest FROM elements WHERE preview_manifest IS NOT NULL").unwrap();
    let manifests: Vec<String> = statement.query_map([], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
    let mut paths = Vec::new();
    for manifest in manifests {
        let value: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        paths.extend(value["primary_preview_path"].as_str().map(str::to_owned));
        paths.extend(value["tiles"].as_array().into_iter().flatten().filter_map(|tile| tile["preview_path"].as_str().map(str::to_owned)));
    }
    paths
}

#[test]
#[ignore = "runs on a copy of a real space named by MINE_MOVE_SPACE"]
fn move_the_folder_of_a_copy() {
    let vault = vault();
    let read = std::env::var("MINE_MOVE_READ").is_ok_and(|value| value == "1");
    std::fs::create_dir_all(vault.derived_root()).unwrap();
    // A copy of a derived store keeps the index generation Mine selected.
    let vault = db::existing_selected_index(&vault).unwrap().unwrap_or(vault);
    let conn = db::open_or_create(&vault.index_db_path()).unwrap();
    match std::env::var("MINE_MOVE_PHASE").as_deref() {
        // A space a build before the fix moved: its pictures and index paths
        // go to the new folder, and the preview pass after it makes nothing
        // again.
        Ok("settle") => {
            let thumbs = vault.derived_root().join("cache/thumbs");
            let count = |folder: &Path| walk_count(folder);
            let old_paths = preview_paths(&conn).into_iter().filter(|path| path.starts_with(LEGACY_ELEMENTS_DIR)).count();
            println!(
                "before: thumbs/{LEGACY_ELEMENTS_DIR} {} files, thumbs/{DEFAULT_ELEMENTS_DIR} {} files, {} preview paths in the old folder, settling needed {}",
                count(&thumbs.join(LEGACY_ELEMENTS_DIR)),
                count(&thumbs.join(DEFAULT_ELEMENTS_DIR)),
                old_paths,
                mine_lib::storage::element_folder::needs_settling(&vault, &conn)
            );
            let hold = hold_exclusive(&vault).unwrap();
            let settled = mine_lib::storage::element_folder::settle_moved(&hold, &vault, &conn).unwrap();
            drop(hold);
            let missing = preview_paths(&conn).into_iter().filter(|path| !thumbs.join(path).is_file()).count();
            println!("settled: {settled:?}");
            println!(
                "after: thumbs/{LEGACY_ELEMENTS_DIR} there {}, thumbs/{DEFAULT_ELEMENTS_DIR} {} files, preview paths missing {}",
                thumbs.join(LEGACY_ELEMENTS_DIR).exists(),
                count(&thumbs.join(DEFAULT_ELEMENTS_DIR)),
                missing
            );
            let playback_old: i64 = conn
                .query_row(
                    &format!("SELECT count(*) FROM elements WHERE feed_playback LIKE '%\"{LEGACY_ELEMENTS_DIR}/%' OR preview_manifest LIKE '%\"{LEGACY_ELEMENTS_DIR}/%'"),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            println!("rows still naming the old folder in previews or playback: {playback_old}");
            assert_eq!(playback_old, 0);
            let again = mine_lib::storage::derived_preview::reconcile_all_previews(&conn, &vault).unwrap();
            println!("preview pass after: checked {} ready {} made again {} failed {}", again.checked, again.ready, again.regenerated, again.failed.len());
            assert!(!thumbs.join(LEGACY_ELEMENTS_DIR).exists());
            assert!(!mine_lib::storage::element_folder::needs_settling(&vault, &conn));
        }
        Ok("index") => {
            let started = std::time::Instant::now();
            let report = reconcile::reconcile_runtime_vault_with_progress(&conn, &vault, &|_, _| {}).unwrap();
            println!("indexed in {:?}: {report:?}", started.elapsed());
            println!("index rows: {}", ids(&conn).len());
            // The previews the app makes after its opening, so that the move
            // has pictures to take along.
            let started = std::time::Instant::now();
            let previews = mine_lib::storage::derived_preview::reconcile_all_previews(&conn, &vault).unwrap();
            println!(
                "previews in {:?}: checked {} ready {} made {} failed {}",
                started.elapsed(),
                previews.checked,
                previews.ready,
                previews.regenerated,
                previews.failed.len()
            );
        }
        Ok("move") => {
            let thumbs = vault.derived_root().join("cache/thumbs");
            // Previews that failed name no picture before the move either.
            let missing_before = preview_paths(&conn).into_iter().filter(|path| !thumbs.join(path).is_file()).count();
            let before = picture(vault.root(), read);
            let ids_before = ids(&conn);
            let layout_before = std::fs::read_to_string(vault.write_layout_path()).unwrap_or_default();
            println!("case before: {:?}", classify(&vault).unwrap());

            let started = std::time::Instant::now();
            let hold = hold_exclusive(&vault).unwrap();
            let outcome = move_locked(&hold, &vault, &conn, &MoveChecks { unsaved_edits: &|| false }).unwrap();
            drop(hold);
            let locked_for = started.elapsed();
            let MoveOutcome::Moved(report) = outcome else {
                panic!("the folder did not move: {outcome:?}");
            };
            let after_move = picture(vault.root(), false);
            let identity = file_identity::reconcile(&vault).unwrap();
            let after = picture(vault.root(), read);

            println!("moved under the lock in {locked_for:?}: case {}, {} elements, {} left", report.case.letter(), report.files, report.left.len());
            println!("layout before: {layout_before}");
            println!("layout after:  {}", std::fs::read_to_string(vault.write_layout_path()).unwrap());
            println!("history of files: {} moves seen, {} notes it took up again", identity.moved_markdown.len(), identity.affected_markdown.len());

            let count = |picture: &BTreeMap<String, Seen>| picture.len();
            let bytes = |picture: &BTreeMap<String, Seen>| picture.values().map(|seen| seen.size).sum::<u64>();
            let in_icloud = |picture: &BTreeMap<String, Seen>| picture.values().filter(|seen| seen.in_icloud).count();
            println!("files: before {} ({} bytes, {} in iCloud)", count(&before), bytes(&before), in_icloud(&before));
            println!("files: after the move {} ({} bytes, {} in iCloud)", count(&after_move), bytes(&after_move), in_icloud(&after_move));
            println!("files: after the history {} ({} bytes, {} in iCloud)", count(&after), bytes(&after), in_icloud(&after));

            // Every file is where the move puts it, the same file (inode),
            // with the same size; read, with the same bytes, except the
            // layout. A note the history rewrote (a link by full path) is
            // named among the differences.
            let mut differ = Vec::new();
            for (path, seen) in &before {
                let now = moved_path(path);
                let Some(after_seen) = after.get(&now) else {
                    differ.push(format!("gone: {path}"));
                    continue;
                };
                if path == ".mine/layout.json" {
                    continue;
                }
                if after_seen.inode != seen.inode || after_seen.size != seen.size || after_seen.hash != seen.hash {
                    differ.push(format!("changed: {path} -> {now}"));
                }
                if seen.in_icloud && !after_move[&now].in_icloud {
                    differ.push(format!("brought down by the move: {now}"));
                }
            }
            for path in after.keys() {
                if !before.keys().any(|old| moved_path(old) == *path) {
                    differ.push(format!("new: {path}"));
                }
            }
            println!("differences: {}", differ.len());
            for line in &differ {
                println!("  {line}");
            }

            let ids_after = ids(&conn);
            let kept = ids_before.iter().filter(|(slug, id)| ids_after.get(&moved_path(slug)) == Some(id)).count();
            println!("index rows: before {}, after {}, kept their id under the new slug {}", ids_before.len(), ids_after.len(), kept);
            // A tab saved with an element open and the scroll at another
            // follows the move (step 6), and a slug kept from before it
            // finds the element (ЭН5.4); the element opens from the index
            // and its file reads.
            let mut slugs = ids_before.keys().filter(|slug| slug.starts_with(LEGACY_ELEMENTS_DIR));
            let (open, anchor) = (slugs.next().unwrap().clone(), slugs.next().unwrap().clone());
            let mut windows = SavedWindows::fresh(
                TabSpace::Space { vault_id: "copy".into() },
                WindowId("w".into()),
                TabId("t".into()),
                &[ScreenArea { x: 0.0, y: 0.0, width: 1440.0, height: 900.0, main: true }],
            );
            windows.windows[0].tabs[0].view.open_element = Some(OpenElement { slug: open.clone(), title: String::new() });
            windows.windows[0].tabs[0].view.scroll_anchor = Some(ScrollAnchor { slug: anchor.clone(), offset_px: 0.0 });
            let (from, to) = mine_lib::storage::element_folder::MoveReport::prefixes();
            assert!(windows.follow_element_folder("copy", &from, &to));
            let view = &windows.windows[0].tabs[0].view;
            for slug in [&view.open_element.as_ref().unwrap().slug, &view.scroll_anchor.as_ref().unwrap().slug] {
                let element = mine_lib::storage::element_queries::get_element(&conn, slug).unwrap();
                assert!(element.is_some(), "{slug} opens");
                let file = vault.element_path(slug);
                // A note whose contents are in iCloud opens from the index;
                // reading it would bring it down.
                if cloud_files::is_content_offloaded(&file) {
                    println!("the tab opens {slug} from the index; its contents stay in iCloud");
                    continue;
                }
                assert!(mine_lib::storage::files::read_element_file(&vault, &file).is_ok(), "{slug} reads");
                println!("the tab opens {slug}");
            }
            let layout = mine_lib::storage::files::load_vault_write_layout(&vault).unwrap();
            let found = mine_core::legacy_names::moved_element_slug(&open, &layout, |path| vault.root().join(path).exists());
            println!("a slug kept from before the move, {open}, finds {found:?}");
            assert_eq!(found.as_deref(), Some(view.open_element.as_ref().unwrap().slug.as_str()));
            // The previews moved with their elements: the rows name them where
            // they are, no picture stays under the old folder, and the
            // preview pass after the move makes none again.
            let missing = preview_paths(&conn).into_iter().filter(|path| !thumbs.join(path).is_file()).count();
            let in_old = preview_paths(&conn).into_iter().filter(|path| path.starts_with(LEGACY_ELEMENTS_DIR)).count();
            println!("pictures: whole folder {}, {} moved one by one, {} already in place", report.derived.whole_folder, report.derived.moved, report.derived.dropped);
            println!("preview paths: {} in the old folder, {} missing (before the move {}); thumbs/{LEGACY_ELEMENTS_DIR} there: {}", in_old, missing, missing_before, thumbs.join(LEGACY_ELEMENTS_DIR).exists());
            let again = mine_lib::storage::derived_preview::reconcile_all_previews(&conn, &vault).unwrap();
            println!("preview pass after the move: checked {} ready {} made again {} failed {}", again.checked, again.ready, again.regenerated, again.failed.len());
            assert!(differ.is_empty());
            assert_eq!(kept, ids_before.len());
            assert_eq!((in_old, missing, again.regenerated), (0, missing_before, 0));
            assert!(!thumbs.join(LEGACY_ELEMENTS_DIR).exists());
        }
        other => panic!("MINE_MOVE_PHASE is index or move, not {other:?}"),
    }
}
