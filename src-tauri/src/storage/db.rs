//! SQLite connection ownership.
//!
//! Schema evolution is owned by `storage::migrations`; this module only opens
//! connections and applies connection-scoped PRAGMAs.
//!
//! Contract: SPEC_STORAGE.md#storage-db

use std::{
    fs::OpenOptions,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use anyhow::{Context, Result};
use fs2::FileExt;
use rusqlite::{Connection, OpenFlags};
use thiserror::Error;

use crate::domain::vault::VaultLayout;

use super::migrations;

pub use super::migrations::{CURRENT_SCHEMA_VERSION, GRAPH_LINK_INDEX_VERSION};

static CONNECTION_INIT_LOCK: Mutex<()> = Mutex::new(());

const ACTIVE_SLOT_FILE: &str = "active-slot";

/// The generation whose database the current generation starts from, and the
/// schema version of that database (SPEC_STORAGE.md, «Поколения и
/// восстановление индекса»). Schema 13 only adds columns that are filled from
/// the rows themselves (`migrations::migrate_v12_to_v13`,
/// SPEC_NOTE_BODY_CONTENT.md, МТ8.1), so the index of a space is carried over
/// instead of being built again from every note.
const SEED_GENERATION: (&str, i64) = ("schema-12-semantics-1", 12);

/// Selection failures retain environmental causes instead of triggering recovery.
#[derive(Debug, Error)]
pub enum IndexSelectionError {
    #[error("index storage is unavailable at {path}: {source}")]
    Unavailable {
        path: PathBuf,
        #[source]
        source: anyhow::Error,
    },
    #[error("index recovery slots exhausted at {path}")]
    SlotsExhausted { path: PathBuf },
}

fn slot_path(directory: &Path, slot: u64) -> PathBuf {
    if slot == 0 {
        directory.join("index.db")
    } else {
        directory.join(format!("recovery-{slot}")).join("index.db")
    }
}

fn unavailable(path: &Path, source: impl Into<anyhow::Error>) -> IndexSelectionError {
    IndexSelectionError::Unavailable {
        path: path.to_path_buf(),
        source: source.into(),
    }
}

/// Choose a compatible generation under a process-safe, kernel-owned lock.
/// Damaged/foreign slots and their WAL stay in place, including open handles.
/// No cleanup of journals, history, shared legacy databases or old slots occurs.
pub fn resolve_vault_index(
    vault: VaultLayout,
) -> std::result::Result<VaultLayout, IndexSelectionError> {
    resolve_index_slot(vault, None)
}

/// Optional diagnostics inspect only an existing selected slot. They must not
/// create databases, repair pointers or change an unopened space's metadata.
pub fn existing_selected_index(vault: &VaultLayout) -> Result<Option<VaultLayout>> {
    let directory = vault.index_generation_dir();
    let slot = match std::fs::read(directory.join(ACTIVE_SLOT_FILE)) {
        Ok(bytes) => match std::str::from_utf8(&bytes)
            .ok()
            .and_then(|value| value.trim().parse::<u64>().ok())
        {
            Some(slot) => slot,
            None => return Ok(None),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        Err(error) => return Err(error.into()),
    };
    let path = slot_path(&directory, slot);
    if !path.is_file() || !compatible_slot(&path)? {
        return Ok(None);
    }
    Ok(Some(vault.clone().with_index_db_path(path)))
}

/// SQLite corruption is recoverable; busy, full disks and access errors are not.
pub fn is_index_corruption(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        matches!(cause.downcast_ref::<rusqlite::Error>(),
        Some(rusqlite::Error::SqliteFailure(code, _)) if matches!(code.code,
            rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase))
    })
}

/// Retire a corrupted slot without changing any bytes or active connections.
/// If another process already recovered it, reuse that process's selected slot.
pub fn recover_vault_index_after_error(
    vault: VaultLayout,
    error: &anyhow::Error,
) -> std::result::Result<VaultLayout, IndexSelectionError> {
    let damaged = vault.index_db_path();
    if !is_index_corruption(error) {
        return Err(unavailable(
            &damaged,
            anyhow::anyhow!("non-corruption index failure: {error:#}"),
        ));
    }
    resolve_index_slot(vault, Some(&damaged))
}

/// Open a vault snapshot with one automatic retry for detected data corruption.
/// The data read is the same element count required by the opening UI, not a full
/// SQLite integrity scan. Later query owners can use the same recovery signal.
pub fn open_vault_index(
    vault: VaultLayout,
) -> std::result::Result<(VaultLayout, Connection, usize), IndexSelectionError> {
    let selected = resolve_vault_index(vault)?;
    let opened = match open_snapshot(&selected.index_db_path()) {
        Ok((conn, count)) => (selected, conn, count),
        Err(error) if is_index_corruption(&error) => {
            let recovered = recover_vault_index_after_error(selected, &error)?;
            let path = recovered.index_db_path();
            let (conn, count) = open_snapshot(&path).map_err(|error| unavailable(&path, error))?;
            (recovered, conn, count)
        }
        Err(error) => return Err(unavailable(&selected.index_db_path(), error)),
    };
    remove_retired_generations(&opened.0);
    Ok(opened)
}

/// Byte of a WAL database's shared memory file on which every connection to
/// the database holds a read lock for as long as it is open: SQLite's
/// dead-man switch (`UNIX_SHM_DMS` in `os_unix.c`, after the 8 lock bytes
/// that start at 120).
const SQLITE_SHM_DMS_BYTE: libc::off_t = 128;

/// Remove every index generation of the space but the current one, once the
/// current one opened (SPEC_DEEP_AUDIT.md, Н14, Е5.14). A generation another
/// process still uses stays: one that chooses or builds a database there
/// holds its lock files, and one with a database open holds SQLite's lock on
/// its shared memory file. Before 13.10.2026 every schema change left the
/// previous generation behind for good, 150 MB for one space. A failure is
/// logged and leaves the generation for the next opening.
fn remove_retired_generations(vault: &VaultLayout) {
    let indexes = vault.derived_root().join("indexes");
    let Ok(entries) = std::fs::read_dir(&indexes) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_name() == crate::domain::vault::INDEX_GENERATION || !path.is_dir() {
            continue;
        }
        match generation_in_use(&path) {
            Ok(true) => log::info!("index generation {} is in use; kept", path.display()),
            Ok(false) => match std::fs::remove_dir_all(&path) {
                Ok(()) => log::info!("removed retired index generation {}", path.display()),
                Err(error) => log::warn!(
                    "retired index generation {} stays: {error}",
                    path.display()
                ),
            },
            Err(error) => log::warn!(
                "retired index generation {} stays, its use is unknown: {error:#}",
                path.display()
            ),
        }
    }
}

/// Whether another process chooses, builds or has open a database of the
/// generation at `directory`.
fn generation_in_use(directory: &Path) -> Result<bool> {
    for name in ["selection.lock", "build.lock"] {
        let path = directory.join(name);
        let file = match OpenOptions::new().read(true).write(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error).with_context(|| format!("open {}", path.display())),
        };
        // Closing the file at the end of the turn releases the lock.
        if file.try_lock_exclusive().is_err() {
            return Ok(true);
        }
    }
    for shm in shared_memory_files(directory)? {
        if locked_by_another_process(&shm)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The shared memory files of the databases of a generation: its own and
/// its recovery slots'.
fn shared_memory_files(directory: &Path) -> Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    let mut folders = vec![directory.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder)
            .with_context(|| format!("list {}", folder.display()))?
            .flatten()
        {
            let path = entry.path();
            if path.is_dir() {
                if folder == directory {
                    folders.push(path);
                }
            } else if path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with("-shm"))
            {
                files.push(path);
            }
        }
    }
    Ok(files)
}

/// Whether a process other than this one holds SQLite's open-database lock
/// on the shared memory file at `path`. POSIX record locks are per process:
/// this process's own locks are never reported.
fn locked_by_another_process(path: &Path) -> Result<bool> {
    use std::os::unix::io::AsRawFd;
    let file = std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    // SAFETY: `flock` is plain data; zero is a valid value of every field.
    let mut probe: libc::flock = unsafe { std::mem::zeroed() };
    probe.l_type = libc::F_WRLCK as libc::c_short;
    probe.l_whence = libc::SEEK_SET as libc::c_short;
    probe.l_start = SQLITE_SHM_DMS_BYTE;
    probe.l_len = 1;
    // SAFETY: the descriptor is open for the call, and `probe` is a valid
    // `flock` the call fills in.
    let answer = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETLK, &mut probe) };
    if answer == -1 {
        return Err(std::io::Error::last_os_error())
            .with_context(|| format!("ask the locks of {}", path.display()));
    }
    Ok(probe.l_type != libc::F_UNLCK as libc::c_short)
}

