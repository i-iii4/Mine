// When the app moves the folder of elements and what it tells its tabs
// (SPEC_ELEMENT_NAMING.md, ЭН7.2, ЭН7.4).
//
// A thin layer: the cases, the conditions and the move itself are in
// `storage::element_folder`. Only the app moves: in the background after the
// opening of a space has brought its index up to the files, and when the
// watcher sees the contents of `.mine/layout.json` arrive or the old folder
// appear at the space root. The person sees nothing: no window, notice or
// question; what happened and why not goes to the log.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::commands::effects::VaultChangedPayload;
use crate::commands::state::AppState;
use crate::domain::vault::VaultLayout;
use crate::storage::element_folder::{
    self as folder, ElementFolderMoveError, MoveCase, MoveChecks, MoveOutcome, MoveReport,
};
use crate::storage::{db, file_identity};
use mine_core::legacy_names::LEGACY_ELEMENTS_DIR;

/// The event the tabs of the space hear once the folder moved (ЭН7.4,
/// step 6).
pub const ELEMENT_FOLDER_MOVED_EVENT: &str = "element-folder-moved";

/// How long the watcher drops the folders and the layout after the move:
/// the rename and the write are Mine's own.
const OWN_MOVE_SUPPRESSION_MS: u64 = 1500;

/// Events of one change (a folder that appears with its files, a layout
/// written through a temp file) come together; the move looks once after.
const EVENT_WINDOW: Duration = Duration::from_millis(500);

/// `element-folder-moved`: every path of the space that started with `from`
/// starts with `to` now. A tab moves its open element, its scroll anchor and
/// its selection by it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ElementFolderMovedPayload {
    pub from: String,
    pub to: String,
}

/// The move after the opening of a space brought its index up to the files
/// (ЭН7.2), on the opening's own thread, before the passes of pictures
/// start. It takes one rename, one write of the layout and one transaction.
pub fn at_opening(app: &AppHandle, vault: &VaultLayout) {
    run(app, vault, "opening");
}

/// Whether the watcher's `path` is a reason to look at the move again: the
/// layout file, or the old folder at the space root (ЭН7.2).
#[must_use]
pub fn is_move_event(vault: &VaultLayout, path: &Path) -> bool {
    path == vault.write_layout_path() || path == vault.root().join(LEGACY_ELEMENTS_DIR)
}

/// The spaces whose move waits for its event window.
static PENDING: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

/// The watcher saw a reason (`is_move_event`): after the window, look again.
pub fn on_event(app: &AppHandle, vault: &VaultLayout) {
    let root = vault.root().to_path_buf();
    if !PENDING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get_or_insert_with(HashSet::new)
        .insert(root.clone())
    {
        return;
    }
    let retired = root.clone();
    let app = app.clone();
    let vault = vault.clone();
    let spawned = std::thread::Builder::new()
        .name("element-folder-event".into())
        .spawn(move || {
            std::thread::sleep(EVENT_WINDOW);
            PENDING
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get_or_insert_with(HashSet::new)
                .remove(&root);
            run(&app, &vault, "event");
        });
    if let Err(error) = spawned {
        PENDING
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get_or_insert_with(HashSet::new)
            .remove(&retired);
        log::warn!("cannot look at the folder of elements again: {error}");
    }
}

