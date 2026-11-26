//! The order of collections in `.mine/collection-order.json` on this Mac:
//! reading it without waiting for iCloud, this Mac's copy, the lock, the
//! write, the move to it from the pages' `position`, and the merge of
//! versions two devices wrote (SPEC_COLLECTION_ORDER.md).
//!
//! The rules themselves (the order, a move, a rename, a merge, the format)
//! are pure and live in `mine_core::domain::collection_order`; this module
//! owns the files, the lock and iCloud. Commands stay thin
//! (`commands::collection_order`).

use std::fs::OpenOptions;
use std::path::{Path, PathBuf};

use fs2::FileExt;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::domain::element::{parse_markdown_document, DateTime};
use crate::domain::vault::VaultLayout;
use crate::storage::icloud_conflicts::ConflictsHelper;
use crate::storage::mine_file_copy::{self, FileStamp};
use crate::storage::source_mutation::{SourceFileWrite, SourceMutationError, StagedSourceMutation};
use crate::storage::{cloud_files, files, index};
use mine_core::domain::collection_order::{
    self as rule, CollectionFacts, MoveError, OrderFile, OrderFileError, ORDER_FILE_NAME,
    ORDER_FILE_STEM,
};

/// The lock that serializes every write of the file on this Mac, across
/// processes (КП10). It lives in this Mac's derived store: a file lock does
/// not reach another device through iCloud.
pub const LOCK_NAME: &str = "collection-order.lock";
/// This Mac's copy of the file (КП3).
pub const COPY_NAME: &str = "collection-order-copy.json";
/// The mark that the pages of this space no longer need their `position`
/// cleared on this Mac (КП12, step 2).
pub const MIGRATION_MARK_NAME: &str = "collection-order-migration.json";
/// Bytes of an unusable version are kept under this prefix before anything
/// takes their place (КП13, КП14).
pub const DAMAGED_PREFIX: &str = "collection-order-damaged-";
/// Where a merge reads iCloud's hidden versions to, inside the derived store.
pub const CONFLICT_READS_DIR: &str = "tmp/conflicts";
/// How many times a write reads and tries again when another version takes
/// the file's place meanwhile: as many as a reconciliation's passes (КП10).
pub const COLLECTION_ORDER_WRITE_ATTEMPTS: usize = 3;
/// The operation name the index commit carries.
const WRITE_OPERATION: &str = "collection_order";

// ─── Errors ─────────────────────────────────────────────────────────────────

/// Why the order could not be read or written (КП10, КП14).
#[derive(Debug, thiserror::Error)]
pub enum CollectionOrderError {
    /// The file's contents are in iCloud and this Mac has no copy of the
    /// same file: iCloud was asked for it.
    #[error("the collection order {} is still in iCloud", path.display())]
    InCloud { path: PathBuf },
    /// A Mine that knows a later format wrote the file; it is not
    /// overwritten.
    #[error("a newer Mine wrote the collection order (format {version})")]
    FromNewerMine { version: u64 },
    /// Another version took the file's place on every attempt.
    #[error("the collection order {} kept changing", path.display())]
    Changing { path: PathBuf },
    /// The collection moved, or the one it goes under, has no page.
    #[error("collection \"{collection}\" has no page")]
    CollectionNotFound { collection: String },
    #[error("the collection order {}: {source:#}", path.display())]
    Io {
        path: PathBuf,
        #[source]
        source: anyhow::Error,
    },
}

impl CollectionOrderError {
    fn io(path: &Path, source: impl Into<anyhow::Error>) -> Self {
        Self::Io {
            path: path.to_path_buf(),
            source: source.into(),
        }
    }
}

impl From<MoveError> for CollectionOrderError {
    fn from(error: MoveError) -> Self {
        match error {
            MoveError::CollectionNotFound { collection } => Self::CollectionNotFound { collection },
        }
    }
}

// ─── Paths ──────────────────────────────────────────────────────────────────

/// `.mine/collection-order.json` of the space.
#[must_use]
pub fn order_path(vault: &VaultLayout) -> PathBuf {
    vault.mine_dir().join(ORDER_FILE_NAME)
}

/// Whether `path` is the order file or a copy iCloud made of it when two
/// devices created it (`collection-order 2.json`, КП13).
#[must_use]
pub fn is_order_path(vault: &VaultLayout, path: &Path) -> bool {
    path.parent() == Some(vault.mine_dir().as_path())
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name == ORDER_FILE_NAME || numbered_copy(name).is_some())
}

/// `N` of `collection-order <N>.json`, from 2.
fn numbered_copy(name: &str) -> Option<u32> {
    let number: u32 = name
        .strip_prefix(ORDER_FILE_STEM)?
        .strip_prefix(' ')?
        .strip_suffix(".json")?
        .parse()
        .ok()?;
    (number >= 2).then_some(number)
}

/// The numbered copies in `.mine/`, by `N`.
fn numbered_copies(vault: &VaultLayout) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(vault.mine_dir()) else {
        return Vec::new();
    };
    let mut copies: Vec<(u32, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let number = numbered_copy(name.to_str()?)?;
            Some((number, entry.path()))
        })
        .collect();
    copies.sort();
    copies.into_iter().map(|(_, path)| path).collect()
}

// ─── Reading ────────────────────────────────────────────────────────────────

