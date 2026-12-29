//! Settings window commands: window lifecycle, known-spaces list management
//! and orphan-media maintenance (SPEC_SETTINGS_WINDOW.md).
//!
//! Orphan = a top-level vault file with a media extension that no element
//! references through any media-accounting path (frontmatter file/thumbnail
//! or inline body links) — the same `MediaResolver` walk the delete plan uses.

use std::collections::BTreeSet;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalSize, Manager, State, WebviewUrl, WebviewWindowBuilder};
use unicode_normalization::UnicodeNormalization;

use crate::commands::elements::{
    bring_index_up_to_files, collect_used_media_for_element, files_canvases_show, media_users_on_disk,
};
use crate::commands::state::{chosen_space, AppState, CommandError, VaultState};
use crate::commands::vault::{
    app_config, canonical_space_path, chosen_folder_error, derived_store_root, load_config,
    update_config,
};
use crate::domain::element::{ElementFile, FrontmatterType, DateTime, Frontmatter};
use crate::domain::vault::VaultLayout;
use crate::menu_panel;
use crate::storage::{files, index, media_refs, preview_plan, thumbnails};
use crate::tabs::native;

const SETTINGS_WINDOW_LABEL: &str = "settings";
/// The window as it opens, in points, and the smallest it gets: the page
/// `General` fits either without a scroll.
const SETTINGS_WINDOW_SIZE: (f64, f64) = (760.0, 560.0);
const SETTINGS_WINDOW_MIN_SIZE: (f64, f64) = (640.0, 500.0);
/// The largest it gets. Across: the navigation, the page's column at its
/// widest (720, `src/settings/SettingsPage.tsx`) and the 16 on either side of
/// it, since past that only the empty sides grow. Down: the proportion the
/// window opens with.
const SETTINGS_WINDOW_MAX_SIZE: (f64, f64) = (928.0, 684.0);
/// The width of the page's navigation, which lies on the material of the
/// menus (SPEC_GLASS_MENUS.md, ГМ11). `src/settings/SettingsNav.tsx` holds the
/// same width, `SettingsPage.test.tsx` the two equal.
const SETTINGS_NAV_WIDTH: f64 = 176.0;
/// Tells the page before its first frame that the material is under it.
const NAV_GLASS_MARK: &str = "document.documentElement.setAttribute('data-nav-glass', '')";
const NAV_GLASS_UNMARK: &str = "document.documentElement.removeAttribute('data-nav-glass')";

#[tauri::command]
pub fn open_settings_window(app: AppHandle, section: Option<String>) -> Result<(), CommandError> {
    if let Some(existing) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        let _ = existing.show();
        let _ = existing.set_focus();
        // Already open: the window itself moves to the asked-for section.
        if let Some(section) = section {
            crate::commands::space_events::emit_to_labels(
                &app,
                [SETTINGS_WINDOW_LABEL],
                "settings-section",
                section,
            );
        }
        return Ok(());
    }

    // A fresh window carries the section in its URL: there is nothing to emit
    // to yet.
    let url = match section.as_deref() {
        Some(section) => format!("settings.html?section={section}"),
        None => "settings.html".to_string(),
    };
    let builder =
        WebviewWindowBuilder::new(&app, SETTINGS_WINDOW_LABEL, WebviewUrl::App(url.into()))
            .title("Settings")
            .inner_size(SETTINGS_WINDOW_SIZE.0, SETTINGS_WINDOW_SIZE.1)
            .min_inner_size(SETTINGS_WINDOW_MIN_SIZE.0, SETTINGS_WINDOW_MIN_SIZE.1)
            .max_inner_size(SETTINGS_WINDOW_MAX_SIZE.0, SETTINGS_WINDOW_MAX_SIZE.1)
            .resizable(true)
            // The full screen is past the largest size, so its button is dim.
            .maximizable(false);

    // The page is drawn from the window's top edge, as in the main window:
    // overlay title bar, hidden native title. The page keeps the traffic
    // lights' 40 points at the top of its sidebar and drags the window there.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .initialization_script(NAV_GLASS_MARK);

    let settings = builder
        .build()
        .map_err(|e| CommandError::Internal(e.to_string()))?;
    if let Err(error) = menu_panel::window::lay_side_glass(&settings, SETTINGS_NAV_WIDTH) {
        log::warn!("the settings window's navigation is solid: {error}");
        let _ = settings.eval(NAV_GLASS_UNMARK);
    }
    // The traffic lights stand where the main window's do (tabs/mod.rs,
    // `furnish_window`): on the centre of the page's first 40 points.
    let window = settings.as_ref().window();
    native::hide_toolbar_in_full_screen(&window);
    native::set_compact_title_bar(&window);
    // The toolbar in the title bar made the window taller than it was asked
    // to be: its size is given again.
    let (width, height) = SETTINGS_WINDOW_SIZE;
    if let Err(error) = window.set_size(LogicalSize::new(width, height)) {
        log::warn!("the settings window keeps the size its title bar gave it: {error}");
    }
    Ok(())
}

// ─── Spaces ─────────────────────────────────────────────────────────────────

fn known_vaults_from_config(cfg: &serde_json::Value) -> Vec<String> {
    let paths: Vec<String> = cfg
        .as_object()
        .map(|cfg| {
            crate::space_registry::records(cfg)
                .into_iter()
                .map(|record| record.path)
                .collect()
        })
        .unwrap_or_default();
    let mut unique = Vec::new();
    for path in paths {
        let canonical = canonical_space_path(&path).unwrap_or(path);
        if !unique.contains(&canonical) {
            unique.push(canonical);
        }
    }
    unique
}

/// `Add Space`: make the folder the person chose a space and list it,
/// without opening it in a tab. The folder gets its folders and its identity
/// here, by the rule every choice of a folder follows
/// (`space_registry::list_chosen_folder`; SPEC_SETTINGS_WINDOW.md, «Spaces»).
/// Until 30.11.2026 the command listed the folder without an identity.
#[tauri::command(async)]
pub fn add_known_vault(app: AppHandle, path: String) -> Result<Vec<String>, CommandError> {
    let picked = path.trim();
    if picked.is_empty() {
        return Err(CommandError::Internal("space path is empty".into()));
    }
    let settings = app_config(&app)
        .ok_or_else(|| CommandError::Internal("app data directory is unavailable".into()))?;
    crate::space_registry::list_chosen_folder(&settings, picked)
        .map_err(|error| chosen_folder_error(Path::new(picked), error))?;
    Ok(known_vaults_from_config(&load_config(&app)))
}

/// Forget a space from the known list; data on disk is never touched (detach
/// semantics). While other spaces exist the active one cannot be forgotten —
/// the UI switches to the next space first, so config never points outside
/// the known list. The sole remaining space may be forgotten: the app keeps
/// running on it, only the list entry disappears.
#[tauri::command]
pub fn forget_known_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<String>, CommandError> {
    // Forgetting is allowed while tabs show the space: they go to the space
    // picker (SPEC_TABS.md, В70).
    let _ = state;
    let vault_id = match load_config(&app) {
        serde_json::Value::Object(cfg) => crate::space_registry::records(&cfg)
            .into_iter()
            .find(|record| crate::space_registry::same_path(&record.path, &path))
            .and_then(|record| record.vault_id),
        _ => None,
    };
    let current = known_vaults_from_config(&load_config(&app));

    // Exactly this record goes; every other setting stays (П28).
    update_config(&app, |cfg| {
        crate::space_registry::forget_record(cfg, &path, false);
    })?;
    let known = detach_known_vault(current, &path);
    if let Some(vault_id) = vault_id {
        crate::tabs::space_forgotten(&app, &vault_id);
        crate::tabs::emit_spaces_in_tabs(&app);
    }

    // Detach is not garbage collection. Backups, pending uploads and indexes
    // still owned by another process must survive removing the registry entry.
    // Reclamation requires a separate ownership-proven operation (P17 / IDX-07).
    Ok(known)
}

