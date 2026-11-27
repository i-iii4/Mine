// The order of collections: the move command and what the app does with the
// order file on opening a space and when the file changes
// (SPEC_COLLECTION_ORDER.md, КП9, КП11–КП14).
//
// A thin layer: the rules are in mine-core, the files, the lock and iCloud in
// `storage::collection_order`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::commands::effects::VaultChangedPayload;
use crate::commands::state::{AppState, CommandError};
use crate::domain::collection::{normalize_collection_ref, validate_collection_ref};
use crate::domain::vault::VaultLayout;
use crate::storage::collection_order::{self as order, CollectionOrderError};
use crate::storage::{db, icloud_conflicts};

/// How long the watcher drops the order file after Mine wrote it.
const OWN_WRITE_SUPPRESSION_MS: u64 = 1500;
/// Events of one write of the file (a temp file, the swap) come together;
/// the file is read once after them.
const ORDER_EVENT_WINDOW: Duration = Duration::from_millis(300);

impl From<CollectionOrderError> for CommandError {
    fn from(error: CollectionOrderError) -> Self {
        match error {
            CollectionOrderError::InCloud { path } => Self::CollectionOrderInCloud {
                path: path.display().to_string(),
            },
            CollectionOrderError::FromNewerMine { version } => Self::CollectionOrderFromNewerMine {
                version: u32::try_from(version).unwrap_or(u32::MAX),
            },
            CollectionOrderError::Changing { path } => Self::CollectionOrderChanging {
                path: path.display().to_string(),
            },
            CollectionOrderError::CollectionNotFound { collection } => Self::CollectionNotFound { collection },
            error @ CollectionOrderError::Io { .. } => Self::Internal(format!("{error:#}")),
        }
    }
}

/// Move the collection `tag` to stand right under `after`, or first when
/// `after` is none (КП9). Writes only `.mine/collection-order.json`; the
/// other tabs of the space hear of it (SPEC_TABS.md, В15).
#[tauri::command]
pub async fn move_collection(
    app: AppHandle,
    webview: tauri::Webview,
    tag: String,
    after: Option<String>,
) -> Result<(), CommandError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let space = crate::commands::state::tab_space(&app.state::<AppState>(), &webview)?;
    let worker_app = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || -> Result<(), CommandError> {
        let tag = collection_name(&tag)?;
        let after = after.as_deref().map(collection_name).transpose()?;
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
        worker_app.state::<AppState>().suppress_paths(
            [order::order_path(&vs.vault)],
            Duration::from_millis(OWN_WRITE_SUPPRESSION_MS),
        )?;
        order::move_collection(&vs.conn, &vs.vault, &tag, after.as_deref())?;
        Ok(())
    })
    .await
    .map_err(|error| CommandError::Internal(format!("move worker failed: {error}")))?;
    if outcome.is_ok() {
        announcing.send(Vec::new());
    }
    outcome
}

fn collection_name(raw: &str) -> Result<String, CommandError> {
    let name = normalize_collection_ref(raw);
    validate_collection_ref(&name).map_err(|_| CommandError::CollectionNotFound { collection: name.clone() })
}

/// What the app does with the order once a space is open and its index
/// brought up to the files (КП11, КП12, КП14), in the background: read the
/// file and place the collections by it, write it back from this Mac's copy
/// when it was deleted, write the renames the index holds, then the two
/// steps of the move from the pages' `position`. The tabs of the space hear
/// when the sidebar changed.
pub fn after_opening(app: &AppHandle, vault: &VaultLayout) {
    let app = app.clone();
    let vault = vault.clone();
    let spawned = std::thread::Builder::new()
        .name("collection-order".into())
        .spawn(move || {
            if let Err(error) = settle_order(&app, &vault) {
                log::warn!("the collection order of {} was not settled: {error:#}", vault.root().display());
            }
        });
    if let Err(error) = spawned {
        log::warn!("cannot start the collection order pass: {error}");
    }
}

fn settle_order(app: &AppHandle, vault: &VaultLayout) -> anyhow::Result<()> {
    let conn = db::open_or_create(&vault.index_db_path())?;
    let mut changed = order::apply_current(&conn, vault)?;
    changed |= order::restore_from_copy(&conn, vault)?;
    changed |= order::write_pending_renames(&conn, vault)?;
    if db::index_is_ready(&conn)? {
        changed |= order::migrate_file(&conn, vault)?.file_written;
        let helper = super::icloud_progress::bundled_helper(app, super::icloud_progress::PROGRESS_HELPER).ok();
        let in_icloud = crate::storage::cloud_files::is_icloud_item(vault.root());
        let cleared = order::clear_page_positions(&conn, vault, in_icloud, |path| {
            helper
                .as_deref()
                .and_then(|helper| crate::storage::cloud_files::is_uploaded(helper, path))
        })?;
        if !cleared.pages_skipped.is_empty() {
            log::info!(
                "the position of {} collection pages stays until the next opening",
                cleared.pages_skipped.len()
            );
        }
    }
    if changed {
        announce(app, vault);
    }
    Ok(())
}

/// The index holds renames of collection pages seen outside Mine: write them
/// into the order file in the background (КП8).
pub fn write_renames(app: &AppHandle, vault: &VaultLayout) {
    let app = app.clone();
    let vault = vault.clone();
    let spawned = std::thread::Builder::new()
        .name("collection-order-renames".into())
        .spawn(move || {
            let written = db::open_or_create(&vault.index_db_path())
                .and_then(|conn| Ok(order::write_pending_renames(&conn, &vault)?));
            match written {
                Ok(true) => announce(&app, &vault),
                Ok(false) => {}
                Err(error) => log::warn!("the collection order of {} did not take a rename: {error:#}", vault.root().display()),
            }
        });
    if let Err(error) = spawned {
        log::warn!("cannot write a collection rename into the order: {error}");
    }
}

