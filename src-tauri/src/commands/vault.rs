// Vault commands: select vault folder, trigger scan.
//
// Persists the selected vault path in the app data directory
// so the vault is automatically restored on next launch.
//
// Contract: SPEC_INTEGRATION.md#commands/vault

use crate::commands::edit_sessions;
use crate::commands::effects::VaultChangedPayload;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Manager, State};

use serde::Serialize;

use crate::space_registry::{
    identity_claim, read_identity_file, record_owner_path, CloudRead, IdentityClaim, Located,
    LostReason,
};
use crate::commands::space_events;
use crate::commands::spaces::SelectionStamp;
use crate::commands::state::{
    chosen_space, schedule_preview_reconcile, tab_layout, AppState, CommandError, OpenSpace,
    SpaceLease, SweepGuard, VaultState,
};
use crate::domain::vault::{VaultLayout, VaultWriteLayout};
use crate::storage::clipper_uploads;
use crate::storage::index;
use crate::storage::search_engine;
use crate::storage::{db, files, thumbnails};
use crate::util::append_startup_trace;
use crate::watcher::handler::{self, ScanResult};
use crate::watcher::watch;

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct VaultOpenResult {
    /// The space's identity: what is kept for a space on the page is kept
    /// under it (SPEC_FEED_DISPLAY.md, Д18).
    pub vault_id: String,
    pub indexed: usize,
    pub errors: usize,
    pub sync_in_progress: bool,
    /// The index holds a finished snapshot. False while the first pass
    /// builds it: the opening notice is then the only sign (Х28).
    pub derived_store_ready: bool,
    pub thumbs_root: String,
}

impl VaultOpenResult {
    /// The one answer to opening a space, whether this call opened it or
    /// another tab already had (SPEC_VAULT_LIFECYCLE.md, П31): the two paths
    /// cannot tell different stories about the same index.
    fn opened(vault_id: &str, indexed: usize, derived_store_ready: bool, vault: &VaultLayout) -> Self {
        Self {
            vault_id: vault_id.to_owned(),
            indexed,
            errors: 0,
            sync_in_progress: false,
            derived_store_ready,
            thumbs_root: vault.thumbs_dir().to_string_lossy().into_owned(),
        }
    }
}


#[derive(Debug, Clone, Serialize)]
struct VaultSyncStartedPayload {
    path: String,
}

#[derive(Debug, Clone, Serialize)]
struct VaultSyncProgressPayload {
    path: String,
    processed: usize,
    total: usize,
}

/// `vault-sync-progress` for one space, as the first-index screen reads it
/// (SPEC_ONBOARDING.md, О13): the first file, every 25th and the last, enough
/// for a live count and cheap on a small space. Both the background sync and
/// the first generation a feed read waits on report through it.
pub(crate) fn sync_progress_emitter(
    app: &AppHandle,
    path: String,
) -> impl Fn(usize, usize) + Sync + Send + 'static {
    let app = app.clone();
    move |processed: usize, total: usize| {
        if !processed.is_multiple_of(25) && processed != total && processed != 1 {
            return;
        }
        crate::commands::space_events::emit_to_space_path(
            &app,
            &path,
            "vault-sync-progress",
            VaultSyncProgressPayload {
                path: path.clone(),
                processed,
                total,
            },
        );
    }
}

#[derive(Debug, Clone, Serialize)]
struct VaultSyncFinishedPayload {
    path: String,
    indexed: usize,
    errors: usize,
    error: Option<String>,
}

// ─── Commands ───────────────────────────────────────────────────────────────

/// List all known vault paths (directories that still exist on disk).
///
/// Off the main thread: a synchronous command runs there, and a slow disk or
/// iCloud would stall every window with it.
#[tauri::command]
pub async fn list_known_vaults(app: AppHandle) -> Result<Vec<String>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || load_known_vaults(&app))
        .await
        .map_err(|error| CommandError::Internal(format!("space list worker failed: {error}")))
}

/// One space in the list, with whether it can be opened right now.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct SpaceEntry {
    /// The space's identity, when the registry knows it.
    pub vault_id: Option<String>,
    pub path: String,
    /// The folder name, as the switcher shows it.
    pub name: String,
    /// The folder is there and is this space.
    pub available: bool,
    /// The space the app is bound to.
    pub current: bool,
}

/// Every known space, available or not, in the person's order
/// (SPEC_VAULT_LIFECYCLE.md, П25, П26). Unavailable spaces stay listed and
/// marked instead of disappearing.
#[tauri::command]
pub async fn list_spaces(app: AppHandle) -> Result<Vec<SpaceEntry>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || space_entries(&app))
        .await
        .map_err(|error| CommandError::Internal(format!("space list worker failed: {error}")))
}

fn space_entries(app: &AppHandle) -> Vec<SpaceEntry> {
    follow_moved_spaces(app);
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return Vec::new();
    };
    let current = crate::space_registry::current_path(&cfg);
    crate::space_registry::statuses_in(&cfg, derived_stores_dir(app).as_deref())
        .into_iter()
        .map(|status| {
            let path = status.record.path;
            SpaceEntry {
                vault_id: status.record.vault_id.clone(),
                name: Path::new(&path)
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.clone()),
                available: status.available,
                current: current
                    .as_deref()
                    .is_some_and(|current| crate::space_registry::same_path(current, &path)),
                path,
            }
        })
        .collect()
}

/// Find each listed space gone from its path beside it under a new name, as
/// opening it would (П30), and record the move. A space renamed while no tab
/// had it open is then listed at its folder, not as unavailable with only
/// Forget to offer (03.10.2026, a folder renamed twice).
fn follow_moved_spaces(app: &AppHandle) {
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return;
    };
    for status in crate::space_registry::statuses_in(&cfg, derived_stores_dir(app).as_deref()) {
        if status.available || status.record.vault_id.is_none() {
            continue;
        }
        if let Some(to) = crate::space_registry::find_moved(&status.record) {
            record_moved_space(app, &status.record.path, &to);
        }
    }
}

/// Open the space the person chose at `path` in the calling tab: open or
/// create its index, lay out its folders on a first choice, bind the tab to
/// it (SPEC_TABS.md, В10). Persists the path so the next launch restores it.
#[tauri::command]
pub async fn select_vault(
    app: AppHandle,
    webview: tauri::Webview,
    path: String,
    stamp: SelectionStamp,
) -> Result<VaultOpenResult, CommandError> {
    // With the frontend's space_switch_requested these bound where a slow
    // switch spends its time: the IPC hop, the selection lock or the open.
    append_startup_trace(&app, "select_vault", "received");
    let label = webview.label().to_string();
    let request = app
        .state::<AppState>()
        .tabs
        .begin_selection(&label, stamp)
        .map_err(|_| superseded_selection())?;
    tauri::async_runtime::spawn_blocking(move || {
        open_space_in_tab(&app, &label, request, &path, SpaceOpening::Chosen, true)
    })
        .await
        .map_err(|error| CommandError::Internal(format!("vault selection worker failed: {error}")))?
}

/// Who asks for a space to open. Only the person's own choice of a folder
/// may make it a space: lay out its folders and give it an identity
/// (`SPEC_AUDIT_FIXES.md`, Ф8). The app reopening a space it knows finds the
/// identity already there, or does not open the folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SpaceOpening {
    /// The person picked this folder.
    Chosen,
    /// The app reopens a known space: at launch, after a move, for
    /// background work on the open space.
    Restored,
}

/// Open the space at `path` for the selection `request` of the tab `label`
/// and bind the tab to it (SPEC_TABS.md, В10). Other tabs are untouched: a
/// newer choice in this tab supersedes this one, a choice in another tab
/// never does. `announce` records the path as the space to restore and
/// tells the tab and the settings window; a restore at launch does neither.
fn open_space_in_tab(
    app: &AppHandle,
    label: &str,
    request: SelectionStamp,
    path: &str,
    opening: SpaceOpening,
    announce: bool,
) -> Result<VaultOpenResult, CommandError> {
    let state = app.state::<AppState>();
    require_latest_selection(&state, label, request)?;
    let path = canonical_space_path(path)?;
    let (lease, result) = initialize_vault(app, &state, &path, opening)?;
    let vault_id = lease.space().vault_id().to_string();
    let left = state
        .space_for(label)
        .map(|space| space.vault_id().to_string())
        .filter(|previous| previous != &vault_id);
    state
        .tabs
        .bind(label, request, lease)
        .map_err(|_| superseded_selection())?;
    show_bound_space(&AppBoundSpace(app), label, &vault_id, &path, left.as_deref(), announce);
    Ok(result)
}

/// What a tab bound to a space tells the rest of the app (SPEC_TABS.md,
/// В10, В47). Tests stand in for the windows and the settings file.
trait BoundSpaceHost {
    /// Record the space `vault_id`, opened at `path`, in the registry as the
    /// space opened last.
    fn record_opened(&self, vault_id: &str, path: &str);
    /// The tab `label` shows `vault_id`: the windows and the tab bar learn it.
    fn space_shown(&self, label: &str, vault_id: &str);
    /// The space `vault_id` may have lost its lead (В19).
    fn refresh_leads(&self, vault_id: &str);
    /// Tell the tab `label` and the settings window the space at `path` was
    /// chosen.
    fn announce_selected(&self, label: &str, path: &str);
}

/// The running app as the host of a bound space.
struct AppBoundSpace<'a>(&'a AppHandle);

impl BoundSpaceHost for AppBoundSpace<'_> {
    fn record_opened(&self, vault_id: &str, path: &str) {
        record_opened_space(self.0, vault_id, path);
    }

    fn space_shown(&self, label: &str, vault_id: &str) {
        crate::tabs::space_shown(self.0, label, vault_id);
    }

    fn refresh_leads(&self, vault_id: &str) {
        crate::tabs::refresh_leads(self.0, vault_id);
    }

    fn announce_selected(&self, label: &str, path: &str) {
        space_events::emit_to_labels(
            self.0,
            [label, space_events::SETTINGS_LABEL],
            "vault-selected",
            VaultChangedPayload::from_outside(path.to_string()),
        );
    }
}

/// The tab `label` was bound to the space `vault_id` opened at `path`,
/// leaving the space `left`. `announce` records the space as the one to
/// restore and tells the tab and the settings window; a restore at launch
/// does neither.
///
/// The registry learns the space before the windows do: the tab bar names a
/// tab by the registry's folder for its identity (SPEC_TABS.md, В47), and a
/// folder that became a space in this very choice has no record until now.
/// Measured 13.10.2026: told first, the bar labelled the tab Choose Space.
fn show_bound_space(
    host: &impl BoundSpaceHost,
    label: &str,
    vault_id: &str,
    path: &str,
    left: Option<&str>,
    announce: bool,
) {
    if announce {
        host.record_opened(vault_id, path);
    }
    host.space_shown(label, vault_id);
    // The space the tab left may have lost its lead (SPEC_TABS.md, В19).
    if let Some(left) = left {
        host.refresh_leads(left);
    }
    if announce {
        host.announce_selected(label, path);
    }
}

fn superseded_selection() -> CommandError {
    CommandError::Internal("vault selection superseded by a newer request".into())
}

fn require_latest_selection(state: &AppState, label: &str, request: SelectionStamp) -> Result<(), CommandError> {
    if state.tabs.is_latest(label, request) {
        Ok(())
    } else {
        Err(superseded_selection())
    }
}

/// Resolve aliases and trailing separators before a folder enters the space
/// registry. The root directory, not its spelling, identifies a space.
pub(crate) fn canonical_space_path(path: &str) -> Result<String, CommandError> {
    std::fs::canonicalize(path)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| CommandError::Internal(format!("cannot access space {path}: {error}")))
}


/// A space that is bound but not reachable right now. Also the payload of
/// `space-unavailable`, which names the lost space so a window can ignore a
/// report about a space it no longer shows (`SPEC_AUDIT_FIXES.md`, В2.1).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct UnavailableVault {
    /// The path the space was opened with, spelled as `vault-selected` and
    /// `get_vault_path` report it.
    pub path: String,
    /// Why the space cannot be opened: the folder is gone from this path, or
    /// it is right there and macOS refuses to let the app read it. The two
    /// need different words and different actions — "locate the folder" is
    /// useless advice when the folder is visible and locked.
    /// See SPEC_ONBOARDING.md О11.
    pub reason: UnavailableVaultReason,
    /// The lost space's identity, when the app knows it.
    pub vault_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum UnavailableVaultReason {
    /// Renamed, moved, on a disconnected drive, or not yet synced.
    Missing,
    /// The folder exists; reading it is what fails.
    AccessDenied,
    /// A folder stands at the path and can be read, but it is not this
    /// space: its identity file `.mine/vault-id` is gone, or names another
    /// space (SPEC_DEEP_AUDIT.md, Е2.13).
    NotThisSpace,
}

/// The saved space that could not be opened, if any.
///
/// Returns `None` when there is no binding at all (a genuinely first run) or
/// when the saved space is reachable. The distinction matters: a missing folder
/// must never look like a fresh install.
#[tauri::command(async)]
pub fn get_unavailable_vault(
    app: AppHandle,
    webview: tauri::Webview,
) -> Result<Option<UnavailableVault>, CommandError> {
    let Some(saved_path) = saved_space_path(&app, &webview) else {
        return Ok(None);
    };
    match locate_saved_space(&app, &saved_path) {
        Located::Here { .. } | Located::Moved { .. } => Ok(None),
        // A folder at the path that is another space, or no space at all,
        // means the saved space is not there, and the action is the same,
        // locate it; but the words say the folder is there (Е2.13): until
        // 13.10.2026 they said there was no folder at the path.
        Located::Lost { reason, .. } => Ok(Some(UnavailableVault {
            vault_id: saved_space_identity(&app, &saved_path),
            path: saved_path,
            reason: match reason {
                LostReason::AccessDenied => UnavailableVaultReason::AccessDenied,
                LostReason::Missing => UnavailableVaultReason::Missing,
                LostReason::Replaced => UnavailableVaultReason::NotThisSpace,
            },
        })),
    }
}

/// The identity of the space the app knows at `path` (its record, else its
/// derived store).
fn saved_space_identity(app: &AppHandle, path: &str) -> Option<String> {
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return None;
    };
    crate::space_registry::saved_identity(&cfg, derived_stores_dir(app).as_deref(), path)
}

/// Where the derived stores of every space live (П27).
fn derived_stores_dir(app: &AppHandle) -> Option<PathBuf> {
    app_config(app).map(|config| crate::space_registry::vaults_dir(config.app_data_dir()))
}

/// Where the space saved in settings stands now (`SPEC_AUDIT_FIXES.md`, Ф8).
/// The folder at the saved path counts only when it carries the identity the
/// registry recorded for it, or, for a record without one, the identity its
/// derived store last saw there; otherwise the space is looked for by
/// identity (П30). A folder with no identity or another one is not this space.
fn locate_saved_space(app: &AppHandle, saved_path: &str) -> Located {
    let cfg = match load_config(app) {
        serde_json::Value::Object(cfg) => cfg,
        _ => serde_json::Map::new(),
    };
    crate::space_registry::locate_saved(&cfg, derived_stores_dir(app).as_deref(), saved_path)
}

/// Why a bound folder cannot be opened, or `None` when it can.
///
/// Reading the directory is the test that matters — it is the operation the
/// app is about to perform. A folder that exists but refuses the read is an
/// access problem, not a missing one, and the two need different words.
pub(crate) fn unavailable_reason(path: &Path) -> Option<UnavailableVaultReason> {
    match std::fs::read_dir(path) {
        Ok(_) => None,
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            Some(UnavailableVaultReason::AccessDenied)
        }
        Err(_) if path.is_dir() => Some(UnavailableVaultReason::AccessDenied),
        Err(_) => Some(UnavailableVaultReason::Missing),
    }
}

/// The first saved element deserves one sentence about what it is (О19).
///
/// The product sells locality, and the moment to show it is the moment the
/// person just got their first result: the element they saved is a file in the
/// folder they chose. Shown once per space; the flag is a sidecar in the
/// derived store, so it survives an index rebuild and dies with the space.
#[tauri::command(async)]
pub fn first_element_marker_pending(
    webview: tauri::Webview,
    state: State<'_, AppState>,
) -> Result<bool, CommandError> {
    let root = current_derived_root(&webview, &state)?;
    Ok(first_element_marker_owed(&root))
}

/// The marker of the first element, in a space's derived store.
const FIRST_ELEMENT_MARKER: &str = "first-element.json";

/// Whether the first element still owes its sentence: neither its marker nor
/// the one an earlier Mine wrote is there (SPEC_ELEMENT_NAMING.md, ЭН5).
fn first_element_marker_owed(derived_root: &Path) -> bool {
    [FIRST_ELEMENT_MARKER, mine_core::legacy_names::LEGACY_FIRST_ELEMENT_MARKER]
        .iter()
        .all(|marker| !derived_root.join(marker).is_file())
}

/// The marker was shown (or dismissed); it never comes back in this space.
#[tauri::command(async)]
pub fn complete_first_element_marker(
    webview: tauri::Webview,
    state: State<'_, AppState>,
) -> Result<(), CommandError> {
    // The marker lives in the derived store (SPEC_VAULT_LIFECYCLE.md, П22а).
    crate::commands::state::tab_space(&state, &webview)?.may_write()?;
    let root = current_derived_root(&webview, &state)?;
    std::fs::create_dir_all(&root)
        .map_err(|e| CommandError::Internal(format!("failed to create derived root: {e}")))?;
    crate::storage::files::write_atomically(&root.join(FIRST_ELEMENT_MARKER), b"{\"shown\":true}")
        .map_err(|e| CommandError::Internal(format!("failed to record the marker: {e:#}")))
}

/// Whether this space still owes its first-screen onboarding (О14, О15).
///
/// The onboarding introduces a new space and leaves with its first element for
/// good: a space that had elements and lost them all has an empty feed, not a new
/// space. The count comes from this space's own index, so a space switch in
/// flight cannot lend it another space's elements.
#[tauri::command]
pub async fn space_onboarding_pending(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, CommandError> {
    let vault = tab_layout(&state, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let elements = crate::commands::state::read_owned_projection(&app, &vault, |conn| {
            index::count_grid_elements(conn)
        })?;
        onboarding_owed(vault.derived_root(), elements)
            .map_err(|e| CommandError::Internal(format!("failed to record the onboarding: {e:#}")))
    })
    .await
    .map_err(|e| CommandError::Internal(format!("onboarding check task failed: {e}")))?
}

const SPACE_ONBOARDING_SIDECAR: &str = "space-onboarding.json";

