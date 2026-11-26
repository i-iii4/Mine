//! The open element's associations (SPEC_ELEMENT_ASSOCIATIONS.md): a thin read of
//! `storage::element_associations` on the tab's space.

use tauri::{AppHandle, State};

use crate::commands::state::{ensure_vault_fresh, read_owned_projection, tab_layout, AppState, CommandError};
use crate::domain::vault::validate_slug;
use crate::storage::element_associations::{self, ElementAssociations};

/// The elements related to the element `slug` by author, site and address.
/// `exclude_slugs` are the element's Related notes, which it already shows.
#[tauri::command(rename_all = "snake_case")]
pub async fn list_element_associations(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    slug: String,
    exclude_slugs: Vec<String>,
) -> Result<ElementAssociations, CommandError> {
    validate_slug(&slug).map_err(|e| CommandError::Internal(e.to_string()))?;
    let vault = tab_layout(&state, &webview)?;
    ensure_vault_fresh(&app, vault.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || -> Result<ElementAssociations, CommandError> {
        read_owned_projection(&app, &vault, |conn| {
            element_associations::read_element_associations(conn, &slug, &exclude_slugs)
        })
    })
    .await
    .map_err(|error| {
        CommandError::Internal(format!("list_element_associations task join failed: {error}"))
    })?
}