/// How the file in the folder stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileState {
    Missing,
    /// There, with its contents in iCloud: not read, so nothing waits.
    InCloud { stamp: FileStamp },
    Usable {
        bytes: Vec<u8>,
        stamp: FileStamp,
        order: OrderFile,
    },
    /// Empty, damaged, or from a newer Mine (КП14).
    Unusable {
        bytes: Vec<u8>,
        stamp: FileStamp,
        error: OrderFileError,
    },
}

/// Read the file without ever waiting for iCloud (SPEC_DEEP_AUDIT.md, Н7).
///
/// # Errors
///
/// [`CollectionOrderError::Io`] when the file is there and cannot be read.
pub fn read_file(vault: &VaultLayout) -> Result<FileState, CollectionOrderError> {
    let path = order_path(vault);
    let stamp = match std::fs::metadata(&path) {
        Ok(metadata) => FileStamp::of(&metadata),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(FileState::Missing),
        Err(error) => return Err(CollectionOrderError::io(&path, error)),
    };
    if cloud_files::is_content_offloaded(&path) {
        return Ok(FileState::InCloud { stamp });
    }
    let bytes = match cloud_files::read_contents(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(FileState::Missing),
        Err(error) if cloud_files::is_refusal(&error) => return Ok(FileState::InCloud { stamp }),
        Err(error) => return Err(CollectionOrderError::io(&path, error)),
    };
    Ok(match rule::parse(&bytes) {
        Ok(order) => FileState::Usable { bytes, stamp, order },
        Err(error) => FileState::Unusable { bytes, stamp, error },
    })
}

/// This Mac's copy: the file's text when Mine last read it, and its stamp.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct OrderCopy {
    stamp: FileStamp,
    text: String,
}

fn read_copy(vault: &VaultLayout) -> Option<(FileStamp, OrderFile)> {
    let copy = mine_file_copy::read::<OrderCopy>(vault, COPY_NAME)?;
    match rule::parse(copy.text.as_bytes()) {
        Ok(order) => Some((copy.stamp, order)),
        Err(error) => {
            log::warn!("this Mac's copy of the collection order is unusable: {error}");
            None
        }
    }
}

fn record_copy(vault: &VaultLayout, stamp: &FileStamp, bytes: &[u8]) {
    let Ok(text) = String::from_utf8(bytes.to_vec()) else {
        return;
    };
    mine_file_copy::record(
        vault,
        COPY_NAME,
        &OrderCopy {
            stamp: stamp.clone(),
            text,
        },
    );
}

/// Whether this Mac keeps a copy of the file.
#[must_use]
pub fn has_copy(vault: &VaultLayout) -> bool {
    read_copy(vault).is_some()
}

/// Whether a read refreshes this Mac's copy: only the app's reads do (КП3);
/// the clipper's helper and the CLI read it as it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyUpdate {
    Keep,
    Leave,
}

/// The order a reader shows, and how the file stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CurrentOrder {
    /// `None`: the order without a file (КП4, step 5).
    pub order: Option<OrderFile>,
    pub file: FileState,
}

/// The order of the space now (КП3): the file when it is usable and here;
/// otherwise this Mac's copy, and iCloud is asked for contents it keeps.
///
/// # Errors
///
/// [`CollectionOrderError::Io`] when the file is there and cannot be read.
pub fn current(vault: &VaultLayout, update: CopyUpdate) -> Result<CurrentOrder, CollectionOrderError> {
    let file = read_file(vault)?;
    let order = match &file {
        FileState::Usable { bytes, stamp, order } => {
            if update == CopyUpdate::Keep {
                record_copy(vault, stamp, bytes);
            }
            Some(order.clone())
        }
        FileState::InCloud { .. } => {
            crate::storage::icloud_downloads::request_downloads([order_path(vault).as_path()]);
            read_copy(vault).map(|(_, order)| order)
        }
        FileState::Missing | FileState::Unusable { .. } => read_copy(vault).map(|(_, order)| order),
    };
    Ok(CurrentOrder { order, file })
}

/// The collections in their order by `facts` and the order now: what the
/// clipper's helper and the CLI list (КП3, КП16).
pub fn arranged(vault: &VaultLayout, facts: &[CollectionFacts]) -> Vec<String> {
    let order = current(vault, CopyUpdate::Leave)
        .map_err(|error| log::warn!("the collection order cannot be read: {error}"))
        .ok()
        .and_then(|current| current.order);
    rule::arrange(facts, order.as_ref())
}

/// Read the order and place the collections of the index by it (КП11). The
/// app does this on opening a space and after the file changes. Returns
/// whether a place in the sidebar changed.
///
/// # Errors
///
/// The file cannot be read, or the index cannot take it.
pub fn apply_current(conn: &Connection, vault: &VaultLayout) -> anyhow::Result<bool> {
    let current = current(vault, CopyUpdate::Keep)?;
    let before = placed(conn)?;
    let transaction = conn.unchecked_transaction()?;
    index::apply_collection_order(&transaction, current.order.as_ref())?;
    transaction.commit()?;
    Ok(placed(conn)? != before)
}

fn placed(conn: &Connection) -> anyhow::Result<Vec<String>> {
    Ok(index::list_channels(conn)?.into_iter().map(|channel| channel.tag).collect())
}

