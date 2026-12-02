// When the app converts the notes of a space to the form in which an
// element's media stands in the text, and what it tells its tabs
// (SPEC_NOTE_BODY_CONTENT.md, МТ9.3, МТ9.6).
//
// A thin layer: which notes are converted, the steps for one note, the
// copies of earlier bytes are in `storage::note_format`. Only the app
// converts: in the background, a note at a time, after the opening of a space
// has brought its index up to the files and after every pass over the space
// that wrote a note of the earlier form. The person sees nothing: no window,
// notice or question; what happened and why not goes to the log.
//
// The whole of it stands behind one switch,
// `storage::note_format::NOTE_FORMAT_CONVERSION_ENABLED`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use tauri::{AppHandle, Manager};

use crate::commands::effects::VaultChangedPayload;
use crate::commands::state::AppState;
use crate::domain::vault::VaultLayout;
use crate::storage::feed_changes::{FeedRecording, FeedWrites};
use crate::storage::note_format::{self, ConversionChecks, Left, Pass, PassReport, Pictures};
use crate::storage::{db, element_folder, icloud_downloads};

/// The spaces a pass runs for, each with whether another reason came
/// meanwhile: one pass a space at a time, and one more after it.
static RUNNING: Mutex<Option<HashMap<PathBuf, bool>>> = Mutex::new(None);

fn running() -> std::sync::MutexGuard<'static, Option<HashMap<PathBuf, bool>>> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The opening of a space brought its index up to the files: go through the
/// queue (МТ9.3). Returns at once; the pass runs on a thread of its own, so
/// neither the index nor the feed waits for it.
pub fn at_opening(app: &AppHandle, vault: &VaultLayout) {
    schedule(app, vault, "opening");
}

/// A pass over the space wrote the notes `written`: go through the queue
/// again when one of them is of the earlier form (a note arrived from
/// iCloud, an earlier clipper saved an element, a note was changed outside
/// Mine).
pub fn after_pass(app: &AppHandle, vault: &VaultLayout, written: &[String]) {
    if !note_format::NOTE_FORMAT_CONVERSION_ENABLED || written.is_empty() {
        return;
    }
    let queued = db::open_or_create(&vault.index_db_path()).and_then(|conn| note_format::any_queued(&conn, written));
    match queued {
        Ok(true) => schedule(app, vault, "pass"),
        Ok(false) => {}
        Err(error) => log::warn!(
            "note format: the queue of {} was not read: {error:#}",
            vault.root().display()
        ),
    }
}

/// Start a pass for the space unless one runs; a reason that comes while a
/// pass runs is one more pass after it.
fn schedule(app: &AppHandle, vault: &VaultLayout, reason: &'static str) {
    if !note_format::NOTE_FORMAT_CONVERSION_ENABLED {
        return;
    }
    let root = vault.root().to_path_buf();
    {
        let mut running = running();
        let running = running.get_or_insert_with(HashMap::new);
        if let Some(again) = running.get_mut(&root) {
            *again = true;
            return;
        }
        running.insert(root.clone(), false);
    }
    let app = app.clone();
    let vault = vault.clone();
    let retired = root.clone();
    let spawned = std::thread::Builder::new().name("note-format".into()).spawn(move || {
        let mut reason = reason;
        loop {
            run(&app, &vault, reason);
            let mut running = running();
            let running = running.get_or_insert_with(HashMap::new);
            if running.get(&root).copied().unwrap_or(false) {
                running.insert(root.clone(), false);
                reason = "pass";
                continue;
            }
            running.remove(&root);
            return;
        }
    });
    if let Err(error) = spawned {
        running().get_or_insert_with(HashMap::new).remove(&retired);
        log::warn!("note format: cannot start a pass: {error}");
    }
}

