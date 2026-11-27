//! Commands of the editor of the open element (SPEC_EDITING.md, Л2.8, Л3.3,
//! Л4.1). Thin: the steps are in `storage::note_edit`. Also the deferred
//! preview of edited notes (Л3.3 step 8).

use std::collections::BTreeMap;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, State, Webview};

use super::edit_sessions;
use super::state::AppState;
use crate::domain::vault::VaultLayout;
use crate::storage::index::IndexedElement;
use crate::storage::note_edit::{
    self, NoteBodyState, NoteEditError, NoteSaveError, SaveNoteBodyParams, SavedNoteBody,
};
use crate::storage::db;

/// How long after the last save of a note its preview waits (Л3.3 step 8):
/// typing writes several times a second, the preview is made once it rests.
pub const EDIT_PREVIEW_IDLE_MS: u64 = 3000;

/// When the preview of a saved note is made (Л3.3 step 8, Л3.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PreviewDue {
    /// The save changed the element's pictures: the feed and every picture
    /// made from the element follow it at once (решение пользователя
    /// 09.11.2026).
    Now,
    /// New words over the same pictures: the preview waits for the note to
    /// rest.
    WhenRested,
}

/// The layout of the calling tab's space and the space's id.
fn tab_vault(state: &AppState, webview: &Webview) -> Option<(String, VaultLayout)> {
    let space = state.space_for(webview.label())?;
    let layout = space.layout().ok()?;
    Some((space.vault_id().to_string(), layout))
}

/// Check that the calling tab may edit the note `slug` and give its element
/// (Л2.8); a success opens the tab's edit session of the note (Л3.9). A
/// refusal is logged.
#[tauri::command(rename_all = "snake_case")]
pub async fn begin_note_edit(
    webview: Webview,
    state: State<'_, AppState>,
    slug: String,
) -> Result<IndexedElement, NoteEditError> {
    let checked = async {
        let (vault_id, vault) = tab_vault(&state, &webview).ok_or(NoteEditError::NoVault)?;
        let note = slug.clone();
        let element = tauri::async_runtime::spawn_blocking(move || {
            let conn = db::open_or_create(&vault.index_db_path()).map_err(NoteEditError::internal)?;
            note_edit::begin_note_edit(&conn, &vault, &note)
        })
        .await
        .map_err(|error| NoteEditError::internal(format!("the edit check failed: {error}")))??;
        Ok((vault_id, element))
    };
    let (vault_id, element) = checked.await.map_err(|error| refused_edit(&slug, error))?;
    state.edit_sessions.begin(webview.label(), &vault_id, &slug);
    Ok(element)
}

/// Log a refusal of `begin_note_edit` at info with the note's slug and the
/// kind of the refusal, and give it back: the log tells why an open element
/// stayed in reading (Л2.8). Nothing of the note's text, of its file name or
/// of an internal message goes to the log.
fn refused_edit(slug: &str, error: NoteEditError) -> NoteEditError {
    log::info!("begin_note_edit refused for {slug}: {}", error.kind());
    error
}

/// The body of the note `slug` on disk and its hash (Л4.1).
#[tauri::command(rename_all = "snake_case")]
pub async fn note_body_state(
    webview: Webview,
    state: State<'_, AppState>,
    slug: String,
) -> Result<NoteBodyState, NoteEditError> {
    let (_, vault) = tab_vault(&state, &webview).ok_or(NoteEditError::NoVault)?;
    tauri::async_runtime::spawn_blocking(move || note_edit::note_body_state(&vault, &slug))
        .await
        .map_err(|error| NoteEditError::internal(format!("reading the note failed: {error}")))?
}