// ─── The lock ───────────────────────────────────────────────────────────────

/// The write lock of the file on this Mac (КП10). Released on drop.
pub struct OrderLock {
    file: std::fs::File,
}

impl Drop for OrderLock {
    fn drop(&mut self) {
        if let Err(error) = FileExt::unlock(&self.file) {
            log::warn!("cannot release the collection order lock: {error}");
        }
    }
}

/// Take the write lock, waiting for another process that holds it.
///
/// # Errors
///
/// The lock file cannot be made or locked.
pub fn lock(vault: &VaultLayout) -> Result<OrderLock, CollectionOrderError> {
    let path = vault.derived_root().join(LOCK_NAME);
    std::fs::create_dir_all(vault.derived_root()).map_err(|error| CollectionOrderError::io(&path, error))?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(|error| CollectionOrderError::io(&path, error))?;
    file.lock_exclusive().map_err(|error| CollectionOrderError::io(&path, error))?;
    Ok(OrderLock { file })
}

// ─── Writing ────────────────────────────────────────────────────────────────

/// What a write does once it has read the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Planned {
    Nothing,
    Write(OrderFile),
}

/// The order a write starts from (КП10): the usable file, else this Mac's
/// copy, with the renames this Mac saw that the file lacks.
fn write_base(
    conn: &Connection,
    vault: &VaultLayout,
    file: &FileState,
) -> Result<Option<OrderFile>, CollectionOrderError> {
    let path = order_path(vault);
    let base = match file {
        FileState::Usable { order, .. } => Some(order.clone()),
        FileState::Unusable {
            error: OrderFileError::FromNewerMine { version },
            ..
        } => return Err(CollectionOrderError::FromNewerMine { version: *version }),
        FileState::Unusable { .. } | FileState::Missing => read_copy(vault).map(|(_, order)| order),
        FileState::InCloud { stamp } => match read_copy(vault) {
            Some((copy_stamp, order)) if copy_stamp == *stamp => Some(order),
            _ => {
                crate::storage::icloud_downloads::request_downloads([path.as_path()]);
                return Err(CollectionOrderError::InCloud { path });
            }
        },
    };
    let renames = index::pending_collection_renames(conn).map_err(|error| CollectionOrderError::io(&path, error))?;
    Ok(base.map(|order| {
        renames
            .iter()
            .fold(order, |order, (old, new)| rule::renamed(&order, old, new))
    }))
}

/// Write the file under `lock` (КП10): read it, let `plan` say what it holds
/// now, publish that atomically over exactly the bytes read, then place the
/// collections of the index by it in the same commit and keep this Mac's
/// copy. Another version met at publication stays, and the write reads
/// again, up to [`COLLECTION_ORDER_WRITE_ATTEMPTS`] times. A plan equal to
/// the usable file writes nothing. Returns what was written.
///
/// `plan` gets the file as it stands and the order to start from
/// ([`write_base`]).
///
/// # Errors
///
/// [`CollectionOrderError`]: the file in iCloud without a copy of it, from a
/// newer Mine, changing on every attempt, or failing to be written.
pub fn write_locked(
    _lock: &OrderLock,
    conn: &Connection,
    vault: &VaultLayout,
    mut plan: impl FnMut(&FileState, Option<&OrderFile>) -> Result<Planned, CollectionOrderError>,
) -> Result<Option<OrderFile>, CollectionOrderError> {
    let path = order_path(vault);
    let _write = crate::storage::source_mutation::begin_write()
        .map_err(|error| CollectionOrderError::io(&path, error))?;
    std::fs::create_dir_all(vault.mine_dir()).map_err(|error| CollectionOrderError::io(&path, error))?;
    for _ in 0..COLLECTION_ORDER_WRITE_ATTEMPTS {
        let file = read_file(vault)?;
        let base = write_base(conn, vault, &file)?;
        let Planned::Write(next) = plan(&file, base.as_ref())? else {
            return Ok(None);
        };
        if matches!(&file, FileState::Usable { order, .. } if *order == next) {
            return Ok(None);
        }
        let bytes = rule::serialize(&next);
        #[cfg(test)]
        test_seam::before_publish(&path);
        let published = match &file {
            FileState::Usable { bytes: read, .. } | FileState::Unusable { bytes: read, .. } => {
                if let FileState::Unusable { bytes: damaged, .. } = &file {
                    keep_damaged(vault, damaged);
                }
                publish(conn, SourceFileWrite::replace(path.clone(), read.clone(), bytes.clone()), &next)
            }
            FileState::Missing => publish(conn, SourceFileWrite::create(path.clone(), bytes.clone()), &next),
            FileState::InCloud { stamp } => publish_over_stamp(conn, &path, stamp, &bytes, &next),
        };
        match published {
            Ok(()) => {
                if let Ok(metadata) = std::fs::metadata(&path) {
                    record_copy(vault, &FileStamp::of(&metadata), &bytes);
                }
                return Ok(Some(next));
            }
            Err(Published::Changed) => {
                log::info!("the collection order {} changed while it was written; reading it again", path.display());
            }
            Err(Published::Failed(source)) => return Err(CollectionOrderError::Io { path, source }),
        }
    }
    Err(CollectionOrderError::Changing { path })
}

