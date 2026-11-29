//! Commands of the copies of the editor's text that did not reach its note
//! (SPEC_EDITING.md, Л3.10). Thin: the files are `storage::edit_recovery`.
//!
//! A session keeps its text with [`keep_unsaved_edits`] and lets the copy
//! go with [`discard_unsaved_edits`] once its text is in the file. While the
//! session lives the registry of sessions holds the copy, and no notice
//! names it; when the session ends with a copy, the tabs of its space hear
//! `edit-recovery-changed`, and the space's notice lists it
//! ([`list_edit_recovery`]) until the person closes it
//! ([`dismiss_edit_recovery`]).
//!
//! A copy is kept even while the space's identity is not read yet
//! (SPEC_VAULT_LIFECYCLE.md, П22а): it is the person's text, not derived
//! data, and not keeping it would lose the text.

use std::collections::BTreeSet;
use std::path::PathBuf;

use serde::Deserialize;
use tauri::{AppHandle, State, Webview};

use super::space_events;
use super::state::{tab_space, AppState, CommandError};
use crate::domain::vault::validate_slug;
use crate::storage::edit_recovery::{self, KeptEdits, UnsavedReason};
use crate::storage::note_edit;

/// The event that tells the tabs of a space its copies changed: a session
/// ended with one (Л3.10).
pub const EDIT_RECOVERY_CHANGED_EVENT: &str = "edit-recovery-changed";

/// What [`keep_unsaved_edits`] keeps.
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct KeepUnsavedEditsParams {
    /// The note the session edits.
    pub slug: String,
    /// The editor's text, as a write would send it.
    pub body: String,
    pub reason: UnsavedReason,
    /// The session's copy, after its first keep; `None` makes one.
    pub copy: Option<String>,
}

fn internal(error: &anyhow::Error) -> CommandError {
    CommandError::Internal(format!("{error:#}"))
}

/// The derived store of the calling tab's space and the space's id.
fn tab_store(state: &AppState, webview: &Webview) -> Result<(String, PathBuf), CommandError> {
    let space = tab_space(state, webview)?;
    let layout = space.layout()?;
    Ok((space.vault_id().to_string(), layout.derived_root().to_path_buf()))
}

/// Keep the editor's text of the note `params.slug` whose write did not
/// reach the file (Л3.10), and answer the copy's name. The first keep of a
/// session makes the copy and writes a line to the log: the note's path in
/// the space, the copy and the reason, never the text.
#[tauri::command(async, rename_all = "snake_case")]
pub fn keep_unsaved_edits(
    webview: Webview,
    state: State<'_, AppState>,
    params: KeepUnsavedEditsParams,
) -> Result<String, CommandError> {
    validate_slug(&params.slug).map_err(|error| CommandError::Internal(error.to_string()))?;
    let (_, derived_root) = tab_store(&state, &webview)?;
    let kept = edit_recovery::keep(
        &derived_root,
        &params.slug,
        &params.body,
        params.reason,
        params.copy.as_deref(),
        std::time::SystemTime::now(),
    )
    .map_err(|error| internal(&error))?;
    if kept.created {
        log_kept(&params.slug, &kept.copy, params.reason);
    }
    state
        .edit_sessions
        .hold_copy(webview.label(), &params.slug, Some(kept.copy.clone()));
    Ok(kept.copy)
}

/// The log line of a new copy (Л3.10).
fn log_kept(slug: &str, copy: &str, reason: UnsavedReason) {
    log::warn!(
        "kept the unsaved edits of {} in {}/{copy}: {}",
        edit_recovery::note_path(slug),
        edit_recovery::EDIT_RECOVERY_DIR,
        reason.tag()
    );
}

/// The text of the session's copy `copy` is in its note now: the copy goes
/// (Л3.10).
#[tauri::command(async, rename_all = "snake_case")]
pub fn discard_unsaved_edits(
    webview: Webview,
    state: State<'_, AppState>,
    slug: String,
    copy: String,
) -> Result<(), CommandError> {
    let (_, derived_root) = tab_store(&state, &webview)?;
    edit_recovery::discard(&derived_root, &copy).map_err(|error| internal(&error))?;
    state.edit_sessions.hold_copy(webview.label(), &slug, None);
    Ok(())
}

/// The copies of the calling tab's space the notice names (Л3.10): those no
/// live session holds and the notice did not name before. A copy whose text
/// its note holds now goes.
#[tauri::command(async, rename_all = "snake_case")]
pub fn list_edit_recovery(webview: Webview, state: State<'_, AppState>) -> Result<Vec<KeptEdits>, CommandError> {
    let space = tab_space(&state, &webview)?;
    let layout = space.layout()?;
    let held = state.edit_sessions.held_copies(space.vault_id());
    Ok(edit_recovery::list(layout.derived_root(), &held, |slug| {
        validate_slug(slug).ok()?;
        note_edit::note_body_state(&layout, slug).ok().map(|state| state.body)
    }))
}

/// The person closed the notice naming `copies`: it does not name them
/// again; they stay on disk (Л3.10).
#[tauri::command(async, rename_all = "snake_case")]
pub fn dismiss_edit_recovery(
    webview: Webview,
    state: State<'_, AppState>,
    copies: Vec<String>,
) -> Result<(), CommandError> {
    // The record of what was named goes to the derived store
    // (SPEC_VAULT_LIFECYCLE.md, П22а).
    tab_space(&state, &webview)?.may_write()?;
    let (_, derived_root) = tab_store(&state, &webview)?;
    edit_recovery::dismiss(&derived_root, &copies).map_err(|error| internal(&error))
}

/// Sessions of these spaces ended with a copy of their text: their tabs
/// list the copies again (Л3.10).
pub fn announce_released(app: &AppHandle, spaces: impl IntoIterator<Item = String>) {
    for vault_id in spaces.into_iter().collect::<BTreeSet<_>>() {
        space_events::emit_to_space(app, &vault_id, EDIT_RECOVERY_CHANGED_EVENT, ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Л3.10: a new copy writes one line to the log with the note's path in
    /// the space and the reason, and nothing of the text.
    #[test]
    fn a_new_copy_is_logged_without_its_text() {
        let log = crate::test_log::capture();
        log_kept("Elements/Plan", "Plan (edits from Mine 2026-11-29 14.03.12).md", UnsavedReason::Conflict);
        assert_eq!(
            log.lines(),
            [(
                log::Level::Warn,
                "kept the unsaved edits of Elements/Plan.md in edit-recovery/Plan (edits from Mine 2026-11-29 14.03.12).md: conflict"
                    .to_string()
            )]
        );
    }
}