/// One pass of the move for the open space at `vault`'s folder.
fn run(app: &AppHandle, vault: &VaultLayout, reason: &str) {
    let root = vault.root().display().to_string();
    match folder::classify(vault) {
        Ok(case) if case.moves() => {}
        Ok(MoveCase::Moved) => {
            settle_space(app, vault, reason);
            return;
        }
        // The layout's contents are in iCloud: a space this Mac's copy says
        // moved already is settled without waiting for them.
        Ok(MoveCase::InCloud) if folder::moved_already(vault).unwrap_or(false) => {
            settle_space(app, vault, reason);
            return;
        }
        Ok(case) => {
            log_case(&root, case, reason);
            return;
        }
        Err(error) => {
            log::warn!("the folder of elements of {root} was not looked at: {error}");
            return;
        }
    }
    if !index_ready(vault) {
        log::info!("the folder of elements of {root} waits ({reason}): the index is not up to the files yet");
        return;
    }
    match move_space(app, vault) {
        Ok(Some(report)) => {
            // Step 8: the history of files knows each move by the file's
            // physical key and brings links by full path along.
            if let Err(error) = file_identity::reconcile(vault) {
                log::warn!("the history of files of {root} did not follow the move: {error:#}");
            }
            // Step 9.
            log::info!(
                "the folder of elements of {root} moved (case {}, {}): {} files, {} left in {LEGACY_ELEMENTS_DIR}/ under a taken name; pictures: folder whole {}, {} files moved, {} already in place",
                report.case.letter(),
                reason,
                report.files,
                report.left.len(),
                report.derived.whole_folder,
                report.derived.moved,
                report.derived.dropped
            );
            for path in &report.left {
                log::info!("the folder of elements of {root}: {path} stays, its name is taken");
            }
        }
        Ok(None) => {}
        Err(error) => log::warn!("the folder of elements of {root} did not move: {error}"),
    }
}

/// Steps 2–7 for the open space: the lock alone, then its session, then the
/// move and the news to the tabs, before both are let go.
fn move_space(app: &AppHandle, vault: &VaultLayout) -> Result<Option<MoveReport>, ElementFolderMoveError> {
    let root = vault.root().display().to_string();
    let state = app.state::<AppState>();
    let Some(space) = state.spaces.by_root(vault.root()) else {
        log::info!("the folder of elements of {root} waits: the space is not open");
        return Ok(None);
    };
    let hold = folder::hold_exclusive(vault)?;
    let mut session = space.vault_state.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(vs) = session.as_mut() else {
        log::info!("the folder of elements of {root} waits: the space has no session");
        return Ok(None);
    };
    if vs.vault.root() != vault.root() {
        return Ok(None);
    }
    let vault_id = space.vault_id().to_string();
    let unsaved = || state.edit_sessions.space_has_unsaved(&vault_id);
    let checks = MoveChecks { unsaved_edits: &unsaved };
    let (from, to) = MoveReport::prefixes();
    let _ = state.suppress_paths(
        [
            vs.vault.root().join(LEGACY_ELEMENTS_DIR),
            vs.vault.root().join(mine_core::domain::vault::DEFAULT_ELEMENTS_DIR),
            vs.vault.write_layout_path(),
        ],
        Duration::from_millis(OWN_MOVE_SUPPRESSION_MS),
    );
    let report = match folder::move_locked(&hold, &vs.vault, &vs.conn, &checks)? {
        MoveOutcome::Moved(report) => report,
        MoveOutcome::Nothing(case) => {
            log_case(&root, case, "checked under the lock");
            return Ok(None);
        }
        MoveOutcome::Waits(wait) => {
            log::info!("the folder of elements of {root} waits for the next reason: {wait:?}");
            return Ok(None);
        }
    };
    vs.vault = vs.vault.clone().with_write_layout(report.layout.clone());
    // Step 6: the sessions of the notes, the saved tabs and the loaded
    // pages follow, and the feed reads again.
    state.edit_sessions.rename_prefix(&vault_id, &from, &to);
    crate::tabs::element_folder_moved(app, &vault_id, &from, &to);
    crate::commands::space_events::emit_to_space_root(
        app,
        vault.root(),
        ELEMENT_FOLDER_MOVED_EVENT,
        ElementFolderMovedPayload { from, to },
    );
    crate::commands::space_events::emit_to_space_root(
        app,
        vault.root(),
        "vault-changed",
        VaultChangedPayload::from_outside(vault.root().to_string_lossy().into_owned()),
    );
    // Step 7.
    drop(session);
    drop(hold);
    Ok(Some(report))
}