/// The onboarding is owed while the space has never had an element. The first
/// time it has one, a sidecar in the derived store records it: from then on
/// no count brings the onboarding back.
fn onboarding_owed(derived_root: &Path, elements: usize) -> anyhow::Result<bool> {
    let sidecar = derived_root.join(SPACE_ONBOARDING_SIDECAR);
    if sidecar.is_file() {
        return Ok(false);
    }
    if elements == 0 {
        return Ok(true);
    }
    std::fs::create_dir_all(derived_root)?;
    files::write_atomically(&sidecar, b"{\"had_elements\":true}")?;
    Ok(false)
}

fn current_derived_root(
    webview: &tauri::Webview,
    state: &State<'_, AppState>,
) -> Result<PathBuf, CommandError> {
    Ok(tab_layout(state, webview)?.derived_root().to_path_buf())
}

/// Discard the binding to a space that is no longer wanted.
///
/// Explicit user action only: this is the single place the saved path is
/// dropped, so a folder that is merely offline is never forgotten silently.
#[tauri::command]
pub fn forget_unavailable_vault(app: AppHandle, webview: tauri::Webview) -> Result<(), CommandError> {
    let Some(path) = saved_space_path(&app, &webview) else {
        return Ok(());
    };
    let vault_id = saved_space_identity(&app, &path);
    // Exactly this record and the current binding go; every other space and
    // setting stays (П13, П28). The tabs of the space choose another
    // (SPEC_TABS.md, В70).
    update_config(&app, |cfg| crate::space_registry::forget(cfg, &path))?;
    if let Some(vault_id) = vault_id {
        crate::tabs::space_forgotten(&app, &vault_id);
    }
    Ok(())
}

/// The space the page `webview` is bound to restore: its tab's saved space,
/// or the config's current space for a page that is not a tab.
fn saved_space_path(app: &AppHandle, webview: &tauri::Webview) -> Option<String> {
    match crate::tabs::tab_space_path(app, webview.label()) {
        Some(tab_space) => tab_space,
        None => load_saved_vault_path(app),
    }
}

/// Make the space `vault_id` at `path` the one the config names as current
/// (SPEC_TABS.md, В74), by the identity the tab is bound to: the folder's
/// own identity file is not read (SPEC_DEEP_AUDIT.md, Е2.10).
pub(crate) fn record_current_space(app: &AppHandle, vault_id: &str, path: &str) {
    record_opened_space(app, vault_id, path);
}

/// The folder and the derived store of the listed space `vault_id` while no
/// tab has it open: the settings window shows and chooses its folders of new
/// files too (SPEC_SETTINGS_WINDOW.md, «Страница пространства»). The folder
/// must carry the identity the list gives it; one still in iCloud is waited
/// for.
fn listed_space_layout(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: &Path,
    vault_id: &str,
) -> Result<VaultLayout, CommandError> {
    let record = crate::space_registry::records(cfg)
        .into_iter()
        .find(|record| record.vault_id.as_deref() == Some(vault_id))
        .ok_or(CommandError::NoVault)?;
    let root = PathBuf::from(&record.path);
    match crate::space_registry::read_identity(&root, CloudRead::Wait) {
        Ok(Some(id)) if id == vault_id => {
            Ok(VaultLayout::with_derived_root(root, vaults_dir.join(vault_id)))
        }
        Ok(_) => Err(CommandError::NoVault),
        Err(cause) => {
            log::warn!("space at {} not read: {cause}", record.path);
            Err(CommandError::SpaceIdentityUnreadable { path: record.path })
        }
    }
}

/// [`listed_space_layout`] by the app's own list; `None` when a tab has the
/// space open, or when no space is named.
fn closed_space_layout(
    app: &AppHandle,
    state: &AppState,
    vault_id: Option<&str>,
) -> Result<Option<VaultLayout>, CommandError> {
    let Some(vault_id) = vault_id.filter(|id| state.spaces.get(id).is_none()) else {
        return Ok(None);
    };
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return Err(CommandError::NoVault);
    };
    let vaults_dir = derived_stores_dir(app).ok_or(CommandError::NoVault)?;
    listed_space_layout(&cfg, &vaults_dir, vault_id).map(Some)
}

/// The write layout of the space `vault_id`, open or not, else of the most
/// recently used tab's space (SPEC_TABS.md, В71).
#[tauri::command(async)]
pub fn get_vault_write_layout(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: Option<String>,
) -> Result<VaultWriteLayoutDto, CommandError> {
    if let Some(vault) = closed_space_layout(&app, &state, vault_id.as_deref())? {
        return Ok(VaultWriteLayoutDto::from(&load_opening_write_layout(&vault)?));
    }
    let space = chosen_space(&state, vault_id.as_deref())?;
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
    let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
    // Reading the layout keeps this Mac's copy of it in the derived store; a
    // space whose identity is not read yet is only looked at (П22а).
    if space.identity_presumed() {
        return Ok(VaultWriteLayoutDto::from(vs.vault.write_layout()));
    }
    Ok(VaultWriteLayoutDto::from(&load_write_layout(&vs.vault)?))
}

/// Choose which folders new elements, media and collections are written into.
///
/// Existing files are never moved: this governs writes from here on. Reading
/// stays recursive, so whatever is already on disk keeps working.
#[tauri::command(async)]
pub fn set_vault_write_layout(
    app: AppHandle,
    state: State<'_, AppState>,
    layout: VaultWriteLayoutDto,
    vault_id: Option<String>,
) -> Result<VaultWriteLayoutDto, CommandError> {
    let requested = VaultWriteLayout {
        elements: layout.elements,
        media: layout.media,
        collections: layout.collections,
    }
    .validate()
    .map_err(|e| CommandError::Internal(e.to_string()))?;

    if let Some(vault) = closed_space_layout(&app, &state, vault_id.as_deref())? {
        save_write_layout(&vault, &requested)?;
        return Ok(VaultWriteLayoutDto::from(&requested));
    }
    let space = chosen_space(&state, vault_id.as_deref())?;
    // The layout is a file of the space (SPEC_VAULT_LIFECYCLE.md, П22а).
    space.may_write()?;
    let mut vault_state = space
        .vault_state
        .lock()
        .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
    let vs = vault_state.as_mut().ok_or(CommandError::NoVault)?;
    save_write_layout(&vs.vault, &requested)?;
    vs.vault = vs.vault.clone().with_write_layout(requested.clone());
    drop(vault_state);
    let dto = VaultWriteLayoutDto::from(&requested);
    space_events::emit_to_space_and_settings(
        &app,
        space.vault_id(),
        "vault-write-layout-changed",
        dto.clone(),
    );
    Ok(dto)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct VaultWriteLayoutDto {
    pub elements: String,
    pub media: String,
    pub collections: String,
}

impl From<&VaultWriteLayout> for VaultWriteLayoutDto {
    fn from(value: &VaultWriteLayout) -> Self {
        Self {
            elements: value.elements.clone(),
            media: value.media.clone(),
            collections: value.collections.clone(),
        }
    }
}

/// A generation for the calling page's space selections, newer than any
/// handed out before (SPEC_TABS.md, В10). The page asks once, before its
/// first choice, and stamps every choice with it and its own count.
#[tauri::command]
pub fn selection_generation(state: State<'_, AppState>) -> u64 {
    state.tabs.page_generation()
}

/// Open the saved space in the calling tab without changing the config: the
/// restore at launch.
#[tauri::command]
pub async fn open_vault(
    app: AppHandle,
    webview: tauri::Webview,
    path: String,
    stamp: SelectionStamp,
) -> Result<VaultOpenResult, CommandError> {
    let label = webview.label().to_string();
    let request = app
        .state::<AppState>()
        .tabs
        .begin_selection(&label, stamp)
        .map_err(|_| superseded_selection())?;
    tauri::async_runtime::spawn_blocking(move || {
        // Opening without a choice by the person: the folder must still be
        // the saved space. Only an explicit selection may make a folder a
        // space and give it an identity.
        if !matches!(locate_saved_space(&app, &path), Located::Here { .. }) {
            return Err(CommandError::Internal(format!(
                "the saved space is no longer at {path}"
            )));
        }
        open_space_in_tab(&app, &label, request, &path, SpaceOpening::Restored, false)
    })
    .await
    .map_err(|error| CommandError::Internal(format!("vault opening worker failed: {error}")))?
}

/// Get the current vault path, or None if no vault is selected.
///
/// If the in-memory state is empty (fresh launch), returns the persisted
/// path if it still exists. Actual vault initialization is performed by
/// a follow-up `open_vault` / `select_vault` call after the first paint,
/// so app startup never waits on restore-path side effects.
#[tauri::command(async)]
pub fn get_vault_path(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
) -> Result<Option<String>, CommandError> {
    append_startup_trace(&app, "get_vault_path", "start");
    // The space this tab already shows comes first.
    if let Some(root) = state.space_for(webview.label()).and_then(|space| space.root()) {
        let path = root.to_string_lossy().to_string();
        append_startup_trace(&app, "get_vault_path", &format!("from_memory path={path}"));
        append_startup_trace(&app, "startup", "milestone=saved_vault_resolved");
        return Ok(Some(path));
    }

    repair_space_registry(&app);
    // Try to restore the tab's saved space (SPEC_TABS.md, В32): the saved
    // path opens only while it holds the recorded space, never a folder that
    // took its place. A tab choosing a space has none.
    if let Some(saved_path) = saved_space_path(&app, &webview) {
        let found = match locate_saved_space(&app, &saved_path) {
            Located::Here { path } => Some(path),
            Located::Moved { path, .. } => {
                record_moved_space(&app, &saved_path, &path);
                Some(path)
            }
            Located::Lost { .. } => None,
        };
        if let Some(saved_path) = found {
            append_startup_trace(
                &app,
                "get_vault_path",
                &format!("from_config path={saved_path}"),
            );
            append_startup_trace(&app, "startup", "milestone=saved_vault_resolved");
            return Ok(Some(saved_path));
        }
        // The folder is not there *right now* — renamed, moved, on an
        // unplugged drive, not yet synced. Forgetting it here is what made a
        // temporarily missing space indistinguishable from lost data: the app
        // came up as if it had never been opened. The binding is kept and the
        // frontend shows an explicit unavailable state instead; only the user
        // may discard it. See SPEC_VAULT_LIFECYCLE.md П12–П13.
        log::info!("saved vault is currently unavailable: {}", saved_path);
        append_startup_trace(
            &app,
            "get_vault_path",
            &format!("unavailable path={saved_path}"),
        );
        return Ok(None);
    }

    append_startup_trace(&app, "get_vault_path", "none");
    Ok(None)
}

/// Start a background sync for the currently opened vault.
/// Returns true if a new sync was started, false if one is already running.
#[tauri::command(async)]
pub fn start_vault_sync(webview: tauri::Webview, app: AppHandle, state: State<'_, AppState>) -> Result<bool, CommandError> {
    let path = {
        let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
        // The pass of a space opened by its presumed identity runs when the
        // identity is read (SPEC_VAULT_LIFECYCLE.md, П22а).
        if space.identity_presumed() {
            append_startup_trace(
                &app,
                "start_vault_sync",
                &format!("identity_presumed vault_id={}", space.vault_id()),
            );
            return Ok(false);
        }
        // Another tab of this opening already synced it (SPEC_TABS.md, В7).
        if space.opening_synced() {
            append_startup_trace(
                &app,
                "start_vault_sync",
                &format!("already_synced vault_id={}", space.vault_id()),
            );
            return Ok(false);
        }
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
        vs.vault.root().to_string_lossy().into_owned()
    };

    start_background_sync(app, path)
}

/// Re-verify the thumb cache against current media dependencies and
/// regenerate any stale thumbs in the background.
///
/// Called by the frontend on window focus / visibility changes so that
/// external edits to source images — including iCloud Drive syncs from
/// another device, where `notify` delivers no reliable Modify event —
/// are eventually reflected in sidebar and grid elements. The sweep is
/// cheap: it stats thumb + dependency files, reparses `.md` only to
/// construct an `ElementFile` for `is_thumb_fresh`, and only regenerates the
/// thumbs that are actually stale. Each regeneration fires
/// `thumb:updated`, which the frontend cache-busts through rAF.
///
/// Concurrent invocations are suppressed at the command boundary via
/// `AppState::try_start_sweep`: if a sweep is already running this
/// returns `0` without starting another worker. The guard is released
/// either by the done-callback when the worker finishes or by the
/// dropped closure if spawning the worker thread failed.
#[tauri::command(async)]
pub fn sweep_vault_thumbnails(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, CommandError> {
    // A space whose identity is not read yet has no passes: they write
    // (SPEC_VAULT_LIFECYCLE.md, П22а).
    if crate::commands::state::tab_space(&state, &webview)?.identity_presumed() {
        return Ok(0);
    }
    let vault = tab_layout(&state, &webview)?;
    let count = start_thumbnail_sweep(&app, &state, vault.clone())?;
    schedule_preview_reconcile(&app, vault, std::iter::empty::<String>(), true)?;
    log::info!("thumb_sweep: queued {count} elements for freshness check");
    Ok(count)
}

/// Start the one application-wide classic thumbnail sweep for the active
/// vault. Startup sync and focus refresh share this boundary, so they cannot
/// decode the same corpus concurrently. A vault switch makes the request
/// obsolete before it can acquire the worker.
fn start_thumbnail_sweep(
    app: &AppHandle,
    state: &AppState,
    vault: VaultLayout,
) -> Result<usize, CommandError> {
    if !state.is_open_root(vault.root()) {
        return Ok(0);
    }
    let Some(guard) = state.try_start_sweep(&vault) else {
        log::debug!("thumbnail sweep already in progress, coalescing request");
        return Ok(0);
    };

    // Open a fresh SQLite connection for the sweep so we can release the
    // AppState mutex immediately — list_elements on the sweep's own handle
    // keeps other IPC commands responsive while the pass runs.
    let vault_root_str = vault.root().to_string_lossy().into_owned();
    let db_path = vault.index_db_path();

    let conn = db::open_or_create(&db_path)
        .map_err(|e| CommandError::Internal(format!("open sweep db: {e:#}")))?;

    // Wrap the done callback so the guard rides with the closure: when
    // the worker finishes, the closure is invoked and `guard` drops; if
    // the worker never runs (spawn failure, zero jobs), the closure is
    // dropped without firing and the guard still releases through Drop.
    let original_done = thumbs_done_cb(app.clone(), vault_root_str);
    let completion = SweepCompletion {
        app: app.clone(),
        guard: Some(guard),
    };
    let done = Box::new(move || {
        original_done();
        drop(completion);
    }) as Box<dyn FnOnce() + Send>;

    let count = handler::thumb_sweep(&conn, &vault, Some(app.clone()), Some(done))?;
    Ok(count)
}

/// Lives inside the worker completion closure. The closure may be invoked or
/// simply dropped; either path releases the running sweep and immediately
/// drains the one pending active-vault request.
struct SweepCompletion {
    app: AppHandle,
    guard: Option<SweepGuard>,
}

impl Drop for SweepCompletion {
    fn drop(&mut self) {
        self.guard.take();
        let state = self.app.state::<AppState>();
        let Some(vault) = state.take_pending_sweep() else {
            return;
        };
        if !state.is_open_root(vault.root()) {
            return;
        }
        if let Err(error) = start_thumbnail_sweep(&self.app, &state, vault) {
            log::warn!("failed to start pending thumbnail sweep: {error}");
        }
    }
}

// ─── Shared initialization ──────────────────────────────────────────────────

/// Whether the open session `open` is still the space at `path`, so that
/// choosing `path` again may reuse it (`SPEC_AUDIT_FIXES.md`, Ф8, Г2.1).
///
/// The path alone proves nothing: the session outlives its folder, and
/// another space may stand at the path by now. Reusing the session then
/// served the lost space's index for the new one, and two seconds later the
/// folder watch found the wrong identity and declared the space unavailable
/// again, round after round. The session is reused only while its folder
/// passes the very test the folder watch applies
/// ([`crate::storage::root_guard::root_gone`]), so the two never disagree;
/// otherwise the choice takes the full opening path, which reads the
/// folder's own identity.
fn session_serves(open: &VaultLayout, path: &Path) -> bool {
    open.root() == path && !crate::storage::root_guard::root_gone(open)
}

/// The opened space's result when `space` already serves `path`: another tab
/// opened it, or it is chosen again. `None` when it must be opened afresh.
fn reuse_open_space(
    app: &AppHandle,
    state: &AppState,
    space: &OpenSpace,
    path: &str,
    total: Instant,
) -> Result<Option<VaultOpenResult>, CommandError> {
    // A session opened by the presumed identity serves another tab while the
    // identity file is in iCloud. Once the file is here, opening the space
    // reads it and takes the full path (SPEC_VAULT_LIFECYCLE.md, П22а).
    if space.identity_presumed()
        && !crate::storage::cloud_files::is_content_offloaded(
            &VaultLayout::new(PathBuf::from(path)).vault_id_path(),
        )
    {
        return Ok(None);
    }
    let vault_state = space
        .vault_state
        .lock()
        .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
    if let Some(ref vs) = *vault_state {
        if session_serves(&vs.vault, Path::new(path)) {
            let cached = (|| -> anyhow::Result<_> {
                let indexed: i64 = vs
                    .conn
                    .query_row("SELECT COUNT(*) FROM elements", [], |row| row.get(0))?;
                let ready = db::index_is_ready(&vs.conn)?;
                Ok((usize::try_from(indexed)?, ready))
            })();
            let reusable = match cached {
                Ok(value) => Some(value),
                Err(error) if db::is_index_corruption(&error) => None,
                Err(error) => return Err(error.into()),
            };
            if let Some((indexed, ready)) = reusable {
                if ready {
                    state.freshness.mark_committed_snapshot_available(path);
                }
                append_startup_trace(
                    app,
                    "initialize_vault",
                    &format!(
                        "reuse_existing path={} indexed={} elapsed_ms={}",
                        path,
                        indexed,
                        total.elapsed().as_millis()
                    ),
                );
                append_startup_trace(app, "startup", "milestone=local_snapshot_opened");
                return Ok(Some(VaultOpenResult::opened(space.vault_id(), indexed, ready, &vs.vault)));
            }
        }
    }
    Ok(None)
}

/// A lease on the known space `vault_id`, opened if no window shows it: the
/// way the app reopens a space it knows (`SpaceOpening::Restored`), at the
/// folder the list of spaces names, its identity read and checked. A space
/// whose folder holds another identity is not this one and is refused. The
/// space closes after its grace period once the lease goes (SPEC_TABS.md,
/// В8; `Copy to Space`, SPEC_OUTSIDE_WINDOW.md).
///
/// # Errors
///
/// The space is not known, its folder is not there, or it cannot be opened.
pub(crate) fn lease_known_space(app: &AppHandle, vault_id: &str) -> Result<SpaceLease, CommandError> {
    let state = app.state::<AppState>();
    if state.spaces.get(vault_id).is_some_and(|space| space.root().is_some()) {
        return Ok(state.spaces.lease(vault_id));
    }
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return Err(CommandError::NoVault);
    };
    let record = crate::space_registry::records(&cfg)
        .into_iter()
        .find(|record| record.vault_id.as_deref() == Some(vault_id))
        .ok_or(CommandError::NoVault)?;
    let path = canonical_space_path(&record.path)?;
    let (lease, _) = initialize_vault(app, &state, &path, SpaceOpening::Restored)?;
    if lease.space().vault_id() != vault_id {
        return Err(CommandError::NoVault);
    }
    Ok(lease)
}

/// Open the space at `path`: expand the asset scope, create its folders,
/// open its index and publish the session into the space's owner
/// (SPEC_TABS.md, В7). A space already open, in this tab or another, is
/// shared rather than opened twice. Returns a lease on the space.
fn initialize_vault(
    app: &AppHandle,
    state: &AppState,
    path: &str,
    opening: SpaceOpening,
) -> Result<(SpaceLease, VaultOpenResult), CommandError> {
    let _write = crate::storage::source_mutation::begin_write()
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    let total = Instant::now();
    append_startup_trace(app, "initialize_vault", &format!("start path={path}"));
    if let Some(open) = state.spaces.by_root(Path::new(path)) {
        let lease = state.spaces.lease(open.vault_id());
        if let Some(result) = reuse_open_space(app, state, lease.space(), path, total)? {
            return Ok((lease, result));
        }
    }

    // A known space whose identity file is in iCloud opens at once, for
    // reading, by the identity the list of spaces gives its folder; nothing
    // writes it until the file is read (SPEC_VAULT_LIFECYCLE.md, П22а).
    // A space already open and written in this process is never taken back
    // to reading: its session read the identity (a damaged index reopens it).
    if let Some(presumed) = presumed_opening_at(app, Path::new(path)).filter(|presumed| {
        !layout_space_id(&presumed.vault)
            .and_then(|id| state.spaces.get(&id))
            .is_some_and(|open| open.root().is_some() && !open.identity_presumed())
    }) {
        return open_presumed(app, state, path, presumed, total);
    }
    let vault = resolve_runtime_vault_layout(app, Path::new(path), opening)?;
    let vault_id = layout_space_id(&vault).ok_or_else(|| {
        CommandError::Internal(format!("the space at {path} has no identity"))
    })?;
    let lease = state.spaces.lease(&vault_id);
    let space = Arc::clone(lease.space());
    let _opening = space
        .opening
        .lock()
        .map_err(|_| CommandError::Internal("space opening mutex poisoned".into()))?;
    // Another tab may have opened it while this one waited.
    if let Some(result) = reuse_open_space(app, state, &space, path, total)? {
        return Ok((lease, result));
    }
    // A space opened for reading by its presumed identity did none of the
    // opening's writes: the opening that reads the identity does them.
    let first_opening = space.root().is_none() || space.identity_presumed();
    append_startup_trace(
        app,
        "initialize_vault",
        &format!(
            "mkdir thumbs={} audio={}",
            vault.thumbs_dir().display(),
            vault.audio_dir().display()
        ),
    );
    // Opening the space starts a new cloud-wait session: Х17 reasons in
    // sessions, and a quiet one is itself a signal (Х21). A space leased
    // again within its grace period, or reopened after a move, continues the
    // session it has (SPEC_TABS.md, В9). Best effort.
    if first_opening {
        if let Err(error) = crate::storage::cloud_waits::begin_session(
            vault.derived_root(),
            &crate::util::now_iso8601(),
        ) {
            log::warn!("failed to open a cloud-wait session: {error:#}");
        }
    }
    let bootstrapped_thumbs_from_legacy = bootstrap_local_thumbs_from_legacy(&vault)?;
    // The former conflict resolution kept replaced notes in a folder of the
    // derived store nobody saw: they go to the Trash, where the person can
    // see them (SPEC_ICLOUD_CONFLICTS.md, ВК8). Best effort.
    match crate::storage::vault_conflicts::retire_conflicts_archive(vault.derived_root()) {
        Ok(0) => {}
        Ok(count) => log::info!("moved {count} former conflict archive entries to the Trash"),
        Err(error) => log::warn!("the former conflict archive stays: {error:#}"),
    }

    // Create the synced vault metadata dir and the local derived caches.
    std::fs::create_dir_all(vault.thumbs_dir())
        .map_err(|e| CommandError::Internal(format!("failed to create dirs: {e}")))?;
    std::fs::create_dir_all(vault.audio_dir())
        .map_err(|e| CommandError::Internal(format!("failed to create dirs: {e}")))?;
    std::fs::create_dir_all(vault.mine_dir())
        .map_err(|e| CommandError::Internal(format!("failed to create Mine metadata dir: {e}")))?;

    if bootstrapped_thumbs_from_legacy {
        append_startup_trace(
            app,
            "initialize_vault",
            &format!(
                "bootstrapped_local_thumbs legacy={} derived={} elapsed_ms={}",
                vault.legacy_thumbs_dir().display(),
                vault.thumbs_dir().display(),
                total.elapsed().as_millis()
            ),
        );
    }

    // Expand asset protocol scope for the vault root plus derived caches.
    // Recursive scope is required because Obsidian-compatible vaults may keep
    // notes and media in subfolders.
    app.asset_protocol_scope()
        .allow_directory(vault.root(), true)
        .map_err(|e| CommandError::Internal(format!("failed to allow vault root: {e}")))?;
    append_startup_trace(
        app,
        "initialize_vault",
        &format!(
            "asset_scope root elapsed_ms={}",
            total.elapsed().as_millis()
        ),
    );
    app.asset_protocol_scope()
        .allow_directory(vault.thumbs_dir(), true)
        .map_err(|e| CommandError::Internal(format!("failed to allow thumbs dir: {e}")))?;
    append_startup_trace(
        app,
        "initialize_vault",
        &format!(
            "asset_scope thumbs elapsed_ms={}",
            total.elapsed().as_millis()
        ),
    );
    app.asset_protocol_scope()
        .allow_directory(vault.audio_dir(), true)
        .map_err(|e| CommandError::Internal(format!("failed to allow audio dir: {e}")))?;
    append_startup_trace(
        app,
        "initialize_vault",
        &format!(
            "asset_scope audio elapsed_ms={}",
            total.elapsed().as_millis()
        ),
    );

    // Open or create database
    let db_started = Instant::now();
    let (vault, conn, indexed) =
        db::open_vault_index(vault).map_err(|error| CommandError::Internal(error.to_string()))?;
    let root_watch_layout = vault.clone();
    let derived_store_ready = db::index_is_ready(&conn)?;
    append_startup_trace(
        app,
        "initialize_vault",
        &format!(
            "db_open indexed={} elapsed_ms={}",
            indexed,
            db_started.elapsed().as_millis()
        ),
    );
    append_startup_trace(app, "startup", "milestone=local_snapshot_opened");

    // Prepare OS and database resources before the short publication boundary.
    let watcher_started = Instant::now();
    let prepared_watcher = match watch::start_watching(app, &vault) {
        Ok(w) => {
            append_startup_trace(
                app,
                "initialize_vault",
                &format!(
                    "watcher_started elapsed_ms={}",
                    watcher_started.elapsed().as_millis()
                ),
            );
            Some(w)
        }
        Err(e) => {
            log::warn!("failed to start file watcher: {e:#}");
            append_startup_trace(
                app,
                "initialize_vault",
                &format!(
                    "watcher_failed elapsed_ms={} err={:#}",
                    watcher_started.elapsed().as_millis(),
                    e
                ),
            );
            None
        }
    };

    let opened = VaultOpenResult::opened(space.vault_id(), indexed, derived_store_ready, &vault);
    space.publish(VaultState { conn, vault }, prepared_watcher);
    // Switching away can miss watcher events for this vault. Every selection
    // therefore invalidates the in-memory clean generation; the existing local
    // snapshot remains readable while one background pass catches up.
    if derived_store_ready {
        state.freshness.mark_committed_snapshot_available(path);
    }
    state.freshness.mark_dirty(path);
    append_startup_trace(
        app,
        "initialize_vault",
        &format!(
            "done path={} indexed={} total_elapsed_ms={}",
            path,
            indexed,
            total.elapsed().as_millis()
        ),
    );

    start_index_metadata_backfill(app.clone(), path.to_string());
    // Videos finished while this space was not reachable come in now (Ф9).
    crate::source_video_download::adopt_kept_downloads(app.clone(), root_watch_layout);
    if space.claim_root_watch() {
        watch_space_root(app, Arc::clone(&space));
    }
    drop(_opening);

    Ok((lease, opened))
}

/// A known space opened by the identity the list of spaces gives its
/// folder, while the folder's `.mine/vault-id` is in iCloud
/// (SPEC_VAULT_LIFECYCLE.md, П22а): its layout, its ready index open for
/// reading, and how many elements the index holds.
struct PresumedOpening {
    vault: VaultLayout,
    conn: rusqlite::Connection,
    indexed: usize,
}

/// [`presume_opening`] with the app's list of spaces and derived stores.
fn presumed_opening_at(app: &AppHandle, root: &Path) -> Option<PresumedOpening> {
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return None;
    };
    let vaults_dir = derived_stores_dir(app)?;
    presume_opening(&cfg, &vaults_dir, root)
}