async fn save_note_body_unannounced(
    webview: &Webview,
    app: &AppHandle,
    state: &AppState,
    params: SaveNoteBodyParams,
) -> Result<SavedNoteBody, NoteSaveError> {
    let (vault_id, vault) = tab_vault(state, webview).ok_or(NoteSaveError::NoVault)?;
    let preview_vault = vault.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        // The folder of elements stays put while the note is written
        // (SPEC_ELEMENT_NAMING.md, ЭН7.5).
        let _hold = crate::storage::element_folder::hold_shared(&vault).map_err(NoteSaveError::internal)?;
        let conn = db::open_or_create(&vault.index_db_path()).map_err(NoteSaveError::internal)?;
        note_edit::save_note_body(&conn, &vault, &params)
    })
    .await
    .map_err(|error| NoteSaveError::internal(format!("the save failed: {error}")))??;
    if !saved.unchanged {
        let slug = saved.element.slug.as_str();
        if let Some(body_hash) = saved.element.body_hash.as_deref() {
            edit_sessions::announce_note(app, &vault_id, slug, body_hash, webview.label());
        }
        let due = if saved.pictures_changed {
            PreviewDue::Now
        } else {
            PreviewDue::WhenRested
        };
        schedule_preview(app, &vault_id, preview_vault, slug, due);
    }
    Ok(saved)
}

/// Save the body of a note from the editor (Л3.3):
/// [`save_note_body_unannounced`], then the other tabs of the space hear of
/// the change (SPEC_TABS.md, В15) unless nothing was written.
#[tauri::command(rename_all = "snake_case")]
pub async fn save_note_body(
    webview: Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: SaveNoteBodyParams,
) -> Result<SavedNoteBody, NoteSaveError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let outcome = save_note_body_unannounced(&webview, &app, &state, params).await;
    if outcome.as_ref().is_ok_and(|saved| !saved.unchanged) {
        announcing.send(Vec::new());
    }
    outcome
}

/// A preview waiting for its note to rest.
#[derive(Debug, Clone)]
struct PendingPreview {
    vault: VaultLayout,
    due: Instant,
}

/// The previews waiting, by space id and note slug, and whether a worker
/// makes them.
#[derive(Debug, Default)]
struct PreviewQueue {
    pending: BTreeMap<(String, String), PendingPreview>,
    worker: bool,
}

impl PreviewQueue {
    /// The note `slug` of `vault_id` was saved at `now`: its preview is due
    /// [`EDIT_PREVIEW_IDLE_MS`] after the last save, or at once for a save
    /// that changed the element's pictures. A preview already due stays due: a
    /// save of new words right after one of a picture does not put the
    /// picture off.
    fn schedule(&mut self, vault_id: &str, vault: VaultLayout, slug: &str, now: Instant, due: PreviewDue) {
        let key = (vault_id.to_string(), slug.to_string());
        let due = match due {
            PreviewDue::Now => now,
            PreviewDue::WhenRested => now + Duration::from_millis(EDIT_PREVIEW_IDLE_MS),
        };
        let due = match self.pending.get(&key) {
            Some(waiting) if waiting.due <= now => waiting.due,
            _ => due,
        };
        self.pending.insert(key, PendingPreview { vault, due });
    }

    /// The session of the note ended: its preview is due now, if it waits.
    fn make_due(&mut self, vault_id: &str, slug: &str, now: Instant) {
        if let Some(pending) = self.pending.get_mut(&(vault_id.to_string(), slug.to_string())) {
            pending.due = pending.due.min(now);
        }
    }

    /// Take the previews due by `now`.
    fn take_due(&mut self, now: Instant) -> Vec<(VaultLayout, String)> {
        let due: Vec<(String, String)> = self
            .pending
            .iter()
            .filter(|(_, pending)| pending.due <= now)
            .map(|(key, _)| key.clone())
            .collect();
        due.into_iter()
            .filter_map(|key| self.pending.remove(&key).map(|pending| (pending.vault, key.1)))
            .collect()
    }

    /// When the next preview is due.
    fn next_due(&self) -> Option<Instant> {
        self.pending.values().map(|pending| pending.due).min()
    }
}