/// The space's tabs reload the collections (КП10, step 6).
fn announce(app: &AppHandle, vault: &VaultLayout) {
    crate::commands::space_events::emit_to_space_root(
        app,
        vault.root(),
        "vault-changed",
        VaultChangedPayload::from_outside(vault.root().to_string_lossy().into_owned()),
    );
}

/// The spaces whose order file the watcher saw change and that wait for
/// their window.
static PENDING_EVENTS: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

/// The watcher saw the order file or a numbered copy of it change (КП11):
/// after the window, read it again, place the collections, check for
/// versions to merge and tell the tabs.
pub fn order_file_changed(app: &AppHandle, vault: &VaultLayout) {
    let root = vault.root().to_path_buf();
    let retired = root.clone();
    {
        let mut pending = PENDING_EVENTS.lock().unwrap_or_else(PoisonError::into_inner);
        if !pending.get_or_insert_with(HashSet::new).insert(root.clone()) {
            return;
        }
    }
    let app = app.clone();
    let vault = vault.clone();
    let spawned = std::thread::Builder::new()
        .name("collection-order-event".into())
        .spawn(move || {
            std::thread::sleep(ORDER_EVENT_WINDOW);
            PENDING_EVENTS
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get_or_insert_with(HashSet::new)
                .remove(&root);
            if let Err(error) = reread_after_event(&app, &vault) {
                log::warn!("the collection order of {} was not read again: {error:#}", vault.root().display());
            }
        });
    if let Err(error) = spawned {
        PENDING_EVENTS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get_or_insert_with(HashSet::new)
            .remove(&retired);
        log::warn!("cannot read the collection order again: {error}");
    }
}

fn reread_after_event(app: &AppHandle, vault: &VaultLayout) -> anyhow::Result<()> {
    let conn = db::open_or_create(&vault.index_db_path())?;
    let mut changed = order::apply_current(&conn, vault)?;
    changed |= order::restore_from_copy(&conn, vault)?;
    if changed {
        announce(app, vault);
    }
    merge_versions(app, vault);
    Ok(())
}

/// Merge the versions of the order file iCloud keeps (КП13). Run with every
/// conflict check of the space and after an event on the file. A space
/// outside iCloud has none (ВК3).
pub fn merge_versions(app: &AppHandle, vault: &VaultLayout) {
    if !icloud_conflicts::is_icloud_space(vault.root()) && !has_numbered_copy(vault) {
        return;
    }
    let outcome = super::icloud_progress::bundled_helper(app, icloud_conflicts::HELPER_NAME)
        .map_err(|error| anyhow::anyhow!("{error}"))
        .and_then(|helper| {
            let conn = db::open_or_create(&vault.index_db_path())?;
            Ok(order::merge_versions(&conn, vault, &icloud_conflicts::ConflictsHelper::new(helper))?)
        });
    match outcome {
        Ok(pass) if pass.written => announce(app, vault),
        Ok(_) => {}
        Err(error) => log::warn!("the versions of the collection order of {} were not merged: {error:#}", vault.root().display()),
    }
}

fn has_numbered_copy(vault: &VaultLayout) -> bool {
    std::fs::read_dir(vault.mine_dir()).is_ok_and(|entries| {
        entries
            .filter_map(Result::ok)
            .any(|entry| order::is_order_path(vault, &entry.path()) && entry.path() != order::order_path(vault))
    })
}

/// Whether the watcher's `path` is the order file of `vault` or a copy of it.
#[must_use]
pub fn is_order_event(vault: &VaultLayout, path: &Path) -> bool {
    order::is_order_path(vault, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A name the move gets is a collection's reference: link syntax and
    /// blanks are read past, an invalid name is no collection.
    #[test]
    fn a_moved_name_is_read_as_a_collection_reference() {
        assert_eq!(collection_name(" [[Art|Pictures]] ").unwrap(), "Art");
        assert!(matches!(
            collection_name("../Escape"),
            Err(CommandError::CollectionNotFound { collection }) if collection == "../Escape"
        ));
    }

    /// КП10: each refusal reaches the interface as its own kind with the
    /// texts the spec chose.
    #[test]
    fn order_refusals_keep_their_kind() {
        let path = PathBuf::from("/space/.mine/collection-order.json");
        let in_cloud = CommandError::from(CollectionOrderError::InCloud { path: path.clone() });
        assert!(matches!(&in_cloud, CommandError::CollectionOrderInCloud { .. }));
        assert_eq!(in_cloud.to_string(), "The collection order is still in iCloud. Try again when it arrives.");
        let newer = CommandError::from(CollectionOrderError::FromNewerMine { version: 2 });
        assert!(matches!(newer, CommandError::CollectionOrderFromNewerMine { version: 2 }));
        let changing = CommandError::from(CollectionOrderError::Changing { path });
        assert_eq!(changing.to_string(), "The collection order kept changing. Try again.");
        assert!(matches!(
            CommandError::from(CollectionOrderError::CollectionNotFound { collection: "Art".into() }),
            CommandError::CollectionNotFound { collection } if collection == "Art"
        ));
    }
}