fn open_snapshot(path: &Path) -> Result<(Connection, usize)> {
    let conn = open_or_create(path)?;
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM elements", [], |row| row.get(0))?;
    Ok((conn, count.try_into().context("invalid element count")?))
}

/// Execute a read-only projection query and rebuild once on a detected corrupt
/// data/FTS page. Source writes cannot run on either query connection.
/// The returned layout tells the session owner which recovered slot to adopt.
pub fn read_vault_projection<T>(
    vault: &VaultLayout,
    query: impl Fn(&Connection) -> Result<T>,
) -> Result<(VaultLayout, T)> {
    read_projection_with_recovery(vault, query, false)
}

/// Search queries may refresh only derived search chunks/embeddings as before.
/// This retry boundary must never wrap a source mutation or save operation.
pub fn read_search_projection<T>(
    vault: &VaultLayout,
    query: impl Fn(&Connection) -> Result<T>,
) -> Result<(VaultLayout, T)> {
    read_projection_with_recovery(vault, query, true)
}

fn read_projection_with_recovery<T>(
    vault: &VaultLayout,
    query: impl Fn(&Connection) -> Result<T>,
    derived_search_writes: bool,
) -> Result<(VaultLayout, T)> {
    let attempt = |layout: &VaultLayout| -> Result<T> {
        let conn = if derived_search_writes {
            open_or_create(&layout.index_db_path())?
        } else {
            open_read_only(&layout.index_db_path())?
        };
        query(&conn)
    };
    match attempt(vault) {
        Ok(value) => Ok((vault.clone(), value)),
        Err(error) if is_index_corruption(&error) => {
            let recovered = recover_vault_index_after_error(vault.clone(), &error)?;
            let conn = open_or_create(&recovered.index_db_path())?;
            super::reconcile::reconcile_vault(&conn, &recovered)?;
            drop(conn);
            let value = attempt(&recovered)?;
            Ok((recovered, value))
        }
        Err(error) => Err(error),
    }
}

fn resolve_index_slot(
    vault: VaultLayout,
    damaged: Option<&Path>,
) -> std::result::Result<VaultLayout, IndexSelectionError> {
    let _write = crate::storage::source_mutation::begin_write()
        .map_err(|error| unavailable(&vault.index_generation_dir(), error))?;
    let directory = vault.index_generation_dir();
    std::fs::create_dir_all(&directory).map_err(|error| unavailable(&directory, error))?;
    let lock_path = directory.join("selection.lock");
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|error| unavailable(&lock_path, error))?;
    lock.lock_exclusive()
        .map_err(|error| unavailable(&lock_path, error))?;
    let selector = directory.join(ACTIVE_SLOT_FILE);
    let mut initial_slot = None;
    let mut never_selected = false;
    let mut slot = match std::fs::read(&selector) {
        Ok(value) => match std::str::from_utf8(&value)
            .ok()
            .and_then(|value| value.trim().parse::<u64>().ok())
        {
            Some(slot) => {
                initial_slot = Some(slot);
                slot
            }
            None => {
                let mut random = [0u8; 16];
                getrandom::fill(&mut random)
                    .map_err(|error| unavailable(&selector, anyhow::anyhow!(error.to_string())))?;
                let evidence = directory.join(format!(
                    "invalid-selector-{:032x}",
                    u128::from_le_bytes(random)
                ));
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&evidence)
                    .map_err(|error| unavailable(&evidence, error))?;
                file.write_all(&value)
                    .and_then(|()| file.sync_all())
                    .map_err(|error| unavailable(&evidence, error))?;
                next_unused_slot(&directory).map_err(|error| unavailable(&directory, error))?
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            never_selected = true;
            0
        }
        Err(error) => return Err(unavailable(&selector, error)),
    };
    let mut rejected = 0usize;
    const MAX_REJECTED_SLOTS: usize = 16;
    loop {
        let path = slot_path(&directory, slot);
        if !path.exists() {
            // The first database of the generation starts from the previous
            // generation's. A slot chosen after a rejected or damaged
            // database is always built from the sources.
            if never_selected && slot == 0 && rejected == 0 && damaged.is_none() {
                seed_from_previous_generation(&vault, &path);
            }
            // A failed creation is environmental and is never retried in a loop.
            drop(open_or_create(&path).map_err(|error| unavailable(&path, error))?);
            super::files::write_atomically(&selector, slot.to_string().as_bytes())
                .map_err(|error| unavailable(&selector, error))?;
            return Ok(vault.with_index_db_path(path));
        }
        match if damaged == Some(path.as_path()) {
            Ok(false)
        } else {
            compatible_slot(&path)
        } {
            Ok(true) => {
                if initial_slot != Some(slot) {
                    super::files::write_atomically(&selector, slot.to_string().as_bytes())
                        .map_err(|error| unavailable(&selector, error))?;
                }
                return Ok(vault.with_index_db_path(path));
            }
            Ok(false) => {
                log::warn!(
                    "preserving incompatible or damaged index at {}",
                    path.display()
                );
                rejected += 1;
                slot = if rejected == MAX_REJECTED_SLOTS {
                    next_unused_slot(&directory).map_err(|error| unavailable(&directory, error))?
                } else {
                    slot.checked_add(1)
                        .ok_or_else(|| IndexSelectionError::SlotsExhausted {
                            path: directory.clone(),
                        })?
                };
            }
            Err(error) => return Err(unavailable(&path, error)),
        }
    }
}

/// Start the first database of the current generation from the database the
/// previous generation selected: a copy of it stands at `destination`, and
/// opening it migrates the copy (`migrations::migrate_and_validate`).
///
/// The copy is one consistent snapshot (`VACUUM INTO`), whoever else has the
/// previous database open; that database is not written. The previous
/// generation stays where it is and is removed like any retired one
/// (`remove_retired_generations`). Whatever the copy holds that the space no
/// longer does, the first pass over the space corrects, as it corrects an
/// index that missed changes while the application was closed.
///
/// Nothing is copied when the previous generation has no database of its
/// schema version. The copy is made and migrated beside `destination`
/// (`index.db.seed`) and renamed into place when it is whole, so a failure
/// or a process stopped midway leaves no database at `destination`: the
/// generation is then built from the sources, and the next opening removes
/// what the attempt left.
fn seed_from_previous_generation(vault: &VaultLayout, destination: &Path) {
    let (generation, schema) = SEED_GENERATION;
    let directory = vault.derived_root().join("indexes").join(generation);
    let seeded = (|| -> Result<bool> {
        let slot = match std::fs::read(directory.join(ACTIVE_SLOT_FILE)) {
            Ok(bytes) => match std::str::from_utf8(&bytes).ok().and_then(|value| value.trim().parse::<u64>().ok()) {
                Some(slot) => slot,
                None => return Ok(false),
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
            Err(error) => return Err(error.into()),
        };
        let source = slot_path(&directory, slot);
        if !source.is_file() {
            return Ok(false);
        }
        // Read-only by its open flags alone: `VACUUM INTO` is refused on a
        // connection under `query_only`, which `open_read_only` sets.
        let conn = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .with_context(|| format!("failed to open {}", source.display()))?;
        conn.busy_timeout(std::time::Duration::from_millis(5000))?;
        let installed: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if installed != schema {
            return Ok(false);
        }
        // What an interrupted attempt left is no copy: this one starts anew.
        remove_seed_files(destination)?;
        let partial = seed_path(destination);
        let target = partial.to_str().context("the index path is not UTF-8")?;
        conn.execute("VACUUM INTO ?1", [target])
            .context("failed to copy the previous generation's index")?;
        drop(conn);
        // The copy is migrated under its own name and stands at
        // `destination` only whole: a process stopped anywhere before the
        // rename leaves nothing the selection could take for a database.
        let copy = open_or_create(&partial)?;
        copy.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .context("failed to settle the migrated copy")?;
        drop(copy);
        for journal in ["db.seed-wal", "db.seed-shm"] {
            match std::fs::remove_file(destination.with_extension(journal)) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
                _ => {}
            }
        }
        std::fs::rename(&partial, destination).context("failed to place the copied index")?;
        Ok(true)
    })();
    match seeded {
        Ok(true) => log::info!("index generation started from {}", directory.display()),
        Ok(false) => {}
        Err(error) => {
            log::warn!(
                "index of {} is not carried over, the generation is built from the notes: {error:#}",
                directory.display()
            );
            if let Err(error) = remove_seed_files(destination) {
                log::warn!("a copy of the previous index stays beside {}: {error:#}", destination.display());
            }
        }
    }
}