/// A space that moved already: pictures and index paths left under the old
/// folder go to the new one, under the lock alone and the session, and the
/// tabs read the feed again ([`folder::settle_moved`]).
fn settle_space(app: &AppHandle, vault: &VaultLayout, reason: &str) {
    let root = vault.root().display().to_string();
    let state = app.state::<AppState>();
    let Some(space) = state.spaces.by_root(vault.root()) else { return };
    if !index_ready(vault) {
        return;
    }
    let needed = db::open_or_create(&vault.index_db_path()).is_ok_and(|conn| folder::needs_settling(vault, &conn));
    if !needed {
        return;
    }
    let settled = folder::hold_exclusive(vault).and_then(|hold| {
        let session = space.vault_state.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(vs) = session.as_ref().filter(|vs| vs.vault.root() == vault.root()) else {
            return Ok(None);
        };
        folder::settle_moved(&hold, &vs.vault, &vs.conn).map(Some)
    });
    match settled {
        Ok(Some(settled)) if settled.changed() => {
            log::info!(
                "the folder of elements of {root} settled ({reason}): pictures: folder whole {}, {} files moved, {} already in place; {} index paths now in Elements/",
                settled.derived.whole_folder,
                settled.derived.moved,
                settled.derived.dropped,
                settled.index_paths
            );
            crate::commands::space_events::emit_to_space_root(
                app,
                vault.root(),
                "vault-changed",
                VaultChangedPayload::from_outside(vault.root().to_string_lossy().into_owned()),
            );
        }
        Ok(_) => {}
        Err(error) => log::warn!("the folder of elements of {root} was not settled: {error}"),
    }
}

fn log_case(root: &str, case: MoveCase, reason: &str) {
    match case {
        MoveCase::TargetTaken => log::info!(
            "the folder of elements of {root} stays {LEGACY_ELEMENTS_DIR}/ (case Б, {reason}): Elements/ already holds files"
        ),
        MoveCase::NotAFolder => log::info!(
            "the folder of elements of {root} stays (case Ж, {reason}): {LEGACY_ELEMENTS_DIR} is a link or a file"
        ),
        MoveCase::InCloud => log::info!(
            "the folder of elements of {root} waits (case Е, {reason}): its layout is in iCloud and was asked for"
        ),
        _ => {}
    }
}

/// Whether the index of the space is up to its files: the move waits for
/// that, as the move of the collection order does.
#[must_use]
fn index_ready(vault: &VaultLayout) -> bool {
    db::open_or_create(&vault.index_db_path())
        .and_then(|conn| db::index_is_ready(&conn))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ЭН7.2: the watcher looks at the move again for the layout and for
    /// the old folder at the root, and for nothing else.
    #[test]
    fn the_reasons_to_look_again_are_the_layout_and_the_old_folder() {
        let vault = VaultLayout::new(PathBuf::from("/space"));
        assert!(is_move_event(&vault, &vault.write_layout_path()));
        assert!(is_move_event(&vault, &vault.root().join(LEGACY_ELEMENTS_DIR)));
        assert!(!is_move_event(&vault, &vault.root().join(LEGACY_ELEMENTS_DIR).join("Note.md")));
        assert!(!is_move_event(&vault, &vault.root().join("Elements")));
        assert!(!is_move_event(&vault, &vault.mine_dir().join("collection-order.json")));
    }

    /// ЭН7.4, step 6: the payload the tabs get names both starts of a path.
    #[test]
    fn the_tabs_hear_both_starts_of_a_moved_path() {
        let (from, to) = MoveReport::prefixes();
        let payload = serde_json::to_value(ElementFolderMovedPayload { from: from.clone(), to: to.clone() }).unwrap();
        assert_eq!(payload, serde_json::json!({ "from": from, "to": "Elements/" }));
    }
}