fn detach_known_vault(current: Vec<String>, path: &str) -> Vec<String> {
    current
        .into_iter()
        .filter(|existing| existing != path)
        .collect()
}

/// Pure reorder rule: the new order must be exactly the same set of paths the
/// config already knows — nothing added, nothing lost, no duplicates.
fn reordered_known_vaults(
    current: &[String],
    proposed: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    let current_set: BTreeSet<&str> = current.iter().map(String::as_str).collect();
    let proposed_set: BTreeSet<&str> = proposed.iter().map(String::as_str).collect();
    if proposed.len() != current.len() || current_set != proposed_set {
        return Err(CommandError::Internal(
            "reorder must contain exactly the known spaces".into(),
        ));
    }
    Ok(proposed)
}

/// Persist a new order of the known spaces. The config array order is the
/// canonical order everywhere (settings list, main-window switcher).
#[tauri::command]
pub fn reorder_known_vaults(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    let known = reordered_known_vaults(&known_vaults_from_config(&load_config(&app)), paths)?;
    update_config(&app, |cfg| crate::space_registry::reorder(cfg, &known))?;
    Ok(known)
}

// ─── Space stats ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct SpaceStats {
    pub file_count: u64,
    pub markdown_count: u64,
    pub media_count: u64,
    pub total_bytes: u64,
    /// From the space's local derived index; `None` when the space has never
    /// been opened (no vault-id / no index) or the index predates `element_kind`.
    pub element_count: Option<u64>,
}

/// Stat-only scan of the whole space: counts and sizes come from directory
/// metadata, file contents are never read — an iCloud vault with dataless
/// files must not be forced to download anything
/// (SPEC_SETTINGS_WINDOW.md Р-3/Р-8).
///
/// The walk goes into subfolders because a space is no longer flat: with the
/// standard layout every element is under `Elements/` and every media file under
/// `Media/`, so a top-level scan would report a space full of files as empty.
pub(crate) fn scan_space_files(root: &Path) -> Result<SpaceStats, CommandError> {
    let mut stats = SpaceStats {
        file_count: 0,
        markdown_count: 0,
        media_count: 0,
        total_bytes: 0,
        element_count: None,
    };
    // Fails loudly for the root only: an unreadable subfolder degrades its own
    // numbers, an unreadable space is an error worth showing.
    let entries = std::fs::read_dir(root).map_err(|e| CommandError::Internal(e.to_string()))?;
    scan_space_dir(entries, &mut stats, 0);
    Ok(stats)
}

/// Deep enough for any sane arrangement of folders, shallow enough that a
/// symlink loop or a mounted archive cannot hang the settings window.
const SPACE_SCAN_MAX_DEPTH: usize = 8;