/// Why a publication did not land.
enum Published {
    /// Another version is in the file's place; it stays.
    Changed,
    Failed(anyhow::Error),
}

fn publish(conn: &Connection, write: SourceFileWrite, next: &OrderFile) -> Result<(), Published> {
    let path = write.path.clone();
    let creating = !path.exists();
    let outcome = StagedSourceMutation::stage(vec![write]).and_then(|staged| {
        staged.commit_with_index(conn, WRITE_OPERATION, |index_conn| {
            index::apply_collection_order(index_conn, Some(next))?;
            index::clear_collection_renames(index_conn)
        })
    });
    match outcome {
        Ok(()) => Ok(()),
        Err(SourceMutationError::Changed { .. }) => Err(Published::Changed),
        // A file created by another process between the read and the create.
        Err(SourceMutationError::Validate { .. }) if creating && path.exists() => Err(Published::Changed),
        Err(error) => Err(Published::Failed(anyhow::anyhow!("{error:#}"))),
    }
}

/// The file's contents are in iCloud and this Mac's copy is of this very
/// file (КП10, step 5): the bytes are not read, which would wait for the
/// download; the stamp stands for them. The file is replaced only while it
/// still has that stamp.
fn publish_over_stamp(
    conn: &Connection,
    path: &Path,
    stamp: &FileStamp,
    bytes: &[u8],
    next: &OrderFile,
) -> Result<(), Published> {
    match std::fs::metadata(path) {
        Ok(metadata) if FileStamp::of(&metadata) == *stamp => {}
        Ok(_) | Err(_) => return Err(Published::Changed),
    }
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| Published::Failed(error.into()))?;
    files::write_atomically(path, bytes).map_err(Published::Failed)?;
    index::apply_collection_order(&transaction, Some(next))
        .and_then(|()| index::clear_collection_renames(&transaction))
        .map_err(Published::Failed)?;
    transaction.commit().map_err(|error| Published::Failed(error.into()))
}

/// Keep the bytes of an unusable version in this Mac's derived store before
/// anything takes their place (КП13, КП14). Best effort, logged.
fn keep_damaged(vault: &VaultLayout, bytes: &[u8]) {
    let stamp: String = crate::util::now_iso8601()
        .chars()
        .filter(|character| character.is_ascii_digit() || *character == 'T')
        .collect();
    let mut path = vault.derived_root().join(format!("{DAMAGED_PREFIX}{stamp}.json"));
    let mut suffix = 2;
    while path.exists() {
        path = vault.derived_root().join(format!("{DAMAGED_PREFIX}{stamp}-{suffix}.json"));
        suffix += 1;
    }
    let kept = std::fs::create_dir_all(vault.derived_root())
        .map_err(anyhow::Error::from)
        .and_then(|()| files::write_new_atomically(&path, bytes));
    match kept {
        Ok(()) => log::warn!("an unusable collection order was kept at {}", path.display()),
        Err(error) => log::warn!("cannot keep an unusable collection order at {}: {error:#}", path.display()),
    }
}

/// The time a move takes its place at (КП2): UTC, `ГГГГ-ММ-ДДTЧЧ:ММ:ССZ`,
/// comparable across devices.
fn now_placed_at() -> Result<DateTime, CollectionOrderError> {
    DateTime::new(&crate::util::now_iso8601()).map_err(|error| CollectionOrderError::Io {
        path: PathBuf::new(),
        source: anyhow::anyhow!("the clock gave no valid time: {error}"),
    })
}

fn facts(conn: &Connection, vault: &VaultLayout) -> Result<Vec<CollectionFacts>, CollectionOrderError> {
    index::collection_facts(conn).map_err(|error| CollectionOrderError::io(&order_path(vault), error))
}

// ─── Operations ─────────────────────────────────────────────────────────────

/// Move `tag` to stand right under `after`, or first (КП9). Returns whether
/// the file was written.
///
/// # Errors
///
/// [`CollectionOrderError::CollectionNotFound`] for a name without a page;
/// the errors of [`write_locked`].
pub fn move_collection(
    conn: &Connection,
    vault: &VaultLayout,
    tag: &str,
    after: Option<&str>,
) -> Result<bool, CollectionOrderError> {
    let now = now_placed_at()?;
    let lock = lock(vault)?;
    let written = write_locked(&lock, conn, vault, |_, base| {
        let facts = facts(conn, vault)?;
        let next = rule::moved(&facts, base, tag, after, now.clone())?;
        if after == Some(tag) {
            return Ok(Planned::Nothing);
        }
        Ok(Planned::Write(next))
    })?;
    Ok(written.is_some())
}

/// The file was deleted and this Mac keeps a copy: write it back from the
/// copy (КП14; decision of 24.11.2026). Returns whether it was written.
///
/// # Errors
///
/// The errors of [`write_locked`].
pub fn restore_from_copy(conn: &Connection, vault: &VaultLayout) -> Result<bool, CollectionOrderError> {
    if read_file(vault)? != FileState::Missing || !has_copy(vault) {
        return Ok(false);
    }
    let lock = lock(vault)?;
    let written = write_locked(&lock, conn, vault, |file, base| match (file, base) {
        (FileState::Missing, Some(base)) => Ok(Planned::Write(rule::to_write(&facts(conn, vault)?, Some(base)))),
        _ => Ok(Planned::Nothing),
    })?;
    if written.is_some() {
        log::warn!("the collection order {} was gone; written back from this Mac's copy", order_path(vault).display());
    }
    Ok(written.is_some())
}