/// Whether the folder `root` can open at once by the identity the list of
/// spaces `cfg` gives it, with the derived stores in `vaults_dir`
/// (SPEC_VAULT_LIFECYCLE.md, П22а). Reads nothing it would wait for and
/// writes nothing. `None` when the opening must read the identity first, as
/// before: the identity file is here (reading it waits for nothing), the
/// folder has no record with an identity, the store of that identity served
/// another folder, it has no ready index of the current schema, or the
/// write layout is in iCloud without this Mac's copy.
fn presume_opening(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: &Path,
    root: &Path,
) -> Option<PresumedOpening> {
    let base = VaultLayout::new(root.to_path_buf());
    if !crate::storage::cloud_files::is_content_offloaded(&base.vault_id_path()) {
        return None;
    }
    let vault_id = crate::space_registry::record_at(cfg, &root.to_string_lossy())?.vault_id?;
    if !crate::space_registry::is_space_id(&vault_id) {
        return None;
    }
    let derived_root = vaults_dir.join(&vault_id);
    if !crate::space_registry::store_served(&derived_root, root) {
        return None;
    }
    let vault = VaultLayout::with_derived_root(root.to_path_buf(), derived_root);
    let write_layout = files::peek_vault_write_layout(&vault)?;
    let vault = db::existing_selected_index(&vault.with_write_layout(write_layout)).ok()??;
    let conn = db::open_read_only(&vault.index_db_path()).ok()?;
    if !db::index_is_ready(&conn).ok()? {
        return None;
    }
    let indexed: i64 = conn
        .query_row("SELECT COUNT(*) FROM elements", [], |row| row.get(0))
        .ok()?;
    Some(PresumedOpening {
        vault,
        conn,
        indexed: usize::try_from(indexed).ok()?,
    })
}

/// Open the space at `path` for reading by its presumed identity
/// (SPEC_VAULT_LIFECYCLE.md, П22а): publish the read-only session, ask
/// iCloud for the identity file and settle the identity once it is read.
/// Nothing else of the opening runs here: every step of it that writes runs
/// when the identity is settled and the space opens the full way.
fn open_presumed(
    app: &AppHandle,
    state: &AppState,
    path: &str,
    presumed: PresumedOpening,
    total: Instant,
) -> Result<(SpaceLease, VaultOpenResult), CommandError> {
    let PresumedOpening { vault, conn, indexed } = presumed;
    let vault_id = layout_space_id(&vault).ok_or_else(|| {
        CommandError::Internal(format!("the space at {path} has no identity"))
    })?;
    let lease = state.spaces.lease(&vault_id);
    let space = Arc::clone(lease.space());
    let _opening = space
        .opening
        .lock()
        .map_err(|_| CommandError::Internal("space opening mutex poisoned".into()))?;
    if let Some(result) = reuse_open_space(app, state, &space, path, total)? {
        return Ok((lease, result));
    }
    // The pictures and audio the index names are read through the asset
    // protocol; allowing them is no write.
    for (directory, what) in [
        (vault.root(), "vault root"),
        (&vault.thumbs_dir(), "thumbs dir"),
        (&vault.audio_dir(), "audio dir"),
    ] {
        app.asset_protocol_scope()
            .allow_directory(directory, true)
            .map_err(|e| CommandError::Internal(format!("failed to allow {what}: {e}")))?;
    }
    let identity = vault.vault_id_path();
    crate::storage::icloud_downloads::request_downloads([identity.as_path()]);
    let opened = VaultOpenResult::opened(space.vault_id(), indexed, true, &vault);
    space.publish_presumed(VaultState { conn, vault });
    // The index is the last good snapshot; its pass waits for the identity.
    state.freshness.mark_committed_snapshot_available(path);
    state.freshness.mark_dirty(path);
    log::info!("opened {path} for reading; its identity file is in iCloud and is settled when it arrives");
    append_startup_trace(
        app,
        "initialize_vault",
        &format!(
            "presumed path={} indexed={} total_elapsed_ms={}",
            path,
            indexed,
            total.elapsed().as_millis()
        ),
    );
    append_startup_trace(app, "startup", "milestone=local_snapshot_opened");
    if space.claim_root_watch() {
        watch_space_root(app, Arc::clone(&space));
    }
    settle_identity_when_read(app, Arc::clone(&space), identity);
    drop(_opening);
    Ok((lease, opened))
}

/// Read the identity file of a space opened by its presumed identity,
/// waiting for iCloud as the opening used to, on a thread of its own: the
/// feed is open meanwhile. The read waits for the download rather than
/// asking again and again (SPEC_CLOUD_STORAGE.md, О1). When it ends, the
/// identity is settled at once. A read that fails, offline, is followed by
/// the folder watch, which settles the identity once the file is here.
fn settle_identity_when_read(app: &AppHandle, space: Arc<OpenSpace>, identity: PathBuf) {
    let host = AppSpaceRoot(app.clone());
    let spawned = std::thread::Builder::new()
        .name("space-identity".into())
        .spawn(move || {
            if let Err(cause) = read_identity_file(&identity, CloudRead::Wait) {
                log::info!("the identity is settled when it arrives: {cause}");
            }
            if space.is_closed() {
                return;
            }
            if let Ok(layout) = space.layout() {
                settle_presumed_identity(&host, &space, &layout);
            }
        });
    if let Err(error) = spawned {
        log::warn!("cannot read the identity of the space in the background: {error}");
    }
}

/// What the folder's own identity file says of the identity a space was
/// opened by (SPEC_VAULT_LIFECYCLE.md, П22а).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PresumedIdentity {
    /// The file is still in iCloud, or cannot tell yet.
    Pending,
    /// The file names the same space, and П22 finds the folder is it.
    Confirmed,
    /// The folder is another space, a copy with its own identity, or none.
    Contradicted,
}

/// Read the identity of the space `vault` presumes, without waiting for
/// iCloud, and judge it by the rule of copy and move (П22, Д2.1, Д2.3).
fn presumed_identity(vault: &VaultLayout, vault_id: &str) -> PresumedIdentity {
    use crate::space_registry::{read_identity, IdentityUnreadable};
    if crate::storage::cloud_files::is_content_offloaded(&vault.vault_id_path()) {
        return PresumedIdentity::Pending;
    }
    match read_identity(vault.root(), CloudRead::NoWait) {
        Ok(Some(found)) if found == vault_id => {
            match identity_claim(vault.root(), vault.derived_root(), vault_id, CloudRead::NoWait) {
                IdentityClaim::Owned | IdentityClaim::Adopted => PresumedIdentity::Confirmed,
                IdentityClaim::Undecided { .. } => PresumedIdentity::Pending,
                IdentityClaim::Copy { .. } => PresumedIdentity::Contradicted,
            }
        }
        Err(IdentityUnreadable::InCloud { .. }) => PresumedIdentity::Pending,
        Ok(_) | Err(IdentityUnreadable::Unreadable { .. }) => PresumedIdentity::Contradicted,
    }
}

/// Settle the identity of `space`, opened by its presumed identity and
/// serving `vault`: confirmed, the space opens the full way and may be
/// written. A space whose identity is read already counts as confirmed.
fn settle_presumed_identity(host: &impl SpaceRootHost, space: &OpenSpace, vault: &VaultLayout) -> PresumedIdentity {
    if !space.identity_presumed() {
        return PresumedIdentity::Confirmed;
    }
    match presumed_identity(vault, space.vault_id()) {
        PresumedIdentity::Confirmed => match host.confirm_identity(space) {
            Ok(()) => PresumedIdentity::Confirmed,
            Err(error) => {
                log::warn!("the space at {} stays open for reading: {error}", vault.root().display());
                PresumedIdentity::Pending
            }
        },
        other => other,
    }
}

/// How often the open space's folder is checked for still being there.
const SPACE_ROOT_CHECK_INTERVAL: std::time::Duration = std::time::Duration::from_secs(2);
/// How often the folder of a space reported unavailable is looked for: a
/// look reads the identity of every folder beside the old path, so it runs
/// less often than the check of a folder that is there.
const LOST_SPACE_CHECK_INTERVAL: std::time::Duration = std::time::Duration::from_secs(10);

/// Watch the open space's folder itself (SPEC_VAULT_LIFECYCLE.md, П15, П30).
///
/// The file watcher reports what happens inside the folder; a rename of the
/// folder itself only looks like every file vanishing. One cheap check every
/// [`SPACE_ROOT_CHECK_INTERVAL`] asks the root guard whether the folder is
/// still this space. When it is not, the space is looked for beside its old
/// path by identity and reopened there, or the unavailable screen is shown.
/// After that the watch goes on looking, every [`LOST_SPACE_CHECK_INTERVAL`]:
/// a drive plugged back in or a folder renamed back brings the space back to
/// its tabs (SPEC_DEEP_AUDIT.md, Е2.13). Until 13.10.2026 the watch ended
/// with the loss, and the tabs stayed on the unavailable screen.
///
/// The watch belongs to the open space and lives as long as it does
/// (SPEC_TABS.md, В9): a choice made in a tab never ends it, and following a
/// move or reporting a loss reaches only the tabs showing this space. The
/// tabs that chose another space meanwhile are not bound to it, so nothing
/// is reopened over their choice (`SPEC_AUDIT_FIXES.md`, В2.1).
fn watch_space_root(app: &AppHandle, space: Arc<OpenSpace>) {
    let host = AppSpaceRoot(app.clone());
    let spawned = std::thread::Builder::new()
        .name("space-root-watch".into())
        .spawn(move || {
            let mut lost = false;
            loop {
                std::thread::sleep(if lost { LOST_SPACE_CHECK_INTERVAL } else { SPACE_ROOT_CHECK_INTERVAL });
                let state = {
                    let _look = space.root_look.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                    if lost {
                        check_lost_space(&host, &space)
                    } else {
                        check_space_root(&host, &space)
                    }
                };
                if !keeps_watching(&state) {
                    break;
                }
                lost = is_lost(&state);
            }
            // The next opening of this space watches its folder again.
            space.release_root_watch();
        });
    if let Err(error) = spawned {
        log::warn!("cannot watch the space folder: {error}");
    }
}

