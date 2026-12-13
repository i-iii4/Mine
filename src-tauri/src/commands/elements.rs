// Element commands: list, get, create, delete elements.
//
// Contract: SPEC_INTEGRATION.md#commands/elements

use anyhow::bail;
use crate::commands::edit_sessions::SessionFlush;
use crate::commands::feed_read_log::{self, FeedReadReason};
use crate::commands::merge_timing::{MergeStep, MergeTiming};
use crate::commands::effects::VaultChangedPayload;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use thiserror::Error;

use crate::commands::state::{
    tab_layout, ensure_vault_fresh, read_owned_projection, AppState, CommandError,
};
use crate::domain::element::{
    compute_body_hash, derive_element_kind, derive_title_fields, iter_file_references,
    iter_inline_media_references, parse_markdown_document, suggest_slug, ElementFile, FrontmatterType,
    normalize_attachment_reference, ElementKind, DateTime, FileReference, Frontmatter,
    ELEMENT_MERGE_SOURCE,
};
use crate::domain::collection::{normalize_collection_ref, validate_collection_ref};
use crate::domain::markdown::{
    remove_inline_media_reference_at_opener, remove_inline_media_references,
    remove_youtube_video_lines, rename_inline_media_references, replace_youtube_video_lines,
    retarget_markdown_destinations, retarget_wikilinks, youtube_video_line_ranges,
};
use crate::domain::source_patch::apply_element_changes;
use crate::markdown_selection::{RenderedBody, SelectionMappingError};
use mine_core::links::{link_file_part, NoteMoves};
use unicode_normalization::UnicodeNormalization;
use crate::domain::vault::{
    name_problem, normalize_filename_stem, normalize_typed_name, validate_slug, VaultLayout,
};
use crate::source_video_download::ElementFileKey;
use crate::storage::index::IndexedElement;
use crate::storage::primary_media::{self, primary_media, PrimaryMediaOrigin, PropertyChange, PropertyFile};
use crate::storage::source_mutation::{SourceFileWrite, SourceMutationError, StagedSourceMutation};
use crate::storage::note_links::{self, NoteLinkQuery, NoteLinkSuggestion};
use crate::storage::task_toggle::{self, TaskToggleError, ToggleTaskItemParams};
use crate::storage::{
    article_audio, element_folder, element_queries, db, derived_preview, files, index, media_refs,
    projection, reconcile, thumbnails,
};
use crate::util::append_startup_trace;

pub use crate::storage::projection::GridSnapshot;

#[derive(Debug, Clone, Deserialize, specta::Type)]
/// No `frontmatter_type`: a desktop capture ignores it, the content decides
/// what the element is (decision 044). A caller that still sends it is not
/// rejected; the value is ignored.
pub struct CreateElementParams {
    pub title: Option<String>,
    pub url: Option<String>,
    pub tags: Vec<String>,
    pub file_path: Option<String>,
    /// Markdown body for elements born from pasted text. Absent everywhere else.
    #[serde(default)]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct CreateMediaAssetElementParams {
    pub media_ref: String,
    pub target_tag: String,
    pub source_slug: Option<String>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct RenameMediaAssetParams {
    pub media_ref: String,
    pub new_stem: String,
}

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum MediaAssetReferenceKind {
    FrontmatterFile,
    BodyEmbed,
}

impl MediaAssetReferenceKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::FrontmatterFile => "frontmatter_file",
            Self::BodyEmbed => "body_embed",
        }
    }
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct RemoveMediaAssetFromElementParams {
    pub media_ref: String,
    pub source_slug: String,
    pub reference_kind: MediaAssetReferenceKind,
    /// The clicked image of a `body_embed`: how many `![` precede its own
    /// `![` in the element's body. `null` removes every image of the media.
    pub occurrence_index: Option<usize>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct ExtractTextSelectionParams {
    pub source_slug: String,
    pub target_tag: String,
    pub selected_text: String,
    pub first_markdown_block_start: usize,
    pub first_markdown_block_end: usize,
    pub source_body_hash: String,
    /// The editor's selection as exact source bytes (SPEC_EDITING.md, Л11.2).
    /// With it, `selected_text` and the first element range are not read and
    /// nothing is compared with rendered text: the new element takes the
    /// selected Markdown as written.
    #[serde(default)]
    pub source_range: Option<TextSourceRange>,
}

/// A selection made in the editor: exact byte offsets `[start, end)` of the source body (Л11.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
pub struct TextSourceRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct DeleteTextSelectionParams {
    pub source_slug: String,
    pub selected_text: String,
    pub first_markdown_block_start: usize,
    pub first_markdown_block_end: usize,
    pub source_body_hash: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct RenameElementResult {
    pub old_slug: String,
    pub new_slug: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum DeleteMediaAssetKind {
    Image,
    Video,
    Audio,
    Document,
    File,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DeleteElementMedia {
    pub path: String,
    pub file_name: String,
    pub kind: DeleteMediaAssetKind,
    pub referenced_by: Vec<String>,
    #[serde(skip_serializing)]
    #[specta(skip)]
    absolute_path: PathBuf,
    #[serde(skip_serializing)]
    #[specta(skip)]
    slug_owned_primary: bool,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DeleteElementPlan {
    pub slug: String,
    pub markdown_file: String,
    pub unused_media: Vec<DeleteElementMedia>,
    pub shared_media: Vec<DeleteElementMedia>,
}

/// What `delete_element` did (decision of 11.10.2026).
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DeleteElementOutcome {
    /// Whether the element's index row went with its file.
    pub removed: bool,
    /// The element's media another note uses, as the deletion found the notes
    /// on disk: they stayed in the space. Only a deletion asked to take the
    /// media fills it; the window tells which of the files it offered stayed.
    pub kept_media: Vec<DeleteElementMedia>,
}

/// What deleting a whole selection would do, from the index alone
/// (SPEC_GROUP_SELECTION.md, «Batch Delete», decision of 11.10.2026): the
/// window waits for it and opens at its final width, as `Delete element?`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DeleteElementsPlan {
    /// The selected elements the index holds, in order, each once. A selected
    /// element the index no longer holds is already gone and is left out.
    pub slugs: Vec<String>,
    /// `{slug}.md` of each of `slugs`, in the same order.
    pub markdown_files: Vec<String>,
    /// Media no note uses once the whole selection is gone, each file once;
    /// `referenced_by` names the selected elements that use it.
    pub unused_media: Vec<DeleteElementMedia>,
    /// Media of the selected elements at least one note outside the selection
    /// uses; `referenced_by` names those notes. Never offered for deletion.
    pub shared_media: Vec<DeleteElementMedia>,
}

/// What `delete_elements` did (decision of 11.10.2026).
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DeleteElementsOutcome {
    /// How many index rows went with their files.
    pub removed: usize,
    /// Media of the selection that stayed because a note outside it uses
    /// them, as the deletion found the index and the notes on disk, as
    /// `DeleteElementOutcome::kept_media`. Only a deletion asked to take the
    /// media fills it; the window tells which of the files it offered stayed.
    pub kept_media: Vec<DeleteElementMedia>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct MergeElementsResult {
    pub element: IndexedElement,
    pub merged_slug: String,
    pub removed_slugs: Vec<String>,
    /// How long each step took (SPEC_ELEMENT_MERGE.md, «Замер слияния»): the
    /// page writes it to the log with its own steps.
    pub timing: MergeTiming,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct MediaAssetMutationResult {
    pub media_ref: String,
    pub new_media_ref: Option<String>,
    pub affected_slugs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct MediaAssetReferenceElement {
    pub slug: String,
    pub title: Option<String>,
    pub display_title: Option<String>,
    pub fallback_label: String,
    pub element_kind: ElementKind,
    pub reference_kinds: Vec<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DeleteMediaAssetPlan {
    pub media_ref: String,
    pub media_kind: DeleteMediaAssetKind,
    pub referenced_by: Vec<MediaAssetReferenceElement>,
    /// The Obsidian canvases (`.canvas`) that show the file, as paths from
    /// the space root (SPEC_DEEP_AUDIT.md, Н5, Е5.6). They use the file but
    /// are not elements: the deletion does not rewrite them.
    pub canvases: Vec<String>,
}

#[derive(Debug, Error, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RenameElementError {
    #[error("no vault selected")]
    NoVault,
    /// The space's identity file is still in iCloud: it is open for reading
    /// only until the file is read (SPEC_VAULT_LIFECYCLE.md, П22а). Nothing
    /// was written.
    #[error("the identity of the space at {path} is still in iCloud; nothing was changed")]
    SpaceIdentityInCloud { path: String },

    #[error("element '{slug}' not found")]
    ElementNotFound { slug: String },

    #[error("filename is invalid: {reason}")]
    InvalidFilename { reason: String },

    #[error("filename already exists")]
    NameTaken { requested: String },

    #[error("{message}")]
    Internal { message: String },
}

impl From<crate::space_registry::IdentityInCloud> for RenameElementError {
    fn from(error: crate::space_registry::IdentityInCloud) -> Self {
        Self::SpaceIdentityInCloud { path: error.path }
    }
}

#[derive(Debug, Error, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MediaAssetActionError {
    #[error("no vault selected")]
    NoVault,
    /// The space's identity file is still in iCloud: it is open for reading
    /// only until the file is read (SPEC_VAULT_LIFECYCLE.md, П22а). Nothing
    /// was written.
    #[error("the identity of the space at {path} is still in iCloud; nothing was changed")]
    SpaceIdentityInCloud { path: String },

    #[error("invalid media reference: {reason}")]
    InvalidMediaRef { reason: String },

    #[error("media '{media_ref}' not found")]
    MediaNotFound { media_ref: String },

    #[error("unsupported media kind for '{media_ref}'")]
    UnsupportedMediaKind { media_ref: String },

    #[error("filename already exists")]
    NameTaken { target: String },

    #[error("filename is invalid: {reason}")]
    InvalidFilename { reason: String },

    #[cfg_attr(target_os = "macos", allow(dead_code))]
    #[error("native media copy is not supported for '{media_ref}'")]
    ClipboardUnsupported { media_ref: String },

    /// The target collection has no page; nothing was written
    /// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
    #[error("collection \"{collection}\" has no page; nothing was written")]
    CollectionNotFound { collection: String },

    #[error("{message}")]
    Internal { message: String },
}

impl From<crate::space_registry::IdentityInCloud> for MediaAssetActionError {
    fn from(error: crate::space_registry::IdentityInCloud) -> Self {
        Self::SpaceIdentityInCloud { path: error.path }
    }
}

#[derive(Debug, Error, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TextSelectionExtractError {
    #[error("no vault selected")]
    NoVault,
    /// The space's identity file is still in iCloud: it is open for reading
    /// only until the file is read (SPEC_VAULT_LIFECYCLE.md, П22а). Nothing
    /// was written.
    #[error("the identity of the space at {path} is still in iCloud; nothing was changed")]
    SpaceIdentityInCloud { path: String },

    #[error("source element '{source_slug}' not found")]
    SourceNotFound { source_slug: String },

    #[error("source element '{source_slug}' is not an article")]
    SourceNotArticle { source_slug: String },

    #[error("selection is empty")]
    EmptySelection,

    #[error("source text changed since selection started")]
    StaleSelection,

    #[error("unsupported selection shape: {reason}")]
    UnsupportedSelectionShape { reason: String },

    #[error("unsafe source patch: {reason}")]
    UnsafeSourcePatch { reason: String },

    #[error("invalid collection reference: {reason}")]
    InvalidCollectionRef { reason: String },

    /// The target collection has no page; nothing was written, neither the
    /// new element nor the source article (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
    #[error("collection \"{collection}\" has no page; nothing was written")]
    CollectionNotFound { collection: String },

    #[error("{message}")]
    Internal { message: String },
}

impl From<crate::space_registry::IdentityInCloud> for TextSelectionExtractError {
    fn from(error: crate::space_registry::IdentityInCloud) -> Self {
        Self::SpaceIdentityInCloud { path: error.path }
    }
}

#[derive(Debug, Error, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MergeElementsError {
    #[error("no vault selected")]
    NoVault,
    /// The space's identity file is still in iCloud: it is open for reading
    /// only until the file is read (SPEC_VAULT_LIFECYCLE.md, П22а). Nothing
    /// was written.
    #[error("the identity of the space at {path} is still in iCloud; nothing was changed")]
    SpaceIdentityInCloud { path: String },

    #[error("at least two elements are required")]
    TooFewElements,

    #[error("duplicate element '{slug}'")]
    DuplicateSlug { slug: String },

    #[error("element '{slug}' not found")]
    ElementNotFound { slug: String },

    #[error("element '{slug}' cannot be merged")]
    ElementNotMergeable { slug: String },

    #[error("invalid element slug '{slug}': {reason}")]
    InvalidSlug { slug: String, reason: String },

    #[error("failed to rewrite '{path}': {message}")]
    ReferenceRewriteFailed { path: String, message: String },

    /// An element or a linking note changed on disk after the merge read it.
    /// Nothing was merged, written or deleted (`SPEC_AUDIT_FIXES.md`, Ф2).
    #[error("'{path}' changed outside Mine; nothing was merged")]
    SourceChanged { path: String },

    #[error("{message}")]
    Internal { message: String },
}

impl From<crate::space_registry::IdentityInCloud> for MergeElementsError {
    fn from(error: crate::space_registry::IdentityInCloud) -> Self {
        Self::SpaceIdentityInCloud { path: error.path }
    }
}

/// `thumb:updated` for an element whose preview a command made, also the
/// deferred preview of an edited note (`commands::note_edit`).
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ThumbUpdatedPayload {
    pub(crate) slug: String,
    pub(crate) is_text: bool,
}


/// One note a move rewrites: where it is, where it goes, the text it was
/// read from and the model before and after.
pub(crate) struct PlannedElementWrite {
    pub(crate) original_path: PathBuf,
    pub(crate) target_path: PathBuf,
    /// The note as read: its text and model. The rewrite is carried into this
    /// text rather than rebuilt from the model (SPEC_AUDIT_FIXES.md, Ф1).
    pub(crate) source: String,
    pub(crate) before: ElementFile,
    pub(crate) element: ElementFile,
}

struct MediaAssetElementWrite {
    path: PathBuf,
    source: String,
    before: ElementFile,
    element: ElementFile,
}

#[derive(Debug)]
struct FileRename {
    from: PathBuf,
    to: PathBuf,
}

#[derive(Debug)]
struct MergeSourceElement {
    path: PathBuf,
    /// The note as read: the merged element is built from it, so the note is
    /// deleted only while it still holds this text.
    source: String,
    element: ElementFile,
}

#[derive(Debug)]
struct MergeReferenceWrite {
    path: PathBuf,
    source: String,
    before: ElementFile,
    element: ElementFile,
}

#[derive(Debug)]
pub(crate) struct MergeElementsMutation {
    pub(crate) result: MergeElementsResult,
}

const IN_APP_RENAME_WATCHER_SUPPRESSION_MS: u64 = 1500;

// ─── Commands ───────────────────────────────────────────────────────────────

/// List only the elements required by the place the feed shows (Everything, a
/// collection or an author), plus the total non-channel element count for the
/// sidebar "Everything" row.
#[tauri::command(rename_all = "snake_case")]
// Each argument is a named IPC parameter of the page or a Tauri injection; a
// struct of them would change the command's contract with the page.
#[allow(clippy::too_many_arguments)]
pub async fn list_grid_elements(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    location: crate::domain::windows::TabLocation,
    after: Option<crate::storage::element_queries::FeedPageToken>,
    limit: Option<usize>,
    order: Option<crate::storage::element_queries::FeedOrder>,
    reason: Option<FeedReadReason>,
) -> Result<tauri::ipc::Response, CommandError> {
    // Whether the read starts after an element or with the feed's first: the
    // place itself names an element and stays out of the trace.
    append_startup_trace(
        &app,
        "list_grid_elements",
        &format!(
            "start place={} after_element={} limit={}",
            location.label().unwrap_or("__all__"),
            after.is_some(),
            limit.unwrap_or(200)
        ),
    );
    let vault = tab_layout(&state, &webview)?;
    ensure_vault_fresh(&app, vault.clone()).await?;
    let page_limit = limit.unwrap_or(200).max(1);
    let app_for_query = app.clone();
    // The time of the read itself, without the wait for the first index.
    let started = std::time::Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot: GridSnapshot = read_owned_projection(&app_for_query, &vault, |conn| {
            projection::read_grid_snapshot(
                conn,
                &location,
                after.as_ref(),
                page_limit,
                order.unwrap_or_default(),
            )
        })?;
        append_startup_trace(
            &app_for_query,
            "list_grid_elements",
            &format!(
                "done generation={} elements={} total={} has_more={}",
                snapshot.generation,
                snapshot.elements.len(),
                snapshot.total_elements,
                snapshot.has_more
            ),
        );
        feed_read_log::answer(
            "list_grid_elements",
            reason.unwrap_or_default(),
            snapshot.elements.len(),
            started,
            &snapshot,
        )
    })
    .await
    .map_err(|e| CommandError::Internal(format!("list_grid_elements task join failed: {e}")))?
}

/// Read the elements the page knows changed, as the feed of `location` holds
/// them now (SPEC_STORAGE.md, «Частичное чтение ленты»): the page's partial
/// path, instead of the whole feed. `elements` are `elements.id`; `end` is the
/// last element the page holds that is not among them, `None` when it holds the
/// whole feed. Reads the committed index and waits for no pass over the
/// files: the elements were named by a write that is already in it.
#[tauri::command(rename_all = "snake_case")]
// Each argument is a named IPC parameter of the page or a Tauri injection; a
// struct of them would change the command's contract with the page.
#[allow(clippy::too_many_arguments)]
pub async fn read_feed_changes(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    location: crate::domain::windows::TabLocation,
    order: Option<crate::storage::element_queries::FeedOrder>,
    elements: Vec<i64>,
    end: Option<i64>,
    reason: Option<FeedReadReason>,
) -> Result<tauri::ipc::Response, CommandError> {
    let vault = tab_layout(&state, &webview)?;
    if vault.root().to_string_lossy() != path {
        return Err(CommandError::NoVault);
    }
    let started = std::time::Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let patch: projection::FeedPatch = read_owned_projection(&app, &vault, |conn| {
            projection::read_feed_patch(
                conn,
                path.clone(),
                &location,
                order.unwrap_or_default(),
                &elements,
                end,
            )
        })?;
        feed_read_log::answer(
            "read_feed_changes",
            reason.unwrap_or_default(),
            patch.rows.len(),
            started,
            &patch,
        )
    })
    .await
    .map_err(|error| CommandError::Internal(format!("read_feed_changes task join failed: {error}")))?
}

/// Get a single element by slug.
#[tauri::command]
pub async fn get_element(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    slug: String,
) -> Result<Option<IndexedElement>, CommandError> {
    validate_slug(&slug).map_err(|e| CommandError::Internal(e.to_string()))?;
    let vault = tab_layout(&state, &webview)?;
    ensure_vault_fresh(&app, vault.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<IndexedElement>, CommandError> {
        let found = read_owned_projection(&app, &vault, |conn| index::get_element(conn, &slug))?;
        if found.is_some() {
            return Ok(found);
        }
        // A slug a tab kept from before the folder of elements moved names
        // the element in its new place (SPEC_ELEMENT_NAMING.md, ЭН5.4).
        // Looked at without keeping a copy of it: a read writes nothing,
        // and a space whose identity is not read yet may not be written
        // (SPEC_VAULT_LIFECYCLE.md, П22а).
        let layout = files::peek_vault_write_layout(&vault).unwrap_or_else(|| vault.write_layout().clone());
        let Some(moved) = mine_core::legacy_names::moved_element_slug(&slug, &layout, |path| {
            std::fs::symlink_metadata(vault.root().join(path)).is_ok()
        }) else {
            return Ok(None);
        };
        read_owned_projection(&app, &vault, |conn| index::get_element(conn, &moved))
    })
    .await
    .map_err(|error| CommandError::Internal(format!("get_element task join failed: {error}")))?
}

/// Resolve a note wikilink for navigation using the current indexed sources.
#[tauri::command]
pub async fn resolve_note_link(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    source_slug: String,
    raw_target: String,
) -> Result<Option<String>, CommandError> {
    validate_slug(&source_slug).map_err(|error| CommandError::Internal(error.to_string()))?;
    let vault = tab_layout(&state, &webview)?;
    ensure_vault_fresh(&app, vault.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, CommandError> {
        read_owned_projection(&app, &vault, |conn| {
            crate::storage::element_queries::resolve_note_link(conn, &source_slug, &raw_target)
        })
    })
    .await
    .map_err(|error| {
        CommandError::Internal(format!("resolve_note_link task join failed: {error}"))
    })?
}

/// Rows of the editor's `[[` menu typed in the note `source_slug`: notes,
/// headings or block ids, each with the link text that opens what it names
/// (SPEC_EDITING.md, Л10.2).
#[tauri::command]
pub async fn suggest_note_links(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    source_slug: String,
    query: NoteLinkQuery,
) -> Result<Vec<NoteLinkSuggestion>, CommandError> {
    validate_slug(&source_slug).map_err(|error| CommandError::Internal(error.to_string()))?;
    let vault = tab_layout(&state, &webview)?;
    ensure_vault_fresh(&app, vault.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<NoteLinkSuggestion>, CommandError> {
        read_owned_projection(&app, &vault, |conn| {
            note_links::suggest_note_links(conn, &source_slug, &query)
        })
    })
    .await
    .map_err(|error| {
        CommandError::Internal(format!("suggest_note_links task join failed: {error}"))
    })?
}

/// Create a new element through the shared capture rules and native transaction.
fn create_element_unannounced(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    params: CreateElementParams,
) -> Result<IndexedElement, CommandError> {
    let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
    let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
    let vault = files::layout_for_new_files(&vs.vault)?;
    create_element_inner(&vs.conn, &vault, params)
}

/// [`create_element_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn create_element(webview: tauri::Webview, state: State<'_, AppState>, params: CreateElementParams) -> Result<super::effects::Changed<IndexedElement>, CommandError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let outcome = create_element_unannounced(webview, state, params);
    outcome.map(|value| announcing.answer(value, Vec::new()))
}

/// The desktop create adapter, also exercised without constructing a GUI.
pub(crate) fn create_element_inner(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    params: CreateElementParams,
) -> Result<IndexedElement, CommandError> {
    // An element created straight into collections links only collections that
    // have a page; the check runs before anything is written
    // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
    let collections = mine_core::save::normalize_collections(&params.tags)
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    for collection in &collections {
        crate::commands::channels::require_collection_page(conn, vault, collection)?;
    }
    let name = if let Some(source) = params.file_path.as_deref() {
        let ext = Path::new(source)
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("bin");
        let mut paths = files::scan_vault_file_paths(vault)?;
        let mut statement = conn
            .prepare("SELECT slug FROM elements")
            .map_err(|error| CommandError::Internal(error.to_string()))?;
        for row in statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| CommandError::Internal(error.to_string()))?
        {
            paths.push(format!(
                "{}.md",
                row.map_err(|error| CommandError::Internal(error.to_string()))?
            ));
        }
        mine_core::save::select_unique_file_bundle_stem(
            &suggest_slug(params.title.as_deref(), params.url.as_deref()),
            &["md", ext],
            &paths,
        )
        .map_err(|error| CommandError::Internal(error.to_string()))?
    } else {
        select_capture_name(conn, vault, params.title.as_deref(), params.url.as_deref())?
    };
    let media_file = params
        .file_path
        .as_deref()
        .map(|source| {
            let ext = Path::new(source)
                .extension()
                .and_then(|ext| ext.to_str())
                .unwrap_or("bin");
            let filename = format!("{name}.{ext}");
            let target = vault.new_media_stem(&filename);
            let mut paths = files::scan_vault_file_paths(vault)?;
            paths.push(target.clone());
            mine_core::links::LinkIndex::new(paths)
                .shortest_link(&target, false)
                .ok_or_else(|| anyhow::anyhow!("new media link target is unavailable"))
        })
        .transpose()?;
    let element = mine_core::save::build_capture(&mine_core::save::CaptureRequest {
        slug: vault.new_element_slug(&name),
        intent: mine_core::save::CaptureIntent::Desktop,
        title: params.title,
        url: params.url,
        tags: collections,
        file: media_file,
        body: params.body.unwrap_or_default(),
        saved_at: crate::util::now_saved_at(),
        ..Default::default()
    })
    .map_err(|error| CommandError::Internal(error.to_string()))?;
    Ok(files::persist_new_element(
        conn,
        vault,
        &element,
        params.file_path.as_deref().map(Path::new),
    )?)
}

/// Collect native facts; the portable core owns the filename decision.
pub(crate) fn select_capture_name(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    title: Option<&str>,
    url: Option<&str>,
) -> anyhow::Result<String> {
    let mut existing = files::scan_vault_file_paths(vault)?;
    let mut statement = conn.prepare("SELECT slug FROM elements")?;
    for row in statement.query_map([], |row| row.get::<_, String>(0))? {
        existing.push(format!("{}.md", row?));
    }
    Ok(mine_core::save::select_name(
        vault.write_layout(),
        title,
        url,
        &existing,
    )?)
}

/// Create a new standalone media element for a local media file, then connect that
/// media element to the selected collection. The source note/element is only
/// provenance context and is never connected as a side effect.
async fn create_media_asset_element_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: CreateMediaAssetElementParams,
) -> Result<IndexedElement, MediaAssetActionError> {
    let CreateMediaAssetElementParams {
        media_ref,
        target_tag,
        source_slug,
    } = params;
    let vault = {
        let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
        let vault_state =
            space
                .vault_state
                .lock()
                .map_err(|_| MediaAssetActionError::Internal {
                    message: "vault state mutex poisoned".into(),
                })?;
        let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;
        vs.vault.clone()
    };

    let event_vault = vault.clone();
    let indexed = tauri::async_runtime::spawn_blocking(move || {
        // The folder of elements stays put from the layout read to the new
        // note (SPEC_ELEMENT_NAMING.md, ЭН7.5).
        let _hold = element_folder::hold_shared(&vault).map_err(internal_media_asset_error)?;
        let conn =
            db::open_or_create(&vault.index_db_path()).map_err(internal_media_asset_error)?;
        create_media_asset_element_inner(&conn, &vault, media_ref, target_tag, source_slug)
    })
    .await
    .map_err(|e| MediaAssetActionError::Internal {
        message: format!("media asset create worker failed: {e}"),
    })??;

    // The tabs learn of the new element from the command's answer and its news
    // (`ChangeNews`); the picture's event refreshes it where it is shown.
    crate::commands::space_events::announce_to_vault(&app, &event_vault, 
        "thumb:updated",
        ThumbUpdatedPayload {
            slug: indexed.slug.clone(),
            is_text: false,
        },
    );

    Ok(indexed)
}

/// [`create_media_asset_element_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(rename_all = "snake_case")]
pub async fn create_media_asset_element(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, params: CreateMediaAssetElementParams) -> Result<super::effects::Changed<IndexedElement>, MediaAssetActionError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let outcome = create_media_asset_element_unannounced(webview, app, state, params).await;
    outcome.map(|value| announcing.answer(value, Vec::new()))
}

/// Rename a local media file and rewrite media references. Element filenames,
/// titles, H1s and URLs remain unchanged.
fn rename_media_asset_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: RenameMediaAssetParams,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let RenameMediaAssetParams {
        media_ref,
        new_stem,
    } = params;
    let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| MediaAssetActionError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
    let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;

    let result = rename_media_asset_inner(&state, &vs.conn, &vs.vault, media_ref, new_stem)?;
    for slug in &result.affected_slugs {
        crate::commands::space_events::announce_to_vault(&app, &vs.vault, 
            "thumb:updated",
            ThumbUpdatedPayload {
                slug: slug.clone(),
                is_text: false,
            },
        );
    }
    Ok(result)
}

/// [`rename_media_asset_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn rename_media_asset(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, params: RenameMediaAssetParams) -> Result<super::effects::Changed<MediaAssetMutationResult>, MediaAssetActionError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // The notes that name the file are found while the command runs: every
    // session of the space writes its edits first (SPEC_EDITING.md, Л4.7).
    let sessions = SessionFlush::space(&webview);
    let outcome = rename_media_asset_unannounced(webview, app, state, params);
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

/// Prepare a destructive media-file delete by listing every element/note whose
/// Markdown currently references the selected local file, and every canvas
/// that shows it. Off the main thread: it waits for the space's lock and
/// reads files (SPEC_INTEGRATION.md, «Команды вне главного потока»).
#[tauri::command(async, rename_all = "snake_case")]
pub fn prepare_delete_media_asset(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    media_ref: String,
) -> Result<DeleteMediaAssetPlan, MediaAssetActionError> {
    let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| MediaAssetActionError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
    let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;

    prepare_delete_media_asset_inner(&vs.conn, &vs.vault, media_ref)
}

/// Delete the selected media file and remove references to it from every
/// parseable Markdown element/note. Elements and notes stay in place.
fn delete_media_asset_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    media_ref: String,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| MediaAssetActionError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
    let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;

    let result = delete_media_asset_inner(&state, &vs.conn, &vs.vault, media_ref)?;
    for slug in &result.affected_slugs {
        crate::commands::space_events::announce_to_vault(&app, &vs.vault, 
            "thumb:updated",
            ThumbUpdatedPayload {
                slug: slug.clone(),
                is_text: false,
            },
        );
    }
    Ok(result)
}

/// [`delete_media_asset_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn delete_media_asset(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, media_ref: String) -> Result<super::effects::Changed<MediaAssetMutationResult>, MediaAssetActionError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // The notes that name the file are found while the command runs: every
    // session of the space writes its edits first (SPEC_EDITING.md, Л4.7).
    let sessions = SessionFlush::space(&webview);
    let outcome = delete_media_asset_unannounced(webview, app, state, media_ref);
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

/// Remove the selected media reference from one source element. The media file
/// itself remains on disk, and every other element/note keeps its references.
fn remove_media_asset_from_element_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: RemoveMediaAssetFromElementParams,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let RemoveMediaAssetFromElementParams {
        media_ref,
        source_slug,
        reference_kind,
        occurrence_index,
    } = params;
    let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| MediaAssetActionError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
    let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;

    let result = remove_media_asset_from_element_inner(
        &state,
        &vs.conn,
        &vs.vault,
        media_ref,
        source_slug,
        reference_kind.as_str().to_string(),
        occurrence_index,
    )?;
    for slug in &result.affected_slugs {
        crate::commands::space_events::announce_to_vault(&app, &vs.vault, 
            "thumb:updated",
            ThumbUpdatedPayload {
                slug: slug.clone(),
                is_text: false,
            },
        );
    }
    Ok(result)
}

/// [`remove_media_asset_from_element_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn remove_media_asset_from_element(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, params: RemoveMediaAssetFromElementParams) -> Result<super::effects::Changed<MediaAssetMutationResult>, MediaAssetActionError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // SPEC_EDITING.md, Л4.7.
    let sessions = SessionFlush::notes(&webview, vec![params.source_slug.clone()]);
    let outcome = remove_media_asset_from_element_unannounced(webview, app, state, params);
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

/// Delete Embed: remove the YouTube video `video_id` from the element. Its
/// lines leave the text and its cover leaves `Mine Video Covers`; when it is
/// the video the element's `url` names, the `url` and the `thumbnail`
/// property go too. A cover file goes when nothing else shows it. The rest of
/// the text, the title, the collections and the element file stay. See
/// SPEC_NOTE_BODY_CONTENT.md, МТ11.7, and SPEC_MEDIA_ASSET_ACTIONS.md «Меню
/// видео источника».
fn delete_source_video_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    slug: String,
    video_id: String,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| MediaAssetActionError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
    let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;

    let result = delete_source_video_inner(&state, &vs.conn, &vs.vault, &slug, &video_id)?;
    for slug in &result.affected_slugs {
        crate::commands::space_events::announce_to_vault(&app, &vs.vault, 
            "thumb:updated",
            ThumbUpdatedPayload {
                slug: slug.clone(),
                is_text: false,
            },
        );
    }
    Ok(result)
}

/// [`delete_source_video_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn delete_source_video(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, slug: String, video_id: String) -> Result<super::effects::Changed<MediaAssetMutationResult>, MediaAssetActionError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // The command takes the video's lines out of the text (SPEC_EDITING.md, Л4.7).
    let sessions = SessionFlush::notes(&webview, vec![slug.clone()]);
    let outcome = delete_source_video_unannounced(webview, app, state, slug, video_id);
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

/// Publish a downloaded YouTube video into the vault and embed it where the
/// video stood in the element's text: at each of its lines, or under the
/// heading of a note that names the video by its `url` alone. Called by the
/// download job once the file is complete; the element is re-read here, so
/// edits made during the download are kept. See SPEC_NOTE_BODY_CONTENT.md,
/// МТ11.7, and `SPEC_MEDIA_ASSET_ACTIONS.md` «Download Media».
/// Publish a downloaded video into the space the download started in
/// (`SPEC_AUDIT_FIXES.md`, Ф9): through the open index when that space is open;
/// straight into its folder and index when another one is open; and when
/// its folder is not there, kept in its derived store until it opens again.
pub(crate) fn attach_downloaded_source_video(
    app: &AppHandle,
    vault: &VaultLayout,
    slug: &str,
    element: Option<ElementFileKey>,
    video_id: &str,
    downloaded: &Path,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let state = app.state::<AppState>();
    let published = publish_downloaded_source_video(&state, vault, slug, element, video_id, downloaded)?;
    let Some(open_root) = published.open_root else {
        return Ok(published.result);
    };
    // The video is in the element: telling the tabs can no longer fail the
    // delivery, or the video would be reported lost and kept twice (Е2.15).
    for slug in &published.result.affected_slugs {
        crate::commands::space_events::announce_to_vault(
            app,
            vault,
            "thumb:updated",
            ThumbUpdatedPayload {
                slug: slug.clone(),
                is_text: false,
            },
        );
    }
    crate::commands::space_events::announce_to_vault(
        app,
        vault,
        "vault-changed",
        VaultChangedPayload::from_outside(open_root.to_string_lossy().to_string()),
    );
    Ok(published.result)
}

/// A downloaded video published into its space.
struct PublishedSourceVideo {
    result: MediaAssetMutationResult,
    /// The folder of the open space when the video went into it: the
    /// interface is told about it. `None` for a space that is not open.
    open_root: Option<PathBuf>,
}

/// The open space takes the video only when it is the space the download
/// started in, the same folder holding the same identity; a space placed at
/// that folder since is another space (`SPEC_AUDIT_FIXES.md`, Ф9, Б3.4).
fn publish_downloaded_source_video(
    state: &AppState,
    vault: &VaultLayout,
    slug: &str,
    element: Option<ElementFileKey>,
    video_id: &str,
    downloaded: &Path,
) -> Result<PublishedSourceVideo, MediaAssetActionError> {
    // The open session outlives its folder until the folder watch notices: a
    // disconnected disk still leaves the space "open". Only a folder still
    // there takes the video through the session; otherwise the closed-space
    // path keeps it for the space (`SPEC_AUDIT_FIXES.md`, Ф9, Г2.2). Any open
    // space may be the one, not only a current one (SPEC_TABS.md, В7).
    for space in state.spaces.all() {
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| MediaAssetActionError::Internal {
                message: "vault state mutex poisoned".into(),
            })?;
        if let Some(vs) = vault_state.as_ref().filter(|vs| {
            crate::source_video_download::same_space(&vs.vault, vault)
                && !crate::storage::root_guard::root_gone(&vs.vault)
        }) {
            let result = attach_downloaded_source_video_inner(
                state, &vs.conn, &vs.vault, slug, element, video_id, downloaded,
            )?;
            return Ok(PublishedSourceVideo {
                result,
                open_root: Some(vs.vault.root().to_path_buf()),
            });
        }
    }
    Ok(PublishedSourceVideo {
        result: attach_into_closed_space(state, vault, slug, element, video_id, downloaded)?,
        open_root: None,
    })
}

/// The space the download started in is not the open one. While its folder
/// is proven to still hold that space, the video goes straight in; otherwise
/// it is kept for when the space opens again.
///
/// Proof is an identity read on this Mac. One iCloud has not brought here is
/// no proof: another space may stand in the folder, and a write would put
/// this space's video into that space's element, or fail and lose the video
/// (`SPEC_AUDIT_FIXES.md`, Ф9, В3.3).
fn attach_into_closed_space(
    state: &AppState,
    vault: &VaultLayout,
    slug: &str,
    element: Option<ElementFileKey>,
    video_id: &str,
    downloaded: &Path,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let identity = vault
        .derived_root()
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string);
    let holds = match crate::space_registry::space_identity(vault.root()) {
        crate::space_registry::SpaceIdentity::Known(found) => identity.as_deref() == Some(found.as_str()),
        crate::space_registry::SpaceIdentity::InCloud | crate::space_registry::SpaceIdentity::Absent => {
            false
        }
    };
    if !holds {
        crate::source_video_download::keep_download(vault, slug, element, video_id, downloaded)
            .map_err(|message| MediaAssetActionError::Internal { message })?;
        return Ok(MediaAssetMutationResult {
            media_ref: String::new(),
            new_media_ref: None,
            affected_slugs: Vec::new(),
        });
    }
    let conn = db::open_or_create(&vault.index_db_path()).map_err(internal_media_asset_error)?;
    attach_downloaded_source_video_inner(state, &conn, vault, slug, element, video_id, downloaded)
}

/// Copy local media files as files, one clipboard item each in their order,
/// as Finder copies files: Copy Media of a media file's menu copies its one
/// file, the element menu's every media file of the element
/// (SPEC_MEDIA_ASSET_ACTIONS.md, «Copy Media»). This is intentionally
/// separate from Copy Path, which copies a plain string path. Each file is
/// named once. Off the main thread: it waits for the space's lock
/// (SPEC_CLOUD_STORAGE.md, Х13).
#[tauri::command(async, rename_all = "snake_case")]
pub fn copy_media_asset_to_clipboard(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
    media_refs: Vec<String>,
) -> Result<(), MediaAssetActionError> {
    let first = media_refs.first().cloned().ok_or_else(|| MediaAssetActionError::InvalidMediaRef {
        reason: "no media file to copy".to_string(),
    })?;
    let media_paths = {
        let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| MediaAssetActionError::Internal {
                message: "vault state mutex poisoned".into(),
            })?;
        let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;
        let mut paths: Vec<PathBuf> = Vec::with_capacity(media_refs.len());
        for media_ref in &media_refs {
            let path = resolve_media_asset_path(&vs.vault, media_ref)?;
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        paths
    };
    copy_media_paths_to_clipboard(&app, media_paths, &first)
}

/// A press on a medium of the open element: past the window's edge, with the
/// button still down, the medium leaves Mine as its file
/// (SPEC_MEDIA_ASSET_ACTIONS.md, «Медиа наружу»). Off the main thread: it
/// waits for the space's lock and reads the picture under the pointer.
#[tauri::command(async, rename_all = "snake_case")]
pub fn arm_media_file_drag(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
    media_ref: String,
) -> Result<(), MediaAssetActionError> {
    let media_path = {
        let space = state.space_for(webview.label()).ok_or(MediaAssetActionError::NoVault)?;
        let vault_state = space.vault_state.lock().map_err(|_| MediaAssetActionError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
        let vs = vault_state.as_ref().ok_or(MediaAssetActionError::NoVault)?;
        resolve_media_asset_path(&vs.vault, &media_ref)?
    };
    crate::tabs::file_drag::arm(&app, &webview, media_path);
    Ok(())
}

async fn extract_text_selection_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: ExtractTextSelectionParams,
) -> Result<IndexedElement, TextSelectionExtractError> {
    let ExtractTextSelectionParams {
        source_slug,
        target_tag,
        selected_text,
        first_markdown_block_start,
        first_markdown_block_end,
        source_body_hash,
        source_range,
    } = params;
    validate_slug(&source_slug).map_err(|e| TextSelectionExtractError::UnsafeSourcePatch {
        reason: format!("invalid source slug: {e}"),
    })?;
    let vault = {
        let space = state.space_for(webview.label()).ok_or(TextSelectionExtractError::NoVault)?;
        let vault_state =
            space
                .vault_state
                .lock()
                .map_err(|_| TextSelectionExtractError::Internal {
                    message: "vault state mutex poisoned".into(),
                })?;
        let vs = vault_state
            .as_ref()
            .ok_or(TextSelectionExtractError::NoVault)?;
        files::layout_for_new_files(&vs.vault).map_err(internal_text_selection_error)?
    };
    let source_path = vault.element_path(&source_slug);
    state
        .suppress_paths(
            [source_path],
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )
        .map_err(internal_text_selection_error)?;

    let event_vault = vault.clone();
    let indexed = tauri::async_runtime::spawn_blocking(move || {
        let _hold = element_folder::hold_shared(&vault).map_err(internal_text_selection_error)?;
        let conn =
            db::open_or_create(&vault.index_db_path()).map_err(internal_text_selection_error)?;
        extract_text_selection_inner(
            &conn,
            &vault,
            source_slug,
            target_tag,
            selected_text,
            first_markdown_block_start,
            first_markdown_block_end,
            source_body_hash,
            source_range,
        )
    })
    .await
    .map_err(|e| TextSelectionExtractError::Internal {
        message: format!("text selection extraction worker failed: {e}"),
    })??;

    crate::commands::space_events::announce_to_vault(&app, &event_vault, 
        "thumb:updated",
        ThumbUpdatedPayload {
            slug: indexed.slug.clone(),
            is_text: true,
        },
    );

    Ok(indexed)
}

/// [`extract_text_selection_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(rename_all = "snake_case")]
pub async fn extract_text_selection(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, params: ExtractTextSelectionParams) -> Result<super::effects::Changed<IndexedElement>, TextSelectionExtractError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // The source note is written: its edit sessions write theirs first
    // (SPEC_EDITING.md, Л4.7).
    let sessions = SessionFlush::notes_async(&webview, vec![params.source_slug.clone()]).await;
    let outcome = extract_text_selection_unannounced(webview, app, state, params).await;
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

async fn delete_text_selection_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: DeleteTextSelectionParams,
) -> Result<IndexedElement, TextSelectionExtractError> {
    let DeleteTextSelectionParams {
        source_slug,
        selected_text,
        first_markdown_block_start,
        first_markdown_block_end,
        source_body_hash,
    } = params;
    validate_slug(&source_slug).map_err(|e| TextSelectionExtractError::UnsafeSourcePatch {
        reason: format!("invalid source slug: {e}"),
    })?;
    let vault = {
        let space = state.space_for(webview.label()).ok_or(TextSelectionExtractError::NoVault)?;
        let vault_state =
            space
                .vault_state
                .lock()
                .map_err(|_| TextSelectionExtractError::Internal {
                    message: "vault state mutex poisoned".into(),
                })?;
        let vs = vault_state
            .as_ref()
            .ok_or(TextSelectionExtractError::NoVault)?;
        vs.vault.clone()
    };
    let source_path = vault.element_path(&source_slug);
    state
        .suppress_paths(
            [source_path],
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )
        .map_err(internal_text_selection_error)?;

    let event_vault = vault.clone();
    let indexed = tauri::async_runtime::spawn_blocking(move || {
        let _hold = element_folder::hold_shared(&vault).map_err(internal_text_selection_error)?;
        let conn =
            db::open_or_create(&vault.index_db_path()).map_err(internal_text_selection_error)?;
        delete_text_selection_inner(
            &conn,
            &vault,
            source_slug,
            selected_text,
            first_markdown_block_start,
            first_markdown_block_end,
            source_body_hash,
        )
    })
    .await
    .map_err(|e| TextSelectionExtractError::Internal {
        message: format!("text selection deletion worker failed: {e}"),
    })??;

    crate::commands::space_events::announce_to_vault(&app, &event_vault, 
        "thumb:updated",
        ThumbUpdatedPayload {
            slug: indexed.slug.clone(),
            is_text: true,
        },
    );

    Ok(indexed)
}

/// [`delete_text_selection_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(rename_all = "snake_case")]
pub async fn delete_text_selection(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, params: DeleteTextSelectionParams) -> Result<super::effects::Changed<IndexedElement>, TextSelectionExtractError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // SPEC_EDITING.md, Л4.7.
    let sessions = SessionFlush::notes_async(&webview, vec![params.source_slug.clone()]).await;
    let outcome = delete_text_selection_unannounced(webview, app, state, params).await;
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

async fn toggle_task_item_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: ToggleTaskItemParams,
) -> Result<IndexedElement, TaskToggleError> {
    let vault = {
        let space = state.space_for(webview.label()).ok_or(TaskToggleError::NoVault)?;
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| TaskToggleError::internal("vault state mutex poisoned"))?;
        vault_state.as_ref().ok_or(TaskToggleError::NoVault)?.vault.clone()
    };
    // The watcher knows the write by its bytes, not by a time window: an
    // outside write of the note meanwhile is never hidden (SPEC_EDITING.md,
    // Л3.6).
    let event_vault = vault.clone();
    let toggled = tauri::async_runtime::spawn_blocking(move || {
        let _hold = element_folder::hold_shared(&vault).map_err(TaskToggleError::internal)?;
        let conn = db::open_or_create(&vault.index_db_path()).map_err(TaskToggleError::internal)?;
        task_toggle::toggle_task_item(&conn, &vault, &params)
    })
    .await
    .map_err(|e| TaskToggleError::internal(format!("task toggle worker failed: {e}")))??;

    if let Some(pictures) = toggled.pictures.filter(|pictures| pictures.changed) {
        crate::commands::space_events::announce_to_vault(
            &app,
            &event_vault,
            "thumb:updated",
            ThumbUpdatedPayload {
                slug: toggled.element.slug.clone(),
                is_text: pictures.is_text,
            },
        );
    }
    Ok(toggled.element)
}

/// Toggle one task checkbox of the open element from the reading view
/// (SPEC_READING_MODE.md, Ч12.3): [`toggle_task_item_unannounced`], then the
/// other tabs of the space hear of the change (SPEC_TABS.md, В15).
#[tauri::command(rename_all = "snake_case")]
pub async fn toggle_task_item(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, params: ToggleTaskItemParams) -> Result<super::effects::Changed<IndexedElement>, TaskToggleError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // A session editing the note in another tab writes its edits first; the
    // reader's body hash then tells whether the task is still the one it saw
    // (SPEC_EDITING.md, Л4.7).
    let sessions = SessionFlush::notes_async(&webview, vec![params.source_slug.clone()]).await;
    let outcome = toggle_task_item_unannounced(webview, app, state, params).await;
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

/// [`crate::commands::channels::require_collection_page`] for a command with
/// its own error type: no page becomes that type's `CollectionNotFound`, any
/// other failure (an ambiguous name, an unreadable page) its `Internal`.
fn require_target_collection_page<E>(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    collection_ref: &str,
    not_found: impl FnOnce(String) -> E,
    internal: impl FnOnce(String) -> E,
) -> Result<(), E> {
    match crate::commands::channels::require_collection_page(conn, vault, collection_ref) {
        Ok(()) => Ok(()),
        Err(CommandError::CollectionNotFound { collection }) => Err(not_found(collection)),
        Err(error) => Err(internal(error.to_string())),
    }
}

fn create_media_asset_element_inner(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media_ref: String,
    target_tag: String,
    source_slug: Option<String>,
) -> Result<IndexedElement, MediaAssetActionError> {
    let media_path = resolve_media_asset_path(vault, &media_ref)?;
    let media_ref = vault.root_relative_reference(&media_path).ok_or_else(|| {
        MediaAssetActionError::InvalidMediaRef {
            reason: "media reference must stay inside the space".to_string(),
        }
    })?;
    let media_kind = media_asset_kind(&media_ref);
    if media_kind != FrontmatterType::Image
        && media_kind != FrontmatterType::Video
        && media_kind != FrontmatterType::File
    {
        return Err(MediaAssetActionError::UnsupportedMediaKind { media_ref });
    }

    let target_tag = normalize_collection_ref(&target_tag);
    if !target_tag.is_empty() {
        validate_collection_ref(&target_tag)
            .map_err(|reason| MediaAssetActionError::InvalidMediaRef { reason })?;
        require_target_collection_page(
            conn,
            vault,
            &target_tag,
            |collection| MediaAssetActionError::CollectionNotFound { collection },
            |message| MediaAssetActionError::Internal { message },
        )?;
    }

    let source_element = source_slug
        .as_deref()
        .and_then(|slug| read_optional_source_element(vault, slug).ok().flatten());
    let raw_slug = suggest_slug(Some(&extraction_slug_seed(&media_ref)), None);
    let source_ext = media_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let slug = resolve_unique_extraction_slug(conn, vault, &raw_slug, source_ext)
        .map_err(internal_media_asset_error)?;
    let media_link =
        files::shortest_vault_link(vault, &media_ref, false).map_err(internal_media_asset_error)?;
    let source_link = source_element
        .as_ref()
        .map(|element| files::shortest_vault_link(vault, &format!("{}.md", element.slug), true))
        .transpose()
        .map_err(internal_media_asset_error)?;
    let now = crate::commands::state::now_saved_at();
    let saved_at = DateTime::new(&now).map_err(|e| MediaAssetActionError::Internal {
        message: e.to_string(),
    })?;

    // The new element names its file in its text, as an embed: the note is
    // written in the current form (SPEC_NOTE_BODY_CONTENT.md, МТ7.2).
    let element = mine_core::domain::note_format::in_current_form(&ElementFile {
        slug: slug.clone(),
        frontmatter: Frontmatter {
            frontmatter_type: media_kind,
            title: None,
            description: None,
            url: source_element
                .as_ref()
                .and_then(|element| element.frontmatter.url.clone()),
            file: Some(media_link.clone()),
            thumbnail: None,
            video_covers: Vec::new(),
            tags: if target_tag.is_empty() {
                Vec::new()
            } else {
                vec![target_tag]
            },
            related_notes: source_link.into_iter().collect(),
            source_media: Some(media_link),
            saved_at,
            source: None,
            width: None,
            height: None,
            author: None,
            position: None,
            color: None,
            icon: None,
        },
        body: String::new(),
    }, "\n");

    files::persist_new_reference_element(conn, vault, &element).map_err(internal_media_asset_error)
}

#[allow(clippy::too_many_arguments)]
fn extract_text_selection_inner(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    source_slug: String,
    target_tag: String,
    selected_text: String,
    first_markdown_block_start: usize,
    first_markdown_block_end: usize,
    source_body_hash: String,
    source_range: Option<TextSourceRange>,
) -> Result<IndexedElement, TextSelectionExtractError> {
    validate_slug(&source_slug).map_err(|e| TextSelectionExtractError::UnsafeSourcePatch {
        reason: format!("invalid source slug: {e}"),
    })?;

    let target_tag = normalize_collection_ref(&target_tag);
    if !target_tag.is_empty() {
        validate_collection_ref(&target_tag)
            .map_err(|reason| TextSelectionExtractError::InvalidCollectionRef { reason })?;
        require_target_collection_page(
            conn,
            vault,
            &target_tag,
            |collection| TextSelectionExtractError::CollectionNotFound { collection },
            |message| TextSelectionExtractError::Internal { message },
        )?;
    }

    // An exact source range is read from the body once its hash matches.
    let selected_text = selected_text.trim();
    if source_range.is_none() && selected_text.is_empty() {
        return Err(TextSelectionExtractError::EmptySelection);
    }

    let source_path = vault.element_path(&source_slug);
    if !source_path.exists() {
        return Err(TextSelectionExtractError::SourceNotFound { source_slug });
    }

    let (read_slug, content) =
        files::read_element_file(vault, &source_path).map_err(internal_text_selection_error)?;
    let parsed = parse_markdown_document(&read_slug, &content, file_saved_at(&source_path))
        .map_err(|e| TextSelectionExtractError::Internal {
            message: format!("failed to parse source element: {e}"),
        })?;
    let source_origin = parsed.origin.clone();
    let source_element = parsed.element;
    let source_element_kind = derive_element_kind(&source_element);
    if source_element_kind != ElementKind::Article {
        return Err(TextSelectionExtractError::SourceNotArticle {
            source_slug: source_element.slug,
        });
    }

    if compute_body_hash(&source_element.body) != source_body_hash.trim() {
        return Err(TextSelectionExtractError::StaleSelection);
    }

    // What the new element holds, and the source range of the element the
    // selection starts in, which receives the anchor.
    let (selection, (markdown_block_start, markdown_block_end)) = match source_range {
        Some(range) => source_range_selection(&source_element.body, range)?,
        None => (
            selected_text,
            validated_source_markdown_block_range(
                &source_element.body,
                first_markdown_block_start,
                first_markdown_block_end,
                selected_text,
            )?,
        ),
    };
    let source_markdown_block_slice = source_element
        .body
        .get(markdown_block_start..markdown_block_end)
        .ok_or_else(|| TextSelectionExtractError::UnsafeSourcePatch {
            reason: "source element range is out of bounds".to_string(),
        })?;
    if is_unsupported_anchor_markdown_block(source_markdown_block_slice) {
        return Err(TextSelectionExtractError::UnsupportedSelectionShape {
            reason: "first selected element cannot safely receive an Obsidian block id".to_string(),
        });
    }

    let mut patched_source = None;
    let obsidian_block_id = if let Some(existing) = existing_obsidian_block_id(source_markdown_block_slice) {
        existing
    } else {
        let obsidian_block_id = generate_obsidian_block_id(selection, &source_element.body);
        let insertion_offset =
            obsidian_block_anchor_insert_offset(&source_element.body, markdown_block_start, markdown_block_end).ok_or_else(
                || TextSelectionExtractError::UnsafeSourcePatch {
                    reason: "cannot compute source block-id insertion point".to_string(),
                },
            )?;
        let body_start_offset = source_body_start_offset(&content, &source_origin)?;
        let content_offset = body_start_offset
            .checked_add(insertion_offset)
            .ok_or_else(|| TextSelectionExtractError::UnsafeSourcePatch {
                reason: "source patch offset overflowed".to_string(),
            })?;
        if content_offset > content.len() || !content.is_char_boundary(content_offset) {
            return Err(TextSelectionExtractError::UnsafeSourcePatch {
                reason: "source patch offset is not a valid UTF-8 boundary".to_string(),
            });
        }
        let mut updated = content.clone();
        updated.insert_str(content_offset, &format!(" ^{obsidian_block_id}"));
        patched_source = Some(updated);
        obsidian_block_id
    };

    let raw_slug = suggest_slug(Some(&text_selection_slug_seed(selection)), None);
    let slug = resolve_unique_text_selection_slug(conn, vault, &raw_slug)
        .map_err(internal_text_selection_error)?;
    let source_link = files::shortest_vault_link(vault, &format!("{}.md", source_element.slug), true)
        .map_err(internal_text_selection_error)?;
    let now = crate::commands::state::now_saved_at();
    let saved_at = DateTime::new(&now).map_err(|e| TextSelectionExtractError::Internal {
        message: e.to_string(),
    })?;

    let element = ElementFile {
        slug: slug.clone(),
        frontmatter: Frontmatter {
            frontmatter_type: FrontmatterType::Article,
            title: None,
            description: None,
            url: source_element.frontmatter.url.clone(),
            file: None,
            thumbnail: None,
            video_covers: Vec::new(),
            tags: if target_tag.is_empty() {
                Vec::new()
            } else {
                vec![target_tag.clone()]
            },
            related_notes: vec![format!("{}#^{}", source_link, obsidian_block_id)],
            source_media: None,
            saved_at,
            source: Some(
                crate::domain::element_association::TEXT_SELECTION_EXTRACTION_SOURCE.to_string(),
            ),
            width: None,
            height: None,
            author: source_element.frontmatter.author.clone(),
            position: None,
            color: None,
            icon: None,
        },
        body: selection.to_string(),
    };

    let patched_parsed = patched_source
        .as_ref()
        .map(|updated| {
            parse_markdown_document(&read_slug, updated, file_saved_at(&source_path)).map_err(|e| {
                TextSelectionExtractError::Internal {
                    message: format!("failed to parse patched source element: {e}"),
                }
            })
        })
        .transpose()?;
    let mut writes = Vec::with_capacity(2);
    if let Some(updated) = patched_source {
        writes.push(SourceFileWrite::replace(
            source_path.clone(),
            content.into_bytes(),
            updated.into_bytes(),
        ));
    }
    writes.push(SourceFileWrite::create(
        vault.element_path(&element.slug),
        crate::domain::element::serialize_element(&element).into_bytes(),
    ));
    let staged = StagedSourceMutation::stage(writes).map_err(internal_text_selection_error)?;
    let indexed = staged
        .commit_with_index(conn, "extract_text_selection", |index_conn| {
            if patched_parsed.is_some() {
                reconcile::project_source_path(index_conn, vault, &source_path)?;
            }
            index::upsert_element(index_conn, &element, Some(vault.root()))?;
            index::get_element(index_conn, &element.slug)?.ok_or_else(|| {
                anyhow::anyhow!("extracted text element missing after transactional create")
            })
        })
        .map_err(internal_text_selection_error)?;
    if let Some(reparsed) = patched_parsed.as_ref() {
        refresh_written_pictures(conn, vault, &reparsed.element.slug);
    }
    let _ = thumbnails::generate_for_element(&element, vault);
    let _ = index::sync_thumb_metadata(
        conn,
        &element.slug,
        &vault.thumb_path(&element.slug),
        Some(vault.root()),
    );
    Ok(indexed)
}

#[allow(clippy::too_many_arguments)]
fn delete_text_selection_inner(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    source_slug: String,
    selected_text: String,
    first_markdown_block_start: usize,
    first_markdown_block_end: usize,
    source_body_hash: String,
) -> Result<IndexedElement, TextSelectionExtractError> {
    validate_slug(&source_slug).map_err(|e| TextSelectionExtractError::UnsafeSourcePatch {
        reason: format!("invalid source slug: {e}"),
    })?;

    let selected_text = selected_text.trim();
    if selected_text.is_empty() {
        return Err(TextSelectionExtractError::EmptySelection);
    }

    let source_path = vault.element_path(&source_slug);
    if !source_path.exists() {
        return Err(TextSelectionExtractError::SourceNotFound { source_slug });
    }

    let (read_slug, content) =
        files::read_element_file(vault, &source_path).map_err(internal_text_selection_error)?;
    let parsed = parse_markdown_document(&read_slug, &content, file_saved_at(&source_path))
        .map_err(|e| TextSelectionExtractError::Internal {
            message: format!("failed to parse source element: {e}"),
        })?;
    let source_origin = parsed.origin.clone();
    let source_element = parsed.element;
    let source_element_kind = derive_element_kind(&source_element);
    if source_element_kind != ElementKind::Article {
        return Err(TextSelectionExtractError::SourceNotArticle {
            source_slug: source_element.slug,
        });
    }

    if compute_body_hash(&source_element.body) != source_body_hash.trim() {
        return Err(TextSelectionExtractError::StaleSelection);
    }

    let deletions = text_selection_deletion_ranges(
        &source_element.body,
        first_markdown_block_start,
        first_markdown_block_end,
        selected_text,
    )?;

    let body_start_offset = source_body_start_offset(&content, &source_origin)?;
    let mut updated = content.clone();
    // Back to front, so the ranges still ahead keep their offsets.
    for deletion in deletions.iter().rev() {
        let content_start = body_start_offset.checked_add(deletion.start).ok_or_else(|| {
            TextSelectionExtractError::UnsafeSourcePatch {
                reason: "source patch start offset overflowed".to_string(),
            }
        })?;
        let content_end = body_start_offset.checked_add(deletion.end).ok_or_else(|| {
            TextSelectionExtractError::UnsafeSourcePatch {
                reason: "source patch end offset overflowed".to_string(),
            }
        })?;
        if content_start > content_end
            || content_end > updated.len()
            || !updated.is_char_boundary(content_start)
            || !updated.is_char_boundary(content_end)
        {
            return Err(TextSelectionExtractError::UnsafeSourcePatch {
                reason: "source patch range is not a valid UTF-8 boundary".to_string(),
            });
        }
        updated.replace_range(content_start..content_end, "");
    }
    let reparsed = parse_markdown_document(&read_slug, &updated, file_saved_at(&source_path))
        .map_err(|e| TextSelectionExtractError::Internal {
            message: format!("failed to parse patched source element: {e}"),
        })?;
    let staged = StagedSourceMutation::stage(vec![SourceFileWrite::replace(
        source_path.clone(),
        content.into_bytes(),
        updated.into_bytes(),
    )])
    .map_err(internal_text_selection_error)?;
    staged
        .commit_with_index(conn, "delete_text_selection", |index_conn| {
            reconcile::project_source_path(index_conn, vault, &source_path).map(|_| ())
        })
        .map_err(internal_text_selection_error)?;
    refresh_written_pictures(conn, vault, &reparsed.element.slug);
    index::get_element(conn, &reparsed.element.slug)
        .map_err(internal_text_selection_error)?
        .ok_or_else(|| TextSelectionExtractError::Internal {
            message: format!(
                "source element '{}' missing after text deletion",
                reparsed.element.slug
            ),
        })
}

/// Rename an element's backing `.md` file while keeping filename-derived identity.
///
/// This is the canonical in-app rename path: it updates the source-of-truth
/// filename, rewrites element wikilinks and Mine-owned media references across
/// the vault, migrates derived artifacts, and preserves the existing DB row by
/// renaming its slug instead of creating a new element.
fn rename_element_file_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    old_slug: String,
    new_stem: String,
) -> Result<RenameElementResult, RenameElementError> {
    validate_slug(&old_slug).map_err(|e| RenameElementError::InvalidFilename {
        reason: e.to_string(),
    })?;

    let space = state.space_for(webview.label()).ok_or(RenameElementError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| RenameElementError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
    let vs = vault_state.as_ref().ok_or(RenameElementError::NoVault)?;

    let renamed = rename_element_file_inner(
        Some(&state),
        &vs.conn,
        &vs.vault,
        &old_slug,
        &new_stem,
    );
    if let Ok(result) = &renamed {
        // A download of this element goes on under its new name: progress,
        // Cancel and the video follow it (SPEC_DEEP_AUDIT.md, Н4).
        app.state::<crate::source_video_download::SourceVideoDownloads>()
            .follow_rename(&vs.vault, &result.old_slug, &result.new_slug);
        // So do its edit sessions (SPEC_EDITING.md, Л4.8).
        state
            .edit_sessions
            .rename(space.vault_id(), &result.old_slug, &result.new_slug);
    }
    renamed
}

/// [`rename_element_file_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn rename_element_file(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, old_slug: String, new_stem: String) -> Result<super::effects::Changed<RenameElementResult>, RenameElementError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // The rename rewrites the links of notes it finds while it runs: every
    // session of the space writes its edits first (SPEC_EDITING.md, Л4.7,
    // Л10.3).
    let sessions = SessionFlush::space(&webview);
    let outcome = rename_element_file_unannounced(webview, app, state, old_slug, new_stem);
    outcome.map(|result| {
        let renames = vec![super::effects::SpaceRename::element(&result.old_slug, &result.new_slug)];
        let answer = announcing.answer(result, renames);
        sessions.announce();
        answer
    })
}

/// Asks whether a name would be taken, while it is typed: the path shows the
/// reason under the name before the rename is tried (05.10.2026).
#[tauri::command(async, rename_all = "snake_case")]
pub fn check_element_rename(webview: tauri::Webview, state: State<'_, AppState>, old_slug: String, new_stem: String) -> Result<(), RenameElementError> {
    validate_slug(&old_slug).map_err(|e| RenameElementError::InvalidFilename {
        reason: e.to_string(),
    })?;
    let space = state.space_for(webview.label()).ok_or(RenameElementError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| RenameElementError::Internal {
            message: "vault state mutex poisoned".into(),
        })?;
    let vs = vault_state.as_ref().ok_or(RenameElementError::NoVault)?;
    check_element_rename_inner(&vs.conn, &vs.vault, &old_slug, &new_stem)
}

/// Prepare the delete window's plan for an element, from the index alone
/// (decision of 11.10.2026): the window waits for it and opens at its final
/// width, so it has to come at once. No note is read from disk here, only
/// the space's canvases, which the index does not know (SPEC_DEEP_AUDIT.md,
/// Е5.6); the deletion itself checks the notes on disk
/// (`build_delete_element_plan`).
#[tauri::command]
pub async fn prepare_delete_element(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    slug: String,
) -> Result<DeleteElementPlan, CommandError> {
    validate_slug(&slug).map_err(|e| CommandError::Internal(e.to_string()))?;
    let vault = tab_layout(&state, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let except = BTreeSet::from([slug.clone()]);
        let (element, notes) = super::state::read_owned_projection(&app, &vault, |conn| {
            Ok((
                index::get_element(conn, &slug)?,
                element_queries::list_note_file_mentions(conn, &except)?,
            ))
        })?;
        let element =
            element.ok_or_else(|| CommandError::Internal(format!("element not found: {slug}")))?;
        delete_element_plan_from_index_rows(&vault, &element, &notes)
    })
    .await
    .map_err(|error| CommandError::Internal(format!("delete plan task failed: {error}")))?
}

/// Delete an element: remove .md, selected unused media, derived artifacts, and index row.
fn delete_element_unannounced(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    slug: String,
    delete_unused_media: Option<bool>,
    offered_media: Option<Vec<String>>,
) -> Result<DeleteElementOutcome, CommandError> {
    let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
    let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;

    delete_element_inner(
        Some(&state),
        &vs.conn,
        &vs.vault,
        &slug,
        delete_unused_media,
        offered_media.as_deref(),
    )
}

/// [`delete_element_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15). `offered_media` are the paths of the files the
/// window offered to delete (`unused_media` of its plan): the deletion takes
/// no other (SPEC_DEEP_AUDIT.md, Е1.12).
#[tauri::command(async, rename_all = "snake_case")]
pub fn delete_element(webview: tauri::Webview, state: State<'_, AppState>, slug: String, delete_unused_media: Option<bool>, offered_media: Option<Vec<String>>) -> Result<super::effects::Changed<DeleteElementOutcome>, CommandError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // The element goes to the Trash with its edits written (SPEC_EDITING.md,
    // Л4.7).
    let sessions = SessionFlush::notes(&webview, vec![slug.clone()]);
    let outcome = delete_element_unannounced(webview, state, slug, delete_unused_media, offered_media);
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

/// The selected elements, each once and in order, every name checked.
fn validated_slug_set(slugs: Vec<String>) -> Result<BTreeSet<String>, CommandError> {
    let slugs: BTreeSet<String> = slugs.into_iter().collect();
    for slug in &slugs {
        validate_slug(slug).map_err(|error| CommandError::Internal(error.to_string()))?;
    }
    Ok(slugs)
}

/// Prepare the group delete window's plan, from the index alone, as
/// `prepare_delete_element` for one element (SPEC_GROUP_SELECTION.md, «Batch
/// Delete», decision of 11.10.2026). No note is read from disk here, only
/// the canvases; the deletion itself checks the notes on disk
/// (`build_delete_elements_plan`).
#[tauri::command]
pub async fn prepare_delete_elements(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    slugs: Vec<String>,
) -> Result<DeleteElementsPlan, CommandError> {
    let slugs = validated_slug_set(slugs)?;
    let vault = tab_layout(&state, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (elements, notes) = super::state::read_owned_projection(&app, &vault, |conn| {
            Ok((
                indexed_elements(conn, &slugs)?,
                element_queries::list_note_file_mentions(conn, &slugs)?,
            ))
        })?;
        delete_elements_plan_from_index_rows(&vault, &elements, &notes)
    })
    .await
    .map_err(|error| CommandError::Internal(format!("delete plan task failed: {error}")))?
}

/// Delete a selection, and the media only it uses when asked, in one
/// rollback-safe batch.
async fn delete_elements_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    slugs: Vec<String>,
    delete_unused_media: bool,
    offered_media: Option<Vec<String>>,
) -> Result<DeleteElementsOutcome, CommandError> {
    let expected_vault = tab_layout(&app.state::<AppState>(), &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
        let guard = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = guard.as_ref().ok_or(CommandError::NoVault)?;
        if vs.vault.root() != expected_vault.root() {
            return Err(CommandError::Internal(
                "active space changed before deletion".into(),
            ));
        }
        delete_elements_inner(
            Some(&state),
            &vs.conn,
            &vs.vault,
            slugs,
            delete_unused_media,
            offered_media.as_deref(),
        )
    })
    .await
    .map_err(|error| CommandError::Internal(error.to_string()))?
}

/// [`delete_elements_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15). `offered_media` as for `delete_element`.
#[tauri::command(rename_all = "snake_case")]
pub async fn delete_elements(
    webview: tauri::Webview,
    app: AppHandle,
    slugs: Vec<String>,
    delete_unused_media: bool,
    offered_media: Option<Vec<String>>,
) -> Result<super::effects::Changed<DeleteElementsOutcome>, CommandError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    // SPEC_EDITING.md, Л4.7.
    let sessions = SessionFlush::notes_async(&webview, slugs.clone()).await;
    let outcome =
        delete_elements_unannounced(webview, app, slugs, delete_unused_media, offered_media).await;
    outcome.map(|value| {
        let answer = announcing.answer(value, Vec::new());
        sessions.announce();
        answer
    })
}

/// The files of `paths` there to delete. Only a file that is not there at
/// all is left out. A file macOS will not let Mine look at (`EPERM`,
/// `EACCES`: iCloud Drive without access) is there: `Path::exists` called it
/// absent, and the delete took the element's index row, answered done and left
/// the file (live case of 14.10.2026). Now the delete refuses with the
/// Trash's words, and the reason goes to the log.
fn present_for_delete(paths: impl IntoIterator<Item = PathBuf>) -> Result<Vec<PathBuf>, CommandError> {
    let mut present = Vec::new();
    for path in paths {
        match std::fs::symlink_metadata(&path) {
            Ok(_) => present.push(path),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                log::warn!("delete: cannot look at {}: {error}", path.display());
                let permission = matches!(error.raw_os_error(), Some(libc::EPERM | libc::EACCES));
                return Err(CommandError::Internal(
                    crate::storage::source_mutation::trash_refusal_text(&path, permission),
                ));
            }
        }
    }
    Ok(present)
}

/// Delete the selected elements in one batch (SPEC_GROUP_SELECTION.md, «Batch
/// Delete»). With `delete_unused_media`, the plan is built again from the
/// index and every file it calls unused is checked against the notes on disk
/// at this moment, as for one element (`build_delete_elements_plan`); of the files
/// left unused, those the window offered go to the Trash with the elements
/// (`offered_media`, SPEC_DEEP_AUDIT.md, Е1.12). Without it no media is
/// touched and no note of the space is read. The files and the index rows go
/// in one `StagedSourceMutation`: a failure leaves every one of them.
pub(crate) fn delete_elements_inner(
    state: Option<&AppState>,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slugs: Vec<String>,
    delete_unused_media: bool,
    offered_media: Option<&[String]>,
) -> Result<DeleteElementsOutcome, CommandError> {
    let slugs = validated_slug_set(slugs)?;
    if slugs.is_empty() {
        return Ok(DeleteElementsOutcome {
            removed: 0,
            kept_media: Vec::new(),
        });
    }
    // Retaining media needs no vault-wide media reference analysis.
    let plan = if delete_unused_media {
        let mut plan = build_delete_elements_plan(conn, vault, &slugs)?;
        keep_media_the_window_did_not_offer(&mut plan.unused_media, offered_media);
        Some(plan)
    } else {
        None
    };
    let mut paths: BTreeSet<PathBuf> = slugs.iter().map(|slug| vault.element_path(slug)).collect();
    if let Some(plan) = &plan {
        paths.extend(plan.unused_media.iter().map(|media| media.absolute_path.clone()));
    }
    // No watcher lives in a CLI process; the app's own watcher must in fact
    // see an out-of-process mutation, so suppression applies only in-app.
    if let Some(state) = state {
        state.suppress_paths(
            paths.iter().cloned(),
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )?;
    }
    let staged = StagedSourceMutation::stage(
        present_for_delete(paths)?.into_iter().map(SourceFileWrite::delete).collect(),
    )
    .map_err(CommandError::from)?;
    let removed = staged
        .commit_with_index(conn, "delete_elements", |index_conn| {
            let mut removed = 0;
            for slug in &slugs {
                removed += usize::from(index::remove_element(index_conn, slug)?);
            }
            Ok(removed)
        })
        .map_err(CommandError::from)?;
    for slug in &slugs {
        thumbnails::remove_element_pictures(vault, slug);
        if let Err(error) = article_audio::delete_all_artifacts(vault, slug) {
            log::warn!("failed to clean deleted element audio for {slug}: {error:#}");
        }
    }
    Ok(DeleteElementsOutcome {
        removed,
        // Only a deletion asked to take the media reports what it left.
        kept_media: plan.map(|plan| plan.shared_media).unwrap_or_default(),
    })
}

/// Delete one element and, when asked, the media only it uses. The media are
/// checked against the notes on disk at this moment (decision of
/// 11.10.2026): a file another note uses stays, and the outcome names it. A
/// file the window did not offer (`offered_media`) is never taken: one that
/// lost its other user while the window was open stays where it is
/// (SPEC_DEEP_AUDIT.md, Е1.12).
pub(crate) fn delete_element_inner(
    state: Option<&AppState>,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slug: &str,
    delete_unused_media: Option<bool>,
    offered_media: Option<&[String]>,
) -> Result<DeleteElementOutcome, CommandError> {
    validate_slug(slug).map_err(|e| CommandError::Internal(e.to_string()))?;
    // Retaining media needs no vault-wide media reference analysis.
    if delete_unused_media == Some(false) {
        return delete_elements_inner(state, conn, vault, vec![slug.to_string()], false, None).map(
            |outcome| DeleteElementOutcome {
                removed: outcome.removed > 0,
                kept_media: Vec::new(),
            },
        );
    }
    let mut plan = build_delete_element_plan(conn, vault, slug)?;
    if delete_unused_media == Some(true) {
        keep_media_the_window_did_not_offer(&mut plan.unused_media, offered_media);
    }

    let media_paths: BTreeSet<PathBuf> = match delete_unused_media {
        Some(true) => plan
            .unused_media
            .iter()
            .map(|media| media.absolute_path.clone())
            .collect(),
        Some(false) => BTreeSet::new(),
        None => plan
            .unused_media
            .iter()
            .filter(|media| media.slug_owned_primary)
            .map(|media| media.absolute_path.clone())
            .collect(),
    };

    let markdown_path = vault.element_path(slug);
    let mut source_paths = BTreeSet::from([markdown_path]);
    source_paths.extend(media_paths);
    // No watcher lives in a CLI process; the app's own watcher must in fact
    // see an out-of-process mutation, so suppression applies only in-app.
    if let Some(state) = state {
        state.suppress_paths(
            source_paths.iter().cloned(),
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )?;
    }

    let staged = StagedSourceMutation::stage(
        present_for_delete(source_paths.iter().cloned())?
            .into_iter()
            .map(SourceFileWrite::delete)
            .collect(),
    )
    .map_err(CommandError::from)?;

    let removed = staged
        .commit_with_index(conn, "delete_element", |index_conn| {
            index::remove_element(index_conn, slug)
        })
        .map_err(CommandError::from)?;

    thumbnails::remove_element_pictures(vault, slug);
    if let Err(e) = article_audio::delete_all_artifacts(vault, slug) {
        log::warn!("failed to delete article audio for {slug}: {e:#}");
    }

    Ok(DeleteElementOutcome {
        removed,
        // Only a deletion asked to take the media reports what it left.
        kept_media: if delete_unused_media == Some(true) {
            plan.shared_media
        } else {
            Vec::new()
        },
    })
}

/// Merge selected elements into one new article element while preserving media files
/// and rewriting external element-to-element references to the new element.
fn merge_elements_unannounced(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_slugs: Vec<String>,
    mut timing: MergeTiming,
) -> Result<MergeElementsResult, MergeElementsError> {
    let space = state.space_for(webview.label()).ok_or(MergeElementsError::NoVault)?;
    let vault_state = timing.time(MergeStep::SpaceLock, || space.vault_state.lock()).map_err(|_| {
        MergeElementsError::Internal {
            message: "vault state mutex poisoned".into(),
        }
    })?;
    let vs = vault_state.as_ref().ok_or(MergeElementsError::NoVault)?;
    let vault = timing
        .time(MergeStep::Layout, || files::layout_for_new_files(&vs.vault))
        .map_err(internal_merge_error)?;
    let mut result =
        merge_elements_timed(Some(&state), &vs.conn, &vault, ordered_slugs, timing)?.result;
    let announcing = std::time::Instant::now();

    // The tabs learn of the merged and the removed elements from the command's
    // answer and its news (`ChangeNews`).
    crate::commands::space_events::announce_to_vault(&app, &vault, 
        "thumb:updated",
        ThumbUpdatedPayload {
            slug: result.merged_slug.clone(),
            is_text: true,
        },
    );
    result.timing.add(MergeStep::Announce, announcing.elapsed());

    Ok(result)
}

/// [`merge_elements_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async, rename_all = "snake_case")]
pub fn merge_elements(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>, ordered_slugs: Vec<String>) -> Result<super::effects::Changed<MergeElementsResult>, MergeElementsError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let mut timing = MergeTiming::default();
    // A merge rewrites the links of notes it finds while it runs: every
    // session of the space writes its edits first (SPEC_EDITING.md, Л4.7).
    let sessions = timing.time(MergeStep::FlushEdits, || SessionFlush::space(&webview));
    let outcome = merge_elements_unannounced(webview, app, state, ordered_slugs, timing);
    outcome.map(|mut result| {
        let elements = result.timing.time(MergeStep::Announce, || {
            let elements = announcing.answer((), Vec::new()).elements;
            sessions.announce();
            elements
        });
        super::effects::Changed {
            value: result,
            elements,
        }
    })
}

/// A deletion takes to the Trash exactly the files its window offered
/// (decision of 13.10.2026, SPEC_DEEP_AUDIT.md, Е1.12): `unused` keeps only
/// them. A file the fresh plan calls unused that the window did not offer,
/// because the note that used it let it go while the window was open, stays
/// where it is (Orphans shows it). An offered file another note took up
/// meanwhile is already among the plan's shared media, which the outcome
/// names (`Media kept`). `offered` is `None` where no window showed a plan:
/// the CLI deletes by the plan it builds itself.
fn keep_media_the_window_did_not_offer(
    unused: &mut Vec<DeleteElementMedia>,
    offered: Option<&[String]>,
) {
    if let Some(offered) = offered {
        unused.retain(|media| offered.contains(&media.path));
    }
}

/// The plan the deletion acts on: the index, first brought up to the files,
/// gives the plan (`build_delete_element_plan_from_index`), and every file it
/// calls unused is checked against the notes on disk that may use it. A note
/// saved a moment ago is in the index once it is brought up to the files; a
/// file such a note uses moves to the shared media and stays (decision of
/// 11.10.2026). Only the notes the index names as maybe using one of the
/// files are read (SPEC_DEEP_AUDIT.md, Н5, Е5.5).
pub(crate) fn build_delete_element_plan(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slug: &str,
) -> Result<DeleteElementPlan, CommandError> {
    bring_index_up_to_files(conn, vault)?;
    let mut plan = build_delete_element_plan_from_index(conn, vault, slug)?;
    check_unused_media_on_disk(
        conn,
        vault,
        &mut plan.unused_media,
        &mut plan.shared_media,
        &BTreeSet::from([vault.element_path(slug)]),
    )?;
    Ok(plan)
}

/// The plan the group deletion acts on, as `build_delete_element_plan` for one
/// element (SPEC_GROUP_SELECTION.md, «Batch Delete»): the index's plan of the
/// whole selection, with every file it calls unused checked against the notes
/// on disk that may use it, every selected note skipped since it goes too.
pub(crate) fn build_delete_elements_plan(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slugs: &BTreeSet<String>,
) -> Result<DeleteElementsPlan, CommandError> {
    bring_index_up_to_files(conn, vault)?;
    let elements = indexed_elements(conn, slugs)?;
    let notes = element_queries::list_note_file_mentions(conn, slugs)?;
    let mut plan = delete_elements_plan_from_index_rows(vault, &elements, &notes)?;
    let going: BTreeSet<PathBuf> = slugs.iter().map(|slug| vault.element_path(slug)).collect();
    check_unused_media_on_disk(conn, vault, &mut plan.unused_media, &mut plan.shared_media, &going)?;
    Ok(plan)
}

/// Bring the index up to the files before an action takes from it the
/// notes it reads (SPEC_DEEP_AUDIT.md, Н5): the pass reads only the notes
/// changed since the last one, so a note that took a file or a link into its
/// text in Obsidian while nothing watched the space is a candidate, as its
/// file says. A note the pass cannot read does not stop the action, and one
/// whose contents are in iCloud is not waited for: it stays as the index
/// holds it until the background pass reads it (SPEC_CLOUD_STORAGE.md, Х12).
pub(crate) fn bring_index_up_to_files(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
) -> anyhow::Result<()> {
    reconcile::reconcile_vault_for_action(conn, vault)
        .map(|_| ())
        .map_err(|error| anyhow::anyhow!("bring the index up to the files: {error}"))
}

/// Moves every file of `unused` that a note on disk or a canvas uses to
/// `shared`, with those notes and canvases as its `referenced_by`. `going`
/// are the notes deleted with the media. The index must be up to the files
/// (`bring_index_up_to_files`): it names the notes to read.
fn check_unused_media_on_disk(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    unused: &mut Vec<DeleteElementMedia>,
    shared: &mut Vec<DeleteElementMedia>,
    going: &BTreeSet<PathBuf>,
) -> Result<(), CommandError> {
    let candidates: Vec<PathBuf> = unused
        .iter()
        .map(|media| media.absolute_path.clone())
        .collect();
    let users = media_users_on_disk(conn, vault, &candidates, going)?;
    let (still_used, left): (Vec<_>, Vec<_>) = std::mem::take(unused)
        .into_iter()
        .partition(|media| users.contains_key(&media.absolute_path));
    *unused = left;
    for mut media in still_used {
        media.referenced_by = users[&media.absolute_path].iter().cloned().collect();
        shared.push(media);
    }
    Ok(())
}

/// The selected elements the index holds, in the order of `slugs`. An element the
/// index no longer holds is already gone: it is left out, not refused.
fn indexed_elements(
    conn: &rusqlite::Connection,
    slugs: &BTreeSet<String>,
) -> anyhow::Result<Vec<IndexedElement>> {
    let mut elements = Vec::with_capacity(slugs.len());
    for slug in slugs {
        if let Some(element) = index::get_element(conn, slug)? {
            elements.push(element);
        }
    }
    Ok(elements)
}

/// The plan of the delete window, from the index alone (decision of
/// 11.10.2026): which notes use the element's media is read from what the index
/// holds of each note, its frontmatter file and thumbnail and its body. No
/// note is read from disk.
pub(crate) fn build_delete_element_plan_from_index(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slug: &str,
) -> Result<DeleteElementPlan, CommandError> {
    let element = index::get_element(conn, slug)?
        .ok_or_else(|| CommandError::Internal(format!("element not found: {slug}")))?;
    let notes = element_queries::list_note_file_mentions(conn, &BTreeSet::from([slug.to_string()]))?;
    delete_element_plan_from_index_rows(vault, &element, &notes)
}

/// `build_delete_element_plan_from_index` over rows already read: the element and
/// every other indexed note. One resolver serves the element's own media, the
/// notes and the canvases that may use them, so the file list is walked at
/// most once.
fn delete_element_plan_from_index_rows(
    vault: &VaultLayout,
    element: &IndexedElement,
    notes: &[element_queries::NoteFileMentions],
) -> Result<DeleteElementPlan, CommandError> {
    let mut resolver = media_refs::MediaResolver::new(vault);
    let media = collect_delete_media_for_element(vault, element, &mut resolver);
    let (unused_media, shared_media) = split_media_by_index_users(vault, &mut resolver, media, notes)?;
    Ok(DeleteElementPlan {
        slug: element.slug.clone(),
        markdown_file: format!("{}.md", element.slug),
        unused_media,
        shared_media,
    })
}

/// The group delete window's plan over rows already read: the selected elements
/// the index holds and every indexed note outside the selection
/// (SPEC_GROUP_SELECTION.md, «Batch Delete»). The media of every selected
/// element are joined by path, so a file several of them use is offered once,
/// and `referenced_by` of an unused file names the selected elements that use
/// it. One resolver serves the whole plan.
fn delete_elements_plan_from_index_rows(
    vault: &VaultLayout,
    elements: &[IndexedElement],
    notes: &[element_queries::NoteFileMentions],
) -> Result<DeleteElementsPlan, CommandError> {
    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut media: BTreeMap<String, DeleteElementMedia> = BTreeMap::new();
    for element in elements {
        for (path, mut item) in collect_delete_media_for_element(vault, element, &mut resolver) {
            match media.get_mut(&path) {
                Some(existing) => {
                    existing.slug_owned_primary |= item.slug_owned_primary;
                    existing.referenced_by.push(element.slug.clone());
                }
                None => {
                    item.referenced_by = vec![element.slug.clone()];
                    media.insert(path, item);
                }
            }
        }
    }
    let (unused_media, shared_media) = split_media_by_index_users(vault, &mut resolver, media, notes)?;
    let slugs: Vec<String> = elements.iter().map(|element| element.slug.clone()).collect();
    Ok(DeleteElementsPlan {
        markdown_files: slugs.iter().map(|slug| format!("{slug}.md")).collect(),
        slugs,
        unused_media,
        shared_media,
    })
}

/// Splits `media` by the indexed notes and the canvases that use each file: a
/// file none of them uses is unused and keeps its `referenced_by`; a file some
/// note or canvas uses is shared, and `referenced_by` names those notes by
/// slug and those canvases by their path from the space root (`Board.canvas`).
/// Path resolution runs only for a note whose references hold a candidate's
/// name. The index does not know canvases: every one is read
/// (SPEC_DEEP_AUDIT.md, Е5.6).
fn split_media_by_index_users(
    vault: &VaultLayout,
    resolver: &mut media_refs::MediaResolver<'_>,
    media: BTreeMap<String, DeleteElementMedia>,
    notes: &[element_queries::NoteFileMentions],
) -> Result<(Vec<DeleteElementMedia>, Vec<DeleteElementMedia>), CommandError> {
    let candidates: Vec<PathBuf> = media
        .values()
        .map(|media| media.absolute_path.clone())
        .collect();
    let mut users = MediaUsers::new(&candidates);
    if users.wanted() {
        for note in notes {
            if let Err(error) = validate_slug(&note.slug) {
                log::warn!(
                    "delete plan skipped invalid indexed element slug {:?}: {}",
                    note.slug,
                    error
                );
                continue;
            }
            let references = iter_file_references(&note.body);
            users.add_note(resolver, &NoteFiles::of_row(note, &references));
        }
        users.add_canvases(vault, resolver, &read_canvases(vault)?);
    }
    let users = users.into_users();

    let mut unused_media = Vec::new();
    let mut shared_media = Vec::new();
    for mut media in media.into_values() {
        if let Some(refs) = users.get(&media.absolute_path) {
            media.referenced_by = refs.iter().cloned().collect();
            shared_media.push(media);
        } else {
            unused_media.push(media);
        }
    }
    Ok((unused_media, shared_media))
}

/// The notes on disk and the canvases that use each of `media`: notes by
/// slug, canvases by their path from the space root (SPEC_AUDIT_FIXES.md,
/// Ф4; SPEC_DEEP_AUDIT.md, Н5, Е5.5, Е5.6). The index, which the caller
/// brought up to the files (`bring_index_up_to_files`), names the notes that
/// may use one of the files (`notes_that_may_name`); only they are read, and
/// their text decides, so a reference counts in whatever form the parser
/// reads it: a percent-encoded Markdown path, an escaped YAML value, another
/// Unicode normalization, and any link form Obsidian reads, not only an
/// embed (`iter_file_references`, Г1.1). A note outside the candidates is not
/// read: one iCloud took away is not brought back, and one that cannot be
/// read stops nothing. A candidate gone since the index named it uses
/// nothing; one that cannot be read stops the action. `skip` are the notes
/// going away with the media: one element, or a whole selection.
pub(crate) fn media_users_on_disk(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media: &[PathBuf],
    skip: &BTreeSet<PathBuf>,
) -> anyhow::Result<BTreeMap<PathBuf, BTreeSet<String>>> {
    let mut users = MediaUsers::new(media);
    if !users.wanted() {
        return Ok(users.into_users());
    }
    let mut resolver = media_refs::MediaResolver::new(vault);
    let names = users.folded_names();
    for note in notes_that_may_name(conn, vault, &names)? {
        if skip.contains(&note) || !note.is_file() {
            continue;
        }
        let (slug, content) = files::read_element_file(vault, &note)?;
        let element = parse_markdown_document(&slug, &content, file_saved_at(&note))?.element;
        let references = iter_file_references(&element.body);
        users.add_note(&mut resolver, &NoteFiles::of_element(&element, &references));
    }
    users.add_canvases(vault, &mut resolver, &read_canvases(vault)?);
    Ok(users.into_users())
}

/// The notes that may name one of the files `names` (folded by
/// `fold_media_name`), by the index alone: those whose frontmatter file or
/// thumbnail, or a reference of whose text, holds one of the names, as
/// written or percent-decoded (`media_reference_forms`), and every collection
/// page, whose text the index does not hold. Every reference that resolves
/// to a file holds its name, so every note that uses one of them is here,
/// with maybe one that names another file of the same name. No note is read
/// here.
pub(crate) fn notes_that_may_name(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    names: &[String],
) -> anyhow::Result<Vec<PathBuf>> {
    let mut candidates = Vec::new();
    if names.is_empty() {
        return Ok(candidates);
    }
    for note in element_queries::list_note_file_mentions(conn, &BTreeSet::new())? {
        if let Err(error) = validate_slug(&note.slug) {
            log::warn!("skipped invalid indexed element slug {:?}: {}", note.slug, error);
            continue;
        }
        let references = iter_file_references(&note.body);
        let forms = media_reference_forms(&NoteFiles::of_row(&note, &references));
        if forms
            .iter()
            .any(|form| names.iter().any(|name| form.contains(name.as_str())))
        {
            candidates.push(vault.element_path(&note.slug));
        }
    }
    candidates.extend(collection_pages(conn, vault)?);
    Ok(candidates)
}

/// The collection pages the index knows, by path. The index does not hold
/// their text, so every action that reads the notes that may name something
/// reads them too.
fn collection_pages(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
) -> anyhow::Result<Vec<PathBuf>> {
    let mut pages = Vec::new();
    for slug in element_queries::list_collection_page_slugs(conn)? {
        if validate_slug(&slug).is_ok() {
            pages.push(vault.element_path(&slug));
        }
    }
    Ok(pages)
}

/// The notes that may link to a note `moves` moves, or name a media file
/// it moves (`moved_media_names`, folded), by the index alone: those whose
/// text, `Mine Related Notes`, collections, file or thumbnail holds the name
/// of a moved note (`NoteMoves::may_be_linked_from`) or of a moved file, and
/// every collection page (SPEC_DEEP_AUDIT.md, Н5, Е5.5). Sorted, each once.
/// No note is read here.
fn notes_that_may_link(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    moves: &NoteMoves,
    moved_media_names: &[String],
) -> anyhow::Result<BTreeSet<PathBuf>> {
    let mut candidates: BTreeSet<PathBuf> = notes_that_may_name(conn, vault, moved_media_names)?
        .into_iter()
        .collect();
    for note in element_queries::list_note_link_texts(conn)? {
        if validate_slug(&note.slug).is_ok() && moves.may_be_linked_from(&note.text) {
            candidates.insert(vault.element_path(&note.slug));
        }
    }
    candidates.extend(collection_pages(conn, vault)?);
    Ok(candidates)
}

/// Every file a canvas of the space shows, as a path: what Orphans counts as
/// in use besides the notes (SPEC_DEEP_AUDIT.md, Е5.6).
pub(crate) fn files_canvases_show(vault: &VaultLayout) -> anyhow::Result<Vec<PathBuf>> {
    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut shown = Vec::new();
    for canvas in read_canvases(vault)? {
        shown.extend(
            canvas
                .references
                .root_paths
                .iter()
                .map(|root_path| vault.root().join(root_path)),
        );
        let Ok(beside) = vault.slug_for_path(&canvas.path.with_extension("md")) else {
            continue;
        };
        for reference in &canvas.references.text_references {
            shown.extend(resolver.resolve_file_reference(&beside, reference));
        }
    }
    Ok(shown)
}

/// A canvas of the space with what it shows (`domain/canvas.rs`).
struct ReadCanvas {
    path: PathBuf,
    references: crate::domain::canvas::CanvasFileReferences,
}

/// Every canvas of the space, read (SPEC_DEEP_AUDIT.md, Е5.6). The index does
/// not know canvases, so each one is a candidate: the walk lists folders for
/// `.canvas` names without opening a note, and only canvases are read. A
/// canvas whose contents iCloud took away is not brought back for this, and
/// one that cannot be read or is not JSON is left out; both are logged.
fn read_canvases(vault: &VaultLayout) -> anyhow::Result<Vec<ReadCanvas>> {
    let mut canvases = Vec::new();
    for path in files::scan_canvas_files(vault)? {
        if crate::storage::cloud_files::is_content_offloaded(&path) {
            log::info!(
                "left out a canvas whose contents are in iCloud: {}",
                path.display()
            );
            continue;
        }
        let read = std::fs::read_to_string(&path)
            .map_err(anyhow::Error::from)
            .and_then(|json| {
                crate::domain::canvas::canvas_file_references(&json).map_err(anyhow::Error::from)
            });
        match read {
            Ok(references) => canvases.push(ReadCanvas { path, references }),
            Err(error) => {
                log::warn!("could not read the canvas {}: {error:#}", path.display());
            }
        }
    }
    Ok(canvases)
}

/// What one note says about files, wherever it was read: from disk
/// (`media_users_on_disk`) or from the index
/// (`build_delete_element_plan_from_index`).
struct NoteFiles<'a> {
    slug: &'a str,
    /// The files the properties name: `file`, `thumbnail` and the covers of
    /// the videos of the text (SPEC_NOTE_BODY_CONTENT.md, МТ11.5).
    properties: Vec<&'a str>,
    references: &'a [FileReference],
}

impl<'a> NoteFiles<'a> {
    /// A note parsed from disk, whose body makes `references`.
    fn of_element(element: &'a ElementFile, references: &'a [FileReference]) -> Self {
        Self {
            slug: &element.slug,
            properties: primary_media::property_files(element)
                .into_iter()
                .map(|(_, reference)| reference)
                .collect(),
            references,
        }
    }

    /// A note as the index holds it, whose body makes `references`. The
    /// row's media file is the element's primary media file whatever names
    /// it; one named by an embed is among `references` as well.
    fn of_row(note: &'a element_queries::NoteFileMentions, references: &'a [FileReference]) -> Self {
        Self {
            slug: &note.slug,
            properties: note
                .media_file
                .as_deref()
                .into_iter()
                .chain(note.thumbnail.as_deref())
                .chain(note.cover_files.iter().map(String::as_str))
                .collect(),
            references,
        }
    }
}

/// The notes that use each of a set of media files, gathered one note at a
/// time. Path resolution, the expensive step, runs only for a note whose
/// references hold a candidate's name.
struct MediaUsers<'m> {
    names: Vec<(&'m PathBuf, String)>,
    users: BTreeMap<PathBuf, BTreeSet<String>>,
}

impl<'m> MediaUsers<'m> {
    fn new(media: &'m [PathBuf]) -> Self {
        Self {
            names: media
                .iter()
                .filter_map(|path| Some((path, fold_media_name(path.file_name()?.to_str()?))))
                .collect(),
            users: BTreeMap::new(),
        }
    }

    /// Whether there is a file to look for at all: without one, no note
    /// needs reading.
    fn wanted(&self) -> bool {
        !self.names.is_empty()
    }

    /// The names of the files looked for, folded (`fold_media_name`).
    fn folded_names(&self) -> Vec<String> {
        self.names.iter().map(|(_, name)| name.clone()).collect()
    }

    /// The canvases among `canvases` that show each file: by their path from
    /// the space root.
    fn add_canvases(
        &mut self,
        vault: &VaultLayout,
        resolver: &mut media_refs::MediaResolver<'_>,
        canvases: &[ReadCanvas],
    ) {
        for canvas in canvases {
            let Some(canvas_path) = vault.root_relative_reference(&canvas.path) else {
                continue;
            };
            for (path, _) in &self.names {
                if canvas_shows_media(vault, resolver, &canvas.path, &canvas.references, path) {
                    self.users
                        .entry((*path).clone())
                        .or_default()
                        .insert(canvas_path.clone());
                }
            }
        }
    }

    fn add_note(&mut self, resolver: &mut media_refs::MediaResolver<'_>, note: &NoteFiles<'_>) {
        let forms = media_reference_forms(note);
        for (path, name) in &self.names {
            if forms.iter().any(|form| form.contains(name.as_str()))
                && note_uses_media(resolver, note, path)
            {
                self.users
                    .entry((*path).clone())
                    .or_default()
                    .insert(note.slug.to_string());
            }
        }
    }

    fn into_users(self) -> BTreeMap<PathBuf, BTreeSet<String>> {
        self.users
    }
}

/// Whether `note` names `media_path` in a property (its file, its thumbnail,
/// a cover of a video of its text) or in any reference of its body.
fn note_uses_media(
    resolver: &mut media_refs::MediaResolver<'_>,
    note: &NoteFiles<'_>,
    media_path: &Path,
) -> bool {
    note.properties
        .iter()
        .any(|reference| {
            resolver
                .resolve_indexed_media(note.slug, reference)
                .is_some_and(|path| same_path(&path, media_path))
        })
        || note.references.iter().any(|reference| {
            resolver
                .resolve_file_reference(note.slug, reference)
                .is_some_and(|path| same_path(&path, media_path))
        })
}

/// A file name or a reference in one Unicode normalization and one letter
/// case: the way the file system compares names, so the pre-resolution match
/// never misses a reference the resolver would accept.
fn fold_media_name(text: &str) -> String {
    text.nfc().collect::<String>().to_lowercase()
}

/// Every reference of `note` that `note_uses_media` resolves (the files its
/// properties name, each body reference), as written and percent-decoded,
/// folded by `fold_media_name`.
fn media_reference_forms(note: &NoteFiles<'_>) -> Vec<String> {
    note.properties
        .iter()
        .copied()
        .chain(note.references.iter().map(|reference| reference.target.as_str()))
        .flat_map(|reference| {
            let decoded = percent_encoding::percent_decode_str(reference).decode_utf8_lossy();
            [fold_media_name(reference), fold_media_name(&decoded)]
        })
        .collect()
}

pub(crate) fn merge_elements_inner(
    state: Option<&AppState>,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    ordered_slugs: Vec<String>,
) -> Result<MergeElementsMutation, MergeElementsError> {
    merge_elements_timed(state, conn, vault, ordered_slugs, MergeTiming::default())
}

/// [`merge_elements_inner`], adding each step's time to `timing`
/// (SPEC_ELEMENT_MERGE.md, «Замер слияния»): the result carries it.
pub(crate) fn merge_elements_timed(
    state: Option<&AppState>,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    ordered_slugs: Vec<String>,
    mut timing: MergeTiming,
) -> Result<MergeElementsMutation, MergeElementsError> {
    let plan = plan_merge_elements(conn, vault, ordered_slugs, &mut timing)?;
    apply_merge_plan(state, conn, vault, plan, timing)
}

/// A merge read from disk and ready to write. It carries the text of every
/// note it was built from: the write goes ahead only while the notes still
/// hold that text.
struct MergePlan {
    ordered_slugs: Vec<String>,
    sources: Vec<MergeSourceElement>,
    merged_element: ElementFile,
    /// The merged element's text: `merged_element` with the sources' own
    /// properties (SPEC_ELEMENT_MERGE.md, «New Frontmatter»).
    merged_text: String,
    reference_writes: Vec<MergeReferenceWrite>,
    /// The covers of YouTube videos that take a name saying their video
    /// (SPEC_ELEMENT_MERGE.md, «Video Covers»).
    cover_renames: Vec<FileRename>,
}

fn plan_merge_elements(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    ordered_slugs: Vec<String>,
    timing: &mut MergeTiming,
) -> Result<MergePlan, MergeElementsError> {
    let ordered_slugs = validate_merge_slugs(ordered_slugs)?;
    // The notes that link the merged elements are taken from the index brought
    // up to the files, and only they are read (SPEC_DEEP_AUDIT.md, Н5, Е5.5).
    timing
        .time(MergeStep::IndexUpToFiles, || bring_index_up_to_files(conn, vault))
        .map_err(internal_merge_error)?;
    let selected_slugs: BTreeSet<String> = ordered_slugs.iter().cloned().collect();
    let sources = timing.time(MergeStep::ReadSources, || load_merge_source_elements(vault, &ordered_slugs))?;
    timing.elements = u32::try_from(sources.len()).unwrap_or(u32::MAX);
    timing.pictures = u32::try_from(merge_source_pictures(&sources)).unwrap_or(u32::MAX);
    let merged_slug = timing.time(MergeStep::MergedName, || merged_element_slug(conn, vault, &sources))?;
    let moves = timing.time(MergeStep::ScanSpaceFiles, || merge_note_moves(vault, &sources, &merged_slug))?;
    let (merged_element, merged_text, cover_renames) = timing.time(MergeStep::Compose, || {
        let covers = plan_merged_video_covers(conn, vault, &sources, &selected_slugs, &moves, &merged_slug)?;
        let mut merged_element = build_merged_element(&sources, &moves, merged_slug, &covers)?;
        merged_element.body = retarget_wikilinks(&merged_element.body, |target| moves.retarget(target));
        let merged_text = merged_element_text(&merged_element, &sources)?;
        Ok::<_, MergeElementsError>((merged_element, merged_text, covers.renames))
    })?;
    let reference_writes = timing.time(MergeStep::ReferenceWrites, || {
        build_merge_reference_writes(conn, vault, &selected_slugs, &moves)
    })?;
    Ok(MergePlan {
        ordered_slugs,
        sources,
        merged_element,
        merged_text,
        reference_writes,
        cover_renames,
    })
}

/// The cover of the video a source was saved from: its `url` is a YouTube
/// video and its `thumbnail` holds the cover of that video. The cover is
/// given as the file its property names, without the brackets of a link.
fn youtube_cover(element: &ElementFile) -> Option<(String, String)> {
    let video = mine_core::domain::video_source::parse_youtube_source(element.frontmatter.url.as_deref()?)?;
    let cover = trimmed_option(element.frontmatter.thumbnail.as_deref()).and_then(normalize_attachment_reference)?;
    Some((video.video_id, cover))
}

/// The address of the merged element and the source whose cover becomes its
/// `thumbnail`: the first address and the first cover in merge order
/// (SPEC_ELEMENT_MERGE.md, «New Frontmatter»).
fn merged_address_and_cover(sources: &[MergeSourceElement]) -> (Option<String>, Option<usize>) {
    let cover = sources
        .iter()
        .position(|source| trimmed_option(source.element.frontmatter.thumbnail.as_deref()).is_some());
    (first_safe_url_frontmatter(sources), cover)
}

/// What the merge does with the covers of YouTube videos
/// (SPEC_ELEMENT_MERGE.md, «Video Covers»; SPEC_NOTE_BODY_CONTENT.md, МТ11.5).
#[derive(Debug, Default)]
struct MergedVideoCovers {
    /// `Mine Video Covers` of the merged element: one entry for a video,
    /// the first in merge order.
    list: Vec<String>,
    /// The `thumbnail` of the merged element when its file takes a new name.
    thumbnail: Option<String>,
    /// The cover files that take a name saying their video.
    renames: Vec<FileRename>,
}

/// Plan the covers of the merged element.
///
/// The entries of `Mine Video Covers` of every source are joined, one entry
/// for a video. The cover of a source saved from a YouTube page, its
/// `thumbnail`, joins the list too, so the video keeps its cover under the
/// player of its line and the cover is not embedded in the section as a
/// picture. A cover is paired with its video by the identifier in its file
/// name: a cover named after its note is renamed to
/// `<merged note> (poster <video id>).<ext>`. It keeps its name when another
/// note or the text of a merged one names the file, or when the file is not
/// in the space: then the entry stands in the list without a video.
///
/// The one cover that stays out of the list is the cover that becomes the
/// `thumbnail` of the merged element while the address of the merged element
/// is its video: there the two are paired as in a note saved from YouTube.
fn plan_merged_video_covers(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    sources: &[MergeSourceElement],
    selected_slugs: &BTreeSet<String>,
    moves: &NoteMoves,
    merged_slug: &str,
) -> Result<MergedVideoCovers, MergeElementsError> {
    use mine_core::domain::video_source::{parse_youtube_source, video_cover_id, video_cover_stem};

    let merged_note = format!("{merged_slug}.md");
    let merged_name = merged_slug.rsplit('/').next().unwrap_or(merged_slug);
    let (merged_url, merged_cover) = merged_address_and_cover(sources);
    let merged_video = merged_url
        .as_deref()
        .and_then(parse_youtube_source)
        .map(|video| video.video_id);
    let mut resolver = media_refs::MediaResolver::new(vault);

    // The covers that need a new name, as files of the space.
    let candidates: Vec<PathBuf> = sources
        .iter()
        .filter_map(|source| {
            let (video, cover) = youtube_cover(&source.element)?;
            (video_cover_id(&cover).as_deref() != Some(video.as_str()))
                .then(|| resolver.resolve_indexed_media(&source.element.slug, &cover))
                .flatten()
        })
        .collect();
    // A file some note names besides the `thumbnail` of its source keeps
    // its name: a note outside the merge, or the text of a merged one.
    let mut users = MediaUsers::new(&candidates);
    if users.wanted() {
        for note in element_queries::list_note_file_mentions(conn, selected_slugs).map_err(internal_merge_error)? {
            if validate_slug(&note.slug).is_err() {
                continue;
            }
            let references = iter_file_references(&note.body);
            users.add_note(&mut resolver, &NoteFiles::of_row(&note, &references));
        }
        for source in sources {
            let references = iter_file_references(&source.element.body);
            users.add_note(
                &mut resolver,
                &NoteFiles {
                    slug: &source.element.slug,
                    properties: Vec::new(),
                    references: &references,
                },
            );
        }
    }
    let named_elsewhere = users.into_users();
    let mut occupied = files::scan_vault_file_paths(vault).map_err(internal_merge_error)?;

    let mut covers = MergedVideoCovers::default();
    let mut covered = BTreeSet::new();
    for (index, source) in sources.iter().enumerate() {
        let note = format!("{}.md", source.element.slug);
        let carried = |reference: &str| {
            retarget_note_relative_property(reference, moves, &note, &merged_note)
                .unwrap_or_else(|| reference.to_string())
        };
        if let Some((video, cover)) = youtube_cover(&source.element) {
            let is_merged_cover = Some(index) == merged_cover;
            let paired_by_address = is_merged_cover && merged_video.as_deref() == Some(video.as_str());
            if covered.insert(video.clone()) && !paired_by_address {
                let renamed = (video_cover_id(&cover).as_deref() != Some(video.as_str()))
                    .then(|| resolver.resolve_indexed_media(&source.element.slug, &cover))
                    .flatten()
                    .filter(|path| !named_elsewhere.contains_key(path))
                    .and_then(|from| {
                        let extension = from.extension()?.to_str()?.to_string();
                        let stem = mine_core::save::select_unique_file_stem(
                            &video_cover_stem(merged_name, &video),
                            &extension,
                            &occupied,
                        )
                        .ok()?;
                        let name = format!("{stem}.{extension}");
                        let to = from.with_file_name(&name);
                        occupied.extend(vault.root_relative_reference(&to));
                        covers.renames.push(FileRename { from, to });
                        Some(name)
                    });
                let entry = match renamed {
                    Some(name) => {
                        if is_merged_cover {
                            covers.thumbnail = Some(name.clone());
                        }
                        name
                    }
                    None => carried(&cover),
                };
                push_unique(&mut covers.list, entry);
            }
        }
        for entry in &source.element.frontmatter.video_covers {
            let entry = carried(entry);
            // A second cover of a video already covered stays out of the list.
            if video_cover_id(&entry).is_none_or(|video| covered.insert(video)) {
                push_unique(&mut covers.list, entry);
            }
        }
    }
    Ok(covers)
}

/// The pictures the merged elements name, for the measurement
/// (SPEC_ELEMENT_MERGE.md, «Замер слияния»): the files their properties name
/// when those are images, and every image their bodies embed or link.
fn merge_source_pictures(sources: &[MergeSourceElement]) -> usize {
    sources
        .iter()
        .map(|source| {
            let properties = primary_media::property_files(&source.element)
                .into_iter()
                .filter(|(_, reference)| crate::storage::preview_plan::is_image_media(reference))
                .count();
            let body = iter_file_references(&source.element.body)
                .iter()
                .filter(|reference| crate::storage::preview_plan::is_image_media(&reference.target))
                .count();
            properties + body
        })
        .sum()
}

fn apply_merge_plan(
    state: Option<&AppState>,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    plan: MergePlan,
    mut timing: MergeTiming,
) -> Result<MergeElementsMutation, MergeElementsError> {
    let MergePlan {
        ordered_slugs,
        sources,
        merged_element,
        merged_text,
        reference_writes,
        cover_renames,
    } = plan;
    let merged_path = vault.element_path(&merged_element.slug);
    let mut suppressed_paths = vec![merged_path.clone(), vault.thumb_path(&merged_element.slug)];
    suppressed_paths.extend(
        sources
            .iter()
            .flat_map(|source| [source.path.clone(), vault.thumb_path(&source.element.slug)]),
    );
    suppressed_paths.extend(
        reference_writes
            .iter()
            .flat_map(|write| [write.path.clone(), vault.thumb_path(&write.element.slug)]),
    );
    suppressed_paths.extend(
        cover_renames
            .iter()
            .flat_map(|rename| [rename.from.clone(), rename.to.clone()]),
    );
    if let Some(state) = state {
        timing
            .time(MergeStep::SuppressPaths, || {
                state.suppress_paths(
                    suppressed_paths.iter().cloned(),
                    Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
                )
            })
            .map_err(internal_merge_error)?;
    }

    let writes = MergeWrites {
        merged_element: &merged_element,
        merged_text: &merged_text,
        sources: &sources,
        reference_writes: &reference_writes,
        cover_renames: &cover_renames,
    };
    let indexed = match apply_merge_elements(conn, vault, &writes, &mut timing) {
        Ok(indexed) => indexed,
        Err(error) => {
            let notes: Vec<PathBuf> = std::iter::once(merged_path)
                .chain(sources.iter().map(|source| source.path.clone()))
                .chain(reference_writes.iter().map(|write| write.path.clone()))
                .collect();
            follow_notes_after_refused_write(state, conn, vault, &suppressed_paths, &notes);
            return Err(error);
        }
    };
    let merged_slug = indexed.slug.clone();
    // The slug the merged element took from a source still names an element.
    let removed_slugs = ordered_slugs.into_iter().filter(|slug| *slug != merged_slug).collect();

    Ok(MergeElementsMutation {
        result: MergeElementsResult {
            element: indexed,
            merged_slug,
            removed_slugs,
            timing,
        },
    })
}

/// A write that did not go through leaves every note as it is on disk now,
/// which may include an edit made outside Mine while the write ran: the very
/// edit that made it refuse. The watcher events of that edit fell inside the
/// suppression the write set up, so the index takes the notes from disk here,
/// and the suppression is lifted for whatever comes next
/// (`SPEC_AUDIT_FIXES.md`, Ф7, Б1.7).
fn follow_notes_after_refused_write(
    state: Option<&AppState>,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    suppressed: &[PathBuf],
    notes: &[PathBuf],
) {
    if let Some(state) = state {
        match state.suppressed_paths.lock() {
            Ok(mut paths) => {
                for path in suppressed {
                    paths.remove(path);
                }
            }
            Err(_) => log::warn!("suppressed_paths mutex poisoned; watcher events resume at their deadline"),
        }
    }
    if let Err(error) = reconcile::project_paths_from_disk(conn, vault, notes) {
        log::warn!("the index follows the refused write's notes at the next reconciliation: {error:#}");
    }
}

/// Everything one merge writes: the merged note, the notes that link the
/// merged elements, the sources that go, and the covers that take a new name.
struct MergeWrites<'a> {
    merged_element: &'a ElementFile,
    merged_text: &'a str,
    sources: &'a [MergeSourceElement],
    reference_writes: &'a [MergeReferenceWrite],
    cover_renames: &'a [FileRename],
}

fn apply_merge_elements(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    merge: &MergeWrites<'_>,
    timing: &mut MergeTiming,
) -> Result<IndexedElement, MergeElementsError> {
    let MergeWrites {
        merged_element,
        merged_text,
        sources,
        reference_writes,
        cover_renames,
    } = *merge;
    let merged_path = vault.element_path(&merged_element.slug);
    let create_merged = || SourceFileWrite::create(merged_path.clone(), merged_text.as_bytes().to_vec());
    let delete_source = |source: &MergeSourceElement| {
        SourceFileWrite::delete_if_unchanged(source.path.clone(), source.source.clone().into_bytes())
    };
    // The merged note is written first and the sources go last. A source
    // whose name the merged note takes is the exception: it goes to the Trash
    // right before the merged note is written under its name, after the
    // linking notes are rewritten (SPEC_ELEMENT_MERGE.md, «Filename / Slug»).
    let renamed_into = sources
        .iter()
        .position(|source| source.path == merged_path || files::names_same_entry(&source.path, &merged_path));
    let mut writes =
        Vec::with_capacity(1 + reference_writes.len() + sources.len() + cover_renames.len());
    if renamed_into.is_none() {
        writes.push(create_merged());
    }
    for write in reference_writes {
        let patched = apply_element_changes(&write.source, &write.before, &write.element)
            .map_err(|error| MergeElementsError::ReferenceRewriteFailed {
                path: write.path.to_string_lossy().to_string(),
                message: error.to_string(),
            })?;
        writes.push(SourceFileWrite::replace(
            write.path.clone(),
            write.source.clone().into_bytes(),
            patched.into_bytes(),
        ));
    }
    if let Some(index) = renamed_into {
        writes.push(delete_source(&sources[index]));
        writes.push(create_merged());
    }
    writes.extend(
        sources
            .iter()
            .enumerate()
            .filter(|(index, _)| Some(*index) != renamed_into)
            .map(|(_, source)| delete_source(source)),
    );
    writes.extend(
        cover_renames
            .iter()
            .map(|rename| SourceFileWrite::rename(rename.from.clone(), rename.to.clone())),
    );
    let staged = timing
        .time(MergeStep::Stage, || StagedSourceMutation::stage(writes))
        .map_err(merge_mutation_error)?;
    // The pictures of the source whose name the merged note takes are kept
    // under that name: they go before the merged element's own are made.
    let same_name = |source: &MergeSourceElement| source.element.slug.to_lowercase() == merged_element.slug.to_lowercase();
    staged
        .commit_with_index_observed(
            conn,
            "merge_elements",
            |index_conn| {
                reconcile::project_source_path(index_conn, vault, &merged_path)?;
                for write in reference_writes {
                    reconcile::project_source_path(index_conn, vault, &write.path)?;
                }
                // The row of a source whose slug the merged element takes is
                // now the merged element's row.
                for source in sources.iter().filter(|source| source.element.slug != merged_element.slug) {
                    reconcile::remove_source_projection(index_conn, vault, &source.element.slug)?;
                }
                Ok(())
            },
            &mut |phase, took| timing.add(phase.into(), took),
        )
        .map_err(merge_mutation_error)?;

    timing.time(MergeStep::MergedPreview, || {
        for source in sources.iter().filter(|source| same_name(source)) {
            thumbnails::remove_element_pictures(vault, &source.element.slug);
        }
        reconcile_committed_preview(conn, vault, &merged_element.slug);
    });

    timing.time(MergeStep::ReferencePreviews, || {
        for write in reference_writes {
            reconcile_committed_preview(conn, vault, &write.element.slug);
        }
    });
    timing.time(MergeStep::SourcePictures, || {
        for source in sources {
            if !same_name(source) {
                thumbnails::remove_element_pictures(vault, &source.element.slug);
            }
            if let Err(e) = article_audio::delete_all_artifacts(vault, &source.element.slug) {
                log::warn!(
                    "failed to delete article audio for merged source {}: {e:#}",
                    source.element.slug
                );
            }
        }
    });

    timing
        .time(MergeStep::ReadMerged, || index::get_element(conn, &merged_element.slug))
        .map_err(internal_merge_error)?
        .ok_or_else(|| {
            internal_merge_error(anyhow::anyhow!(
                "merged element '{}' missing from index after preview reconciliation",
                merged_element.slug
            ))
        })
}

/// Project every note a media command wrote as a pass over the space
/// projects it: the row and the source stamp together, a collection page as
/// a collection (SPEC_THUMBNAILS.md, «Свои записи Mine»).
fn project_written_notes(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    writes: &[MediaAssetElementWrite],
) -> anyhow::Result<()> {
    for write in writes {
        reconcile::project_source_path(conn, vault, &write.path)?;
    }
    Ok(())
}

/// Make the pictures of the element `slug` the command has just written
/// (SPEC_THUMBNAILS.md, «Свои записи Mine»). The write is done and stays
/// whatever happens here, so a failure goes to the log; the next pass over
/// the previews makes what is missing.
fn refresh_written_pictures(conn: &rusqlite::Connection, vault: &VaultLayout, slug: &str) {
    if let Err(error) = derived_preview::refresh_written_element(conn, vault, slug) {
        log::warn!("'{slug}' written, its pictures not made: {error:#}");
    }
}

/// Every picture of an element a merge wrote: its plan, its thumbnail, the text
/// placeholder of a merged note without pictures included, and all levels
/// (SPEC_THUMBNAILS.md, «Свои записи Mine», «Уровни миниатюр»).
fn reconcile_committed_preview(conn: &rusqlite::Connection, vault: &VaultLayout, slug: &str) {
    refresh_written_pictures(conn, vault, slug);
}

fn validate_merge_slugs(ordered_slugs: Vec<String>) -> Result<Vec<String>, MergeElementsError> {
    if ordered_slugs.len() < 2 {
        return Err(MergeElementsError::TooFewElements);
    }
    let mut seen = BTreeSet::new();
    for slug in &ordered_slugs {
        validate_slug(slug).map_err(|e| MergeElementsError::InvalidSlug {
            slug: slug.clone(),
            reason: e.to_string(),
        })?;
        if !seen.insert(slug.clone()) {
            return Err(MergeElementsError::DuplicateSlug { slug: slug.clone() });
        }
    }
    Ok(ordered_slugs)
}

fn load_merge_source_elements(
    vault: &VaultLayout,
    ordered_slugs: &[String],
) -> Result<Vec<MergeSourceElement>, MergeElementsError> {
    let mut sources = Vec::with_capacity(ordered_slugs.len());
    for slug in ordered_slugs {
        let path = vault.element_path(slug);
        if !path.exists() {
            return Err(MergeElementsError::ElementNotFound { slug: slug.clone() });
        }
        let (read_slug, content) =
            files::read_element_file(vault, &path).map_err(internal_merge_error)?;
        let parsed =
            parse_markdown_document(&read_slug, &content, file_saved_at(&path)).map_err(|e| {
                MergeElementsError::Internal {
                    message: format!("failed to parse source element '{}': {e}", path.display()),
                }
            })?;
        if derive_element_kind(&parsed.element) == ElementKind::Channel {
            return Err(MergeElementsError::ElementNotMergeable {
                slug: parsed.element.slug,
            });
        }
        sources.push(MergeSourceElement {
            path,
            source: content,
            element: parsed.element,
        });
    }
    Ok(sources)
}

/// The name of the merged element: the first element's title, with nothing
/// added (SPEC_ELEMENT_MERGE.md, «Filename / Slug», 12.12.2026). The merge
/// removes the notes of `sources`, so their names are free: the merged
/// element of a first element named by its file takes that very name.
fn merged_element_slug(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    sources: &[MergeSourceElement],
) -> Result<String, MergeElementsError> {
    let first = sources.first().ok_or(MergeElementsError::TooFewElements)?;
    let title_fields = derive_title_fields(
        &first.element.slug,
        first.element.frontmatter.title.as_deref(),
        &first.element.body,
    );
    let slug_seed = title_fields
        .display_title
        .as_deref()
        .unwrap_or(&title_fields.fallback_label);
    let raw_slug = suggest_slug(Some(slug_seed), None);
    let leaving: Vec<String> = sources.iter().map(|source| source.element.slug.clone()).collect();
    files::unique_new_element_slug_once_gone(conn, vault, &raw_slug, &leaving).map_err(internal_merge_error)
}

/// Every merged element's links now lead to the merged element.
fn merge_note_moves(
    vault: &VaultLayout,
    sources: &[MergeSourceElement],
    merged_slug: &str,
) -> Result<NoteMoves, MergeElementsError> {
    let merged_path = format!("{merged_slug}.md");
    let moves: Vec<(String, String)> = sources
        .iter()
        .map(|source| (format!("{}.md", source.element.slug), merged_path.clone()))
        .collect();
    Ok(NoteMoves::new(
        files::scan_vault_file_paths(vault).map_err(internal_merge_error)?,
        &moves,
    ))
}

fn build_merged_element(
    sources: &[MergeSourceElement],
    moves: &NoteMoves,
    slug: String,
    covers: &MergedVideoCovers,
) -> Result<ElementFile, MergeElementsError> {
    let now = crate::commands::state::now_saved_at();
    let saved_at = DateTime::new(&now).map_err(internal_merge_error)?;

    let mut tags = Vec::new();
    let mut related_notes = Vec::new();
    for source in sources {
        for tag in &source.element.frontmatter.tags {
            push_unique(&mut tags, tag.clone());
        }
        for note in &source.element.frontmatter.related_notes {
            // A link between merged elements would point the element at itself.
            if moves.retarget(link_file_part(note)).is_some() {
                continue;
            }
            push_unique(&mut related_notes, note.clone());
        }
    }

    // Each section moves from its note's folder into the merged element's: its
    // Markdown paths are written again from there (`SPEC_AUDIT_FIXES.md`,
    // В1.3).
    let merged_note = format!("{slug}.md");
    // The first cover in merge order is the merged element's cover; every other
    // cover stays in its element's section (SPEC_ELEMENT_MERGE.md, «New
    // Frontmatter», SPEC_DEEP_AUDIT.md, Е1.8). The cover of a YouTube video
    // is never embedded as a picture: it stands in `Mine Video Covers`, and
    // the section shows the video by its line («Video Covers»).
    let (url, cover) = merged_address_and_cover(sources);
    let thumbnail = covers.thumbnail.clone().or_else(|| {
        let source = &sources[cover?];
        let reference = trimmed_option(source.element.frontmatter.thumbnail.as_deref())?;
        let note = format!("{}.md", source.element.slug);
        Some(
            retarget_note_relative_property(reference, moves, &note, &merged_note)
                .unwrap_or_else(|| reference.to_string()),
        )
    });
    let body = sources
        .iter()
        .enumerate()
        .map(|(index, source)| {
            let note = format!("{}.md", source.element.slug);
            let with_cover = Some(index) != cover && youtube_cover(&source.element).is_none();
            let section = merged_section_body(&source.element, with_cover);
            retarget_markdown_destinations(&section, |destination| {
                moves.retarget_markdown(&note, &merged_note, destination)
            })
        })
        .filter(|section| !section.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n---\n\n");

    Ok(ElementFile {
        slug,
        frontmatter: Frontmatter {
            frontmatter_type: FrontmatterType::Article,
            title: None,
            description: first_non_empty_frontmatter(sources, |frontmatter| {
                frontmatter.description.as_ref()
            }),
            url,
            file: None,
            thumbnail,
            video_covers: covers.list.clone(),
            tags,
            related_notes,
            source_media: first_non_empty_frontmatter(sources, |frontmatter| {
                frontmatter.source_media.as_ref()
            }),
            saved_at,
            source: Some(ELEMENT_MERGE_SOURCE.to_string()),
            width: None,
            height: None,
            author: first_non_empty_frontmatter(sources, |frontmatter| frontmatter.author.as_ref()),
            position: None,
            color: None,
            icon: None,
        },
        body,
    })
}

/// The notes outside the merge whose links lead to a merged element, rewritten
/// to the new element. The index names the notes that may link to one
/// (`notes_that_may_link`), and only they are read (SPEC_DEEP_AUDIT.md, Н5,
/// Е5.5); a candidate gone since is skipped.
fn build_merge_reference_writes(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    selected_slugs: &BTreeSet<String>,
    moves: &NoteMoves,
) -> Result<Vec<MergeReferenceWrite>, MergeElementsError> {
    let mut writes = Vec::new();
    for path in notes_that_may_link(conn, vault, moves, &[]).map_err(internal_merge_error)? {
        let Some(slug) = vault.slug_for_path(&path).ok() else {
            continue;
        };
        if selected_slugs.contains(&slug) || !path.is_file() {
            continue;
        }
        let (_, content) = files::read_element_file(vault, &path).map_err(internal_merge_error)?;
        if !moves.may_be_linked_from(&content) {
            continue;
        }
        let parsed =
            parse_markdown_document(&slug, &content, file_saved_at(&path)).map_err(|e| {
                MergeElementsError::ReferenceRewriteFailed {
                    path: path.to_string_lossy().to_string(),
                    message: e.to_string(),
                }
            })?;
        let note = format!("{slug}.md");
        let rewritten = rewrite_note_links(&parsed.element, moves, &note, &note);
        if rewritten.frontmatter != parsed.element.frontmatter || rewritten.body != parsed.element.body
        {
            writes.push(MergeReferenceWrite {
                path,
                source: content,
                before: parsed.element,
                element: rewritten,
            });
        }
    }
    Ok(writes)
}

/// Point a note's links at the notes and media that move (`SPEC_AUDIT_FIXES.md`,
/// Ф3, В1.3): wikilinks in the body and `Mine Related Notes`, resolved the
/// way Obsidian resolves them; Markdown links and images, and a `file` or
/// `thumbnail` property written as a path from the note, resolved from the
/// note's folder. `note_before` and `note_after` are the note's own path
/// before and after the operation: when its folder changes, each such path
/// is written again from the new folder, so it names the same file.
fn rewrite_note_links(element: &ElementFile, moves: &NoteMoves, note_before: &str, note_after: &str) -> ElementFile {
    let mut rewritten = element.clone();
    for note in &mut rewritten.frontmatter.related_notes {
        if let Some(updated) = retarget_related_note(note, moves) {
            *note = updated;
        }
    }
    dedupe_strings(&mut rewritten.frontmatter.related_notes);
    rewritten.body = retarget_wikilinks(&rewritten.body, |target| moves.retarget(target));
    rewritten.body = retarget_markdown_destinations(&rewritten.body, |destination| {
        moves.retarget_markdown(note_before, note_after, destination)
    });
    primary_media::rewrite_property_files(&mut rewritten, |_, reference| {
        retarget_note_relative_property(reference, moves, note_before, note_after)
            .map_or(PropertyChange::Keep, PropertyChange::Replace)
    });
    rewritten
}

/// Whether a property that names a file (`file`, `thumbnail`, a video cover)
/// names it by a path from the note, which is how `media_refs::resolve_frontmatter_media` reads it.
fn is_note_relative_property(reference: &str) -> bool {
    reference.starts_with("./") || reference.starts_with("../")
}

/// The new value of a property written as a path from the note: resolved and
/// written again like a Markdown destination, and still a path from the note.
fn retarget_note_relative_property(
    reference: &str,
    moves: &NoteMoves,
    note_before: &str,
    note_after: &str,
) -> Option<String> {
    if !is_note_relative_property(reference) {
        return None;
    }
    let path = moves.retarget_markdown(note_before, note_after, reference)?;
    Some(if is_note_relative_property(&path) {
        path
    } else {
        format!("./{path}")
    })
}

/// A related note keeps its heading or element fragment when its note moves.
fn retarget_related_note(note: &str, moves: &NoteMoves) -> Option<String> {
    let (base, fragment) = mine_core::links::split_link_fragment(note);
    let target = moves.retarget(base)?;
    Some(match fragment {
        Some(fragment) => format!("{target}#{fragment}"),
        None => target,
    })
}

/// One source element's section of the merged body. `with_cover`: the element's
/// `thumbnail` is embedded in its section, unless the section names it
/// already; the first cover in merge order is the merged element's own
/// `thumbnail` instead (SPEC_ELEMENT_MERGE.md, «Source Element Content Mapping»).
///
/// A source saved from a YouTube page whose text does not show its video yet
/// gets the line of the video, placed as in a new note
/// (`note_format::missing_youtube_line`): the merged element holds one
/// address, and the video of any other source would be lost with its `url`.
fn merged_section_body(element: &ElementFile, with_cover: bool) -> String {
    let mut parts = Vec::new();
    let with_line = mine_core::domain::note_format::missing_youtube_line(element)
        .map(|video| mine_core::domain::note_format::body_with_youtube_line(&element.body, &video, "\n"));
    let body = with_line.as_deref().unwrap_or(&element.body).trim();
    // A primary media file named by the `file` property becomes an embed of
    // the section; one named by an embed stands in the body already.
    let property = primary_media(element)
        .filter(|primary| primary.origin == PrimaryMediaOrigin::Property)
        .map(|primary| primary.reference);
    let file = trimmed_option(property.as_deref());
    if let Some(file) = file {
        if body.is_empty() || !body.contains(file) {
            parts.push(section_media_embed(file));
        }
    }
    if with_cover {
        if let Some(cover) = trimmed_option(element.frontmatter.thumbnail.as_deref())
            .and_then(normalize_attachment_reference)
        {
            if !body.contains(cover.as_str()) && file != Some(cover.as_str()) {
                parts.push(section_media_embed(&cover));
            }
        }
    }
    if !body.is_empty() {
        parts.push(body.to_string());
    }
    if parts.is_empty() {
        if let Some(url) = safe_source_url(element.frontmatter.url.as_deref()) {
            parts.push(markdown_link(&merge_element_label(element), url));
        } else {
            parts.push(merge_element_label(element));
        }
    }
    if let Some(url) = safe_source_url(element.frontmatter.url.as_deref()) {
        parts.push(format!(
            "Source: {}",
            markdown_link(&source_markdown_label(url), url)
        ));
    }
    if let Some(author) = trimmed_option(element.frontmatter.author.as_deref()) {
        parts.push(format!("Author: {author}"));
    }
    parts.join("\n\n")
}

/// The embed of one media reference in a merged section. A path from the
/// note stays one, as a Markdown image the merge writes again from the
/// merged element's folder; a wikilink would not resolve it. A remote picture
/// stays a remote image.
fn section_media_embed(reference: &str) -> String {
    let remote = reference.starts_with("http://") || reference.starts_with("https://");
    if is_note_relative_property(reference) || remote {
        format!(
            "![](<{}>)",
            reference.replace('<', "%3C").replace('>', "%3E")
        )
    } else {
        format!("![[{reference}]]")
    }
}

/// The merged element's text: the canonical Mine note of `merged`, with the
/// sources' own properties (Obsidian `tags`, `aliases`, any other key Mine
/// does not own) after Mine's. A key one source has keeps that value; a key
/// several sources have takes the first value in merge order, except a list:
/// when any of them is a list, the value is the ordered union of all of
/// them, each value once (SPEC_ELEMENT_MERGE.md, «New Frontmatter»,
/// SPEC_DEEP_AUDIT.md, Е1.8). The text is read back before it is written.
fn merged_element_text(merged: &ElementFile, sources: &[MergeSourceElement]) -> Result<String, MergeElementsError> {
    use serde_yaml::{Mapping, Value};
    let mut properties = Mapping::new();
    for source in sources {
        let Some(own) = crate::domain::source_patch::user_properties(&source.source) else {
            continue;
        };
        for (key, value) in own {
            match properties.get_mut(&key) {
                None => {
                    properties.insert(key, value);
                }
                Some(existing) => {
                    if matches!(existing, Value::Sequence(_)) || matches!(value, Value::Sequence(_)) {
                        let mut items = match std::mem::take(existing) {
                            Value::Sequence(items) => items,
                            single => vec![single],
                        };
                        let more = match value {
                            Value::Sequence(more) => more,
                            single => vec![single],
                        };
                        for item in more {
                            if !items.contains(&item) {
                                items.push(item);
                            }
                        }
                        *existing = Value::Sequence(items);
                    }
                }
            }
        }
    }
    let note = crate::domain::element::serialize_element(merged);
    if properties.is_empty() {
        return Ok(note);
    }
    let yaml = serde_yaml::to_string(&Value::Mapping(properties.clone()))
        .map_err(internal_merge_error)?;
    let crate::domain::source_patch::FrontmatterBounds::Valid { yaml_end, .. } =
        crate::domain::source_patch::frontmatter_bounds(&note)
    else {
        return Err(internal_merge_error("the merged note has no front matter"));
    };
    let text = format!("{}{}{}", &note[..yaml_end], yaml, &note[yaml_end..]);
    // Mine reads the note as the model says, and the properties as merged.
    let read = parse_markdown_document(&merged.slug, &text, merged.frontmatter.saved_at.clone())
        .map_err(internal_merge_error)?;
    let kept = crate::domain::source_patch::user_properties(&text);
    let fields = crate::domain::element::render_frontmatter_fields;
    if fields(&read.element.frontmatter) != fields(&merged.frontmatter)
        || read.element.body != crate::domain::source_patch::body_of(&note)
        || kept.as_ref() != Some(&properties)
    {
        return Err(internal_merge_error(
            "the merged note does not read back as composed",
        ));
    }
    Ok(text)
}

fn merge_element_label(element: &ElementFile) -> String {
    let title_fields =
        derive_title_fields(&element.slug, element.frontmatter.title.as_deref(), &element.body);
    title_fields
        .display_title
        .unwrap_or(title_fields.fallback_label)
}

fn first_non_empty_frontmatter(
    sources: &[MergeSourceElement],
    pick: impl for<'a> Fn(&'a Frontmatter) -> Option<&'a String>,
) -> Option<String> {
    sources.iter().find_map(|source| {
        pick(&source.element.frontmatter)
            .map(String::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
    })
}

fn first_safe_url_frontmatter(sources: &[MergeSourceElement]) -> Option<String> {
    sources.iter().find_map(|source| {
        safe_source_url(source.element.frontmatter.url.as_deref()).map(ToOwned::to_owned)
    })
}

fn safe_source_url(value: Option<&str>) -> Option<&str> {
    let value = trimmed_option(value)?;
    let parsed = url::Url::parse(value).ok()?;
    matches!(parsed.scheme(), "http" | "https").then_some(value)
}

fn source_markdown_label(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(ToOwned::to_owned))
        .map(|host| host.strip_prefix("www.").unwrap_or(&host).to_string())
        .filter(|host| !host.trim().is_empty())
        .unwrap_or_else(|| "Source".to_string())
}

fn markdown_link(label: &str, url: &str) -> String {
    let safe_label = label.replace('[', "\\[").replace(']', "\\]");
    let safe_url = url.trim().replace('>', "%3E");
    format!("[{safe_label}](<{safe_url}>)")
}

fn trimmed_option(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn push_unique(values: &mut Vec<String>, value: String) {
    if !values.contains(&value) {
        values.push(value);
    }
}

fn dedupe_strings(values: &mut Vec<String>) {
    let mut seen = BTreeSet::new();
    values.retain(|value| seen.insert(value.clone()));
}

pub(crate) fn collect_delete_media_for_element(
    vault: &VaultLayout,
    element: &IndexedElement,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> BTreeMap<String, DeleteElementMedia> {
    let mut media = BTreeMap::new();

    if let Err(error) = validate_slug(&element.slug) {
        log::warn!(
            "delete plan skipped invalid indexed element slug {:?}: {}",
            element.slug,
            error
        );
        return media;
    }

    // The caller's resolver answers bare names from its one walk of the file
    // list; a resolver per lookup walked the space again for each.
    if let Some(file_name) = element.media_file.as_deref() {
        if let Some(path) = resolver.resolve_indexed_media(&element.slug, file_name) {
            insert_delete_media(vault, &mut media, &element.slug, &path, true);
        }
    }

    if let Some(thumbnail) = element.thumbnail.as_deref() {
        if let Some(path) = resolver.resolve_indexed_media(&element.slug, thumbnail) {
            insert_delete_media(vault, &mut media, &element.slug, &path, false);
        }
    }

    // The covers of the videos of the text are files of the element: they go
    // with it unless another element names them, as its `thumbnail` does
    // (SPEC_NOTE_BODY_CONTENT.md, МТ11.5).
    for cover in &element.cover_files {
        if let Some(path) = resolver.resolve_indexed_media(&element.slug, cover) {
            insert_delete_media(vault, &mut media, &element.slug, &path, false);
        }
    }

    for reference in iter_inline_media_references(&element.body) {
        if let Some(path) = resolver.resolve_inline_media(&element.slug, &reference) {
            insert_delete_media(vault, &mut media, &element.slug, &path, false);
        }
    }

    media
}

/// Every file `element` uses, as far as deleting media is concerned
/// (SPEC_AUDIT_FIXES.md, Ф4, Г1.1): its own media
/// (`collect_delete_media_for_element`) and every other file its body links in
/// a form Obsidian reads (`iter_file_references`). What an element shows goes
/// with it; what any other note merely links stays. The notes on disk are
/// asked the same question by `media_users_on_disk`.
pub(crate) fn collect_used_media_for_element(
    vault: &VaultLayout,
    element: &IndexedElement,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> BTreeMap<String, DeleteElementMedia> {
    let mut media = collect_delete_media_for_element(vault, element, resolver);
    if validate_slug(&element.slug).is_err() {
        return media;
    }
    for reference in iter_file_references(&element.body) {
        if let Some(path) = resolver.resolve_file_reference(&element.slug, &reference) {
            insert_delete_media(vault, &mut media, &element.slug, &path, false);
        }
    }
    media
}

fn insert_delete_media(
    vault: &VaultLayout,
    media: &mut BTreeMap<String, DeleteElementMedia>,
    element_slug: &str,
    path: &Path,
    primary: bool,
) {
    let Some(root_relative) = vault.root_relative_reference(path) else {
        return;
    };
    if !is_deletable_media_path(&root_relative) {
        return;
    }

    let slug_owned_primary = primary && is_slug_owned_primary_media(vault, element_slug, path);
    media
        .entry(root_relative.clone())
        .and_modify(|existing| {
            existing.slug_owned_primary |= slug_owned_primary;
        })
        .or_insert_with(|| DeleteElementMedia {
            file_name: Path::new(&root_relative)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(&root_relative)
                .to_string(),
            kind: delete_media_kind(&root_relative),
            referenced_by: Vec::new(),
            absolute_path: path.to_path_buf(),
            slug_owned_primary,
            path: root_relative,
        });
}

fn rename_media_asset_inner(
    state: &AppState,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media_ref: String,
    new_stem: String,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let old_path = resolve_media_asset_path(vault, &media_ref)?;
    let old_ref = vault.root_relative_reference(&old_path).ok_or_else(|| {
        MediaAssetActionError::InvalidMediaRef {
            reason: "media reference must stay inside the space".to_string(),
        }
    })?;
    let new_ref = renamed_media_ref(&old_ref, &new_stem)?;
    let new_path = vault.root().join(&new_ref);
    if new_path.exists() {
        return Err(MediaAssetActionError::NameTaken { target: new_ref });
    }

    reconcile_before_media_action(conn, vault)?;
    let planned_writes = build_media_asset_reference_writes(conn, vault, &old_path, &new_ref)?;
    state
        .suppress_paths(
            std::iter::once(old_path.clone())
                .chain(std::iter::once(new_path.clone()))
                .chain(planned_writes.iter().map(|write| write.path.clone())),
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )
        .map_err(internal_media_asset_error)?;

    let mut source_writes = planned_writes
        .iter()
        .map(media_asset_source_write)
        .collect::<Result<Vec<_>, _>>()?;
    source_writes.push(SourceFileWrite::rename(old_path, new_path));
    let staged = StagedSourceMutation::stage(source_writes).map_err(internal_media_asset_error)?;
    staged
        .commit_with_index(conn, "rename_media_asset", |index_conn| {
            project_written_notes(index_conn, vault, &planned_writes)
        })
        .map_err(internal_media_asset_error)?;

    let mut affected_slugs = Vec::new();
    for write in planned_writes {
        refresh_written_pictures(conn, vault, &write.element.slug);
        affected_slugs.push(write.element.slug);
    }
    affected_slugs.sort();
    affected_slugs.dedup();

    Ok(MediaAssetMutationResult {
        media_ref: old_ref,
        new_media_ref: Some(new_ref),
        affected_slugs,
    })
}

/// Delete the media file and take its references out of the notes that use
/// it. The notes come from the index brought up to the files, and only they
/// are read (SPEC_DEEP_AUDIT.md, Н5): a note that cannot be read or whose
/// contents iCloud took away, and that does not name the file, neither stops
/// the deletion nor is brought back. Canvases are not rewritten.
fn delete_media_asset_inner(
    state: &AppState,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media_ref: String,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    let media_path = resolve_media_asset_path(vault, &media_ref)?;
    let media_ref = vault.root_relative_reference(&media_path).ok_or_else(|| {
        MediaAssetActionError::InvalidMediaRef {
            reason: "media reference must stay inside the space".to_string(),
        }
    })?;
    reconcile_before_media_action(conn, vault)?;
    let planned_writes = build_media_asset_removal_writes(conn, vault, &media_path)?;
    let mut suppressed_paths = vec![media_path.clone()];
    for write in &planned_writes {
        suppressed_paths.push(write.path.clone());
        suppressed_paths.push(vault.thumb_path(&write.element.slug));
    }
    state
        .suppress_paths(
            suppressed_paths,
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )
        .map_err(internal_media_asset_error)?;

    let mut source_writes = planned_writes
        .iter()
        .map(media_asset_source_write)
        .collect::<Result<Vec<_>, _>>()?;
    source_writes.push(SourceFileWrite::delete(media_path.clone()));
    let staged = StagedSourceMutation::stage(source_writes).map_err(internal_media_asset_error)?;
    staged
        .commit_with_index(conn, "delete_media_asset", |index_conn| {
            project_written_notes(index_conn, vault, &planned_writes)
        })
        .map_err(internal_media_asset_error)?;

    let mut affected_slugs = Vec::new();
    for write in planned_writes {
        refresh_written_pictures(conn, vault, &write.element.slug);
        affected_slugs.push(write.element.slug);
    }
    affected_slugs.sort();
    affected_slugs.dedup();

    Ok(MediaAssetMutationResult {
        media_ref,
        new_media_ref: None,
        affected_slugs,
    })
}

fn remove_media_asset_from_element_inner(
    state: &AppState,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media_ref: String,
    source_slug: String,
    reference_kind: String,
    occurrence_index: Option<usize>,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    validate_slug(&source_slug).map_err(|e| MediaAssetActionError::InvalidMediaRef {
        reason: format!("invalid source slug: {e}"),
    })?;
    let media_path = resolve_media_asset_path(vault, &media_ref)?;
    let media_ref = vault.root_relative_reference(&media_path).ok_or_else(|| {
        MediaAssetActionError::InvalidMediaRef {
            reason: "media reference must stay inside the space".to_string(),
        }
    })?;

    let source_path = vault.element_path(&source_slug);
    if !source_path.exists() {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: format!("source element not found: {source_slug}"),
        });
    }

    let (read_slug, content) =
        files::read_element_file(vault, &source_path).map_err(internal_media_asset_error)?;
    let parsed = parse_markdown_document(&read_slug, &content, file_saved_at(&source_path))
        .map_err(|e| MediaAssetActionError::Internal {
            message: format!("failed to parse source element: {e}"),
        })?;
    let before = parsed.element.clone();
    let mut element = parsed.element;
    let mut changed = false;

    match reference_kind.as_str() {
        "frontmatter_file" => {
            let slug = element.slug.clone();
            changed = primary_media::rewrite_property_files(&mut element, |kind, reference| {
                if kind != PropertyFile::VideoCover
                    && media_refs::resolve_indexed_media(vault, &slug, reference)
                        .is_some_and(|path| same_path(&path, &media_path))
                {
                    PropertyChange::Remove
                } else {
                    PropertyChange::Keep
                }
            });
        }
        "body_embed" => {
            // With an opener index the reader clicked one image: exactly that
            // reference goes, and only while it still shows this media
            // (SPEC_AUDIT_FIXES.md, Г1.4). Without one every reference to the
            // media goes.
            let next_body = match occurrence_index {
                Some(opener) => {
                    let (next_body, reference) =
                        remove_inline_media_reference_at_opener(&element.body, opener).ok_or_else(
                            || MediaAssetActionError::InvalidMediaRef {
                                reason: format!(
                                    "no image outside code starts at opener {opener} of {source_slug}: the element changed"
                                ),
                            },
                        )?;
                    if !media_refs::resolve_inline_media(vault, &element.slug, &reference)
                        .is_some_and(|path| same_path(&path, &media_path))
                    {
                        return Err(MediaAssetActionError::InvalidMediaRef {
                            reason: format!(
                                "the image at opener {opener} of {source_slug} shows other media: the element changed"
                            ),
                        });
                    }
                    next_body
                }
                None => {
                    let mut removals = BTreeSet::new();
                    for reference in iter_inline_media_references(&element.body) {
                        if media_refs::resolve_inline_media(vault, &element.slug, &reference)
                            .is_some_and(|path| same_path(&path, &media_path))
                        {
                            removals.insert(reference.source);
                        }
                    }
                    remove_inline_media_references(&element.body, &removals)
                }
            };
            if next_body != element.body {
                element.body = next_body;
                changed = true;
                // The open element draws a `file` that no embed names at the
                // place the conversion puts it (SPEC_OPEN_ELEMENT_UNIFIED.md,
                // ОЭ5): the medium leaves the element only when the property
                // that names it goes with its last embed (МТ6.3).
                let still_embedded = iter_inline_media_references(&element.body).iter().any(|reference| {
                    media_refs::resolve_inline_media(vault, &element.slug, reference)
                        .is_some_and(|path| same_path(&path, &media_path))
                });
                if !still_embedded {
                    let slug = element.slug.clone();
                    primary_media::rewrite_property_files(&mut element, |kind, reference| {
                        if kind != PropertyFile::VideoCover
                            && media_refs::resolve_indexed_media(vault, &slug, reference)
                                .is_some_and(|path| same_path(&path, &media_path))
                        {
                            PropertyChange::Remove
                        } else {
                            PropertyChange::Keep
                        }
                    });
                }
            }
        }
        _ => {
            return Err(MediaAssetActionError::InvalidMediaRef {
                reason: "reference kind must be frontmatter_file or body_embed".to_string(),
            });
        }
    }

    if !changed {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: format!("media is not attached to source element: {source_slug}"),
        });
    }

    let thumb_path = vault.thumb_path(&element.slug);
    state
        .suppress_paths(
            [source_path.clone(), thumb_path.clone()],
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )
        .map_err(internal_media_asset_error)?;

    let patched =
        apply_element_changes(&content, &before, &element).map_err(internal_media_asset_error)?;
    let staged = StagedSourceMutation::stage(vec![SourceFileWrite::replace(
        source_path.clone(),
        content.into_bytes(),
        patched.into_bytes(),
    )])
    .map_err(internal_media_asset_error)?;
    staged
        .commit_with_index(conn, "detach_media_asset", |index_conn| {
            reconcile::project_source_path(index_conn, vault, &source_path).map(|_| ())
        })
        .map_err(internal_media_asset_error)?;
    refresh_written_pictures(conn, vault, &element.slug);

    Ok(MediaAssetMutationResult {
        media_ref,
        new_media_ref: None,
        affected_slugs: vec![element.slug],
    })
}

/// Whether the element's `url` names the YouTube video `video_id`.
fn url_names_video(element: &ElementFile, video_id: &str) -> bool {
    element
        .frontmatter
        .url
        .as_deref()
        .and_then(mine_core::domain::video_source::parse_youtube_source)
        .is_some_and(|source| source.video_id == video_id)
}

/// Take the cover of the video `video_id` off the element's `Mine Video
/// Covers` and return the files its entries named (МТ11.5: an entry belongs
/// to the video its file name states). The files are only named here: which
/// of them go with the entries is `files_nothing_shows`.
fn take_video_covers(vault: &VaultLayout, element: &mut ElementFile, video_id: &str) -> Vec<PathBuf> {
    let covers_video =
        |entry: &String| mine_core::domain::video_source::video_cover_id(entry).as_deref() == Some(video_id);
    let files = element
        .frontmatter
        .video_covers
        .iter()
        .filter(|entry| covers_video(entry))
        .filter_map(|entry| media_refs::resolve_indexed_media(vault, &element.slug, entry))
        .collect();
    element.frontmatter.video_covers.retain(|entry| !covers_video(entry));
    files
}

/// The files of `candidates` that nothing shows once the element is written
/// as `after`: not another element, and not `after` itself by a property or
/// by its text. Such a file goes with the reference that was its last, the
/// way the poster of a deleted embed always went (SPEC_MEDIA_ASSET_ACTIONS.md,
/// «Пункты»).
fn files_nothing_shows(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    after: &ElementFile,
    candidates: Vec<PathBuf>,
) -> Result<Vec<PathBuf>, MediaAssetActionError> {
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    // The notes that show a file come from the index brought up to the
    // files, as for Delete of a media file (SPEC_DEEP_AUDIT.md, Н5).
    reconcile_before_media_action(conn, vault)?;
    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut unshown: Vec<PathBuf> = Vec::new();
    for path in candidates {
        if unshown.iter().any(|listed| same_path(listed, &path))
            || !media_asset_reference_kinds(&mut resolver, after, &path).is_empty()
        {
            continue;
        }
        let shown_elsewhere = collect_media_asset_reference_elements(conn, vault, &mut resolver, &path)?
            .iter()
            .any(|reference| reference.slug != after.slug);
        if !shown_elsewhere {
            unshown.push(path);
        }
    }
    Ok(unshown)
}

fn delete_source_video_inner(
    state: &AppState,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slug: &str,
    video_id: &str,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    validate_slug(slug).map_err(|e| MediaAssetActionError::InvalidMediaRef {
        reason: format!("invalid element name: {e}"),
    })?;
    let source_path = vault.element_path(slug);
    if !source_path.exists() {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: format!("element not found: {slug}"),
        });
    }
    let (read_slug, content) =
        files::read_element_file(vault, &source_path).map_err(internal_media_asset_error)?;
    let mut element = parse_markdown_document(&read_slug, &content, file_saved_at(&source_path))
        .map_err(|e| MediaAssetActionError::Internal {
            message: format!("failed to parse element: {e}"),
        })?
        .element;
    let before = element.clone();
    // The video is the element's when a line of the text shows it or the
    // `url` names it (МТ11.7).
    let is_source = url_names_video(&element, video_id);
    if !is_source && youtube_video_line_ranges(&element.body, video_id).is_empty() {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: format!("element {slug} has no video {video_id}"),
        });
    }

    element.body = remove_youtube_video_lines(&element.body, video_id);
    let mut covers = take_video_covers(vault, &mut element, video_id);
    if is_source {
        // The video of `url` keeps its cover in `thumbnail` (МТ11.5): the
        // address and the cover go with it.
        covers.extend(
            element
                .frontmatter
                .thumbnail
                .as_deref()
                .and_then(|reference| media_refs::resolve_indexed_media(vault, &element.slug, reference)),
        );
        element.frontmatter.url = None;
        element.frontmatter.thumbnail = None;
    }
    // A cover goes with the video only when nothing else shows it: not
    // another element, and not this element's own text or properties either.
    let covers_to_delete = files_nothing_shows(conn, vault, &element, covers)?;
    let media_ref = covers_to_delete
        .first()
        .and_then(|path| vault.root_relative_reference(path))
        .unwrap_or_default();

    let thumb_path = vault.thumb_path(&element.slug);
    let mut suppressed = vec![source_path.clone(), thumb_path.clone()];
    suppressed.extend(covers_to_delete.iter().cloned());
    state
        .suppress_paths(
            suppressed,
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )
        .map_err(internal_media_asset_error)?;

    let patched =
        apply_element_changes(&content, &before, &element).map_err(internal_media_asset_error)?;
    let writes = std::iter::once(SourceFileWrite::replace(
        source_path.clone(),
        content.into_bytes(),
        patched.into_bytes(),
    ))
    .chain(covers_to_delete.into_iter().map(SourceFileWrite::delete))
    .collect();
    let staged = StagedSourceMutation::stage(writes).map_err(internal_media_asset_error)?;
    staged
        .commit_with_index(conn, "delete_source_video", |index_conn| {
            reconcile::project_source_path(index_conn, vault, &source_path).map(|_| ())
        })
        .map_err(internal_media_asset_error)?;
    refresh_written_pictures(conn, vault, &element.slug);

    Ok(MediaAssetMutationResult {
        media_ref,
        new_media_ref: None,
        affected_slugs: vec![element.slug],
    })
}

fn is_remote_media_reference(source: &str) -> bool {
    source.starts_with("http://") || source.starts_with("https://")
}

fn is_video_file_name(source: &str) -> bool {
    Path::new(mine_core::links::link_file_part(source.split('|').next().unwrap_or(source)))
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "mp4" | "m4v" | "mov" | "webm"))
}

/// Put the video right under the element's heading, or first when there is none,
/// so it leads the element the way a saved post's video does.
fn insert_video_embed(body: &str, link: &str) -> String {
    let embed = format!("![[{link}]]");
    let trimmed = body.trim_start_matches('\n');
    if trimmed.starts_with("# ") {
        let (heading, rest) = trimmed.split_once('\n').unwrap_or((trimmed, ""));
        let rest = rest.trim_start_matches('\n');
        if rest.is_empty() {
            return format!("{heading}\n\n{embed}\n");
        }
        return format!("{heading}\n\n{embed}\n\n{rest}");
    }
    if trimmed.is_empty() {
        return format!("{embed}\n");
    }
    format!("{embed}\n\n{trimmed}")
}

/// The name, without its extension, of the file a downloaded video of the
/// element `element_name` takes: `<note> (video N)`, as the clipper names a
/// video of a text (`page_files::build_inline_media_name`), with the first
/// `N` whose name is free in the whole space (МТ11.7).
fn downloaded_video_stem(element_name: &str, occupied: &[String]) -> Result<String, MediaAssetActionError> {
    use mine_core::page_files::{build_inline_media_name, InlineMediaKind};
    /// As many names as `select_unique_file_stem` tries for one file.
    const MOST_VIDEOS: u32 = 1000;
    let unnamed = |reason: String| MediaAssetActionError::Internal {
        message: format!("failed to name the video file: {reason}"),
    };
    for number in 1..=MOST_VIDEOS {
        let candidate =
            normalize_filename_stem(&build_inline_media_name(element_name, InlineMediaKind::Video, number, ""));
        let free = mine_core::save::select_unique_file_stem(&candidate, "mp4", occupied)
            .map_err(|error| unnamed(error.to_string()))?;
        if free == candidate {
            return Ok(candidate);
        }
    }
    Err(unnamed(format!("every name up to (video {MOST_VIDEOS}) is taken")))
}

/// The elements of the index that show the YouTube video `video_id`: by
/// their `url` or by a line of their text (МТ11.7).
fn elements_showing_video(
    conn: &rusqlite::Connection,
    video_id: &str,
) -> Result<Vec<String>, MediaAssetActionError> {
    let mut statement = conn
        .prepare("SELECT slug, url, body FROM elements WHERE url LIKE ?1 OR body LIKE ?1")
        .map_err(internal_media_asset_error)?;
    let rows = statement
        .query_map([format!("%{video_id}%")], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(internal_media_asset_error)?;
    let mut slugs = Vec::new();
    for row in rows {
        let (slug, url, body) = row.map_err(internal_media_asset_error)?;
        let by_url = url
            .as_deref()
            .and_then(mine_core::domain::video_source::parse_youtube_source)
            .is_some_and(|source| source.video_id == video_id);
        let by_line = || !youtube_video_line_ranges(body.as_deref().unwrap_or_default(), video_id).is_empty();
        if by_url || by_line() {
            slugs.push(slug);
        }
    }
    Ok(slugs)
}

/// The element a download belongs to (SPEC_DEEP_AUDIT.md, Н4): the element at
/// `slug`, its name when the download last heard of it; otherwise the element of
/// the index that shows this video and has the file `element` named when the
/// download started, an element renamed or moved outside Mine since. An element found
/// nowhere passes: the video is kept for the next opening, never discarded.
fn locate_download_element(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slug: &str,
    element: Option<ElementFileKey>,
    video_id: &str,
) -> Result<String, MediaAssetActionError> {
    // Only an element that is not there is looked for. A folder that cannot be
    // read now (no access, an I/O error) says nothing about the element, and an
    // answer taken as final would discard the video (`SPEC_AUDIT_FIXES.md`,
    // Ф9, В3.1).
    match vault.element_path(slug).try_exists() {
        Ok(true) => return Ok(slug.to_owned()),
        Ok(false) => {}
        Err(error) => {
            return Err(MediaAssetActionError::Internal {
                message: format!("element {slug} cannot be read now: {error}"),
            })
        }
    }
    // An element is gone only from a space proven present. A disk disconnected or
    // a folder renamed hides every element: that answer passes, and the video is
    // kept for the space (`SPEC_AUDIT_FIXES.md`, Ф9, Г2.2).
    if let Err(unavailable) = crate::storage::root_guard::ensure_root_present(vault) {
        return Err(MediaAssetActionError::Internal {
            message: format!("element {slug} cannot be looked for now: {unavailable}"),
        });
    }
    let found: Vec<String> = match element {
        Some(key) => elements_showing_video(conn, video_id)?
            .into_iter()
            .filter(|candidate| ElementFileKey::of(&vault.element_path(candidate)) == Some(key))
            .collect(),
        None => Vec::new(),
    };
    match found.as_slice() {
        [moved] => Ok(moved.clone()),
        _ => Err(MediaAssetActionError::Internal {
            message: format!("the element {slug} of this download was not found"),
        }),
    }
}

fn attach_downloaded_source_video_inner(
    state: &AppState,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    slug: &str,
    element_key: Option<ElementFileKey>,
    video_id: &str,
    downloaded: &Path,
) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
    validate_slug(slug).map_err(|e| MediaAssetActionError::InvalidMediaRef {
        reason: format!("invalid element name: {e}"),
    })?;
    let located = locate_download_element(conn, vault, slug, element_key, video_id)?;
    let slug = located.as_str();
    let source_path = vault.element_path(slug);
    let (read_slug, content) =
        files::read_element_file(vault, &source_path).map_err(internal_media_asset_error)?;
    #[cfg(test)]
    tests::run_after_element_read_hook(&source_path);
    let mut element = parse_markdown_document(&read_slug, &content, file_saved_at(&source_path))
        .map_err(|e| MediaAssetActionError::Internal {
            message: format!("failed to parse element: {e}"),
        })?
        .element;
    let before = element.clone();
    // The element must still show the video the download started from: at a
    // line of its text, where the file then stands, or, with no such line, by
    // its `url`, the note whose player stands over the text (МТ11.3, МТ11.7).
    let stands_at_a_line = !youtube_video_line_ranges(&element.body, video_id).is_empty();
    if !stands_at_a_line {
        if !url_names_video(&element, video_id) {
            return Err(MediaAssetActionError::InvalidMediaRef {
                reason: "the element no longer shows this video".into(),
            });
        }
        // The player over the text stands in for a video the element lacks:
        // an element with a video of its own shows that one, and has no
        // place for a second. A line is a place of its own, whatever else
        // the text holds, so this is asked only without one.
        let has_body_video = iter_inline_media_references(&element.body)
            .iter()
            .any(|reference| !is_remote_media_reference(&reference.source) && is_video_file_name(&reference.source));
        let has_file_property =
            primary_media(&element).is_some_and(|primary| primary.origin == PrimaryMediaOrigin::Property);
        if has_file_property || has_body_video {
            return Err(MediaAssetActionError::InvalidMediaRef {
                reason: "the element already has its own video".into(),
            });
        }
    }

    // Media is named after the element, unique across the whole space.
    let element_name = slug.rsplit('/').next().unwrap_or(slug);
    let occupied = files::scan_vault_file_paths(vault).map_err(internal_media_asset_error)?;
    let stem = downloaded_video_stem(element_name, &occupied)?;
    let target = vault.new_media_stem(&format!("{stem}.mp4"));
    let media_path = vault.root().join(&target);
    let mut paths = occupied;
    paths.push(target.clone());
    let link = mine_core::links::LinkIndex::new(paths)
        .shortest_link(&target, false)
        .ok_or_else(|| MediaAssetActionError::Internal {
            message: "new video link target is unavailable".into(),
        })?;
    // The video goes into the body as an embed, the way the clipper saves a
    // post's video: that is what makes the feed show its frame and autoplay
    // it, and Detail play it inline in place of the YouTube player. It
    // stands where the video stood: at every line of it, so the video is
    // shown once at each place, in Mine and in Obsidian (МТ11.7).
    element.body = if stands_at_a_line {
        replace_youtube_video_lines(&element.body, video_id, &format!("![[{link}]]"))
    } else {
        insert_video_embed(&element.body, &link)
    };
    // No line of the video is left: its cover in `Mine Video Covers` goes,
    // with the file when nothing else shows it. `url` and `thumbnail` stay.
    let covers = take_video_covers(vault, &mut element, video_id);
    let covers_to_delete = files_nothing_shows(conn, vault, &element, covers)?;

    let thumb_path = vault.thumb_path(&element.slug);
    let mut suppressed = vec![source_path.clone(), thumb_path.clone(), media_path.clone()];
    suppressed.extend(covers_to_delete.iter().cloned());
    state
        .suppress_paths(
            suppressed,
            Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
        )
        .map_err(internal_media_asset_error)?;
    if let Some(parent) = media_path.parent() {
        std::fs::create_dir_all(parent).map_err(internal_media_asset_error)?;
    }
    let patched =
        apply_element_changes(&content, &before, &element).map_err(internal_media_asset_error)?;
    let writes = [
        SourceFileWrite::rename(downloaded.to_path_buf(), media_path.clone()),
        SourceFileWrite::replace(source_path.clone(), content.into_bytes(), patched.into_bytes()),
    ]
    .into_iter()
    .chain(covers_to_delete.into_iter().map(SourceFileWrite::delete))
    .collect();
    let staged = StagedSourceMutation::stage(writes).map_err(internal_media_asset_error)?;
    staged
        .commit_with_index(conn, "attach_downloaded_source_video", |index_conn| {
            reconcile::project_source_path(index_conn, vault, &source_path).map(|_| ())
        })
        .map_err(internal_media_asset_error)?;
    refresh_written_pictures(conn, vault, &element.slug);

    Ok(MediaAssetMutationResult {
        media_ref: vault.root_relative_reference(&media_path).unwrap_or(target),
        new_media_ref: None,
        affected_slugs: vec![element.slug],
    })
}

#[cfg(target_os = "macos")]
fn copy_media_paths_to_clipboard(
    app: &AppHandle,
    media_paths: Vec<PathBuf>,
    _media_ref: &str,
) -> Result<(), MediaAssetActionError> {
    super::clipboard::write_files(app, media_paths).map_err(|message| MediaAssetActionError::Internal { message })
}

#[cfg(not(target_os = "macos"))]
fn copy_media_paths_to_clipboard(
    _app: &AppHandle,
    _media_paths: Vec<PathBuf>,
    media_ref: &str,
) -> Result<(), MediaAssetActionError> {
    Err(MediaAssetActionError::ClipboardUnsupported {
        media_ref: media_ref.to_string(),
    })
}

fn is_slug_owned_primary_media(vault: &VaultLayout, element_slug: &str, path: &Path) -> bool {
    if validate_slug(element_slug).is_err() {
        return false;
    }
    let Some(ext) = path.extension().and_then(|ext| ext.to_str()) else {
        return false;
    };
    vault.media_path(element_slug, ext) == path
}

fn is_deletable_media_path(root_relative: &str) -> bool {
    if root_relative.is_empty()
        || root_relative.starts_with('.')
        || root_relative
            .split('/')
            .any(|segment| segment.starts_with('.'))
    {
        return false;
    }
    let ext = Path::new(root_relative)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_lowercase();
    !ext.is_empty() && ext != "md"
}

fn delete_media_kind(root_relative: &str) -> DeleteMediaAssetKind {
    let ext = Path::new(root_relative)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_lowercase();
    if thumbnails::is_image_ext(&ext) {
        DeleteMediaAssetKind::Image
    } else if thumbnails::is_video_ext(&ext) {
        DeleteMediaAssetKind::Video
    } else if matches!(ext.as_str(), "mp3" | "m4a" | "wav" | "aac" | "flac" | "ogg") {
        DeleteMediaAssetKind::Audio
    } else if ext == "pdf" {
        DeleteMediaAssetKind::Document
    } else {
        DeleteMediaAssetKind::File
    }
}

fn validate_media_asset_ref(media_ref: &str) -> Result<(), MediaAssetActionError> {
    let trimmed = media_ref.trim();
    if trimmed.is_empty() {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: "media reference is empty".to_string(),
        });
    }
    if trimmed != media_ref {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: "media reference has leading or trailing whitespace".to_string(),
        });
    }
    if media_ref.starts_with("http://") || media_ref.starts_with("https://") {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: "remote media is not supported".to_string(),
        });
    }
    if Path::new(media_ref).is_absolute() {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: "absolute media paths are not supported".to_string(),
        });
    }
    if media_ref.contains('\\') || media_ref.contains('\0') {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: "media reference contains an invalid path separator".to_string(),
        });
    }
    for segment in media_ref.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(MediaAssetActionError::InvalidMediaRef {
                reason: "media reference cannot contain path traversal".to_string(),
            });
        }
    }
    Ok(())
}

fn resolve_media_asset_path(
    vault: &VaultLayout,
    media_ref: &str,
) -> Result<PathBuf, MediaAssetActionError> {
    validate_media_asset_ref(media_ref)?;
    let root = vault
        .root()
        .canonicalize()
        .map_err(internal_media_asset_error)?;
    let candidate = if !media_ref.contains('/') {
        media_refs::MediaResolver::new(vault)
            .unique_basename(media_ref)
            .map_err(|error| MediaAssetActionError::InvalidMediaRef {
                reason: error.to_string(),
            })?
            .ok_or_else(|| MediaAssetActionError::MediaNotFound {
                media_ref: media_ref.into(),
            })?
    } else {
        vault.root().join(media_ref)
    };
    let path = candidate
        .canonicalize()
        .map_err(|_| MediaAssetActionError::MediaNotFound {
            media_ref: media_ref.to_string(),
        })?;
    if !path.starts_with(&root) {
        return Err(MediaAssetActionError::InvalidMediaRef {
            reason: "media reference must stay inside the space".to_string(),
        });
    }
    if !path.is_file() {
        return Err(MediaAssetActionError::MediaNotFound {
            media_ref: media_ref.to_string(),
        });
    }
    Ok(candidate)
}

fn media_asset_kind(media_ref: &str) -> FrontmatterType {
    let ext = Path::new(media_ref)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    if thumbnails::is_image_ext(&ext) {
        FrontmatterType::Image
    } else if thumbnails::is_video_ext(&ext) {
        FrontmatterType::Video
    } else {
        FrontmatterType::File
    }
}

fn read_optional_source_element(
    vault: &VaultLayout,
    source_slug: &str,
) -> Result<Option<ElementFile>, MediaAssetActionError> {
    validate_slug(source_slug).map_err(|e| MediaAssetActionError::InvalidMediaRef {
        reason: format!("invalid source slug: {e}"),
    })?;
    let path = vault.element_path(source_slug);
    if !path.exists() {
        return Ok(None);
    }
    let (read_slug, content) =
        files::read_element_file(vault, &path).map_err(internal_media_asset_error)?;
    let parsed =
        parse_markdown_document(&read_slug, &content, file_saved_at(&path)).map_err(|e| {
            MediaAssetActionError::Internal {
                message: format!("failed to parse source element: {e}"),
            }
        })?;
    Ok(Some(parsed.element))
}

fn renamed_media_ref(old_ref: &str, new_stem: &str) -> Result<String, MediaAssetActionError> {
    let trimmed = new_stem.trim();
    if trimmed.is_empty() {
        return Err(MediaAssetActionError::InvalidFilename {
            reason: "filename is empty".to_string(),
        });
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err(MediaAssetActionError::InvalidFilename {
            reason: "media filename cannot contain path separators".to_string(),
        });
    }
    let normalized_stem = normalize_filename_stem(trimmed.trim_end_matches('.').trim());
    if normalized_stem.is_empty() || normalized_stem == "." || normalized_stem == ".." {
        return Err(MediaAssetActionError::InvalidFilename {
            reason: "filename is invalid".to_string(),
        });
    }
    let old_path = Path::new(old_ref);
    let extension = old_path
        .extension()
        .and_then(|value| value.to_str())
        .ok_or_else(|| MediaAssetActionError::InvalidMediaRef {
            reason: "media file must have an extension".to_string(),
        })?;
    let file_name = format!("{normalized_stem}.{extension}");
    Ok(
        match old_path.parent().and_then(|parent| {
            if parent.as_os_str().is_empty() {
                None
            } else {
                parent.to_str()
            }
        }) {
            Some(parent) => format!("{parent}/{file_name}"),
            None => file_name,
        },
    )
}

/// The notes that name the renamed file, with their references to it
/// rewritten. The notes come from the index brought up to the files, and only
/// they are read (SPEC_DEEP_AUDIT.md, Н5, Е5.5), as for Delete of a media
/// file; canvases are not rewritten.
fn build_media_asset_reference_writes(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    old_path: &Path,
    new_ref: &str,
) -> Result<Vec<MediaAssetElementWrite>, MediaAssetActionError> {
    let mut writes = Vec::new();
    for path in media_action_candidates(conn, vault, old_path)? {
        let Some((source, element)) = read_media_action_candidate(vault, &path)? else {
            continue;
        };
        let rewritten = rewrite_element_media_asset_references(vault, &element, old_path, new_ref);
        if rewritten.frontmatter != element.frontmatter || rewritten.body != element.body {
            writes.push(MediaAssetElementWrite {
                path,
                source,
                before: element,
                element: rewritten,
            });
        }
    }
    Ok(writes)
}

/// The delete window's plan for a media file: the notes that use it and the
/// canvases that show it. The notes come from the index brought up to the
/// files, and only they are read (SPEC_DEEP_AUDIT.md, Н5).
fn prepare_delete_media_asset_inner(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media_ref: String,
) -> Result<DeleteMediaAssetPlan, MediaAssetActionError> {
    let media_path = resolve_media_asset_path(vault, &media_ref)?;
    let media_ref = vault.root_relative_reference(&media_path).ok_or_else(|| {
        MediaAssetActionError::InvalidMediaRef {
            reason: "media reference must stay inside the space".to_string(),
        }
    })?;
    let media_kind = delete_media_kind(&media_ref);
    reconcile_before_media_action(conn, vault)?;
    // One snapshot of the file list serves the whole plan. A file that
    // appears after it can only make a short name ambiguous that was not:
    // the same race each lookup of its own walk had.
    let mut resolver = media_refs::MediaResolver::new(vault);
    let referenced_by =
        collect_media_asset_reference_elements(conn, vault, &mut resolver, &media_path)?;
    let canvases = canvases_showing_media(vault, &mut resolver, &media_path)?;

    Ok(DeleteMediaAssetPlan {
        media_ref,
        media_kind,
        referenced_by,
        canvases,
    })
}

/// Bring the index up to the files before a media action takes its
/// candidates from it (SPEC_DEEP_AUDIT.md, Н5), as a collection mutation
/// does (Н2): a note that took the file into its text in Obsidian while
/// nothing watched the space is a candidate, as its file says. The pass
/// reads only the notes changed since the last one; a note it cannot read
/// does not stop the action, and one whose contents are in iCloud is not
/// waited for (SPEC_CLOUD_STORAGE.md, Х12).
fn reconcile_before_media_action(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
) -> Result<(), MediaAssetActionError> {
    reconcile::reconcile_vault_for_action(conn, vault)
        .map(|_| ())
        .map_err(|error| MediaAssetActionError::Internal {
            message: format!("bring the index up to the files: {error}"),
        })
}

/// The notes that may use `media_path`, by the index alone: those whose
/// frontmatter file or thumbnail, or a reference of whose text, holds the
/// file's name in one Unicode form and letter case, as written or
/// percent-decoded (`media_reference_forms`), the match the delete window of
/// an element makes (`MediaUsers`). Every reference that resolves to the file
/// holds its name, so every note that uses it is here, with maybe one that
/// names another file of the same name. No note is read here.
fn media_action_candidates(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media_path: &Path,
) -> Result<Vec<PathBuf>, MediaAssetActionError> {
    let names: Vec<String> = media_path
        .file_name()
        .and_then(|name| name.to_str())
        .map(fold_media_name)
        .into_iter()
        .collect();
    notes_that_may_name(conn, vault, &names).map_err(internal_media_asset_error)
}

/// A candidate note's text and model, or `None` when the note is gone since
/// the index named it: a note that is not there uses no file.
fn read_media_action_candidate(
    vault: &VaultLayout,
    path: &Path,
) -> Result<Option<(String, ElementFile)>, MediaAssetActionError> {
    if !path.is_file() {
        return Ok(None);
    }
    read_media_asset_action_note(vault, path).map(Some)
}

fn build_media_asset_removal_writes(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    media_path: &Path,
) -> Result<Vec<MediaAssetElementWrite>, MediaAssetActionError> {
    // One snapshot of the file list serves every candidate, as in the plan.
    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut writes = Vec::new();
    for path in media_action_candidates(conn, vault, media_path)? {
        let Some((source, element)) = read_media_action_candidate(vault, &path)? else {
            continue;
        };
        if let Some(rewritten) =
            remove_element_media_asset_references(&mut resolver, &element, media_path)
        {
            writes.push(MediaAssetElementWrite {
                path,
                source,
                before: element,
                element: rewritten,
            });
        }
    }
    Ok(writes)
}

fn collect_media_asset_reference_elements(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    resolver: &mut media_refs::MediaResolver<'_>,
    media_path: &Path,
) -> Result<Vec<MediaAssetReferenceElement>, MediaAssetActionError> {
    let mut elements = Vec::new();
    for path in media_action_candidates(conn, vault, media_path)? {
        let Some((_, element)) = read_media_action_candidate(vault, &path)? else {
            continue;
        };
        let reference_kinds = media_asset_reference_kinds(resolver, &element, media_path);
        if reference_kinds.is_empty() {
            continue;
        }

        let title_fields =
            derive_title_fields(&element.slug, element.frontmatter.title.as_deref(), &element.body);
        elements.push(MediaAssetReferenceElement {
            slug: element.slug.clone(),
            title: title_fields.legacy_title,
            display_title: title_fields.display_title,
            fallback_label: title_fields.fallback_label,
            element_kind: derive_element_kind(&element),
            reference_kinds,
        });
    }
    elements.sort_by(|a, b| a.slug.cmp(&b.slug));
    Ok(elements)
}

/// The canvases of the space that show `media_path`, as paths from the
/// space root (SPEC_DEEP_AUDIT.md, Н5, Е5.6). The index does not know
/// canvases, so each one is a candidate: the walk lists folders for
/// `.canvas` names without opening a note, and only canvases are read. A
/// canvas whose contents iCloud took away is not brought back for this, and
/// one that cannot be read or is not JSON is left out; both are logged and
/// neither stops the plan.
fn canvases_showing_media(
    vault: &VaultLayout,
    resolver: &mut media_refs::MediaResolver<'_>,
    media_path: &Path,
) -> Result<Vec<String>, MediaAssetActionError> {
    let mut canvases = Vec::new();
    for canvas in read_canvases(vault).map_err(internal_media_asset_error)? {
        if canvas_shows_media(vault, resolver, &canvas.path, &canvas.references, media_path) {
            canvases.extend(vault.root_relative_reference(&canvas.path));
        }
    }
    Ok(canvases)
}

/// Whether one canvas shows `media_path`: a file node or a group background
/// at its path from the space root, or a link or embed in a text node, read
/// as from a note beside the canvas.
fn canvas_shows_media(
    vault: &VaultLayout,
    resolver: &mut media_refs::MediaResolver<'_>,
    canvas: &Path,
    references: &crate::domain::canvas::CanvasFileReferences,
    media_path: &Path,
) -> bool {
    if references
        .root_paths
        .iter()
        .any(|root_path| same_path(&vault.root().join(root_path), media_path))
    {
        return true;
    }
    let Ok(beside) = vault.slug_for_path(&canvas.with_extension("md")) else {
        return false;
    };
    references.text_references.iter().any(|reference| {
        resolver
            .resolve_file_reference(&beside, reference)
            .is_some_and(|path| same_path(&path, media_path))
    })
}

/// A note's text together with its model, for a write that patches the text.
fn read_media_asset_action_note(
    vault: &VaultLayout,
    path: &Path,
) -> Result<(String, ElementFile), MediaAssetActionError> {
    let (slug, content) =
        files::read_element_file(vault, path).map_err(internal_media_asset_error)?;
    let parsed = parse_markdown_document(&slug, &content, file_saved_at(path)).map_err(|e| {
        MediaAssetActionError::Internal {
            message: format!("failed to parse {}: {e}", path.display()),
        }
    })?;
    Ok((content, parsed.element))
}

/// The write that carries a media change into a note's own text.
fn media_asset_source_write(
    write: &MediaAssetElementWrite,
) -> Result<SourceFileWrite, MediaAssetActionError> {
    let patched = apply_element_changes(&write.source, &write.before, &write.element)
        .map_err(internal_media_asset_error)?;
    Ok(SourceFileWrite::replace(
        write.path.clone(),
        write.source.clone().into_bytes(),
        patched.into_bytes(),
    ))
}

fn rewrite_element_media_asset_references(
    vault: &VaultLayout,
    element: &ElementFile,
    old_path: &Path,
    new_ref: &str,
) -> ElementFile {
    let mut rewritten = element.clone();
    // A property that names the file follows it: `file`, `thumbnail` and a
    // cover of a video of the text (SPEC_NOTE_BODY_CONTENT.md, МТ11.5).
    primary_media::rewrite_property_files(&mut rewritten, |_, reference| {
        if media_refs::resolve_indexed_media(vault, &element.slug, reference)
            .is_some_and(|path| same_path(&path, old_path))
        {
            PropertyChange::Replace(new_ref.to_string())
        } else {
            PropertyChange::Keep
        }
    });

    let mut body_renames = BTreeMap::new();
    for reference in iter_inline_media_references(&element.body) {
        if media_refs::resolve_inline_media(vault, &element.slug, &reference)
            .is_some_and(|path| same_path(&path, old_path))
        {
            body_renames.insert(reference.source, new_ref.to_string());
        }
    }
    rewritten.body = rename_inline_media_references(&rewritten.body, &body_renames);
    rewritten
}

fn remove_element_media_asset_references(
    resolver: &mut media_refs::MediaResolver<'_>,
    element: &ElementFile,
    media_path: &Path,
) -> Option<ElementFile> {
    let mut rewritten = element.clone();
    let mut changed = primary_media::rewrite_property_files(&mut rewritten, |_, reference| {
        if resolver
            .resolve_indexed_media(&element.slug, reference)
            .is_some_and(|path| same_path(&path, media_path))
        {
            PropertyChange::Remove
        } else {
            PropertyChange::Keep
        }
    });

    let mut body_removals = BTreeSet::new();
    for reference in iter_inline_media_references(&element.body) {
        if resolver
            .resolve_inline_media(&element.slug, &reference)
            .is_some_and(|path| same_path(&path, media_path))
        {
            body_removals.insert(reference.source);
        }
    }
    let next_body = remove_inline_media_references(&rewritten.body, &body_removals);
    if next_body != rewritten.body {
        rewritten.body = next_body;
        changed = true;
    }

    changed.then_some(rewritten)
}

fn media_asset_reference_kinds(
    resolver: &mut media_refs::MediaResolver<'_>,
    element: &ElementFile,
    media_path: &Path,
) -> Vec<String> {
    let mut kinds = BTreeSet::new();
    // The file the element is, wherever its note names it: the plan of a
    // deletion tells the person that such an element will show nothing
    // (SPEC_NOTE_BODY_CONTENT.md, МТ2.5).
    if primary_media::resolve_of(resolver, element)
        .and_then(|(_, path)| path)
        .is_some_and(|path| same_path(&path, media_path))
    {
        kinds.insert("primary_media".to_string());
    }
    for (kind, reference) in primary_media::property_files(element) {
        if resolver
            .resolve_indexed_media(&element.slug, reference)
            .is_some_and(|path| same_path(&path, media_path))
        {
            kinds.insert(
                match kind {
                    PropertyFile::File => "frontmatter_file",
                    PropertyFile::Thumbnail => "frontmatter_thumbnail",
                    PropertyFile::VideoCover => "frontmatter_video_cover",
                }
                .to_string(),
            );
        }
    }
    if iter_inline_media_references(&element.body)
        .into_iter()
        .any(|reference| {
            resolver
                .resolve_inline_media(&element.slug, &reference)
                .is_some_and(|path| same_path(&path, media_path))
        })
    {
        kinds.insert("body_embed".to_string());
    }
    kinds.into_iter().collect()
}

fn same_path(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

pub(crate) fn rename_element_file_inner(
    state: Option<&AppState>,
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    old_slug: &str,
    new_stem: &str,
) -> Result<RenameElementResult, RenameElementError> {
    let new_slug = requested_rename_slug(old_slug, new_stem)?;
    if old_slug == new_slug {
        return Ok(RenameElementResult {
            old_slug: old_slug.to_string(),
            new_slug,
        });
    }

    let old_path = vault.element_path(old_slug);
    if !old_path.exists() {
        return Err(RenameElementError::ElementNotFound {
            slug: old_slug.to_string(),
        });
    }

    // A collection page renamed as a note is its collection renamed: its
    // members' `Mine Collections` follow it (SPEC_DEEP_AUDIT.md, Н2, Е1.5).
    if crate::commands::channels::is_collection_page(vault, old_slug).map_err(internal_rename_error)? {
        let renamed = crate::commands::channels::rename_collection_page(state, conn, vault, old_slug, &new_slug)
            .map_err(|error| match error {
                CommandError::NameRefused(reason) => RenameElementError::InvalidFilename { reason },
                CommandError::CollectionNotFound { .. } => RenameElementError::ElementNotFound {
                    slug: old_slug.to_string(),
                },
                other => internal_rename_error(other),
            })?;
        return Ok(RenameElementResult {
            old_slug: old_slug.to_string(),
            new_slug: renamed,
        });
    }

    // The notes that link the element are taken from the index brought up to
    // the files, and only they are read (SPEC_DEEP_AUDIT.md, Н5, Е5.5).
    bring_index_up_to_files(conn, vault).map_err(internal_rename_error)?;
    refuse_taken_name(conn, vault, old_slug, &new_slug)?;

    let (read_slug, content) =
        files::read_element_file(vault, &old_path).map_err(internal_rename_error)?;
    // A plain Obsidian note without properties is renamed like any element.
    let old_element = parse_markdown_document(&read_slug, &content, file_saved_at(&old_path))
        .map_err(|e| RenameElementError::Internal {
            message: e.to_string(),
        })?
        .element;
    let media_renames = collect_mine_owned_media_renames(vault, &old_element, old_slug, &new_slug)?;
    let planned_writes =
        build_planned_element_writes(conn, vault, old_slug, &new_slug, &media_renames, None)?;
    // A name with a folder moves the element there, as Obsidian does; a folder
    // made for it and left empty by a refused rename goes again.
    let new_folder = NewFolder::make(&vault.element_path(&new_slug)).map_err(internal_rename_error)?;
    let renamed_root_element = planned_writes
        .iter()
        .find(|write| write.target_path == vault.element_path(&new_slug))
        .map(|write| write.element.clone())
        .ok_or_else(|| RenameElementError::Internal {
            message: format!("renamed element {old_slug} is missing from the write plan"),
        })?;

    let mut source_writes = Vec::with_capacity(planned_writes.len() + media_renames.len());
    for write in &planned_writes {
        let patched = apply_element_changes(&write.source, &write.before, &write.element)
            .map_err(internal_rename_error)?;
        let unchanged = patched == write.source;
        let expected = write.source.clone().into_bytes();
        source_writes.push(match (write.original_path == old_path, unchanged) {
            // Renaming alone moves the file; its bytes stay as they are.
            (true, true) => {
                SourceFileWrite::rename(write.original_path.clone(), write.target_path.clone())
            }
            (true, false) => SourceFileWrite::rename_with_bytes(
                write.original_path.clone(),
                write.target_path.clone(),
                expected,
                patched.into_bytes(),
            ),
            (false, _) => {
                SourceFileWrite::replace(write.target_path.clone(), expected, patched.into_bytes())
            }
        });
    }
    source_writes.extend(
        media_renames
            .iter()
            .map(|rename| SourceFileWrite::rename(rename.from.clone(), rename.to.clone())),
    );
    let staged_source =
        StagedSourceMutation::stage(source_writes).map_err(internal_rename_error)?;

    let mut suppressed_paths = BTreeSet::new();
    for write in &planned_writes {
        suppressed_paths.insert(write.original_path.clone());
        suppressed_paths.insert(write.target_path.clone());
    }
    for rename in &media_renames {
        suppressed_paths.insert(rename.from.clone());
        suppressed_paths.insert(rename.to.clone());
    }
    if let Some(state) = state {
        state
            .suppress_paths(
                suppressed_paths,
                Duration::from_millis(IN_APP_RENAME_WATCHER_SUPPRESSION_MS),
            )
            .map_err(|e| RenameElementError::Internal {
                message: e.to_string(),
            })?;
    }

    staged_source
        .commit_with_index(conn, "rename_element", |index_conn| {
            let renamed = index::rename_slug(index_conn, old_slug, &new_slug)?;
            if !renamed {
                bail!(
                    "source slug '{}' missing from index during rename",
                    old_slug
                );
            }
            for write in &planned_writes {
                if write.element.frontmatter.frontmatter_type == FrontmatterType::Channel {
                    // A rename keeps the page's own `saved_at` and
                    // `position`: they are read from the text as it was.
                    let facts = index::page_order_facts(&write.element, &write.source);
                    index::upsert_channel_from_element_in_vault(index_conn, vault, &write.element, &facts)?;
                } else {
                    index::upsert_element(index_conn, &write.element, Some(vault.root()))?;
                }
            }
            Ok(())
        })
        .map_err(internal_rename_error)?;
    new_folder.keep();
    if let Err(error) = files::rename_derived_artifacts(vault, old_slug, &new_slug) {
        log::warn!("rename derived artifacts will self-heal for {new_slug}: {error:#}");
    }
    if article_audio_should_invalidate_after_rename(&old_element, &renamed_root_element) {
        let _ = article_audio::delete_all_artifacts(vault, &new_slug);
    }

    Ok(RenameElementResult {
        old_slug: old_slug.to_string(),
        new_slug,
    })
}

/// The folders made for a file about to move in. Unless the move is kept,
/// they are removed again, each only while it is still empty.
struct NewFolder {
    made: Vec<PathBuf>,
    kept: bool,
}

impl NewFolder {
    /// Make every missing folder above `file`.
    fn make(file: &Path) -> std::io::Result<Self> {
        let mut missing = Vec::new();
        let mut folder = file.parent();
        while let Some(dir) = folder {
            if dir.try_exists()? {
                break;
            }
            missing.push(dir.to_path_buf());
            folder = dir.parent();
        }
        let mut made = Self {
            made: Vec::with_capacity(missing.len()),
            kept: false,
        };
        for dir in missing.into_iter().rev() {
            std::fs::create_dir(&dir)?;
            made.made.push(dir);
        }
        Ok(made)
    }

    fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for NewFolder {
    fn drop(&mut self) {
        if self.kept {
            return;
        }
        for dir in self.made.iter().rev() {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

fn invalid_name(reason: &str) -> RenameElementError {
    RenameElementError::InvalidFilename {
        reason: reason.to_string(),
    }
}

/// The slug `new_stem` names for `old_slug`: a bare name stays in the element's
/// folder, a name with `/` is a path from the space's root.
fn requested_rename_slug(old_slug: &str, new_stem: &str) -> Result<String, RenameElementError> {
    let requested_slug = normalize_requested_stem(new_stem)?;
    Ok(if requested_slug.contains('/') {
        requested_slug
    } else if let Some((parent, _)) = old_slug.rsplit_once('/') {
        format!("{parent}/{requested_slug}")
    } else {
        requested_slug
    })
}

/// Refuses `new_slug` when another file or element has it. A new name that
/// changes only letter case finds the element's own file where the disk ignores
/// case (the macOS default): that file is not in the way (06.10.2026). Only
/// the name is respelled so: a rename renames the file, not its folder, and
/// a folder typed in other case would leave the disk spelling it as before.
fn refuse_taken_name(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    old_slug: &str,
    new_slug: &str,
) -> Result<(), RenameElementError> {
    let folder = |slug: &str| slug.rsplit_once('/').map(|(folder, _)| folder.to_string());
    let target = vault.element_path(new_slug);
    let respelled = folder(old_slug) == folder(new_slug)
        && files::names_same_entry(&vault.element_path(old_slug), &target);
    if (target.exists() && !respelled)
        || index::slug_exists(conn, new_slug).map_err(internal_rename_error)?
    {
        return Err(RenameElementError::NameTaken {
            requested: new_slug.to_string(),
        });
    }
    Ok(())
}

/// Whether the rename of `old_slug` to `new_stem` would be taken, by the
/// rename's own rules and its own taken-name check; nothing is written.
pub(crate) fn check_element_rename_inner(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    old_slug: &str,
    new_stem: &str,
) -> Result<(), RenameElementError> {
    let new_slug = requested_rename_slug(old_slug, new_stem)?;
    if old_slug == new_slug {
        return Ok(());
    }
    refuse_taken_name(conn, vault, old_slug, &new_slug)
}

/// The name a rename asks for, normalized, or why it is refused, by the rules
/// every typed name follows ([`name_problem`], shared with collections). The
/// reasons are read by the user (the path names them in a notice, 05.10.2026).
fn normalize_requested_stem(raw: &str) -> Result<String, RenameElementError> {
    let normalized = normalize_typed_name(raw);
    if let Some(reason) = name_problem(&normalized) {
        return Err(invalid_name(reason));
    }
    validate_slug(&normalized).map_err(|e| RenameElementError::InvalidFilename {
        reason: e.to_string(),
    })?;
    Ok(normalized)
}

/// The first selected Markdown block a request names: `None` for `0..0`, which names
/// none, and an error for a range that is not a Markdown block of `body`.
fn supplied_source_markdown_block(
    body: &str,
    first_markdown_block_start: usize,
    first_markdown_block_end: usize,
) -> Result<Option<std::ops::Range<usize>>, TextSelectionExtractError> {
    if first_markdown_block_start < first_markdown_block_end
        && first_markdown_block_end <= body.len()
        && body.is_char_boundary(first_markdown_block_start)
        && body.is_char_boundary(first_markdown_block_end)
    {
        return Ok(Some(first_markdown_block_start..first_markdown_block_end));
    }
    if first_markdown_block_start == 0 && first_markdown_block_end == 0 {
        return Ok(None);
    }
    Err(TextSelectionExtractError::UnsupportedSelectionShape {
        reason: "selected text could not be located in the current source body".to_string(),
    })
}

fn selection_mapping_error(error: SelectionMappingError) -> TextSelectionExtractError {
    let reason = match error {
        SelectionMappingError::NotFound => {
            "selected text could not be located in the current source body"
        }
        SelectionMappingError::Ambiguous => "selection is ambiguous inside the source Markdown block",
        SelectionMappingError::CutsMarkdownBlock => {
            "selection cuts a code block, a table or an HTML block apart"
        }
    };
    TextSelectionExtractError::UnsupportedSelectionShape {
        reason: reason.to_string(),
    }
}

/// A selection the editor made, as exact bytes of `body` (SPEC_EDITING.md,
/// Л11.2): the selected Markdown as written, trimmed, and the source Markdown block
/// its first character stands in, which anchors it. Nothing is compared with
/// rendered text; a range that starts in the blank between Markdown blocks belongs to
/// the Markdown block after it.
fn source_range_selection(
    body: &str,
    range: TextSourceRange,
) -> Result<(&str, (usize, usize)), TextSelectionExtractError> {
    let TextSourceRange { start, end } = range;
    if start >= end || end > body.len() {
        return Err(TextSelectionExtractError::UnsafeSourcePatch {
            reason: format!(
                "selection range {start}..{end} is empty or outside the body of {} bytes",
                body.len()
            ),
        });
    }
    if !body.is_char_boundary(start) || !body.is_char_boundary(end) {
        return Err(TextSelectionExtractError::UnsafeSourcePatch {
            reason: format!("selection range {start}..{end} splits a character"),
        });
    }
    let selected = &body[start..end];
    let leading = selected.len() - selected.trim_start().len();
    let selection = selected.trim();
    if selection.is_empty() {
        return Err(TextSelectionExtractError::EmptySelection);
    }
    Ok((selection, markdown_block_range_containing(body, start + leading)))
}

/// The source Markdown block that anchors an extracted selection.
///
/// The selection is read as rendered text (`markdown_selection`), so it may
/// cross links, images and rules. A selection running past its first Markdown block
/// into text read differently still anchors there, and so does one whose
/// first words stand in that Markdown block as written, the reading before rendered
/// text existed. A range the selection does not start in is refused, never
/// replaced by another paragraph with the same text.
fn validated_source_markdown_block_range(
    body: &str,
    first_markdown_block_start: usize,
    first_markdown_block_end: usize,
    selected_text: &str,
) -> Result<(usize, usize), TextSelectionExtractError> {
    let rendered = RenderedBody::parse(body);
    match supplied_source_markdown_block(body, first_markdown_block_start, first_markdown_block_end)? {
        Some(markdown_block) => {
            if rendered.starts_in_markdown_block(markdown_block.clone(), selected_text)
                || range_matches_selection_start(body, markdown_block.start, markdown_block.end, selected_text)
            {
                Ok((markdown_block.start, markdown_block.end))
            } else {
                Err(TextSelectionExtractError::UnsupportedSelectionShape {
                    reason: "selected text does not match the provided source Markdown block range"
                        .to_string(),
                })
            }
        }
        None => {
            let selection = rendered
                .locate(None, selected_text)
                .map_err(selection_mapping_error)?;
            Ok(markdown_block_range_containing(body, selection.start))
        }
    }
}

/// Body ranges, ascending, whose removal deletes the selected rendered text
/// (SPEC_TEXT_SELECTION_EXTRACTION.md, «Удаление выделенного текста»).
fn text_selection_deletion_ranges(
    body: &str,
    first_markdown_block_start: usize,
    first_markdown_block_end: usize,
    selected_text: &str,
) -> Result<Vec<std::ops::Range<usize>>, TextSelectionExtractError> {
    let first_markdown_block = supplied_source_markdown_block(body, first_markdown_block_start, first_markdown_block_end)?;
    let rendered = RenderedBody::parse(body);
    let selection = rendered
        .locate(first_markdown_block, selected_text)
        .map_err(selection_mapping_error)?;
    rendered
        .deletion_ranges(selection)
        .map_err(selection_mapping_error)
}

fn find_selection_start(body: &str, selected_text: &str) -> Option<usize> {
    body.find(selected_text)
        .or_else(|| find_normalized_selection_start(body, selected_text))
}

fn find_normalized_selection_start(body: &str, selected_text: &str) -> Option<usize> {
    let needle = normalize_inline_whitespace(selected_text);
    if needle.is_empty() {
        return None;
    }
    let normalized = normalize_inline_whitespace_with_offsets(body);
    let normalized_start = normalized.text.find(&needle)?;
    let char_start = normalized.text[..normalized_start].chars().count();
    normalized.offsets.get(char_start).copied()
}

struct NormalizedSource {
    text: String,
    offsets: Vec<usize>,
}

fn normalize_inline_whitespace_with_offsets(value: &str) -> NormalizedSource {
    let mut text = String::new();
    let mut offsets = Vec::new();
    let mut last_space = false;

    for (offset, ch) in value.char_indices() {
        if ch.is_whitespace() {
            if !last_space && !text.is_empty() {
                text.push(' ');
                offsets.push(offset);
                last_space = true;
            }
        } else {
            text.push(ch);
            offsets.push(offset);
            last_space = false;
        }
    }

    while text.ends_with(' ') {
        text.pop();
        offsets.pop();
    }

    NormalizedSource { text, offsets }
}

fn range_matches_selection_start(
    body: &str,
    markdown_block_start: usize,
    markdown_block_end: usize,
    selected_text: &str,
) -> bool {
    if let Some(tail) = body.get(markdown_block_start..) {
        if let Some(selection_start) = find_selection_start(tail, selected_text) {
            return markdown_block_start + selection_start < markdown_block_end;
        }
    }

    let Some(markdown_block) = body.get(markdown_block_start..markdown_block_end) else {
        return false;
    };
    let markdown_block_normalized = normalize_inline_whitespace(markdown_block);
    let selection_normalized = normalize_inline_whitespace(selected_text);
    if selection_normalized.is_empty() {
        return false;
    }
    if markdown_block_normalized.contains(&selection_normalized)
        || selection_normalized.starts_with(&markdown_block_normalized)
    {
        return true;
    }

    let selection_head = selection_normalized
        .split_whitespace()
        .take(8)
        .collect::<Vec<_>>()
        .join(" ");
    !selection_head.is_empty() && markdown_block_normalized.contains(&selection_head)
}

fn normalize_inline_whitespace(value: &str) -> String {
    let mut out = String::new();
    let mut last_space = false;
    for ch in value.trim().chars() {
        if ch.is_whitespace() {
            if !last_space && !out.is_empty() {
                out.push(' ');
                last_space = true;
            }
        } else {
            out.push(ch);
            last_space = false;
        }
    }
    out
}

fn markdown_block_range_containing(body: &str, index: usize) -> (usize, usize) {
    let mut start = body[..index].rfind("\n\n").map_or(0, |pos| pos + 2);
    let mut end = body[index..]
        .find("\n\n")
        .map_or(body.len(), |pos| index + pos);

    while start < end {
        let Some(ch) = body[start..end].chars().next() else {
            break;
        };
        if ch == '\n' || ch == '\r' {
            start += ch.len_utf8();
        } else {
            break;
        }
    }
    while start < end {
        let Some(ch) = body[start..end].chars().next_back() else {
            break;
        };
        if ch == '\n' || ch == '\r' {
            end -= ch.len_utf8();
        } else {
            break;
        }
    }

    (start, end)
}

fn is_unsupported_anchor_markdown_block(markdown_block: &str) -> bool {
    let trimmed = markdown_block.trim_start();
    trimmed.starts_with("```")
        || trimmed.starts_with("~~~")
        || trimmed.starts_with('<')
        || trimmed
            .lines()
            .next()
            .is_some_and(|line| line.trim_start().starts_with('|') && line.contains('|'))
}

fn existing_obsidian_block_id(markdown_block: &str) -> Option<String> {
    let trimmed = markdown_block.trim_end();
    let candidate = trimmed.split_whitespace().last()?;
    let id = candidate.strip_prefix('^')?;
    if id.is_empty() || !id.chars().all(is_obsidian_block_id_char) {
        return None;
    }
    Some(id.to_string())
}

fn generate_obsidian_block_id(selected_text: &str, body: &str) -> String {
    let mut out = String::with_capacity(48);
    let mut last_dash = false;
    for ch in selected_text.chars().flat_map(char::to_lowercase) {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        out.push_str("selection");
    }

    for n in 1..=1000 {
        let candidate = if n == 1 {
            out.clone()
        } else {
            format!("{}-{n}", out.trim_end_matches('-'))
        };
        if !body.contains(&format!("^{candidate}")) {
            return candidate;
        }
    }
    format!("selection-{}", compute_body_hash(selected_text))
}

fn is_obsidian_block_id_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'
}

fn obsidian_block_anchor_insert_offset(body: &str, start: usize, end: usize) -> Option<usize> {
    let slice = body.get(start..end)?;
    let trimmed_len = slice.trim_end_matches(['\n', '\r']).len();
    Some(start + trimmed_len)
}

fn source_body_start_offset(
    content: &str,
    origin: &str,
) -> Result<usize, TextSelectionExtractError> {
    if origin != "partial_frontmatter" {
        return Ok(0);
    }
    frontmatter_body_start_offset(content).ok_or_else(|| {
        TextSelectionExtractError::UnsafeSourcePatch {
            reason: "could not locate source frontmatter boundary".to_string(),
        }
    })
}

fn frontmatter_body_start_offset(content: &str) -> Option<usize> {
    let mut iter = content.split_inclusive('\n');
    let first = iter.next()?;
    if first.trim_end_matches(['\r', '\n']) != "---" {
        return None;
    }
    let mut cursor = first.len();
    for (idx, line) in iter.enumerate() {
        if idx >= 100 {
            break;
        }
        let line_body = line.trim_end_matches(['\r', '\n']);
        if line_body == "---" {
            return Some(cursor + line.len());
        }
        cursor += line.len();
    }
    None
}

fn text_selection_slug_seed(selected_text: &str) -> String {
    let mut normalized = String::new();
    let mut last_space = false;
    for ch in selected_text.trim().chars() {
        if ch.is_whitespace() {
            if !last_space && !normalized.is_empty() {
                normalized.push(' ');
                last_space = true;
            }
        } else {
            normalized.push(ch);
            last_space = false;
        }
        if normalized.chars().count() >= 72 {
            break;
        }
    }
    let normalized = normalized.trim();
    if normalized.is_empty() {
        "Text selection".to_string()
    } else if selected_text.trim().chars().count() > normalized.chars().count() {
        format!("{}...", normalized.trim_end_matches('.'))
    } else {
        normalized.to_string()
    }
}

fn resolve_unique_text_selection_slug(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    raw_slug: &str,
) -> anyhow::Result<String> {
    unique_new_element_slug(conn, vault, raw_slug)
}

fn unique_new_element_slug(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    raw_name: &str,
) -> anyhow::Result<String> {
    files::unique_new_element_slug(conn, vault, raw_name)
}

#[cfg(test)]
#[test]
fn derived_element_names_follow_configured_layout() {
    use crate::domain::vault::VaultWriteLayout;
    for layout in [
        VaultWriteLayout::flat(),
        VaultWriteLayout::standard(),
        VaultWriteLayout {
            elements: "Notes/Clips".into(),
            media: "Assets".into(),
            collections: "Sets".into(),
        },
    ] {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf()).with_write_layout(layout);
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let expected = vault.new_element_slug("Example");
        assert_eq!(
            files::unique_new_element_slug_once_gone(&conn, &vault, "Example", &[]).unwrap(),
            expected
        );
        assert_eq!(
            resolve_unique_text_selection_slug(&conn, &vault, "Example").unwrap(),
            expected
        );
        assert_eq!(
            resolve_unique_extraction_slug(&conn, &vault, "Example", "png").unwrap(),
            expected
        );
        std::fs::create_dir_all(vault.elements_dir()).unwrap();
        std::fs::write(vault.element_path(&expected), "existing").unwrap();
        let next = files::unique_new_element_slug_once_gone(&conn, &vault, "Example", &[]).unwrap();
        assert_ne!(next, expected);
        assert_eq!(vault.element_path(&next).parent().unwrap(), vault.elements_dir());
    }
}

#[cfg(test)]
#[test]
fn extraction_and_merge_names_respect_other_folders() {
    let dir = tempfile::tempdir().unwrap();
    let vault = VaultLayout::new(dir.path().to_path_buf())
        .with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
    let conn = db::open_or_create(&vault.index_db_path()).unwrap();
    std::fs::create_dir_all(dir.path().join("Elsewhere")).unwrap();
    std::fs::write(dir.path().join("Elsewhere/Example.md"), b"User note").unwrap();
    assert_eq!(
        resolve_unique_extraction_slug(&conn, &vault, "Example", "png").unwrap(),
        "Elements/Example (2)"
    );
    assert_eq!(
        resolve_unique_text_selection_slug(&conn, &vault, "Example").unwrap(),
        "Elements/Example (2)"
    );
    assert_eq!(
        files::unique_new_element_slug_once_gone(&conn, &vault, "Example", &[]).unwrap(),
        "Elements/Example (2)"
    );
}

fn extraction_slug_seed(media_ref: &str) -> String {
    std::path::Path::new(media_ref)
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.trim().is_empty())
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|| "Untitled image".to_string())
}

fn resolve_unique_extraction_slug(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    raw_slug: &str,
    _ext: &str,
) -> anyhow::Result<String> {
    unique_new_element_slug(conn, vault, raw_slug)
}

fn file_saved_at(path: &std::path::Path) -> DateTime {
    let time = std::fs::metadata(path)
        .ok()
        .and_then(|metadata| metadata.created().ok().or_else(|| metadata.modified().ok()))
        .unwrap_or_else(std::time::SystemTime::now);
    DateTime::new(&crate::util::system_time_to_iso8601(time))
        // infallible inner unwrap: parsing a hardcoded valid ISO-8601 literal.
        .unwrap_or_else(|_| DateTime::new("1970-01-01T00:00:00Z").unwrap())
}

// The `internal_*_error` helpers render `{:#}`: an `anyhow::Error` or a
// `SourceMutationError` then carries every cause down to the reason the
// system gave, not just Mine's own step (08.10.2026).
fn internal_media_asset_error(error: impl std::fmt::Display) -> MediaAssetActionError {
    MediaAssetActionError::Internal {
        message: format!("{error:#}"),
    }
}

fn internal_text_selection_error(error: impl std::fmt::Display) -> TextSelectionExtractError {
    TextSelectionExtractError::Internal {
        message: format!("{error:#}"),
    }
}

fn internal_merge_error(error: impl std::fmt::Display) -> MergeElementsError {
    MergeElementsError::Internal {
        message: format!("{error:#}"),
    }
}

/// A refused source mutation, typed when an outside edit won.
fn merge_mutation_error(error: SourceMutationError) -> MergeElementsError {
    match error {
        SourceMutationError::Changed { path, .. } => MergeElementsError::SourceChanged {
            path: path.to_string_lossy().to_string(),
        },
        error => internal_merge_error(error),
    }
}

fn internal_rename_error(error: impl std::fmt::Display) -> RenameElementError {
    RenameElementError::Internal {
        message: format!("{error:#}"),
    }
}

/// The notes moving the note `old_slug` to `new_slug` rewrites, planned the
/// way an element rename plans them (`SPEC_AUDIT_FIXES.md`, Ф3): the note itself
/// and every note whose links, in the text or in `Mine Related Notes`, lead
/// to it. `retag` changes the `Mine Collections` of every note the pass
/// reads: a collection rename renames the collection in its members in the
/// same plan (SPEC_DEEP_AUDIT.md, Н2). The index, brought up to the files by
/// the caller, names the notes to read (Н5).
pub(crate) fn plan_note_move(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    old_slug: &str,
    new_slug: &str,
    retag: Retag<'_>,
) -> Result<Vec<PlannedElementWrite>, RenameElementError> {
    build_planned_element_writes(conn, vault, old_slug, new_slug, &[], Some(retag))
}

/// A change of a note's `Mine Collections`, applied by a move's plan.
type Retag<'a> = &'a dyn Fn(&mut Vec<String>);

/// The writes of a move: the moved note and the notes the index names as
/// maybe linking to it or to its media (`notes_that_may_link`), each read
/// from disk, and decided by its text. Only those notes are read
/// (SPEC_DEEP_AUDIT.md, Н5, Е5.5): a note outside them is not brought back
/// from iCloud. A candidate gone since the index named it is skipped.
fn build_planned_element_writes(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
    old_slug: &str,
    new_slug: &str,
    media_renames: &[FileRename],
    retag: Option<Retag<'_>>,
) -> Result<Vec<PlannedElementWrite>, RenameElementError> {
    let old_path = vault.element_path(old_slug);
    let mut relocations = vec![(format!("{old_slug}.md"), format!("{new_slug}.md"))];
    for rename in media_renames {
        let (Some(from), Some(to)) = (
            vault.root_relative_reference(&rename.from),
            vault.root_relative_reference(&rename.to),
        ) else {
            return Err(RenameElementError::Internal {
                message: format!("media {} is outside the space", rename.from.display()),
            });
        };
        relocations.push((from, to));
    }
    // Wikilinks and embeds of the element and of its media are retargeted the
    // way Obsidian resolves them.
    let moves = NoteMoves::new(
        files::scan_vault_file_paths(vault).map_err(internal_rename_error)?,
        &relocations,
    );
    let moved_media_names: Vec<String> = media_renames
        .iter()
        .filter_map(|rename| Some(fold_media_name(rename.from.file_name()?.to_str()?)))
        .collect();
    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut notes = notes_that_may_link(conn, vault, &moves, &moved_media_names)
        .map_err(internal_rename_error)?;
    notes.insert(old_path.clone());
    let mut writes = Vec::new();
    for path in notes {
        let is_root = path == old_path;
        if !is_root && !path.is_file() {
            continue;
        }
        let (slug, content) =
            files::read_element_file(vault, &path).map_err(internal_rename_error)?;
        // A media name can hide behind percent-encoding or a YAML escape, so
        // while media moves every candidate is parsed (SPEC_AUDIT_FIXES.md,
        // Ф4).
        if !is_root && moved_media_names.is_empty() && !moves.may_be_linked_from(&content) {
            continue;
        }
        let element = parse_markdown_document(&slug, &content, file_saved_at(&path))
            .map_err(|e| RenameElementError::Internal {
                message: format!("failed to parse {}: {e}", path.display()),
            })?
            .element;

        // The renamed element may move to a folder of another depth: its own
        // Markdown paths are written again from there (`SPEC_AUDIT_FIXES.md`,
        // В1.3).
        let note_before = format!("{slug}.md");
        let note_after = if is_root {
            format!("{new_slug}.md")
        } else {
            note_before.clone()
        };
        let mut rewritten = rewrite_note_links(&element, &moves, &note_before, &note_after);
        if let Some(retag) = retag {
            retag(&mut rewritten.frontmatter.tags);
        }
        let references = iter_file_references(&element.body);
        let mentions_moved_media = media_reference_forms(&NoteFiles::of_element(&element, &references))
            .iter()
            .any(|form| moved_media_names.iter().any(|name| form.contains(name.as_str())));
        if mentions_moved_media {
            retarget_moved_media_properties(vault, &mut resolver, &element, &mut rewritten, media_renames, &moves);
        }
        if is_root {
            rewritten.slug = new_slug.to_string();
        }

        let changed = rewritten.frontmatter != element.frontmatter || rewritten.body != element.body;
        if is_root || changed {
            writes.push(PlannedElementWrite {
                original_path: path.clone(),
                target_path: if is_root {
                    vault.element_path(new_slug)
                } else {
                    path
                },
                source: content,
                before: element,
                element: rewritten,
            });
        }
    }
    Ok(writes)
}

/// Point `rewritten`, the note `element` with its links already retargeted by
/// `rewrite_note_links`, at the media an element rename moves, for the one kind of
/// reference that pass leaves: a property (`file`, `thumbnail`, a video
/// cover) that names its file the way a wikilink does. Resolved from the note, a property that
/// names a moved file follows it (`SPEC_AUDIT_FIXES.md`, Ф3, Б1.6). Markdown
/// images and properties written as a path from the note are Markdown paths,
/// and `rewrite_note_links` rewrote them already.
fn retarget_moved_media_properties(
    vault: &VaultLayout,
    resolver: &mut media_refs::MediaResolver<'_>,
    element: &ElementFile,
    rewritten: &mut ElementFile,
    media_renames: &[FileRename],
    moves: &NoteMoves,
) {
    let moved_to = |path: &Path| {
        media_renames
            .iter()
            .find(|rename| same_path(path, &rename.from))
            .map(|rename| rename.to.clone())
    };
    let mut retarget_property = |reference: Option<&str>| -> Option<String> {
        let reference = reference.filter(|reference| !is_note_relative_property(reference))?;
        let to = moved_to(&resolver.resolve_indexed_media(&element.slug, reference)?)?;
        moves
            .retarget(reference)
            .or_else(|| vault.root_relative_reference(&to))
    };
    // `rewrite_note_links` changed only properties written as a path from
    // the note, and those stay such paths: every other property of
    // `rewritten` still holds the reference the note has.
    primary_media::rewrite_property_files(rewritten, |_, reference| {
        retarget_property(Some(reference)).map_or(PropertyChange::Keep, PropertyChange::Replace)
    });
}

fn article_audio_should_invalidate_after_rename(old_element: &ElementFile, new_element: &ElementFile) -> bool {
    match (
        crate::domain::article_audio::prepare_article_speech(old_element),
        crate::domain::article_audio::prepare_article_speech(new_element),
    ) {
        (Ok(old), Ok(new)) => old.text_hash != new.text_hash,
        (Ok(_), Err(_)) => true,
        _ => false,
    }
}

/// The element's own media, which a rename renames with it: the files its
/// references resolve to whose names follow the element's name (`Foo.jpg`,
/// `Foo (image 1).jpg` for the element `Foo`). An element in a folder owns media
/// named after its file name, wherever the media folder is
/// (`VaultLayout::media_path`), and each file keeps its folder
/// (`SPEC_AUDIT_FIXES.md`, Ф3, Б1.6).
fn collect_mine_owned_media_renames(
    vault: &VaultLayout,
    element: &ElementFile,
    old_slug: &str,
    new_slug: &str,
) -> Result<Vec<FileRename>, RenameElementError> {
    let old_name = old_slug.rsplit('/').next().unwrap_or(old_slug);
    let new_name = new_slug.rsplit('/').next().unwrap_or(new_slug);
    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut owned = BTreeSet::new();
    for (_, reference) in primary_media::property_files(element) {
        owned.extend(resolver.resolve_indexed_media(&element.slug, reference));
    }
    for reference in iter_inline_media_references(&element.body) {
        owned.extend(resolver.resolve_inline_media(&element.slug, &reference));
    }

    let mut renames = Vec::new();
    for from in owned {
        let Some(file_name) = from.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(target) = mine_owned_rename_family_target(file_name, old_name, new_name) else {
            continue;
        };
        if target == file_name {
            continue;
        }
        let to = from.with_file_name(&target);
        // As for the element's file: another case of its own name is no other file.
        if to.exists() && !files::names_same_entry(&from, &to) {
            return Err(RenameElementError::NameTaken {
                requested: vault.root_relative_reference(&to).unwrap_or(target),
            });
        }
        renames.push(FileRename { from, to });
    }
    Ok(renames)
}

/// The new file name of `name` when it belongs to the rename family of the
/// element file name `old_name`; `None` for any other file, and for notes.
fn mine_owned_rename_family_target(name: &str, old_name: &str, new_name: &str) -> Option<String> {
    if let Some(ext) = primary_media_extension(name, old_name) {
        return Some(format!("{new_name}.{ext}"));
    }
    generated_inline_target(name, old_name, new_name, "image")
        .or_else(|| generated_inline_target(name, old_name, new_name, "video"))
        .or_else(|| video_cover_target(name, old_name, new_name))
}

/// The new name of the cover of a video of the element's text,
/// `<element> (poster <video id>).<ext>`: the part that names the video
/// stays, with the ` (N)` of a second file of the same name
/// (SPEC_NOTE_BODY_CONTENT.md, МТ11.5).
fn video_cover_target(name: &str, old_name: &str, new_name: &str) -> Option<String> {
    let rest = name.strip_prefix(old_name)?;
    if !rest.starts_with(" (poster ") {
        return None;
    }
    mine_core::domain::video_source::video_cover_id(name)?;
    Some(format!("{new_name}{rest}"))
}

fn primary_media_extension<'a>(name: &'a str, element_name: &str) -> Option<&'a str> {
    let rest = name.strip_prefix(element_name)?;
    let ext = rest.strip_prefix('.')?;
    if ext.is_empty() || ext.contains('/') || ext.contains('\\') || ext.eq_ignore_ascii_case("md") {
        return None;
    }
    Some(ext)
}

fn generated_inline_target(
    name: &str,
    old_name: &str,
    new_name: &str,
    kind: &str,
) -> Option<String> {
    let prefix = format!("{old_name} ({kind} ");
    let rest = name.strip_prefix(&prefix)?;
    let (index, ext) = rest.split_once(").")?;
    if index.is_empty() || !index.chars().all(|ch| ch.is_ascii_digit()) || ext.is_empty() {
        return None;
    }
    Some(format!("{new_name} ({kind} {index}).{ext}"))
}

// Beside this file, not in a folder of its own: the tests of the command
// modules read every entry of `commands/` as a module.
#[cfg(test)]
#[path = "elements_body_media_tests.rs"]
mod body_media_tests;

#[cfg(test)]
#[path = "elements_youtube_actions_tests.rs"]
mod youtube_actions_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    type ElementReadHook = Box<dyn FnOnce(&Path)>;

    thread_local! {
        /// Runs once after attaching a downloaded video has read the element and
        /// before it writes it: the window an edit in Obsidian can hit.
        static AFTER_ELEMENT_READ: RefCell<Option<ElementReadHook>> = const { RefCell::new(None) };
    }

    pub(super) fn run_after_element_read_hook(path: &Path) {
        if let Some(hook) = AFTER_ELEMENT_READ.with(|slot| slot.borrow_mut().take()) {
            hook(path);
        }
    }

    fn after_next_element_read(hook: impl FnOnce(&Path) + 'static) {
        AFTER_ELEMENT_READ.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
    }

    #[test]
    fn batch_delete_retains_media_and_deduplicates_slugs() {
        let (_root, _derived, vault, conn) = make_vault();
        for slug in ["one", "two", "keep"] {
            persist_element(&conn, &vault, &article(slug, "![[shared.jpg]]"));
        }
        let media = vault.root().join("shared.jpg");
        std::fs::write(&media, b"source bytes").unwrap();
        assert_eq!(
            delete_elements_inner(
                None,
                &conn,
                &vault,
                vec!["one".into(), "two".into(), "one".into()],
                false, None,
            )
            .unwrap()
            .removed,
            2
        );
        assert!(!vault.element_path("one").exists());
        assert!(!vault.element_path("two").exists());
        assert!(vault.element_path("keep").exists());
        assert_eq!(std::fs::read(media).unwrap(), b"source bytes");
        assert_eq!(
            delete_elements_inner(None, &conn, &vault, vec!["one".into()], false, None)
                .unwrap()
                .removed,
            0
        );
    }

    /// The group delete window's plan, read as `prepare_delete_elements`
    /// reads it: from the index alone.
    fn group_window_plan(
        conn: &rusqlite::Connection,
        vault: &VaultLayout,
        slugs: &[&str],
    ) -> DeleteElementsPlan {
        let slugs: BTreeSet<String> = slugs.iter().map(|slug| (*slug).to_string()).collect();
        let elements = indexed_elements(conn, &slugs).unwrap();
        let notes = element_queries::list_note_file_mentions(conn, &slugs).unwrap();
        delete_elements_plan_from_index_rows(vault, &elements, &notes).unwrap()
    }

    fn media_paths(media: &[DeleteElementMedia]) -> Vec<(&str, Vec<String>)> {
        media
            .iter()
            .map(|media| (media.path.as_str(), media.referenced_by.clone()))
            .collect()
    }

    /// SPEC_GROUP_SELECTION.md, «Batch Delete», «План»: a file only selected
    /// elements use is offered once, naming them; a file a note outside the
    /// selection uses is shared and never offered. Flat space.
    #[test]
    fn group_plan_offers_media_used_only_inside_the_selection_once() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &article("one", "![[both.jpg]]\n\n![[common.jpg]]"));
        persist_element(&conn, &vault, &article("two", "![[both.jpg]]"));
        persist_element(&conn, &vault, &image("three", "own.jpg"));
        persist_element(&conn, &vault, &article("reader", "Same picture: ![[common.jpg]]"));
        for name in ["both.jpg", "common.jpg", "own.jpg"] {
            std::fs::write(vault.root().join(name), name.as_bytes()).unwrap();
        }

        let plan = group_window_plan(&conn, &vault, &["two", "one", "three", "one"]);

        assert_eq!(plan.slugs, vec!["one", "three", "two"]);
        assert_eq!(plan.markdown_files, vec!["one.md", "three.md", "two.md"]);
        assert_eq!(
            media_paths(&plan.unused_media),
            vec![
                ("both.jpg", vec!["one".to_string(), "two".to_string()]),
                ("own.jpg", vec!["three".to_string()]),
            ]
        );
        assert_eq!(
            media_paths(&plan.shared_media),
            vec![("common.jpg", vec!["reader".to_string()])]
        );
    }

    /// Delete takes the elements and the media the plan calls unused; the shared
    /// file stays. Flat space.
    #[test]
    fn group_delete_with_media_takes_unused_files_and_keeps_shared_ones() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &article("one", "![[both.jpg]]\n\n![[common.jpg]]"));
        persist_element(&conn, &vault, &article("two", "![[both.jpg]]"));
        persist_element(&conn, &vault, &article("reader", "![[common.jpg]]"));
        for name in ["both.jpg", "common.jpg"] {
            std::fs::write(vault.root().join(name), name.as_bytes()).unwrap();
        }

        let outcome =
            delete_elements_inner(None, &conn, &vault, vec!["one".into(), "two".into()], true, None)
                .unwrap();

        assert_eq!(outcome.removed, 2);
        for slug in ["one", "two"] {
            assert!(!vault.element_path(slug).exists());
            assert!(index::get_element(&conn, slug).unwrap().is_none());
        }
        assert!(!vault.root().join("both.jpg").exists());
        assert!(vault.root().join("common.jpg").is_file());
        assert!(vault.element_path("reader").exists());
        assert_eq!(
            media_paths(&outcome.kept_media),
            vec![("common.jpg", vec!["reader".to_string()])]
        );
    }

    /// `Keep media`: the elements go, every file stays, and nothing is reported.
    #[test]
    fn group_delete_keeping_media_leaves_every_file() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &image("one", "one.jpg"));
        persist_element(&conn, &vault, &article("two", "![[two.jpg]]"));
        for name in ["one.jpg", "two.jpg"] {
            std::fs::write(vault.root().join(name), name.as_bytes()).unwrap();
        }

        let outcome =
            delete_elements_inner(None, &conn, &vault, vec!["one".into(), "two".into()], false, None)
                .unwrap();

        assert_eq!(outcome.removed, 2);
        assert!(outcome.kept_media.is_empty());
        assert!(vault.root().join("one.jpg").is_file());
        assert!(vault.root().join("two.jpg").is_file());
    }

    /// Delete checks the files against the notes on disk before any goes: a
    /// file the window offered, which a note the index has not seen uses,
    /// stays and comes back in `kept_media`. A selected note on disk does not
    /// count as a user. Layout `Elements/` and `Media/`.
    #[test]
    fn group_delete_keeps_a_file_the_stale_index_called_unused() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = write_media(&vault, "Media/photo.jpg");
        let lone = write_media(&vault, "Media/lone.jpg");
        write_note(&vault, "Elements/One", "![[photo.jpg]]\n\n![[lone.jpg]]\n");
        write_note(&vault, "Elements/Two", "![[lone.jpg]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let window = group_window_plan(&conn, &vault, &["Elements/One", "Elements/Two"]);
        assert_eq!(
            window.unused_media.iter().map(|media| media.path.as_str()).collect::<Vec<_>>(),
            vec!["Media/lone.jpg", "Media/photo.jpg"]
        );
        // Saved while the window was open: on disk, not yet in the index.
        write_note(&vault, "Elements/Late", "![[photo.jpg]]\n");

        let outcome = delete_elements_inner(
            None,
            &conn,
            &vault,
            vec!["Elements/One".into(), "Elements/Two".into()],
            true, None,
        )
        .unwrap();

        assert_eq!(outcome.removed, 2);
        assert!(!vault.element_path("Elements/One").exists());
        assert!(!vault.element_path("Elements/Two").exists());
        assert!(!lone.exists());
        assert_eq!(std::fs::read(&photo).unwrap(), b"Media/photo.jpg");
        assert_eq!(
            media_paths(&outcome.kept_media),
            vec![("Media/photo.jpg", vec!["Elements/Late".to_string()])]
        );
    }

    /// A selected element the index no longer holds is already gone: the plan
    /// leaves it out without refusing, and the rest are deleted.
    #[test]
    fn group_plan_skips_an_element_the_index_no_longer_holds() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &image("one", "one.jpg"));
        persist_element(&conn, &vault, &article("two", "Text"));
        std::fs::write(vault.root().join("one.jpg"), b"one").unwrap();
        index::remove_element(&conn, "gone").unwrap();

        let plan = group_window_plan(&conn, &vault, &["one", "two", "gone"]);
        assert_eq!(plan.slugs, vec!["one", "two"]);
        assert_eq!(
            media_paths(&plan.unused_media),
            vec![("one.jpg", vec!["one".to_string()])]
        );

        let outcome = delete_elements_inner(
            None,
            &conn,
            &vault,
            vec!["one".into(), "two".into(), "gone".into()],
            true, None,
        )
        .unwrap();
        assert_eq!(outcome.removed, 2);
        assert!(!vault.element_path("one").exists());
        assert!(!vault.element_path("two").exists());
        assert!(!vault.root().join("one.jpg").exists());
    }

    /// A failure anywhere in the batch leaves every element and every media file
    /// where it was, and the index rows too.
    #[test]
    fn group_delete_with_media_failure_restores_elements_and_media() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &image("one", "one.jpg"));
        persist_element(&conn, &vault, &image("two", "two.jpg"));
        for name in ["one.jpg", "two.jpg"] {
            std::fs::write(vault.root().join(name), name.as_bytes()).unwrap();
        }
        conn.execute_batch(
            "CREATE TRIGGER reject_batch_delete BEFORE DELETE ON elements
            WHEN OLD.slug = 'two' BEGIN SELECT RAISE(ABORT, 'injected'); END;",
        )
        .unwrap();

        assert!(
            delete_elements_inner(None, &conn, &vault, vec!["one".into(), "two".into()], true, None)
                .is_err()
        );

        for slug in ["one", "two"] {
            assert!(vault.element_path(slug).exists());
            assert!(index::get_element(&conn, slug).unwrap().is_some());
            assert_eq!(
                std::fs::read(vault.root().join(format!("{slug}.jpg"))).unwrap(),
                format!("{slug}.jpg").as_bytes()
            );
        }
    }

    #[test]
    fn batch_delete_failure_restores_entire_selection() {
        let (_root, _derived, vault, conn) = make_vault();
        for slug in ["one", "two"] {
            persist_element(&conn, &vault, &article(slug, "Keep me"));
        }
        conn.execute_batch(
            "CREATE TRIGGER reject_batch_delete BEFORE DELETE ON elements
            WHEN OLD.slug = 'two' BEGIN SELECT RAISE(ABORT, 'injected'); END;",
        )
        .unwrap();
        assert!(
            delete_elements_inner(None, &conn, &vault, vec!["one".into(), "two".into()], false, None).is_err()
        );
        for slug in ["one", "two"] {
            assert!(vault.element_path(slug).exists());
            assert!(index::get_element(&conn, slug).unwrap().is_some());
        }
    }

    /// A repeated delete finds a file already gone: it removes the element from
    /// the index and deletes the rest instead of failing.
    #[test]
    fn batch_delete_of_an_element_whose_file_is_gone_removes_its_row() {
        let (_root, _derived, vault, conn) = make_vault();
        for slug in ["one", "two"] {
            persist_element(&conn, &vault, &article(slug, "Gone"));
        }
        std::fs::remove_file(vault.element_path("one")).unwrap();
        assert_eq!(
            delete_elements_inner(None, &conn, &vault, vec!["one".into(), "two".into()], false, None).unwrap().removed,
            2
        );
        for slug in ["one", "two"] {
            assert!(!vault.element_path(slug).exists());
            assert!(index::get_element(&conn, slug).unwrap().is_none());
        }
    }

    /// A failed delete says why the system refused, not only which step of
    /// Mine failed: the dialog showed `delete <path>` and nothing else
    /// (08.10.2026).
    #[test]
    fn batch_delete_failure_names_the_system_reason() {
        use std::os::unix::fs::PermissionsExt;
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &article("one", "Keep me"));
        let folder = vault.element_path("one").parent().unwrap().to_path_buf();
        let mode = std::fs::metadata(&folder).unwrap().permissions().mode();
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o555)).unwrap();
        let result = delete_elements_inner(None, &conn, &vault, vec!["one".into()], false, None);
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(mode)).unwrap();
        let Err(CommandError::Internal(message)) = result else {
            panic!("a read-only folder refuses the delete: {result:?}");
        };
        assert!(message.contains("Permission denied"), "{message}");
        assert!(vault.element_path("one").exists());
        assert!(index::get_element(&conn, "one").unwrap().is_some());
    }
    use crate::domain::article_audio::prepare_article_speech;
    use crate::storage::{article_audio as article_audio_storage, db};

    fn make_vault() -> (
        tempfile::TempDir,
        tempfile::TempDir,
        VaultLayout,
        rusqlite::Connection,
    ) {
        let root = tempfile::tempdir().unwrap();
        let derived = tempfile::tempdir().unwrap();
        let vault =
            VaultLayout::with_derived_root(root.path().to_path_buf(), derived.path().to_path_buf());
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        (root, derived, vault, conn)
    }

    fn article(slug: &str, body: &str) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: Some(slug.to_string()),
                description: None,
                url: Some("https://example.com/article".to_string()),
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec!["notes".to_string()],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-04-22T00:00:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: body.to_string(),
        }
    }

    fn image(slug: &str, file_name: &str) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Image,
                title: Some(slug.to_string()),
                description: None,
                url: None,
                file: Some(file_name.to_string()),
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-04-22T00:00:00Z").unwrap(),
                source: None,
                width: Some(1200),
                height: Some(900),
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: String::new(),
        }
    }

    fn persist_element(conn: &rusqlite::Connection, vault: &VaultLayout, element: &ElementFile) {
        files::write_element_file(vault, element).unwrap();
        index::upsert_element(conn, element, Some(vault.root())).unwrap();
    }

    /// A collection page `<name>.md` at the root of the space, written and
    /// indexed: only a collection with a page is one
    /// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
    fn collection_page(conn: &rusqlite::Connection, vault: &VaultLayout, name: &str) {
        let mut page = article(name, "");
        page.frontmatter.frontmatter_type = FrontmatterType::Channel;
        page.frontmatter.title = None;
        page.frontmatter.url = None;
        page.frontmatter.tags = Vec::new();
        persist_element(conn, vault, &page);
        index::upsert_channel_from_element_in_vault(conn, vault, &page, &index::PageOrderFacts::default()).unwrap();
    }

    #[test]
    fn desktop_create_uses_shared_names_for_disk_only_element_and_media_conflicts() {
        let (_root, _derived, vault, conn) = make_vault();
        let vault = vault.with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.elements_dir()).unwrap();
        std::fs::create_dir_all(vault.media_dir()).unwrap();
        std::fs::write(vault.element_path("Elements/Note"), b"external element").unwrap();
        std::fs::write(vault.new_media_path("Note (2).png"), b"external media").unwrap();

        let created = create_element_inner(
            &conn,
            &vault,
            CreateElementParams {
                title: Some("Note".into()),
                url: None,
                tags: vec![],
                file_path: None,
                body: None,
            },
        )
        .unwrap();

        assert_eq!(created.slug, "Elements/Note (2)");
        assert_eq!(
            std::fs::read(vault.element_path("Elements/Note")).unwrap(),
            b"external element"
        );
        assert_eq!(
            std::fs::read(vault.new_media_path("Note (2).png")).unwrap(),
            b"external media"
        );
        assert!(vault.element_path(&created.slug).is_file());
    }

    #[test]
    fn create_params_accept_and_ignore_a_legacy_frontmatter_type() {
        let params: CreateElementParams = serde_json::from_value(serde_json::json!({
            "frontmatter_type": "image",
            "title": "Note",
            "url": null,
            "tags": [],
            "file_path": null,
        }))
        .unwrap();
        assert_eq!(params.title.as_deref(), Some("Note"));
    }

    #[test]
    fn desktop_create_preserves_pasted_body_and_shared_collection_normalization() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Чтение");
        let created = create_element_inner(
            &conn,
            &vault,
            CreateElementParams {
                title: Some("A filename seed".into()),
                url: None,
                tags: vec![" [[Чтение]] ".into(), "Чтение".into()],
                file_path: None,
                body: Some("A one-line quote".into()),
            },
        )
        .unwrap();
        let raw = std::fs::read_to_string(vault.element_path(&created.slug)).unwrap();
        let element = crate::domain::element::parse_element(&created.slug, &raw).unwrap();
        assert_eq!(element.body, "A one-line quote");
        assert_eq!(element.frontmatter.title, None);
        assert_eq!(element.frontmatter.tags, ["Чтение"]);
        assert!(!raw.contains("type:"));
    }

    #[test]
    fn desktop_create_keeps_source_rollback_when_index_commit_fails() {
        let (_root, _derived, vault, conn) = make_vault();
        let source_dir = tempfile::tempdir().unwrap();
        let source = source_dir.path().join("input.jpg");
        std::fs::write(&source, b"owned source remains").unwrap();
        conn.execute_batch("CREATE TRIGGER fail_capture BEFORE INSERT ON elements BEGIN SELECT RAISE(FAIL, 'injected index failure'); END;").unwrap();
        let result = create_element_inner(
            &conn,
            &vault,
            CreateElementParams {
                title: Some("Rollback".into()),
                url: None,
                tags: vec![],
                file_path: Some(source.to_string_lossy().into_owned()),
                body: None,
            },
        );
        assert!(result.is_err());
        assert!(!vault.element_path("Rollback").exists());
        assert!(!vault.new_media_path("Rollback.jpg").exists());
        assert_eq!(std::fs::read(&source).unwrap(), b"owned source remains");
    }

    /// SPEC_NOTE_BODY_CONTENT.md, МТ7.1, МТ-Т11: a file dropped or pasted
    /// into the app stands in the text of its note as an embed, and an
    /// address of a YouTube video pasted there has the line of that video.
    #[test]
    fn desktop_create_writes_the_file_and_the_youtube_video_into_the_text() {
        let (_root, _derived, vault, conn) = make_vault();
        let source_dir = tempfile::tempdir().unwrap();
        let source = source_dir.path().join("input.jpg");
        std::fs::write(&source, b"dropped bytes").unwrap();
        let dropped = create_element_inner(
            &conn,
            &vault,
            CreateElementParams {
                title: Some("Dropped".into()),
                url: None,
                tags: vec![],
                file_path: Some(source.to_string_lossy().into_owned()),
                body: None,
            },
        )
        .unwrap();
        assert_eq!(dropped.element_kind, ElementKind::Media);
        assert_eq!(dropped.media_file.as_deref(), Some("Dropped.jpg"));
        let (_, note) = files::read_element_file(&vault, &vault.element_path(&dropped.slug)).unwrap();
        assert!(!note.contains("\nfile:"), "{note}");
        assert!(note.ends_with("---\n![[Dropped.jpg]]\n"), "{note}");

        let pasted = create_element_inner(
            &conn,
            &vault,
            CreateElementParams {
                title: None,
                url: Some("https://youtu.be/E_Mqf-Guuik".into()),
                tags: vec![],
                file_path: None,
                body: None,
            },
        )
        .unwrap();
        assert_eq!(pasted.element_kind, ElementKind::Link);
        let (_, note) = files::read_element_file(&vault, &vault.element_path(&pasted.slug)).unwrap();
        assert!(note.ends_with("---\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n"), "{note}");
    }

    #[test]
    fn desktop_create_rejects_collection_traversal_before_source_write() {
        let (_root, _derived, vault, conn) = make_vault();
        assert!(create_element_inner(
            &conn,
            &vault,
            CreateElementParams {
                title: Some("Unsafe".into()),
                url: None,
                tags: vec!["../outside".into()],
                file_path: None,
                body: Some("Body".into()),
            }
        )
        .is_err());
        assert!(!vault.element_path("Unsafe").exists());
    }

    #[test]
    fn merge_elements_inner_creates_ordered_article_and_preserves_media_files() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "notes");
        collection_page(&conn, &vault, "visual");
        let state = AppState::new();
        let mut first = article("First Element", "Alpha body");
        first.frontmatter.author = Some("Alice".to_string());
        let mut second = image("Second Image", "second.png");
        second.frontmatter.tags = vec!["visual".to_string()];
        second.frontmatter.url = Some("https://assets.example/image".to_string());
        second.frontmatter.related_notes = vec!["External Note".to_string()];
        let external = article(
            "External Note",
            "See [[First Element#^alpha]] and [[Second Image|image element]].",
        );
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &second);
        persist_element(&conn, &vault, &external);
        image::RgbImage::from_pixel(8, 8, image::Rgb([24, 48, 72]))
            .save(vault.root().join("second.png"))
            .unwrap();

        let mutation = merge_elements_inner(
            Some(&state),
            &conn,
            &vault,
            vec!["First Element".to_string(), "Second Image".to_string()],
        )
        .unwrap();

        // The merged element takes the name of the first element, which
        // the merge removes (SPEC_ELEMENT_MERGE.md, «Filename / Slug»).
        assert_eq!(mutation.result.merged_slug, "First Element");
        assert_eq!(mutation.result.removed_slugs, vec!["Second Image".to_string()]);
        assert_eq!(mutation.result.element.element_kind, ElementKind::Article);
        assert_eq!(mutation.result.element.source.as_deref(), Some("element-merge"));
        assert_eq!(
            mutation.result.element.url.as_deref(),
            Some("https://example.com/article")
        );
        assert_eq!(mutation.result.element.tags, vec!["notes", "visual"]);
        assert_eq!(
            mutation.result.element.related_notes,
            vec!["External Note".to_string()]
        );
        assert!(mutation.result.element.body.contains("Alpha body"));
        assert!(mutation
            .result
            .element
            .body
            .contains("\n\n---\n\n![[second.png]]"));
        assert!(mutation.result.element.body.contains("Author: Alice"));
        assert!(mutation
            .result
            .element
            .body
            .contains("Source: [example.com](<https://example.com/article>)"));

        assert!(!vault.element_path("Second Image").exists());
        assert!(vault.element_path("First Element").exists());
        assert!(
            std::fs::metadata(vault.root().join("second.png"))
                .unwrap()
                .len()
                > 0
        );
        assert!(index::get_element(&conn, "Second Image").unwrap().is_none());
        let removed_source_states: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM source_index_state
                 WHERE slug = 'Second Image'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(removed_source_states, 0);
        assert!(index::get_element(&conn, "First Element")
            .unwrap()
            .is_some());
        let (preview_state, preview_source_stamp, source_stamp): (String, Option<String>, String) =
            conn.query_row(
                "SELECT b.preview_state, b.preview_source_stamp, source.source_stamp
                 FROM elements b
                 JOIN source_index_state source ON source.slug = b.slug
                 WHERE b.slug = 'First Element'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(preview_state, "ready");
        assert_eq!(preview_source_stamp.as_deref(), Some(source_stamp.as_str()));
        let (external_preview_state, external_preview_stamp, external_source_stamp): (
            String,
            Option<String>,
            String,
        ) = conn
            .query_row(
                "SELECT b.preview_state, b.preview_source_stamp, source.source_stamp
                 FROM elements b
                 JOIN source_index_state source ON source.slug = b.slug
                 WHERE b.slug = 'External Note'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(external_preview_state, "ready");
        assert_eq!(
            external_preview_stamp.as_deref(),
            Some(external_source_stamp.as_str())
        );
        let grid = index::list_grid_elements(&conn, None, 0, 20).unwrap().0;
        let merged_grid_element = grid
            .iter()
            .find(|element| element.slug == "First Element")
            .unwrap();
        let manifest: index::FeedPreviewManifest =
            serde_json::from_str(merged_grid_element.preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, index::FeedPreviewKind::Image);
        assert_eq!(manifest.tiles.len(), 1);
        let merged_content =
            std::fs::read_to_string(vault.element_path("First Element")).unwrap();
        assert!(merged_content.contains("Mine Collections:\n  - \"[[notes]]\"\n  - \"[[visual]]\""));
        assert!(merged_content.contains("url: https://example.com/article"));
        assert!(merged_content.contains("author: Alice"));

        let (_, external_content) =
            files::read_element_file(&vault, &vault.element_path("External Note")).unwrap();
        assert!(external_content.contains("[[First Element#^alpha]]"));
        assert!(external_content.contains("[[First Element|image element]]"));
        assert!(!external_content.contains("[[Second Image|image element]]"));
    }

    /// SPEC_ELEMENT_MERGE.md, «Filename / Slug» (12.12.2026): the name of the
    /// first element is free for the merged element only because the merge
    /// removes that element. A note outside the merge that holds the name
    /// keeps it, and the merged element takes the next free name.
    #[test]
    fn a_merged_element_takes_a_numbered_name_when_another_note_holds_the_name() {
        let (_root, _derived, vault, conn) = make_vault();
        let mut first = article("clip-1", "Alpha body");
        first.frontmatter.title = Some("Shared Name".to_string());
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &article("Second Element", "Beta body"));
        persist_element(&conn, &vault, &article("Shared Name", "A note outside the merge"));
        let outside = std::fs::read_to_string(vault.element_path("Shared Name")).unwrap();

        let mutation = merge_elements_inner(
            None,
            &conn,
            &vault,
            vec!["clip-1".to_string(), "Second Element".to_string()],
        )
        .unwrap();

        assert_eq!(mutation.result.merged_slug, "Shared Name (2)");
        assert_eq!(
            mutation.result.removed_slugs,
            vec!["clip-1".to_string(), "Second Element".to_string()]
        );
        assert_eq!(std::fs::read_to_string(vault.element_path("Shared Name")).unwrap(), outside);
        assert!(!vault.element_path("clip-1").exists());
        assert!(!vault.element_path("Second Element").exists());
    }

    /// A merge that fails after its files are written puts every note back
    /// under its own name with its own text, the first element included: its
    /// name was already taken by the merged note.
    #[test]
    fn a_failed_merge_gives_the_first_element_its_name_and_text_back() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &article("First Element", "Alpha body"));
        persist_element(&conn, &vault, &article("Second Element", "Beta body"));
        let first = std::fs::read_to_string(vault.element_path("First Element")).unwrap();
        let second = std::fs::read_to_string(vault.element_path("Second Element")).unwrap();

        let ordered_slugs = vec!["First Element".to_string(), "Second Element".to_string()];
        let mut plan = plan_merge_elements(&conn, &vault, ordered_slugs, &mut MergeTiming::default()).unwrap();
        assert_eq!(plan.merged_element.slug, "First Element");
        // The last write of the merge fails: a cover whose file is not there.
        plan.cover_renames.push(FileRename {
            from: vault.root().join("no-such-cover.jpg"),
            to: vault.root().join("renamed-cover.jpg"),
        });
        let error = apply_merge_plan(None, &conn, &vault, plan, MergeTiming::default()).unwrap_err();
        assert!(matches!(error, MergeElementsError::Internal { .. }), "{error:?}");

        assert_eq!(std::fs::read_to_string(vault.element_path("First Element")).unwrap(), first);
        assert_eq!(std::fs::read_to_string(vault.element_path("Second Element")).unwrap(), second);
        let indexed = index::get_element(&conn, "First Element").unwrap().unwrap();
        assert!(indexed.body.contains("Alpha body"));
        assert!(!indexed.body.contains("Beta body"));
        assert!(index::get_element(&conn, "Second Element").unwrap().is_some());
    }

    /// SPEC_ELEMENT_MERGE.md, «Замер слияния»: every step of the merge itself
    /// is timed, in order, with the number of elements and pictures; the steps
    /// of the command around it (edits, lock, layout, news) are its own.
    #[test]
    fn a_merge_times_each_of_its_steps_and_counts_elements_and_pictures() {
        use crate::commands::merge_timing::MergeStep;
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        // The merged element takes a name of its own here. Under the name of
        // a source, that source goes to the Trash before the merged note is
        // written, and `CommitTrash` comes before `CommitWrites`.
        let mut first = image("First Image", "first.png");
        first.frontmatter.title = Some("Board".to_string());
        let mut second = article("Second Note", "Text ![[inline.png]] and ![[clip.mp4]].");
        second.frontmatter.tags = Vec::new();
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &second);
        for (name, width) in [("first.png", 8), ("inline.png", 6)] {
            image::RgbImage::from_pixel(width, 8, image::Rgb([20, 40, 60]))
                .save(vault.root().join(name))
                .unwrap();
        }

        let mutation = merge_elements_inner(
            Some(&state),
            &conn,
            &vault,
            vec!["First Image".to_string(), "Second Note".to_string()],
        )
        .unwrap();

        let timing = &mutation.result.timing;
        assert_eq!(timing.elements, 2);
        // The first element's image file and the image the note embeds; the
        // video is not a picture.
        assert_eq!(timing.pictures, 2);
        let steps: Vec<MergeStep> = timing.steps.iter().map(|entry| entry.step).collect();
        let merge_steps: Vec<MergeStep> = MergeStep::ALL
            .into_iter()
            .filter(|step| {
                !matches!(
                    step,
                    MergeStep::FlushEdits | MergeStep::SpaceLock | MergeStep::Layout | MergeStep::Announce
                )
            })
            .collect();
        assert_eq!(steps, merge_steps);
        assert!(timing.steps.iter().all(|entry| entry.ms >= 0.0));
    }

    #[test]
    fn merge_elements_publishes_multi_image_preview_in_first_grid_snapshot() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let first = image("First Image", "first.png");
        let second = image("Second Image", "second.png");
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &second);
        image::RgbImage::from_pixel(8, 8, image::Rgb([220, 32, 64]))
            .save(vault.root().join("first.png"))
            .unwrap();
        image::RgbImage::from_pixel(12, 8, image::Rgb([32, 96, 220]))
            .save(vault.root().join("second.png"))
            .unwrap();

        let mutation = merge_elements_inner(
            Some(&state),
            &conn,
            &vault,
            vec!["First Image".to_string(), "Second Image".to_string()],
        )
        .unwrap();

        let grid = index::list_grid_elements(&conn, None, 0, 20).unwrap().0;
        let merged = grid
            .iter()
            .find(|element| element.slug == mutation.result.merged_slug)
            .unwrap();
        let manifest: index::FeedPreviewManifest =
            serde_json::from_str(merged.preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, index::FeedPreviewKind::Composite);
        assert_eq!(
            manifest
                .tiles
                .iter()
                .map(|tile| tile.source_path.as_str())
                .collect::<Vec<_>>(),
            vec!["first.png", "second.png"]
        );
        assert!(vault.thumb_path(&mutation.result.merged_slug).is_file());
        for tile in &manifest.tiles {
            let preview = tile.preview_path.as_deref().unwrap();
            assert!(vault.thumbs_dir().join(preview).is_file());
        }
    }

    /// A two-frame 32×24 H.264 clip (Constrained Baseline) the Rust decoder
    /// reads, so the merged element's video tile is made here, not by a browser.
    const TINY_H264_MP4: &[u8] = include_bytes!("../storage/fixtures/tiny-h264.mp4");

    /// The merge of 10.11.2026: a picture element first, a post with a video
    /// second. The merged element takes the first element's address, which is no
    /// post. It must still show both media, its pictures must be made before
    /// the command answers, the feed revision must move, and no picture of
    /// the merged elements may stay in the cache (SPEC_ELEMENT_MERGE.md, «Preview
    /// Tiles», «Backend Algorithm» steps 9 to 11).
    #[test]
    fn a_merge_of_a_picture_and_a_video_post_draws_both_and_keeps_no_picture_of_its_elements() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let mut picture = image("Playground", "playground.png");
        picture.frontmatter.url = Some("https://emmiwu.com/playground/".to_string());
        let mut post = article("Post", "post\n\n![[clip (video 1).mp4]]");
        post.frontmatter.url = Some("https://x.com/someone/status/1".to_string());
        post.frontmatter.tags = Vec::new();
        image::RgbImage::from_pixel(20, 10, image::Rgb([220, 32, 64]))
            .save(vault.root().join("playground.png"))
            .unwrap();
        std::fs::write(vault.root().join("clip (video 1).mp4"), TINY_H264_MP4).unwrap();
        for element in [&picture, &post] {
            persist_element(&conn, &vault, element);
            reconcile::project_source_path(&conn, &vault, &vault.element_path(&element.slug)).unwrap();
            derived_preview::refresh_written_element(&conn, &vault, &element.slug).unwrap();
        }
        let source_pictures = |slug: &str| -> Vec<PathBuf> {
            let mut paths = vec![vault.thumb_path(slug)];
            paths.extend(
                crate::domain::vault::ThumbLevel::ALL
                    .into_iter()
                    .map(|level| vault.thumb_level_path(slug, level)),
            );
            paths.push(vault.thumbs_dir().join(crate::storage::preview_plan::tile_preview_path(slug, 0)));
            paths
        };
        for slug in ["Playground", "Post"] {
            assert!(
                source_pictures(slug).iter().all(|path| path.is_file()),
                "{slug} had every picture before the merge"
            );
        }
        let revision_before = projection::current_generation(&conn).unwrap();

        let mutation = merge_elements_inner(
            Some(&state),
            &conn,
            &vault,
            vec!["Playground".to_string(), "Post".to_string()],
        )
        .unwrap();

        assert!(projection::current_generation(&conn).unwrap() > revision_before);
        let grid = index::list_grid_elements(&conn, None, 0, 20).unwrap().0;
        let slugs: Vec<_> = grid.iter().map(|element| element.slug.as_str()).collect();
        assert_eq!(slugs, [mutation.result.merged_slug.as_str()]);
        let merged = &grid[0];
        let preview_state: String = conn
            .query_row(
                "SELECT preview_state FROM elements WHERE slug = ?1",
                [&mutation.result.merged_slug],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(preview_state, "ready");
        let manifest: index::FeedPreviewManifest =
            serde_json::from_str(merged.preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, index::FeedPreviewKind::Composite);
        assert_eq!(
            manifest
                .tiles
                .iter()
                .map(|tile| (tile.source_path.as_str(), tile.is_video))
                .collect::<Vec<_>>(),
            [("playground.png", false), ("clip (video 1).mp4", true)]
        );
        for tile in &manifest.tiles {
            let tile_path = vault.thumbs_dir().join(tile.preview_path.as_deref().unwrap());
            assert!(tile_path.is_file(), "{} was made", tile_path.display());
        }
        assert!(vault.thumb_path(&mutation.result.merged_slug).is_file());
        // The merged element took the name `Playground`: the pictures under
        // that name are its own, made from both parts (checked above).
        assert_eq!(mutation.result.merged_slug, "Playground");
        let left: Vec<_> = source_pictures("Post").into_iter().filter(|path| path.exists()).collect();
        assert!(left.is_empty(), "pictures of merged Post stayed: {left:?}");
    }

    #[test]
    fn merge_elements_uses_first_safe_source_url_and_author_in_merge_order() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let mut first = article("First Element", "Alpha body");
        first.frontmatter.url = Some("/".to_string());
        first.frontmatter.author = None;
        let mut second = article("Second Element", "Beta body");
        second.frontmatter.url = Some("https://example.com/second".to_string());
        second.frontmatter.author = Some("Bob".to_string());
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &second);

        let mutation = merge_elements_inner(
            Some(&state),
            &conn,
            &vault,
            vec!["First Element".to_string(), "Second Element".to_string()],
        )
        .unwrap();

        assert_eq!(
            mutation.result.element.url.as_deref(),
            Some("https://example.com/second")
        );
        assert_eq!(mutation.result.element.author.as_deref(), Some("Bob"));
        assert!(!mutation.result.element.body.contains("Source: [Source](</>)"));
        assert!(mutation
            .result
            .element
            .body
            .contains("Source: [example.com](<https://example.com/second>)"));
        assert!(mutation.result.element.body.contains("Author: Bob"));
    }

    #[test]
    fn merge_elements_stage_failure_keeps_sources_references_and_index_unchanged() {
        let (_root, _derived, vault, conn) = make_vault();
        let first = article("First Element", "Alpha body");
        let second = article("Second Element", "Beta body");
        let external = article("External Note", "See [[First Element]] and [[Second Element]].");
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &second);
        persist_element(&conn, &vault, &external);
        let external_path = vault.element_path("External Note");
        let original_external_content = std::fs::read_to_string(&external_path).unwrap();
        let original_first_content = std::fs::read_to_string(vault.element_path("First Element")).unwrap();

        let ordered_slugs = vec!["First Element".to_string(), "Second Element".to_string()];
        let selected_slugs: BTreeSet<String> = ordered_slugs.iter().cloned().collect();
        let sources = load_merge_source_elements(&vault, &ordered_slugs).unwrap();
        let merged_slug = merged_element_slug(&conn, &vault, &sources).unwrap();
        let moves = merge_note_moves(&vault, &sources, &merged_slug).unwrap();
        let mut merged_element =
            build_merged_element(&sources, &moves, merged_slug, &MergedVideoCovers::default()).unwrap();
        merged_element.body =
            retarget_wikilinks(&merged_element.body, |target| moves.retarget(target));
        let mut reference_writes =
            build_merge_reference_writes(&conn, &vault, &selected_slugs, &moves).unwrap();
        // Inject a write failure: a path whose parent is an existing FILE, so
        // neither create_dir_all nor the write can succeed. (write_atomically
        // creates missing parent dirs, so a merely-missing parent now succeeds.)
        let blocker = vault.root().join("blocker-file");
        std::fs::write(&blocker, b"x").unwrap();
        reference_writes.push(MergeReferenceWrite {
            path: blocker.join("Broken.md"),
            source: String::new(),
            before: article("Broken", "Broken body"),
            element: article("Broken", "Broken body"),
        });

        let merged_text = merged_element_text(&merged_element, &sources).unwrap();
        let error = apply_merge_elements(
            &conn,
            &vault,
            &MergeWrites {
                merged_element: &merged_element,
                merged_text: &merged_text,
                sources: &sources,
                reference_writes: &reference_writes,
                cover_renames: &[],
            },
            &mut MergeTiming::default(),
        )
            .unwrap_err();
        assert!(matches!(error, MergeElementsError::Internal { .. }));

        assert_eq!(std::fs::read_to_string(vault.element_path("First Element")).unwrap(), original_first_content);
        assert!(vault.element_path("Second Element").exists());
        assert_eq!(
            std::fs::read_to_string(external_path).unwrap(),
            original_external_content
        );
        let indexed_first = index::get_element(&conn, "First Element").unwrap().unwrap();
        assert!(!indexed_first.body.contains("Beta body"));
        assert!(index::get_element(&conn, "Second Element").unwrap().is_some());
    }

    #[test]
    fn merge_elements_inner_rejects_channels_and_duplicate_slugs() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let first = article("First Element", "Alpha body");
        let mut channel = article("Channel Element", "");
        channel.frontmatter.frontmatter_type = FrontmatterType::Channel;
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &channel);

        let duplicate_error = merge_elements_inner(
            Some(&state),
            &conn,
            &vault,
            vec!["First Element".to_string(), "First Element".to_string()],
        )
        .unwrap_err();
        assert!(matches!(
            duplicate_error,
            MergeElementsError::DuplicateSlug { .. }
        ));

        let channel_error = merge_elements_inner(
            Some(&state),
            &conn,
            &vault,
            vec!["First Element".to_string(), "Channel Element".to_string()],
        )
        .unwrap_err();
        assert!(matches!(
            channel_error,
            MergeElementsError::ElementNotMergeable { .. }
        ));
    }

    #[test]
    fn create_media_asset_element_inner_creates_standalone_media_element_without_connecting_source() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Mood Board");
        collection_page(&conn, &vault, "notes");
        let source = article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro");
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let indexed = create_media_asset_element_inner(
            &conn,
            &vault,
            "photo.png".to_string(),
            "Mood Board".to_string(),
            Some("Source Article".to_string()),
        )
        .unwrap();

        assert_eq!(indexed.element_kind, ElementKind::Media);
        // The new note names its file in its text, as an embed, and in no
        // `file` property (SPEC_NOTE_BODY_CONTENT.md, МТ7.2, МТ-Т11).
        assert_eq!(indexed.body, "![[photo.png]]\n");
        assert_eq!(indexed.media_file.as_deref(), Some("photo.png"));
        let (_, created) = files::read_element_file(&vault, &vault.element_path(&indexed.slug)).unwrap();
        assert!(!created.contains("\nfile:"), "{created}");
        assert!(created.contains("\nMine Source Media: "), "where the file came from stays a property: {created}");
        assert!(created.ends_with("---\n![[photo.png]]\n"), "{created}");
        let parsed = crate::domain::element::parse_element(&indexed.slug, &created).unwrap();
        assert_eq!(
            mine_core::domain::element::primary_media(&parsed).map(|media| media.origin),
            Some(mine_core::domain::element::PrimaryMediaOrigin::Body)
        );
        assert!(!mine_core::domain::note_format::is_legacy_note_format(&parsed));
        assert_eq!(indexed.tags, vec!["Mood Board".to_string()]);
        assert_eq!(indexed.related_notes, vec!["Source Article".to_string()]);
        assert_eq!(indexed.source, None, "new elements carry no source");

        let source_after = index::get_element(&conn, "Source Article").unwrap().unwrap();
        assert_eq!(source_after.tags, vec!["notes".to_string()]);
        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert!(source_content.contains("![[photo.png]]"));
    }

    #[test]
    fn create_media_asset_element_inner_always_creates_a_new_media_element() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Mood Board");
        let mut existing = image("Existing Photo", "photo.png");
        existing.frontmatter.tags = vec!["Existing".to_string()];
        persist_element(&conn, &vault, &existing);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let indexed = create_media_asset_element_inner(
            &conn,
            &vault,
            "photo.png".to_string(),
            "Mood Board".to_string(),
            None,
        )
        .unwrap();

        assert_ne!(indexed.slug, "Existing Photo");
        assert_eq!(indexed.media_file.as_deref(), Some("photo.png"));
        assert_eq!(indexed.tags, vec!["Mood Board".to_string()]);

        let (_, content) =
            files::read_element_file(&vault, &vault.element_path("Existing Photo")).unwrap();
        let parsed = crate::domain::element::parse_element("Existing Photo", &content).unwrap();
        assert_eq!(parsed.frontmatter.tags, vec!["Existing".to_string()]);
        assert!(parsed.body.is_empty());
    }

    #[test]
    fn create_media_asset_element_inner_allows_everything_without_tags() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let indexed = create_media_asset_element_inner(
            &conn,
            &vault,
            "photo.png".to_string(),
            String::new(),
            None,
        )
        .unwrap();

        assert_eq!(indexed.media_file.as_deref(), Some("photo.png"));
        assert!(indexed.tags.is_empty());
    }

    /// SPEC_THUMBNAILS.md, «Свои записи Mine» (решение пользователя
    /// 09.11.2026): Delete of a picture an element shows leaves the element drawn
    /// from what remains as soon as the command returns. The watcher ignores
    /// the command's own writes, so before 09.11.2026 the feed kept drawing
    /// the deleted picture in the element's first tile until the next pass over
    /// the space.
    #[test]
    fn deleting_a_picture_redraws_the_element_from_what_remains_at_once() {
        use crate::storage::derived_preview::fixtures::{
            drawn_tiles, picture, preview_state, Colour,
        };
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        picture(&vault.root().join("Media/red.jpg"), Colour::Red);
        picture(&vault.root().join("Media/green.jpg"), Colour::Green);
        picture(&vault.root().join("Media/blue.jpg"), Colour::Blue);
        write_note(
            &vault,
            "Elements/Gallery",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nText.\n\n![[red.jpg]]\n\n![[green.jpg]]\n\n![[blue.jpg]]\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        derived_preview::reconcile_all_previews(&conn, &vault).unwrap();
        assert_eq!(
            drawn_tiles(&conn, &vault, "Elements/Gallery")
                .into_iter()
                .map(|(_, colour)| colour)
                .collect::<Vec<_>>(),
            [Colour::Red, Colour::Green, Colour::Blue],
        );

        delete_media_asset_inner(&state, &conn, &vault, "Media/red.jpg".to_string()).unwrap();

        assert_eq!(
            drawn_tiles(&conn, &vault, "Elements/Gallery"),
            [
                ("Media/green.jpg".to_string(), Colour::Green),
                ("Media/blue.jpg".to_string(), Colour::Blue),
            ],
            "the feed draws the element from the pictures it still shows",
        );
        assert_eq!(preview_state(&conn, "Elements/Gallery"), "ready");
        let pass = crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert!(
            pass.upserted.is_empty() && pass.dependency_changed.is_empty(),
            "the index and the source stamp already hold the written element: {pass:?}",
        );
    }

    #[test]
    fn rename_media_asset_inner_rewrites_frontmatter_and_inline_refs_only() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let source = article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro");
        let media = image("Photo Element", "photo.png");
        persist_element(&conn, &vault, &source);
        persist_element(&conn, &vault, &media);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let result = rename_media_asset_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "renamed".to_string(),
        )
        .unwrap();

        assert_eq!(result.media_ref, "photo.png");
        assert_eq!(result.new_media_ref.as_deref(), Some("renamed.png"));
        assert!(result
            .affected_slugs
            .contains(&"Source Article".to_string()));
        assert!(result.affected_slugs.contains(&"Photo Element".to_string()));
        assert!(!vault.root().join("photo.png").exists());
        assert_eq!(
            std::fs::read(vault.root().join("renamed.png")).unwrap(),
            b"image-bytes"
        );
        assert!(vault.element_path("Photo Element").exists());

        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert!(source_content.contains("![[renamed.png]]"));
        assert!(!source_content.contains("![[photo.png]]"));

        let (_, media_content) =
            files::read_element_file(&vault, &vault.element_path("Photo Element")).unwrap();
        let parsed = crate::domain::element::parse_element("Photo Element", &media_content).unwrap();
        assert_eq!(parsed.frontmatter.file.as_deref(), Some("renamed.png"));
        assert_eq!(parsed.frontmatter.title.as_deref(), Some("Photo Element"));
    }

    #[test]
    fn rename_media_asset_keeps_nested_markdown_links_resolving() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::create_dir_all(vault.root().join("Media")).unwrap();
        std::fs::write(vault.root().join("Media/old.jpg"), b"image-bytes").unwrap();
        write_note(
            &vault,
            "Elements/Note",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nA ![shot](../Media/old.jpg) and ![[old.jpg]].\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let result = rename_media_asset_inner(
            &state,
            &conn,
            &vault,
            "Media/old.jpg".to_string(),
            "new".to_string(),
        )
        .unwrap();

        assert_eq!(result.new_media_ref.as_deref(), Some("Media/new.jpg"));
        let note = read_note(&vault, "Elements/Note");
        assert_eq!(
            note,
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nA ![shot](../Media/new.jpg) and ![[Media/new.jpg]].\n"
        );
        let element = parse_markdown_document(
            "Elements/Note",
            &note,
            DateTime::new("2026-04-22T00:00:00Z").unwrap(),
        )
        .unwrap()
        .element;
        let new_path = vault.root().join("Media/new.jpg");
        let references = iter_inline_media_references(&element.body);
        assert_eq!(references.len(), 2);
        for reference in &references {
            let resolved = media_refs::resolve_inline_media(&vault, "Elements/Note", reference);
            assert!(
                resolved.is_some_and(|path| same_path(&path, &new_path)),
                "{reference:?} must resolve to the renamed file"
            );
        }
        assert_eq!(std::fs::read(&new_path).unwrap(), b"image-bytes");
    }

    #[test]
    fn rename_media_asset_sql_failure_restores_media_references_and_index() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let source = article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro");
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        let markdown = std::fs::read(vault.element_path("Source Article")).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_media_rename_index
             BEFORE UPDATE ON elements
             WHEN OLD.slug = 'Source Article'
             BEGIN
                 SELECT RAISE(FAIL, 'injected media rename failure');
             END;",
        )
        .unwrap();

        let error = rename_media_asset_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "renamed".to_string(),
        )
        .unwrap_err();

        assert!(matches!(error, MediaAssetActionError::Internal { .. }));
        assert_eq!(
            std::fs::read(vault.root().join("photo.png")).unwrap(),
            b"image-bytes"
        );
        assert!(!vault.root().join("renamed.png").exists());
        assert_eq!(
            std::fs::read(vault.element_path("Source Article")).unwrap(),
            markdown
        );
        assert_eq!(
            index::get_element(&conn, "Source Article")
                .unwrap()
                .unwrap()
                .body,
            source.body
        );
    }

    #[test]
    fn prepare_delete_media_asset_inner_lists_referencing_elements() {
        let (_root, _derived, vault, conn) = make_vault();
        let source = article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro");
        let media = image("Photo Element", "photo.png");
        persist_element(&conn, &vault, &source);
        persist_element(&conn, &vault, &media);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let plan = prepare_delete_media_asset_inner(&conn, &vault, "photo.png".to_string()).unwrap();

        assert_eq!(plan.media_ref, "photo.png");
        assert_eq!(plan.media_kind, DeleteMediaAssetKind::Image);
        assert_eq!(plan.referenced_by.len(), 2);
        assert_eq!(plan.referenced_by[0].slug, "Photo Element");
        // The element that is the picture names it as its main media; the
        // article only shows it in its text.
        assert_eq!(
            plan.referenced_by[0].reference_kinds,
            vec!["frontmatter_file".to_string(), "primary_media".to_string()]
        );
        assert_eq!(
            plan.referenced_by[1].reference_kinds,
            vec!["body_embed".to_string()]
        );
    }

    /// Н5, Е5.5: preparing and deleting a media file read only the notes
    /// that name it, not every note of the space.
    #[test]
    fn media_delete_reads_only_the_notes_that_name_the_file() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        std::fs::write(vault.root().join("other.png"), b"image-bytes").unwrap();
        persist_element(&conn, &vault, &article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro"));
        persist_element(&conn, &vault, &image("Photo Element", "photo.png"));
        for index in 0..40 {
            persist_element(
                &conn,
                &vault,
                &article(&format!("Other {index}"), "Text\n\n![[other.png]]\n"),
            );
        }
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        files::take_note_reads();
        let read_names = |reads: Vec<PathBuf>| {
            let mut names: Vec<String> = reads
                .iter()
                .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names.dedup();
            (reads.len(), names)
        };
        let named = vec!["Photo Element.md".to_string(), "Source Article.md".to_string()];

        let plan = prepare_delete_media_asset_inner(&conn, &vault, "photo.png".to_string()).unwrap();

        let slugs: Vec<&str> = plan.referenced_by.iter().map(|element| element.slug.as_str()).collect();
        assert_eq!(slugs, ["Photo Element", "Source Article"]);
        assert_eq!(read_names(files::take_note_reads()), (2, named.clone()));

        let result =
            delete_media_asset_inner(&state, &conn, &vault, "photo.png".to_string()).unwrap();

        assert_eq!(result.affected_slugs, ["Photo Element", "Source Article"]);
        // Each note that names the file is read to plan its rewrite and once
        // more after the write, when it is indexed with its source stamp
        // (SPEC_THUMBNAILS.md, «Свои записи Mine»); no other note is read.
        assert_eq!(read_names(files::take_note_reads()), (4, named));
        assert!(!vault.root().join("photo.png").exists());
    }

    /// Н5: a note that cannot be read and does not name the file stops
    /// neither the plan nor the deletion.
    #[test]
    fn an_unreadable_note_that_does_not_name_the_file_stops_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        persist_element(&conn, &vault, &article("Source Article", "Intro\n\n![[photo.png]]\n"));
        let locked = vault.element_path("Locked");
        std::fs::write(&locked, "# Locked\n\nNothing about the photo.\n").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();

        let plan = prepare_delete_media_asset_inner(&conn, &vault, "photo.png".to_string());
        let deleted = delete_media_asset_inner(&state, &conn, &vault, "photo.png".to_string());
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).unwrap();

        let plan = plan.unwrap();
        let slugs: Vec<&str> = plan.referenced_by.iter().map(|element| element.slug.as_str()).collect();
        assert_eq!(slugs, ["Source Article"]);
        assert_eq!(deleted.unwrap().affected_slugs, ["Source Article"]);
        assert!(!vault.root().join("photo.png").exists());
    }

    /// A space of indexed notes for the Е5.5 tests: `notes` as written, five
    /// notes that name no file, and `Evicted`, a note that names no file and
    /// stands for one whose contents iCloud took away (the live case of
    /// 13.10.2026: `@neomechanica.md`, `compressed,dataless`). The index is
    /// brought up to the files before the note is marked, as it was before
    /// iCloud evicted it. Returns the evicted note's path.
    fn space_with_an_evicted_note(
        conn: &rusqlite::Connection,
        vault: &VaultLayout,
        notes: &[ElementFile],
    ) -> PathBuf {
        for note in notes {
            persist_element(conn, vault, note);
        }
        for index in 0..5 {
            persist_element(conn, vault, &article(&format!("Unrelated {index}"), "Plain text.\n"));
        }
        persist_element(conn, vault, &article("Evicted", "Nothing about any file.\n"));
        crate::storage::reconcile::reconcile_vault(conn, vault).unwrap();
        let evicted = vault.element_path("Evicted");
        crate::storage::cloud_files::test_seam::mark_offloaded(&evicted);
        files::take_note_reads();
        evicted
    }

    /// The names of the notes read since the last call, each once.
    fn notes_read() -> Vec<String> {
        let mut names: Vec<String> = files::take_note_reads()
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names.dedup();
        names
    }

    /// Н5, Е5.5: deleting an element with its media reads only the notes the
    /// index names as maybe using the media, never an evicted note that
    /// names no such file. The live case of 13.10.2026: `mine element delete
    /// … --delete-unused-media` hung minutes reading `@neomechanica.md`.
    /// `Namesake` names a file of the same name in another folder: the index
    /// cannot tell, so it is read, and its text decides it uses another file.
    #[test]
    fn deleting_an_element_with_its_media_reads_only_the_candidates() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::create_dir_all(vault.root().join("Other")).unwrap();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        std::fs::write(vault.root().join("Other/photo.png"), b"other-bytes").unwrap();
        std::fs::write(vault.root().join("kept.png"), b"image-bytes").unwrap();
        let evicted = space_with_an_evicted_note(
            &conn,
            &vault,
            &[
                article("Gone", "![[photo.png]]\n\n![[kept.png]]\n"),
                article("Keeper", "Also ![[kept.png]]\n"),
                article("Namesake", "![[Other/photo.png]]\n"),
            ],
        );

        let outcome = delete_element_inner(None, &conn, &vault, "Gone", Some(true), None).unwrap();

        assert!(outcome.removed);
        assert!(!vault.root().join("photo.png").exists());
        assert!(vault.root().join("Other/photo.png").exists());
        assert!(vault.root().join("kept.png").exists());
        assert_eq!(media_paths(&outcome.kept_media), [("kept.png", vec!["Keeper".to_string()])]);
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&evicted), 0);
        assert_eq!(notes_read(), ["Namesake.md"]);
    }

    /// Н5, Е5.5: the group deletion reads only the candidates too.
    #[test]
    fn deleting_a_selection_with_its_media_reads_only_the_candidates() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        let evicted = space_with_an_evicted_note(
            &conn,
            &vault,
            &[article("One", "![[photo.png]]\n"), article("Two", "![[photo.png]]\n")],
        );

        let outcome =
            delete_elements_inner(None, &conn, &vault, vec!["One".into(), "Two".into()], true, None)
                .unwrap();

        assert_eq!(outcome.removed, 2);
        assert!(!vault.root().join("photo.png").exists());
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&evicted), 0);
        assert!(notes_read().is_empty());
    }

    /// Н5, Е5.5: renaming an element reads the element and the notes the index
    /// names as maybe linking to it or to its media, nothing else.
    #[test]
    fn renaming_an_element_reads_only_the_candidates() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::write(vault.root().join("Old (image 1).jpg"), b"img").unwrap();
        let evicted = space_with_an_evicted_note(
            &conn,
            &vault,
            &[
                article("Old", "![[Old (image 1).jpg]]\n"),
                article("Reference", "See [[Old]].\n"),
            ],
        );

        rename_element_file_inner(None, &conn, &vault, "Old", "New").unwrap();

        assert!(std::fs::read_to_string(vault.element_path("Reference"))
            .unwrap()
            .contains("[[New]]"));
        assert!(vault.root().join("New (image 1).jpg").exists());
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&evicted), 0);
        assert_eq!(notes_read(), ["Old.md", "Reference.md"]);
    }

    /// Н5, Е5.5: renaming a media file reads only the notes that may name
    /// it.
    #[test]
    fn renaming_a_media_file_reads_only_the_candidates() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        let evicted = space_with_an_evicted_note(
            &conn,
            &vault,
            &[article("Shows", "![[photo.png]]\n")],
        );

        rename_media_asset_inner(&state, &conn, &vault, "photo.png".into(), "picture".into())
            .unwrap();

        assert!(std::fs::read_to_string(vault.element_path("Shows"))
            .unwrap()
            .contains("picture.png"));
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&evicted), 0);
        assert_eq!(notes_read(), ["Shows.md"]);
    }

    /// Н5, Е5.5: a merge reads its elements and the notes that may link to
    /// them, nothing else.
    #[test]
    fn merging_elements_reads_only_the_candidates() {
        let (_root, _derived, vault, conn) = make_vault();
        let evicted = space_with_an_evicted_note(
            &conn,
            &vault,
            &[
                article("First", "Alpha\n"),
                article("Second", "Beta\n"),
                article("Linker", "See [[Second]].\n"),
            ],
        );

        let merged = merge_elements_inner(None, &conn, &vault, vec!["First".into(), "Second".into()])
            .unwrap()
            .result
            .merged_slug;

        assert!(!std::fs::read_to_string(vault.element_path("Linker"))
            .unwrap()
            .contains("[[Second]]"));
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&evicted), 0);
        // The merged element is read back once written, as every written
        // note. It took the name of the first element, so `First.md` names
        // both the source and the note read back.
        assert_eq!(merged, "First");
        assert_eq!(notes_read(), ["First.md", "Linker.md", "Second.md"]);
    }

    /// SPEC_CLOUD_STORAGE.md, Х12: an action brings the index up to the
    /// files without reading a note iCloud took away. The live case of
    /// 13.10.2026: `mine element delete … --delete-unused-media` on «Тест» read
    /// `Oct 15th! ⌨️.md`, a note the clipper saved while no pass read it, and
    /// waited for its download. `Arrived` stands for such a note (not in the
    /// index), `Edited` for one changed on another Mac since the last pass.
    /// The deletion leaves both to the background pass, which reads them.
    #[test]
    fn deleting_an_element_with_its_media_never_reads_an_evicted_note_the_index_lacks() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        persist_element(&conn, &vault, &article("Gone", "![[photo.png]]\n"));
        persist_element(&conn, &vault, &article("Edited", "Before.\n"));
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let arrived = vault.element_path("Arrived");
        std::fs::write(&arrived, "# Arrived\n\nSaved by the clipper.\n").unwrap();
        let edited = vault.element_path("Edited");
        std::fs::write(&edited, "# Edited\n\nChanged on another Mac, longer now.\n").unwrap();
        crate::storage::cloud_files::test_seam::mark_offloaded(&arrived);
        crate::storage::cloud_files::test_seam::mark_offloaded(&edited);

        let outcome = delete_element_inner(None, &conn, &vault, "Gone", Some(true), None).unwrap();

        assert!(outcome.removed);
        assert!(!vault.root().join("photo.png").exists());
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&arrived), 0);
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&edited), 0);
        assert!(index::get_element(&conn, "Arrived").unwrap().is_none());

        // The background pass reads them, waiting for iCloud if it must.
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert!(index::get_element(&conn, "Arrived").unwrap().is_some());
        assert!(index::get_element(&conn, "Edited").unwrap().unwrap().body.contains("longer now"));
    }

    /// Х12: every action that brings the index up to the files before it
    /// acts leaves unread a note iCloud took away that the index lacks: the
    /// group deletion with media, renaming an element, a merge, renaming and
    /// deleting a media file, renaming a collection, deleting orphans.
    #[test]
    fn no_action_reads_an_evicted_note_the_index_lacks() {
        type Action = fn(&rusqlite::Connection, &VaultLayout);
        let actions: [(&str, Action); 7] = [
            ("group deletion with media", |conn, vault| {
                delete_elements_inner(None, conn, vault, vec!["Gone".into()], true, None).unwrap();
            }),
            ("element rename", |conn, vault| {
                rename_element_file_inner(None, conn, vault, "Kept", "Renamed").unwrap();
            }),
            ("merge", |conn, vault| {
                merge_elements_inner(None, conn, vault, vec!["Kept".into(), "Gone".into()]).unwrap();
            }),
            ("media rename", |conn, vault| {
                rename_media_asset_inner(&AppState::new(), conn, vault, "photo.png".into(), "picture".into())
                    .unwrap();
            }),
            ("media deletion", |conn, vault| {
                delete_media_asset_inner(&AppState::new(), conn, vault, "photo.png".into()).unwrap();
            }),
            ("collection rename", |conn, vault| {
                crate::commands::channels::rename_channel_inner(None, conn, vault, "Art", "Design").unwrap();
            }),
            ("orphan deletion", |_, vault| {
                let vs = crate::commands::state::VaultState {
                    conn: db::open_or_create(&vault.index_db_path()).unwrap(),
                    vault: vault.clone(),
                };
                crate::commands::settings::delete_orphan_media_inner(&vs, vec!["lonely.jpg".into()]).unwrap();
            }),
        ];
        let mut waited = Vec::new();
        for (name, action) in actions {
            let (_root, _derived, vault, conn) = make_vault();
            std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
            std::fs::write(vault.root().join("lonely.jpg"), b"lonely-bytes").unwrap();
            persist_element(&conn, &vault, &article("Gone", "![[photo.png]]\n"));
            persist_element(&conn, &vault, &article("Kept", "Plain.\n"));
            collection_page(&conn, &vault, "Art");
            crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
            let arrived = vault.element_path("Arrived");
            std::fs::write(&arrived, "# Arrived\n\nSaved on another Mac.\n").unwrap();
            crate::storage::cloud_files::test_seam::mark_offloaded(&arrived);

            action(&conn, &vault);

            if crate::storage::cloud_files::test_seam::reads_of(&arrived) > 0 {
                waited.push(name);
            }
        }
        assert!(waited.is_empty(), "brought down a note they do not own: {waited:?}");
    }

    /// Х12: the space identity iCloud took away is not read by an action.
    /// The derived store says which space it serves and which folder it last
    /// served; the identity file there, evicted, is that space's.
    #[test]
    fn an_action_never_reads_an_evicted_space_identity() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        std::fs::create_dir_all(root.join(".mine")).unwrap();
        let id = "0123456789abcdef0123456789abcdef";
        let identity = root.join(".mine/vault-id");
        std::fs::write(&identity, format!("{id}\n")).unwrap();
        let derived = dir.path().join("vaults").join(id);
        crate::space_registry::record_owner_path(&derived, &root);
        let vault = VaultLayout::with_derived_root(root.clone(), derived);
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        persist_element(&conn, &vault, &article("Gone", "![[photo.png]]\n"));
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        crate::storage::cloud_files::test_seam::mark_offloaded(&identity);

        let outcome = delete_element_inner(None, &conn, &vault, "Gone", Some(true), None).unwrap();

        assert!(outcome.removed);
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&identity), 0);
    }

    /// Х12, Х24: a background pass that waits for a note's download does not
    /// hold the action that comes meanwhile. The pass brings the notes it
    /// must read down before it takes the index for itself; until 13.10.2026
    /// it read them holding `build.lock`, and every action of the space, the
    /// CLI's too, waited behind the download.
    #[test]
    fn an_action_does_not_wait_behind_a_pass_waiting_for_a_download() {
        use std::sync::mpsc;
        use std::time::Duration;
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &article("Kept", "Plain.\n"));
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let arrived = vault.element_path("Arrived");
        std::fs::write(&arrived, "# Arrived\n").unwrap();
        crate::storage::cloud_files::test_seam::mark_offloaded(&arrived);
        let download = crate::storage::cloud_files::test_seam::hold_reads_of(&arrived);

        let background = {
            let vault = vault.clone();
            std::thread::spawn(move || {
                let conn = db::open_or_create(&vault.index_db_path()).unwrap();
                crate::storage::reconcile::reconcile_vault(&conn, &vault).map(|_| ())
            })
        };
        assert!(download.reached_within(Duration::from_secs(10)), "the pass never read the note");
        let (done, finished) = mpsc::channel();
        let action = {
            let vault = vault.clone();
            std::thread::spawn(move || {
                let conn = db::open_or_create(&vault.index_db_path()).unwrap();
                let _ = done.send(bring_index_up_to_files(&conn, &vault).map_err(|e| format!("{e:#}")));
            })
        };
        let action_result = finished.recv_timeout(Duration::from_secs(10));
        drop(download);
        background.join().unwrap().unwrap();
        action.join().unwrap();

        assert!(
            matches!(action_result, Ok(Ok(()))),
            "the action waited behind the download: {action_result:?}"
        );
        assert!(index::get_element(&conn, "Arrived").unwrap().is_some());
    }

    /// Е5.6: a canvas that shows an element's media uses it: deleting the element
    /// with its media leaves that file, and the window does not offer it.
    #[test]
    fn deleting_an_element_keeps_media_a_canvas_shows() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        persist_element(&conn, &vault, &article("Gone", "![[photo.png]]\n"));
        std::fs::write(
            vault.root().join("Board.canvas"),
            r#"{"nodes":[{"id":"a","type":"file","file":"photo.png"}]}"#,
        )
        .unwrap();

        let plan = build_delete_element_plan_from_index(&conn, &vault, "Gone").unwrap();
        assert!(plan.unused_media.is_empty(), "{:?}", media_paths(&plan.unused_media));

        let outcome = delete_element_inner(None, &conn, &vault, "Gone", Some(true), None).unwrap();

        assert!(vault.root().join("photo.png").exists());
        assert_eq!(
            media_paths(&outcome.kept_media),
            [("photo.png", vec!["Board.canvas".to_string()])]
        );
    }

    /// Е5.6: a canvas that shows the file uses it, by a file node or by an
    /// embed in a text node; the plan names it and the deletion leaves it as
    /// it is. A canvas of another file, one that is not JSON and one in a
    /// skipped folder are not named.
    #[test]
    fn the_delete_plan_names_the_canvases_that_show_the_file() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let root = vault.root();
        for folder in ["Media", "Boards", ".obsidian"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        std::fs::write(root.join("Media/photo.png"), b"image-bytes").unwrap();
        let node = r#"{"nodes":[{"id":"a","type":"file","file":"Media/photo.png","x":0,"y":0,"width":9,"height":9}],"edges":[]}"#;
        std::fs::write(root.join("Boards/Node.canvas"), node).unwrap();
        std::fs::write(
            root.join("Boards/Text.canvas"),
            r#"{"nodes":[{"id":"a","type":"text","text":"See ![[photo.png]]"}]}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("Other.canvas"),
            r#"{"nodes":[{"id":"a","type":"file","file":"Media/other.png"}]}"#,
        )
        .unwrap();
        std::fs::write(root.join("Broken.canvas"), "not a canvas").unwrap();
        std::fs::write(root.join(".obsidian/Hidden.canvas"), node).unwrap();

        let plan =
            prepare_delete_media_asset_inner(&conn, &vault, "Media/photo.png".to_string()).unwrap();

        assert_eq!(plan.canvases, ["Boards/Node.canvas", "Boards/Text.canvas"]);
        assert!(plan.referenced_by.is_empty());

        delete_media_asset_inner(&state, &conn, &vault, "Media/photo.png".to_string()).unwrap();

        assert!(!root.join("Media/photo.png").exists());
        assert_eq!(std::fs::read_to_string(root.join("Boards/Node.canvas")).unwrap(), node);
    }

    #[test]
    fn prepare_delete_media_asset_inner_accepts_partial_frontmatter_without_type() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::write(
            vault.element_path("Partial Note"),
            "---\nsaved_at: 2026-05-05T22:28:06Z\n---\n# Partial Note\n\n![[photo.png]]\n",
        )
        .unwrap();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let plan = prepare_delete_media_asset_inner(&conn, &vault, "photo.png".to_string()).unwrap();

        assert_eq!(plan.referenced_by.len(), 1);
        assert_eq!(plan.referenced_by[0].slug, "Partial Note");
        assert_eq!(
            plan.referenced_by[0].reference_kinds,
            vec!["body_embed".to_string()]
        );
    }

    #[test]
    fn delete_media_asset_inner_deletes_file_and_cleans_element_references() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let source = article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro");
        let media = image("Photo Element", "photo.png");
        persist_element(&conn, &vault, &source);
        persist_element(&conn, &vault, &media);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let result =
            delete_media_asset_inner(&state, &conn, &vault, "photo.png".to_string()).unwrap();

        assert_eq!(result.media_ref, "photo.png");
        assert!(result.new_media_ref.is_none());
        assert!(result
            .affected_slugs
            .contains(&"Source Article".to_string()));
        assert!(result.affected_slugs.contains(&"Photo Element".to_string()));
        assert!(!vault.root().join("photo.png").exists());
        assert!(vault.element_path("Source Article").exists());
        assert!(vault.element_path("Photo Element").exists());

        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert!(!source_content.contains("![[photo.png]]"));
        assert!(source_content.contains("Intro"));
        assert!(source_content.contains("Outro"));

        let (_, media_content) =
            files::read_element_file(&vault, &vault.element_path("Photo Element")).unwrap();
        let parsed = crate::domain::element::parse_element("Photo Element", &media_content).unwrap();
        assert_eq!(parsed.frontmatter.file.as_deref(), None);
        assert!(parsed.body.is_empty());
    }

    #[test]
    fn delete_media_asset_sql_failure_restores_media_references_and_index() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let source = article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro");
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        // The deletion brings the index up to the files first; with nothing
        // left to bring, the trigger hits the deletion's own index write.
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let markdown = std::fs::read(vault.element_path("Source Article")).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_media_delete_index
             BEFORE UPDATE ON elements
             WHEN OLD.slug = 'Source Article'
             BEGIN
                 SELECT RAISE(FAIL, 'injected media delete failure');
             END;",
        )
        .unwrap();

        let error =
            delete_media_asset_inner(&state, &conn, &vault, "photo.png".to_string()).unwrap_err();

        assert!(matches!(error, MediaAssetActionError::Internal { .. }));
        assert_eq!(
            std::fs::read(vault.root().join("photo.png")).unwrap(),
            b"image-bytes"
        );
        assert_eq!(
            std::fs::read(vault.element_path("Source Article")).unwrap(),
            markdown
        );
        assert_eq!(
            index::get_element(&conn, "Source Article")
                .unwrap()
                .unwrap()
                .body,
            source.body
        );
    }

    #[test]
    fn delete_media_asset_inner_ignores_unrelated_markdown_without_type() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(
            vault.element_path("CleanShot 2026 05 05 at 19.17.00@2x"),
            "---\nsaved_at: 2026-05-05T22:28:06Z\n---\n# Screenshot note\n\nNo matching media here.\n",
        )
        .unwrap();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let result =
            delete_media_asset_inner(&state, &conn, &vault, "photo.png".to_string()).unwrap();

        assert_eq!(result.media_ref, "photo.png");
        assert!(result.affected_slugs.is_empty());
        assert!(!vault.root().join("photo.png").exists());
        assert!(vault
            .element_path("CleanShot 2026 05 05 at 19.17.00@2x")
            .exists());
    }

    #[test]
    fn rename_media_asset_inner_ignores_unrelated_markdown_without_type() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(
            vault.element_path("Partial Note"),
            "---\nsaved_at: 2026-05-05T22:28:06Z\n---\n# Partial Note\n\nNo matching media here.\n",
        )
        .unwrap();
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let result = rename_media_asset_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "renamed".to_string(),
        )
        .unwrap();

        assert_eq!(result.media_ref, "photo.png");
        assert_eq!(result.new_media_ref.as_deref(), Some("renamed.png"));
        assert!(result.affected_slugs.is_empty());
        assert!(!vault.root().join("photo.png").exists());
        assert_eq!(
            std::fs::read(vault.root().join("renamed.png")).unwrap(),
            b"image-bytes"
        );
    }

    fn youtube_element(slug: &str, poster: &str) -> ElementFile {
        let mut element = article(slug, "# Film\n\nTranscript stays.");
        element.frontmatter.url = Some("https://www.youtube.com/watch?v=9KDDhAOyv9k".to_string());
        element.frontmatter.thumbnail = Some(poster.to_string());
        element
    }

    #[test]
    fn delete_source_video_inner_clears_link_and_deletes_unshared_poster() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        std::fs::write(vault.root().join("poster.jpg"), b"poster-bytes").unwrap();

        let result = delete_source_video_inner(&state, &conn, &vault, "Film", "9KDDhAOyv9k").unwrap();

        assert_eq!(result.media_ref, "poster.jpg");
        assert_eq!(result.affected_slugs, vec!["Film".to_string()]);
        assert!(!vault.root().join("poster.jpg").exists());
        let (_, content) = files::read_element_file(&vault, &vault.element_path("Film")).unwrap();
        let parsed = crate::domain::element::parse_element("Film", &content).unwrap();
        assert!(parsed.frontmatter.url.is_none());
        assert!(parsed.frontmatter.thumbnail.is_none());
        assert_eq!(parsed.frontmatter.tags, vec!["notes".to_string()]);
        assert!(parsed.body.contains("Transcript stays."));
    }

    #[test]
    fn delete_source_video_inner_keeps_a_poster_another_element_shows() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        persist_element(&conn, &vault, &image("Poster Element", "poster.jpg"));
        std::fs::write(vault.root().join("poster.jpg"), b"poster-bytes").unwrap();

        let result = delete_source_video_inner(&state, &conn, &vault, "Film", "9KDDhAOyv9k").unwrap();

        assert_eq!(result.media_ref, "");
        assert_eq!(std::fs::read(vault.root().join("poster.jpg")).unwrap(), b"poster-bytes");
        let (_, content) = files::read_element_file(&vault, &vault.element_path("Film")).unwrap();
        let parsed = crate::domain::element::parse_element("Film", &content).unwrap();
        assert!(parsed.frontmatter.url.is_none());
        assert!(parsed.frontmatter.thumbnail.is_none());
        let (_, other) = files::read_element_file(&vault, &vault.element_path("Poster Element")).unwrap();
        assert!(other.contains("poster.jpg"));
    }

    #[test]
    fn attach_downloaded_source_video_inner_moves_the_file_in_and_links_it() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        std::fs::write(vault.root().join("poster.jpg"), b"poster-bytes").unwrap();
        std::fs::write(vault.root().join("Film (video 1).mp4"), b"someone else's file").unwrap();
        let staging = tempfile::tempdir().unwrap();
        let downloaded = staging.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();

        let result =
            attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", None, "9KDDhAOyv9k", &downloaded)
                .unwrap();

        assert_eq!(result.affected_slugs, vec!["Film".to_string()]);
        assert!(!downloaded.exists());
        let published = vault.root().join(&result.media_ref);
        assert_eq!(std::fs::read(&published).unwrap(), b"video-bytes");
        assert_eq!(result.media_ref, "Film (video 2).mp4", "an existing file keeps its name");
        assert_eq!(std::fs::read(vault.root().join("Film (video 1).mp4")).unwrap(), b"someone else's file");
        let (_, content) = files::read_element_file(&vault, &vault.element_path("Film")).unwrap();
        let parsed = crate::domain::element::parse_element("Film", &content).unwrap();
        assert!(parsed.frontmatter.file.is_none(), "the video is an embed, as a saved post's video is");
        let file_name = Path::new(&result.media_ref).file_name().unwrap().to_str().unwrap();
        assert_eq!(parsed.body, format!("# Film\n\n![[{file_name}]]\n\nTranscript stays."));
        assert!(parsed.frontmatter.url.is_some(), "the source link stays");

        // The feed sees a video poster and can autoplay the element.
        let indexed = index::get_element(&conn, "Film").unwrap().unwrap();
        assert!(indexed.preview_manifest.as_deref().unwrap_or("").contains("\"kind\":\"video_poster\""), "{:?}", indexed.preview_manifest);
    }

    #[test]
    fn attach_downloaded_source_video_inner_refuses_an_element_that_already_has_a_video() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let mut element = youtube_element("Film", "poster.jpg");
        element.body = "# Film\n\n![[clip.mp4]]\n\nTranscript stays.".to_string();
        persist_element(&conn, &vault, &element);
        let staging = tempfile::tempdir().unwrap();
        let downloaded = staging.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();

        let error =
            attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", None, "9KDDhAOyv9k", &downloaded)
                .unwrap_err();

        assert!(matches!(error, MediaAssetActionError::InvalidMediaRef { .. }));
        assert!(downloaded.exists());
    }

    #[test]
    fn video_embed_goes_under_the_heading_or_first() {
        assert_eq!(insert_video_embed("# Film\n\nText", "a.mp4"), "# Film\n\n![[a.mp4]]\n\nText");
        assert_eq!(insert_video_embed("# Film", "a.mp4"), "# Film\n\n![[a.mp4]]\n");
        assert_eq!(insert_video_embed("Text only", "a.mp4"), "![[a.mp4]]\n\nText only");
        assert_eq!(insert_video_embed("", "a.mp4"), "![[a.mp4]]\n");
        assert_eq!(insert_video_embed("## Section\n\nText", "a.mp4"), "![[a.mp4]]\n\n## Section\n\nText");
    }

    #[test]
    fn attach_downloaded_source_video_inner_refuses_an_element_that_changed_video() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        let staging = tempfile::tempdir().unwrap();
        let downloaded = staging.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();

        let error =
            attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", None, "abcdefghijk", &downloaded)
                .unwrap_err();

        assert!(matches!(error, MediaAssetActionError::InvalidMediaRef { .. }));
        assert!(downloaded.exists(), "the download is left for the job to clean up");
        let (_, content) = files::read_element_file(&vault, &vault.element_path("Film")).unwrap();
        assert!(!content.contains(".mp4"));
    }

    #[test]
    fn delete_source_video_inner_refuses_an_element_without_a_source_video() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let plain = article("Plain", "Body");
        persist_element(&conn, &vault, &plain);

        let error = delete_source_video_inner(&state, &conn, &vault, "Plain", "9KDDhAOyv9k").unwrap_err();

        assert!(matches!(error, MediaAssetActionError::InvalidMediaRef { .. }));
        let (_, content) = files::read_element_file(&vault, &vault.element_path("Plain")).unwrap();
        assert!(content.contains("https://example.com/article"));
    }

    #[test]
    fn remove_media_asset_from_element_inner_removes_frontmatter_file_without_deleting_media() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let media = image("Photo Element", "photo.png");
        persist_element(&conn, &vault, &media);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let result = remove_media_asset_from_element_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "Photo Element".to_string(),
            "frontmatter_file".to_string(),
            None,
        )
        .unwrap();

        assert_eq!(result.media_ref, "photo.png");
        assert_eq!(result.affected_slugs, vec!["Photo Element".to_string()]);
        assert_eq!(
            std::fs::read(vault.root().join("photo.png")).unwrap(),
            b"image-bytes"
        );

        let (_, content) = files::read_element_file(&vault, &vault.element_path("Photo Element")).unwrap();
        let parsed = crate::domain::element::parse_element("Photo Element", &content).unwrap();
        assert!(parsed.frontmatter.file.is_none());
        assert!(parsed.body.is_empty());
    }

    #[test]
    fn remove_media_asset_from_element_inner_removes_body_embed_without_deleting_media() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let source = article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro");
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let result = remove_media_asset_from_element_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "Source Article".to_string(),
            "body_embed".to_string(),
            None,
        )
        .unwrap();

        assert_eq!(result.media_ref, "photo.png");
        assert_eq!(result.affected_slugs, vec!["Source Article".to_string()]);
        assert_eq!(
            std::fs::read(vault.root().join("photo.png")).unwrap(),
            b"image-bytes"
        );

        let (_, content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        let parsed = crate::domain::element::parse_element("Source Article", &content).unwrap();
        assert_eq!(parsed.body, "Intro\n\nOutro");
    }

    #[test]
    fn remove_media_asset_from_element_inner_takes_the_file_property_with_the_last_embed_of_its_file() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let mut source = article("Both Forms", "![[photo.png]]\n\nText");
        source.frontmatter.file = Some("photo.png".to_string());
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        remove_media_asset_from_element_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "Both Forms".to_string(),
            "body_embed".to_string(),
            Some(0),
        )
        .unwrap();

        let (_, content) = files::read_element_file(&vault, &vault.element_path("Both Forms")).unwrap();
        let parsed = crate::domain::element::parse_element("Both Forms", &content).unwrap();
        assert_eq!(parsed.body, "Text");
        assert!(parsed.frontmatter.file.is_none());
    }

    #[test]
    fn remove_media_asset_from_element_inner_keeps_the_file_property_while_another_embed_names_its_file() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let mut source = article("Twice", "![[photo.png]]\n\n![[photo.png]]");
        source.frontmatter.file = Some("photo.png".to_string());
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        remove_media_asset_from_element_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "Twice".to_string(),
            "body_embed".to_string(),
            Some(0),
        )
        .unwrap();

        let (_, content) = files::read_element_file(&vault, &vault.element_path("Twice")).unwrap();
        let parsed = crate::domain::element::parse_element("Twice", &content).unwrap();
        assert_eq!(parsed.frontmatter.file.as_deref(), Some("photo.png"));
    }

    #[test]
    fn remove_media_asset_from_element_inner_removes_only_one_duplicate_body_embed() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let source = article(
            "Source Article",
            "First\n\n![[photo.png]]\n\nMiddle\n\n![[photo.png]]\n\nLast",
        );
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        // Remove only the second of two identical embeds.
        let result = remove_media_asset_from_element_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "Source Article".to_string(),
            "body_embed".to_string(),
            Some(1),
        )
        .unwrap();

        assert_eq!(result.affected_slugs, vec!["Source Article".to_string()]);
        let (_, content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        let parsed = crate::domain::element::parse_element("Source Article", &content).unwrap();
        // One identical embed remains; the media file is untouched.
        assert_eq!(parsed.body.matches("![[photo.png]]").count(), 1);
        assert!(vault.root().join("photo.png").exists());
    }

    /// Г1.4: Remove takes away the image the reader clicked, named by the
    /// index of its `![` among the body's openers. A title, angle brackets,
    /// parentheses in the name, another spelling of the same file and an
    /// image of another file between them do not move it, and every other
    /// image stays byte for byte.
    #[test]
    fn removing_one_image_of_a_file_keeps_its_other_images_byte_for_byte() {
        let cases = [
            ("p.jpg", "![a](p.jpg \"t1\")\n\n![b](p.jpg \"t2\")\n", 1, "![a](p.jpg \"t1\")\n"),
            ("p q.jpg", "![a](<p q.jpg>)\n\n![b](<p q.jpg> 't')\n", 1, "![a](<p q.jpg>)\n"),
            ("Foo (1).jpg", "![a](Foo (1).jpg)\n\n![b](Foo (1).jpg (t))\n", 1, "![a](Foo (1).jpg)\n"),
            (
                "p.jpg",
                "Intro ![[p.jpg]] mid ![x](p.jpg) end ![y](./p%2Ejpg)\n",
                1,
                "Intro ![[p.jpg]] mid  end ![y](./p%2Ejpg)\n",
            ),
            (
                "p.jpg",
                "![a](p.jpg) ![o](other.jpg) ![b](p.jpg \"t\")\n",
                2,
                "![a](p.jpg) ![o](other.jpg) \n",
            ),
        ];
        for (file, body, opener, expected) in cases {
            let (_root, _derived, vault, conn) = make_vault();
            let state = AppState::new();
            for name in [file, "other.jpg"] {
                std::fs::write(vault.root().join(name), b"image-bytes").unwrap();
            }
            write_note(&vault, "Element", body);
            crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

            remove_media_asset_from_element_inner(
                &state,
                &conn,
                &vault,
                file.to_string(),
                "Element".to_string(),
                "body_embed".to_string(),
                Some(opener),
            )
            .unwrap_or_else(|error| panic!("{body}: {error}"));

            assert_eq!(read_note(&vault, "Element"), expected, "{body}");
            assert!(vault.root().join(file).is_file());
        }
    }

    /// Г1.4: an index that no longer names an image of that file (the element
    /// changed after it was shown) removes nothing.
    #[test]
    fn removing_an_image_the_element_no_longer_has_there_changes_nothing() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        for name in ["p.jpg", "other.jpg"] {
            std::fs::write(vault.root().join(name), b"image-bytes").unwrap();
        }
        let body = "![o](other.jpg)\n\n![a](p.jpg)\n";
        write_note(&vault, "Element", body);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        for opener in [0, 5] {
            let error = remove_media_asset_from_element_inner(
                &state,
                &conn,
                &vault,
                "p.jpg".to_string(),
                "Element".to_string(),
                "body_embed".to_string(),
                Some(opener),
            )
            .unwrap_err();
            assert!(matches!(error, MediaAssetActionError::InvalidMediaRef { .. }), "{error}");
            assert_eq!(read_note(&vault, "Element"), body);
        }
    }

    /// Д2.5: a body written with code examples of the image, fenced,
    /// indented and fenced right after a list marker, around two real
    /// references.
    const ELEMENT_WITH_CODE_EXAMPLES: &str = "Real ![x](p.jpg) here.\n\n    ![x](p.jpg) indented\n\n```\n![x](p.jpg)\n```\n\n- ```md\n  ![x](p.jpg)\n  ```\n  Item ![[p.jpg|alt]] end.\n";

    /// `ELEMENT_WITH_CODE_EXAMPLES` without its two real references.
    const ELEMENT_WITHOUT_REFERENCES: &str = "Real  here.\n\n    ![x](p.jpg) indented\n\n```\n![x](p.jpg)\n```\n\n- ```md\n  ![x](p.jpg)\n  ```\n  Item  end.\n";

    /// Д2.5: removing a media from an element removes its references and keeps
    /// every code example byte for byte.
    #[test]
    fn removing_media_from_an_element_keeps_code_examples() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(vault.root().join("p.jpg"), b"image-bytes").unwrap();
        write_note(&vault, "Element", ELEMENT_WITH_CODE_EXAMPLES);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        remove_media_asset_from_element_inner(
            &state,
            &conn,
            &vault,
            "p.jpg".to_string(),
            "Element".to_string(),
            "body_embed".to_string(),
            None,
        )
        .unwrap();

        assert_eq!(read_note(&vault, "Element"), ELEMENT_WITHOUT_REFERENCES);
    }

    /// Д2.5: deleting a media removes its references from every element and
    /// keeps every code example byte for byte.
    #[test]
    fn deleting_media_keeps_code_examples() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(vault.root().join("p.jpg"), b"image-bytes").unwrap();
        write_note(&vault, "Element", ELEMENT_WITH_CODE_EXAMPLES);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        delete_media_asset_inner(&state, &conn, &vault, "p.jpg".to_string()).unwrap();

        assert_eq!(read_note(&vault, "Element"), ELEMENT_WITHOUT_REFERENCES);
    }

    /// Д2.5, Г1.4: the opener counts every `![`, code included, as the
    /// reading view does; an opener inside code is refused and removes
    /// nothing, and the clicked image after the examples is removed.
    #[test]
    fn removing_an_image_by_opener_never_removes_a_code_example() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::write(vault.root().join("p.jpg"), b"image-bytes").unwrap();
        write_note(&vault, "Element", ELEMENT_WITH_CODE_EXAMPLES);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let remove_at = |opener| {
            remove_media_asset_from_element_inner(
                &state,
                &conn,
                &vault,
                "p.jpg".to_string(),
                "Element".to_string(),
                "body_embed".to_string(),
                Some(opener),
            )
        };

        for opener in 1..4 {
            let error = remove_at(opener).unwrap_err();
            assert!(matches!(error, MediaAssetActionError::InvalidMediaRef { .. }), "{error}");
            assert_eq!(read_note(&vault, "Element"), ELEMENT_WITH_CODE_EXAMPLES);
        }
        remove_at(4).unwrap();
        assert_eq!(
            read_note(&vault, "Element"),
            ELEMENT_WITH_CODE_EXAMPLES.replacen("Item ![[p.jpg|alt]] end.", "Item  end.", 1)
        );
    }

    #[test]
    fn delete_plan_keeps_media_referenced_by_another_element() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(
            &conn,
            &vault,
            &article("Source Article", "Intro\n\n![[photo.png]]\n\nOutro"),
        );
        persist_element(
            &conn,
            &vault,
            &article("Other Article", "Still uses ![[photo.png]]."),
        );
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();

        let plan = build_delete_element_plan(&conn, &vault, "Source Article").unwrap();

        assert!(plan.unused_media.is_empty());
        assert_eq!(plan.shared_media.len(), 1);
        assert_eq!(plan.shared_media[0].path, "photo.png");
        assert_eq!(
            plan.shared_media[0].referenced_by,
            vec!["Other Article".to_string()]
        );
    }

    #[test]
    fn delete_plan_splits_unused_and_shared_embedded_media() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        persist_element(
            &conn,
            &vault,
            &article("Source Article", "![[unused.png]]\n\n![[shared.png]]"),
        );
        persist_element(
            &conn,
            &vault,
            &article("Other Article", "Still uses ![[shared.png]]."),
        );
        std::fs::write(vault.root().join("unused.png"), b"unused").unwrap();
        std::fs::write(vault.root().join("shared.png"), b"shared").unwrap();

        let plan = build_delete_element_plan(&conn, &vault, "Source Article").unwrap();
        assert_eq!(plan.unused_media.len(), 1);
        assert_eq!(plan.unused_media[0].path, "unused.png");
        assert_eq!(plan.shared_media.len(), 1);
        assert_eq!(plan.shared_media[0].path, "shared.png");

        assert!(
            delete_element_inner(Some(&state), &conn, &vault, "Source Article", Some(true), None).unwrap().removed
        );

        assert!(!vault.element_path("Source Article").exists());
        assert!(!vault.root().join("unused.png").exists());
        assert!(vault.root().join("shared.png").exists());
    }

    /// Live case of 14.10.2026: an element macOS would not let Mine look at
    /// (iCloud Drive without access) passed for a file not there, so Delete
    /// took its index row, answered done and left the file: the element went
    /// and came back, and only the next press told the refusal. A file Mine
    /// cannot look at refuses the delete at the first press, with the file's
    /// name and where to allow access; the element stays.
    #[test]
    fn an_element_mine_cannot_look_at_refuses_the_delete_at_once() {
        use std::os::unix::fs::PermissionsExt;
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        std::fs::create_dir_all(vault.root().join("Locked")).unwrap();
        persist_element(&conn, &vault, &article("Locked/Element", "Body"));
        let folder = vault.root().join("Locked");
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o000)).unwrap();

        let single = delete_element_inner(Some(&state), &conn, &vault, "Locked/Element", Some(false), None);
        let with_media = delete_element_inner(Some(&state), &conn, &vault, "Locked/Element", Some(true), Some(&[]));
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();

        let expected = "Could not move “Element.md” to the Trash. Nothing was deleted.\nAllow Mine to access iCloud Drive in System Settings, Privacy & Security, Files and Folders.";
        match single {
            Err(CommandError::Internal(message)) => assert_eq!(message, expected),
            other => panic!("the delete passed for a file Mine cannot see: {other:?}"),
        }
        // With its media the delete first reads the space, and refuses there.
        assert!(with_media.is_err(), "{with_media:?}");
        assert!(index::get_element(&conn, "Locked/Element").unwrap().is_some(), "the element left the feed");
        assert!(vault.element_path("Locked/Element").exists());
    }

    #[test]
    fn delete_element_sql_failure_restores_markdown_media_and_index() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        persist_element(&conn, &vault, &article("Source Article", "![[unused.png]]"));
        std::fs::write(vault.root().join("unused.png"), b"media-bytes").unwrap();
        let markdown = std::fs::read(vault.element_path("Source Article")).unwrap();

        conn.execute_batch(
            "CREATE TRIGGER fail_element_delete
             BEFORE DELETE ON elements
             WHEN OLD.slug = 'Source Article'
             BEGIN
                 SELECT RAISE(FAIL, 'injected delete failure');
             END;",
        )
        .unwrap();

        let error = delete_element_inner(Some(&state), &conn, &vault, "Source Article", Some(true), None)
            .unwrap_err();

        assert!(matches!(error, CommandError::Internal(_)));
        assert_eq!(
            std::fs::read(vault.element_path("Source Article")).unwrap(),
            markdown
        );
        assert_eq!(
            std::fs::read(vault.root().join("unused.png")).unwrap(),
            b"media-bytes"
        );
        assert!(index::get_element(&conn, "Source Article").unwrap().is_some());
        assert!(std::fs::read_dir(vault.root()).unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .contains("mine-delete-backup")
        }));
    }

    #[test]
    fn delete_plan_skips_invalid_indexed_slugs_instead_of_panicking() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(
            &conn,
            &vault,
            &article("Source Article", "Intro\n\n![[unused.png]]\n\nOutro"),
        );
        std::fs::write(vault.root().join("unused.png"), b"unused").unwrap();

        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, title, saved_at, body)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                "../corrupt",
                "article",
                "Corrupt index row",
                "2026-04-23T00:00:00Z",
                "![[unused.png]]"
            ],
        )
        .unwrap();

        let plan = build_delete_element_plan(&conn, &vault, "Source Article").unwrap();

        assert_eq!(plan.unused_media.len(), 1);
        assert_eq!(plan.unused_media[0].path, "unused.png");
        assert!(plan.shared_media.is_empty());
    }

    #[test]
    fn extract_text_selection_inner_creates_snapshot_and_anchors_source() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let source = article(
            "Source Article",
            "First paragraph with useful sentence.\n\nSecond paragraph.",
        );
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);

        let indexed = extract_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            "Quotes".to_string(),
            "useful sentence".to_string(),
            0,
            0,
            body_hash.clone(),
            None,
        )
        .unwrap();

        assert_eq!(indexed.element_kind, ElementKind::Article);
        assert_eq!(indexed.body, "useful sentence");
        assert!(indexed.title.is_none());
        assert_eq!(indexed.tags, vec!["Quotes".to_string()]);
        assert_eq!(indexed.source.as_deref(), Some("text-selection-extraction"));
        assert_eq!(indexed.related_notes, vec!["Source Article"]);

        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert!(source_content.contains("First paragraph with useful sentence. ^useful-sentence"));

        let (_, extracted_content) =
            files::read_element_file(&vault, &vault.element_path(&indexed.slug)).unwrap();
        let extracted =
            crate::domain::element::parse_element(&indexed.slug, &extracted_content).unwrap();
        assert_eq!(
            extracted.frontmatter.related_notes,
            vec!["Source Article#^useful-sentence"]
        );
        assert!(extracted.frontmatter.title.is_none());

        let source_after = index::get_element(&conn, "Source Article").unwrap().unwrap();
        assert_ne!(source_after.body_hash.as_deref(), Some(body_hash.as_str()));
    }

    /// Every file of the space with its bytes: what a refusal must leave.
    fn space_snapshot(vault: &VaultLayout) -> Vec<(String, Vec<u8>)> {
        let mut paths = files::scan_vault_file_paths(vault).unwrap();
        paths.sort();
        paths
            .into_iter()
            .map(|path| {
                let bytes = std::fs::read(vault.root().join(&path)).unwrap();
                (path, bytes)
            })
            .collect()
    }

    /// К7 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): every command that creates a
    /// element straight into a collection refuses a collection without a page
    /// with `CollectionNotFound`, before writing anything.
    #[test]
    fn creating_an_element_into_a_collection_without_a_page_writes_nothing() {
        let (_root, _derived, vault, conn) = make_vault();
        let source = article(
            "Source Article",
            "First paragraph with useful sentence.\n\n![[photo.png]]\n\nOutro",
        );
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        let before = space_snapshot(&vault);
        let pageless = || "Pageless".to_string();

        let created = create_element_inner(
            &conn,
            &vault,
            CreateElementParams {
                title: Some("New Note".into()),
                url: None,
                tags: vec![pageless()],
                file_path: None,
                body: Some("Body".into()),
            },
        );
        assert!(
            matches!(&created, Err(CommandError::CollectionNotFound { collection }) if collection == "Pageless"),
            "{created:?}"
        );

        let asset = create_media_asset_element_inner(
            &conn,
            &vault,
            "photo.png".to_string(),
            pageless(),
            Some("Source Article".to_string()),
        );
        assert!(
            matches!(&asset, Err(MediaAssetActionError::CollectionNotFound { collection }) if collection == "Pageless"),
            "{asset:?}"
        );

        let selection = extract_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            pageless(),
            "useful sentence".to_string(),
            0,
            0,
            body_hash,
            None,
        );
        assert!(
            matches!(&selection, Err(TextSelectionExtractError::CollectionNotFound { collection }) if collection == "Pageless"),
            "{selection:?}"
        );

        assert_eq!(space_snapshot(&vault), before, "a refused creation wrote a file");
        let notes: i64 = conn
            .query_row("SELECT COUNT(*) FROM elements", [], |row| row.get(0))
            .unwrap();
        assert_eq!(notes, 1, "a refused creation reached the index");
    }

    /// К2 and «Что не меняется» (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): a merge
    /// unites the elements' `Mine Collections` with the links whose names have
    /// no page; the merged element shows only the collections with a page.
    #[test]
    fn merging_elements_keeps_links_without_a_page() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "notes");
        let mut first = article("First Element", "Alpha body");
        first.frontmatter.tags = vec!["notes".to_string(), "Pageless".to_string()];
        let mut second = article("Second Element", "Beta body");
        second.frontmatter.tags = vec!["Elsewhere".to_string()];
        persist_element(&conn, &vault, &first);
        persist_element(&conn, &vault, &second);

        let mutation = merge_elements_inner(
            None,
            &conn,
            &vault,
            vec!["First Element".to_string(), "Second Element".to_string()],
        )
        .unwrap();

        let (_, merged) = files::read_element_file(
            &vault,
            &vault.element_path(&mutation.result.merged_slug),
        )
        .unwrap();
        let merged = crate::domain::element::parse_element(&mutation.result.merged_slug, &merged).unwrap();
        assert_eq!(merged.frontmatter.tags, vec!["notes", "Pageless", "Elsewhere"]);
        assert_eq!(mutation.result.element.tags, vec!["notes"]);
    }

    #[test]
    fn extract_text_selection_inner_reuses_existing_obsidian_block_id() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let source = article(
            "Source Article",
            "Paragraph with anchor. ^manual-anchor\n\nOther paragraph.",
        );
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);

        let indexed = extract_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            "Quotes".to_string(),
            "Paragraph with anchor.".to_string(),
            0,
            0,
            body_hash,
            None,
        )
        .unwrap();

        assert_eq!(indexed.related_notes, vec!["Source Article"]);
        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert_eq!(source_content.matches("^manual-anchor").count(), 1);
    }

    #[test]
    fn extract_text_selection_inner_allows_everything_target() {
        let (_root, _derived, vault, conn) = make_vault();
        let source = article("Source Article", "First paragraph with useful sentence.");
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);

        let indexed = extract_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            String::new(),
            "useful sentence".to_string(),
            0,
            0,
            body_hash,
            None,
        )
        .unwrap();

        assert!(indexed.tags.is_empty());
    }

    #[test]
    fn delete_text_selection_inner_removes_selection_and_reindexes_source() {
        let (_root, _derived, vault, conn) = make_vault();
        let source = article(
            "Source Article",
            "First paragraph with useful sentence.\n\nSecond paragraph.",
        );
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);

        let indexed = delete_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            "useful sentence".to_string(),
            0,
            0,
            body_hash.clone(),
        )
        .unwrap();

        assert_eq!(indexed.body, "First paragraph with .\n\nSecond paragraph.");
        assert_ne!(indexed.body_hash.as_deref(), Some(body_hash.as_str()));

        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert!(source_content.contains("First paragraph with ."));
        assert!(!source_content.contains("useful sentence"));
    }

    #[test]
    fn selection_actions_target_second_duplicate_and_preserve_frontmatter() {
        let (_root, _derived, vault, conn) = make_vault();
        let body = "![[Media/Камень.jpg]]\n\nAuthor: @test\n\nAuthor: @test";
        let source = article("Source", body);
        persist_element(&conn, &vault, &source);
        let path = vault.element_path("Source");
        let before = std::fs::read_to_string(&path).unwrap();
        let start = body.rfind("Author:").unwrap();
        assert_eq!(
            validated_source_markdown_block_range(body, start, body.len(), "Author: @test").unwrap(),
            (start, body.len())
        );
        assert!(validated_source_markdown_block_range(body, 0, 0, "Author: @test").is_err());
        assert!(validated_source_markdown_block_range(body, 1, 4, "Author: @test").is_err());
        let result = delete_text_selection_inner(
            &conn,
            &vault,
            "Source".into(),
            "Author: @test".into(),
            start,
            body.len(),
            compute_body_hash(body),
        )
        .unwrap();
        assert_eq!(result.body.trim_end(), body[..start].trim_end());
        let after = std::fs::read_to_string(&path).unwrap();
        assert_eq!(after, before.replacen(body, &body[..start], 1));
    }

    #[test]
    fn selection_delete_rejects_changed_source_without_writing() {
        let (_root, _derived, vault, conn) = make_vault();
        let source = article("Source", "Текст **жирный** и [ссылка](https://example.org)");
        persist_element(&conn, &vault, &source);
        let path = vault.element_path("Source");
        let before = std::fs::read(&path).unwrap();
        let error = delete_text_selection_inner(
            &conn,
            &vault,
            "Source".into(),
            "жирный".into(),
            0,
            source.body.len(),
            "old hash".into(),
        )
        .unwrap_err();
        assert!(matches!(error, TextSelectionExtractError::StaleSelection));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        let result = delete_text_selection_inner(
            &conn,
            &vault,
            "Source".into(),
            "ссылка".into(),
            0,
            source.body.len(),
            compute_body_hash(&source.body),
        )
        .unwrap();
        // All of the link's text is selected: the link goes, no empty `[](…)`
        // stays behind in the note.
        assert_eq!(result.body, "Текст **жирный** и ");
    }

    #[test]
    fn media_actions_resolve_all_six_short_embeds_without_previews() {
        let (_root, _derived, vault, conn) = make_vault();
        std::fs::create_dir(vault.root().join("Media")).unwrap();
        let body = (0..6)
            .map(|i| format!("![[image{i}.jpg]]"))
            .collect::<Vec<_>>()
            .join("\n\n");
        persist_element(&conn, &vault, &article("Source", &body));
        for i in 0..6 {
            let name = format!("image{i}.jpg");
            std::fs::write(vault.root().join("Media").join(&name), b"image").unwrap();
            let plan = prepare_delete_media_asset_inner(&conn, &vault, name).unwrap();
            assert_eq!(plan.media_ref, format!("Media/image{i}.jpg"));
            assert_eq!(plan.referenced_by.len(), 1);
            assert_eq!(plan.referenced_by[0].slug, "Source");
            assert_eq!(
                resolve_media_asset_path(&vault, &plan.media_ref).unwrap(),
                vault.root().join(&plan.media_ref)
            );
        }
        delete_media_asset_inner(&AppState::new(), &conn, &vault, "Media/image5.jpg".into())
            .unwrap();
        assert!(!vault.root().join("Media/image5.jpg").exists());
        for i in 0..5 {
            assert!(vault.root().join(format!("Media/image{i}.jpg")).exists());
        }
        let remaining = std::fs::read_to_string(vault.element_path("Source")).unwrap();
        assert!(!remaining.contains("![[image5.jpg]]"));
        assert!(remaining.contains("![[image4.jpg]]"));
    }

    #[test]
    fn media_actions_reject_ambiguous_missing_and_escaping_paths() {
        let (_root, _derived, vault, _conn) = make_vault();
        for dir in ["Media", "Other"] {
            std::fs::create_dir(vault.root().join(dir)).unwrap();
            std::fs::write(vault.root().join(dir).join("same.jpg"), b"keep").unwrap();
        }
        assert!(matches!(
            resolve_media_asset_path(&vault, "same.jpg"),
            Err(MediaAssetActionError::InvalidMediaRef { .. })
        ));
        assert!(matches!(
            resolve_media_asset_path(&vault, "missing.jpg"),
            Err(MediaAssetActionError::MediaNotFound { .. })
        ));
        assert!(resolve_media_asset_path(&vault, "../same.jpg").is_err());
        assert!(resolve_media_asset_path(&vault, "Media/same.jpg").is_ok());
        assert_eq!(
            std::fs::read(vault.root().join("Other/same.jpg")).unwrap(),
            b"keep"
        );
    }

    #[test]
    fn delete_text_selection_inner_removes_normalized_multiline_selection() {
        let (_root, _derived, vault, conn) = make_vault();
        let source = article(
            "Source Article",
            "Alpha beta\nGamma delta.\n\nSecond paragraph.",
        );
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);

        let indexed = delete_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            "beta Gamma".to_string(),
            0,
            "Alpha beta\nGamma delta.".len(),
            body_hash,
        )
        .unwrap();

        assert_eq!(indexed.body, "Alpha  delta.\n\nSecond paragraph.");
    }

    /// The merged element of 09.10.2026 byte for byte: element merge writes each
    /// section's `Source:` as a Markdown link, so the rendered text the reader
    /// selects (`x.com`) is not the text of the note (`[x.com](<…>)`).
    const MERGED_WOOLROOL_NOTE: &str = "---\nurl: https://x.com/WoolRool/status/1983915769260839212\nsaved_at: 2026-10-09T18:45:39\nsource: element-merge\nauthor: \"@WoolRool\"\n---\n![[(1) WoolRool🔞 (@WoolRool) X.jpg]]\n\nSource: [x.com](<https://x.com/WoolRool/status/1983915769260839212>)\n\nAuthor: @WoolRool\n\n---\n\n![[@WoolRool (image 1).jpg]]\n\nSource: [x.com](<https://x.com/WoolRool/status/2026674550063157523>)\n\nAuthor: @WoolRool";
    const MERGED_WOOLROOL_SLUG: &str = "Elements/(1) WoolRool🔞 (@WoolRool) X — merged";

    fn merged_woolrool_vault() -> (
        tempfile::TempDir,
        tempfile::TempDir,
        VaultLayout,
        rusqlite::Connection,
        String,
    ) {
        let (root, derived, vault, conn) = make_vault();
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        std::fs::write(vault.element_path(MERGED_WOOLROOL_SLUG), MERGED_WOOLROOL_NOTE).unwrap();
        let parsed = parse_markdown_document(
            MERGED_WOOLROOL_SLUG,
            MERGED_WOOLROOL_NOTE,
            DateTime::new("2026-10-09T18:45:39Z").unwrap(),
        )
        .unwrap();
        // The hash the index holds for the user's note: the copy is exact.
        assert_eq!(compute_body_hash(&parsed.element.body), "0add7b01f72bbf09");
        index::upsert_element(&conn, &parsed.element, Some(vault.root())).unwrap();
        (root, derived, vault, conn, parsed.element.body)
    }

    /// Byte range of the `nth` line equal to or starting with `prefix`, the
    /// range Detail sends for the rendered paragraph of that line.
    fn line_range(body: &str, prefix: &str, nth: usize) -> (usize, usize) {
        let mut offset = 0;
        let mut seen = 0;
        for line in body.split_inclusive('\n') {
            let text = line.trim_end_matches('\n');
            if text.starts_with(prefix) {
                if seen == nth {
                    return (offset, offset + text.len());
                }
                seen += 1;
            }
            offset += line.len();
        }
        panic!("no line {nth} starting with {prefix:?}");
    }

    #[test]
    fn delete_text_selection_removes_merged_source_and_author_lines() {
        let (_root, _derived, vault, conn, body) = merged_woolrool_vault();
        let (start, end) = line_range(&body, "Source:", 0);

        let indexed = delete_text_selection_inner(
            &conn,
            &vault,
            MERGED_WOOLROOL_SLUG.to_string(),
            "Source: x.com\n\nAuthor: @WoolRool".to_string(),
            start,
            end,
            compute_body_hash(&body),
        )
        .unwrap();

        let expected_body = body.replacen(
            "Source: [x.com](<https://x.com/WoolRool/status/1983915769260839212>)\n\nAuthor: @WoolRool",
            "",
            1,
        );
        assert_eq!(indexed.body, expected_body);
        let after = std::fs::read_to_string(vault.element_path(MERGED_WOOLROOL_SLUG)).unwrap();
        assert_eq!(after, MERGED_WOOLROOL_NOTE.replacen(&body, &expected_body, 1));
    }

    #[test]
    fn delete_text_selection_across_merged_sections_removes_rule_and_media_between() {
        let (_root, _derived, vault, conn, body) = merged_woolrool_vault();
        let (start, end) = line_range(&body, "Author:", 0);

        let indexed = delete_text_selection_inner(
            &conn,
            &vault,
            MERGED_WOOLROOL_SLUG.to_string(),
            "Author: @WoolRool\n\nSource: x.com".to_string(),
            start,
            end,
            compute_body_hash(&body),
        )
        .unwrap();

        // The rule and the second image lie inside the selection and go with
        // it; the link the selection covers entirely goes whole.
        assert_eq!(
            indexed.body,
            "![[(1) WoolRool🔞 (@WoolRool) X.jpg]]\n\nSource: [x.com](<https://x.com/WoolRool/status/1983915769260839212>)\n\n\n\nAuthor: @WoolRool"
        );
    }

    #[test]
    fn delete_text_selection_of_one_merged_author_line_still_works() {
        let (_root, _derived, vault, conn, body) = merged_woolrool_vault();
        let (start, end) = line_range(&body, "Author:", 1);

        let indexed = delete_text_selection_inner(
            &conn,
            &vault,
            MERGED_WOOLROOL_SLUG.to_string(),
            "Author: @WoolRool".to_string(),
            start,
            end,
            compute_body_hash(&body),
        )
        .unwrap();

        assert_eq!(indexed.body, body[..start]);
    }

    #[test]
    fn extract_text_selection_inner_accepts_japanese_with_source_byte_range() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let source = article(
            "Source Article",
            "これは日本語の文章です。\n\nSecond paragraph.",
        );
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);

        let source_first_markdown_block_end = "これは日本語の文章です。".len();
        let indexed = extract_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            "Quotes".to_string(),
            "文章".to_string(),
            0,
            source_first_markdown_block_end,
            body_hash,
            None,
        )
        .unwrap();

        assert_eq!(indexed.body, "文章");
        assert_eq!(indexed.tags, vec!["Quotes".to_string()]);

        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert!(source_content.contains("これは日本語の文章です。 ^selection"));
    }

    #[test]
    fn extract_text_selection_inner_accepts_japanese_rendered_paragraph_selection() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let source = article(
            "Source Article",
            "コットンのように粗野な質感でもなく、ナイロンのような光沢感もない、周囲の環境に馴染むような控えめな質感が特徴のコットン・ナイロン。\n軽量でありながら適度にハリのある素材感は、着用した時のシルエット形成にも寄与している。 ^this-cot-2\n\nThis cotton-nylon blend is characterized by a subtle text.",
        );
        let body_hash = compute_body_hash(&source.body);
        persist_element(&conn, &vault, &source);

        let selected_text = "コットンのように粗野な質感でもなく、ナイロンのような光沢感もない、周囲の環境に馴染むような控えめな質感が特徴のコットン・ナイロン。 軽量でありながら適度にハリのある素材感は、着用した時のシルエット形成にも寄与している。 ^this-cot-2";
        let indexed = extract_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            "Quotes".to_string(),
            selected_text.to_string(),
            0,
            source.body.find("\n\n").unwrap(),
            body_hash,
            None,
        )
        .unwrap();

        assert_eq!(indexed.body, selected_text);
        assert_eq!(indexed.related_notes, vec!["Source Article"]);

        let (_, source_content) =
            files::read_element_file(&vault, &vault.element_path("Source Article")).unwrap();
        assert_eq!(source_content.matches("^this-cot-2").count(), 1);
    }

    #[test]
    fn extract_text_selection_inner_rejects_stale_hash() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let source = article("Source Article", "Current body.");
        persist_element(&conn, &vault, &source);

        let err = extract_text_selection_inner(
            &conn,
            &vault,
            "Source Article".to_string(),
            "Quotes".to_string(),
            "Current".to_string(),
            0,
            0,
            "stale".to_string(),
            None,
        )
        .unwrap_err();

        assert!(matches!(err, TextSelectionExtractError::StaleSelection));
    }

    /// Extracts bytes `start..end` of the body of `Source Article` into
    /// `Quotes` the way the editor does (SPEC_EDITING.md, Л11.2).
    fn extract_source_range(
        conn: &rusqlite::Connection,
        vault: &VaultLayout,
        body_hash: &str,
        start: usize,
        end: usize,
    ) -> Result<IndexedElement, TextSelectionExtractError> {
        extract_text_selection_inner(
            conn,
            vault,
            "Source Article".to_string(),
            "Quotes".to_string(),
            // With a source range the rendered text is not read.
            "not in the note".to_string(),
            0,
            0,
            body_hash.to_string(),
            Some(TextSourceRange { start, end }),
        )
    }

    /// The source note's body on disk and the extracted element's related notes.
    fn extraction_result(vault: &VaultLayout, indexed: &IndexedElement) -> (String, Vec<String>) {
        let (_, source) = files::read_element_file(vault, &vault.element_path("Source Article")).unwrap();
        let source = crate::domain::element::parse_element("Source Article", &source).unwrap();
        let (_, extracted) = files::read_element_file(vault, &vault.element_path(&indexed.slug)).unwrap();
        let extracted = crate::domain::element::parse_element(&indexed.slug, &extracted).unwrap();
        (source.body, extracted.frontmatter.related_notes)
    }

    #[test]
    fn extracting_a_source_range_keeps_its_markdown_and_anchors_its_first_markdown_block() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let body = "Intro.\n\nText with **bold** and [[Other note]] inside.\n\nOutro.";
        let source = article("Source Article", body);
        persist_element(&conn, &vault, &source);
        let start = body.find("**bold**").unwrap();
        let end = body.find(" inside").unwrap();

        let indexed = extract_source_range(&conn, &vault, &compute_body_hash(body), start, end).unwrap();

        assert_eq!(indexed.body, "**bold** and [[Other note]]");
        let (source_body, related) = extraction_result(&vault, &indexed);
        assert_eq!(
            source_body,
            "Intro.\n\nText with **bold** and [[Other note]] inside. ^bold-and-other-note\n\nOutro."
        );
        assert_eq!(related, vec!["Source Article#^bold-and-other-note"]);
    }

    #[test]
    fn extracting_a_source_range_across_markdown_blocks_anchors_the_first() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let body = "Alpha beta gamma.\n\nDelta epsilon.";
        persist_element(&conn, &vault, &article("Source Article", body));
        let start = body.find("beta").unwrap();
        let end = body.find(" epsilon").unwrap();

        let indexed = extract_source_range(&conn, &vault, &compute_body_hash(body), start, end).unwrap();

        assert_eq!(indexed.body, "beta gamma.\n\nDelta");
        let (source_body, _) = extraction_result(&vault, &indexed);
        assert_eq!(source_body, "Alpha beta gamma. ^beta-gamma-delta\n\nDelta epsilon.");
    }

    #[test]
    fn extracting_a_source_range_reuses_the_obsidian_block_id_of_its_first_markdown_block() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let body = "Paragraph with anchor. ^manual-anchor\n\nOther paragraph.";
        persist_element(&conn, &vault, &article("Source Article", body));
        let start = body.find("with").unwrap();
        let end = body.find(". ^").unwrap();

        let indexed = extract_source_range(&conn, &vault, &compute_body_hash(body), start, end).unwrap();

        assert_eq!(indexed.body, "with anchor");
        let (source_body, related) = extraction_result(&vault, &indexed);
        assert_eq!(source_body, body);
        assert_eq!(related, vec!["Source Article#^manual-anchor"]);
    }

    #[test]
    fn a_source_range_starting_between_markdown_blocks_anchors_the_next_markdown_block() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let body = "First.\n\nSecond paragraph.";
        persist_element(&conn, &vault, &article("Source Article", body));
        let start = body.find('\n').unwrap();

        let indexed =
            extract_source_range(&conn, &vault, &compute_body_hash(body), start, body.len()).unwrap();

        assert_eq!(indexed.body, "Second paragraph.");
        let (source_body, _) = extraction_result(&vault, &indexed);
        assert_eq!(source_body, "First.\n\nSecond paragraph. ^second-paragraph");
    }

    #[test]
    fn a_bad_or_stale_source_range_is_refused_without_writing() {
        let (_root, _derived, vault, conn) = make_vault();
        collection_page(&conn, &vault, "Quotes");
        let body = "Привет мир.\n\n   \n\nКонец.";
        persist_element(&conn, &vault, &article("Source Article", body));
        let hash = compute_body_hash(body);
        let before = space_snapshot(&vault);
        let blank = body.find("   ").unwrap();

        let outside = extract_source_range(&conn, &vault, &hash, 0, body.len() + 1);
        let reversed = extract_source_range(&conn, &vault, &hash, 4, 2);
        let empty = extract_source_range(&conn, &vault, &hash, 2, 2);
        let split = extract_source_range(&conn, &vault, &hash, 1, 4);
        let whitespace = extract_source_range(&conn, &vault, &hash, blank, blank + 3);
        let stale = extract_source_range(&conn, &vault, "old hash", 0, 4);

        for refused in [outside, reversed, empty, split] {
            assert!(
                matches!(refused, Err(TextSelectionExtractError::UnsafeSourcePatch { .. })),
                "{refused:?}"
            );
        }
        assert!(matches!(whitespace, Err(TextSelectionExtractError::EmptySelection)), "{whitespace:?}");
        assert!(matches!(stale, Err(TextSelectionExtractError::StaleSelection)), "{stale:?}");
        assert_eq!(space_snapshot(&vault), before);
    }

    #[test]
    fn rename_element_file_rewrites_links_and_inline_media() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();

        let original = article("Old Name", "Intro\n\n![[Old Name (image 1).jpg]]");
        let reference = article("Reference Note", "See [[Old Name#^anchor]].");
        let mut related = image("Related Image", "Related Image.jpg");
        related.frontmatter.related_notes = vec!["Old Name#^anchor".to_string()];
        persist_element(&conn, &vault, &original);
        persist_element(&conn, &vault, &reference);
        persist_element(&conn, &vault, &related);

        std::fs::write(vault.root().join("Old Name (image 1).jpg"), b"img").unwrap();

        let result = rename_element_file_inner(
            Some(&state),
            &conn,
            &vault,
            "Old Name",
            "Renamed Name",
        )
        .unwrap();
        assert_eq!(result.old_slug, "Old Name");
        assert_eq!(result.new_slug, "Renamed Name");

        assert!(!vault.element_path("Old Name").exists());
        assert!(vault.element_path("Renamed Name").exists());
        assert!(!vault.root().join("Old Name (image 1).jpg").exists());
        assert!(vault.root().join("Renamed Name (image 1).jpg").exists());

        let (_, renamed_content) =
            files::read_element_file(&vault, &vault.element_path("Renamed Name")).unwrap();
        let renamed = crate::domain::element::parse_element("Renamed Name", &renamed_content).unwrap();
        assert_eq!(renamed.frontmatter.title.as_deref(), Some("Old Name"));
        assert!(renamed.body.contains("![[Renamed Name (image 1).jpg]]"));

        let (_, ref_content) =
            files::read_element_file(&vault, &vault.element_path("Reference Note")).unwrap();
        let ref_element = crate::domain::element::parse_element("Reference Note", &ref_content).unwrap();
        assert!(ref_element.body.contains("[[Renamed Name#^anchor]]"));

        let (_, related_content) =
            files::read_element_file(&vault, &vault.element_path("Related Image")).unwrap();
        let related_element =
            crate::domain::element::parse_element("Related Image", &related_content).unwrap();
        assert_eq!(
            related_element.frontmatter.related_notes,
            vec!["Renamed Name#^anchor".to_string()]
        );

        assert!(index::get_element(&conn, "Old Name").unwrap().is_none());
        assert!(index::get_element(&conn, "Renamed Name").unwrap().is_some());
    }

    #[test]
    fn rename_element_file_sql_failure_restores_vault_and_index() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();

        let original = article("Old Name", "Intro\n\n![[Old Name (image 1).jpg]]");
        let reference = article("Reference Note", "See [[Old Name#^anchor]].");
        persist_element(&conn, &vault, &original);
        persist_element(&conn, &vault, &reference);
        std::fs::write(vault.root().join("Old Name (image 1).jpg"), b"img").unwrap();

        let old_content = std::fs::read(vault.element_path("Old Name")).unwrap();
        let reference_content = std::fs::read(vault.element_path("Reference Note")).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_element_rename
             BEFORE UPDATE OF slug ON elements
             WHEN OLD.slug = 'Old Name'
             BEGIN
                 SELECT RAISE(FAIL, 'injected rename failure');
             END;",
        )
        .unwrap();

        let error = rename_element_file_inner(
            Some(&state),
            &conn,
            &vault,
            "Old Name",
            "Renamed Name",
        )
        .unwrap_err();

        assert!(matches!(error, RenameElementError::Internal { .. }));
        assert_eq!(
            std::fs::read(vault.element_path("Old Name")).unwrap(),
            old_content
        );
        assert_eq!(
            std::fs::read(vault.element_path("Reference Note")).unwrap(),
            reference_content
        );
        assert!(!vault.element_path("Renamed Name").exists());
        assert!(vault.root().join("Old Name (image 1).jpg").exists());
        assert!(!vault.root().join("Renamed Name (image 1).jpg").exists());
        assert!(index::get_element(&conn, "Old Name").unwrap().is_some());
        assert!(index::get_element(&conn, "Renamed Name").unwrap().is_none());
        assert!(std::fs::read_dir(vault.root()).unwrap().all(|entry| {
            let name = entry.unwrap().file_name();
            let name = name.to_string_lossy();
            !name.contains("mine-rename")
                && !name.contains("mine-delete-backup")
                && !name.contains("mine-tmp")
        }));
    }

    #[test]
    fn rename_element_file_preserves_article_audio_when_filename_only_changes() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let original = article("Old Name", "Plain article body");
        persist_element(&conn, &vault, &original);

        article_audio_storage::ensure_audio_dir(&vault).unwrap();
        std::fs::write(vault.article_audio_asset_path("Old Name", "wav"), b"wav").unwrap();
        article_audio_storage::write_test_state_file(
            &vault,
            "Old Name",
            &prepare_article_speech(&original).unwrap().text_hash,
            "Old Name.wav",
            Some(10),
            7,
            None,
        )
        .unwrap();

        rename_element_file_inner(
            Some(&state),
            &conn,
            &vault,
            "Old Name",
            "Renamed Name",
        )
        .unwrap();

        let (_, renamed_content) =
            files::read_element_file(&vault, &vault.element_path("Renamed Name")).unwrap();
        let renamed = crate::domain::element::parse_element("Renamed Name", &renamed_content).unwrap();
        let prepared = prepare_article_speech(&renamed).unwrap();
        let audio_state =
            article_audio_storage::resolve_state_for_prepared(&vault, "Renamed Name", &prepared)
                .unwrap();
        assert_eq!(
            audio_state.status,
            article_audio_storage::ArticleAudioStatus::Ready
        );
        assert_eq!(
            audio_state.audio_path.as_deref(),
            Some(
                vault
                    .article_audio_asset_path("Renamed Name", "wav")
                    .to_string_lossy()
                    .as_ref()
            )
        );
        assert!(vault
            .article_audio_asset_path("Renamed Name", "wav")
            .exists());
        assert!(vault.article_audio_state_path("Renamed Name").exists());
    }

    #[test]
    fn rename_element_file_leaves_custom_media_filenames_untouched() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();

        let original = image("Old Name", "custom-cover.jpg");
        persist_element(&conn, &vault, &original);
        std::fs::write(vault.root().join("custom-cover.jpg"), b"img").unwrap();

        rename_element_file_inner(
            Some(&state),
            &conn,
            &vault,
            "Old Name",
            "Renamed Name",
        )
        .unwrap();

        let (_, content) =
            files::read_element_file(&vault, &vault.element_path("Renamed Name")).unwrap();
        let renamed = crate::domain::element::parse_element("Renamed Name", &content).unwrap();
        assert_eq!(
            renamed.frontmatter.file.as_deref(),
            Some("custom-cover.jpg")
        );
        assert!(vault.root().join("custom-cover.jpg").exists());
    }

    /// SPEC_THUMBNAILS.md, П9а: a renamed element keeps the pictures the feed
    /// draws. Its text names pictures that are not called by its name, so the
    /// rename changes nothing the plan is made from: until 12.12.2026 the
    /// plan went on naming the files under the old name, the tiles stayed
    /// there, and the element was left `failed / browser_decode_required`
    /// with no picture in the feed.
    #[test]
    fn a_renamed_gallery_keeps_its_pictures_under_its_new_name() {
        use crate::storage::derived_preview::fixtures::{drawn_tiles, picture, preview_state, Colour};
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        picture(&vault.root().join("Media/red.jpg"), Colour::Red);
        picture(&vault.root().join("Media/green.jpg"), Colour::Green);
        write_note(
            &vault,
            "Elements/Gallery — merged",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nText.\n\n![[red.jpg]]\n\n![[green.jpg]]\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        derived_preview::refresh_written_element(&conn, &vault, "Elements/Gallery — merged").unwrap();
        assert_eq!(preview_state(&conn, "Elements/Gallery — merged"), "ready");
        let written = |name: &str| std::fs::metadata(vault.thumbs_dir().join(name)).unwrap().modified().unwrap();
        let before = [
            written("Elements/Gallery — merged.jpg"),
            written("Elements/Gallery — merged.preview-1.jpg"),
            written("Elements/Gallery — merged.preview-2.jpg"),
        ];

        rename_element_file_inner(Some(&state), &conn, &vault, "Elements/Gallery — merged", "Gallery").unwrap();
        let moved = || {
            [
                written("Elements/Gallery.jpg"),
                written("Elements/Gallery.preview-1.jpg"),
                written("Elements/Gallery.preview-2.jpg"),
            ]
        };
        assert_eq!(before, moved(), "the files moved with the element");
        let left: Vec<_> = std::fs::read_dir(vault.thumbs_dir().join("Elements"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains("merged"))
            .collect();
        assert!(left.is_empty(), "nothing stays under the old name: {left:?}");
        let drawn = [("Media/red.jpg".to_string(), Colour::Red), ("Media/green.jpg".to_string(), Colour::Green)];
        assert_eq!(drawn_tiles(&conn, &vault, "Elements/Gallery"), drawn, "the feed draws the element as the command returns");

        // The pass over the space that follows a command of Mine.
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let pass = derived_preview::reconcile_all_previews(&conn, &vault).unwrap();

        assert_eq!(drawn_tiles(&conn, &vault, "Elements/Gallery"), drawn);
        assert_eq!(preview_state(&conn, "Elements/Gallery"), "ready");
        assert_eq!(pass.regenerated, 0, "no picture is made again");
        assert_eq!(before, moved(), "none was written anew");
    }

    #[test]
    fn rename_element_file_rejects_taken_name() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();

        persist_element(&conn, &vault, &article("One", "Body"));
        persist_element(&conn, &vault, &article("Taken", "Other"));

        let err =
            rename_element_file_inner(Some(&state), &conn, &vault, "One", "Taken").unwrap_err();
        assert!(matches!(err, RenameElementError::NameTaken { .. }));
    }

    #[test]
    fn normalize_requested_stem_rejects_path_traversal() {
        let err = normalize_requested_stem("../escape").unwrap_err();
        assert!(matches!(err, RenameElementError::InvalidFilename { .. }));
    }

    #[test]
    fn the_check_answers_as_the_rename_would_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let conn = db::open_memory().unwrap();
        write_note(&vault, "One", "# One\n");
        write_note(&vault, "Taken", "# Taken\n");

        assert!(check_element_rename_inner(&conn, &vault, "One", "Fresh").is_ok());
        assert!(check_element_rename_inner(&conn, &vault, "One", "One").is_ok());
        assert!(matches!(
            check_element_rename_inner(&conn, &vault, "One", "Taken"),
            Err(RenameElementError::NameTaken { .. }),
        ));
        assert!(matches!(
            check_element_rename_inner(&conn, &vault, "One", "a#b"),
            Err(RenameElementError::InvalidFilename { .. }),
        ));
        assert!(vault.element_path("One").exists() && !vault.element_path("Fresh").exists());
    }

    #[test]
    fn a_rename_refuses_names_obsidian_cannot_link_or_the_disk_cannot_hold() {
        for refused in [
            "", "   ", "a:b", "a#b", "a^b", "a|b", "a[b", "a]b", "a\\b", "a\0b",
            "/a", "a/", "a//b", ".hidden", "Folder/.hidden", "./a",
        ] {
            assert!(
                matches!(normalize_requested_stem(refused), Err(RenameElementError::InvalidFilename { .. })),
                "{refused:?} was accepted",
            );
        }
        let too_long = "я".repeat(127);
        assert!(normalize_requested_stem(&too_long).is_err(), "254 bytes and .md fit no file name");
        let longest = "я".repeat(126);
        assert_eq!(normalize_requested_stem(&longest).unwrap(), longest);
        assert_eq!(normalize_requested_stem(" Casa Nogal.md ").unwrap(), "Casa Nogal");
        assert_eq!(normalize_requested_stem("Архив/Башня").unwrap(), "Архив/Башня");
        assert_eq!(normalize_requested_stem("Hello, world (2) & co.").unwrap(), "Hello, world (2) & co.");
    }

    /// Properties Mine does not know, a YAML comment and a blank line: what an
    /// Obsidian user's note carries and a write must not drop.
    const USER_PROPERTIES: &str =
        "aliases:\n  - Alias\n# kept comment\ntags:\n  - personal\n\nrating: 5\n";

    fn write_note(vault: &VaultLayout, slug: &str, text: &str) {
        let path = vault.element_path(slug);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read_note(vault: &VaultLayout, slug: &str) -> String {
        std::fs::read_to_string(vault.element_path(slug)).unwrap()
    }

    #[test]
    fn rename_moves_the_note_unchanged_and_retargets_short_links() {
        let (_root, _derived, vault, conn) = make_vault();
        let foo = format!(
            "---\n{USER_PROPERTIES}saved_at: 2026-04-22T00:00:00Z\n---\n# Foo\n\nText.\n\n\n\nEnd.\n"
        );
        write_note(&vault, "Elements/Foo", &foo);
        let other = format!(
            "---\n{USER_PROPERTIES}Mine Related Notes:\n  - \"[[Foo#^abc]]\"\nsaved_at: 2026-04-22T00:00:00Z\n---\nSee [[Foo]], [[Foo#Part|alias]] and [[Elements/Foo]].\n\n\n\nKeep [[Other]].\n"
        );
        write_note(&vault, "Elements/Other", &other);
        write_note(&vault, "Notes/Plain", "# Plain\n\nLinks [[Foo]].\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_element_file_inner(None, &conn, &vault, "Elements/Foo", "Bar").unwrap();

        assert!(!vault.element_path("Elements/Foo").exists());
        assert_eq!(read_note(&vault, "Elements/Bar"), foo);
        assert_eq!(
            read_note(&vault, "Elements/Other"),
            other
                .replace("[[Foo#^abc]]", "[[Bar#^abc]]")
                .replace("[[Foo]]", "[[Bar]]")
                .replace("[[Foo#Part|alias]]", "[[Bar#Part|alias]]")
                .replace("[[Elements/Foo]]", "[[Bar]]")
        );
        // A plain note gets its link and nothing else: no properties appear.
        assert_eq!(read_note(&vault, "Notes/Plain"), "# Plain\n\nLinks [[Bar]].\n");
        assert!(index::get_element(&conn, "Elements/Bar").unwrap().is_some());
    }

    /// The visible names in a folder, as the disk spells them.
    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| !name.starts_with('.'))
            .collect();
        names.sort();
        names
    }

    /// 06.10.2026: a new name that changes only letter case names the element's
    /// own file where the disk ignores case (the macOS default), so it is not
    /// taken. The disk takes the new spelling, and the links, the element's own
    /// media, the index row, the preview and the watcher follow it as in any
    /// rename. On a disk that tells case apart it is an ordinary rename.
    #[test]
    fn a_case_only_rename_respells_the_element_its_media_and_its_links() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let media = vault.root().join("Media");
        std::fs::create_dir_all(&media).unwrap();
        std::fs::write(media.join("foo.jpg"), b"photo").unwrap();
        let element = "---\nfile: \"[[foo.jpg]]\"\nsaved_at: 2026-04-22T00:00:00Z\n---\nText.\n";
        write_note(&vault, "Elements/foo", element);
        write_note(&vault, "Elements/Other", "See [[foo]] and ![[foo.jpg]].\n");
        write_note(&vault, "Elements/quiet", "# Quiet\n\nNo link to itself.\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let id = index::get_element(&conn, "Elements/foo").unwrap().unwrap().id;
        let thumb = vault.thumb_path("Elements/foo");
        std::fs::create_dir_all(thumb.parent().unwrap()).unwrap();
        std::fs::write(&thumb, b"preview").unwrap();

        assert!(check_element_rename_inner(&conn, &vault, "Elements/foo", "Foo").is_ok());
        let result =
            rename_element_file_inner(Some(&state), &conn, &vault, "Elements/foo", "Foo").unwrap();

        assert_eq!(result.new_slug, "Elements/Foo");
        assert_eq!(names_in(&vault.root().join("Elements")), ["Foo.md", "Other.md", "quiet.md"]);
        assert_eq!(names_in(&media), ["Foo.jpg"]);
        assert_eq!(read_note(&vault, "Elements/Foo"), element.replace("[[foo.jpg]]", "[[Foo.jpg]]"));
        assert_eq!(read_note(&vault, "Elements/Other"), "See [[Foo]] and ![[Foo.jpg]].\n");
        assert_eq!(index::get_element(&conn, "Elements/Foo").unwrap().unwrap().id, id);
        assert!(index::get_element(&conn, "Elements/foo").unwrap().is_none());
        assert_eq!(names_in(thumb.parent().unwrap()), ["Foo.jpg"]);
        for path in [
            vault.element_path("Elements/foo"),
            vault.element_path("Elements/Foo"),
            media.join("foo.jpg"),
            media.join("Foo.jpg"),
        ] {
            assert!(state.is_path_suppressed(&path), "{}", path.display());
        }

        // Only the name is respelled: the element's folder typed in other case
        // is the folder it is in, and its file stays taken there.
        if vault.element_path("elements/Foo").exists() {
            assert!(matches!(
                check_element_rename_inner(&conn, &vault, "Elements/Foo", "elements/Foo"),
                Err(RenameElementError::NameTaken { .. }),
            ));
        }

        // An element whose text stays as it is moves in one step.
        assert!(check_element_rename_inner(&conn, &vault, "Elements/quiet", "Quiet").is_ok());
        rename_element_file_inner(None, &conn, &vault, "Elements/quiet", "Quiet").unwrap();
        assert_eq!(names_in(&vault.root().join("Elements")), ["Foo.md", "Other.md", "Quiet.md"]);
        assert_eq!(read_note(&vault, "Elements/Quiet"), "# Quiet\n\nNo link to itself.\n");
    }

    /// 06.10.2026: a spelling that names another file stays taken, for the
    /// check and the rename alike: a second name of the same file (a hard
    /// link) on any disk, and another element's name in other letter case where
    /// the disk ignores case.
    #[test]
    fn a_name_of_another_file_stays_taken_whatever_its_case() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(&vault, "One", "# One\n");
        write_note(&vault, "Taken", "# Taken\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        std::fs::hard_link(vault.element_path("One"), vault.element_path("Linked")).unwrap();
        let before = names_in(vault.root());

        assert!(matches!(
            check_element_rename_inner(&conn, &vault, "One", "Linked"),
            Err(RenameElementError::NameTaken { .. }),
        ));
        assert!(matches!(
            rename_element_file_inner(None, &conn, &vault, "One", "Linked"),
            Err(RenameElementError::NameTaken { .. }),
        ));
        assert_eq!(names_in(vault.root()), before);

        let case_blind = vault.element_path("TAKEN").exists();
        let check = check_element_rename_inner(&conn, &vault, "One", "TAKEN");
        let renamed = rename_element_file_inner(None, &conn, &vault, "One", "TAKEN");
        if case_blind {
            assert!(matches!(check, Err(RenameElementError::NameTaken { .. })));
            assert!(matches!(renamed, Err(RenameElementError::NameTaken { .. })));
            assert_eq!(names_in(vault.root()), before);
        } else {
            // A disk that tells case apart holds both names.
            assert!(check.is_ok());
            assert_eq!(renamed.unwrap().new_slug, "TAKEN");
        }
    }

    /// Б1.6: in the standard layout an element's media sits in `Media/`, and a
    /// note next to the element links it by a relative Markdown path, plain or
    /// percent-encoded. Renaming the element renames the media, and each link
    /// keeps its prefix and its encoding and still resolves.
    #[test]
    fn renaming_an_element_keeps_relative_markdown_links_to_its_media() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = vault.root().join("Media/Фото.jpg");
        std::fs::create_dir_all(photo.parent().unwrap()).unwrap();
        std::fs::write(&photo, b"photo bytes").unwrap();
        write_note(
            &vault,
            "Elements/Фото",
            "---\nfile: \"[[Фото.jpg]]\"\nsaved_at: 2026-04-22T00:00:00Z\n---\n",
        );
        write_note(&vault, "Elements/Plain", "Look: ![](../Media/Фото.jpg)\n");
        write_note(
            &vault,
            "Elements/Encoded",
            "Look: ![](../Media/%D0%A4%D0%BE%D1%82%D0%BE.jpg)\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_element_file_inner(None, &conn, &vault, "Elements/Фото", "Снимок").unwrap();

        let renamed = vault.root().join("Media/Снимок.jpg");
        assert!(!photo.exists());
        assert_eq!(std::fs::read(&renamed).unwrap(), b"photo bytes");
        assert_eq!(read_note(&vault, "Elements/Plain"), "Look: ![](../Media/Снимок.jpg)\n");
        assert_eq!(
            read_note(&vault, "Elements/Encoded"),
            "Look: ![](../Media/%D0%A1%D0%BD%D0%B8%D0%BC%D0%BE%D0%BA.jpg)\n"
        );
        for slug in ["Elements/Plain", "Elements/Encoded"] {
            // Plain notes: the whole text is the body.
            let reference = iter_inline_media_references(&read_note(&vault, slug)).remove(0);
            assert_eq!(
                media_refs::resolve_inline_media(&vault, slug, &reference),
                Some(renamed.clone()),
                "{slug}"
            );
        }
        let element = read_note(&vault, "Elements/Снимок");
        assert!(element.contains("[[Снимок.jpg]]"), "{element}");
        assert!(!element.contains("Фото"), "{element}");
    }

    #[test]
    fn rename_refuses_when_a_linking_note_was_edited_since_it_was_read() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(&vault, "Foo", "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nFoo\n");
        write_note(&vault, "Other", "See [[Foo]].\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let planned =
            build_planned_element_writes(&conn, &vault, "Foo", "Bar", &[], None).unwrap();
        write_note(&vault, "Other", "Edited in Obsidian: [[Foo]].\n");

        let writes = planned
            .iter()
            .filter(|write| write.original_path == vault.element_path("Other"))
            .map(|write| {
                let patched =
                    apply_element_changes(&write.source, &write.before, &write.element).unwrap();
                SourceFileWrite::replace(
                    write.target_path.clone(),
                    write.source.clone().into_bytes(),
                    patched.into_bytes(),
                )
            })
            .collect::<Vec<_>>();
        let error = StagedSourceMutation::stage(writes).unwrap_err();

        assert!(matches!(
            error,
            crate::storage::source_mutation::SourceMutationError::Changed { .. }
        ));
        assert_eq!(read_note(&vault, "Other"), "Edited in Obsidian: [[Foo]].\n");
    }

    #[test]
    fn merge_retargets_short_links_and_keeps_the_linking_note_text() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(
            &vault,
            "Elements/First",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# First\n\nAlpha.\n",
        );
        write_note(
            &vault,
            "Elements/Second",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Second\n\nBeta.\n",
        );
        let external = format!(
            "---\n{USER_PROPERTIES}saved_at: 2026-04-22T00:00:00Z\n---\nSee [[First]] and [[Elements/Second|the second]].\n\n\n\nEnd.\n"
        );
        write_note(&vault, "Notes/External", &external);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mutation = merge_elements_inner(
            None,
            &conn,
            &vault,
            vec!["Elements/First".to_string(), "Elements/Second".to_string()],
        )
        .unwrap();

        let merged = mutation.result.merged_slug;
        let link = merged.rsplit('/').next().unwrap();
        assert_eq!(
            read_note(&vault, "Notes/External"),
            external
                .replace("[[First]]", &format!("[[{link}]]"))
                .replace("[[Elements/Second|the second]]", &format!("[[{link}|the second]]"))
        );
    }

    /// `![](../Media/фото.jpg)` written the way a Markdown editor writes it.
    const ENCODED_PHOTO_LINK: &str = "![](../Media/%D1%84%D0%BE%D1%82%D0%BE.jpg)";

    #[test]
    fn deleting_an_element_keeps_media_an_unindexed_note_links_percent_encoded() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = vault.root().join("Media/фото.jpg");
        std::fs::create_dir_all(photo.parent().unwrap()).unwrap();
        std::fs::write(&photo, b"photo bytes").unwrap();
        write_note(
            &vault,
            "Elements/Owner",
            "---\nfile: \"[[фото.jpg]]\"\nsaved_at: 2026-04-22T00:00:00Z\n---\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        // Saved a moment ago: on disk, not yet in the index.
        write_note(&vault, "Elements/Note", &format!("Look: {ENCODED_PHOTO_LINK}\n"));

        let plan = build_delete_element_plan(&conn, &vault, "Elements/Owner").unwrap();
        assert!(plan.unused_media.is_empty());
        assert_eq!(plan.shared_media.len(), 1);
        assert_eq!(plan.shared_media[0].referenced_by, vec!["Elements/Note".to_string()]);

        assert!(delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), None).unwrap().removed);

        assert!(!vault.element_path("Elements/Owner").exists());
        assert_eq!(std::fs::read(&photo).unwrap(), b"photo bytes");
    }

    #[test]
    fn media_users_on_disk_reads_references_in_any_encoding() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = vault.root().join("Media/фото.jpg");
        std::fs::create_dir_all(photo.parent().unwrap()).unwrap();
        std::fs::write(&photo, b"photo bytes").unwrap();
        let nfd: String = "фото.jpg".nfd().collect();
        write_note(&vault, "Elements/Encoded", &format!("{ENCODED_PHOTO_LINK}\n"));
        write_note(
            &vault,
            "Elements/Escaped",
            "---\nthumbnail: \"Media/\\u0444\\u043e\\u0442\\u043e.jpg\"\nsaved_at: 2026-04-22T00:00:00Z\n---\n",
        );
        write_note(&vault, "Elements/Decomposed", &format!("![[{nfd}]]\n"));
        write_note(&vault, "Elements/Unrelated", "![](../Media/%D1%84.jpg) and фото elsewhere\n");

        bring_index_up_to_files(&conn, &vault).unwrap();
        let users =
            media_users_on_disk(&conn, &vault, std::slice::from_ref(&photo), &BTreeSet::new()).unwrap();

        assert_eq!(
            users.get(&photo).cloned().unwrap_or_default(),
            BTreeSet::from([
                "Elements/Decomposed".to_string(),
                "Elements/Encoded".to_string(),
                "Elements/Escaped".to_string(),
            ])
        );
    }

    /// Г1.1: a note that links a file in any form Obsidian reads as a link
    /// to it, not only an embed, keeps the file from going with the element
    /// that shows it: whether the index already knows the note or not.
    #[test]
    fn deleting_an_element_keeps_a_file_another_note_only_links() {
        let links = [
            "[[doc.pdf]]",
            "[[doc.pdf|the paper]]",
            "[[doc.pdf#page=2]]",
            "[doc](../Media/doc.pdf)",
            "![a][r]\n\n[r]: ../Media/doc.pdf",
            "[a][r]\n\n  [r]:\n  <../Media/doc.pdf> \"title\"",
        ];
        for indexed in [true, false] {
            for link in links {
                let (_root, _derived, vault, conn) = make_vault();
                let doc = vault.root().join("Media/doc.pdf");
                std::fs::create_dir_all(doc.parent().unwrap()).unwrap();
                std::fs::write(&doc, b"pdf bytes").unwrap();
                write_note(
                    &vault,
                    "Elements/Owner",
                    "---\nfile: \"[[doc.pdf]]\"\nsaved_at: 2026-04-22T00:00:00Z\n---\n",
                );
                let reader = format!("Read {link}\n");
                if indexed {
                    write_note(&vault, "Elements/Reader", &reader);
                }
                crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
                if !indexed {
                    write_note(&vault, "Elements/Reader", &reader);
                }

                let plan = build_delete_element_plan(&conn, &vault, "Elements/Owner").unwrap();
                assert!(plan.unused_media.is_empty(), "{link} (indexed: {indexed})");
                assert_eq!(
                    plan.shared_media
                        .iter()
                        .map(|media| (media.path.as_str(), media.referenced_by.clone()))
                        .collect::<Vec<_>>(),
                    vec![("Media/doc.pdf", vec!["Elements/Reader".to_string()])],
                    "{link} (indexed: {indexed})"
                );
                assert!(delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), None).unwrap().removed);
                assert_eq!(std::fs::read(&doc).unwrap(), b"pdf bytes", "{link} (indexed: {indexed})");
            }
        }
    }

    /// Г1.2: a destination is decoded exactly once. `%23` is part of the
    /// name, not a fragment, and `%2520` names `a%20b.jpg`, never the decoy
    /// `a b.jpg`: the element offers its own files and nothing else.
    #[test]
    fn a_percent_encoded_destination_names_its_own_file() {
        let (_root, _derived, vault, conn) = make_vault();
        for name in ["photo#tag.jpg", "a%20b.jpg", "a b.jpg"] {
            let path = vault.root().join("Media").join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, name.as_bytes()).unwrap();
        }
        let body = "![](../Media/photo%23tag.jpg)\n\n![](../Media/a%2520b.jpg)\n";
        write_note(&vault, "Elements/Lone", body);
        write_note(&vault, "Elements/Owner", body);
        write_note(&vault, "Elements/Reader", &format!("Same pictures:\n\n{body}"));
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        // Owner shares both with Reader; Lone too. Nothing goes, the decoy
        // least of all.
        let plan = build_delete_element_plan(&conn, &vault, "Elements/Owner").unwrap();
        assert!(plan.unused_media.is_empty());
        assert_eq!(
            plan.shared_media.iter().map(|media| media.path.as_str()).collect::<BTreeSet<_>>(),
            BTreeSet::from(["Media/a%20b.jpg", "Media/photo#tag.jpg"])
        );
        assert!(delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), None).unwrap().removed);
        assert!(delete_element_inner(None, &conn, &vault, "Elements/Reader", Some(true), None).unwrap().removed);
        for name in ["photo#tag.jpg", "a%20b.jpg", "a b.jpg"] {
            assert!(vault.root().join("Media").join(name).is_file(), "{name}");
        }

        // The last element that shows them offers exactly its two files.
        let plan = build_delete_element_plan(&conn, &vault, "Elements/Lone").unwrap();
        assert!(plan.shared_media.is_empty());
        assert_eq!(
            plan.unused_media.iter().map(|media| media.path.as_str()).collect::<BTreeSet<_>>(),
            BTreeSet::from(["Media/a%20b.jpg", "Media/photo#tag.jpg"])
        );
        assert!(vault.root().join("Media/a b.jpg").is_file());
    }

    /// Decision of 11.10.2026: the delete window's plan comes from the index
    /// alone. Who uses a file is what the index holds of each note, in every
    /// form a note may name it; a note on disk the index has not seen, or a
    /// note edited since it was indexed, does not change the window's plan.
    #[test]
    fn the_delete_window_plan_comes_from_the_index_alone() {
        let (_root, _derived, vault, conn) = make_vault();
        write_media(&vault, "Media/photo.jpg");
        write_media(&vault, "Media/shared.jpg");
        write_media(&vault, "Media/doc.pdf");
        write_media(&vault, "Media/фото.jpg");
        write_note(
            &vault,
            "Elements/Owner",
            "---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-04-22T00:00:00Z\n---\n![[shared.jpg]]\n\n![[doc.pdf]]\n\n![[фото.jpg]]\n",
        );
        // Each indexed reader names one file in another form: an embed, a
        // plain link, a percent-encoded Markdown path.
        write_note(&vault, "Elements/Embeds", "Same picture: ![[shared.jpg]]\n");
        write_note(&vault, "Notes/Links", "Read [[doc.pdf|the paper]].\n");
        write_note(&vault, "Notes/Encoded", &format!("{ENCODED_PHOTO_LINK}\n"));
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        // After indexing: a new note uses the primary file, and the plain
        // link is edited away. The index has seen neither.
        write_note(&vault, "Elements/Late", "![[photo.jpg]]\n");
        write_note(&vault, "Notes/Links", "No link any more.\n");

        let walks_before = media_refs::link_index_builds();
        let plan = build_delete_element_plan_from_index(&conn, &vault, "Elements/Owner").unwrap();
        assert!(
            media_refs::link_index_builds() - walks_before <= 1,
            "the plan walks the file list at most once"
        );

        assert_eq!(
            plan.unused_media.iter().map(|media| media.path.as_str()).collect::<Vec<_>>(),
            vec!["Media/photo.jpg"]
        );
        assert_eq!(
            plan.shared_media
                .iter()
                .map(|media| (media.path.as_str(), media.referenced_by.clone()))
                .collect::<BTreeSet<_>>(),
            BTreeSet::from([
                ("Media/doc.pdf", vec!["Notes/Links".to_string()]),
                ("Media/shared.jpg", vec!["Elements/Embeds".to_string()]),
                ("Media/фото.jpg", vec!["Notes/Encoded".to_string()]),
            ])
        );
    }

    /// Decision of 11.10.2026: Delete checks the files against the notes on
    /// disk before any goes. A file the window offered, which a note the
    /// index has not seen uses, stays; the outcome names it and the note.
    /// What nothing uses goes.
    #[test]
    fn delete_keeps_a_file_the_stale_index_called_unused_and_names_it() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = write_media(&vault, "Media/photo.jpg");
        let lone = write_media(&vault, "Media/lone.jpg");
        write_note(
            &vault,
            "Elements/Owner",
            "---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-04-22T00:00:00Z\n---\n![[lone.jpg]]\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let window = build_delete_element_plan_from_index(&conn, &vault, "Elements/Owner").unwrap();
        assert_eq!(
            window.unused_media.iter().map(|media| media.path.as_str()).collect::<BTreeSet<_>>(),
            BTreeSet::from(["Media/lone.jpg", "Media/photo.jpg"])
        );
        // Saved while the window was open: on disk, not yet in the index.
        write_note(&vault, "Elements/Late", "![[photo.jpg]]\n");

        let outcome = delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), None).unwrap();

        assert!(outcome.removed);
        assert!(!vault.element_path("Elements/Owner").exists());
        assert_eq!(std::fs::read(&photo).unwrap(), b"Media/photo.jpg");
        assert!(!lone.exists());
        assert_eq!(
            outcome
                .kept_media
                .iter()
                .map(|media| (media.path.as_str(), media.referenced_by.clone()))
                .collect::<Vec<_>>(),
            vec![("Media/photo.jpg", vec!["Elements/Late".to_string()])]
        );
    }

    /// The hidden entries of `folder`: what a delete must never leave.
    fn hidden_entries(folder: &Path) -> Vec<String> {
        std::fs::read_dir(folder)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .filter(|name| name.starts_with('.'))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// SPEC_DEEP_AUDIT.md, Е1.12 (decision of 13.10.2026): the deletion takes
    /// exactly the files the window showed. A file the window said stays,
    /// which the other note let go while the window was open, stays where it
    /// is; the element and the offered file go, and nothing is refused.
    #[test]
    fn delete_takes_what_the_window_showed_and_leaves_a_file_freed_meanwhile() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = write_media(&vault, "Media/photo.jpg");
        let lone = write_media(&vault, "Media/lone.jpg");
        write_note(&vault, "Elements/Owner", "![[photo.jpg]]\n\n![[lone.jpg]]\n");
        write_note(&vault, "Elements/Other", "![[photo.jpg]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let window = build_delete_element_plan_from_index(&conn, &vault, "Elements/Owner").unwrap();
        assert_eq!(media_paths(&window.unused_media), vec![("Media/lone.jpg", Vec::new())]);
        assert_eq!(
            media_paths(&window.shared_media),
            vec![("Media/photo.jpg", vec!["Elements/Other".to_string()])]
        );
        // The other note lets the photo go while the window is open.
        write_note(&vault, "Elements/Other", "No pictures now.\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let offered: Vec<String> = window.unused_media.iter().map(|media| media.path.clone()).collect();
        let outcome =
            delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), Some(&offered)).unwrap();

        assert!(outcome.removed);
        assert!(!vault.element_path("Elements/Owner").exists());
        assert!(!lone.exists());
        assert_eq!(std::fs::read(&photo).unwrap(), b"Media/photo.jpg");
        assert!(outcome.kept_media.is_empty(), "{:?}", media_paths(&outcome.kept_media));
    }

    /// Е1.12: a file the window offered, which another element took up while
    /// the window was open, stays; the outcome names it and that element, and
    /// the window says so with `Media kept`. The rest of what it showed goes.
    #[test]
    fn delete_keeps_an_offered_file_another_element_took_up_and_names_it() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = write_media(&vault, "Media/photo.jpg");
        let lone = write_media(&vault, "Media/lone.jpg");
        write_note(&vault, "Elements/Owner", "![[photo.jpg]]\n\n![[lone.jpg]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let window = build_delete_element_plan_from_index(&conn, &vault, "Elements/Owner").unwrap();
        assert_eq!(
            window.unused_media.iter().map(|media| media.path.as_str()).collect::<BTreeSet<_>>(),
            BTreeSet::from(["Media/lone.jpg", "Media/photo.jpg"])
        );
        write_note(&vault, "Elements/Late", "![[photo.jpg]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let offered: Vec<String> = window.unused_media.iter().map(|media| media.path.clone()).collect();
        let outcome =
            delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), Some(&offered)).unwrap();

        assert!(!vault.element_path("Elements/Owner").exists());
        assert!(!lone.exists());
        assert_eq!(std::fs::read(&photo).unwrap(), b"Media/photo.jpg");
        assert_eq!(
            media_paths(&outcome.kept_media),
            vec![("Media/photo.jpg", vec!["Elements/Late".to_string()])]
        );
    }

    /// Е1.12 for a selection: the group deletion takes the elements and the
    /// files its window showed, and a file freed while the window was open
    /// stays.
    #[test]
    fn group_delete_takes_what_the_window_showed_and_leaves_a_file_freed_meanwhile() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = write_media(&vault, "Media/photo.jpg");
        let lone = write_media(&vault, "Media/lone.jpg");
        write_note(&vault, "Elements/One", "![[photo.jpg]]\n\n![[lone.jpg]]\n");
        write_note(&vault, "Elements/Two", "![[lone.jpg]]\n");
        write_note(&vault, "Elements/Other", "![[photo.jpg]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let window = group_window_plan(&conn, &vault, &["Elements/One", "Elements/Two"]);
        assert_eq!(
            window.unused_media.iter().map(|media| media.path.as_str()).collect::<Vec<_>>(),
            vec!["Media/lone.jpg"]
        );
        write_note(&vault, "Elements/Other", "No pictures now.\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let offered: Vec<String> = window.unused_media.iter().map(|media| media.path.clone()).collect();
        let outcome = delete_elements_inner(
            None,
            &conn,
            &vault,
            vec!["Elements/One".into(), "Elements/Two".into()],
            true,
            Some(&offered),
        )
        .unwrap();

        assert_eq!(outcome.removed, 2);
        assert!(!vault.element_path("Elements/One").exists());
        assert!(!vault.element_path("Elements/Two").exists());
        assert!(!lone.exists());
        assert_eq!(std::fs::read(&photo).unwrap(), b"Media/photo.jpg");
        assert!(outcome.kept_media.is_empty(), "{:?}", media_paths(&outcome.kept_media));
    }

    /// Е1.12 for a selection: an offered file an element outside the selection
    /// took up while the window was open stays and is named.
    #[test]
    fn group_delete_keeps_an_offered_file_another_element_took_up_and_names_it() {
        let (_root, _derived, vault, conn) = make_vault();
        let photo = write_media(&vault, "Media/photo.jpg");
        write_note(&vault, "Elements/One", "![[photo.jpg]]\n");
        write_note(&vault, "Elements/Two", "![[photo.jpg]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let window = group_window_plan(&conn, &vault, &["Elements/One", "Elements/Two"]);
        write_note(&vault, "Elements/Late", "![[photo.jpg]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let offered: Vec<String> = window.unused_media.iter().map(|media| media.path.clone()).collect();
        let outcome = delete_elements_inner(
            None,
            &conn,
            &vault,
            vec!["Elements/One".into(), "Elements/Two".into()],
            true,
            Some(&offered),
        )
        .unwrap();

        assert_eq!(outcome.removed, 2);
        assert_eq!(std::fs::read(&photo).unwrap(), b"Media/photo.jpg");
        assert_eq!(
            media_paths(&outcome.kept_media),
            vec![("Media/photo.jpg", vec!["Elements/Late".to_string()])]
        );
    }

    /// SPEC_DEEP_AUDIT.md, Е1.11: deleting an element with its media while the
    /// Trash already holds files of the same names, the way the collection
    /// page failed. The test Trash takes any second name of a file, as the
    /// iCloud Trash did; the element and its media go to the Trash, and nothing
    /// hidden is left beside them.
    #[test]
    fn deleting_an_element_whose_names_the_trash_holds_sends_it_and_its_media_there() {
        let (_root, _derived, vault, conn) = make_vault();
        for round in ["first", "second"] {
            let photo = write_media(&vault, "Media/photo.jpg");
            write_note(&vault, "Elements/Owner", "![[photo.jpg]]\n");
            crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
            let window = build_delete_element_plan_from_index(&conn, &vault, "Elements/Owner").unwrap();
            let offered: Vec<String> =
                window.unused_media.iter().map(|media| media.path.clone()).collect();

            let outcome =
                delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), Some(&offered))
                    .unwrap();

            assert!(outcome.removed, "{round}");
            assert!(!vault.element_path("Elements/Owner").exists(), "{round}");
            assert!(!photo.exists(), "{round}");
            assert!(hidden_entries(&vault.root().join("Elements")).is_empty(), "{round}");
            assert!(hidden_entries(&vault.root().join("Media")).is_empty(), "{round}");
        }
    }

    /// Е1.11 for a merge: its sources go to the Trash through the checked
    /// delete; none of them is left hidden beside the merged element.
    #[test]
    fn merging_elements_sends_the_sources_to_the_trash_and_leaves_nothing_hidden() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(&vault, "Elements/A", "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# A\n\nAlpha.\n");
        write_note(&vault, "Elements/B", "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# B\n\nBeta.\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mutation = merge_elements_inner(
            None,
            &conn,
            &vault,
            vec!["Elements/A".to_string(), "Elements/B".to_string()],
        )
        .unwrap();

        assert!(!vault.element_path("Elements/A").exists());
        assert!(!vault.element_path("Elements/B").exists());
        assert!(vault.element_path(&mutation.result.merged_slug).exists());
        assert!(hidden_entries(&vault.root().join("Elements")).is_empty(), "{:?}", hidden_entries(&vault.root().join("Elements")));
    }

    /// SPEC_DEEP_AUDIT.md, Е1.8 (SPEC_ELEMENT_MERGE.md, «New Frontmatter»): the
    /// merged element keeps the cover, the provenance and the user's own
    /// properties of its sources.
    #[test]
    fn merge_keeps_thumbnails_source_media_and_the_users_properties() {
        let (_root, _derived, vault, conn) = make_vault();
        write_media(&vault, "Media/first-cover.jpg");
        write_media(&vault, "Media/second-cover.jpg");
        write_media(&vault, "Media/photo.jpg");
        write_note(
            &vault,
            "Elements/First",
            "---\nthumbnail: \"[[first-cover.jpg]]\"\nMine Source Media: photo.jpg\naliases:\n  - Alpha\ntags:\n  - design\nrating: 5\nsaved_at: 2026-04-22T00:00:00Z\n---\nAlpha text.\n",
        );
        write_note(
            &vault,
            "Elements/Second",
            "---\nthumbnail: \"[[second-cover.jpg]]\"\naliases: [Beta]\ntags: [design, print]\nrating: 3\nstatus: draft\nsaved_at: 2026-04-22T00:00:00Z\n---\nBeta text.\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mutation = merge_elements_inner(
            None,
            &conn,
            &vault,
            vec!["Elements/First".to_string(), "Elements/Second".to_string()],
        )
        .unwrap();

        let written = read_note(&vault, &mutation.result.merged_slug);
        let read = parse_markdown_document(
            &mutation.result.merged_slug,
            &written,
            DateTime::new("2026-01-01T00:00:00Z").unwrap(),
        )
        .unwrap();
        assert_eq!(read.origin, "partial_frontmatter", "{written}");
        assert_eq!(read.element.frontmatter.thumbnail.as_deref(), Some("[[first-cover.jpg]]"), "{written}");
        assert_eq!(read.element.frontmatter.source_media.as_deref(), Some("photo.jpg"), "{written}");
        assert!(read.element.body.contains("![[second-cover.jpg]]"), "{written}");
        let fenced = written.split("---\n").nth(1).unwrap();
        let properties: serde_yaml::Value = serde_yaml::from_str(fenced).unwrap();
        assert_eq!(properties["aliases"], serde_yaml::from_str::<serde_yaml::Value>("[Alpha, Beta]").unwrap());
        assert_eq!(properties["tags"], serde_yaml::from_str::<serde_yaml::Value>("[design, print]").unwrap());
        assert_eq!(properties["rating"], serde_yaml::Value::from(5));
        assert_eq!(properties["status"], serde_yaml::Value::from("draft"));
    }

    #[test]
    fn merge_refuses_when_a_source_was_edited_after_it_was_read() {
        let (_root, _derived, vault, conn) = make_vault();
        let first = "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# First\n\nAlpha.\n";
        let second = "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Second\n\nBeta.\n";
        write_note(&vault, "Elements/First", first);
        write_note(&vault, "Elements/Second", second);
        write_note(&vault, "Notes/External", "See [[First]].\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let plan = plan_merge_elements(
            &conn,
            &vault,
            vec!["Elements/First".to_string(), "Elements/Second".to_string()],
            &mut MergeTiming::default(),
        )
        .unwrap();
        let merged_slug = plan.merged_element.slug.clone();
        // Obsidian appends to a source after the merge read it.
        let edited = format!("{second}\nWritten in Obsidian meanwhile.\n");
        std::fs::OpenOptions::new()
            .append(true)
            .open(vault.element_path("Elements/Second"))
            .and_then(|mut file| {
                std::io::Write::write_all(&mut file, b"\nWritten in Obsidian meanwhile.\n")
            })
            .unwrap();

        let error = apply_merge_plan(None, &conn, &vault, plan, MergeTiming::default()).unwrap_err();

        assert!(matches!(error, MergeElementsError::SourceChanged { .. }), "{error}");
        assert_eq!(read_note(&vault, "Elements/Second"), edited);
        assert_eq!(read_note(&vault, "Elements/First"), first);
        assert_eq!(read_note(&vault, "Notes/External"), "See [[First]].\n");
        assert!(!vault.element_path(&merged_slug).exists());
        assert!(index::get_element(&conn, &merged_slug).unwrap().is_none());
        assert!(index::get_element(&conn, "Elements/Second").unwrap().is_some());
    }

    /// Б1.7: the outside edit that made a merge refuse reaches the index at
    /// once, without a watcher event, and the watcher is not held off the
    /// notes any longer.
    #[test]
    fn a_refused_merge_leaves_the_outside_edit_in_the_index() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(
            &vault,
            "Elements/First",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# First\n\nAlpha.\n",
        );
        write_note(
            &vault,
            "Elements/Second",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Second\n\nBeta.\n",
        );
        write_note(&vault, "Notes/External", "See [[First]].\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let state = AppState::new();
        let plan = plan_merge_elements(
            &conn,
            &vault,
            vec!["Elements/First".to_string(), "Elements/Second".to_string()],
            &mut MergeTiming::default(),
        )
        .unwrap();
        std::fs::OpenOptions::new()
            .append(true)
            .open(vault.element_path("Elements/Second"))
            .and_then(|mut file| {
                std::io::Write::write_all(&mut file, b"\nWritten in Obsidian meanwhile.\n")
            })
            .unwrap();

        let error = apply_merge_plan(Some(&state), &conn, &vault, plan, MergeTiming::default()).unwrap_err();

        assert!(matches!(error, MergeElementsError::SourceChanged { .. }), "{error}");
        let indexed = index::get_element(&conn, "Elements/Second").unwrap().unwrap();
        assert!(indexed.body.contains("Written in Obsidian meanwhile."), "{}", indexed.body);
        for slug in ["Elements/First", "Elements/Second", "Notes/External"] {
            assert!(!state.is_path_suppressed(&vault.element_path(slug)), "{slug}");
        }
        assert!(index::get_element(&conn, "Elements/First").unwrap().is_some());
    }

    #[test]
    fn detaching_media_keeps_user_properties_and_blank_lines() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let element = format!(
            "---\n{USER_PROPERTIES}saved_at: 2026-04-22T00:00:00Z\n---\nIntro\n\n![[photo.png]]\n\nOutro\n\n\n\nEnd\n"
        );
        write_note(&vault, "Element", &element);
        std::fs::write(vault.root().join("photo.png"), b"image-bytes").unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        remove_media_asset_from_element_inner(
            &state,
            &conn,
            &vault,
            "photo.png".to_string(),
            "Element".to_string(),
            "body_embed".to_string(),
            None,
        )
        .unwrap();

        let after = read_note(&vault, "Element");
        let (frontmatter, body) = after.split_at(after.find("---\nIntro").unwrap());
        assert_eq!(
            frontmatter,
            format!("---\n{USER_PROPERTIES}saved_at: 2026-04-22T00:00:00Z\n")
        );
        assert!(!body.contains("photo.png"));
        assert!(body.ends_with("Outro\n\n\n\nEnd\n"), "{body}");
    }

    #[test]
    fn delete_source_video_keeps_a_poster_this_element_embeds_in_its_text() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let mut film = youtube_element("Film", "poster.jpg");
        film.body = "# Film\n\n![[poster.jpg]]\n\nTranscript stays.".to_string();
        persist_element(&conn, &vault, &film);
        std::fs::write(vault.root().join("poster.jpg"), b"poster-bytes").unwrap();

        let result = delete_source_video_inner(&state, &conn, &vault, "Film", "9KDDhAOyv9k").unwrap();

        assert_eq!(result.media_ref, "");
        assert_eq!(
            std::fs::read(vault.root().join("poster.jpg")).unwrap(),
            b"poster-bytes"
        );
        assert!(read_note(&vault, "Film").contains("![[poster.jpg]]"));
    }

    #[test]
    fn delete_source_video_keeps_user_properties() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        let film = format!(
            "---\n{USER_PROPERTIES}url: \"https://www.youtube.com/watch?v=9KDDhAOyv9k\"\nthumbnail: poster.jpg\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Film\n"
        );
        write_note(&vault, "Film", &film);
        std::fs::write(vault.root().join("poster.jpg"), b"poster-bytes").unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        delete_source_video_inner(&state, &conn, &vault, "Film", "9KDDhAOyv9k").unwrap();

        assert_eq!(
            read_note(&vault, "Film"),
            format!("---\n{USER_PROPERTIES}saved_at: 2026-04-22T00:00:00Z\n---\n# Film\n")
        );
    }

    #[test]
    fn delete_plan_keeps_media_a_note_uses_before_the_index_knows_it() {
        let (_root, _derived, vault, conn) = make_vault();
        persist_element(&conn, &vault, &image("Photo", "Photo.png"));
        std::fs::write(vault.root().join("Photo.png"), b"image-bytes").unwrap();
        // Saved a moment ago: on disk, not yet in the index.
        write_note(&vault, "Fresh", "Look: ![[Photo.png]]\n");

        let plan = build_delete_element_plan(&conn, &vault, "Photo").unwrap();

        assert!(plan.unused_media.is_empty());
        assert_eq!(plan.shared_media.len(), 1);
        assert_eq!(plan.shared_media[0].referenced_by, vec!["Fresh".to_string()]);
    }

    /// A space whose derived store is named by its identity, like the app's.
    fn identified_vault(dir: &Path, id: &str) -> (VaultLayout, rusqlite::Connection) {
        let vault = VaultLayout::with_derived_root(dir.join("space"), dir.join("vaults").join(id));
        std::fs::create_dir_all(vault.root().join(".mine")).unwrap();
        std::fs::write(vault.root().join(".mine/vault-id"), id).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        (vault, conn)
    }

    #[test]
    fn a_video_finished_after_switching_spaces_goes_into_its_own_space() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        drop(conn);
        let downloaded = dir.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();

        let result = attach_into_closed_space(&AppState::new(), &vault, "Film", None, "9KDDhAOyv9k", &downloaded).unwrap();

        assert_eq!(result.affected_slugs, vec!["Film".to_string()]);
        assert_eq!(std::fs::read(vault.root().join(&result.media_ref)).unwrap(), b"video-bytes");
        let (_, content) = files::read_element_file(&vault, &vault.element_path("Film")).unwrap();
        let name = Path::new(&result.media_ref).file_name().unwrap().to_str().unwrap().to_string();
        assert!(content.contains(&format!("![[{name}]]")), "{content}");
    }

    #[test]
    fn a_video_for_a_space_that_is_not_there_is_kept_for_its_return() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        drop(conn);
        // Another space took the folder's place.
        std::fs::write(vault.root().join(".mine/vault-id"), "fedcba9876543210fedcba9876543210").unwrap();
        let downloaded = dir.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();

        let result = attach_into_closed_space(&AppState::new(), &vault, "Film", None, "9KDDhAOyv9k", &downloaded).unwrap();

        assert!(result.affected_slugs.is_empty());
        let kept = crate::source_video_download::kept_downloads(&vault);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].slug, "Film");
        let (_, content) = files::read_element_file(&vault, &vault.element_path("Film")).unwrap();
        assert!(!content.contains(".mp4"), "the other space's element is untouched");
    }

    /// Б3.4: space A's folder now holds space B, which is open and has an element
    /// of the same name and clip. A's video stays A's.
    #[test]
    fn a_video_for_a_space_whose_folder_another_open_space_took_is_kept_for_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let (first, _) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        let (second, conn) = identified_vault(dir.path(), "fedcba9876543210fedcba9876543210");
        assert_eq!(first.root(), second.root());
        persist_element(&conn, &second, &youtube_element("Film", "poster.jpg"));
        let element_before = std::fs::read(second.element_path("Film")).unwrap();
        let state = AppState::new();
        state.open_space_for_test("main", crate::commands::state::VaultState {
            conn,
            vault: second.clone(),
        });
        let downloaded = dir.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();

        let published =
            publish_downloaded_source_video(&state, &first, "Film", None, "9KDDhAOyv9k", &downloaded).unwrap();

        assert!(published.open_root.is_none());
        assert!(published.result.affected_slugs.is_empty());
        assert_eq!(std::fs::read(second.element_path("Film")).unwrap(), element_before);
        let kept = crate::source_video_download::kept_downloads(&first);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].slug, "Film");
        assert!(crate::source_video_download::kept_downloads(&second).is_empty());
        assert!(!downloaded.exists());
    }

    /// Г2.2: the open space's disk is disconnected while its download runs.
    /// The session still names the space, but its folder is gone: the element
    /// that cannot be found there is no final answer, and the finished video
    /// is kept for that space with its record instead of being deleted.
    #[test]
    fn a_video_for_the_open_space_whose_folder_went_away_is_kept_for_it() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        let state = AppState::new();
        state.open_space_for_test("main", crate::commands::state::VaultState {
            conn,
            vault: vault.clone(),
        });
        let unmounted = dir.path().join("unmounted");
        std::fs::rename(vault.root(), &unmounted).unwrap();
        let finished = dir.path().join("joined.mp4");
        std::fs::write(&finished, b"video-bytes").unwrap();

        let delivered = crate::source_video_download::deliver_download(
            &vault,
            "Film",
            None,
            "9KDDhAOyv9k",
            &finished,
            |finished| {
                publish_downloaded_source_video(&state, &vault, "Film", None, "9KDDhAOyv9k", finished)
                    .map(|published| published.result)
            },
        );

        let kept = crate::source_video_download::kept_downloads(&vault);
        assert_eq!(kept.len(), 1, "{delivered:?}");
        assert_eq!(kept[0].slug, "Film");
        assert_eq!(
            std::fs::read(vault.derived_root().join("source-videos").join(&kept[0].file)).unwrap(),
            b"video-bytes"
        );
        assert!(!finished.exists());
        let element = std::fs::read_to_string(unmounted.join("Film.md")).unwrap();
        assert!(!element.contains(".mp4"), "{element}");
    }

    /// Г2.2: the folder goes between the choice of the open space and the
    /// look for the element. An element missing from a folder that is not there is
    /// a passing failure: the video is kept, not discarded.
    #[test]
    fn an_element_missing_from_a_folder_that_went_away_does_not_discard_the_video() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        std::fs::rename(vault.root(), dir.path().join("unmounted")).unwrap();
        let finished = dir.path().join("joined.mp4");
        std::fs::write(&finished, b"video-bytes").unwrap();
        let state = AppState::new();

        let outcome =
            attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", None, "9KDDhAOyv9k", &finished);
        assert!(
            !matches!(outcome, Err(MediaAssetActionError::InvalidMediaRef { .. })),
            "{outcome:?}"
        );
        let delivered = crate::source_video_download::deliver_download(
            &vault,
            "Film",
            None,
            "9KDDhAOyv9k",
            &finished,
            |finished| {
                attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", None, "9KDDhAOyv9k", finished)
            },
        );

        assert_eq!(delivered, Ok(crate::source_video_download::Delivered::Kept));
        let kept = crate::source_video_download::kept_downloads(&vault);
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert!(!finished.exists());
    }

    /// Б3.1: a kept video for an element that now links another clip is a final
    /// answer: the video and its record go.
    #[test]
    fn a_kept_video_for_an_element_that_changed_clip_is_discarded() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        let downloaded = dir.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();
        crate::source_video_download::keep_download(&vault, "Film", None, "abcdefghijk", &downloaded).unwrap();
        let kept = crate::source_video_download::kept_downloads(&vault).remove(0);

        let outcome = attach_downloaded_source_video_inner(
            &AppState::new(),
            &conn,
            &vault,
            &kept.slug,
            kept.element,
            &kept.video_id,
            &vault.derived_root().join("source-videos").join(&kept.file),
        );
        crate::source_video_download::settle_kept_download(&vault, &kept, &outcome);

        assert!(matches!(outcome, Err(MediaAssetActionError::InvalidMediaRef { .. })));
        assert!(crate::source_video_download::kept_downloads(&vault).is_empty());
        assert!(!vault.derived_root().join("source-videos").join(&kept.file).exists());
    }

    /// Images a note links in every `CommonMark` form Mine has to read: a
    /// title in quotes, apostrophes or parentheses, a destination in angle
    /// brackets, parentheses in the file name.
    const TITLED_IMAGES: [&str; 5] = ["p.jpg", "p q.jpg", "Foo (image 1).jpg", "s.jpg", "r.jpg"];
    const TITLED_IMAGE_LINKS: &str = "![x](../Media/p.jpg \"t\")\n\
         ![x](<../Media/p q.jpg>)\n\
         ![x](../Media/Foo (image 1).jpg)\n\
         ![x](../Media/s.jpg 't')\n\
         ![x](../Media/r.jpg (t))\n";

    fn write_media(vault: &VaultLayout, relative: &str) -> PathBuf {
        let path = vault.root().join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, relative.as_bytes()).unwrap();
        path
    }

    /// В1.1: deleting an element with its unused media keeps every image another
    /// note links, whatever `CommonMark` form the link takes.
    #[test]
    fn deleting_an_element_keeps_images_linked_with_titles_angle_brackets_and_parentheses() {
        let (_root, _derived, vault, conn) = make_vault();
        for name in TITLED_IMAGES {
            write_media(&vault, &format!("Media/{name}"));
        }
        let owner_body: String = TITLED_IMAGES.iter().map(|name| ["![[", name, "]]\n"].concat()).collect();
        write_note(
            &vault,
            "Elements/Owner",
            &format!("---\nsaved_at: 2026-04-22T00:00:00Z\n---\n{owner_body}"),
        );
        write_note(&vault, "Elements/Note", TITLED_IMAGE_LINKS);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let plan = build_delete_element_plan(&conn, &vault, "Elements/Owner").unwrap();
        assert!(plan.unused_media.is_empty(), "{:?}", plan.unused_media);
        assert_eq!(plan.shared_media.len(), TITLED_IMAGES.len());
        assert!(delete_element_inner(None, &conn, &vault, "Elements/Owner", Some(true), None).unwrap().removed);

        for name in TITLED_IMAGES {
            let relative = format!("Media/{name}");
            assert_eq!(std::fs::read(vault.root().join(&relative)).unwrap(), relative.as_bytes());
        }
    }

    /// В1.1: renaming an image rewrites only the file name inside each
    /// Markdown destination; the title and the angle brackets stay.
    #[test]
    fn renaming_media_keeps_the_title_and_angle_brackets_of_markdown_images() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        for name in ["p.jpg", "a b.jpg", "Foo (image 1).jpg"] {
            write_media(&vault, &format!("Media/{name}"));
        }
        write_note(
            &vault,
            "Elements/Note",
            "![x](../Media/p.jpg \"t\") ![y](<../Media/a b.jpg> 't') ![z](../Media/Foo (image 1).jpg (t))\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        for (media, stem) in [("Media/p.jpg", "new"), ("Media/a b.jpg", "c d"), ("Media/Foo (image 1).jpg", "Bar (image 1)")] {
            rename_media_asset_inner(&state, &conn, &vault, media.to_string(), stem.to_string()).unwrap();
        }

        assert_eq!(
            read_note(&vault, "Elements/Note"),
            "![x](../Media/new.jpg \"t\") ![y](<../Media/c d.jpg> 't') ![z](../Media/Bar%20%28image%201%29.jpg (t))\n"
        );
    }

    /// В1.2: an editor saves a note being merged by replacing its file (a new
    /// inode) after the merge compared the note and before it went to the
    /// Trash. The merge refuses: the saved version stays in place, out of the
    /// Trash, and no merged element appears.
    #[test]
    fn merge_refuses_an_atomic_save_between_the_check_and_the_trash() {
        let (_root, _derived, vault, conn) = make_vault();
        let first = "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# First\n\nAlpha.\n";
        let second = "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Second\n\nBeta.\n";
        write_note(&vault, "Elements/First", first);
        write_note(&vault, "Elements/Second", second);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let saved = format!("{first}\nSaved by an editor.\n");
        let saved_by_editor = saved.clone();
        crate::storage::source_mutation::hooks::before_next_checked_trash(move |path| {
            let staged = path.with_file_name("editor-save.tmp");
            std::fs::write(&staged, saved_by_editor).unwrap();
            std::fs::rename(&staged, path).unwrap();
        });

        let error = merge_elements_inner(
            None,
            &conn,
            &vault,
            vec!["Elements/First".to_string(), "Elements/Second".to_string()],
        )
        .unwrap_err();

        assert!(matches!(error, MergeElementsError::SourceChanged { .. }), "{error}");
        assert_eq!(read_note(&vault, "Elements/First"), saved);
        assert_eq!(read_note(&vault, "Elements/Second"), second);
        let notes: Vec<PathBuf> = files::scan_md_files(&vault).unwrap();
        assert_eq!(
            notes,
            vec![vault.element_path("Elements/First"), vault.element_path("Elements/Second")]
        );
    }

    /// В1.3: an element moved into a folder of another depth keeps its own
    /// relative Markdown links and a relative property working, and Markdown
    /// links to it from other notes follow it in the form each note wrote.
    #[test]
    fn moving_an_element_into_another_folder_keeps_markdown_links_resolving() {
        let (_root, _derived, vault, conn) = make_vault();
        write_media(&vault, "Media/a.jpg");
        write_media(&vault, "Media/t.jpg");
        write_note(
            &vault,
            "Foo",
            "---\nthumbnail: ./Media/t.jpg\nsaved_at: 2026-04-22T00:00:00Z\n---\n![](Media/a.jpg)\n\nSee [n](Other.md \"the other\").\n",
        );
        write_note(
            &vault,
            "Other",
            "Back to [f](Foo.md), [short](Foo) and [part](Foo.md#Heading).\n",
        );
        write_note(&vault, "Deep/Linker", "Up to [f](../Foo.md).\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_element_file_inner(None, &conn, &vault, "Foo", "Archive/Foo").unwrap();

        assert!(!vault.element_path("Foo").exists());
        assert_eq!(
            read_note(&vault, "Archive/Foo"),
            "---\nthumbnail: ../Media/t.jpg\nsaved_at: 2026-04-22T00:00:00Z\n---\n![](../Media/a.jpg)\n\nSee [n](../Other.md \"the other\").\n"
        );
        assert_eq!(
            read_note(&vault, "Other"),
            "Back to [f](Archive/Foo.md), [short](Archive/Foo) and [part](Archive/Foo.md#Heading).\n"
        );
        assert_eq!(read_note(&vault, "Deep/Linker"), "Up to [f](../Archive/Foo.md).\n");
        let index = mine_core::links::LinkIndex::new(files::scan_vault_file_paths(&vault).unwrap());
        for (note, destination, target) in [
            ("Archive/Foo.md", "../Media/a.jpg", "Media/a.jpg"),
            ("Archive/Foo.md", "../Media/t.jpg", "Media/t.jpg"),
            ("Archive/Foo.md", "../Other.md", "Other.md"),
            ("Other.md", "Archive/Foo.md", "Archive/Foo.md"),
            ("Other.md", "Archive/Foo", "Archive/Foo.md"),
            ("Deep/Linker.md", "../Archive/Foo.md", "Archive/Foo.md"),
        ] {
            assert_eq!(
                index.resolve(note, destination, mine_core::links::LinkSyntax::Markdown),
                mine_core::links::LinkResolution::Resolved(target.to_string()),
                "{note}: {destination}"
            );
        }
    }

    /// В1.3: a plain rename in place rewrites Markdown links to the element as
    /// well as wikilinks.
    #[test]
    fn renaming_an_element_rewrites_markdown_links_to_it() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(&vault, "Elements/Foo", "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Foo\n");
        write_note(&vault, "Notes/Other", "[f](../Elements/Foo.md) [g](<../Elements/Foo.md> \"t\") [[Foo]]\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_element_file_inner(None, &conn, &vault, "Elements/Foo", "Bar Baz").unwrap();

        assert_eq!(
            read_note(&vault, "Notes/Other"),
            "[f](../Elements/Bar%20Baz.md) [g](<../Elements/Bar Baz.md> \"t\") [[Bar Baz]]\n"
        );
    }

    /// В1.3: merging an element of the elements folder with a note from the space's
    /// root into the elements folder keeps every image of both resolving.
    #[test]
    fn merging_notes_from_different_folders_keeps_their_images_resolving() {
        let (_root, _derived, vault, conn) = make_vault();
        let vault = vault.with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        let x = write_media(&vault, "Media/x.jpg");
        let y = write_media(&vault, "Media/y.jpg");
        write_note(
            &vault,
            "Elements/A",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# A\n\n![](../Media/x.jpg)\n",
        );
        write_note(&vault, "B", "# B\n\n![](Media/y.jpg \"why\")\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mutation =
            merge_elements_inner(None, &conn, &vault, vec!["Elements/A".to_string(), "B".to_string()])
                .unwrap();

        let merged = mutation.result.merged_slug;
        assert!(merged.starts_with("Elements/"), "{merged}");
        let text = read_note(&vault, &merged);
        assert!(text.contains("![](../Media/y.jpg \"why\")"), "{text}");
        let resolved: Vec<Option<PathBuf>> = iter_inline_media_references(&text)
            .iter()
            .map(|reference| media_refs::resolve_inline_media(&vault, &merged, reference))
            .collect();
        assert_eq!(resolved, vec![Some(x), Some(y)], "{text}");
    }

    /// Г1.6: an image inside a link is a reference of its own: moving its
    /// element to another depth and merging its note into another folder write
    /// its path again, and the outer link stays as written.
    #[test]
    fn an_image_inside_a_link_keeps_resolving_after_a_move_and_a_merge() {
        let (_root, _derived, vault, conn) = make_vault();
        let a = write_media(&vault, "Media/a.jpg");
        write_note(
            &vault,
            "Foo",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n[![x](Media/a.jpg)](https://e.com/page)\n",
        );
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_element_file_inner(None, &conn, &vault, "Foo", "Archive/Foo").unwrap();

        let moved = read_note(&vault, "Archive/Foo");
        assert_eq!(
            moved,
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n[![x](../Media/a.jpg)](https://e.com/page)\n"
        );
        let reference = iter_inline_media_references(&moved).remove(0);
        assert_eq!(media_refs::resolve_inline_media(&vault, "Archive/Foo", &reference), Some(a));

        let (_root, _derived, vault, conn) = make_vault();
        let vault = vault.with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        let x = write_media(&vault, "Media/x.jpg");
        let y = write_media(&vault, "Media/y.jpg");
        write_note(
            &vault,
            "Elements/A",
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# A\n\n![](../Media/x.jpg)\n",
        );
        write_note(&vault, "B", "# B\n\n[![y](Media/y.jpg)](https://e.com/y)\n");
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mutation =
            merge_elements_inner(None, &conn, &vault, vec!["Elements/A".to_string(), "B".to_string()])
                .unwrap();

        let merged = mutation.result.merged_slug;
        let text = read_note(&vault, &merged);
        assert!(text.contains("[![y](../Media/y.jpg)](https://e.com/y)"), "{text}");
        let resolved: Vec<Option<PathBuf>> = iter_inline_media_references(&text)
            .iter()
            .map(|reference| media_refs::resolve_inline_media(&vault, &merged, reference))
            .collect();
        assert_eq!(resolved, vec![Some(x), Some(y)], "{text}");
    }

    /// Г1.7: a rename leaves `[[Foo]]` in fenced, inline and indented code
    /// of other notes as written and rewrites the real link.
    #[test]
    fn renaming_an_element_leaves_its_name_in_code_alone() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(&vault, "Elements/Foo", "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Foo\n");
        let other = "See [[Foo]] and [f](../Elements/Foo.md).\n\n```\n[[Foo]] [f](../Elements/Foo.md)\n```\n\n`[[Foo]]`\n\n    [[Foo]] [f](../Elements/Foo.md)\n";
        write_note(&vault, "Notes/Other", other);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_element_file_inner(None, &conn, &vault, "Elements/Foo", "Bar").unwrap();

        assert_eq!(
            read_note(&vault, "Notes/Other"),
            other.replacen("See [[Foo]] and [f](../Elements/Foo.md)", "See [[Bar]] and [f](../Elements/Bar.md)", 1)
        );
    }

    /// Д2.5: a fence right after a list marker is code inside the item: a
    /// rename leaves `[[Foo]]` in it as written and rewrites the real link
    /// after the fence, still inside the item.
    #[test]
    fn renaming_an_element_leaves_its_name_in_a_fence_after_a_list_marker_alone() {
        let (_root, _derived, vault, conn) = make_vault();
        write_note(&vault, "Elements/Foo", "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n# Foo\n");
        let other = "- ```md\n  [[Foo]]\n  ```\n  See [[Foo]].\n";
        write_note(&vault, "Notes/Other", other);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_element_file_inner(None, &conn, &vault, "Elements/Foo", "Bar").unwrap();

        assert_eq!(
            read_note(&vault, "Notes/Other"),
            "- ```md\n  [[Foo]]\n  ```\n  See [[Bar]].\n"
        );
    }

    /// Д2.5: a media rename rewrites the note's references and leaves the
    /// same image written as an example in code byte for byte: in a fence of
    /// its own and in a fence right after a list marker.
    #[test]
    fn renaming_media_leaves_examples_in_code_alone() {
        let (_root, _derived, vault, conn) = make_vault();
        let state = AppState::new();
        write_media(&vault, "photo.jpg");
        let note = "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n![x](photo.jpg)\n\n```\n![x](photo.jpg)\n```\n\n- ```md\n  ![x](photo.jpg)\n  ```\n  ![y](photo.jpg)\n";
        write_note(&vault, "Note", note);
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        rename_media_asset_inner(&state, &conn, &vault, "photo.jpg".to_string(), "renamed".to_string())
            .unwrap();

        assert_eq!(
            read_note(&vault, "Note"),
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n![x](renamed.jpg)\n\n```\n![x](photo.jpg)\n```\n\n- ```md\n  ![x](photo.jpg)\n  ```\n  ![y](renamed.jpg)\n"
        );
        assert!(vault.root().join("renamed.jpg").exists());
    }

    /// Restores a folder's permissions however the test ends, so the
    /// temporary space can be removed.
    struct PermissionsBack(PathBuf, std::fs::Permissions);

    impl Drop for PermissionsBack {
        fn drop(&mut self) {
            let _ = std::fs::set_permissions(&self.0, self.1.clone());
        }
    }

    /// В3.1: while the element's folder cannot be read, recovering a kept video
    /// is a passing failure: the video and its record stay. Once the folder
    /// can be read again, the next recovery attaches the video.
    #[test]
    fn an_unreadable_element_folder_keeps_the_kept_video_for_the_next_recovery() {
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: `geteuid` only reads the credentials of this process.
        if unsafe { libc::geteuid() } == 0 {
            // The superuser reads any folder: there is no denial to observe.
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Elements/Film", "poster.jpg"));
        let downloaded = dir.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();
        crate::source_video_download::keep_download(&vault, "Elements/Film", None, "9KDDhAOyv9k", &downloaded)
            .unwrap();
        let kept = crate::source_video_download::kept_downloads(&vault).remove(0);
        let kept_path = vault.derived_root().join("source-videos").join(&kept.file);
        let elements = vault.root().join("Elements");
        let permissions = std::fs::metadata(&elements).unwrap().permissions();
        let restore = PermissionsBack(elements.clone(), permissions);
        std::fs::set_permissions(&elements, std::fs::Permissions::from_mode(0o000)).unwrap();

        let outcome = attach_downloaded_source_video_inner(
            &AppState::new(),
            &conn,
            &vault,
            &kept.slug,
            kept.element,
            &kept.video_id,
            &kept_path,
        );
        crate::source_video_download::settle_kept_download(&vault, &kept, &outcome);
        drop(restore);

        assert!(outcome.is_err());
        assert!(
            !matches!(outcome, Err(MediaAssetActionError::InvalidMediaRef { .. })),
            "{outcome:?}"
        );
        assert_eq!(crate::source_video_download::kept_downloads(&vault), vec![kept.clone()]);
        assert_eq!(std::fs::read(&kept_path).unwrap(), b"video-bytes");

        let outcome = attach_downloaded_source_video_inner(
            &AppState::new(),
            &conn,
            &vault,
            &kept.slug,
            kept.element,
            &kept.video_id,
            &kept_path,
        );
        crate::source_video_download::settle_kept_download(&vault, &kept, &outcome);

        let attached = outcome.unwrap();
        assert!(crate::source_video_download::kept_downloads(&vault).is_empty());
        assert_eq!(
            std::fs::read(vault.root().join(&attached.media_ref)).unwrap(),
            b"video-bytes"
        );
    }

    /// В3.2: a download finishes while the element is being edited in Obsidian:
    /// attaching it meets the edit and refuses. The video is kept for its
    /// space, with its record, to be attached when the space opens again, and
    /// the edit stays.
    #[test]
    fn a_live_download_that_meets_an_outside_edit_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        let finished = dir.path().join("joined.mp4");
        std::fs::write(&finished, b"video-bytes").unwrap();
        after_next_element_read(|element| {
            let mut text = std::fs::read_to_string(element).unwrap();
            text.push_str("\nEdited in Obsidian.\n");
            std::fs::write(element, text).unwrap();
        });
        let state = AppState::new();

        let delivered = crate::source_video_download::deliver_download(
            &vault,
            "Film",
            None,
            "9KDDhAOyv9k",
            &finished,
            |finished| {
                attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", None, "9KDDhAOyv9k", finished)
            },
        );

        assert_eq!(delivered, Ok(crate::source_video_download::Delivered::Kept));
        let kept = crate::source_video_download::kept_downloads(&vault);
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].slug, "Film");
        assert_eq!(
            std::fs::read(vault.derived_root().join("source-videos").join(&kept[0].file)).unwrap(),
            b"video-bytes"
        );
        let element = read_note(&vault, "Film");
        assert!(element.contains("Edited in Obsidian."), "{element}");
        assert!(!element.contains(".mp4"), "{element}");
    }

    /// В3.2: an element that links another clip by the time its download ends is
    /// a final answer: nothing is kept and nothing reaches the space.
    #[test]
    fn a_live_download_for_an_element_that_changed_clip_is_not_kept() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        let element_before = read_note(&vault, "Film");
        let finished = dir.path().join("joined.mp4");
        std::fs::write(&finished, b"video-bytes").unwrap();
        let state = AppState::new();

        let delivered = crate::source_video_download::deliver_download(
            &vault,
            "Film",
            None,
            "abcdefghijk",
            &finished,
            |finished| {
                attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", None, "abcdefghijk", finished)
            },
        );

        assert!(delivered.is_err());
        assert!(crate::source_video_download::kept_downloads(&vault).is_empty());
        assert_eq!(read_note(&vault, "Film"), element_before);
        assert!(files::scan_vault_file_paths(&vault)
            .unwrap()
            .iter()
            .all(|path| !is_video_file_name(path)));
    }

    /// Е2.3 (Н4): an element renamed or moved outside Mine while its video
    /// downloaded takes the video under its new name; an element found nowhere
    /// keeps the video for the next opening instead of discarding it.
    #[test]
    fn a_download_finds_its_element_renamed_and_keeps_the_video_of_a_lost_one() {
        let dir = tempfile::tempdir().unwrap();
        let (vault, conn) = identified_vault(dir.path(), "0123456789abcdef0123456789abcdef");
        persist_element(&conn, &vault, &youtube_element("Film", "poster.jpg"));
        let key = ElementFileKey::of(&vault.element_path("Film"));
        assert!(key.is_some());
        // Moved in Finder: the index learns the new name, the file keeps its identity.
        std::fs::create_dir_all(vault.root().join("Archive")).unwrap();
        std::fs::rename(vault.element_path("Film"), vault.element_path("Archive/Movie")).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let finished = dir.path().join("joined.mp4");
        std::fs::write(&finished, b"video-bytes").unwrap();
        let state = AppState::new();

        let attached =
            attach_downloaded_source_video_inner(&state, &conn, &vault, "Film", key, "9KDDhAOyv9k", &finished)
                .expect("the moved element takes its video");
        assert_eq!(attached.affected_slugs, vec!["Archive/Movie".to_string()]);
        assert!(read_note(&vault, "Archive/Movie").contains(".mp4"));

        // An element deleted meanwhile: the video is kept, not discarded.
        persist_element(&conn, &vault, &youtube_element("Clip", "poster.jpg"));
        let lost_key = ElementFileKey::of(&vault.element_path("Clip"));
        std::fs::remove_file(vault.element_path("Clip")).unwrap();
        let another = dir.path().join("another.mp4");
        std::fs::write(&another, b"more-bytes").unwrap();
        let delivered = crate::source_video_download::deliver_download(
            &vault,
            "Clip",
            lost_key,
            "9KDDhAOyv9k",
            &another,
            |finished| attach_downloaded_source_video_inner(&state, &conn, &vault, "Clip", lost_key, "9KDDhAOyv9k", finished),
        );
        assert_eq!(delivered, Ok(crate::source_video_download::Delivered::Kept), "nothing is said of a kept video");
        let kept = crate::source_video_download::kept_downloads(&vault);
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].element, lost_key);
        assert_eq!(
            std::fs::read(vault.derived_root().join("source-videos").join(&kept[0].file)).unwrap(),
            b"more-bytes"
        );
    }

    /// В3.3: space A's download ends while space B, open, stands in A's
    /// folder with an identity iCloud has not brought to this Mac, and holds a
    /// element of the same name and clip. An identity that cannot be read proves
    /// nothing: A's video is kept for A and B's element is left alone.
    #[test]
    fn a_video_for_a_folder_whose_identity_is_only_in_icloud_is_kept_for_its_own_space() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("space");
        let first = VaultLayout::with_derived_root(
            root.clone(),
            dir.path().join("vaults").join("0123456789abcdef0123456789abcdef"),
        );
        let second = VaultLayout::with_derived_root(
            root.clone(),
            dir.path().join("vaults").join("fedcba9876543210fedcba9876543210"),
        );
        std::fs::create_dir_all(root.join(".mine")).unwrap();
        // iCloud keeps the name and size of a file it moved off this Mac
        // (`SF_DATALESS`, which only the kernel sets).
        std::fs::File::create(root.join(".mine/vault-id"))
            .unwrap()
            .set_len(32)
            .unwrap();
        crate::storage::cloud_files::test_seam::mark_offloaded(&root.join(".mine/vault-id"));
        assert_eq!(
            crate::space_registry::space_identity(&root),
            crate::space_registry::SpaceIdentity::InCloud
        );
        let conn = db::open_or_create(&second.index_db_path()).unwrap();
        persist_element(&conn, &second, &youtube_element("Film", "poster.jpg"));
        let element_before = std::fs::read(second.element_path("Film")).unwrap();
        let state = AppState::new();
        state.open_space_for_test("main", crate::commands::state::VaultState {
            conn,
            vault: second.clone(),
        });
        let downloaded = dir.path().join("joined.mp4");
        std::fs::write(&downloaded, b"video-bytes").unwrap();

        let published =
            publish_downloaded_source_video(&state, &first, "Film", None, "9KDDhAOyv9k", &downloaded).unwrap();

        assert!(published.open_root.is_none());
        assert!(published.result.affected_slugs.is_empty());
        assert_eq!(std::fs::read(second.element_path("Film")).unwrap(), element_before);
        let kept = crate::source_video_download::kept_downloads(&first);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].slug, "Film");
        assert!(crate::source_video_download::kept_downloads(&second).is_empty());
        assert!(files::scan_vault_file_paths(&second)
            .unwrap()
            .iter()
            .all(|path| !is_video_file_name(path)));
    }
}