/// Where the copy of the previous generation's database is made and
/// migrated before it becomes the database at `destination`.
fn seed_path(destination: &Path) -> PathBuf {
    destination.with_extension("db.seed")
}

/// Remove the copy in the making and its journals.
fn remove_seed_files(destination: &Path) -> Result<()> {
    for suffix in ["db.seed", "db.seed-wal", "db.seed-shm"] {
        let path = destination.with_extension(suffix);
        match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(error).with_context(|| format!("remove {}", path.display()));
            }
            _ => {}
        }
    }
    Ok(())
}

fn next_unused_slot(directory: &Path) -> Result<u64> {
    let mut maximum = 0u64;
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        if let Some(slot) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.strip_prefix("recovery-"))
            .and_then(|value| value.parse::<u64>().ok())
        {
            maximum = maximum.max(slot);
        }
    }
    maximum
        .checked_add(1)
        .context("index recovery slots exhausted")
}

fn compatible_slot(path: &Path) -> Result<bool> {
    let check = (|| -> Result<bool> {
        let conn = open_read_only(path)?;
        let installed: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if installed != CURRENT_SCHEMA_VERSION {
            return Ok(false);
        }
        if let Err(error) = migrations::validate_schema(&conn) {
            // Missing tables/columns are incompatible. Access, busy, I/O and
            // disk-full failures must reach the caller without abandoning data.
            if error
                .chain()
                .any(|cause| cause.downcast_ref::<rusqlite::Error>().is_some())
            {
                return Err(error);
            }
            return Ok(false);
        }
        // Read only bounded schema metadata on the ordinary startup path.
        Ok(true)
    })();
    match check {
        Err(error) if is_index_corruption(&error) => Ok(false),
        other => other,
    }
}

/// A database exists before its first verified source reconciliation is ready.
pub fn index_is_ready(conn: &Connection) -> Result<bool> {
    conn.query_row(
        "SELECT ready FROM index_build_state WHERE singleton = 1",
        [],
        |row| row.get(0),
    )
    .context("failed to read index readiness")
}

/// Persist readiness only after a final source pass confirms the read model.
pub(crate) fn set_index_ready(conn: &Connection, ready: bool) -> Result<()> {
    conn.execute(
        "UPDATE index_build_state SET ready = ?1 WHERE singleton = 1",
        [ready],
    )
    .context("failed to publish index readiness")?;
    Ok(())
}

/// Open an existing database or create a new one at the given path.
pub fn open_or_create(path: &Path) -> Result<Connection> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("failed to create directory: {}", parent.display()))?;
    }
    let conn = Connection::open(path)
        .with_context(|| format!("failed to open database: {}", path.display()))?;
    init_connection(&conn)?;
    Ok(conn)
}

/// Open an existing database in read-only mode for route query paths.
pub fn open_read_only(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .with_context(|| format!("failed to open database read-only: {}", path.display()))?;
    init_read_only_connection(&conn)?;
    Ok(conn)
}

/// Open a fully migrated in-memory database for tests.
pub fn open_memory() -> Result<Connection> {
    let conn = Connection::open_in_memory().context("failed to open in-memory database")?;
    init_connection(&conn)?;
    Ok(conn)
}

fn init_connection(conn: &Connection) -> Result<()> {
    // SQLite's busy handler does not serialize concurrent journal-mode changes.
    // Keep connection PRAGMAs and migrations inside one process-owned boundary;
    // BEGIN IMMEDIATE remains the cross-process migration lock.
    let _guard = CONNECTION_INIT_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    // Refuse newer databases before journal PRAGMAs can change their bytes.
    let installed: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    anyhow::ensure!(installed <= CURRENT_SCHEMA_VERSION,
        "database schema version {installed} is newer than supported version {CURRENT_SCHEMA_VERSION}");
    apply_pragmas(conn)?;
    migrations::migrate_and_validate(conn)?;
    // Every row this connection writes to the tables a feed row is read from
    // is told to the commands that name the elements they changed
    // (SPEC_INTEGRATION.md, «Список изменённых элементов»).
    crate::storage::feed_changes::listen(conn);
    Ok(())
}

/// Begin a write transaction of the index: `BEGIN IMMEDIATE` takes the write
/// lock before the first read, so a transaction that reads and then writes
/// waits for another writer up to `busy_timeout`. A transaction begun by
/// `BEGIN` asks for the lock at its first write, on top of its read, and
/// SQLite refuses that at once while another connection writes
/// (SPEC_STORAGE.md, «Прагмы»).
pub fn write_transaction(conn: &Connection) -> rusqlite::Result<rusqlite::Transaction<'_>> {
    rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
}

/// Run `work` as one write of the index that nests. Outside a transaction it
/// is a write transaction of its own ([`write_transaction`]); inside a
/// caller's transaction it is a savepoint `name` of that transaction. Either
/// way a failed `work` leaves nothing of its own written.
///
/// A `SAVEPOINT` outside a transaction begins one by `BEGIN`, which reads
/// first: the reason this does not open with a savepoint there.
pub(crate) fn in_write_scope<T>(
    conn: &Connection,
    name: &'static str,
    work: impl FnOnce() -> Result<T>,
) -> Result<T> {
    if conn.is_autocommit() {
        let transaction = write_transaction(conn)
            .with_context(|| format!("failed to begin the write {name}"))?;
        let value = work()?;
        transaction
            .commit()
            .with_context(|| format!("failed to commit the write {name}"))?;
        return Ok(value);
    }
    conn.execute_batch(&format!("SAVEPOINT {name}"))
        .with_context(|| format!("failed to begin savepoint {name}"))?;
    match work() {
        Ok(value) => {
            conn.execute_batch(&format!("RELEASE SAVEPOINT {name}"))
                .with_context(|| format!("failed to release savepoint {name}"))?;
            Ok(value)
        }
        Err(error) => match conn.execute_batch(&format!("ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name};")) {
            Ok(()) => Err(error),
            Err(rollback) => Err(error.context(format!("savepoint {name} rollback also failed: {rollback}"))),
        },
    }
}

/// Another connection writes the index while the code under test runs.
#[cfg(test)]
pub(crate) mod busy_index {
    use std::cell::RefCell;
    use std::path::Path;

    use rusqlite::Connection;

    /// A write of the other writer that no code under test reads.
    pub(crate) const ANOTHER_WRITE: &str =
        "INSERT INTO vault_conflicts (path, detected_at) VALUES ('Another writer.md', '2026-01-01T00:00:00Z')";

    thread_local! {
        /// The other writer; the wait of the connection under test, which
        /// runs on this thread, lets it commit.
        static OTHER_WRITER: RefCell<Option<Connection>> = const { RefCell::new(None) };
    }

    /// SQLite asks the connection under test to wait for the busy index: the
    /// other writer commits, and SQLite tries again. A transaction refused
    /// without waiting never gets here.
    fn let_the_other_writer_commit(_attempt: i32) -> bool {
        match OTHER_WRITER.with(|writer| writer.borrow_mut().take()) {
            Some(writer) => {
                writer.execute_batch("COMMIT").expect("the other writer commits");
                true
            }
            None => false,
        }
    }

    /// Run `work` on `conn` while another connection holds the write lock of
    /// the index at `path`, after writing `other_write`. The first wait of
    /// `conn` for the lock lets the other writer commit; a transaction that
    /// SQLite refuses without waiting fails with `database is locked`.
    /// `conn` gets back the wait of [`super::apply_pragmas`].
    pub(crate) fn while_another_connection_writes<T>(
        conn: &Connection,
        path: &Path,
        other_write: &str,
        work: impl FnOnce() -> T,
    ) -> T {
        // Opened without the work of `open_or_create`: a migration or a
        // backfill of its own would write before the code under test runs.
        let writer = Connection::open(path).expect("the other writer opens the index");
        writer.execute_batch("BEGIN IMMEDIATE").expect("the other writer takes the lock");
        writer.execute_batch(other_write).expect("the other writer writes");
        OTHER_WRITER.with(|held| *held.borrow_mut() = Some(writer));
        conn.busy_handler(Some(let_the_other_writer_commit)).expect("the wait is set");
        let value = work();
        // A writer still held is one nobody waited for: it ends unwritten.
        drop(OTHER_WRITER.with(|held| held.borrow_mut().take()));
        conn.busy_timeout(std::time::Duration::from_millis(5000)).expect("the wait is restored");
        value
    }
}