/// What watching the open space's folder needs from the app. Tests stand in
/// for the windows and for opening a space.
trait SpaceRootHost {
    /// Where the space last seen at `path` stands now (Ф8, П30).
    fn locate(&self, path: &str) -> Located;
    /// Reopen `space` at `to`, recording its move from `from`, and tell the
    /// tabs showing it and the bars naming it.
    fn reopen_moved(&self, space: &OpenSpace, from: &str, to: &str) -> Result<(), CommandError>;
    /// Reopen `space` in its own folder, back after it was reported
    /// unavailable, and tell the tabs showing it.
    fn reopen_returned(&self, space: &OpenSpace, path: &str) -> Result<(), CommandError>;
    /// Tell the tabs showing `space` it is not there.
    fn announce_unavailable(&self, space: &OpenSpace, lost: &UnavailableVault);
    /// The folder's identity file names the space `space` was opened by for
    /// reading: open it the full way, so it may be written, and run the
    /// pass of its opening (SPEC_VAULT_LIFECYCLE.md, П22а).
    fn confirm_identity(&self, space: &OpenSpace) -> Result<(), CommandError>;
}

/// The running app as the host of the watch.
struct AppSpaceRoot(AppHandle);

impl AppSpaceRoot {
    /// Open `space` at `to` again and tell its tabs and the settings window
    /// where it lives: the tabs reopen their route there (В73).
    fn reopen_at(&self, space: &OpenSpace, to: &str) -> Result<String, CommandError> {
        let state = self.0.state::<AppState>();
        let to = canonical_space_path(to)?;
        // The same identity leases the same owner, which takes the session
        // at the folder; the tabs keep their own leases.
        let (lease, _) = initialize_vault(&self.0, &state, &to, SpaceOpening::Restored)?;
        drop(lease);
        space_events::emit_to_space_and_settings(
            &self.0,
            space.vault_id(),
            "space-moved",
            SpaceMovedPayload {
                vault_id: space.vault_id().to_string(),
                path: to.clone(),
            },
        );
        Ok(to)
    }
}

impl SpaceRootHost for AppSpaceRoot {
    fn locate(&self, path: &str) -> Located {
        locate_saved_space(&self.0, path)
    }

    fn reopen_moved(&self, space: &OpenSpace, from: &str, to: &str) -> Result<(), CommandError> {
        record_moved_space(&self.0, from, to);
        let to = self.reopen_at(space, to)?;
        if load_saved_vault_path(&self.0)
            .is_some_and(|saved| crate::space_registry::same_path(&saved, from))
        {
            save_vault_path(&self.0, &to);
        }
        // Every bar with a tab of the space names it by its new folder, the
        // unloaded tabs too (SPEC_DEEP_AUDIT.md, Е2.24).
        crate::tabs::space_renamed(&self.0, space.vault_id());
        Ok(())
    }

    fn reopen_returned(&self, space: &OpenSpace, path: &str) -> Result<(), CommandError> {
        self.reopen_at(space, path).map(|_| ())
    }

    fn confirm_identity(&self, space: &OpenSpace) -> Result<(), CommandError> {
        let path = space
            .root()
            .ok_or(CommandError::NoVault)?
            .to_string_lossy()
            .into_owned();
        let state = self.0.state::<AppState>();
        let (lease, _) = initialize_vault(&self.0, &state, &path, SpaceOpening::Restored)?;
        drop(lease);
        // The tabs asked for the opening's pass while the identity was not
        // read; it runs now.
        start_background_sync(self.0.clone(), path).map(|_| ())
    }

    fn announce_unavailable(&self, space: &OpenSpace, lost: &UnavailableVault) {
        space_events::emit_to_space_and_settings(
            &self.0,
            space.vault_id(),
            "space-unavailable",
            lost.clone(),
        );
    }
}

/// `space-moved`: the space `vault_id` now lives at `path` (SPEC_TABS.md,
/// В73).
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct SpaceMovedPayload {
    pub vault_id: String,
    pub path: String,
}

/// What one look at the open space's folder decided.
#[derive(Debug, Clone, PartialEq, Eq)]
enum RootWatch {
    /// The folder is there and is this space: keep watching.
    Watching,
    /// The space closed: the watch ends without acting.
    Retired,
    /// The space moved and opened at this path.
    Followed(String),
    /// The space is nowhere to be found, and its tabs were told.
    Unavailable,
    /// The space reported unavailable is still nowhere to be found.
    StillLost,
    /// The space reported unavailable is back in its folder and reopened.
    Returned,
}

/// Whether the folder watch goes on after `state`: until the space closes.
/// After a followed move the open space serves the new folder, and a second
/// rename of it is the same case (П30; measured 03.10.2026, the watch ended
/// after the first move). After a loss the watch looks for the space to come
/// back (Е2.13).
fn keeps_watching(state: &RootWatch) -> bool {
    !matches!(state, RootWatch::Retired)
}

/// Whether the space is reported unavailable after `state`.
fn is_lost(state: &RootWatch) -> bool {
    matches!(state, RootWatch::Unavailable | RootWatch::StillLost)
}

/// One look at the folder of the open space.
fn check_space_root(host: &impl SpaceRootHost, space: &OpenSpace) -> RootWatch {
    if space.is_closed() {
        return RootWatch::Retired;
    }
    let Ok(layout) = space.layout() else {
        return RootWatch::Retired;
    };
    // The look that checks the folder settles a presumed identity too, once
    // the file is here: no other timer asks (SPEC_VAULT_LIFECYCLE.md, П22а).
    // A contradicted one is a folder that is not this space.
    if space.identity_presumed()
        && settle_presumed_identity(host, space, &layout) != PresumedIdentity::Contradicted
    {
        return RootWatch::Watching;
    }
    if !crate::storage::root_guard::root_gone(&layout) {
        return RootWatch::Watching;
    }
    handle_space_root_lost(host, space, &layout)
}

/// One look for a space reported unavailable: back in its folder, or found
/// moved beside it; otherwise nothing is reported again (Е2.13).
fn check_lost_space(host: &impl SpaceRootHost, space: &OpenSpace) -> RootWatch {
    if space.is_closed() {
        return RootWatch::Retired;
    }
    let Ok(layout) = space.layout() else {
        return RootWatch::Retired;
    };
    let path = layout.root().to_string_lossy().into_owned();
    if !crate::storage::root_guard::root_gone(&layout) {
        return match host.reopen_returned(space, &path) {
            Ok(()) => RootWatch::Returned,
            Err(error) => {
                log::warn!("cannot reopen the space back at {path}: {error}");
                RootWatch::StillLost
            }
        };
    }
    if let Located::Moved { path: moved, .. } = host.locate(&path) {
        match host.reopen_moved(space, &path, &moved) {
            Ok(()) => return RootWatch::Followed(moved),
            Err(error) => log::warn!("cannot reopen the moved space at {moved}: {error}"),
        }
    }
    RootWatch::StillLost
}

/// Why the folder at `root` is not the space: not there or not readable, or
/// there and readable but without this space's identity, its identity file
/// gone or another space's (Е2.13). Until 13.10.2026 the last case said the
/// folder was missing while it stood at its path.
fn lost_reason(root: &Path) -> UnavailableVaultReason {
    unavailable_reason(root).unwrap_or(UnavailableVaultReason::NotThisSpace)
}

/// The open space's folder is gone or is another space now: follow the
/// space to where it moved, or report it unavailable to its tabs.
fn handle_space_root_lost(host: &impl SpaceRootHost, space: &OpenSpace, layout: &VaultLayout) -> RootWatch {
    let root = layout.root();
    let path = root.to_string_lossy().into_owned();
    log::warn!("space folder is no longer there: {path}");
    if let Located::Moved { path: moved, .. } = host.locate(&path) {
        match host.reopen_moved(space, &path, &moved) {
            Ok(()) => return RootWatch::Followed(moved),
            Err(error) => log::warn!("cannot reopen the moved space at {moved}: {error}"),
        }
    }
    if space.is_closed() {
        return RootWatch::Retired;
    }
    let lost = UnavailableVault {
        reason: lost_reason(root),
        vault_id: layout_space_id(layout),
        path,
    };
    host.announce_unavailable(space, &lost);
    RootWatch::Unavailable
}

/// The identity of the space `layout` serves, from the derived store named
/// after it; readable after the folder itself is gone.
fn layout_space_id(layout: &VaultLayout) -> Option<String> {
    layout
        .derived_root()
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| crate::space_registry::is_space_id(name))
        .map(str::to_string)
}

/// Rename the folder of the known space `vault_id` where it stands
/// (SPEC_VAULT_LIFECYCLE.md, П33). The space follows its folder as after a
/// rename in the Finder (П30), at once; one no tab shows changes its address
/// in the list alone.
#[tauri::command(async)]
pub fn rename_space_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: String,
    name: String,
) -> Result<(), CommandError> {
    let name = crate::domain::vault::typed_folder_name(&name)
        .map_err(|reason| CommandError::NameRefused(reason.into()))?;
    // What is typed in the space's notes is written before its folder moves.
    edit_sessions::flush(&app, &edit_sessions::FlushScope::Space(vault_id.clone()));
    let _write = crate::storage::source_mutation::begin_write()
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    if let Some(space) = state.spaces.get(&vault_id).filter(|space| space.root().is_some()) {
        space.may_write()?;
        return rename_open_space(&AppSpaceRoot(app), &space, &name);
    }
    let serde_json::Value::Object(cfg) = load_config(&app) else {
        return Err(CommandError::NoVault);
    };
    let record = crate::space_registry::records(&cfg)
        .into_iter()
        .find(|record| record.vault_id.as_deref() == Some(vault_id.as_str()))
        .ok_or(CommandError::NoVault)?;
    if !crate::space_registry::is_available(&record) {
        return Err(CommandError::Internal(format!("the space's folder is not there: {}", record.path)));
    }
    let to = rename_folder(Path::new(&record.path), &name)?;
    record_moved_space(&app, &record.path, &to.to_string_lossy());
    crate::tabs::space_renamed(&app, &vault_id);
    Ok(())
}

/// Rename the folder of the open `space` and reopen it there.
fn rename_open_space(host: &impl SpaceRootHost, space: &OpenSpace, name: &str) -> Result<(), CommandError> {
    let _look = space.root_look.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let (from, to) = {
        // No command of the space writes while its folder moves.
        let session = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let from = session.as_ref().ok_or(CommandError::NoVault)?.vault.root().to_path_buf();
        let to = rename_folder(&from, name)?;
        (from.to_string_lossy().into_owned(), to.to_string_lossy().into_owned())
    };
    if from == to {
        return Ok(());
    }
    // The folder has its new name whatever comes next: a space that could not
    // be reopened there is found by its watch.
    if let Err(error) = host.reopen_moved(space, &from, &to) {
        log::warn!("cannot reopen the renamed space at {to}: {error}");
    }
    Ok(())
}

/// Give `folder` the name `name` where it stands; answers its new path.
fn rename_folder(folder: &Path, name: &str) -> Result<PathBuf, CommandError> {
    let to = folder.with_file_name(name);
    if to == folder {
        return Ok(to);
    }
    // Its own name in other letter case finds the folder itself where the
    // disk ignores case, and is free.
    if std::fs::symlink_metadata(&to).is_ok() && !files::names_same_entry(folder, &to) {
        return Err(CommandError::NameRefused(format!(
            "A file or folder named \"{name}\" already exists."
        )));
    }
    // The system itself puts a folder in the place of nothing but an empty
    // one, so what appears there after the check is not lost.
    std::fs::rename(folder, &to)
        .map_err(|error| CommandError::Internal(format!("cannot rename the folder: {error}")))?;
    Ok(to)
}

