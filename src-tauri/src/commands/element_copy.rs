// Copies of elements in another space (SPEC_OUTSIDE_WINDOW.md, «Копия в
// другое пространство»; decision of the user 02.12.2026): dropped on a window
// of another space, or chosen in `Copy to Space`. The copying itself is
// `storage/element_copy.rs`; here the two spaces are found and locked, one at
// a time, and their tabs hear of the change.

use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};

use super::spaces::OpenSpace;
use super::state::{AppState, CommandError};
use crate::domain::collection::{normalize_collection_ref, validate_collection_ref};
use crate::domain::vault::VaultLayout;
use crate::storage::element_copy::{copy_element, ElementCopy, ElementCopyError};

/// What came of a copy of elements into a space.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ElementsCopied {
    /// The elements written in the target space.
    pub copied: u32,
    /// The elements the target space already held: not copied again; a drop
    /// on a collection connected them to it.
    pub already_there: u32,
    /// The name of the target space, for the notice.
    pub space_name: String,
}

/// Why elements were not copied. The elements copied before the failure stay.
#[derive(Debug, thiserror::Error, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ElementCopyFailure {
    /// The source or the target space is not open and cannot be opened.
    #[error("the space is not available")]
    SpaceUnavailable,
    /// The identity of the target space is still in iCloud: it is open for
    /// reading only (SPEC_VAULT_LIFECYCLE.md, П22а).
    #[error("the identity of the space at {path} is still in iCloud; nothing was copied")]
    SpaceIdentityInCloud { path: String },
    /// The collection dropped on has no page in the target space.
    #[error("the collection {collection} is not in the space")]
    CollectionNotFound { collection: String },
    /// Files of an element are in iCloud and not on this Mac: Mine asked
    /// iCloud for them.
    #[error("{} still in iCloud; Mine asked iCloud for them, copy again once they are here", .names.join(", "))]
    InCloud { names: Vec<String> },
    #[error("the element {slug} is not in the space")]
    NotFound { slug: String },
    #[error("{message}")]
    Internal { message: String },
}

impl From<CommandError> for ElementCopyFailure {
    fn from(error: CommandError) -> Self {
        match error {
            CommandError::NoVault => Self::SpaceUnavailable,
            CommandError::SpaceIdentityInCloud { path } => Self::SpaceIdentityInCloud { path },
            other => Self::Internal { message: other.to_string() },
        }
    }
}

impl From<super::state::IdentityInCloud> for ElementCopyFailure {
    fn from(error: super::state::IdentityInCloud) -> Self {
        Self::SpaceIdentityInCloud { path: error.path }
    }
}

impl From<ElementCopyError> for ElementCopyFailure {
    fn from(error: ElementCopyError) -> Self {
        match error {
            ElementCopyError::NotFound { slug } => Self::NotFound { slug },
            ElementCopyError::InCloud { names } => Self::InCloud { names },
            ElementCopyError::Internal(error) => Self::Internal { message: format!("{error:#}") },
        }
    }
}

/// The layout of an open space, read under its lock and let go.
fn layout_of(space: &OpenSpace) -> Result<VaultLayout, ElementCopyFailure> {
    let guard = space.vault_state.lock().map_err(|_| ElementCopyFailure::Internal { message: "vault state mutex poisoned".into() })?;
    guard.as_ref().map(|vs| vs.vault.clone()).ok_or(ElementCopyFailure::SpaceUnavailable)
}

/// Copy `slugs` of the space at `source` into the open space `target`, whose
/// identity the caller found read, in `collection` of the target or in none. The source's layout is read first
/// and its lock let go: only the target's lock is held while the copy is
/// written.
fn copy_into(
    source: &VaultLayout,
    target: &Arc<OpenSpace>,
    slugs: &[String],
    collection: Option<String>,
) -> Result<ElementsCopied, ElementCopyFailure> {
    let guard = target.vault_state.lock().map_err(|_| ElementCopyFailure::Internal { message: "vault state mutex poisoned".into() })?;
    let vs = guard.as_ref().ok_or(ElementCopyFailure::SpaceUnavailable)?;
    if vs.vault.root() == source.root() {
        return Err(ElementCopyFailure::Internal { message: "the elements are in this space already".into() });
    }
    let collection = collection.map(|value| normalize_collection_ref(&value)).filter(|value| !value.is_empty());
    if let Some(collection) = &collection {
        validate_collection_ref(collection).map_err(|message| ElementCopyFailure::Internal { message })?;
        super::channels::require_collection_page(&vs.conn, &vs.vault, collection)
            .map_err(|_| ElementCopyFailure::CollectionNotFound { collection: collection.clone() })?;
    }
    let mut copied = 0_u32;
    let mut already_there = 0_u32;
    for slug in slugs {
        match copy_element(source, &vs.conn, &vs.vault, slug, collection.as_deref())? {
            ElementCopy::Copied { .. } => copied += 1,
            ElementCopy::AlreadyThere { slug: existing } => {
                already_there += 1;
                // A drop on a collection connects the element the space holds.
                if let Some(collection) = &collection {
                    super::tags::set_element_membership(&vs.conn, &vs.vault, &existing, collection, true)?;
                }
            }
        }
    }
    let space_name = vs.vault.root().file_name().map_or_else(String::new, |name| name.to_string_lossy().into_owned());
    Ok(ElementsCopied { copied, already_there, space_name })
}

/// Elements dragged from a window of the space `from_vault_id` were let go
/// over this tab's page, of another space: copies of them here, in
/// `collection` of this space or in none. The other tabs of this space hear
/// of the change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn copy_elements_here(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    from_vault_id: String,
    slugs: Vec<String>,
    collection: Option<String>,
) -> Result<super::effects::Changed<ElementsCopied>, ElementCopyFailure> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let target = state.space_for(webview.label()).ok_or(ElementCopyFailure::SpaceUnavailable)?;
    let source = state.spaces.get(&from_vault_id).ok_or(ElementCopyFailure::SpaceUnavailable)?;
    let source = layout_of(&source)?;
    let outcome = copy_into(&source, &target, &slugs, collection)?;
    Ok(announcing.answer(outcome, Vec::new()))
}

/// `Copy to Space`: copies of `slugs` of this tab's space in the space
/// `to_vault_id`, open in a window or not. A space no window shows is opened
/// the way the app reopens a known space, its identity checked, and let go
/// after its grace period (SPEC_TABS.md, В8). Every tab of the target hears
/// of the change.
#[tauri::command(async, rename_all = "snake_case")]
pub fn copy_elements_to_space(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
    to_vault_id: String,
    slugs: Vec<String>,
) -> Result<ElementsCopied, ElementCopyFailure> {
    let source = state.space_for(webview.label()).ok_or(ElementCopyFailure::SpaceUnavailable)?;
    let source = layout_of(&source)?;
    let lease = super::vault::lease_known_space(&app, &to_vault_id)?;
    // A space opened by the identity its folder is listed with is not
    // written until the identity is read (SPEC_VAULT_LIFECYCLE.md, П22а).
    lease.space().may_write()?;
    let outcome = copy_into(&source, lease.space(), &slugs, None)?;
    super::effects::space_changed_in(&app, lease.space());
    Ok(outcome)
}