/// Write the renames this Mac saw happen outside Mine into the file (КП8).
/// Returns whether the file was written.
///
/// # Errors
///
/// The errors of [`write_locked`].
pub fn write_pending_renames(conn: &Connection, vault: &VaultLayout) -> Result<bool, CollectionOrderError> {
    let pending = index::pending_collection_renames(conn)
        .map_err(|error| CollectionOrderError::io(&order_path(vault), error))?;
    if pending.is_empty() {
        return Ok(false);
    }
    let lock = lock(vault)?;
    let written = write_locked(&lock, conn, vault, |file, base| match (file, base) {
        // A file not yet written: its rename lives in the index until the
        // file is (КП12).
        (_, None) => Ok(Planned::Nothing),
        (_, Some(base)) => Ok(Planned::Write(rule::to_write(&facts(conn, vault)?, Some(base)))),
    })?;
    Ok(written.is_some())
}

/// What a rename inside Mine adds to its source mutation (КП8): the file
/// with the renamed entry, written over the bytes read under the lock, which
/// the rename holds until its mutation is committed.
pub struct RenameWrite {
    pub lock: OrderLock,
    pub write: SourceFileWrite,
    pub order: OrderFile,
}

/// The order file's part in renaming the collection `old` to `new` (КП8).
/// `None` writes nothing: no file, no `old` in it, its contents in iCloud, a
/// file from a newer Mine, or one that cannot be read. The place is then
/// kept by `saved_at` (КП4, step 2), which a rename in Mine does not change.
#[must_use]
pub fn rename_write(conn: &Connection, vault: &VaultLayout, old: &str, new: &str) -> Option<RenameWrite> {
    let lock = lock(vault)
        .map_err(|error| log::warn!("the collection order is not renamed: {error}"))
        .ok()?;
    let FileState::Usable { bytes, order, .. } = read_file(vault).ok()? else {
        return None;
    };
    order.collections.iter().any(|entry| entry.name == old).then_some(())?;
    let renamed = rule::renamed(&order, old, new);
    let pages: Vec<CollectionFacts> = index::collection_facts(conn)
        .ok()?
        .into_iter()
        .map(|page| if page.name == old {
            CollectionFacts { name: new.to_string(), ..page }
        } else {
            page
        })
        .collect();
    let next = rule::to_write(&pages, Some(&renamed));
    Some(RenameWrite {
        lock,
        write: SourceFileWrite::replace(order_path(vault), bytes, rule::serialize(&next)),
        order: next,
    })
}

/// After a rename's mutation with [`rename_write`] committed: this Mac's
/// copy follows the file.
pub fn renamed_written(vault: &VaultLayout, rename: &RenameWrite) {
    let path = order_path(vault);
    if let Ok(metadata) = std::fs::metadata(&path) {
        record_copy(vault, &FileStamp::of(&metadata), &rule::serialize(&rename.order));
    }
}

// ─── The move from `position` (КП12) ────────────────────────────────────────

/// What the move from `position` did on one pass.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MigrationPass {
    /// The file was written from the pages' `position`.
    pub file_written: bool,
    /// The written file did not read back as the order it was written from
    /// and went to the Trash.
    pub file_refused: bool,
    /// Pages whose `position` line went.
    pub pages_cleared: Vec<String>,
    /// Pages left for the next pass: in iCloud, changed meanwhile, or with
    /// properties that cannot take the change.
    pub pages_skipped: Vec<String>,
    /// The mark that the pages are done was written.
    pub marked: bool,
}

/// The mark of step 2 (КП12).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct MigrationMark {
    pages_cleared_at: String,
}

fn migration_mark_path(vault: &VaultLayout) -> PathBuf {
    vault.derived_root().join(MIGRATION_MARK_NAME)
}