/// Legacy derived stores may predate the current preview/feed metadata
/// columns. Backfill `preview_manifest`, `thumb_format` / `thumb_mtime`, and
/// `feed_playback` in the background so feed contracts recover without
/// blocking startup.
fn start_index_metadata_backfill(app: AppHandle, path: String) {
    let app_for_thread = app.clone();
    let path_for_thread = path.clone();
    let _ = std::thread::Builder::new()
        .name(format!("index-meta-backfill-{}", path))
        .spawn(move || {
            let Ok(_write)=crate::storage::source_mutation::begin_write() else {return;};
            let vault =
                match resolve_runtime_vault_layout(
                    &app_for_thread,
                    Path::new(&path_for_thread),
                    SpaceOpening::Restored,
                ) {
                    Ok(vault) => vault,
                    Err(err) => {
                        log::warn!(
                            "index metadata backfill layout failed for {}: {}",
                            path_for_thread,
                            err
                        );
                        append_startup_trace(
                            &app_for_thread,
                            "index_metadata_backfill",
                            &format!("layout_failed path={} err={}", path_for_thread, err),
                        );
                        return;
                    }
                };
            let (mut vault, mut conn) = match db::open_vault_index(vault.clone()) {
                Ok((selected, conn, _)) => {
                    if let Err(error) = super::state::adopt_recovered_projection(&app_for_thread, &vault, selected.clone(), ()) {
                        log::warn!("backfill index adoption skipped: {error}");
                        return;
                    }
                    (selected, conn)
                }
                Err(err) => {
                    log::warn!(
                        "index metadata backfill db open failed for {}: {:#}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("db_open_failed path={} err={:#}", path_for_thread, err),
                    );
                    return;
                }
            };

            // Opening a space with no index starts its first pass here, before
            // the feed asks: the pass counts out loud, as one the feed starts
            // would, or the opening notice gets no number (О13; Х28).
            let coordinator = &app_for_thread.state::<AppState>().freshness;
            let freshness = if coordinator.awaits_first_generation(&path_for_thread) {
                let emit_progress = sync_progress_emitter(&app_for_thread, path_for_thread.clone());
                coordinator.reconcile_with_progress(&vault, &emit_progress)
            } else {
                coordinator.reconcile(&vault)
            };
            if let Some(recovered) = freshness.recovered_vault {
                if let Err(error) = super::state::adopt_recovered_projection(&app_for_thread, &vault, recovered.clone(), ()) {
                    log::warn!("backfill recovery adoption skipped: {error}");
                    return;
                }
                conn = match db::open_or_create(&recovered.index_db_path()) {
                    Ok(conn) => conn,
                    Err(error) => { log::warn!("backfill recovered index open failed: {error:#}"); return; }
                };
                vault = recovered;
            }
            if let Err(error) = freshness.result {
                log::warn!(
                    "index metadata backfill freshness failed for {}: {}",
                    path_for_thread,
                    error
                );
            }

            let media_updated = match index::backfill_media_index(&conn, &vault) {
                Ok(updated) => updated,
                Err(err) => {
                    log::warn!("media index backfill failed for {}: {:#}", path_for_thread, err);
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("media_failed path={} err={:#}", path_for_thread, err),
                    );
                    return;
                }
            };
            let collections_updated = match index::backfill_collection_index(&conn, &vault) {
                Ok(updated) => updated,
                Err(err) => {
                    log::warn!(
                        "collection index backfill failed for {}: {:#}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("collections_failed path={} err={:#}", path_for_thread, err),
                    );
                    return;
                }
            };
            // Element associations derived by older rules, or never: a failure
            // leaves them unshown, not wrong, and the next pass retries.
            let associations_updated =
                match crate::storage::element_associations::backfill_association_index(&conn, &vault) {
                    Ok(updated) => updated,
                    Err(err) => {
                        log::warn!(
                            "association index backfill failed for {}: {:#}",
                            path_for_thread,
                            err
                        );
                        append_startup_trace(
                            &app_for_thread,
                            "index_metadata_backfill",
                            &format!("associations_failed path={} err={:#}", path_for_thread, err),
                        );
                        0
                    }
                };
            // A staging directory may only belong to a save happening right
            // now, so anything older is a leftover from a crash between the
            // upload and the element. Age is the whole test: the previous sweep
            // asked whether the element's media still existed in the vault, which
            // made the cache keep copies of files the user had deleted, for
            // ever. Failure is never fatal — this only reclaims disk space.
            // Existing vaults have full thumbnails and no levels; the graph
            // and the sidebar read levels now. One pass writes what is
            // missing, and later launches only walk the directory. The same
            // pass rewrites levels that predate rule П6 and lost the alpha of
            // a text placeholder — those exist, so nothing else would.
            let filled = thumbnails::backfill_thumb_levels(&vault);
            if filled > 0 {
                log::info!("wrote thumbnail levels for {} elements in {}", filled, path_for_thread);
                append_startup_trace(
                    &app_for_thread,
                    "thumb_level_backfill",
                    &format!("written={} path={}", filled, path_for_thread),
                );
            }

            match clipper_uploads::sweep_stale_pending_uploads(
                &vault,
                clipper_uploads::STALE_UPLOAD_AGE,
            ) {
                Ok(0) => {}
                Ok(removed) => {
                    log::info!(
                        "removed {} committed clipper staging directories for {}",
                        removed,
                        path_for_thread
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "clipper_upload_sweep",
                        &format!("removed={} path={}", removed, path_for_thread),
                    );
                }
                Err(err) => log::warn!(
                    "clipper staging sweep failed for {}: {:#}",
                    path_for_thread,
                    err
                ),
            }
            let preview_updated = match index::backfill_missing_preview_manifest(&conn) {
                Ok(updated) => updated,
                Err(err) => {
                    log::warn!(
                        "preview manifest backfill failed for {}: {:#}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("preview_failed path={} err={:#}", path_for_thread, err),
                    );
                    return;
                }
            };
            let thumb_updated = match index::backfill_missing_thumb_metadata(&conn, &vault) {
                Ok(updated) => updated,
                Err(err) => {
                    log::warn!(
                        "thumb metadata backfill failed for {}: {:#}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("thumb_failed path={} err={:#}", path_for_thread, err),
                    );
                    return;
                }
            };
            let playback_updated = match index::backfill_missing_feed_playback(&conn, &vault) {
                Ok(updated) => updated,
                Err(err) => {
                    log::warn!(
                        "feed playback backfill failed for {}: {:#}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("playback_failed path={} err={:#}", path_for_thread, err),
                    );
                    return;
                }
            };
            let preview_text_updated = match index::backfill_missing_preview_text(&conn, &vault) {
                Ok(updated) => updated,
                Err(err) => {
                    log::warn!(
                        "preview text backfill failed for {}: {:#}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("preview_text_failed path={} err={:#}", path_for_thread, err),
                    );
                    return;
                }
            };
            let search_updated = match search_engine::warm_search_index_with_default_provider(&conn)
            {
                Ok(updated) => updated,
                Err(err) => {
                    log::warn!(
                        "search index backfill failed for {}: {:#}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "index_metadata_backfill",
                        &format!("search_failed path={} err={:#}", path_for_thread, err),
                    );
                    0
                }
            };

            let total_updated = media_updated
                + collections_updated
                + associations_updated
                + preview_updated
                + thumb_updated
                + playback_updated
                + preview_text_updated
                + search_updated;
            if let Err(error) = schedule_preview_reconcile(
                &app_for_thread,
                vault,
                std::iter::empty::<String>(),
                true,
            ) {
                log::warn!(
                    "failed to schedule startup preview reconciliation for {}: {}",
                    path_for_thread,
                    error
                );
            }
            if total_updated == 0 {
                append_startup_trace(
                    &app_for_thread,
                    "index_metadata_backfill",
                    &format!("noop path={}", path_for_thread),
                );
                return;
            }

            log::info!(
                "index metadata backfill: media={} collections={} associations={} preview={} thumb={} playback={} preview_text={} search={} for {}",
                media_updated,
                collections_updated,
                associations_updated,
                preview_updated,
                thumb_updated,
                playback_updated,
                preview_text_updated,
                search_updated,
                path_for_thread,
            );
            append_startup_trace(
                &app_for_thread,
                "index_metadata_backfill",
                &format!(
                    "updated path={} media={} collections={} associations={} preview={} thumb={} playback={} preview_text={} search={}",
                    path_for_thread,
                    media_updated,
                    collections_updated,
                    associations_updated,
                    preview_updated,
                    thumb_updated,
                    playback_updated,
                    preview_text_updated,
                    search_updated
                ),
            );
            crate::commands::space_events::emit_to_space_path(
                &app_for_thread,
                &path,
                "vault-changed",
                VaultChangedPayload::from_outside(path_for_thread.clone()),
            );
        });
}

/// Create a callback that emits "vault-changed" when background thumbnails finish.
fn thumbs_done_cb(app: AppHandle, path: String) -> Box<dyn FnOnce() + Send> {
    Box::new(move || {
        if !app.state::<AppState>().is_open_root(Path::new(&path)) {
            return;
        }
        log::info!("background thumbnails done, notifying frontend");
        crate::commands::space_events::emit_to_space_path(&app, &path.clone(), "vault-changed", VaultChangedPayload::from_outside(path));
    })
}

fn start_background_sync(app: AppHandle, path: String) -> Result<bool, CommandError> {
    // A pass writes the index: none before the identity is read (П22а).
    if app
        .state::<AppState>()
        .spaces
        .by_root(Path::new(&path))
        .is_some_and(|space| space.identity_presumed())
    {
        return Ok(false);
    }
    let write = crate::storage::source_mutation::begin_write()
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    append_startup_trace(&app, "start_vault_sync", &format!("request path={path}"));
    let app_state = app.state::<AppState>();
    app_state.freshness.mark_dirty(&path);
    if !app_state.try_start_sync(&path)? {
        append_startup_trace(
            &app,
            "start_vault_sync",
            &format!("already_running path={path}"),
        );
        return Ok(false);
    }

    let sync_path = path.clone();
    let app_for_thread = app.clone();
    let path_for_thread = path.clone();
    match std::thread::Builder::new()
        .name(format!("vault-sync-{}", sync_path))
        .spawn(move || {
            let _write = write;
            let total = Instant::now();
            let vault =
                match resolve_runtime_vault_layout(
                    &app_for_thread,
                    Path::new(&path_for_thread),
                    SpaceOpening::Restored,
                ) {
                    Ok(vault) => vault,
                    Err(err) => {
                        log::error!(
                            "failed to resolve runtime vault layout for {}: {}",
                            path_for_thread,
                            err
                        );
                        crate::commands::space_events::emit_to_space_path(
                            &app_for_thread,
                            &path_for_thread,
                            "vault-sync-finished",
                            VaultSyncFinishedPayload {
                                path: path_for_thread.clone(),
                                indexed: 0,
                                errors: 0,
                                error: Some(err.to_string()),
                            },
                        );
                        let _ = app_for_thread
                            .state::<AppState>()
                            .abort_sync(&path_for_thread);
                        return;
                    }
                };
            crate::commands::space_events::emit_to_space_path(
                &app_for_thread,
                &path_for_thread,
                "vault-sync-started",
                VaultSyncStartedPayload {
                    path: path_for_thread.clone(),
                },
            );
            append_startup_trace(
                &app_for_thread,
                "vault_sync_thread",
                &format!("start path={}", path_for_thread),
            );

            let mut vault = match db::open_vault_index(vault.clone()) {
                Ok((selected, conn, _)) => {
                    drop(conn);
                    if let Err(error) = super::state::adopt_recovered_projection(
                        &app_for_thread,
                        &vault,
                        selected.clone(),
                        (),
                    ) {
                        log::warn!("sync index adoption skipped: {error}");
                        let _ = app_for_thread
                            .state::<AppState>()
                            .abort_sync(&path_for_thread);
                        return;
                    }
                    selected
                }
                Err(err) => {
                    log::error!("failed to open db for sync {}: {:#}", path_for_thread, err);
                    append_startup_trace(
                        &app_for_thread,
                        "vault_sync_thread",
                        &format!("db_open_failed path={} err={:#}", path_for_thread, err),
                    );
                    crate::commands::space_events::emit_to_space_path(
                        &app_for_thread,
                        &path_for_thread,
                        "vault-sync-finished",
                        VaultSyncFinishedPayload {
                            path: path_for_thread.clone(),
                            indexed: 0,
                            errors: 0,
                            error: Some(format!("{:#}", err)),
                        },
                    );
                    let _ = app_for_thread
                        .state::<AppState>()
                        .abort_sync(&path_for_thread);
                    return;
                }
            };
            let sync_state = app_for_thread.state::<AppState>();
            // A new generator version deletes nothing: earlier previews stay
            // on screen as outdated and the passes below rebuild them
            // (SPEC_THUMBNAILS.md, П8).
            match crate::storage::thumbnails::adopt_generator_version(&vault) {
                Ok(true) => append_startup_trace(
                    &app_for_thread,
                    "vault_sync_thread",
                    &format!(
                        "thumb_generator_adopted path={} elapsed_ms={}",
                        path_for_thread,
                        total.elapsed().as_millis()
                    ),
                ),
                Ok(false) => {}
                // The previews are rebuilt once in this run all the same
                // (SPEC_DEEP_AUDIT.md, Е5.15); the next opening records it.
                Err(error) => log::warn!("{error:#}"),
            }
            let final_result = loop {
                if let Err(err) = sync_state.begin_sync_pass(&path_for_thread) {
                    break Err(err);
                }
                // Numbers instead of an endless spinner (О13): every 25th
                // file and the final one — enough for a live bar, cheap
                // enough to be free on small spaces.
                let emit_progress =
                    sync_progress_emitter(&app_for_thread, path_for_thread.clone());
                let outcome = sync_state
                    .freshness
                    .reconcile_with_progress(&vault, &emit_progress);
                if let Some(recovered) = outcome.recovered_vault {
                    if let Err(error) = super::state::adopt_recovered_projection(
                        &app_for_thread,
                        &vault,
                        recovered.clone(),
                        (),
                    ) {
                        break Err(error);
                    }
                    vault = recovered;
                }
                let result = match outcome.result {
                    Ok(report) => Ok(ScanResult {
                        indexed: report.upserted.len(),
                        errors: report.errors.len(),
                    }),
                    Err(error) => Err(anyhow::anyhow!(error)),
                };
                match result {
                    Ok(scan) => match sync_state.complete_sync_pass(&path_for_thread) {
                        Ok(true) => {
                            append_startup_trace(
                                &app_for_thread,
                                "vault_sync_thread",
                                &format!(
                                    "dirty_during_sync path={} rerun elapsed_ms={}",
                                    path_for_thread,
                                    total.elapsed().as_millis()
                                ),
                            );
                            continue;
                        }
                        Ok(false) => break Ok(scan),
                        Err(err) => break Err(err),
                    },
                    Err(err) => break Err(CommandError::Internal(format!("{:#}", err))),
                }
            };

            match final_result {
                Ok(scan) => {
                    if let Some(space) = sync_state.spaces.by_root(vault.root()) {
                        space.mark_opening_synced();
                    }
                    // Reconciliation reads source documents into the index.
                    // Never recreate documents from cached channel rows here:
                    // doing so duplicates nested collections and resurrects deletions.
                    // After the DB side is consistent, run a thumb_sweep so
                    // that thumbs are refreshed for elements whose media was
                    // edited externally (e.g. iCloud sync from another
                    // device) without touching the `.md` mtime — which
                    // incremental_scan correctly skips but that would
                    // otherwise leave the sidebar showing a stale version.
                    // The folder of elements moves, once, or a space moved
                    // already is settled, before the passes of pictures
                    // start: they then list the elements under their new
                    // paths and find their pictures where the rows name them
                    // (SPEC_ELEMENT_NAMING.md, ЭН7.2, ЭН7.5). On 26.11.2026 a
                    // sweep that started first made 801 pictures again.
                    super::element_folder::at_opening(&app_for_thread, &vault);
                    // The notes of the earlier form are converted in the
                    // background, after the folder is where it stays: the
                    // pass keeps each note's time and previews, so the
                    // passes of pictures below find nothing to make for
                    // them (SPEC_NOTE_BODY_CONTENT.md, МТ9.3, МТ9.6, МТ9.7).
                    super::note_format::at_opening(&app_for_thread, &vault);
                    match start_thumbnail_sweep(&app_for_thread, &sync_state, vault.clone()) {
                        Ok(count) => append_startup_trace(
                            &app_for_thread,
                            "vault_sync_thread",
                            &format!(
                                "thumb_sweep path={} queued={} elapsed_ms={}",
                                path_for_thread,
                                count,
                                total.elapsed().as_millis()
                            ),
                        ),
                        Err(err) => {
                            log::warn!("thumb_sweep failed for {}: {:#}", path_for_thread, err)
                        }
                    }
                    // The index is up to the files: the order of collections
                    // is read, restored or moved from the pages
                    // (SPEC_COLLECTION_ORDER.md, КП11, КП12, КП14).
                    super::collection_order::after_opening(&app_for_thread, &vault);
                    // The opening's pass is followed by a conflict check of
                    // the whole space (SPEC_ICLOUD_CONFLICTS.md, ВК4).
                    super::conflicts::schedule_conflict_check(
                        &app_for_thread,
                        &vault,
                        crate::storage::icloud_conflicts::CheckScope::Full,
                    );
                    if let Err(error) = schedule_preview_reconcile(
                        &app_for_thread,
                        vault.clone(),
                        std::iter::empty::<String>(),
                        true,
                    ) {
                        log::warn!(
                            "failed to schedule sync preview reconciliation for {}: {}",
                            path_for_thread,
                            error
                        );
                    }
                    append_startup_trace(
                        &app_for_thread,
                        "vault_sync_thread",
                        &format!(
                            "done path={} indexed={} errors={} elapsed_ms={}",
                            path_for_thread,
                            scan.indexed,
                            scan.errors,
                            total.elapsed().as_millis()
                        ),
                    );
                    crate::commands::space_events::emit_to_space_path(
                        &app_for_thread,
                        &path_for_thread,
                        "vault-sync-finished",
                        VaultSyncFinishedPayload {
                            path: path_for_thread.clone(),
                            indexed: scan.indexed,
                            errors: scan.errors,
                            error: None,
                        },
                    );
                }
                Err(err) => {
                    log::error!(
                        "background vault sync failed for {}: {}",
                        path_for_thread,
                        err
                    );
                    append_startup_trace(
                        &app_for_thread,
                        "vault_sync_thread",
                        &format!(
                            "failed path={} elapsed_ms={} err={}",
                            path_for_thread,
                            total.elapsed().as_millis(),
                            err
                        ),
                    );
                    let _ = sync_state.abort_sync(&path_for_thread);
                    crate::commands::space_events::emit_to_space_path(
                        &app_for_thread,
                        &path_for_thread,
                        "vault-sync-finished",
                        VaultSyncFinishedPayload {
                            path: path_for_thread.clone(),
                            indexed: 0,
                            errors: 0,
                            error: Some(err.to_string()),
                        },
                    );
                }
            }
        }) {
        Ok(_handle) => Ok(true),
        Err(err) => {
            let _ = app.state::<AppState>().abort_sync(&path);
            Err(CommandError::Internal(format!(
                "failed to spawn vault sync thread: {err}"
            )))
        }
    }
}

fn resolve_runtime_vault_layout(
    app: &AppHandle,
    root: &Path,
    opening: SpaceOpening,
) -> Result<VaultLayout, CommandError> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::Internal(format!("failed to resolve app data dir: {e}")))?;
    resolve_space_layout(&crate::space_registry::vaults_dir(&app_data), root, opening)
}

/// The layout of the space at `root`, its derived store under `vaults_dir`
/// and its index slot. A space the person chose may be created here; a
/// space the app restores must already carry its identity.
fn resolve_space_layout(
    vaults_dir: &Path,
    root: &Path,
    opening: SpaceOpening,
) -> Result<VaultLayout, CommandError> {
    let _write = crate::storage::source_mutation::begin_write()
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    // The folder becomes a space, or is found to be one, by the rule every
    // choice of a folder follows (`space_registry`, «A folder the person
    // chose»). A copied folder carries the original's identity (П22): the id
    // travels in `.mine/vault-id`, so two folders would claim one derived
    // store and silently write into one index and one cache. The recorded
    // owner path settles it: the same space alive there — this is a copy and
    // it gets its own identity; no such space there — this is the same space
    // after a move, and it inherits everything. The app may wait for iCloud
    // to tell; an identity it still cannot read decides nothing.
    let vault_id = match opening {
        SpaceOpening::Chosen => {
            crate::space_registry::make_chosen_folder_a_space(root, vaults_dir, CloudRead::Wait)
        }
        SpaceOpening::Restored => {
            let base = VaultLayout::new(root.to_path_buf());
            match crate::space_registry::existing_identity(&base, CloudRead::Wait) {
                Ok(Some(id)) => {
                    crate::space_registry::settle_identity_claim(root, vaults_dir, id, CloudRead::Wait)
                        .map_err(Into::into)
                }
                Ok(None) => {
                    return Err(CommandError::Internal(format!(
                        "{} holds no space identity; only choosing the folder makes it a space",
                        root.display()
                    )))
                }
                Err(error) => Err(error),
            }
        }
    }
    .map_err(|error| chosen_folder_error(root, error))?;
    let derived_root = vaults_dir.join(&vault_id);
    record_owner_path(&derived_root, root);
    let vault = VaultLayout::with_derived_root(root.to_path_buf(), derived_root);
    let write_layout = load_opening_write_layout(&vault)?;
    db::resolve_vault_index(vault.with_write_layout(write_layout))
        .map_err(|error| CommandError::Internal(error.to_string()))
}

/// Why a folder was not opened as a space, as a command answers it. An
/// identity that cannot be read refuses the open with its own error, and
/// nothing is written over it (`SPEC_AUDIT_FIXES.md`, Д2.1).
pub(crate) fn chosen_folder_error(
    root: &Path,
    error: crate::space_registry::ChosenFolderError,
) -> CommandError {
    match error {
        crate::space_registry::ChosenFolderError::Unreadable(cause) => {
            log::warn!("space at {} not opened: {cause}", root.display());
            CommandError::SpaceIdentityUnreadable {
                path: root.to_string_lossy().into_owned(),
            }
        }
        other => CommandError::Internal(other.to_string()),
    }
}

/// Use the same strict layout reader as capture and CLI; invalid settings
/// must not silently redirect writes to a different folder. Never waits for
/// iCloud (SPEC_CLOUD_STORAGE.md, Х12).
fn load_write_layout(vault: &VaultLayout) -> Result<VaultWriteLayout, CommandError> {
    files::load_vault_write_layout(vault)
        .map_err(|error| CommandError::Internal(format!("invalid write layout: {error:#}")))
}

/// [`load_write_layout`] for opening a space, which may wait for iCloud: a
/// layout this Mac has no copy of yet is brought down; with a copy, the copy
/// answers at once. Read with the space's own derived store, where this
/// Mac's copy is kept.
fn load_opening_write_layout(vault: &VaultLayout) -> Result<VaultWriteLayout, CommandError> {
    files::load_vault_write_layout_waiting(vault)
        .map_err(|error| CommandError::Internal(format!("invalid write layout: {error:#}")))
}

fn save_write_layout(vault: &VaultLayout, layout: &VaultWriteLayout) -> Result<(), CommandError> {
    let _write = crate::storage::source_mutation::begin_write()
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    // The file names the folder of elements by the key `elements` only
    // (SPEC_ELEMENT_NAMING.md, ЭН5.1, ЭН6.3).
    let raw = serde_json::to_vec_pretty(layout)
        .map_err(|e| CommandError::Internal(format!("failed to serialize write layout: {e}")))?;
    std::fs::create_dir_all(vault.mine_dir())
        .map_err(|e| CommandError::Internal(format!("failed to create Mine metadata dir: {e}")))?;
    files::write_atomically(&vault.write_layout_path(), &raw)
        .map_err(|e| CommandError::Internal(format!("failed to save write layout: {e:#}")))?;
    // Reading it back leaves this Mac's copy of the new layout, for when
    // iCloud takes the file away (SPEC_CLOUD_STORAGE.md, Х12).
    load_write_layout(vault).map(|_| ())
}

pub(crate) fn derived_store_root(app: &AppHandle, vault_id: &str) -> Result<PathBuf, CommandError> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::Internal(format!("failed to resolve app data dir: {e}")))?;
    Ok(app_data.join("vaults").join(vault_id))
}

fn bootstrap_local_thumbs_from_legacy(vault: &VaultLayout) -> Result<bool, CommandError> {
    let _write = crate::storage::source_mutation::begin_write()
        .map_err(|error| CommandError::Internal(error.to_string()))?;
    let source = vault.legacy_thumbs_dir();
    let target = vault.thumbs_dir();
    if !source.exists() {
        return Ok(false);
    }

    if target.exists() {
        let mut entries = target.read_dir().map_err(|e| {
            CommandError::Internal(format!(
                "failed to inspect local thumb cache {}: {e}",
                target.display()
            ))
        })?;
        if entries.next().is_some() {
            return Ok(false);
        }
    } else {
        std::fs::create_dir_all(&target).map_err(|e| {
            CommandError::Internal(format!(
                "failed to create local thumb cache {}: {e}",
                target.display()
            ))
        })?;
    }

    let mut copied_any = false;
    for entry in std::fs::read_dir(&source).map_err(|e| {
        CommandError::Internal(format!(
            "failed to read legacy thumb cache {}: {e}",
            source.display()
        ))
    })? {
        let entry = entry.map_err(|e| {
            CommandError::Internal(format!(
                "failed to enumerate legacy thumb cache {}: {e}",
                source.display()
            ))
        })?;
        let source_path = entry.path();
        if !source_path.is_file() {
            continue;
        }
        let target_path = target.join(entry.file_name());
        std::fs::copy(&source_path, &target_path).map_err(|e| {
            CommandError::Internal(format!(
                "failed to copy legacy thumb {} -> {}: {e}",
                source_path.display(),
                target_path.display()
            ))
        })?;
        copied_any = true;
    }

    Ok(copied_any)
}

// ─── Config persistence ─────────────────────────────────────────────────────

/// The app settings file, through its one owner (SPEC_VAULT_LIFECYCLE.md, П28).
pub(crate) fn app_config(app: &AppHandle) -> Option<crate::app_config::AppConfig> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| crate::app_config::AppConfig::in_dir(&dir))
}