fn init_read_only_connection(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA query_only = ON;",
    )?;
    Ok(())
}

fn apply_pragmas(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
        ",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Barrier};

    use super::*;

    fn scalar(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    fn fixture_vault(directory: &Path) -> VaultLayout {
        let source = directory.join("source");
        std::fs::create_dir_all(&source).unwrap();
        VaultLayout::with_derived_root(source, directory.join("derived"))
    }

    /// A process of its own that keeps the database at `path` open, as an
    /// older Mine still running on its generation would. SQLite holds a
    /// lock on the database's shared memory file for as long as it is open.
    fn hold_open_elsewhere(path: &Path) -> std::process::Child {
        use std::io::{BufRead, Write as _};
        let mut child = std::process::Command::new("/usr/bin/sqlite3")
            .arg(path)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .expect("the system sqlite3");
        let stdin = child.stdin.as_mut().unwrap();
        writeln!(stdin, "SELECT 'open' FROM elements LIMIT 1; SELECT 'ready';").unwrap();
        stdin.flush().unwrap();
        // A database with elements answers `open` first.
        let mut answers = std::io::BufReader::new(child.stdout.as_mut().unwrap());
        loop {
            let mut line = String::new();
            assert_ne!(answers.read_line(&mut line).unwrap(), 0, "sqlite3 closed before it was ready");
            if line.trim() == "ready" {
                break;
            }
        }
        child
    }

    /// Н14, Е5.14: an index generation other than the current one is
    /// removed once the current one opens, unless another process still has
    /// it open. Before 13.10.2026 every schema change left the previous
    /// generation behind for good, 150 MB for one space.
    #[test]
    fn opening_the_current_generation_removes_older_ones_nobody_uses() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let indexes = vault.derived_root().join("indexes");
        let retired = indexes.join("schema-6-semantics-1");
        drop(open_or_create(&retired.join("index.db")).unwrap());
        drop(open_or_create(&retired.join("recovery-1").join("index.db")).unwrap());
        let in_use = indexes.join("schema-5-semantics-1");
        drop(open_or_create(&in_use.join("index.db")).unwrap());
        let mut holder = hold_open_elsewhere(&in_use.join("index.db"));

        let (opened, _conn, _) = open_vault_index(vault.clone()).unwrap();

        assert!(opened.index_db_path().starts_with(vault.index_generation_dir()));
        assert!(!retired.exists(), "a generation nobody uses stayed");
        assert!(in_use.join("index.db").exists(), "a generation in use was removed");
        drop(holder.stdin.take());
        holder.wait().unwrap();

        open_vault_index(vault.clone()).unwrap();
        assert!(!in_use.exists());
        assert!(vault.index_generation_dir().join("index.db").exists());
    }

    /// The index of schema 12 as a build of that schema left it, with the
    /// selected database in `slot`: one element with a media file and a
    /// ready preview, one without media.
    fn schema_12_generation(vault: &VaultLayout, slot: u64) -> PathBuf {
        let previous = vault.derived_root().join("indexes").join("schema-12-semantics-1");
        let path = slot_path(&previous, slot);
        let conn = migrations::create_at_version(&path, 12).unwrap();
        conn.execute_batch(
            "INSERT INTO elements (slug, frontmatter_type, element_kind, saved_at, body, media_file,
                                   preview_state, preview_source_stamp, media_index_version)
             VALUES ('Elements/Picture', 'image', 'media', '2026-11-01T10:00:00', '', 'Media/a.jpg',
                     'ready', 'stamp-1', 9),
                    ('Elements/Words', 'article', 'article', '2026-11-02T10:00:00', 'Words', NULL,
                     'ready', 'stamp-2', 9);
             UPDATE index_build_state SET ready = 1;
             INSERT INTO search_document_state (element_id, slug, document_hash)
             SELECT id, slug, 'document-' || id FROM elements;
             INSERT INTO search_chunks (element_id, slug, field, chunk_index, text, start_char, end_char, text_hash)
             SELECT id, slug, 'body', 0, 'Words', 0, 5, 'text-' || id FROM elements;
             INSERT INTO search_embeddings (chunk_id, model_id, dim, vector, text_hash)
             SELECT id, 'model', 2, x'0102030405060708', text_hash FROM search_chunks;",
        )
        .unwrap();
        drop(conn);
        if slot != 0 {
            std::fs::write(previous.join(ACTIVE_SLOT_FILE), slot.to_string()).unwrap();
        }
        previous
    }

    /// A carried row: its name, its media file and the origin of that file,
    /// the state and the stamp of its preview, and its place in the queue of
    /// the conversion.
    type CarriedRow = (String, Option<String>, Option<String>, String, Option<String>, i64);

    fn carried_rows(conn: &Connection) -> Vec<CarriedRow> {
        conn.prepare(
            "SELECT slug, media_file, media_file_origin, preview_state, preview_source_stamp, legacy_format
             FROM elements ORDER BY slug",
        )
        .unwrap()
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    }

    /// Every file of a generation with its bytes, the shared memory file
    /// left out: SQLite keeps the marks of its readers there, and every
    /// reader of a database writes them.
    fn generation_bytes(directory: &Path) -> std::collections::BTreeMap<PathBuf, Vec<u8>> {
        let mut files = std::collections::BTreeMap::new();
        let mut folders = vec![directory.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(&folder).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else if !path.to_string_lossy().ends_with("-shm") {
                    files.insert(path.strip_prefix(directory).unwrap().to_path_buf(), std::fs::read(&path).unwrap());
                }
            }
        }
        files
    }

    /// The search documents, fragments and vectors of an index.
    fn search_rows(conn: &Connection) -> Vec<(String, String, String, Vec<u8>)> {
        conn.prepare(
            "SELECT d.slug, d.document_hash, c.text_hash, e.vector
             FROM search_document_state d
             JOIN search_chunks c ON c.element_id = d.element_id
             JOIN search_embeddings e ON e.chunk_id = c.id
             ORDER BY d.slug",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    }

    /// SPEC_NOTE_BODY_CONTENT.md, МТ8.1, МТ-Т5: schema 13 lives in its own
    /// generation and starts from the index of schema 12. The step fills the
    /// origin of every media file from the row itself; no note is read (the
    /// space holds none), previews keep their state, and the generation of
    /// schema 12 another process holds open stays as it was.
    #[test]
    fn schema_13_starts_from_the_index_of_schema_12_without_reading_a_note() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let previous = schema_12_generation(&vault, 0);
        let mut holder = hold_open_elsewhere(&previous.join("index.db"));
        let previous_before = generation_bytes(&previous);
        let search_before = search_rows(&open_read_only(&previous.join("index.db")).unwrap());
        assert_eq!(search_before.len(), 2);

        let (opened, conn, count) = open_vault_index(vault.clone()).unwrap();

        // The database of schema 12 another process has open was copied as
        // it stood, and not one byte of its generation changed.
        assert_eq!(generation_bytes(&previous), previous_before);
        // The search documents, fragments and vectors came with the copy.
        assert_eq!(search_rows(&conn), search_before);
        assert!(!seed_path(&opened.index_db_path()).exists());

        assert!(vault.index_generation_dir().ends_with("schema-13-semantics-1"));
        assert!(opened.index_db_path().starts_with(vault.index_generation_dir()));
        let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
        assert_eq!(version, 13);
        assert_eq!(count, 2);
        assert_eq!(
            carried_rows(&conn),
            [
                (
                    "Elements/Picture".to_string(),
                    Some("Media/a.jpg".to_string()),
                    Some("property".to_string()),
                    "ready".to_string(),
                    Some("stamp-1".to_string()),
                    0
                ),
                ("Elements/Words".to_string(), None, None, "ready".to_string(), Some("stamp-2".to_string()), 0),
            ]
        );
        assert!(index_is_ready(&conn).unwrap(), "a carried index is as ready as it was");

        // The database of schema 12 is another build's: it is read, never
        // written, and stays while that build has it open.
        let left = open_read_only(&previous.join("index.db")).unwrap();
        let left_version: i64 = left.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
        assert_eq!(left_version, 12);
        drop(left);
        drop(holder.stdin.take());
        holder.wait().unwrap();

        // Once nobody uses it, it goes like any retired generation.
        drop(conn);
        open_vault_index(vault.clone()).unwrap();
        assert!(!previous.exists());
    }

    /// The index is carried over from the database the previous generation
    /// selected, a recovery slot included.
    #[test]
    fn the_selected_slot_of_schema_12_is_the_one_carried_over() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        schema_12_generation(&vault, 2);

        let (_, conn, count) = open_vault_index(vault).unwrap();

        assert_eq!(count, 2);
        assert_eq!(carried_rows(&conn)[0].2.as_deref(), Some("property"));
    }

    /// Only the first database of the generation starts from the previous
    /// one. A slot chosen after a damaged database is built from the
    /// sources: what damaged the database may have come with the copy.
    #[test]
    fn a_slot_chosen_after_a_damaged_database_is_built_from_the_sources() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let previous = schema_12_generation(&vault, 0);
        let mut holder = hold_open_elsewhere(&previous.join("index.db"));
        let (selected, conn, count) = open_vault_index(vault.clone()).unwrap();
        assert_eq!(count, 2);
        drop(conn);

        let corruption: anyhow::Error =
            rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT), None).into();
        let recovered = recover_vault_index_after_error(selected.clone(), &corruption).unwrap();

        assert_ne!(recovered.index_db_path(), selected.index_db_path());
        let (_, count) = open_snapshot(&recovered.index_db_path()).unwrap();
        assert_eq!(count, 0);
        assert!(previous.join("index.db").exists());
        drop(holder.stdin.take());
        holder.wait().unwrap();
    }

    /// A previous generation nobody has open is copied the same way: its
    /// database stays byte for byte. SQLite reads a database in WAL mode only
    /// with its journal beside it, so a reader of a database nobody has open
    /// leaves an empty journal there, as every reader of it does; nothing
    /// else appears.
    #[test]
    fn copying_the_index_of_schema_12_changes_no_byte_of_it() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let previous = schema_12_generation(&vault, 0);
        let before = generation_bytes(&previous);

        let selected = resolve_vault_index(vault).unwrap();

        let mut after = generation_bytes(&previous);
        assert_eq!(after.remove(Path::new("index.db-wal")), Some(Vec::new()));
        assert_eq!(after, before);
        let (_, count) = open_snapshot(&selected.index_db_path()).unwrap();
        assert_eq!(count, 2);
    }

    /// A process stopped while it copied or migrated leaves a copy in the
    /// making and no database: nothing was selected. The next opening
    /// starts the copy anew.
    #[test]
    fn an_interrupted_copy_is_never_selected_and_the_next_opening_starts_anew() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        schema_12_generation(&vault, 0);
        let generation = vault.index_generation_dir();
        std::fs::create_dir_all(&generation).unwrap();
        let destination = generation.join("index.db");
        // Stopped mid-copy: half a file. Stopped mid-migration: a journal.
        std::fs::write(seed_path(&destination), b"SQLite format 3\0 cut short").unwrap();
        std::fs::write(destination.with_extension("db.seed-wal"), b"journal").unwrap();
        assert!(!destination.exists());
        assert!(!generation.join(ACTIVE_SLOT_FILE).exists());
        assert!(existing_selected_index(&vault).unwrap().is_none());

        let (opened, conn, count) = open_vault_index(vault.clone()).unwrap();

        assert_eq!(opened.index_db_path(), destination);
        assert_eq!(count, 2);
        assert_eq!(carried_rows(&conn)[0].2.as_deref(), Some("property"));
        assert!(!seed_path(&destination).exists());
        assert!(!destination.with_extension("db.seed-wal").exists());
    }

    /// A copy that does not migrate never stands at the place of the
    /// database: the generation is built from the sources.
    #[test]
    fn a_copy_that_does_not_migrate_leaves_the_generation_to_be_built() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let previous = schema_12_generation(&vault, 0);
        // The step adds a column that is already there: it fails.
        let conn = Connection::open(previous.join("index.db")).unwrap();
        conn.execute_batch("ALTER TABLE elements ADD COLUMN media_file_origin TEXT;").unwrap();
        drop(conn);

        let (opened, conn, count) = open_vault_index(vault.clone()).unwrap();

        assert_eq!(count, 0);
        let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
        assert_eq!(version, 13);
        assert_eq!(opened.index_db_path(), vault.index_generation_dir().join("index.db"));
        assert!(!seed_path(&opened.index_db_path()).exists());
        assert!(!opened.index_db_path().with_extension("db.seed-wal").exists());
    }

    /// A previous index that cannot be copied, or is of another schema,
    /// leaves the generation to be built from the sources, with nothing of
    /// the failed copy beside it.
    #[test]
    fn an_index_that_cannot_be_carried_over_leaves_an_empty_one() {
        for damage in ["not a database", "another schema"] {
            let directory = tempfile::tempdir().unwrap();
            let vault = fixture_vault(directory.path());
            let previous = vault.derived_root().join("indexes").join("schema-12-semantics-1");
            match damage {
                "not a database" => {
                    std::fs::create_dir_all(&previous).unwrap();
                    std::fs::write(previous.join("index.db"), b"these bytes are no database").unwrap();
                }
                _ => drop(migrations::create_at_version(&previous.join("index.db"), 11).unwrap()),
            }

            let (opened, conn, count) = open_vault_index(vault.clone()).unwrap();

            assert_eq!(count, 0, "{damage}");
            let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
            assert_eq!(version, 13, "{damage}");
            assert_eq!(opened.index_db_path(), vault.index_generation_dir().join("index.db"));
            assert!(!vault.index_generation_dir().join("index.db.seed").exists(), "{damage}");
        }
    }

    #[test]
    fn reliability_optional_diagnostics_never_create_or_repair_index() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        assert!(existing_selected_index(&vault).unwrap().is_none());
        assert!(!vault.derived_root().exists());
        let generation = vault.index_generation_dir();
        std::fs::create_dir_all(&generation).unwrap();
        let pointer = generation.join(ACTIVE_SLOT_FILE);
        std::fs::write(&pointer, b"malformed pointer").unwrap();
        assert!(existing_selected_index(&vault).unwrap().is_none());
        assert_eq!(std::fs::read(pointer).unwrap(), b"malformed pointer");
        assert!(!vault.index_db_path().exists());
    }

    #[test]
    fn reliability_optional_diagnostics_use_selected_recovery_slot() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        std::fs::create_dir_all(vault.index_generation_dir()).unwrap();
        std::fs::write(vault.index_db_path(), b"preserved damage").unwrap();
        let selected = resolve_vault_index(vault.clone()).unwrap();
        let diagnostic = existing_selected_index(&vault).unwrap().unwrap();
        assert_eq!(diagnostic.index_db_path(), selected.index_db_path());
        assert_eq!(
            std::fs::read(vault.index_db_path()).unwrap(),
            b"preserved damage"
        );
    }

    #[test]
    fn reliability_newer_shared_index_is_untouched() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        std::fs::create_dir_all(vault.derived_root()).unwrap();
        let shared = vault.derived_root().join("index.db");
        let old = Connection::open(&shared).unwrap();
        old.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION + 1)
            .unwrap();
        drop(old);
        let before = std::fs::read(&shared).unwrap();
        let selected = resolve_vault_index(vault).unwrap();
        let conn = open_or_create(&selected.index_db_path()).unwrap();
        assert!(!index_is_ready(&conn).unwrap());
        assert_eq!(std::fs::read(&shared).unwrap(), before);
        assert_ne!(selected.index_db_path(), shared);
    }

    #[test]
    fn reliability_corrupt_slot_is_preserved_and_recovery_is_reused() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let original = vault.index_db_path();
        std::fs::create_dir_all(original.parent().unwrap()).unwrap();
        std::fs::write(&original, b"corrupt database evidence").unwrap();
        std::fs::write(vault.derived_root().join("save-journal.json"), b"pending").unwrap();
        let selected = resolve_vault_index(vault.clone()).unwrap();
        assert_ne!(selected.index_db_path(), original);
        assert_eq!(
            std::fs::read(&original).unwrap(),
            b"corrupt database evidence"
        );
        assert_eq!(
            std::fs::read(vault.derived_root().join("save-journal.json")).unwrap(),
            b"pending"
        );
        assert_eq!(
            resolve_vault_index(vault).unwrap().index_db_path(),
            selected.index_db_path()
        );
    }

    #[test]
    fn reliability_newer_managed_slot_and_live_connection_are_preserved() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let old = open_or_create(&vault.index_db_path()).unwrap();
        old.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION + 1)
            .unwrap();
        old.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .unwrap();
        let before = std::fs::read(vault.index_db_path()).unwrap();
        let selected = resolve_vault_index(vault.clone()).unwrap();
        assert_ne!(selected.index_db_path(), vault.index_db_path());
        assert_eq!(
            scalar(&old, "PRAGMA user_version"),
            CURRENT_SCHEMA_VERSION + 1
        );
        assert_eq!(std::fs::read(vault.index_db_path()).unwrap(), before);
        assert!(open_or_create(&vault.index_db_path()).is_err());
        assert_eq!(std::fs::read(vault.index_db_path()).unwrap(), before);
    }

    #[test]
    fn reliability_valid_schema_with_corrupt_data_page_recovers_on_snapshot_read() {
        let directory = tempfile::tempdir().unwrap();
        let vault = resolve_vault_index(fixture_vault(directory.path())).unwrap();
        let conn = open_or_create(&vault.index_db_path()).unwrap();
        conn.execute("INSERT INTO elements (slug, frontmatter_type, saved_at, body) VALUES ('broken', 'article', '2026-01-01T00:00:00Z', 'content')", []).unwrap();
        let page_size = scalar(&conn, "PRAGMA page_size") as usize;
        let root_page: i64 = conn
            .query_row(
                "SELECT rootpage FROM sqlite_master WHERE name = 'elements'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .unwrap();
        drop(conn);
        let mut bytes = std::fs::read(vault.index_db_path()).unwrap();
        bytes[(root_page as usize - 1) * page_size] = 0xff;
        std::fs::write(vault.index_db_path(), &bytes).unwrap();
        // sqlite_master and required table definitions remain readable.
        assert!(compatible_slot(&vault.index_db_path()).unwrap());
        let (recovered, conn, count) = open_vault_index(vault.clone()).unwrap();
        assert_ne!(recovered.index_db_path(), vault.index_db_path());
        assert_eq!(count, 0);
        assert!(!index_is_ready(&conn).unwrap());
        assert_eq!(std::fs::read(vault.index_db_path()).unwrap(), bytes);
    }

    #[test]
    fn reliability_busy_and_disk_full_do_not_trigger_slot_recovery() {
        let directory = tempfile::tempdir().unwrap();
        let vault = resolve_vault_index(fixture_vault(directory.path())).unwrap();
        for code in [
            rusqlite::ffi::SQLITE_BUSY,
            rusqlite::ffi::SQLITE_FULL,
            rusqlite::ffi::SQLITE_IOERR,
        ] {
            let error: anyhow::Error =
                rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None).into();
            assert!(!is_index_corruption(&error));
            assert!(recover_vault_index_after_error(vault.clone(), &error).is_err());
        }
        assert!(!vault.index_generation_dir().join("recovery-1").exists());
    }

    #[test]
    fn reliability_late_fts_read_recovers_once_without_source_changes() {
        let directory = tempfile::tempdir().unwrap();
        let vault = resolve_vault_index(fixture_vault(directory.path())).unwrap();
        let source = vault.root().join("Source.md");
        std::fs::write(&source, "# Search document\nneedle").unwrap();
        let original_source = std::fs::read(&source).unwrap();
        let conn = open_or_create(&vault.index_db_path()).unwrap();
        super::super::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let page_size = scalar(&conn, "PRAGMA page_size") as usize;
        let root_page: i64 = conn
            .query_row(
                "SELECT rootpage FROM sqlite_master WHERE name = 'elements_fts_data'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .unwrap();
        drop(conn);
        let mut evidence = std::fs::read(vault.index_db_path()).unwrap();
        evidence[(root_page as usize - 1) * page_size] = 0xff;
        std::fs::write(vault.index_db_path(), &evidence).unwrap();
        assert!(compatible_slot(&vault.index_db_path()).unwrap());
        let attempts = std::sync::atomic::AtomicUsize::new(0);
        let (recovered, count) = read_vault_projection(&vault, |conn| {
            attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM elements_fts WHERE elements_fts MATCH 'needle'",
                [],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .unwrap();
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert_eq!(count, 1);
        assert_ne!(recovered.index_db_path(), vault.index_db_path());
        assert_eq!(std::fs::read(vault.index_db_path()).unwrap(), evidence);
        assert_eq!(std::fs::read(source).unwrap(), original_source);
        assert!(!vault.mine_dir().join("file-identity.json").exists());
    }

    #[test]
    fn reliability_late_busy_read_is_not_retried_and_read_owner_rejects_sql_writes() {
        let directory = tempfile::tempdir().unwrap();
        let vault = resolve_vault_index(fixture_vault(directory.path())).unwrap();
        let attempts = std::sync::atomic::AtomicUsize::new(0);
        let result: Result<(VaultLayout, ())> = read_vault_projection(&vault, |_| {
            attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
                None,
            )
            .into())
        });
        assert!(result.is_err());
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(!vault.index_generation_dir().join("recovery-1").exists());
        assert!(
            read_vault_projection(&vault, |conn| Ok(conn.execute("DELETE FROM elements", [])?))
                .is_err()
        );
        assert!(!vault.index_generation_dir().join("recovery-1").exists());
    }

    #[test]
    fn reliability_concurrent_resolvers_share_one_recovery_slot() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        std::fs::create_dir_all(vault.index_generation_dir()).unwrap();
        std::fs::write(vault.index_db_path(), b"damaged").unwrap();
        let handles = (0..4)
            .map(|_| {
                let vault = vault.clone();
                std::thread::spawn(move || resolve_vault_index(vault).unwrap().index_db_path())
            })
            .collect::<Vec<_>>();
        let selected = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect::<Vec<_>>();
        assert!(selected.iter().all(|path| path == &selected[0]));
    }

    #[test]
    fn reliability_child_resolver() {
        let Some(root) = std::env::var_os("MINE_INDEX_PROCESS_FIXTURE") else {
            return;
        };
        let vault = fixture_vault(Path::new(&root));
        let vault = resolve_vault_index(vault).unwrap();
        let conn = open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert!(index_is_ready(&conn).unwrap());
    }

    #[test]
    fn reliability_processes_build_one_generation_without_duplicates() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        std::fs::write(vault.root().join("Plain.md"), "# One document").unwrap();
        std::fs::create_dir_all(vault.index_generation_dir()).unwrap();
        std::fs::write(vault.index_db_path(), b"damaged").unwrap();
        let children = (0..3)
            .map(|_| {
                std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", "storage::db::tests::reliability_child_resolver"])
                    .env("MINE_INDEX_PROCESS_FIXTURE", directory.path())
                    .stdout(std::process::Stdio::null())
                    .spawn()
                    .unwrap()
            })
            .collect::<Vec<_>>();
        for mut child in children {
            assert!(child.wait().unwrap().success());
        }
        let selected = resolve_vault_index(vault.clone()).unwrap();
        let conn = open_read_only(&selected.index_db_path()).unwrap();
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM elements"), 1);
        assert!(index_is_ready(&conn).unwrap());
        assert_eq!(std::fs::read(vault.index_db_path()).unwrap(), b"damaged");
    }

    #[test]
    fn reliability_environment_error_does_not_allocate_recovery() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        std::fs::create_dir_all(vault.index_db_path()).unwrap();
        assert!(matches!(
            resolve_vault_index(vault.clone()),
            Err(IndexSelectionError::Unavailable { .. })
        ));
        assert!(!vault.index_generation_dir().join("recovery-1").exists());
    }

    #[test]
    fn reliability_interrupted_build_resumes_and_checks_changes_during_scan() {
        let directory = tempfile::tempdir().unwrap();
        let vault = resolve_vault_index(fixture_vault(directory.path())).unwrap();
        std::fs::write(vault.root().join("a.md"), "# Before").unwrap();
        std::fs::write(vault.root().join("b.md"), "# Second").unwrap();
        let conn = open_or_create(&vault.index_db_path()).unwrap();
        assert!(!index_is_ready(&conn).unwrap());
        drop(conn);
        let conn = open_or_create(&vault.index_db_path()).unwrap();
        let changed = std::sync::atomic::AtomicBool::new(false);
        let report = crate::storage::reconcile::reconcile_vault_with_progress(
            &conn,
            &vault,
            &|processed, _| {
                if processed == 2 && !changed.swap(true, std::sync::atomic::Ordering::SeqCst) {
                    std::fs::write(vault.root().join("a.md"), "# Changed during build").unwrap();
                }
            },
        )
        .unwrap();
        assert!(report.is_fresh());
        assert!(index_is_ready(&conn).unwrap());
        let body: String = conn
            .query_row("SELECT body FROM elements WHERE slug = 'a'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(body.contains("Changed during build"));
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM elements"), 2);
    }

    #[test]
    fn reliability_unknown_selector_is_preserved_and_space_remains_available() {
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        std::fs::create_dir_all(vault.index_generation_dir()).unwrap();
        let selector = vault.index_generation_dir().join(ACTIVE_SLOT_FILE);
        std::fs::write(&selector, b"future format").unwrap();
        let selected = resolve_vault_index(vault.clone()).unwrap();
        assert!(selected.index_db_path().exists());
        let evidence = std::fs::read_dir(vault.index_generation_dir())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| {
                path.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("invalid-selector-")
            })
            .unwrap();
        assert_eq!(std::fs::read(evidence).unwrap(), b"future format");
        assert_eq!(std::fs::read_to_string(selector).unwrap(), "1");
    }

    #[test]
    fn reliability_external_fixture() {
        let directory = tempfile::tempdir().unwrap();
        let vault = match (
            std::env::var_os("MINE_RELIABILITY_SOURCE"),
            std::env::var_os("MINE_RELIABILITY_DERIVED"),
        ) {
            (Some(source), Some(derived)) => {
                VaultLayout::with_derived_root(source.into(), derived.into())
            }
            (None, None) => {
                let vault = fixture_vault(directory.path());
                std::fs::write(
                    vault.root().join("Plain.md"),
                    "# Ordinary Markdown\nUnknown [[target]]",
                )
                .unwrap();
                vault
            }
            _ => panic!("fixture requires both source and derived paths"),
        };
        let vault = resolve_vault_index(vault).unwrap();
        let conn = open_or_create(&vault.index_db_path()).unwrap();
        let first = crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert!(first.is_fresh(), "{:?}", first.errors);
        let second = crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert_eq!(second.content_reads, 0);
        assert!(index_is_ready(&conn).unwrap());
        drop(conn);
        let reopened = resolve_vault_index(vault.clone()).unwrap();
        assert_eq!(reopened.index_db_path(), vault.index_db_path());
    }

    /// INV-02, SPEC_DEEP_AUDIT.md Е7.8: every case the versioned reliability
    /// fixture names is checked by what the index does with it, not counted
    /// as a label. A case without a check here fails this test, so a label
    /// cannot stand in for a behavior.
    #[test]
    fn reliability_fixture_cases_have_their_behavior() {
        use crate::storage::cloud_files::test_seam;
        use crate::storage::index;

        let fixture: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../scripts/fixtures/reliability/source-v1.json"
            ))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(fixture["synthetic"], true);
        let directory = tempfile::tempdir().unwrap();
        let vault = fixture_vault(directory.path());
        let root = std::fs::canonicalize(vault.root()).unwrap();
        let vault = VaultLayout::with_derived_root(root.clone(), directory.path().join("derived"));
        for (name, content) in fixture["files"].as_object().unwrap() {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, content.as_str().unwrap()).unwrap();
        }
        let before: Vec<(PathBuf, Vec<u8>)> = fixture["files"]
            .as_object()
            .unwrap()
            .keys()
            .map(|name| (root.join(name), std::fs::read(root.join(name)).unwrap()))
            .collect();
        // `unavailable-cloud-file`: one note's contents are in iCloud
        // (`SF_DATALESS`, which a test stands in for).
        let cloud_note = root.join("B/Same.md");
        test_seam::mark_offloaded(&cloud_note);

        let vault = resolve_vault_index(vault).unwrap();
        let conn = open_or_create(&vault.index_db_path()).unwrap();
        let report = crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert!(report.is_fresh(), "{:?}", report.errors);
        let indexed = |slug: &str| {
            index::get_element(&conn, slug)
                .unwrap()
                .unwrap_or_else(|| panic!("{slug} is not in the index"))
        };
        let resolved = |slug: &str| -> Vec<Option<String>> {
            let element = indexed(slug);
            let mut resolver = crate::storage::media_refs::MediaResolver::new(&vault);
            crate::domain::element::iter_file_references(&element.body)
                .iter()
                .map(|reference| {
                    resolver
                        .resolve_file_reference(slug, reference)
                        .map(|path| path.strip_prefix(&root).unwrap().to_string_lossy().into_owned())
                })
                .collect()
        };
        let unicode = "Nested/Unicode ñ 日本";

        for case in fixture["cases"].as_array().unwrap() {
            let case = case.as_str().unwrap();
            match case {
                "plain-markdown" => {
                    let plain = indexed("Plain note");
                    assert!(plain.body.contains("No Mine metadata."), "{plain:?}");
                    assert_eq!(plain.display_title.as_deref(), Some("Ordinary Markdown"));
                }
                "unknown-properties" => {
                    // The element opens; its properties stay in the file (checked
                    // below), not in the text.
                    let element = indexed(unicode);
                    assert!(!element.body.contains("unknown_property"), "{element:?}");
                }
                "malformed-frontmatter" => {
                    let broken = indexed("Broken metadata");
                    assert!(broken.body.contains("Original malformed metadata must survive."), "{broken:?}");
                }
                "unicode" => assert_eq!(indexed(unicode).display_title.as_deref(), Some("Unicode ñ 日本")),
                "spaces" => assert_eq!(indexed("Plain note").slug, "Plain note"),
                "nested-folders" => assert_eq!(indexed(unicode).slug, unicode),
                "duplicate-basenames" => {
                    assert!(indexed("A/Same").body.contains("First duplicate basename"));
                    assert!(indexed("B/Same").body.contains("Second duplicate basename"));
                }
                "relative-links" => {
                    assert!(resolved(unicode).contains(&Some("Plain note.md".to_string())), "{:?}", resolved(unicode));
                }
                "obsidian-links" => {
                    assert!(resolved("Plain note").contains(&Some(format!("{unicode}.md"))));
                    assert!(resolved("Elements/Element").contains(&Some("Plain note.md".to_string())));
                }
                "collections" => {
                    // The page is a collection with its own order and colour,
                    // not an element. The element names it with its folder,
                    // `[[Collections/Collection]]`, and is in it under the
                    // page's name; the file keeps its link as written.
                    // `position` of the page is read as its old order; the
                    // row's `position` is its place in the shown order
                    // (SPEC_COLLECTION_ORDER.md, КП11).
                    let collection: (String, Option<i64>, i64, Option<String>) = conn
                        .query_row("SELECT tag, legacy_position, position, color FROM channels", [], |row| {
                            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                        })
                        .unwrap();
                    assert_eq!(collection, ("Collection".to_string(), Some(1), 0, Some("green".to_string())));
                    assert!(index::get_element(&conn, "Collections/Collection").unwrap().is_none_or(|page| {
                        page.element_kind == crate::domain::element::ElementKind::Channel
                    }));
                    assert_eq!(indexed("Elements/Element").tags, vec!["Collection"]);
                    let counted: Vec<(String, usize)> = index::get_all_tags(&conn)
                        .unwrap()
                        .into_iter()
                        .map(|tag| (tag.tag, tag.count))
                        .collect();
                    assert_eq!(counted, vec![("Collection".to_string(), 1)]);
                }
                "multiple-media" => {
                    // Both pictures stay with the one element, each found from
                    // the note's folder by its `../` path.
                    let pictures: Vec<Option<String>> = resolved(unicode)
                        .into_iter()
                        .filter(|path| path.as_ref().is_some_and(|path| path.ends_with(".svg")))
                        .collect();
                    assert_eq!(
                        pictures,
                        vec![Some("Media/one.svg".to_string()), Some("Media/two.svg".to_string())]
                    );
                }
                "missing-attachment" => {
                    // The element stands; its missing picture resolves to nothing.
                    let missing = crate::domain::element::iter_file_references(&indexed(unicode).body)
                        .into_iter()
                        .find(|reference| reference.target == "missing.png")
                        .expect("the missing picture's link stays in the text");
                    let mut resolver = crate::storage::media_refs::MediaResolver::new(&vault);
                    assert_eq!(resolver.resolve_file_reference(unicode, &missing), None);
                }
                "unavailable-cloud-file" => {
                    // The index pass brings the note down once and shows it;
                    // no other element waits for it.
                    assert_eq!(test_seam::reads_of(&cloud_note), 1);
                    assert!(indexed("B/Same").body.contains("Second duplicate basename"));
                }
                other => panic!("the fixture case {other} has no behavior check"),
            }
        }
        for (path, bytes) in before {
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "{} changed", path.display());
        }
    }

    #[test]
    fn open_memory_applies_schema_and_connection_contract() {
        let conn = open_memory().unwrap();

        assert_eq!(scalar(&conn, "PRAGMA foreign_keys"), 1);
        assert_eq!(scalar(&conn, "PRAGMA user_version"), CURRENT_SCHEMA_VERSION);
        assert_eq!(
            scalar(
                &conn,
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='elements'",
            ),
            1
        );
        assert_eq!(
            scalar(
                &conn,
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type='trigger' AND name IN ('elements_ai', 'elements_ad', 'elements_au')",
            ),
            3
        );
    }

    #[test]
    fn file_database_uses_wal_and_read_only_connections_use_query_only() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        let writer = open_or_create(&db_path).unwrap();
        let mode: String = writer
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");

        let reader = open_read_only(&db_path).unwrap();
        assert_eq!(scalar(&reader, "PRAGMA query_only"), 1);
    }

    #[test]
    fn concurrent_open_serializes_versioned_migrations() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("concurrent.db");
        let barrier = Arc::new(Barrier::new(8));
        let handles = (0..8)
            .map(|_| {
                let db_path = db_path.clone();
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    let conn = open_or_create(&db_path).unwrap();
                    (
                        scalar(&conn, "PRAGMA user_version"),
                        scalar(
                            &conn,
                            "SELECT COUNT(*) FROM sqlite_master
                             WHERE type='trigger' AND name IN ('elements_ai', 'elements_ad', 'elements_au')",
                        ),
                    )
                })
            })
            .collect::<Vec<_>>();

        for handle in handles {
            assert_eq!(handle.join().unwrap(), (CURRENT_SCHEMA_VERSION, 3));
        }
    }

    #[test]
    fn foreign_keys_cascade_owned_relations() {
        let conn = open_memory().unwrap();
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, saved_at, body)
             VALUES ('source', 'article', '2026-01-01T00:00:00Z', '')",
            [],
        )
        .unwrap();
        let element_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO element_tags (element_id, tag) VALUES (?1, 'design')",
            [element_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO wikilinks (source_id, target_slug) VALUES (?1, 'target')",
            [element_id],
        )
        .unwrap();

        conn.execute("DELETE FROM elements WHERE id = ?1", [element_id])
            .unwrap();

        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM element_tags"), 0);
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM wikilinks"), 0);
    }

    #[test]
    fn graph_link_backfill_restores_provenance_from_indexed_columns() {
        let conn = open_memory().unwrap();
        conn.execute(
            "INSERT INTO elements (
                slug, frontmatter_type, saved_at, body, related_notes, graph_link_index_version
             ) VALUES (?1, 'article', '2026-01-01T00:00:00Z', ?2, ?3, NULL)",
            rusqlite::params![
                "source",
                "See [[body-target]]",
                r#"["related-target#^element"]"#
            ],
        )
        .unwrap();
        let element_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO wikilinks (source_id, target_slug) VALUES (?1, 'legacy-mixed')",
            [element_id],
        )
        .unwrap();

        migrations::backfill_graph_link_index(&conn).unwrap();

        let body_target: String = conn
            .query_row(
                "SELECT target_slug FROM wikilinks WHERE source_id = ?1",
                [element_id],
                |row| row.get(0),
            )
            .unwrap();
        let related_target: String = conn
            .query_row(
                "SELECT target_slug FROM related_note_links WHERE source_id = ?1",
                [element_id],
                |row| row.get(0),
            )
            .unwrap();
        let version: i64 = conn
            .query_row(
                "SELECT graph_link_index_version FROM elements WHERE id = ?1",
                [element_id],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(body_target, "body-target");
        assert_eq!(related_target, "related-target#^element");
        assert_eq!(version, GRAPH_LINK_INDEX_VERSION);
    }

    #[test]
    fn reopening_schema_is_idempotent_and_preserves_projection_generation() {
        let conn = open_memory().unwrap();
        conn.execute(
            "INSERT INTO elements (
                slug, frontmatter_type, saved_at, body, graph_link_index_version
             ) VALUES ('stable', 'article', '2026-07-11T00:00:00Z', 'body', ?1)",
            [GRAPH_LINK_INDEX_VERSION],
        )
        .unwrap();
        let before = crate::storage::projection::current_generation(&conn).unwrap();

        migrations::migrate_and_validate(&conn).unwrap();
        migrations::migrate_and_validate(&conn).unwrap();

        assert_eq!(
            crate::storage::projection::current_generation(&conn).unwrap(),
            before
        );
        assert_eq!(scalar(&conn, "PRAGMA user_version"), CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn upgrades_representative_unversioned_database_without_element_kind() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE elements (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    slug TEXT UNIQUE NOT NULL,
                    frontmatter_type TEXT NOT NULL,
                    title TEXT,
                    description TEXT,
                    url TEXT,
                    media_file TEXT,
                    thumbnail TEXT,
                    saved_at TEXT NOT NULL,
                    source TEXT,
                    width INTEGER,
                    height INTEGER,
                    author TEXT,
                    body TEXT DEFAULT '',
                    indexed_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                INSERT INTO elements (slug, frontmatter_type, saved_at, body)
                    VALUES ('legacy-media', 'image', '2026-01-01T00:00:00Z', '');
                INSERT INTO elements (slug, frontmatter_type, saved_at, body)
                    VALUES ('legacy-article', 'image', '2026-01-01T00:00:00Z', '# Heading');
                INSERT INTO elements (slug, frontmatter_type, saved_at, body)
                    VALUES ('legacy-channel', 'channel', '2026-01-01T00:00:00Z', '');
                INSERT INTO elements (slug, frontmatter_type, saved_at, body, url)
                    VALUES ('legacy-link', 'video', '2026-01-01T00:00:00Z', '', 'https://example.test');",
            )
            .unwrap();
        }

        let conn = open_or_create(&db_path).unwrap();
        let kind = |slug: &str| -> String {
            conn.query_row(
                "SELECT element_kind FROM elements WHERE slug = ?1",
                [slug],
                |row| row.get(0),
            )
            .unwrap()
        };

        assert_eq!(kind("legacy-media"), "media");
        assert_eq!(kind("legacy-article"), "article");
        assert_eq!(kind("legacy-channel"), "channel");
        assert_eq!(kind("legacy-link"), "link");
        assert_eq!(scalar(&conn, "PRAGMA user_version"), CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn fts_triggers_cover_insert_update_and_delete() {
        let conn = open_memory().unwrap();
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, title, saved_at, body)
             VALUES ('test', 'article', 'Hello', '2026-01-01T00:00:00Z', '')",
            [],
        )
        .unwrap();
        assert_eq!(
            scalar(
                &conn,
                "SELECT COUNT(*) FROM elements_fts WHERE elements_fts MATCH 'hello'",
            ),
            1
        );

        conn.execute(
            "UPDATE elements SET title = 'Goodbye' WHERE slug = 'test'",
            [],
        )
        .unwrap();
        assert_eq!(
            scalar(
                &conn,
                "SELECT COUNT(*) FROM elements_fts WHERE elements_fts MATCH 'hello'",
            ),
            0
        );
        assert_eq!(
            scalar(
                &conn,
                "SELECT COUNT(*) FROM elements_fts WHERE elements_fts MATCH 'goodbye'",
            ),
            1
        );

        conn.execute("DELETE FROM elements WHERE slug = 'test'", [])
            .unwrap();
        assert_eq!(
            scalar(
                &conn,
                "SELECT COUNT(*) FROM elements_fts WHERE elements_fts MATCH 'goodbye'",
            ),
            0
        );
    }

    #[test]
    fn open_or_create_creates_parent_directories() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("sub").join("deep").join("index.db");

        let _conn = open_or_create(&db_path).unwrap();

        assert!(db_path.exists());
    }
}