/// Step 1 of the move (КП12): the space has no file, no copy iCloud made of
/// one, no copy on this Mac, and pages with `position`: write the order the
/// sidebar shows now, read it back and check it. A file that does not read
/// back as written goes to the Trash and the pages stay as they are.
///
/// The caller runs this after the index is ready: the index read every
/// page's `position` when it was built.
///
/// # Errors
///
/// The errors of [`write_locked`], or the Trash refusing a refused file.
pub fn migrate_file(conn: &Connection, vault: &VaultLayout) -> Result<MigrationPass, CollectionOrderError> {
    let mut pass = MigrationPass::default();
    if read_file(vault)? != FileState::Missing || !numbered_copies(vault).is_empty() || has_copy(vault) {
        return Ok(pass);
    }
    let pages = facts(conn, vault)?;
    if !pages.iter().any(|page| page.legacy_position.is_some()) {
        return Ok(pass);
    }
    let expected = rule::arrange(&pages, None);
    let lock = lock(vault)?;
    let written = write_locked(&lock, conn, vault, |file, base| match (file, base) {
        (FileState::Missing, None) => {
            let mut order = rule::to_write(&facts(conn, vault)?, None);
            for entry in &mut order.collections {
                entry.placed_at = None;
            }
            Ok(Planned::Write(order))
        }
        _ => Ok(Planned::Nothing),
    })?;
    let Some(written) = written else {
        return Ok(pass);
    };
    pass.file_written = true;

    let path = order_path(vault);
    let read_back = reread(&path);
    let names: std::collections::BTreeSet<&str> = pages.iter().map(|page| page.name.as_str()).collect();
    let verified = read_back.as_ref().is_some_and(|(_, order)| {
        let listed: Vec<String> = order.names();
        let listed_set: std::collections::BTreeSet<&str> = listed.iter().map(String::as_str).collect();
        listed.len() == pages.len() && listed_set == names && listed == expected && *order == written
    });
    if verified {
        log::info!("the collection order of {} moved from the pages to {}", vault.root().display(), path.display());
        return Ok(pass);
    }
    log::warn!(
        "the collection order written to {} did not read back as written; it goes to the Trash and the pages stay",
        path.display()
    );
    pass.file_refused = true;
    // What lies in the file now goes, and only that: another write met
    // meanwhile stays.
    let bytes = cloud_files::read_contents(&path).map_err(|error| CollectionOrderError::io(&path, error))?;
    StagedSourceMutation::stage(vec![SourceFileWrite::delete_if_unchanged(path.clone(), bytes)])
        .and_then(|staged| {
            staged.commit_with_index(conn, WRITE_OPERATION, |index_conn| {
                index::apply_collection_order(index_conn, None)
            })
        })
        .map_err(|error| CollectionOrderError::io(&path, anyhow::anyhow!("{error:#}")))?;
    mine_file_copy::forget(vault, COPY_NAME);
    drop(lock);
    Ok(pass)
}

/// The file read back from the disk after step 1 (КП12, step 1.3).
fn reread(path: &Path) -> Option<(Vec<u8>, OrderFile)> {
    #[cfg(test)]
    if let Some(bytes) = test_seam::reread_instead() {
        return rule::parse(&bytes).ok().map(|order| (bytes, order));
    }
    let bytes = cloud_files::read_contents(path).ok()?;
    let order = rule::parse(&bytes).ok()?;
    Some((bytes, order))
}

/// Step 2 of the move (КП12): once the file is in iCloud (or the space is
/// not, `in_icloud` false, ВК3), take the `position` line out of every page
/// the file lists, one page at a time, each over the bytes it was read from.
/// `uploaded` asks iCloud whether a file of the space has reached it
/// (`None`: no answer). Waiting for it keeps another device from seeing the
/// pages without `position` before the file.
///
/// # Errors
///
/// The file cannot be read, or the index cannot take a cleared page.
pub fn clear_page_positions(
    conn: &Connection,
    vault: &VaultLayout,
    in_icloud: bool,
    uploaded: impl Fn(&Path) -> Option<bool>,
) -> Result<MigrationPass, CollectionOrderError> {
    let mut pass = MigrationPass::default();
    let path = order_path(vault);
    if migration_mark_path(vault).exists() {
        return Ok(pass);
    }
    let FileState::Usable { order, .. } = read_file(vault)? else {
        return Ok(pass);
    };
    if in_icloud && uploaded(&path) != Some(true) {
        return Ok(pass);
    }
    let listed: std::collections::BTreeSet<String> = order.names().into_iter().collect();
    let rows = index::list_channels(conn).map_err(|error| CollectionOrderError::io(&path, error))?;
    let page_slugs = index::channel_page_slugs(conn).map_err(|error| CollectionOrderError::io(&path, error))?;
    for channel in rows {
        if channel.legacy_position.is_none() || !listed.contains(&channel.tag) {
            continue;
        }
        let Some(slug) = page_slugs.get(&channel.tag) else {
            continue;
        };
        match clear_page_position(conn, vault, &channel.tag, slug) {
            Ok(true) => pass.pages_cleared.push(channel.tag),
            Ok(false) => pass.pages_skipped.push(channel.tag),
            Err(error) => {
                log::warn!("the position of collection {} stays for now: {error:#}", channel.tag);
                pass.pages_skipped.push(channel.tag);
            }
        }
    }
    if pass.pages_skipped.is_empty() {
        let mark = MigrationMark {
            pages_cleared_at: crate::util::now_iso8601(),
        };
        let mark_path = migration_mark_path(vault);
        let written = serde_json::to_vec_pretty(&mark)
            .map_err(anyhow::Error::from)
            .and_then(|bytes| {
                std::fs::create_dir_all(vault.derived_root())?;
                files::write_atomically(&mark_path, &bytes)
            });
        match written {
            Ok(()) => pass.marked = true,
            Err(error) => log::warn!("cannot write the mark {}: {error:#}", mark_path.display()),
        }
    }
    Ok(pass)
}