/// The settings for reading. An unreadable file reads as empty here, which
/// is safe because nothing written goes through this value: every change
/// goes through [`update_config`], which refuses to write over it.
pub(crate) fn load_config(app: &AppHandle) -> serde_json::Value {
    let Some(config) = app_config(app) else {
        return serde_json::json!({});
    };
    match config.read() {
        Ok(map) => serde_json::Value::Object(map),
        Err(error) => {
            log::warn!("{error}");
            serde_json::json!({})
        }
    }
}

/// Change the settings: only the fields `change` touches, under the shared
/// lock, never over a file that cannot be read.
pub(crate) fn update_config<T>(
    app: &AppHandle,
    change: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>) -> T,
) -> Result<T, CommandError> {
    let config = app_config(app)
        .ok_or_else(|| CommandError::Internal("app data directory is unavailable".into()))?;
    config
        .update(change)
        .map_err(|error| CommandError::Internal(error.to_string()))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

/// Record the opened space in the registry, by its identity (П16, П26).
fn save_vault_path(app: &AppHandle, path: &str) {
    let id = crate::space_registry::read_space_id(Path::new(path));
    let now = now_ms();
    let result = update_config(app, |cfg| match &id {
        Some(id) => crate::space_registry::record_open(cfg, id, path, now),
        None => crate::space_registry::record_path_only(cfg, path),
    });
    if let Err(error) = result {
        log::warn!("failed to record the opened space {path}: {error}");
    }
}

/// Record the space `vault_id`, opened at `path`, as the space opened last
/// (П16, П26). The identity is the one the tab was bound to, not one read
/// back from the folder: the tab bar names the tab by it (SPEC_TABS.md, В47).
fn record_opened_space(app: &AppHandle, vault_id: &str, path: &str) {
    let now = now_ms();
    let result = update_config(app, |cfg| crate::space_registry::record_open(cfg, vault_id, path, now));
    if let Err(error) = result {
        log::warn!("failed to record the opened space {path}: {error}");
    }
}

/// Load the saved vault path from the config file.
fn load_saved_vault_path(app: &AppHandle) -> Option<String> {
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return None;
    };
    crate::space_registry::current_path(&cfg)
}

/// The spaces that can be opened right now, canonical and without repeats.
pub(crate) fn load_known_vaults(app: &AppHandle) -> Vec<String> {
    let serde_json::Value::Object(cfg) = load_config(app) else {
        return Vec::new();
    };
    let mut unique: Vec<String> = Vec::new();
    for status in crate::space_registry::statuses_in(&cfg, derived_stores_dir(app).as_deref()) {
        if !status.available {
            continue;
        }
        if let Ok(canonical) = canonical_space_path(&status.record.path) {
            if !unique.contains(&canonical) {
                unique.push(canonical);
            }
        }
    }
    unique
}

/// Bring spaces lost from the list back from their derived stores (П27),
/// and follow a space renamed beside its old path (П30). Runs before the
/// saved space is resolved at startup; both are no-ops when nothing is lost.
pub(crate) fn repair_space_registry(app: &AppHandle) {
    let Some(config) = app_config(app) else {
        return;
    };
    let vaults_dir = crate::space_registry::vaults_dir(config.app_data_dir());
    let recover = || {
        config.update(|cfg| crate::space_registry::recover_from_derived_stores(cfg, &vaults_dir))
    };
    // Damaged settings are set aside by the first attempt, which then starts
    // over from clean ones: the list comes back in this launch, not the next
    // (SPEC_AUDIT_FIXES.md, А6.6).
    let outcome = match recover() {
        Err(crate::app_config::AppConfigError::Damaged { kept, .. }) => {
            log::warn!("damaged settings kept at {}; recovering the space list", kept.display());
            recover()
        }
        other => other,
    };
    match outcome {
        Ok(0) => {}
        Ok(added) => log::info!("recovered {added} space(s) from their derived stores"),
        Err(error) => log::warn!("space registry recovery skipped: {error}"),
    }
}

/// The saved space was found under another path: that path becomes the one
/// to open next time too. The record that stood for it at `from` follows it,
/// a record without an identity included, which learns it from the folder
/// the space was found in: finding it there proved it (В2.2).
fn record_moved_space(app: &AppHandle, from: &str, to: &str) {
    let recorded = match load_config(app) {
        serde_json::Value::Object(cfg) => {
            crate::space_registry::record_at(&cfg, from).and_then(|record| record.vault_id)
        }
        _ => None,
    };
    let Some(id) = recorded.or_else(|| crate::space_registry::read_space_id(Path::new(to))) else {
        return;
    };
    let now = now_ms();
    match update_config(app, |cfg| crate::space_registry::record_moved(cfg, &id, from, to, now)) {
        Ok(()) => log::info!("space {id} moved from {from} to {to}"),
        Err(error) => log::warn!("cannot record the move of space {id} to {to}: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_write_reports_failure_instead_of_claiming_success() {
        let root = tempfile::tempdir().unwrap();
        let valid = crate::app_config::AppConfig::in_dir(root.path());
        valid
            .update(|cfg| cfg.insert("shortcut_overrides".into(), serde_json::json!({})))
            .unwrap();
        assert!(valid.path().is_file());

        let blocked_parent = root.path().join("not_a_directory");
        std::fs::write(&blocked_parent, b"file").unwrap();
        let result = crate::app_config::AppConfig::in_dir(&blocked_parent)
            .update(|cfg| cfg.insert("shortcut_overrides".into(), serde_json::json!({})));
        assert!(result.is_err());
    }

    #[cfg(unix)]
    #[test]
    fn aliases_identify_one_space_root() {
        let root = tempfile::tempdir().unwrap();
        let alias_parent = tempfile::tempdir().unwrap();
        let alias = alias_parent.path().join("alias");
        std::os::unix::fs::symlink(root.path(), &alias).unwrap();
        let canonical = canonical_space_path(root.path().to_str().unwrap()).unwrap();
        assert_eq!(
            canonical_space_path(alias.to_str().unwrap()).unwrap(),
            canonical
        );
        assert!(crate::space_registry::same_path(
            alias.to_str().unwrap(),
            root.path().to_str().unwrap()
        ));
        // A path-only record under the alias becomes the space's record.
        let other = tempfile::tempdir().unwrap();
        let mut cfg = serde_json::Map::new();
        cfg.insert(
            "known_vaults".into(),
            serde_json::json!([other.path().to_str().unwrap(), alias.to_str().unwrap()]),
        );
        crate::space_registry::record_open(&mut cfg, "cea575682e5a4018991c0097fbedff66", &canonical, 1);
        assert_eq!(
            cfg["known_vaults"],
            serde_json::json!([other.path().to_str().unwrap(), canonical])
        );
    }

    #[test]
    fn generation_selection_preserves_legacy_sqlite_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let derived = dir.path().join("derived");
        let vault = VaultLayout::with_derived_root(root.clone(), derived);
        std::fs::create_dir_all(vault.legacy_arena_dir()).unwrap();
        std::fs::write(vault.legacy_index_db_path(), b"legacy-db").unwrap();
        std::fs::write(
            format!("{}-wal", vault.legacy_index_db_path().display()),
            b"legacy-wal",
        )
        .unwrap();
        std::fs::write(
            format!("{}-shm", vault.legacy_index_db_path().display()),
            b"legacy-shm",
        )
        .unwrap();

        let selected = db::resolve_vault_index(vault.clone()).unwrap();
        assert!(selected.index_db_path().exists());
        assert_eq!(
            std::fs::read(vault.legacy_index_db_path()).unwrap(),
            b"legacy-db"
        );
        assert_eq!(
            std::fs::read(format!("{}-wal", vault.legacy_index_db_path().display())).unwrap(),
            b"legacy-wal"
        );
        assert_eq!(
            std::fs::read(format!("{}-shm", vault.legacy_index_db_path().display())).unwrap(),
            b"legacy-shm"
        );
        assert_eq!(
            db::resolve_vault_index(vault).unwrap().index_db_path(),
            selected.index_db_path()
        );
    }

    #[test]
    fn bootstrap_local_thumbs_from_legacy_copies_thumb_cache_once() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let derived = dir.path().join("derived");
        let vault = VaultLayout::with_derived_root(root.clone(), derived);
        std::fs::create_dir_all(vault.legacy_thumbs_dir()).unwrap();
        std::fs::write(vault.legacy_thumbs_dir().join("alpha.jpg"), b"jpg").unwrap();
        std::fs::write(vault.legacy_thumbs_dir().join(".format-version"), b"3").unwrap();

        assert!(bootstrap_local_thumbs_from_legacy(&vault).unwrap());
        assert_eq!(
            std::fs::read(vault.thumbs_dir().join("alpha.jpg")).unwrap(),
            b"jpg"
        );
        assert_eq!(
            std::fs::read(vault.thumbs_dir().join(".format-version")).unwrap(),
            b"3"
        );
        assert!(!bootstrap_local_thumbs_from_legacy(&vault).unwrap());
    }

    #[test]
    fn selecting_generation_keeps_legacy_identity_cache_and_unknown_history() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        let derived = dir.path().join("derived");
        let vault = VaultLayout::with_derived_root(root.clone(), derived);
        std::fs::create_dir_all(vault.legacy_thumbs_dir()).unwrap();
        std::fs::create_dir_all(vault.legacy_arena_dir().join("conflicts-archive")).unwrap();
        std::fs::write(vault.legacy_vault_id_path(), b"legacy-id").unwrap();
        std::fs::write(vault.legacy_index_db_path(), b"db").unwrap();
        std::fs::write(
            PathBuf::from(format!("{}-wal", vault.legacy_index_db_path().display())),
            b"wal",
        )
        .unwrap();
        std::fs::write(vault.legacy_thumbs_dir().join("alpha.jpg"), b"jpg").unwrap();

        db::resolve_vault_index(vault.clone()).unwrap();

        assert!(vault.legacy_vault_id_path().exists());
        assert!(vault.legacy_index_db_path().exists());
        assert!(vault.legacy_arena_dir().join("cache").exists());
        assert!(vault.legacy_arena_dir().join("conflicts-archive").exists());
    }
}

#[cfg(test)]
mod identity_claim_tests {
    use super::*;
    use crate::space_registry::{self, Located};

    const ID: &str = "cea575682e5a4018991c0097fbedff66";
    const OTHER: &str = "e7fc8f8bf1294aaa89f375ac9cfaf1b4";

    fn carry_identity(folder: &Path, id: &str) {
        std::fs::create_dir_all(folder.join(".mine")).unwrap();
        std::fs::write(folder.join(".mine/vault-id"), format!("{id}\n")).unwrap();
    }

    /// The copy rule as the app reads it: it may wait for iCloud.
    fn resolve_identity_claim(root: &Path, derived_root: &Path, vault_id: &str) -> IdentityClaim {
        identity_claim(root, derived_root, vault_id, CloudRead::Wait)
    }

    fn owner_recorded(derived_root: &Path) -> String {
        let raw = std::fs::read_to_string(space_registry::owner_path_file(derived_root)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()["path"]
            .as_str()
            .unwrap()
            .to_string()
    }

    fn derived_stores(vaults: &Path) -> Vec<String> {
        let mut ids: Vec<String> = std::fs::read_dir(vaults)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        ids.sort();
        ids
    }

    #[test]
    fn a_folder_owns_its_identity_and_a_move_adopts_it() {
        let derived = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let original = home.path().join("Mine");
        std::fs::create_dir(&original).unwrap();
        carry_identity(&original, ID);

        // Nothing recorded yet: the first open owns the identity.
        assert!(matches!(
            resolve_identity_claim(&original, derived.path(), ID),
            IdentityClaim::Owned
        ));
        record_owner_path(derived.path(), &original);
        assert!(matches!(
            resolve_identity_claim(&original, derived.path(), ID),
            IdentityClaim::Owned
        ));

        // The folder moved: the old path is gone, the identity follows it.
        let moved = home.path().join("Mine (archive)");
        std::fs::rename(&original, &moved).unwrap();
        assert!(matches!(
            resolve_identity_claim(&moved, derived.path(), ID),
            IdentityClaim::Adopted
        ));
    }

    #[test]
    fn a_live_original_makes_the_second_folder_a_copy() {
        let derived = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let original = home.path().join("Mine");
        let copy = home.path().join("Mine copy");
        carry_identity(&original, ID);
        carry_identity(&copy, ID);
        record_owner_path(derived.path(), &original);

        // The same space is alive at its recorded path: opening the twin is
        // a copy, not a move — it must not share the derived store (П22).
        match resolve_identity_claim(&copy, derived.path(), ID) {
            IdentityClaim::Copy { owner } => assert_eq!(owner, original),
            _ => panic!("a live original must make the twin a copy"),
        }
    }

    /// Д2.1: the folder where the store last served the space is there, but
    /// its identity cannot be read. Whether the second folder is a copy
    /// cannot be told: it is not opened on the original's store, and keeps
    /// its identity.
    #[test]
    fn an_original_whose_identity_cannot_be_read_never_lends_its_store() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let vaults = home.path().join("app/vaults");
        let original = home.path().join("Mine");
        let copy = home.path().join("Mine copy");
        carry_identity(&original, ID);
        carry_identity(&copy, ID);
        let first = resolve_space_layout(&vaults, &original, SpaceOpening::Restored).unwrap();
        let locked = original.join(".mine/vault-id");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();

        let opened = resolve_space_layout(&vaults, &copy, SpaceOpening::Restored);
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).unwrap();