/// The deferred previews of edited notes (Л3.3 step 8).
#[derive(Debug, Default)]
pub struct EditPreviews {
    queue: Mutex<PreviewQueue>,
    /// Signalled when a preview is scheduled or made due.
    changed: Condvar,
}

impl EditPreviews {
    fn queue(&self) -> MutexGuard<'_, PreviewQueue> {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Make the preview of the note `slug` when `due` says (Л3.3 step 8).
fn schedule_preview(app: &AppHandle, vault_id: &str, vault: VaultLayout, slug: &str, due: PreviewDue) {
    let previews = &app.state::<AppState>().edit_previews;
    let start_worker = {
        let mut queue = previews.queue();
        queue.schedule(vault_id, vault, slug, Instant::now(), due);
        !std::mem::replace(&mut queue.worker, true)
    };
    previews.changed.notify_all();
    if !start_worker {
        return;
    }
    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name("edit-previews".into())
        .spawn(move || preview_worker(&handle));
    if let Err(error) = spawned {
        log::warn!("cannot start the preview worker of edited notes: {error}");
        previews.queue().worker = false;
    }
}

/// The edit session of the note `slug` ended: its preview is made now.
pub fn make_preview_due(app: &AppHandle, vault_id: &str, slug: &str) {
    let previews = &app.state::<AppState>().edit_previews;
    previews.queue().make_due(vault_id, slug, Instant::now());
    previews.changed.notify_all();
}

/// Mine is quitting: make every waiting preview now, after the flush of the
/// edit sessions (Л3.9).
pub fn make_waiting_previews(app: &AppHandle) {
    let state = app.state::<AppState>();
    let waiting = {
        let mut queue = state.edit_previews.queue();
        let all: Vec<(String, String)> = queue.pending.keys().cloned().collect();
        for (vault_id, slug) in &all {
            queue.make_due(vault_id, slug, Instant::now());
        }
        queue.take_due(Instant::now())
    };
    for (vault, slug) in waiting {
        make_preview(app, &vault, &slug);
    }
}

/// Make the previews as they fall due, until none waits.
fn preview_worker(app: &AppHandle) {
    let previews = &app.state::<AppState>().edit_previews;
    loop {
        let due = {
            let mut queue = previews.queue();
            loop {
                let now = Instant::now();
                let Some(next) = queue.next_due() else {
                    queue.worker = false;
                    return;
                };
                if next <= now {
                    break queue.take_due(now);
                }
                queue = previews
                    .changed
                    .wait_timeout(queue, next - now)
                    .map_or_else(|poisoned| poisoned.into_inner().0, |(queue, _)| queue);
            }
        };
        for (vault, slug) in due {
            make_preview(app, &vault, &slug);
        }
    }
}

/// Make the pictures of the note `slug` and tell the space's tabs.
fn make_preview(app: &AppHandle, vault: &VaultLayout, slug: &str) {
    if !app.state::<AppState>().is_open_root(vault.root()) {
        return;
    }
    let made = db::open_or_create(&vault.index_db_path())
        .and_then(|conn| note_edit::generate_note_preview(&conn, vault, slug));
    match made {
        Ok(Some(pictures)) if pictures.changed => {
            super::space_events::announce_to_vault(
                app,
                vault,
                "thumb:updated",
                super::elements::ThumbUpdatedPayload {
                    slug: slug.to_string(),
                    is_text: pictures.is_text,
                },
            );
        }
        Ok(_) => {}
        Err(error) => log::warn!("the preview of edited '{slug}' was not made: {error:#}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout() -> VaultLayout {
        VaultLayout::new(std::path::PathBuf::from("/spaces/A"))
    }

    /// Л2.8: a refusal of `begin_note_edit` reaches the log at info with the
    /// note and the kind of the refusal, and nothing else of it.
    #[test]
    fn a_refused_edit_is_logged_with_its_kind() {
        let log = crate::test_log::capture();
        let refusals = [
            NoteEditError::NoVault,
            NoteEditError::InCloud {
                file_name: "Note.md".into(),
            },
            NoteEditError::ReadOnly {
                file_name: "Note.md".into(),
            },
            NoteEditError::SourceNotFound {
                source_slug: "Elements/Note".into(),
            },
            NoteEditError::NotAnElement {
                source_slug: "Elements/Note".into(),
            },
            NoteEditError::internal("cannot open /Users/someone/space/.mine/index.db"),
        ];
        let mut kinds = Vec::new();
        for refusal in refusals {
            let tag = serde_json::to_value(&refusal).unwrap()["kind"].as_str().unwrap().to_string();
            assert_eq!(refusal.kind(), tag);
            kinds.push(refused_edit("Elements/Note", refusal).kind());
        }
        assert_eq!(
            log.lines(),
            kinds
                .iter()
                .map(|kind| (log::Level::Info, format!("begin_note_edit refused for Elements/Note: {kind}")))
                .collect::<Vec<_>>()
        );
    }

    /// Л3.3 step 8: each save puts the preview off by the idle time, the end
    /// of the session makes it due at once, and a preview is taken once.
    #[test]
    fn a_preview_waits_for_the_note_to_rest() {
        let mut queue = PreviewQueue::default();
        let start = Instant::now();
        let idle = Duration::from_millis(EDIT_PREVIEW_IDLE_MS);
        queue.schedule("space-x", layout(), "Note", start, PreviewDue::WhenRested);
        queue.schedule("space-x", layout(), "Note", start + Duration::from_millis(1000), PreviewDue::WhenRested);
        assert_eq!(queue.next_due(), Some(start + Duration::from_millis(1000) + idle));
        assert!(queue.take_due(start + idle).is_empty(), "a save did not put the preview off");
        let due = queue.take_due(start + Duration::from_millis(1000) + idle);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].1, "Note");
        assert!(queue.take_due(start + idle * 10).is_empty(), "the preview was made twice");

        queue.schedule("space-x", layout(), "Other", start, PreviewDue::WhenRested);
        queue.make_due("space-x", "Other", start);
        queue.make_due("space-x", "Unknown", start);
        assert_eq!(queue.take_due(start).len(), 1);
        assert_eq!(queue.next_due(), None);
    }