/// Take the `position` line out of one page. `Ok(false)`: the page is left
/// for the next pass (in iCloud, changed since read, properties that cannot
/// take the change, or a result that would change anything else).
fn clear_page_position(conn: &Connection, vault: &VaultLayout, tag: &str, slug: &str) -> anyhow::Result<bool> {
    let path = vault.element_path(slug);
    if cloud_files::is_content_offloaded(&path) {
        log::info!("collection page {} is in iCloud; its position stays for now", path.display());
        return Ok(false);
    }
    let (read_slug, content) = files::read_element_file(vault, &path)?;
    #[cfg(test)]
    test_seam::after_page_read(&path);
    let fallback = DateTime::new("1970-01-01T00:00:00Z").map_err(|error| anyhow::anyhow!("{error}"))?;
    let before = parse_markdown_document(&read_slug, &content, fallback.clone())?.element;
    if before.frontmatter.position.is_none() {
        // Cleared elsewhere meanwhile: only the index is behind.
        conn.execute("UPDATE channels SET legacy_position = NULL WHERE tag = ?1", [tag])?;
        return Ok(true);
    }
    let mut after = before.clone();
    after.frontmatter.position = None;
    let Ok(patched) = crate::domain::source_patch::apply_element_changes(&content, &before, &after) else {
        log::warn!("the properties of {} cannot take the change; its position stays", path.display());
        return Ok(false);
    };
    if !only_position_differs(&content, &patched, &read_slug, &fallback) {
        log::warn!("clearing the position of {} would change more; it stays", path.display());
        return Ok(false);
    }
    let committed = StagedSourceMutation::stage(vec![SourceFileWrite::replace(
        path.clone(),
        content.into_bytes(),
        patched.into_bytes(),
    )])
    .and_then(|staged| {
        staged.commit_with_index(conn, "collection_order_migration", |index_conn| {
            index_conn.execute("UPDATE channels SET legacy_position = NULL WHERE tag = ?1", [tag])?;
            Ok(())
        })
    });
    match committed {
        Ok(()) => Ok(true),
        Err(SourceMutationError::Changed { .. }) => {
            log::info!("collection page {} changed meanwhile; its position stays for now", path.display());
            Ok(false)
        }
        Err(error) => Err(anyhow::anyhow!("{error:#}")),
    }
}

/// Whether `patched` reads as `source` in every property but `position` and
/// in the body byte for byte (КП12, step 2.2).
fn only_position_differs(source: &str, patched: &str, slug: &str, fallback: &DateTime) -> bool {
    use crate::domain::source_patch::{body_of, verify_other_properties};
    if verify_other_properties(source, patched, &["position"]).is_err() || body_of(source) != body_of(patched) {
        return false;
    }
    let read = |text: &str| parse_markdown_document(slug, text, fallback.clone()).ok().map(|parsed| parsed.element);
    let (Some(mut before), Some(after)) = (read(source), read(patched)) else {
        return false;
    };
    before.frontmatter.position = None;
    before == after && after.frontmatter.position.is_none()
}

// ─── Merging versions (КП13) ────────────────────────────────────────────────

/// What a merge did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MergePass {
    /// How many versions besides the file in the folder took part.
    pub versions: usize,
    pub written: bool,
    /// The hidden versions iCloud was told are resolved.
    pub settled: Vec<String>,
    /// The numbered copies that went to the Trash.
    pub trashed: Vec<PathBuf>,
}