/// One pass over the queue of the open space at `vault`'s folder.
fn run(app: &AppHandle, vault: &VaultLayout, reason: &str) {
    let root = vault.root().display().to_string();
    let state = app.state::<AppState>();
    let Some(space) = state.spaces.by_root(vault.root()) else {
        return;
    };
    // A space whose identity is not read yet is not written
    // (SPEC_VAULT_LIFECYCLE.md, П22а).
    if space.identity_presumed() {
        return;
    }
    let queue = db::open_or_create(&vault.index_db_path()).and_then(|conn| {
        if db::index_is_ready(&conn)? {
            note_format::queue(&conn, vault)
        } else {
            Ok(Vec::new())
        }
    });
    let queue = match queue {
        Ok(queue) if queue.is_empty() => return,
        Ok(queue) => queue,
        Err(error) => {
            log::warn!("note format: the queue of {root} was not read: {error:#}");
            return;
        }
    };

    let vault_id = space.vault_id().to_string();
    let unsaved_edit = |slug: &str| state.edit_sessions.note_has_unsaved(&vault_id, slug);
    let request_downloads = |paths: &[PathBuf]| {
        icloud_downloads::request_downloads(paths.iter().map(PathBuf::as_path));
    };
    let checks = ConversionChecks {
        unsaved_edit: &unsaved_edit,
        request_downloads: &request_downloads,
    };
    let recording = FeedRecording::start();
    let mut pass = Pass::new(vault, &checks);
    for slug in &queue {
        // The lock of the folder of elements comes before the session of
        // the space, as in the move of the folder: a move that waits for the
        // lock alone is let through between two notes
        // (SPEC_ELEMENT_NAMING.md, ЭН7.5).
        let hold = match element_folder::hold_shared(vault) {
            Ok(hold) => hold,
            Err(error) => {
                log::warn!("note format: {root} stops: {error:#}");
                break;
            }
        };
        // The session is held for one note: a command of a tab waits for
        // one write at most, and never writes the note between the read of
        // the conversion and its write.
        let session = space.vault_state.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(vs) = session.as_ref().filter(|vs| vs.vault.root() == vault.root()) else {
            break;
        };
        // Mine is quitting, or the folder of the space went away: the rest
        // of the queue waits for the next opening.
        if pass.convert(&hold, &vs.conn, slug).is_err_and(Left::ends_the_pass) {
            break;
        }
    }
    let report = pass.finish();
    if !report.converted.is_empty() {
        // Before any pass over the space can meet the written notes.
        note_format::settle_file_history(vault);
    }
    tell(app, vault, recording, &report);
    log::info!(
        "note format: pass over {root} ({reason}): {} in the queue, {} converted, left {:?}, {} asked from iCloud",
        queue.len(),
        report.converted.len(),
        report.left_by_reason(),
        report.asked_from_icloud
    );
}

/// After a pass that converted notes: the tabs of the space hear once which
/// elements changed (SPEC_INTEGRATION.md, «Список изменённых элементов»),
/// the notes open in an editor hear their new text, and the notes whose
/// preview could not be kept go to the preview queue. No `thumb:updated`
/// is sent for a kept preview: its pictures are the same.
fn tell(app: &AppHandle, vault: &VaultLayout, recording: FeedRecording, report: &PassReport) {
    let written = recording.finish();
    if report.converted.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    let Some(space) = state.spaces.by_root(vault.root()) else {
        return;
    };
    let elements = match written {
        FeedWrites::Nothing => Some(Vec::new()),
        FeedWrites::Unknown => None,
        FeedWrites::Rows(rows) => rows.told_by_element_rows().or_else(|| {
            db::open_read_only(&vault.index_db_path())
                .and_then(|conn| rows.elements(&conn))
                .unwrap_or_else(|error| {
                    log::warn!("note format: the changed elements could not be read, the feed is read in full: {error:#}");
                    None
                })
        }),
    };
    crate::commands::space_events::emit_to_space(
        app,
        space.vault_id(),
        "vault-changed",
        VaultChangedPayload {
            path: vault.root().to_string_lossy().into_owned(),
            renames: Vec::new(),
            elements,
        },
    );
    crate::commands::edit_sessions::announce_space_notes(app, &space);
    let to_make: Vec<String> = report
        .converted
        .iter()
        .filter(|converted| converted.pictures == Pictures::ToMake)
        .map(|converted| converted.slug.clone())
        .collect();
    if !to_make.is_empty() {
        if let Err(error) = super::preview_reconcile::schedule_preview_reconcile(app, vault.clone(), to_make, false) {
            log::warn!("note format: the previews of converted notes were not queued: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    /// Every way into a pass asks the one switch first, and nothing else in
    /// the app starts the conversion.
    #[test]
    fn every_pass_of_the_app_stands_behind_the_one_switch() {
        let source = include_str!("note_format.rs");
        let code = &source[..source.find("#[cfg(test)]").unwrap()];
        // `run` is reached through `schedule` only.
        assert_eq!(code.matches("run(&app, &vault, reason)").count(), 1);
        for entry in ["fn schedule(", "pub fn after_pass("] {
            let body = &code[code.find(entry).unwrap()..];
            let first_statement = body[body.find('{').unwrap()..].trim_start_matches(['{', '\n', ' ']);
            assert!(
                first_statement.starts_with("if !note_format::NOTE_FORMAT_CONVERSION_ENABLED"),
                "{entry} asks the switch first"
            );
        }
        // The functions that write notes are called here and by the tools
        // of the check only.
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut callers = Vec::new();
        let mut folders = vec![root.clone()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(&folder).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    if ["Pass::new(", "convert_queue(", "roll_back("].iter().any(|call| text.contains(call)) {
                        callers.push(path.strip_prefix(&root).unwrap().to_string_lossy().into_owned());
                    }
                }
            }
        }
        callers.sort();
        assert_eq!(
            callers,
            ["commands/note_format.rs", "storage/note_format.rs", "storage/note_format/tests.rs"]
        );
    }
}