    /// Л3.7 (решение пользователя 09.11.2026): a save that changed the
    /// element's pictures has its preview due at once, and a save of words
    /// right after it does not put that preview off; words alone still wait
    /// for the note to rest.
    #[test]
    fn a_save_that_changes_the_pictures_is_drawn_at_once() {
        let mut queue = PreviewQueue::default();
        let start = Instant::now();
        let idle = Duration::from_millis(EDIT_PREVIEW_IDLE_MS);
        queue.schedule("space-x", layout(), "Note", start, PreviewDue::Now);
        assert_eq!(queue.next_due(), Some(start));
        queue.schedule("space-x", layout(), "Note", start + Duration::from_millis(5), PreviewDue::WhenRested);
        assert_eq!(queue.next_due(), Some(start), "words after a picture put the picture off");
        assert_eq!(queue.take_due(start + Duration::from_millis(5)).len(), 1);

        queue.schedule("space-x", layout(), "Note", start, PreviewDue::WhenRested);
        assert_eq!(queue.next_due(), Some(start + idle));
        queue.schedule("space-x", layout(), "Note", start + Duration::from_millis(5), PreviewDue::Now);
        assert_eq!(queue.next_due(), Some(start + Duration::from_millis(5)));
    }

    /// The previews of two spaces with the same slug are apart.
    #[test]
    fn previews_are_kept_per_space() {
        let mut queue = PreviewQueue::default();
        let start = Instant::now();
        queue.schedule("space-x", layout(), "Note", start, PreviewDue::WhenRested);
        queue.schedule("space-y", layout(), "Note", start, PreviewDue::WhenRested);
        queue.make_due("space-x", "Note", start);
        assert_eq!(queue.take_due(start).len(), 1);
        assert_eq!(queue.pending.len(), 1);
    }
}