        assert!(opened.is_err(), "the copy opened on {:?}", opened.map(|vault| vault.derived_root().to_path_buf()));
        assert_eq!(owner_recorded(first.derived_root()), original.to_string_lossy());
        assert_eq!(space_registry::read_space_id(&copy).as_deref(), Some(ID));
        assert_eq!(derived_stores(&vaults), vec![ID.to_string()]);
    }

    /// Д2.1: choosing or reopening a folder whose identity file cannot be
    /// read refuses with a typed error; the file is never written over and
    /// no derived store is made.
    #[test]
    fn a_space_whose_identity_cannot_be_read_is_refused_and_never_given_another() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let vaults = home.path().join("app/vaults");
        let folder = home.path().join("Mine");
        carry_identity(&folder, ID);
        std::fs::write(folder.join("Element.md"), "An element.\n").unwrap();
        let id_file = folder.join(".mine/vault-id");
        let before = std::fs::read(&id_file).unwrap();
        std::fs::set_permissions(&id_file, std::fs::Permissions::from_mode(0o000)).unwrap();
        let entries = |folder: &Path| {
            let mut names: Vec<String> = std::fs::read_dir(folder)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        };
        let listed = entries(&folder);

        let refusals: Vec<_> = [SpaceOpening::Chosen, SpaceOpening::Restored]
            .into_iter()
            .map(|opening| resolve_space_layout(&vaults, &folder, opening).err())
            .collect();
        let mode = std::fs::metadata(&id_file).unwrap().permissions().mode() & 0o777;
        std::fs::set_permissions(&id_file, std::fs::Permissions::from_mode(0o644)).unwrap();

        let path = folder.to_string_lossy().into_owned();
        for refused in refusals {
            assert!(
                matches!(&refused, Some(CommandError::SpaceIdentityUnreadable { path: named }) if *named == path),
                "{refused:?}"
            );
        }
        assert_eq!(mode, 0, "the identity file was replaced");
        assert_eq!(std::fs::read(&id_file).unwrap(), before);
        assert_eq!(entries(&folder), listed);
        assert!(!vaults.exists(), "a derived store was made");
    }

    #[test]
    fn a_folder_at_the_old_path_without_the_identity_is_no_original() {
        // Б2.1: after a rename, an empty folder with the old name, or another
        // space moved in under it, does not make the moved space a copy.
        let derived = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let old = home.path().join("Mine");
        let moved = home.path().join("Mine renamed");
        carry_identity(&moved, ID);
        record_owner_path(derived.path(), &old);

        std::fs::create_dir(&old).unwrap();
        assert!(matches!(
            resolve_identity_claim(&moved, derived.path(), ID),
            IdentityClaim::Adopted
        ));
        carry_identity(&old, OTHER);
        assert!(matches!(
            resolve_identity_claim(&moved, derived.path(), ID),
            IdentityClaim::Adopted
        ));
    }

    #[test]
    fn a_space_moved_while_mine_was_closed_keeps_its_identity_beside_an_empty_folder() {
        // Б2.1: quit Mine, rename A to B, create an empty A, launch.
        let home = tempfile::tempdir().unwrap();
        let vaults = home.path().join("app/vaults");
        let a = home.path().join("A");
        let b = home.path().join("B");
        std::fs::create_dir(&a).unwrap();
        carry_identity(&a, ID);
        std::fs::write(a.join("Element.md"), "An element.\n").unwrap();
        let a_path = a.to_string_lossy().into_owned();
        let b_path = b.to_string_lossy().into_owned();
        let first = resolve_space_layout(&vaults, &a, SpaceOpening::Chosen).unwrap();
        let mut cfg = serde_json::Map::new();
        space_registry::record_open(&mut cfg, ID, &a_path, 1);

        std::fs::rename(&a, &b).unwrap();
        std::fs::create_dir(&a).unwrap();

        // Launch: the saved path no longer holds the space; it is found at B.
        let found = space_registry::locate_saved(&cfg, Some(&vaults), &a_path);
        assert_eq!(found, Located::Moved { from: a_path.clone(), path: b_path.clone() });
        space_registry::record_open(&mut cfg, ID, &b_path, 2);
        // The app opens B: the same identity and the same derived store.
        assert_eq!(
            space_registry::locate_saved(&cfg, Some(&vaults), &b_path),
            Located::Here { path: b_path.clone() }
        );
        let opened = resolve_space_layout(&vaults, &b, SpaceOpening::Restored).unwrap();
        assert_eq!(space_registry::read_space_id(&b).as_deref(), Some(ID));
        assert_eq!(opened.derived_root(), first.derived_root());
        assert_eq!(opened.index_db_path(), first.index_db_path());
        assert_eq!(derived_stores(&vaults), vec![ID.to_string()]);
        assert_eq!(owner_recorded(opened.derived_root()), b_path);
        let records = space_registry::records(&cfg);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].vault_id.as_deref(), Some(ID));
        assert_eq!(records[0].path, b_path);
        // The empty folder at A is left as it was.
        assert_eq!(std::fs::read_dir(&a).unwrap().count(), 0);

        // The next launch opens B again, in place.
        assert_eq!(
            space_registry::locate_saved(&cfg, Some(&vaults), &b_path),
            Located::Here { path: b_path.clone() }
        );
        let again = resolve_space_layout(&vaults, &b, SpaceOpening::Restored).unwrap();
        assert_eq!(again.derived_root(), first.derived_root());
        assert_eq!(derived_stores(&vaults), vec![ID.to_string()]);
    }

    #[test]
    fn an_old_listing_never_turns_an_empty_folder_into_a_space() {
        // Б2.2: settings from before the registry list A; the space X opened
        // there is now B, and A is an empty folder. The launch finds X at B;
        // A gets no identity and no folders.
        let home = tempfile::tempdir().unwrap();
        let vaults = home.path().join("app/vaults");
        let a = home.path().join("A");
        let b = home.path().join("B");
        std::fs::create_dir(&a).unwrap();
        carry_identity(&a, ID);
        let first = resolve_space_layout(&vaults, &a, SpaceOpening::Chosen).unwrap();
        std::fs::rename(&a, &b).unwrap();
        std::fs::create_dir(&a).unwrap();
        let a_path = a.to_string_lossy().into_owned();
        let b_path = b.to_string_lossy().into_owned();
        let mut cfg = serde_json::Map::new();
        cfg.insert("known_vaults".into(), serde_json::json!([a_path.clone()]));
        cfg.insert("vault_path".into(), serde_json::json!(a_path.clone()));

        assert_eq!(
            space_registry::locate_saved(&cfg, Some(&vaults), &a_path),
            Located::Moved { from: a_path.clone(), path: b_path.clone() }
        );
        let opened = resolve_space_layout(&vaults, &b, SpaceOpening::Restored).unwrap();
        assert_eq!(opened.derived_root(), first.derived_root());
        // Even asked directly, reopening A does not make it a space.
        assert!(resolve_space_layout(&vaults, &a, SpaceOpening::Restored).is_err());
        assert_eq!(std::fs::read_dir(&a).unwrap().count(), 0);
        assert_eq!(derived_stores(&vaults), vec![ID.to_string()]);
    }

    /// Г2.1: space A was open at P. A's folder was deleted and space B now
    /// stands at P; the person chooses P. A's session must not be reused: P
    /// opens as B, with B's own derived store, and the folder watch then
    /// finds the space it expects there.
    #[test]
    fn choosing_a_path_another_space_took_opens_that_space_not_the_old_session() {
        let home = tempfile::tempdir().unwrap();
        let vaults = home.path().join("app/vaults");
        let p = home.path().join("P");
        std::fs::create_dir(&p).unwrap();
        carry_identity(&p, ID);
        let session_a = resolve_space_layout(&vaults, &p, SpaceOpening::Chosen).unwrap();
        assert!(session_serves(&session_a, &p), "A, still at P, reuses its session");

        std::fs::remove_dir_all(&p).unwrap();
        std::fs::create_dir(&p).unwrap();
        carry_identity(&p, OTHER);

        assert!(!session_serves(&session_a, &p), "A's session was reused for B");
        let opened = resolve_space_layout(&vaults, &p, SpaceOpening::Chosen).unwrap();
        assert_eq!(opened.derived_root(), vaults.join(OTHER));
        assert_ne!(opened.index_db_path(), session_a.index_db_path());
        assert!(session_serves(&opened, &p));
        assert!(!crate::storage::root_guard::root_gone(&opened));

        // A's folder deleted and nothing at P: no session to reuse either.
        std::fs::remove_dir_all(&p).unwrap();
        assert!(!session_serves(&session_a, &p));
    }

    /// The settings window chooses the folders of a space no tab has open:
    /// by the list, and only in a folder that carries the space's identity.
    #[test]
    fn a_listed_space_gives_its_folders_without_a_tab() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap();
        let vaults = root.join("vaults");
        let folder = root.join("Notes");
        std::fs::create_dir_all(folder.join(".mine")).unwrap();
        std::fs::write(folder.join(".mine/vault-id"), "notes\n").unwrap();
        let mut cfg = serde_json::Map::new();
        space_registry::record_open(&mut cfg, "notes", &folder.to_string_lossy(), 1);

        let vault = listed_space_layout(&cfg, &vaults, "notes").unwrap();
        assert_eq!((vault.root(), vault.derived_root()), (folder.as_path(), vaults.join("notes").as_path()));
        let chosen = VaultWriteLayout {
            elements: "Elements".into(),
            media: "Files/Pictures".into(),
            collections: String::new(),
        };
        save_write_layout(&vault, &chosen).unwrap();
        assert_eq!(load_opening_write_layout(&vault).unwrap(), chosen);

        assert!(matches!(listed_space_layout(&cfg, &vaults, "other"), Err(CommandError::NoVault)));
        // Another space stands in the folder now: nothing of it is read as
        // the listed one's.
        std::fs::write(folder.join(".mine/vault-id"), "stranger\n").unwrap();
        assert!(matches!(listed_space_layout(&cfg, &vaults, "notes"), Err(CommandError::NoVault)));
    }

    /// 30.11.2026: a folder added with Settings > Spaces > Add Space was
    /// listed without an identity, so the app, which reopens a space only by
    /// its identity (Ф8), had nothing to open. Listed by the rule every
    /// choice follows, it opens like a space chosen in the switcher.
    #[test]
    fn a_folder_added_in_settings_opens_like_one_chosen_in_the_switcher() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap();
        let app = root.join("app");
        let vaults = space_registry::vaults_dir(&app);
        let (added, chosen) = (root.join("Added"), root.join("Chosen"));
        std::fs::create_dir(&added).unwrap();
        std::fs::create_dir(&chosen).unwrap();
        let settings = crate::app_config::AppConfig::in_dir(&app);

        let listed = space_registry::list_chosen_folder(&settings, &added.to_string_lossy()).unwrap();
        let switcher = resolve_space_layout(&vaults, &chosen, SpaceOpening::Chosen).unwrap();

        let id = space_registry::read_space_id(&added).expect("the folder added in settings has an identity");
        let entries = |folder: &Path| {
            let mut names: Vec<String> = std::fs::read_dir(folder)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        };
        assert_eq!(entries(&added), entries(&chosen));
        assert_eq!(entries(&added.join(".mine")), entries(&chosen.join(".mine")));
        assert_eq!(load_write_layout(&VaultLayout::new(added.clone())).unwrap(), *switcher.write_layout());

        // The app reopens it by identity, and choosing it changes nothing.
        let restored = resolve_space_layout(&vaults, &added, SpaceOpening::Restored).unwrap();
        assert_eq!(restored.derived_root(), vaults.join(&id));
        let again = resolve_space_layout(&vaults, &added, SpaceOpening::Chosen).unwrap();
        assert_eq!(again.derived_root(), restored.derived_root());
        assert_eq!(space_registry::read_space_id(&added).as_deref(), Some(id.as_str()));
        let cfg = settings.read().unwrap();
        assert_eq!(
            space_registry::locate_saved(&cfg, Some(&vaults), &listed.path),
            Located::Here { path: listed.path.clone() }
        );
    }

    #[test]
    fn only_a_chosen_folder_becomes_a_new_space() {
        let home = tempfile::tempdir().unwrap();
        let vaults = home.path().join("app/vaults");
        let folder = home.path().join("New");
        std::fs::create_dir(&folder).unwrap();

        assert!(resolve_space_layout(&vaults, &folder, SpaceOpening::Restored).is_err());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);

        let chosen = resolve_space_layout(&vaults, &folder, SpaceOpening::Chosen).unwrap();
        let id = space_registry::read_space_id(&folder).expect("a chosen folder gets an identity");
        assert_eq!(chosen.derived_root(), vaults.join(&id));
        for name in ["Elements", "Media", "Collections"] {
            assert!(folder.join(name).is_dir());
        }
    }
}

#[cfg(test)]
mod unavailable_reason_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn missing_locked_and_fine_are_three_different_answers() {
        let dir = tempfile::tempdir().unwrap();

        // Readable: not unavailable at all.
        assert_eq!(unavailable_reason(dir.path()), None);

        // Gone: missing.
        assert_eq!(
            unavailable_reason(&dir.path().join("nowhere")),
            Some(UnavailableVaultReason::Missing)
        );

        // Present but unreadable: an access problem, not a missing folder.
        let locked = dir.path().join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let reason = unavailable_reason(&locked);
        // Restore before asserting so a failure does not strand an
        // undeletable temp dir.
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(reason, Some(UnavailableVaultReason::AccessDenied));
    }
}

#[cfg(test)]
mod space_onboarding_tests {
    use super::{first_element_marker_owed, onboarding_owed, FIRST_ELEMENT_MARKER, SPACE_ONBOARDING_SIDECAR};

    #[test]
    fn onboarding_leaves_with_the_first_element_and_never_returns() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("derived");

        // A new space: nothing indexed, nothing recorded.
        assert!(onboarding_owed(&root, 0).unwrap());
        assert!(onboarding_owed(&root, 0).unwrap());

        // The first element arrives.
        assert!(!onboarding_owed(&root, 1).unwrap());

        // Every element deleted: an empty feed, not a new space (О15).
        assert!(!onboarding_owed(&root, 0).unwrap());
    }

    /// ЭН-Т6: the onboarding record and the first-element marker an earlier
    /// Mine wrote under the old names still count.
    #[test]
    fn records_written_under_the_old_names_still_count() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("derived");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(SPACE_ONBOARDING_SIDECAR), mine_core::legacy_names::LEGACY_ONBOARDING_RECORD).unwrap();
        assert!(!onboarding_owed(&root, 0).unwrap());

        assert!(first_element_marker_owed(&root));
        std::fs::write(root.join(mine_core::legacy_names::LEGACY_FIRST_ELEMENT_MARKER), b"{\"shown\":true}").unwrap();
        assert!(!first_element_marker_owed(&root));
    }

    #[test]
    fn the_first_element_marker_is_written_under_its_new_name() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FIRST_ELEMENT_MARKER), b"{\"shown\":true}").unwrap();
        assert!(!first_element_marker_owed(dir.path()));
    }
}

#[cfg(test)]
mod space_root_watch_tests {
    use super::*;
    use crate::commands::state::SpaceHost;
    use crate::space_registry::{Located, LostReason};
    use std::time::Duration;

    const ID: &str = "cea575682e5a4018991c0097fbedff66";

    fn carry_identity(folder: &Path, id: &str) {
        std::fs::create_dir_all(folder.join(".mine")).unwrap();
        std::fs::write(folder.join(".mine/vault-id"), format!("{id}\n")).unwrap();
    }

    /// The app around the watch of an open space's folder: a fixed answer
    /// to where the space went, and the openings and reports it asked for.
    struct RootHost {
        located: Located,
        reopened: std::cell::RefCell<Vec<(String, String, String)>>,
        returned: std::cell::RefCell<Vec<(String, String)>>,
        announced: std::cell::RefCell<Vec<(String, UnavailableVault)>>,
    }

    impl RootHost {
        fn new(located: Located) -> Self {
            Self {
                located,
                reopened: std::cell::RefCell::default(),
                returned: std::cell::RefCell::default(),
                announced: std::cell::RefCell::default(),
            }
        }
    }

    impl SpaceRootHost for RootHost {
        fn locate(&self, _path: &str) -> Located {
            self.located.clone()
        }

        fn reopen_moved(&self, space: &OpenSpace, from: &str, to: &str) -> Result<(), CommandError> {
            self.reopened.borrow_mut().push((
                space.vault_id().to_string(),
                from.to_string(),
                to.to_string(),
            ));
            Ok(())
        }

        fn reopen_returned(&self, space: &OpenSpace, path: &str) -> Result<(), CommandError> {
            self.returned.borrow_mut().push((space.vault_id().to_string(), path.to_string()));
            Ok(())
        }

        fn announce_unavailable(&self, space: &OpenSpace, lost: &UnavailableVault) {
            self.announced
                .borrow_mut()
                .push((space.vault_id().to_string(), lost.clone()));
        }

        fn confirm_identity(&self, space: &OpenSpace) -> Result<(), CommandError> {
            panic!("the identity of {} was read at its opening", space.vault_id());
        }
    }

    /// Space A open under `host`, its folder at `dir/A`.
    fn open_space_a(host: &SpaceHost, dir: &Path) -> (SpaceLease, String, String) {
        let root = dir.join("A");
        let moved = dir.join("A renamed").to_string_lossy().into_owned();
        let layout = VaultLayout::with_derived_root(root.clone(), dir.join("vaults").join(ID));
        let lease = host.lease(ID);
        lease.space().publish(
            VaultState {
                conn: db::open_memory().unwrap(),
                vault: layout,
            },
            None,
        );
        (lease, root.to_string_lossy().into_owned(), moved)
    }

    #[test]
    fn the_watch_follows_a_move_for_the_space_that_moved() {
        // SPEC_TABS.md, В9: the watch belongs to the open space; following a
        // move reopens that space, whichever tabs show it.
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, a, moved) = open_space_a(&spaces, dir.path());
        let host = RootHost::new(Located::Moved { from: a.clone(), path: moved.clone() });

        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Followed(moved.clone()));
        assert_eq!(*host.reopened.borrow(), vec![(ID.to_string(), a, moved)]);
        assert!(host.announced.borrow().is_empty());
    }

    #[test]
    fn a_rename_of_the_open_space_moves_its_folder_and_reopens_it_there() {
        // SPEC_VAULT_LIFECYCLE.md, П33.
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, a, moved) = open_space_a(&spaces, dir.path());
        std::fs::create_dir(&a).unwrap();
        std::fs::write(Path::new(&a).join("note.md"), "words").unwrap();
        let host = RootHost::new(Located::Here { path: a.clone() });

        rename_open_space(&host, lease.space(), "A renamed").unwrap();

        assert!(!Path::new(&a).exists());
        assert_eq!(std::fs::read_to_string(Path::new(&moved).join("note.md")).unwrap(), "words");
        assert_eq!(*host.reopened.borrow(), vec![(ID.to_string(), a, moved)]);
    }

    #[test]
    fn a_name_taken_beside_the_space_is_refused_and_nothing_moves() {
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, a, moved) = open_space_a(&spaces, dir.path());
        std::fs::create_dir(&a).unwrap();
        // An empty folder too: the system alone would replace it.
        std::fs::create_dir(&moved).unwrap();
        let host = RootHost::new(Located::Here { path: a.clone() });

        let refused = rename_open_space(&host, lease.space(), "A renamed");

        assert!(matches!(refused, Err(CommandError::NameRefused(_))), "{refused:?}");
        assert!(Path::new(&a).is_dir() && Path::new(&moved).is_dir());
        assert!(host.reopened.borrow().is_empty());
        // Its own name saves nothing.
        rename_open_space(&host, lease.space(), "A").unwrap();
        assert!(host.reopened.borrow().is_empty());
    }

    #[test]
    fn a_folder_takes_its_own_name_in_other_letters() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("work");
        std::fs::create_dir(&folder).unwrap();
        let to = rename_folder(&folder, "Work").unwrap();
        let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(names, ["Work"]);
        assert_eq!(to, dir.path().join("Work"));
    }

    #[test]
    fn the_watch_goes_on_after_a_move_or_a_loss_and_ends_only_on_close() {
        // П30: the moved space is watched at its new folder, so a second
        // rename is seen too (03.10.2026, a folder renamed twice). Е2.13: a
        // lost space is looked for until it comes back.
        assert!(keeps_watching(&RootWatch::Watching));
        assert!(keeps_watching(&RootWatch::Followed("/new".into())));
        assert!(keeps_watching(&RootWatch::Unavailable));
        assert!(keeps_watching(&RootWatch::StillLost));
        assert!(keeps_watching(&RootWatch::Returned));
        assert!(!keeps_watching(&RootWatch::Retired));
        assert!(is_lost(&RootWatch::Unavailable) && is_lost(&RootWatch::StillLost));
        assert!(!is_lost(&RootWatch::Returned) && !is_lost(&RootWatch::Followed("/new".into())));
    }

    /// Е2.13: a space lost and back in its folder comes back to its tabs; one
    /// still lost is not reported again.
    #[test]
    fn a_lost_space_comes_back_when_its_folder_does() {
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, a, _) = open_space_a(&spaces, dir.path());
        let host = RootHost::new(Located::Lost { path: a.clone(), reason: LostReason::Missing });

        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Unavailable);
        assert_eq!(check_lost_space(&host, lease.space()), RootWatch::StillLost);
        assert_eq!(host.announced.borrow().len(), 1, "a lost space was reported again");

        carry_identity(Path::new(&a), ID);
        assert_eq!(check_lost_space(&host, lease.space()), RootWatch::Returned);
        assert_eq!(*host.returned.borrow(), vec![(ID.to_string(), a)]);
    }

    /// Е2.13: a folder standing at the path without the space's identity is
    /// not reported as a folder that is not there.
    #[test]
    fn a_folder_without_its_identity_is_not_called_missing() {
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, a, _) = open_space_a(&spaces, dir.path());
        std::fs::create_dir_all(&a).unwrap();
        let host = RootHost::new(Located::Lost { path: a.clone(), reason: LostReason::Replaced });

        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Unavailable);
        assert_eq!(host.announced.borrow()[0].1.reason, UnavailableVaultReason::NotThisSpace);
    }

    #[test]
    fn an_ended_watch_is_claimed_again_by_the_next_opening() {
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, _, _) = open_space_a(&spaces, dir.path());
        assert!(lease.space().claim_root_watch());
        assert!(!lease.space().claim_root_watch());
        lease.space().release_root_watch();
        assert!(lease.space().claim_root_watch());
    }

    #[test]
    fn a_lost_space_is_reported_to_its_own_tabs() {
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, a, _) = open_space_a(&spaces, dir.path());
        let host = RootHost::new(Located::Lost { path: a.clone(), reason: LostReason::Missing });

        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Unavailable);
        assert_eq!(
            *host.announced.borrow(),
            vec![(
                ID.to_string(),
                UnavailableVault {
                    path: a,
                    reason: UnavailableVaultReason::Missing,
                    vault_id: Some(ID.to_string()),
                }
            )]
        );
    }

    #[test]
    fn a_closed_space_ends_its_watch_without_acting() {
        // В2.1 in a world of tabs: a space nobody shows any more is never
        // reopened after a move nor reported lost.
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_manual_grace();
        let (lease, _, moved) = open_space_a(&spaces, dir.path());
        let space = std::sync::Arc::clone(lease.space());
        drop(lease);
        spaces.elapse_grace();
        let host = RootHost::new(Located::Moved { from: String::new(), path: moved });

        assert_eq!(check_space_root(&host, &space), RootWatch::Retired);
        assert!(host.reopened.borrow().is_empty());
        assert!(host.announced.borrow().is_empty());
    }

    #[test]
    fn a_folder_still_there_keeps_being_watched() {
        let dir = tempfile::tempdir().unwrap();
        let spaces = SpaceHost::with_grace(Duration::from_millis(20));
        let (lease, a, _) = open_space_a(&spaces, dir.path());
        carry_identity(Path::new(&a), ID);
        let host = RootHost::new(Located::Here { path: a });
        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Watching);
        assert!(host.announced.borrow().is_empty());
    }
}