/// Merge every version of the file two devices wrote into one (КП13): the
/// file in the folder, iCloud's hidden versions by `modified` then `token`,
/// then the numbered copies by `N`. The result is written over the file in
/// the folder; then the hidden versions are settled and the copies go to the
/// Trash. Nothing is shown to the person; the log tells.
///
/// # Errors
///
/// The helper failing to scan, the file from a newer Mine, or a write
/// failing. A failure after the write leaves the versions; the next check
/// merges them again into the same bytes.
pub fn merge_versions(
    conn: &Connection,
    vault: &VaultLayout,
    helper: &ConflictsHelper,
) -> Result<MergePass, CollectionOrderError> {
    let path = order_path(vault);
    let mut pass = MergePass::default();
    let copies = numbered_copies(vault);
    let hidden = if path.exists() {
        helper
            .scan(std::slice::from_ref(&path))
            .map_err(|error| CollectionOrderError::io(&path, anyhow::anyhow!("{error}")))?
            .conflicts
            .into_iter()
            .find(|conflict| conflict.path == path)
            .map(|conflict| conflict.versions)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    if hidden.is_empty() && copies.is_empty() {
        return Ok(pass);
    }
    let lock = lock(vault)?;
    if let FileState::InCloud { .. } = read_file(vault)? {
        crate::storage::icloud_downloads::request_downloads([path.as_path()]);
        log::info!("the collection order {} has versions to merge and is in iCloud; the merge waits for it", path.display());
        return Ok(pass);
    }

    let mut hidden = hidden;
    hidden.sort_by(|left, right| {
        left.modified
            .cmp(&right.modified)
            .then_with(|| left.token.cmp(&right.token))
    });
    let reads = vault.derived_root().join(CONFLICT_READS_DIR);
    std::fs::create_dir_all(&reads).map_err(|error| CollectionOrderError::io(&reads, error))?;
    let mut others: Vec<OrderFile> = Vec::new();
    let mut tokens: Vec<String> = Vec::new();
    for version in &hidden {
        let Some(token) = version.token.as_deref() else {
            continue;
        };
        let destination = reads.join(format!("{ORDER_FILE_STEM}-{}.json", sanitize_token(token)));
        let _ = std::fs::remove_file(&destination);
        let read = helper
            .read(&path, token, &destination)
            .map_err(|error| anyhow::anyhow!("{error}"))
            .and_then(|_| std::fs::read(&destination).map_err(anyhow::Error::from));
        let _ = std::fs::remove_file(&destination);
        match read {
            Ok(bytes) => {
                if let Some(order) = usable_version(vault, &bytes) {
                    others.push(order);
                }
                tokens.push(token.to_string());
            }
            Err(error) => log::warn!("the version {token} of {} cannot be read: {error:#}", path.display()),
        }
    }
    let mut copy_bytes: Vec<(PathBuf, Vec<u8>)> = Vec::new();
    for copy in &copies {
        match cloud_files::read_contents(copy) {
            Ok(bytes) => {
                if let Some(order) = usable_version(vault, &bytes) {
                    others.push(order);
                }
                copy_bytes.push((copy.clone(), bytes));
            }
            Err(error) => log::warn!("the copy {} cannot be read: {error}", copy.display()),
        }
    }
    pass.versions = tokens.len() + copy_bytes.len();

    let written = write_locked(&lock, conn, vault, |file, base| {
        let mut versions: Vec<OrderFile> = Vec::with_capacity(others.len() + 1);
        // An unusable file in the folder takes no part; the write keeps its
        // bytes before it takes their place.
        if let (FileState::Usable { .. }, Some(base)) = (file, base) {
            versions.push(base.clone());
        }
        versions.extend(others.iter().cloned());
        if versions.is_empty() {
            return Ok(Planned::Nothing);
        }
        let merged = rule::merge(&versions);
        Ok(Planned::Write(rule::to_write(&facts(conn, vault)?, Some(&merged))))
    })?;
    pass.written = written.is_some();
    log::info!(
        "merged {} versions of the collection order {}{}",
        pass.versions,
        path.display(),
        if pass.written { "" } else { "; the file already held the result" }
    );

    if !tokens.is_empty() {
        let settled = helper
            .settle(&path, &tokens)
            .map_err(|error| CollectionOrderError::io(&path, anyhow::anyhow!("{error}")))?;
        pass.settled = settled.settled;
    }
    for (copy, bytes) in copy_bytes {
        let trashed = StagedSourceMutation::stage(vec![SourceFileWrite::delete_if_unchanged(copy.clone(), bytes)])
            .and_then(|staged| staged.commit_with_index(conn, WRITE_OPERATION, |_| Ok(())));
        match trashed {
            Ok(()) => pass.trashed.push(copy),
            Err(error) => log::warn!("the copy {} stays: {error:#}", copy.display()),
        }
    }
    drop(lock);
    Ok(pass)
}

/// A version that is no order file is kept in the derived store and takes no
/// part (КП13).
fn usable_version(vault: &VaultLayout, bytes: &[u8]) -> Option<OrderFile> {
    match rule::parse(bytes) {
        Ok(order) => Some(order),
        Err(error) => {
            log::warn!("a version of the collection order is unusable ({error}); it takes no part");
            keep_damaged(vault, bytes);
            None
        }
    }
}

/// A token as a file name: what the helper hands over is opaque text.
fn sanitize_token(token: &str) -> String {
    token
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() || character == '-' { character } else { '_' })
        .collect()
}

#[cfg(test)]
pub(crate) mod test_seam {
    use std::cell::RefCell;
    use std::path::Path;

    type Hook = Box<dyn FnMut(&Path)>;

    thread_local! {
        static REREAD: RefCell<Option<Vec<u8>>> = const { RefCell::new(None) };
        static BEFORE_PUBLISH: RefCell<Option<Hook>> = RefCell::new(None);
        static AFTER_PAGE_READ: RefCell<Option<Hook>> = RefCell::new(None);
    }

    /// Run `hook` on this thread before every publication of the file, after
    /// it was read: another process writing meanwhile (КП-Т13).
    pub(crate) fn on_before_publish(hook: impl FnMut(&Path) + 'static) {
        BEFORE_PUBLISH.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
    }

    pub(crate) fn clear_hooks() {
        BEFORE_PUBLISH.with(|slot| *slot.borrow_mut() = None);
        AFTER_PAGE_READ.with(|slot| *slot.borrow_mut() = None);
    }

    pub(super) fn before_publish(path: &Path) {
        BEFORE_PUBLISH.with(|slot| {
            if let Some(hook) = slot.borrow_mut().as_mut() {
                hook(path);
            }
        });
    }

    /// Run `hook` on this thread after each page step 2 of the move read:
    /// an edit made meanwhile (КП-Т11).
    pub(crate) fn on_after_page_read(hook: impl FnMut(&Path) + 'static) {
        AFTER_PAGE_READ.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
    }

    pub(super) fn after_page_read(path: &Path) {
        AFTER_PAGE_READ.with(|slot| {
            if let Some(hook) = slot.borrow_mut().as_mut() {
                hook(path);
            }
        });
    }

    /// The next read-back of step 1 of the move gets `bytes` instead of the
    /// file (КП-Т12).
    pub(crate) fn reread_next(bytes: Vec<u8>) {
        REREAD.with(|slot| *slot.borrow_mut() = Some(bytes));
    }

    pub(super) fn reread_instead() -> Option<Vec<u8>> {
        REREAD.with(|slot| slot.borrow_mut().take())
    }
}

#[cfg(test)]
#[path = "collection_order/tests.rs"]
mod tests;