fn scan_space_dir(entries: std::fs::ReadDir, stats: &mut SpaceStats, depth: usize) {
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if file_type.is_dir() {
            if depth >= SPACE_SCAN_MAX_DEPTH || files::is_ignored_vault_dir(&path) {
                continue;
            }
            if let Ok(nested) = std::fs::read_dir(&path) {
                scan_space_dir(nested, stats, depth + 1);
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().to_string();
        if file_name.starts_with('.') {
            continue;
        }
        let ext = Path::new(&file_name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        stats.file_count += 1;
        if ext == "md" {
            stats.markdown_count += 1;
        } else if is_media_ext(&ext) {
            stats.media_count += 1;
        }
        stats.total_bytes += entry.metadata().ok().map(|m| m.len()).unwrap_or(0);
    }
}

/// Element count from a space's local index, opened read-only. Channels are
/// excluded (`element_kind != 'channel'` — the same predicate the grid uses).
/// Any failure (missing file, legacy schema) degrades to `None`.
pub(crate) fn read_indexed_element_count(index_db: &Path) -> Option<u64> {
    if !index_db.is_file() {
        return None;
    }
    let conn =
        rusqlite::Connection::open_with_flags(index_db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .ok()?;
    conn.query_row(
        "SELECT count(*) FROM elements WHERE element_kind != 'channel'",
        [],
        |row| row.get::<_, i64>(0),
    )
    .ok()
    .map(|n| u64::try_from(n).unwrap_or(0))
}

/// A path is a valid stats target only when the config already knows it —
/// the webview must not be able to scan arbitrary directories over IPC.
fn is_known_space(cfg: &serde_json::Value, path: &str) -> bool {
    known_vaults_from_config(cfg)
        .iter()
        .any(|known| known == path)
        || cfg.get("vault_path").and_then(|v| v.as_str()) == Some(path)
}

/// Read the space's vault-id without creating one (stats must not mutate a
/// space that was never opened).
fn existing_vault_id(root: &Path) -> Option<String> {
    for metadata_dir in [".mine", ".arena"] {
        let Ok(raw) = std::fs::read_to_string(root.join(metadata_dir).join("vault-id")) else {
            continue;
        };
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

/// A space's folder as the Finder writes it, for a person to read.
#[tauri::command]
pub async fn space_folder(app: AppHandle, path: String) -> Result<String, CommandError> {
    use crate::storage::cloud_files::{finder_name, finder_path};
    let home = app
        .path()
        .home_dir()
        .map_err(|error| CommandError::Internal(format!("home folder: {error}")))?;
    tauri::async_runtime::spawn_blocking(move || finder_path(Path::new(&path), &home, finder_name))
        .await
        .map_err(|error| CommandError::Internal(format!("space_folder task join failed: {error}")))
}

/// Run a space's filesystem scan away from the main thread. Access to a
/// protected or slow directory may wait for macOS consent or disk I/O, but
/// the settings window must remain responsive while that row is pending.
#[tauri::command]
pub async fn space_stats(app: AppHandle, path: String) -> Result<SpaceStats, CommandError> {
    tauri::async_runtime::spawn_blocking(move || space_stats_inner(&app, &path))
        .await
        .map_err(|error| CommandError::Internal(format!("space_stats task join failed: {error}")))?
}

fn space_stats_inner(app: &AppHandle, path: &str) -> Result<SpaceStats, CommandError> {
    let cfg = load_config(app);
    if !is_known_space(&cfg, path) {
        return Err(CommandError::Internal(format!("not a known space: {path}")));
    }

    let root = Path::new(path);
    let mut stats = scan_space_files(root)?;
    stats.element_count = existing_vault_id(root)
        .and_then(|vault_id| derived_store_root(app, &vault_id).ok())
        .and_then(|derived| {
            crate::storage::db::existing_selected_index(&VaultLayout::with_derived_root(
                root.to_path_buf(),
                derived,
            ))
            .ok()
            .flatten()
        })
        .map(|vault| vault.index_db_path())
        .and_then(|index_db| read_indexed_element_count(&index_db));
    Ok(stats)
}

// ─── Orphan media ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct OrphanMedia {
    pub file_name: String,
    pub size_bytes: u64,
    pub modified_secs: u64,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PromoteOrphanResult {
    pub created: Vec<index::IndexedElement>,
    pub skipped: Vec<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DeleteOrphanResult {
    pub deleted: Vec<String>,
    pub skipped: Vec<String>,
}

/// Orphans of one space. Operations on the list name that space, so a list
/// built before the open space changed can never act on another one
/// (SPEC_AUDIT_FIXES.md, Ф4).
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct OrphanMediaList {
    pub vault_id: String,
    pub orphans: Vec<OrphanMedia>,
}

#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
pub struct OrphanMediaBatchRequest {
    /// The space the list was built for.
    pub vault_id: String,
    pub file_names: Vec<String>,
}

/// The identity of the open space: the name of the derived store it was
/// opened with (`vaults/<vault-id>`), never the identity file, whose contents
/// iCloud may have taken away (SPEC_CLOUD_STORAGE.md, Х12). A store inside
/// the space (tools, tests) bears no such name, and the file answers.
fn space_id_of(vault: &VaultLayout) -> Result<String, CommandError> {
    if let Some(id) = vault
        .derived_root()
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| crate::space_registry::is_space_id(name))
    {
        return Ok(id.to_string());
    }
    crate::space_registry::read_space_id(vault.root())
        .ok_or_else(|| CommandError::Internal("the open space has no identity file".into()))
}

/// The files of a batch request, when it was built for the open space.
fn orphan_request_files(
    vault: &VaultLayout,
    request: OrphanMediaBatchRequest,
) -> Result<Vec<String>, CommandError> {
    if space_id_of(vault)? != request.vault_id {
        return Err(CommandError::SpaceChanged);
    }
    Ok(request.file_names)
}

/// Orphan candidates that some note on disk or a canvas uses after all: the
/// index the list came from may lag behind a note saved a moment ago. The
/// index is brought up to the files first and names the notes to read; no
/// other note is read (SPEC_DEEP_AUDIT.md, Н5, Е5.5).
fn used_on_disk(vault: &VaultLayout, file_names: &[String]) -> Result<BTreeSet<String>, CommandError> {
    let paths: Vec<std::path::PathBuf> =
        file_names.iter().map(|name| vault.root().join(name)).collect();
    // The orphan worker reads through a read-only connection; bringing the
    // index up to the files writes it.
    let writer = crate::storage::db::open_or_create(&vault.index_db_path())?;
    bring_index_up_to_files(&writer, vault)?;
    let users = media_users_on_disk(&writer, vault, &paths, &BTreeSet::new())?;
    Ok(file_names
        .iter()
        .zip(&paths)
        .filter(|(_, path)| users.contains_key(*path))
        .map(|(name, _)| name.clone())
        .collect())
}

fn nfc(value: &str) -> String {
    value.nfc().collect()
}

/// One pass over every indexed element and every canvas: the set of media file
/// names any block references (frontmatter file/thumbnail and every link form
/// of the body Obsidian reads, `collect_used_media_for_element`;
/// SPEC_AUDIT_FIXES.md, Г1.1) or any canvas shows (SPEC_DEEP_AUDIT.md, Е5.6).
fn referenced_media_file_names(vs: &VaultState) -> Result<BTreeSet<String>, CommandError> {
    let elements = index::list_elements(&vs.conn).map_err(|e| CommandError::Internal(e.to_string()))?;
    referenced_media_file_names_from_elements(&vs.vault, elements)
}

fn referenced_media_file_names_from_elements(
    vault: &VaultLayout,
    elements: Vec<index::IndexedElement>,
) -> Result<BTreeSet<String>, CommandError> {
    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut referenced: BTreeSet<String> = BTreeSet::new();
    for element in elements {
        for media in collect_used_media_for_element(vault, &element, &mut resolver).values() {
            referenced.insert(nfc(&media.file_name));
        }
    }
    for shown in files_canvases_show(vault)? {
        if let Some(name) = shown.file_name().and_then(|name| name.to_str()) {
            referenced.insert(nfc(name));
        }
    }
    Ok(referenced)
}

fn is_media_ext(ext: &str) -> bool {
    preview_plan::is_image_ext(ext) || preview_plan::is_video_ext(ext)
}

/// Every media file in the space, as a vault-relative path plus its metadata.
///
/// Stat-only, like the space scan: an orphan listing must never pull a file
/// down from iCloud just to say it is unreferenced.
fn collect_media_files(
    root: &Path,
    relative: &Path,
    depth: usize,
) -> std::io::Result<Vec<(String, std::fs::Metadata)>> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(root.join(relative))?.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let child = relative.join(&name);
        if file_type.is_dir() {
            if depth >= SPACE_SCAN_MAX_DEPTH || files::is_ignored_vault_dir(&entry.path()) {
                continue;
            }
            // An unreadable subfolder contributes nothing rather than failing
            // the whole listing.
            if let Ok(nested) = collect_media_files(root, &child, depth + 1) {
                found.extend(nested);
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let ext = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !is_media_ext(&ext) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        found.push((child.to_string_lossy().to_string(), metadata));
    }
    Ok(found)
}

/// Media references are accounted for by file name, wherever the file sits.
fn basename_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

#[cfg(test)]
fn scan_orphans(vs: &VaultState) -> Result<Vec<OrphanMedia>, CommandError> {
    let referenced = referenced_media_file_names(vs)?;
    scan_orphans_with_referenced(&vs.vault, referenced)
}

fn scan_orphans_with_referenced(
    vault: &VaultLayout,
    referenced: BTreeSet<String>,
) -> Result<Vec<OrphanMedia>, CommandError> {
    let mut orphans = Vec::new();
    // Subfolders included: with the standard layout every media file lives
    // under `Media/`, so a root-only scan reported no orphans at all and the
    // whole section quietly stopped working. Names are vault-relative for the
    // same reason — a bare basename cannot address a file in a folder.
    let entries = collect_media_files(vault.root(), Path::new(""), 0)
        .map_err(|e| CommandError::Internal(e.to_string()))?;
    for (file_name, metadata) in entries {
        if referenced.contains(&nfc(basename_of(&file_name))) {
            continue;
        }
        let metadata = Some(metadata);
        orphans.push(OrphanMedia {
            size_bytes: metadata.as_ref().map(|m| m.len()).unwrap_or(0),
            modified_secs: metadata
                .and_then(|m| m.modified().ok())
                .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0),
            file_name,
        });
    }
    orphans.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    Ok(orphans)
}

#[tauri::command]
pub async fn list_orphan_media(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: Option<String>,
) -> Result<OrphanMediaList, CommandError> {
    let vault = chosen_space(&state, vault_id.as_deref())?.layout()?;
    tauri::async_runtime::spawn_blocking(move || {
        let vault_id = space_id_of(&vault)?;
        let elements = super::state::read_owned_projection(&app, &vault, |conn| {
            index::list_elements(conn)
        })?;
        let orphans = scan_orphans_with_referenced(
            &vault,
            referenced_media_file_names_from_elements(&vault, elements)?,
        )?;
        Ok(OrphanMediaList { vault_id, orphans })
    })
    .await
    .map_err(|error| CommandError::Internal(error.to_string()))?
}

/// An independent read connection: filesystem and Finder waits never own the
/// UI's vault-state mutex. The selected vault stays bound to the request.
fn orphan_worker_state(vault: VaultLayout) -> Result<VaultState, CommandError> {
    let conn = crate::storage::db::open_read_only(&vault.index_db_path())
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    Ok(VaultState { conn, vault })
}

/// A safe orphan operand: a vault-relative media path, currently an orphan.
///
/// The operand crosses the IPC boundary and ends in a delete, so it is checked
/// as untrusted input: no absolute paths, no `..`, no hidden segments, nothing
/// that is not media, nothing an element still references.
fn validate_orphan_operand(
    file_name: &str,
    referenced: &BTreeSet<String>,
    vault_root: &Path,
) -> bool {
    if file_name.is_empty() || file_name.contains('\\') {
        return false;
    }
    let candidate = Path::new(file_name);
    if candidate.is_absolute() {
        return false;
    }
    for component in candidate.components() {
        match component {
            std::path::Component::Normal(segment) => {
                if segment.to_string_lossy().starts_with('.') {
                    return false;
                }
            }
            // CurDir, ParentDir, RootDir, Prefix — none of them belong in a
            // path the webview handed us.
            _ => return false,
        }
    }
    let ext = candidate
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !is_media_ext(&ext) {
        return false;
    }
    if referenced.contains(&nfc(basename_of(file_name))) {
        return false;
    }
    vault_root.join(file_name).is_file()
}

fn frontmatter_type_for_ext(ext: &str) -> FrontmatterType {
    if preview_plan::is_image_ext(ext) {
        FrontmatterType::Image
    } else if preview_plan::is_video_ext(ext) {
        FrontmatterType::Video
    } else {
        FrontmatterType::File
    }
}

pub(crate) fn promote_orphan_media_inner(
    vs: &VaultState,
    file_names: Vec<String>,
) -> Result<PromoteOrphanResult, CommandError> {
    // The index first comes up to the files (`used_on_disk`); the names in
    // use are read from it after.
    let used = used_on_disk(&vs.vault, &file_names)?;
    let referenced = referenced_media_file_names(vs)?;
    let write_vault = files::layout_for_new_files(&vs.vault)?;
    let mut created = Vec::new();
    let mut skipped = Vec::new();

    for file_name in file_names {
        if !validate_orphan_operand(&file_name, &referenced, vs.vault.root())
            || used.contains(&file_name)
        {
            skipped.push(file_name);
            continue;
        }

        let ext = Path::new(&file_name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let stem = Path::new(&file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&file_name)
            .trim()
            .to_string();

        // The media file already lives in the vault: the markdown is created
        // next to it without copying anything. Only the .md slug needs the
        // identity collision rules.
        let occupied = files::scan_vault_file_paths(&vs.vault)?
            .into_iter()
            .filter(|path| path != &file_name)
            .collect::<Vec<_>>();
        let slug = match mine_core::save::select_unique_file_stem(&stem, "md", &occupied) {
            Ok(name) => write_vault.new_element_slug(&name),
            Err(error) => {
                log::warn!("promote_orphan_media: slug for '{file_name}' failed: {error}");
                skipped.push(file_name);
                continue;
            }
        };

        let now = crate::commands::state::now_saved_at();
        let saved_at = match DateTime::new(&now) {
            Ok(dt) => dt,
            Err(error) => return Err(CommandError::Internal(error.to_string())),
        };
        // The new element names its file in its text, as an embed: the note
        // is written in the current form (SPEC_NOTE_BODY_CONTENT.md, МТ7.2).
        let element = mine_core::domain::note_format::in_current_form(&ElementFile {
            slug: slug.clone(),
            frontmatter: Frontmatter {
                frontmatter_type: frontmatter_type_for_ext(&ext),
                title: None,
                description: None,
                url: None,
                file: mine_core::links::LinkIndex::new(files::scan_vault_file_paths(&vs.vault)?)
                    .shortest_link(&file_name, false),
                thumbnail: None,
                video_covers: Vec::new(),
                tags: Vec::new(),
                related_notes: Vec::new(),
                source_media: None,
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

        match files::persist_new_element(&vs.conn, &write_vault, &element, None) {
            Ok(indexed) => {
                // Best-effort sidebar thumb for images; video posters are
                // produced by the regular thumbnail sweep.
                if preview_plan::is_image_ext(&ext) {
                    let media_path = vs.vault.root().join(&file_name);
                    let thumb_path = vs.vault.thumb_path(&slug);
                    let _ = thumbnails::generate_thumbnail(
                        &media_path,
                        &thumb_path,
                        thumbnails::DEFAULT_MAX_SIZE,
                    );
                    // SPEC_THUMBNAILS.md, «Уровни миниатюр».
                    thumbnails::generate_thumb_levels(&vs.vault, &slug);
                    let _ = index::sync_thumb_metadata(
                        &vs.conn,
                        &slug,
                        &thumb_path,
                        Some(vs.vault.root()),
                    );
                }
                created.push(indexed);
            }
            Err(error) => {
                log::warn!("promote_orphan_media: persist '{file_name}' failed: {error}");
                skipped.push(file_name);
            }
        }
    }

    Ok(PromoteOrphanResult { created, skipped })
}

/// Turn orphan media of the chosen space into elements (SPEC_TABS.md, В71); the
/// tabs of that space hear of the new elements (В15).
#[tauri::command(async)]
pub fn promote_orphan_media(
    app: AppHandle,
    state: State<'_, AppState>,
    request: OrphanMediaBatchRequest,
) -> Result<PromoteOrphanResult, CommandError> {
    let space = chosen_space(&state, Some(request.vault_id.as_str()))?;
    // SPEC_VAULT_LIFECYCLE.md, П22а.
    space.may_write()?;
    let result = {
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
        let file_names = orphan_request_files(&vs.vault, request)?;
        promote_orphan_media_inner(vs, file_names)?
    };
    super::effects::space_changed_in(&app, &space);
    Ok(result)
}

pub(crate) fn delete_orphan_media_inner(
    vs: &VaultState,
    file_names: Vec<String>,
) -> Result<DeleteOrphanResult, CommandError> {
    delete_orphan_media_with(vs, file_names, files::delete_user_files)
}

fn delete_orphan_media_with(
    vs: &VaultState,
    file_names: Vec<String>,
    trash_batch: impl FnOnce(&[std::path::PathBuf]) -> anyhow::Result<()>,
) -> Result<DeleteOrphanResult, CommandError> {
    let used = used_on_disk(&vs.vault, &file_names)?;
    let referenced = referenced_media_file_names(vs)?;
    let mut deleted = Vec::new();
    let mut skipped = Vec::new();
    let mut paths = Vec::new();
    let mut seen = BTreeSet::new();

    for file_name in file_names {
        if !seen.insert(file_name.clone()) {
            continue;
        }
        if !validate_orphan_operand(&file_name, &referenced, vs.vault.root())
            || used.contains(&file_name)
        {
            skipped.push(file_name);
            continue;
        }
        let path = vs.vault.root().join(&file_name);
        paths.push(path);
        deleted.push(file_name);
    }

    if !paths.is_empty() {
        trash_batch(&paths).map_err(|error| CommandError::Internal(format!(
            "Could not move all selected files to Trash. Remaining files were not permanently deleted: {error}"
        )))?;
    }

    Ok(DeleteOrphanResult { deleted, skipped })
}

/// Delete orphan media of the chosen space (SPEC_TABS.md, В71); the tabs of
/// that space hear of it (В15).
#[tauri::command]
pub async fn delete_orphan_media(
    app: AppHandle,
    state: State<'_, AppState>,
    request: OrphanMediaBatchRequest,
) -> Result<DeleteOrphanResult, CommandError> {
    let space = chosen_space(&state, Some(request.vault_id.as_str()))?;
    // SPEC_VAULT_LIFECYCLE.md, П22а.
    space.may_write()?;
    let vault = space.layout()?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let file_names = orphan_request_files(&vault, request)?;
        let vs = orphan_worker_state(vault)?;
        delete_orphan_media_inner(&vs, file_names)
    })
    .await
    .map_err(|error| CommandError::Internal(error.to_string()))??;
    super::effects::space_changed_in(&app, &space);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::parse_element;
    use crate::storage::db;

    fn make_vault() -> (tempfile::TempDir, tempfile::TempDir, VaultState) {
        let root = tempfile::tempdir().expect("tempdir");
        let derived = tempfile::tempdir().expect("derived tempdir");
        let vault =
            VaultLayout::with_derived_root(root.path().to_path_buf(), derived.path().to_path_buf());
        let conn = db::open_or_create(&vault.index_db_path()).expect("open db");
        (root, derived, VaultState { vault, conn })
    }

    #[test]
    fn reliability_detach_preserves_history_pending_and_live_generations() {
        fn snapshot(root: &Path) -> Vec<(std::path::PathBuf, Option<[u8; 32]>)> {
            fn walk(
                root: &Path,
                relative: &Path,
                entries: &mut Vec<(std::path::PathBuf, Option<[u8; 32]>)>,
            ) {
                for entry in std::fs::read_dir(root.join(relative)).unwrap() {
                    let entry = entry.unwrap();
                    let path = relative.join(entry.file_name());
                    if entry.file_type().unwrap().is_dir() {
                        entries.push((path.clone(), None));
                        walk(root, &path, entries);
                    } else {
                        use sha2::{Digest, Sha256};
                        entries.push((
                            path,
                            Some(Sha256::digest(std::fs::read(entry.path()).unwrap()).into()),
                        ));
                    }
                }
            }
            let mut entries = Vec::new();
            walk(root, Path::new(""), &mut entries);
            entries.sort_by(|left, right| left.0.cmp(&right.0));
            entries
        }
        let (root, derived, vs) = make_vault();
        for (base, path) in [
            (root.path(), ".mine/file-identity.json"),
            (derived.path(), "cli-backups/Element.md"),
            (derived.path(), "pending-uploads/capture/manifest.json"),
            (derived.path(), "indexes/foreign-generation/index.db"),
            (derived.path(), "indexes/foreign-generation/index.db-wal"),
            (derived.path(), "operations/pending.json"),
        ] {
            let path = base.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"retained bytes").unwrap();
        }
        vs.conn
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .unwrap();
        let source_before = snapshot(root.path());
        let derived_before = snapshot(derived.path());
        let requested = root.path().to_string_lossy().into_owned();
        assert_eq!(
            detach_known_vault(vec![requested.clone(), "other".into()], &requested),
            vec!["other"]
        );
        assert_eq!(snapshot(root.path()), source_before);
        assert_eq!(snapshot(derived.path()), derived_before);
        let count: i64 = vs
            .conn
            .query_row("SELECT COUNT(*) FROM elements", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
        assert!(vs.vault.index_db_path().is_file());
    }

    fn write_media(vs: &VaultState, name: &str) {
        std::fs::write(vs.vault.root().join(name), b"fake-bytes").expect("write media");
    }

    fn index_markdown(vs: &VaultState, slug: &str, md: &str) {
        std::fs::write(vs.vault.element_path(slug), md).expect("write element");
        let element = parse_element(slug, md).expect("parse element");
        index::upsert_element(&vs.conn, &element, Some(vs.vault.root())).expect("index element");
    }

    fn write_element_with_media(vs: &VaultState, slug: &str, media: &str) {
        let md = format!("---\ntype: image\nfile: {media}\nsaved_at: 2026-01-01T00:00:00Z\n---\n",);
        index_markdown(vs, slug, &md);
    }

    #[test]
    fn orphan_scan_finds_unreferenced_media_only() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "lonely.jpg");
        write_media(&vs, "used.jpg");
        write_media(&vs, "note.txt");
        write_element_with_media(&vs, "owner", "used.jpg");

        let orphans = scan_orphans(&vs).expect("scan");
        let names: Vec<_> = orphans.iter().map(|o| o.file_name.as_str()).collect();
        assert_eq!(names, vec!["lonely.jpg"]);
    }

    #[test]
    fn inline_wikilink_reference_is_not_an_orphan() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "inline.png");
        let md =
            "---\ntype: article\nsaved_at: 2026-01-01T00:00:00Z\n---\nText ![[inline.png]] more";
        index_markdown(&vs, "note", md);

        let orphans = scan_orphans(&vs).expect("scan");
        assert!(
            orphans.is_empty(),
            "inline-referenced media must not be orphan"
        );
    }

    /// SPEC_NOTE_BODY_CONTENT.md, МТ2.2: the file of an element is no orphan
    /// in either form of its note.
    #[test]
    fn the_media_file_of_an_element_is_no_orphan_in_either_form_of_its_note() {
        let (_root, _derived, vs) = make_vault();
        for name in ["property.jpg", "embedded.jpg", "lonely.jpg"] {
            write_media(&vs, name);
        }
        index_markdown(&vs, "earlier", "---\nfile: \"[[property.jpg]]\"\nsaved_at: 2026-01-01T00:00:00Z\n---\n");
        index_markdown(&vs, "current", "---\nsaved_at: 2026-01-01T00:00:00Z\n---\n![[embedded.jpg]]\n");

        let orphans = scan_orphans(&vs).expect("scan");
        let names: Vec<_> = orphans.iter().map(|o| o.file_name.as_str()).collect();
        assert_eq!(names, vec!["lonely.jpg"]);
    }

    /// МТ11.5: a cover of a video of the text is a file of the element, with
    /// or without the video in its name; the cover a note no longer lists is
    /// an orphan like any file.
    #[test]
    fn the_covers_of_the_videos_of_a_note_are_no_orphans() {
        let (_root, _derived, vs) = make_vault();
        for name in [
            "Article (poster dQw4w9WgXcQ).jpg",
            "Renamed by hand.jpg",
            "Article (poster 9KDDhAOyv9k).jpg",
        ] {
            write_media(&vs, name);
        }
        index_markdown(
            &vs,
            "Article",
            "---\nMine Video Covers:\n  - \"[[Article (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[Renamed by hand.jpg]]\"\nsaved_at: 2026-01-01T00:00:00Z\n---\n# Article\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n",
        );

        let orphans = scan_orphans(&vs).expect("scan");
        let names: Vec<_> = orphans.iter().map(|o| o.file_name.as_str()).collect();
        assert_eq!(names, vec!["Article (poster 9KDDhAOyv9k).jpg"]);
    }

    /// В1.1: an image a note links with a title, in angle brackets or with
    /// parentheses in its name is in use, not an orphan.
    #[test]
    fn markdown_images_with_titles_angle_brackets_and_parentheses_are_not_orphans() {
        let (_root, _derived, vs) = make_vault();
        for name in ["p.jpg", "p q.jpg", "Foo (image 1).jpg", "s.jpg", "r.jpg", "lonely.jpg"] {
            write_media(&vs, name);
        }
        let md = "---\nsaved_at: 2026-01-01T00:00:00Z\n---\n\
                  ![x](p.jpg \"t\") ![x](<p q.jpg>) ![x](Foo (image 1).jpg) ![x](s.jpg 't') ![x](r.jpg (t))\n";
        index_markdown(&vs, "note", md);

        let orphans = scan_orphans(&vs).expect("scan");
        let names: Vec<_> = orphans.iter().map(|orphan| orphan.file_name.as_str()).collect();
        assert_eq!(names, vec!["lonely.jpg"]);
    }

    /// Г1.1, Г1.2: a file a note links in any form Obsidian reads is no
    /// orphan, and a destination decoded once names its own file: the decoy
    /// `a b.jpg` is the orphan, not `a%20b.jpg`. The index and the notes on
    /// disk answer alike.
    #[test]
    fn linked_files_are_not_orphans_and_a_decoy_name_is() {
        let body = "[[wiki.png]] [[alias.png|alias]] [m](../Media/md.png) ![r][ref] [[heading.png#x]]\n\n\
                    [ref]: ../Media/ref.png\n\n\
                    ![](../Media/photo%23tag.jpg) ![](../Media/a%2520b.jpg)\n";
        let names = [
            "wiki.png", "alias.png", "md.png", "ref.png", "heading.png", "photo#tag.jpg",
            "a%20b.jpg", "a b.jpg", "lonely.jpg",
        ];
        for indexed in [true, false] {
            let (root, _derived, vs) = make_vault();
            std::fs::create_dir_all(root.path().join("Media")).unwrap();
            std::fs::create_dir_all(root.path().join("Elements")).unwrap();
            for name in names {
                write_media(&vs, &format!("Media/{name}"));
            }
            if indexed {
                index_markdown(
                    &vs,
                    "Elements/Note",
                    &format!("---\nsaved_at: 2026-01-01T00:00:00Z\n---\n{body}"),
                );
                let orphans = scan_orphans(&vs).expect("scan");
                assert_eq!(
                    orphans.iter().map(|orphan| orphan.file_name.as_str()).collect::<Vec<_>>(),
                    vec!["Media/a b.jpg", "Media/lonely.jpg"]
                );
            } else {
                std::fs::write(vs.vault.element_path("Elements/Note"), body).unwrap();
            }

            let result = delete_orphan_media_with(
                &vs,
                names.iter().map(|name| format!("Media/{name}")).collect(),
                |_| Ok(()),
            )
            .expect("delete");
            assert_eq!(result.deleted, vec!["Media/a b.jpg", "Media/lonely.jpg"], "indexed: {indexed}");
        }
    }

    #[test]
    fn promote_creates_markdown_next_to_media_without_copying() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "photo.jpg");

        let result = promote_orphan_media_inner(&vs, vec!["photo.jpg".into()]).expect("promote");
        assert_eq!(result.created.len(), 1);
        assert!(result.skipped.is_empty());
        let created = &result.created[0];
        assert_eq!(created.slug, "photo");
        assert_eq!(created.media_file.as_deref(), Some("photo.jpg"));
        assert!(vs.vault.element_path("photo").exists());
        // The new note names the file in its text, as an embed, and in no
        // `file` property (SPEC_NOTE_BODY_CONTENT.md, МТ7.2, МТ-Т11).
        let note = std::fs::read_to_string(vs.vault.element_path("photo")).unwrap();
        assert!(!note.contains("\nfile:"), "{note}");
        assert!(note.ends_with("---\n![[photo.jpg]]\n"), "{note}");
        assert_eq!(created.element_kind, crate::domain::element::ElementKind::Media);
        // The media file stayed in place, no duplicate appeared.
        assert!(vs.vault.root().join("photo.jpg").exists());
        let media_like: Vec<_> = std::fs::read_dir(vs.vault.root())
            .unwrap()
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .ends_with(".jpg")
            })
            .collect();
        assert_eq!(media_like.len(), 1);

        // Re-promoting the same file: no longer an orphan → skipped.
        let again =
            promote_orphan_media_inner(&vs, vec!["photo.jpg".into()]).expect("promote again");
        assert!(again.created.is_empty());
        assert_eq!(again.skipped, vec!["photo.jpg".to_string()]);
    }

    #[test]
    fn promote_resolves_md_slug_collision_with_suffix() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "clip.mp4");
        // Occupy the natural slug with an unrelated note.
        std::fs::write(
            vs.vault.element_path("clip"),
            "---\ntype: article\nsaved_at: 2026-01-01T00:00:00Z\n---\nbody",
        )
        .expect("write");

        let result = promote_orphan_media_inner(&vs, vec!["clip.mp4".into()]).expect("promote");
        assert_eq!(result.created.len(), 1);
        let created = &result.created[0];
        assert_ne!(created.slug, "clip");
        assert!(created.slug.starts_with("clip"));
        assert_eq!(created.media_file.as_deref(), Some("clip.mp4"));
        assert_eq!(created.to_domain_element().unwrap().frontmatter.frontmatter_type, FrontmatterType::Video);
    }

    #[test]
    fn orphan_batch_uses_one_trash_request_and_deduplicates() {
        let (_root, _derived, vs) = make_vault();
        let mut names = Vec::new();
        for i in 0..105 {
            let name = format!("image-{i}.jpg");
            write_media(&vs, &name);
            names.push(name);
        }
        names.push(names[0].clone());
        let result = delete_orphan_media_with(&vs, names, |paths| {
            assert_eq!(paths.len(), 105);
            // Simulate Trash without touching the user's Trash or Finder.
            for path in paths {
                std::fs::rename(path, path.with_extension("trashed"))?;
            }
            Ok(())
        })
        .expect("batch");
        assert_eq!(result.deleted.len(), 105);
    }

    #[test]
    fn orphan_trash_failure_preserves_remaining_files() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "first.jpg");
        write_media(&vs, "second.jpg");
        let result = delete_orphan_media_with(
            &vs,
            vec!["first.jpg".into(), "second.jpg".into()],
            |paths| {
                std::fs::rename(&paths[0], paths[0].with_extension("trashed"))?;
                anyhow::bail!("Finder refused second file")
            },
        );
        assert!(result.is_err());
        assert!(vs.vault.root().join("first.trashed").exists());
        assert!(vs.vault.root().join("second.jpg").exists());
    }

    #[test]
    fn waiting_for_trash_does_not_hold_active_vault_lock() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "orphan.jpg");
        let state = AppState::new();
        let vault = vs.vault.clone();
        let main_space = state.open_space_for_test("main", vs);
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let (resume_tx, resume_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let vs = orphan_worker_state(vault).expect("independent connection");
            delete_orphan_media_with(&vs, vec!["orphan.jpg".into()], |_| {
                started_tx.send(()).expect("started");
                resume_rx.recv().expect("resume");
                Ok(())
            })
        });
        started_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("worker running");
        let available = main_space.vault_state.try_lock().is_ok();
        resume_tx.send(()).expect("resume worker");
        worker.join().expect("join").expect("delete result");
        assert!(
            available,
            "UI vault lock must remain available while Trash waits"
        );
    }

    #[test]
    fn delete_orphan_skips_referenced_and_path_traversal() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "keep.jpg");
        write_media(&vs, "gone.jpg");
        write_element_with_media(&vs, "owner", "keep.jpg");

        let result = delete_orphan_media_inner(
            &vs,
            vec!["keep.jpg".into(), "gone.jpg".into(), "../escape.jpg".into()],
        )
        .expect("delete");

        assert_eq!(result.deleted, vec!["gone.jpg".to_string()]);
        assert_eq!(
            result.skipped,
            vec!["keep.jpg".to_string(), "../escape.jpg".to_string()]
        );
        assert!(vs.vault.root().join("keep.jpg").exists());
        assert!(!vs.vault.root().join("gone.jpg").exists());
    }

    #[test]
    fn orphan_scan_reaches_media_folder_and_addresses_it_by_path() {
        let (root, _derived, vs) = make_vault();
        // Standard layout: nothing the user made sits at the root.
        std::fs::create_dir_all(root.path().join("Media")).unwrap();
        std::fs::write(root.path().join("Media").join("loose.jpg"), b"x").unwrap();
        std::fs::write(root.path().join("Media").join("used.jpg"), b"x").unwrap();
        write_element_with_media(&vs, "owner", "used.jpg");

        let orphans = scan_orphans(&vs).expect("scan");
        let names: Vec<_> = orphans.iter().map(|o| o.file_name.as_str()).collect();
        assert_eq!(names, vec!["Media/loose.jpg"]);

        // And that path is a usable operand, not just a label.
        let result =
            delete_orphan_media_inner(&vs, vec!["Media/loose.jpg".into()]).expect("delete");
        assert_eq!(result.deleted, vec!["Media/loose.jpg".to_string()]);
        assert!(!root.path().join("Media").join("loose.jpg").exists());
    }

    #[test]
    fn orphan_operand_rejects_escapes_and_hidden_segments() {
        let (root, _derived, vs) = make_vault();
        std::fs::create_dir_all(root.path().join(".mine")).unwrap();
        std::fs::write(root.path().join(".mine").join("secret.jpg"), b"x").unwrap();
        std::fs::write(root.path().join("plain.jpg"), b"x").unwrap();

        let result = delete_orphan_media_inner(
            &vs,
            vec![
                "Media/../../escape.jpg".into(),
                "/etc/passwd.jpg".into(),
                ".mine/secret.jpg".into(),
                "./plain.jpg".into(),
            ],
        )
        .expect("delete");

        assert!(result.deleted.is_empty());
        assert_eq!(result.skipped.len(), 4);
        assert!(root.path().join(".mine").join("secret.jpg").exists());
        assert!(root.path().join("plain.jpg").exists());
    }

    #[test]
    fn space_scan_counts_files_by_kind_across_folders() {
        let (root, _derived, _vs) = make_vault();
        std::fs::write(root.path().join("note.md"), b"12345").unwrap();
        std::fs::write(root.path().join("misc.txt"), b"12").unwrap();
        std::fs::write(root.path().join(".DS_Store"), b"x").unwrap();
        // The standard layout puts nothing at the root: a scan that stopped
        // there would report a full space as empty.
        std::fs::create_dir(root.path().join("Elements")).unwrap();
        std::fs::write(root.path().join("Elements").join("inner.md"), b"1").unwrap();
        std::fs::create_dir(root.path().join("Media")).unwrap();
        std::fs::write(root.path().join("Media").join("photo.jpg"), b"123").unwrap();
        std::fs::write(root.path().join("Media").join("clip.mp4"), b"1234").unwrap();

        let stats = scan_space_files(root.path()).expect("scan");
        assert_eq!(stats.file_count, 5);
        assert_eq!(stats.markdown_count, 2);
        assert_eq!(stats.media_count, 2);
        assert_eq!(stats.total_bytes, 5 + 2 + 1 + 3 + 4);
        assert_eq!(stats.element_count, None);
    }

    #[test]
    fn space_scan_skips_hidden_and_derived_folders() {
        let (root, _derived, _vs) = make_vault();
        // `.mine` holds the derived index and `node_modules` is somebody
        // else's tree: neither is the user's material.
        for dir in [".mine", "node_modules"] {
            std::fs::create_dir_all(root.path().join(dir)).unwrap();
            std::fs::write(root.path().join(dir).join("inner.md"), b"x").unwrap();
        }
        std::fs::write(root.path().join("real.md"), b"y").unwrap();

        let stats = scan_space_files(root.path()).expect("scan");
        assert_eq!(stats.file_count, 1);
        assert_eq!(stats.markdown_count, 1);
    }

    #[test]
    fn indexed_element_count_excludes_channels_and_degrades_to_none() {
        let (_root, derived, vs) = make_vault();
        index_markdown(
            &vs,
            "first",
            "---\ntype: article\nsaved_at: 2026-01-01T00:00:00Z\n---\nBody",
        );
        index_markdown(
            &vs,
            "second",
            "---\ntype: article\nsaved_at: 2026-01-02T00:00:00Z\n---\nBody",
        );
        index_markdown(
            &vs,
            "collection",
            "---\ntype: channel\nsaved_at: 2026-01-03T00:00:00Z\n---\n",
        );

        let index_db = vs.vault.index_db_path();
        assert_eq!(read_indexed_element_count(&index_db), Some(2));

        // Missing index → None, not an error.
        let missing = derived.path().join("nope").join("index.db");
        assert_eq!(read_indexed_element_count(&missing), None);

        // A non-SQLite file degrades to None as well.
        let garbage = derived.path().join("garbage.db");
        std::fs::write(&garbage, b"not a database").unwrap();
        assert_eq!(read_indexed_element_count(&garbage), None);
    }

    #[test]
    fn reorder_accepts_only_a_permutation_of_known_spaces() {
        let current = vec!["/a".to_string(), "/b".to_string(), "/c".to_string()];

        let ok = reordered_known_vaults(&current, vec!["/c".into(), "/a".into(), "/b".into()])
            .expect("permutation accepted");
        assert_eq!(ok, vec!["/c", "/a", "/b"]);

        // Dropping, adding, or duplicating paths is rejected.
        assert!(reordered_known_vaults(&current, vec!["/a".into(), "/b".into()]).is_err());
        assert!(reordered_known_vaults(
            &current,
            vec!["/a".into(), "/b".into(), "/c".into(), "/d".into()],
        )
        .is_err());
        assert!(
            reordered_known_vaults(&current, vec!["/a".into(), "/a".into(), "/c".into()],).is_err()
        );
    }

    #[test]
    fn space_stats_path_must_be_known_to_config() {
        let cfg = serde_json::json!({
            "vault_path": "/spaces/active",
            "known_vaults": ["/spaces/active", "/spaces/archive"],
        });
        assert!(is_known_space(&cfg, "/spaces/active"));
        assert!(is_known_space(&cfg, "/spaces/archive"));
        assert!(!is_known_space(&cfg, "/spaces/unknown"));
        assert!(!is_known_space(&cfg, "/etc"));

        // Legacy config without known_vaults still allows the active path.
        let legacy = serde_json::json!({ "vault_path": "/spaces/active" });
        assert!(is_known_space(&legacy, "/spaces/active"));
        assert!(!is_known_space(&legacy, "/spaces/other"));
    }

    #[test]
    fn space_stats_command_is_async() {
        fn assert_async_command<F, Fut>(_command: F)
        where
            F: Fn(AppHandle, String) -> Fut,
            Fut: std::future::Future<Output = Result<SpaceStats, CommandError>>,
        {
        }

        assert_async_command(space_stats);
    }

    #[test]
    fn orphan_delete_keeps_media_a_note_uses_before_the_index_knows_it() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "fresh.jpg");
        write_media(&vs, "gone.jpg");
        // Saved a moment ago: on disk, not yet in the index.
        std::fs::write(
            vs.vault.element_path("Fresh note"),
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\nLook: ![[fresh.jpg]]\n",
        )
        .unwrap();

        let result =
            delete_orphan_media_inner(&vs, vec!["fresh.jpg".into(), "gone.jpg".into()])
                .expect("delete");

        assert_eq!(result.deleted, vec!["gone.jpg".to_string()]);
        assert_eq!(result.skipped, vec!["fresh.jpg".to_string()]);
        assert!(vs.vault.root().join("fresh.jpg").exists());
    }

    #[test]
    fn orphan_delete_keeps_media_an_unindexed_note_links_percent_encoded() {
        let (root, _derived, vs) = make_vault();
        std::fs::create_dir_all(root.path().join("Media")).unwrap();
        std::fs::create_dir_all(root.path().join("Elements")).unwrap();
        write_media(&vs, "Media/фото.jpg");
        // Saved a moment ago: on disk, not yet in the index.
        std::fs::write(
            vs.vault.element_path("Elements/Note"),
            "Look: ![](../Media/%D1%84%D0%BE%D1%82%D0%BE.jpg)\n",
        )
        .unwrap();

        let result =
            delete_orphan_media_inner(&vs, vec!["Media/фото.jpg".into()]).expect("delete");

        assert!(result.deleted.is_empty());
        assert_eq!(result.skipped, vec!["Media/фото.jpg".to_string()]);
        assert_eq!(
            std::fs::read(root.path().join("Media/фото.jpg")).unwrap(),
            b"fake-bytes"
        );
    }

    /// Н5, Е5.5: deleting and promoting orphans reads only the notes the
    /// index names as maybe using the files, never an evicted note that names
    /// none of them.
    #[test]
    fn orphan_actions_read_only_the_candidates() {
        let (_root, _derived, vs) = make_vault();
        write_media(&vs, "lonely.jpg");
        write_media(&vs, "single.jpg");
        for index in 0..5 {
            index_markdown(
                &vs,
                &format!("Unrelated {index}"),
                "---\nsaved_at: 2026-01-01T00:00:00Z\n---\nPlain text.\n",
            );
        }
        index_markdown(
            &vs,
            "Evicted",
            "---\nsaved_at: 2026-01-01T00:00:00Z\n---\nNothing about any file.\n",
        );
        crate::storage::reconcile::reconcile_vault(&vs.conn, &vs.vault).unwrap();
        let evicted = vs.vault.element_path("Evicted");
        crate::storage::cloud_files::test_seam::mark_offloaded(&evicted);
        files::take_note_reads();

        let deleted = delete_orphan_media_inner(&vs, vec!["lonely.jpg".into()]).expect("delete");
        let promoted = promote_orphan_media_inner(&vs, vec!["single.jpg".into()]).expect("promote");

        assert_eq!(deleted.deleted, vec!["lonely.jpg".to_string()]);
        assert_eq!(promoted.created.len(), 1);
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&evicted), 0);
        assert!(files::take_note_reads().is_empty());
    }

    /// SPEC_CLOUD_STORAGE.md, Х12: the orphan batch tells the open space by
    /// the derived store it was opened with, not by reading the identity
    /// file, which iCloud may have taken away.
    #[test]
    fn an_orphan_batch_never_reads_an_evicted_space_identity() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        std::fs::create_dir_all(root.join(".mine")).unwrap();
        let id = "0123456789abcdef0123456789abcdef";
        let identity = root.join(".mine/vault-id");
        std::fs::write(&identity, id).unwrap();
        crate::storage::cloud_files::test_seam::mark_offloaded(&identity);
        let vault = VaultLayout::with_derived_root(root, dir.path().join("vaults").join(id));

        let files = orphan_request_files(
            &vault,
            OrphanMediaBatchRequest {
                vault_id: id.to_string(),
                file_names: vec!["lonely.jpg".to_string()],
            },
        )
        .unwrap_or_else(|error| panic!("{error:?}"));

        assert_eq!(files, ["lonely.jpg"]);
        assert!(matches!(
            orphan_request_files(
                &vault,
                OrphanMediaBatchRequest {
                    vault_id: "fedcba9876543210fedcba9876543210".to_string(),
                    file_names: Vec::new(),
                },
            ),
            Err(CommandError::SpaceChanged)
        ));
        assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&identity), 0);
    }

    /// Е5.6: a file an Obsidian canvas shows is in use: it is no orphan, and
    /// a request to delete it is skipped.
    #[test]
    fn a_file_a_canvas_shows_is_no_orphan() {
        let (root, _derived, vs) = make_vault();
        std::fs::create_dir_all(root.path().join("Media")).unwrap();
        write_media(&vs, "Media/shown.png");
        write_media(&vs, "Media/lonely.png");
        std::fs::write(
            root.path().join("Board.canvas"),
            r#"{"nodes":[{"id":"a","type":"file","file":"Media/shown.png"}]}"#,
        )
        .unwrap();

        let names: Vec<String> = scan_orphans(&vs)
            .expect("scan")
            .into_iter()
            .map(|orphan| orphan.file_name)
            .collect();
        assert_eq!(names, ["Media/lonely.png"]);

        let result = delete_orphan_media_inner(&vs, vec!["Media/shown.png".into()]).expect("delete");
        assert!(result.deleted.is_empty());
        assert_eq!(result.skipped, ["Media/shown.png"]);
        assert!(root.path().join("Media/shown.png").exists());
    }

    #[test]
    fn orphan_request_for_another_space_is_refused() {
        let (root, _derived, vs) = make_vault();
        std::fs::create_dir_all(root.path().join(".mine")).unwrap();
        std::fs::write(root.path().join(".mine/vault-id"), "open-space").unwrap();

        let refused = orphan_request_files(
            &vs.vault,
            OrphanMediaBatchRequest {
                vault_id: "listed-space".into(),
                file_names: vec!["photo.jpg".into()],
            },
        );
        assert!(matches!(refused, Err(CommandError::SpaceChanged)));

        let accepted = orphan_request_files(
            &vs.vault,
            OrphanMediaBatchRequest {
                vault_id: "open-space".into(),
                file_names: vec!["photo.jpg".into()],
            },
        )
        .expect("same space");
        assert_eq!(accepted, vec!["photo.jpg".to_string()]);
    }
}