#[cfg(test)]
mod bound_space_tests {
    use super::*;
    use crate::domain::windows::TabSpace;
    use crate::space_registry;
    use std::cell::RefCell;

    const LABEL: &str = "tab-5d0f0c0a5d0f0c0a5d0f0c0a5d0f0c0a";
    const SHOWN: &str = "cea575682e5a4018991c0097fbedff66";
    const CHOSEN: &str = "0b1d6a3c9e2f4a7b8c5d1e0f2a3b4c5d";

    /// The app around a tab bound to a space: the settings file, and the
    /// name the tab bar gives the tab each time it is told. The bar names a
    /// space from the registry at that moment (`tabs::bar_state`).
    struct Host {
        cfg: RefCell<serde_json::Map<String, serde_json::Value>>,
        named: RefCell<Vec<Option<String>>>,
    }

    impl Host {
        fn new(cfg: serde_json::Map<String, serde_json::Value>) -> Self {
            Self { cfg: RefCell::new(cfg), named: RefCell::default() }
        }
    }

    impl BoundSpaceHost for Host {
        fn record_opened(&self, vault_id: &str, path: &str) {
            space_registry::record_open(&mut self.cfg.borrow_mut(), vault_id, path, 2);
        }

        fn space_shown(&self, _label: &str, vault_id: &str) {
            let paths = crate::tabs::space_paths_in(&self.cfg.borrow());
            let space = TabSpace::Space { vault_id: vault_id.to_string() };
            self.named.borrow_mut().push(crate::tabs::space_name(&space, &paths));
        }

        fn refresh_leads(&self, _vault_id: &str) {}

        fn announce_selected(&self, _label: &str, _path: &str) {}
    }

    /// A registry that knows the space the tab shows now, and the folder
    /// `Тест` on disk.
    fn setup() -> (tempfile::TempDir, serde_json::Map<String, serde_json::Value>, String) {
        let dir = tempfile::tempdir().unwrap();
        let shown = dir.path().join("Mine. Длинное название");
        let chosen = dir.path().join("Тест");
        std::fs::create_dir_all(&shown).unwrap();
        std::fs::create_dir_all(&chosen).unwrap();
        let mut cfg = serde_json::Map::new();
        space_registry::record_open(&mut cfg, SHOWN, &shown.to_string_lossy(), 1);
        (dir, cfg, chosen.to_string_lossy().into_owned())
    }

    #[test]
    fn a_space_added_for_the_first_time_is_named_in_its_tab() {
        // Add space with an empty folder, 13.10.2026: the folder became a
        // space in this choice, so the registry had no record of it yet,
        // and the tab was labelled Choose Space.
        let (_dir, cfg, chosen) = setup();
        let host = Host::new(cfg);

        show_bound_space(&host, LABEL, CHOSEN, &chosen, Some(SHOWN), true);

        assert_eq!(*host.named.borrow(), [Some("Тест".to_string())]);
    }

    #[test]
    fn a_listed_folder_without_an_identity_is_named_in_its_tab() {
        // A folder added in Settings > Spaces before 30.11.2026 is listed
        // by its path only; choosing it gives it an identity.
        let (_dir, mut cfg, chosen) = setup();
        space_registry::add_space(&mut cfg, None, &chosen);
        let host = Host::new(cfg);

        show_bound_space(&host, LABEL, CHOSEN, &chosen, Some(SHOWN), true);

        assert_eq!(*host.named.borrow(), [Some("Тест".to_string())]);
    }

    #[test]
    fn a_known_space_is_named_in_its_tab() {
        let (_dir, mut cfg, chosen) = setup();
        space_registry::record_open(&mut cfg, CHOSEN, &chosen, 1);
        let host = Host::new(cfg);

        show_bound_space(&host, LABEL, CHOSEN, &chosen, Some(SHOWN), true);

        assert_eq!(*host.named.borrow(), [Some("Тест".to_string())]);
    }

    #[test]
    fn a_restore_names_the_tab_without_recording_the_space() {
        let (_dir, mut cfg, chosen) = setup();
        space_registry::record_open(&mut cfg, CHOSEN, &chosen, 1);
        let before = cfg.clone();
        let host = Host::new(cfg);

        show_bound_space(&host, LABEL, CHOSEN, &chosen, None, false);

        assert_eq!(*host.named.borrow(), [Some("Тест".to_string())]);
        assert_eq!(*host.cfg.borrow(), before);
    }
}

#[cfg(test)]
mod presumed_identity_tests {
    //! SPEC_VAULT_LIFECYCLE.md, П22а: a known space whose `.mine/vault-id` is
    //! in iCloud opens at once for reading, and nothing writes it until the
    //! file is read.
    use super::*;
    use crate::commands::state::SpaceHost;
    use crate::space_registry::{Located, LostReason};
    use crate::storage::cloud_files::test_seam;
    use std::collections::BTreeMap;
    use std::time::SystemTime;

    const ID: &str = "4f1c2a9e8b7d4c3fa2e1d0c9b8a7f6e5";
    const OTHER: &str = "9a8b7c6d5e4f40312a1b0c9d8e7f6a5b";

    /// A space this Mac opened before: its folder carries `ID`, the list of
    /// spaces names the folder, and its derived store holds a ready index
    /// and the folder as its owner.
    struct KnownSpace {
        _dir: tempfile::TempDir,
        root: PathBuf,
        vaults: PathBuf,
        cfg: serde_json::Map<String, serde_json::Value>,
    }

    impl KnownSpace {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("NSFV");
            std::fs::create_dir_all(root.join(".mine")).unwrap();
            std::fs::write(root.join(".mine/vault-id"), format!("{ID}\n")).unwrap();
            let root = root.canonicalize().unwrap();
            let vaults = dir.path().join("vaults");
            let layout = resolve_space_layout(&vaults, &root, SpaceOpening::Restored).unwrap();
            let (_, conn, _) = db::open_vault_index(layout).unwrap();
            db::set_index_ready(&conn, true).unwrap();
            drop(conn);
            let mut cfg = serde_json::Map::new();
            crate::space_registry::record_open(&mut cfg, ID, &root.to_string_lossy(), 1);
            Self { _dir: dir, root, vaults, cfg }
        }

        fn identity_file(&self) -> PathBuf {
            self.root.join(".mine/vault-id")
        }

        /// iCloud takes the identity file's contents away: every read of it
        /// is refused and counted.
        fn evict_identity(&self) {
            test_seam::refuse_reads_of(&self.identity_file());
        }

        fn derived_root(&self) -> PathBuf {
            self.vaults.join(ID)
        }
    }

    /// Every file under `root` with its length and modification time. The
    /// shared memory file and the empty log SQLite makes beside a WAL
    /// database for any reader, the read-only one too, hold no data and are
    /// left out.
    fn files_under(root: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
        let mut files = BTreeMap::new();
        let mut folders = vec![root.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(&folder).unwrap().flatten() {
                let path = entry.path();
                let metadata = std::fs::symlink_metadata(&path).unwrap();
                if metadata.is_dir() {
                    folders.push(path);
                    continue;
                }
                let name = path.to_string_lossy();
                if name.ends_with("-shm") || (name.ends_with("-wal") && metadata.len() == 0) {
                    continue;
                }
                files.insert(path, (metadata.len(), metadata.modified().unwrap()));
            }
        }
        files
    }

    /// The app around the folder watch, as far as settling an identity goes:
    /// a confirmed identity opens the space for writing, as the full opening
    /// publishes its session.
    struct SettleHost {
        located: Located,
        confirmed: std::cell::RefCell<Vec<String>>,
        announced: std::cell::RefCell<Vec<UnavailableVault>>,
    }

    impl SettleHost {
        fn new(located: Located) -> Self {
            Self {
                located,
                confirmed: std::cell::RefCell::default(),
                announced: std::cell::RefCell::default(),
            }
        }
    }

    impl SpaceRootHost for SettleHost {
        fn locate(&self, _path: &str) -> Located {
            self.located.clone()
        }

        fn reopen_moved(&self, _space: &OpenSpace, _from: &str, _to: &str) -> Result<(), CommandError> {
            Ok(())
        }

        fn reopen_returned(&self, _space: &OpenSpace, _path: &str) -> Result<(), CommandError> {
            Ok(())
        }

        fn announce_unavailable(&self, _space: &OpenSpace, lost: &UnavailableVault) {
            self.announced.borrow_mut().push(lost.clone());
        }

        fn confirm_identity(&self, space: &OpenSpace) -> Result<(), CommandError> {
            self.confirmed.borrow_mut().push(space.vault_id().to_string());
            let vault = space.layout()?;
            space.publish(
                VaultState {
                    conn: db::open_or_create(&vault.index_db_path()).unwrap(),
                    vault,
                },
                None,
            );
            Ok(())
        }
    }

    /// Open `known` the way a presumed opening does, under `host`.
    fn open_presumed_space(host: &SpaceHost, known: &KnownSpace) -> SpaceLease {
        let presumed = presume_opening(&known.cfg, &known.vaults, &known.root)
            .expect("a known space whose identity is in iCloud opens by its record");
        let lease = host.lease(ID);
        lease.space().publish_presumed(VaultState {
            conn: presumed.conn,
            vault: presumed.vault,
        });
        lease
    }

    /// The case of NSFV on 27.11.2026: the opening waited 3.5 s for the
    /// identity file. Now it reads the index by the identity the list of
    /// spaces gives the folder and never reads the file, which waits.
    #[test]
    fn a_known_space_whose_identity_is_in_icloud_opens_for_reading_without_reading_it() {
        let known = KnownSpace::new();
        known.evict_identity();

        let presumed = presume_opening(&known.cfg, &known.vaults, &known.root)
            .expect("the space opens by its record");

        assert_eq!(test_seam::reads_of(&known.identity_file()), 0, "the identity file was read");
        assert_eq!(presumed.vault.derived_root(), known.derived_root().as_path());
        assert_eq!(presumed.vault.root(), known.root.as_path());
        assert!(db::index_is_ready(&presumed.conn).unwrap());
        // The index is open for reading only.
        assert!(presumed
            .conn
            .execute("UPDATE index_build_state SET ready = 0 WHERE singleton = 1", [])
            .is_err());
    }

    /// П22а: until the identity file is read, the space may not be written,
    /// background work does not take it for open, and the opening itself
    /// wrote nothing: not the owner path, not a copy of the layout, and the
    /// retired index generation is still there.
    #[test]
    fn nothing_writes_a_space_before_its_identity_is_read() {
        let known = KnownSpace::new();
        let retired = known.derived_root().join("indexes/schema-0-retired");
        std::fs::create_dir_all(&retired).unwrap();
        std::fs::write(retired.join("index.db"), b"old").unwrap();
        known.evict_identity();
        let before = (files_under(&known.derived_root()), files_under(&known.root));

        let spaces = SpaceHost::with_manual_grace();
        let lease = open_presumed_space(&spaces, &known);
        let space = lease.space();

        assert!(space.identity_presumed());
        let refused = space.may_write().expect_err("a write before the identity is read");
        assert_eq!(refused.path, known.root.to_string_lossy());
        assert!(matches!(
            CommandError::from(refused),
            CommandError::SpaceIdentityInCloud { .. }
        ));
        assert!(!spaces.is_open_root(&known.root), "background work took the space for open");
        // Reads go on: the tabs find the space by its folder.
        assert!(spaces.by_root(&known.root).is_some());
        assert_eq!(
            (files_under(&known.derived_root()), files_under(&known.root)),
            before,
            "the opening wrote the derived store or the folder"
        );
        assert_eq!(test_seam::reads_of(&known.identity_file()), 0);
    }

    /// While the file is in iCloud the folder watch neither confirms nor
    /// reports anything.
    #[test]
    fn a_look_while_the_identity_is_in_icloud_waits_for_it() {
        let known = KnownSpace::new();
        known.evict_identity();
        let spaces = SpaceHost::with_manual_grace();
        let lease = open_presumed_space(&spaces, &known);
        let host = SettleHost::new(Located::Here { path: known.root.to_string_lossy().into_owned() });

        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Watching);
        assert!(host.confirmed.borrow().is_empty());
        assert!(host.announced.borrow().is_empty());
        assert!(lease.space().identity_presumed());
    }

    /// П22а: the file arrived and names the space: the space opens for
    /// writing, and background work takes it for open.
    #[test]
    fn once_the_identity_arrives_and_matches_the_space_may_be_written() {
        let known = KnownSpace::new();
        known.evict_identity();
        let spaces = SpaceHost::with_manual_grace();
        let lease = open_presumed_space(&spaces, &known);
        let host = SettleHost::new(Located::Here { path: known.root.to_string_lossy().into_owned() });

        test_seam::mark_downloaded(&known.identity_file());
        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Watching);

        assert_eq!(*host.confirmed.borrow(), vec![ID.to_string()]);
        assert!(lease.space().may_write().is_ok());
        assert!(spaces.is_open_root(&known.root));
        // The full opening reads the file now, with nothing to wait for.
        assert!(presume_opening(&known.cfg, &known.vaults, &known.root).is_none());
        let full = resolve_space_layout(&known.vaults, &known.root, SpaceOpening::Restored).unwrap();
        assert_eq!(full.derived_root(), known.derived_root().as_path());
    }

    /// П22а: the file arrived and names another space. The index opened by
    /// the presumed identity is left as it was, nothing may write it, the
    /// folder is reported as another space (П30), and the next opening of
    /// the folder opens the space that is there, by the rules of П22.
    #[test]
    fn an_identity_of_another_space_leaves_the_presumed_index_untouched() {
        let known = KnownSpace::new();
        known.evict_identity();
        let spaces = SpaceHost::with_manual_grace();
        let lease = open_presumed_space(&spaces, &known);
        let before = files_under(&known.derived_root());
        let host = SettleHost::new(Located::Lost {
            path: known.root.to_string_lossy().into_owned(),
            reason: LostReason::Replaced,
        });

        std::fs::write(known.identity_file(), format!("{OTHER}\n")).unwrap();
        test_seam::mark_downloaded(&known.identity_file());
        assert_eq!(check_space_root(&host, lease.space()), RootWatch::Unavailable);

        assert!(host.confirmed.borrow().is_empty(), "another space's identity was confirmed");
        assert_eq!(host.announced.borrow()[0].reason, UnavailableVaultReason::NotThisSpace);
        assert!(lease.space().may_write().is_err());
        assert!(!spaces.is_open_root(&known.root));
        assert_eq!(files_under(&known.derived_root()), before, "the presumed index was written");
        let reopened = resolve_space_layout(&known.vaults, &known.root, SpaceOpening::Restored).unwrap();
        assert_eq!(reopened.derived_root(), known.vaults.join(OTHER).as_path());
    }

    /// П22а: without what makes the identity known in advance the opening
    /// reads the file first, as before.
    #[test]
    fn an_opening_presumes_nothing_this_mac_does_not_know() {
        // The identity file is here: reading it waits for nothing.
        let known = KnownSpace::new();
        assert!(presume_opening(&known.cfg, &known.vaults, &known.root).is_none());

        // No record of the folder in the list of spaces.
        let known = KnownSpace::new();
        known.evict_identity();
        assert!(presume_opening(&serde_json::Map::new(), &known.vaults, &known.root).is_none());

        // The store of that identity last served another folder.
        let known = KnownSpace::new();
        known.evict_identity();
        crate::space_registry::record_owner_path(&known.derived_root(), Path::new("/elsewhere/NSFV"));
        assert!(presume_opening(&known.cfg, &known.vaults, &known.root).is_none());

        // No ready index: building it writes.
        let known = KnownSpace::new();
        known.evict_identity();
        let layout = db::existing_selected_index(&VaultLayout::with_derived_root(
            known.root.clone(),
            known.derived_root(),
        ))
        .unwrap()
        .unwrap();
        let conn = db::open_or_create(&layout.index_db_path()).unwrap();
        db::set_index_ready(&conn, false).unwrap();
        drop(conn);
        assert!(presume_opening(&known.cfg, &known.vaults, &known.root).is_none());

        // The write layout is in iCloud and this Mac has no copy of it.
        let known = KnownSpace::new();
        let layout_file = known.root.join(".mine/layout.json");
        std::fs::write(&layout_file, serde_json::to_vec(&VaultWriteLayout::standard()).unwrap()).unwrap();
        crate::storage::layout_copy::forget(&VaultLayout::with_derived_root(
            known.root.clone(),
            known.derived_root(),
        ));
        test_seam::mark_offloaded(&layout_file);
        known.evict_identity();
        assert!(presume_opening(&known.cfg, &known.vaults, &known.root).is_none());
    }

    /// A read of the presumed space goes on a read-only connection.
    #[test]
    fn the_presumed_session_reads_and_cannot_write() {
        let known = KnownSpace::new();
        known.evict_identity();
        let spaces = SpaceHost::with_manual_grace();
        let lease = open_presumed_space(&spaces, &known);
        let session = lease.space().vault_state.lock().unwrap();
        let conn = &session.as_ref().unwrap().conn;
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM elements", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0);
        assert!(conn.execute("DELETE FROM elements", []).is_err());
    }
}
