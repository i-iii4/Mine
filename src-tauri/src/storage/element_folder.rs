//! The folder of elements moves from its old name to `Elements/` once, and
//! every writer of an element holds the lock of the folder meanwhile
//! (SPEC_ELEMENT_NAMING.md, ЭН7).
//!
//! The rules of the move live here: which case a space is in (ЭН7.3), the
//! conditions (ЭН7.4, step 1), the rename of the folder or the move of its
//! files one by one, the layout and the index. The app decides when to run
//! it and tells its tabs (`commands::element_folder`); the helper, the CLI
//! and the Are.na import only hold the lock while they write (ЭН7.5).
//!
//! Nothing here deletes recursively, reads the contents of a note, rewrites
//! a note or asks the person (ЭН7.7).

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

use fs2::FileExt;
use rusqlite::Connection;

use crate::domain::vault::{VaultLayout, VaultWriteLayout};
use mine_core::domain::vault::DEFAULT_ELEMENTS_DIR;
use crate::storage::source_mutation::{SourceFileWrite, StagedSourceMutation};
use crate::storage::{cloud_files, files, index, root_guard, save_operations};
use mine_core::legacy_names::{LEGACY_ELEMENTS_DIR, TRANSITION_OPEN};

/// The lock of the folder of elements, in this Mac's derived store of the
/// space (ЭН7.4, step 2). A file lock does not reach another Mac.
pub const LOCK_NAME: &str = "element-folder.lock";

/// The file the Finder leaves in a folder it showed: a folder holding only
/// these is empty for the move (ЭН7.3, case А′).
const FINDER_FILE: &str = ".DS_Store";

// ─── Errors ─────────────────────────────────────────────────────────────────

/// Why the move did not go through. Every one goes to the log; the person
/// is never shown one (ЭН7.2). A space the move leaves as it is (cases Б,
/// Д, Ж) is no failure: [`MoveCase`] names it.
#[derive(Debug, thiserror::Error)]
pub enum ElementFolderMoveError {
    /// The contents of `.mine/layout.json` are in iCloud: iCloud was asked
    /// for them (case Е).
    #[error("the layout {} is still in iCloud", path.display())]
    InCloud { path: PathBuf },
    #[error("{}: {source:#}", path.display())]
    Io {
        path: PathBuf,
        #[source]
        source: anyhow::Error,
    },
}

impl ElementFolderMoveError {
    fn io(path: &Path, source: impl Into<anyhow::Error>) -> Self {
        Self::Io {
            path: path.to_path_buf(),
            source: source.into(),
        }
    }
}

// ─── The lock ───────────────────────────────────────────────────────────────

/// The lock of the folder of elements, held while it lives (ЭН7.5).
#[derive(Debug)]
pub struct ElementFolderHold {
    /// `None` when the derived store cannot hold the lock file: no move can
    /// run then either, since the move takes the same file.
    _lock: Option<File>,
}

fn lock_file(vault: &VaultLayout) -> std::io::Result<File> {
    std::fs::create_dir_all(vault.derived_root())?;
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(vault.derived_root().join(LOCK_NAME))
}

/// Hold the lock shared for an operation that creates, edits, renames or
/// deletes the `.md` of an element, from reading the layout to publishing
/// the file (ЭН7.5). It is the first lock of the operation, before
/// `build.lock`, `file-identity.lock` and `collection-order.lock`. While a
/// move holds it alone, this waits: the move takes one rename, one write of
/// the layout and one transaction of the index.
///
/// Inside the app, a command that holds the session of its space
/// (`vault_state`) is kept off the move by the session itself, which the
/// move takes after this lock; such a command never takes this lock, or it
/// would wait on a move that waits on its session.
///
/// A derived store that cannot hold the lock file holds no move either: the
/// write goes on without the lock, as a capture goes on without its index
/// (SPEC_SAVE_CORE.md, SC2), and the log says so.
///
/// # Errors
///
/// When the lock file is there and cannot be locked.
pub fn hold_shared(vault: &VaultLayout) -> anyhow::Result<ElementFolderHold> {
    let lock = match lock_file(vault) {
        Ok(lock) => lock,
        Err(error) => {
            log::warn!("{LOCK_NAME} of {} cannot be opened, so no move runs: {error}", vault.root().display());
            return Ok(ElementFolderHold { _lock: None });
        }
    };
    FileExt::lock_shared(&lock).map_err(|error| anyhow::anyhow!("lock {LOCK_NAME}: {error}"))?;
    Ok(ElementFolderHold { _lock: Some(lock) })
}

/// Hold the lock alone, for the move (ЭН7.4, step 2): every writer that
/// holds it shared finishes first.
///
/// # Errors
///
/// When the lock file cannot be opened or locked.
pub fn hold_exclusive(vault: &VaultLayout) -> Result<ElementFolderHold, ElementFolderMoveError> {
    let path = vault.derived_root().join(LOCK_NAME);
    let lock = lock_file(vault).map_err(|error| ElementFolderMoveError::io(&path, error))?;
    FileExt::lock_exclusive(&lock).map_err(|error| ElementFolderMoveError::io(&path, error))?;
    Ok(ElementFolderHold { _lock: Some(lock) })
}

// ─── The case ───────────────────────────────────────────────────────────────

/// The case of a space (ЭН7.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveCase {
    /// А: the layout points at the old folder, which is there; no `Elements/`.
    Rename,
    /// А′: as А over an empty `Elements/`.
    RenameOverEmpty,
    /// Б: as А, and `Elements/` holds files: nothing moves.
    TargetTaken,
    /// В: the layout points at `Elements`, and the old folder came back.
    MoveBack,
    /// Г: the layout points at the old folder, which is not there.
    LayoutOnly,
    /// Д: another target, or no layout: not Mine's to move.
    NotOurs,
    /// Е: the layout's contents are in iCloud.
    InCloud,
    /// Ж: the old folder is a link or a file.
    NotAFolder,
    /// The space moved already and the old folder is not there.
    Moved,
}

impl MoveCase {
    /// The letter of the case in the specification, for the log.
    #[must_use]
    pub fn letter(self) -> &'static str {
        match self {
            Self::Rename => "А",
            Self::RenameOverEmpty => "А′",
            Self::TargetTaken => "Б",
            Self::MoveBack => "В",
            Self::LayoutOnly => "Г",
            Self::NotOurs => "Д",
            Self::InCloud => "Е",
            Self::NotAFolder => "Ж",
            Self::Moved => "moved",
        }
    }

    /// Whether the move has something to do in this case.
    #[must_use]
    pub fn moves(self) -> bool {
        matches!(self, Self::Rename | Self::RenameOverEmpty | Self::MoveBack | Self::LayoutOnly)
    }
}

/// `.mine/layout.json` as the move read it: its bytes, for a write that
/// refuses when another wrote meanwhile, and what they mean.
struct LayoutFile {
    bytes: Vec<u8>,
    layout: VaultWriteLayout,
}

/// The layout file, never waited for: `Ok(None)` without a usable one.
fn read_layout(vault: &VaultLayout) -> Result<Option<LayoutFile>, ElementFolderMoveError> {
    let path = vault.write_layout_path();
    match std::fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Ok(None),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(ElementFolderMoveError::io(&path, error)),
    }
    if cloud_files::is_content_offloaded(&path) {
        return Err(ElementFolderMoveError::InCloud { path });
    }
    let bytes = match cloud_files::read_contents(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) if cloud_files::is_refusal(&error) => return Err(ElementFolderMoveError::InCloud { path }),
        Err(error) => return Err(ElementFolderMoveError::io(&path, error)),
    };
    let layout = serde_json::from_slice::<VaultWriteLayout>(&bytes)
        .ok()
        .and_then(|layout| layout.validate().ok());
    Ok(layout.map(|layout| LayoutFile { bytes, layout }))
}

/// What stands at `Elements/` while the layout points at the old folder.
enum Target {
    Missing,
    /// A folder with nothing but these Finder files.
    Empty(Vec<PathBuf>),
    Taken,
}

fn target_state(path: &Path) -> Result<Target, ElementFolderMoveError> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Target::Missing),
        Err(error) => return Err(ElementFolderMoveError::io(path, error)),
    };
    if !metadata.is_dir() {
        return Ok(Target::Taken);
    }
    let mut finder_files = Vec::new();
    for entry in std::fs::read_dir(path).map_err(|error| ElementFolderMoveError::io(path, error))? {
        let entry = entry.map_err(|error| ElementFolderMoveError::io(path, error))?;
        if entry.file_name() != FINDER_FILE {
            return Ok(Target::Taken);
        }
        finder_files.push(entry.path());
    }
    Ok(Target::Empty(finder_files))
}

/// Whether `path` is a folder itself, not a link to one.
fn real_folder(path: &Path) -> Result<Option<bool>, ElementFolderMoveError> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata.is_dir())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(ElementFolderMoveError::io(path, error)),
    }
}

fn old_folder(vault: &VaultLayout) -> PathBuf {
    vault.root().join(LEGACY_ELEMENTS_DIR)
}

fn new_folder(vault: &VaultLayout) -> PathBuf {
    vault.root().join(DEFAULT_ELEMENTS_DIR)
}

/// The case of `vault` as its files stand (ЭН7.3). A layout in iCloud is
/// asked for and the case is Е: the move waits for it to arrive.
///
/// # Errors
///
/// When the folders cannot be looked at.
pub fn classify(vault: &VaultLayout) -> Result<MoveCase, ElementFolderMoveError> {
    classify_with_layout(vault).map(|(case, _)| case)
}

fn classify_with_layout(vault: &VaultLayout) -> Result<(MoveCase, Option<LayoutFile>), ElementFolderMoveError> {
    let file = match read_layout(vault) {
        Ok(Some(file)) => file,
        Ok(None) => return Ok((MoveCase::NotOurs, None)),
        Err(ElementFolderMoveError::InCloud { path }) => {
            crate::storage::icloud_downloads::request_downloads([path.as_path()]);
            return Ok((MoveCase::InCloud, None));
        }
        Err(error) => return Err(error),
    };
    let old = old_folder(vault);
    let case = if file.layout.elements == LEGACY_ELEMENTS_DIR {
        match real_folder(&old)? {
            None => MoveCase::LayoutOnly,
            Some(false) => MoveCase::NotAFolder,
            Some(true) => match target_state(&new_folder(vault))? {
                Target::Missing => MoveCase::Rename,
                Target::Empty(_) => MoveCase::RenameOverEmpty,
                Target::Taken => MoveCase::TargetTaken,
            },
        }
    } else if file.layout.elements == DEFAULT_ELEMENTS_DIR {
        if TRANSITION_OPEN && real_folder(&old)? == Some(true) {
            MoveCase::MoveBack
        } else {
            MoveCase::Moved
        }
    } else {
        MoveCase::NotOurs
    };
    Ok((case, Some(file)))
}

// ─── The conditions ─────────────────────────────────────────────────────────

/// What the move waits for (ЭН7.4, step 1): it runs again at the next
/// opening of the space or event of its layout or of the old folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MoveWait {
    /// The space's folder is not there or is another space (П29).
    RootUnavailable,
    /// A tab holds an edit of a note of the space not yet in its file.
    UnsavedEdit,
    /// A Save of the helper on this Mac has not finished, and its file is in
    /// the old folder.
    UnfinishedSave { operation_id: String },
    /// Mine is quitting or updating: no write starts.
    WritesClosed,
}

/// What only the caller knows of the conditions.
pub struct MoveChecks<'a> {
    /// Whether a tab holds an unsaved edit of a note of the space.
    pub unsaved_edits: &'a dyn Fn() -> bool,
}

fn first_wait(vault: &VaultLayout, checks: &MoveChecks<'_>) -> Option<MoveWait> {
    if !root_guard::root_still_there(vault) {
        return Some(MoveWait::RootUnavailable);
    }
    if (checks.unsaved_edits)() {
        return Some(MoveWait::UnsavedEdit);
    }
    unfinished_save_in_old_folder(vault).map(|operation_id| MoveWait::UnfinishedSave { operation_id })
}

/// An unfinished record of the helper's journal for this space whose file
/// is in the old folder. A journal that cannot be read holds nothing back:
/// the record that would, if any, finds its file through
/// `legacy_names::moved_element_path` (ЭН5.4).
fn unfinished_save_in_old_folder(vault: &VaultLayout) -> Option<String> {
    let store = save_operations::SaveOperationStore::for_space(vault)?;
    let prefix = format!("{LEGACY_ELEMENTS_DIR}/");
    let bindings = [
        save_operations::binding_id(vault).ok(),
        save_operations::legacy_binding_id(vault).ok(),
    ];
    for binding in bindings.into_iter().flatten() {
        match store.unfinished_targets(&binding) {
            Ok(records) => {
                if let Some((id, _)) = records
                    .into_iter()
                    .find(|(_, paths)| paths.iter().any(|path| path.starts_with(&prefix)))
                {
                    return Some(id);
                }
            }
            Err(error) => log::warn!("the Save journal of {} was not read: {error:#}", vault.root().display()),
        }
    }
    None
}

// ─── The move ───────────────────────────────────────────────────────────────

/// What a move did (ЭН7.4, step 9).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveReport {
    pub case: MoveCase,
    /// The files that moved: the elements of the old folder the index
    /// knew in case А, every file moved one by one in case В.
    pub files: usize,
    /// The files left in the old folder because their name is taken in
    /// `Elements/` (case В), relative to the space.
    pub left: Vec<String>,
    /// The layout after the move.
    pub layout: VaultWriteLayout,
    /// What the pictures in this Mac's derived store did.
    pub derived: DerivedMove,
}

impl MoveReport {
    /// The start of a moved path before and after: the old folder and
    /// `Elements/`.
    #[must_use]
    pub fn prefixes() -> (String, String) {
        (format!("{LEGACY_ELEMENTS_DIR}/"), format!("{DEFAULT_ELEMENTS_DIR}/"))
    }
}

/// What one pass of the move came to.
#[derive(Debug)]
pub enum MoveOutcome {
    /// Nothing to do in this case (or Б, Ж, Е, which the log names).
    Nothing(MoveCase),
    /// A condition is not met: the next reason tries again.
    Waits(MoveWait),
    Moved(MoveReport),
}

/// Steps 3–5 of the move (ЭН7.4) under the lock held alone (`_hold`) and
/// the session of the space (`conn`), after the conditions are checked
/// again: the folder (or its files), the layout, the index. The caller
/// tells the tabs (step 6), lets go of the lock (step 7), runs the history
/// of files (step 8) and writes the log (step 9).
///
/// A failure leaves a state the next pass completes: after the folder
/// without the layout the space is in case А′ or Б, or В once the layout
/// is written; after the layout without the index the index finds the
/// moves by its usual reconciliation.
///
/// # Errors
///
/// When a step cannot be done.
pub fn move_locked(
    _hold: &ElementFolderHold,
    vault: &VaultLayout,
    conn: &Connection,
    checks: &MoveChecks<'_>,
) -> Result<MoveOutcome, ElementFolderMoveError> {
    let Ok(_write) = crate::storage::source_mutation::begin_write() else {
        return Ok(MoveOutcome::Waits(MoveWait::WritesClosed));
    };
    let (case, layout_file) = classify_with_layout(vault)?;
    if !case.moves() {
        return Ok(MoveOutcome::Nothing(case));
    }
    if let Some(wait) = first_wait(vault, checks) {
        return Ok(MoveOutcome::Waits(wait));
    }
    let layout_file = layout_file.ok_or_else(|| {
        ElementFolderMoveError::io(&vault.write_layout_path(), anyhow::anyhow!("the layout went away"))
    })?;
    let (old_prefix, new_prefix) = MoveReport::prefixes();
    let old = old_folder(vault);
    let new = new_folder(vault);

    // Step 3: the folder, or its files one by one.
    let (moved_paths, left) = match case {
        MoveCase::Rename | MoveCase::RenameOverEmpty => {
            // The slugs of the folder come from the index: the rename itself
            // reads nothing of the folder, so files whose contents are in
            // iCloud stay there.
            if let Target::Empty(finder_files) = target_state(&new)? {
                for finder_file in finder_files {
                    files::trash_user_file(&finder_file).map_err(|error| ElementFolderMoveError::io(&finder_file, error))?;
                }
                if new.exists() {
                    // `rename(2)` puts a folder over an empty one.
                    std::fs::remove_dir(&new).map_err(|error| ElementFolderMoveError::io(&new, error))?;
                }
            }
            std::fs::rename(&old, &new).map_err(|error| ElementFolderMoveError::io(&old, error))?;
            files::sync_parent_directory(&new).map_err(|error| ElementFolderMoveError::io(&new, error))?;
            let indexed = indexed_paths_under(conn, &old_prefix)?;
            (indexed, Vec::new())
        }
        MoveCase::MoveBack => move_files_back(&old, &new, vault)?,
        _ => (Vec::new(), Vec::new()),
    };
    hooks::fail_after(Step::Folder)?;

    // Step 4: the layout, written only over the bytes the move read.
    let mut next = layout_file.layout.clone();
    if next.elements == LEGACY_ELEMENTS_DIR {
        next.elements = DEFAULT_ELEMENTS_DIR.to_string();
        let mut bytes = serde_json::to_vec_pretty(&next)
            .map_err(|error| ElementFolderMoveError::io(&vault.write_layout_path(), error))?;
        bytes.push(b'\n');
        let path = vault.write_layout_path();
        StagedSourceMutation::stage(vec![SourceFileWrite::replace(path.clone(), layout_file.bytes, bytes)])
            .and_then(StagedSourceMutation::commit)
            .map(crate::storage::source_mutation::CommittedSourceMutation::finalize)
            .map_err(|error| ElementFolderMoveError::io(&path, anyhow::anyhow!("{error}")))?;
        // Reading it back keeps this Mac's copy of the new layout
        // (`layout_copy`).
        files::load_vault_write_layout(vault).map_err(|error| ElementFolderMoveError::io(&path, error))?;
    }
    hooks::fail_after(Step::Layout)?;

    // Step 5: the index, one transaction; the rows keep their ids.
    let moved_slugs: Vec<(String, String)> = moved_paths
        .iter()
        .filter_map(|old_path| {
            let rest = old_path.strip_prefix(&old_prefix)?;
            let old_slug = old_path.strip_suffix(".md")?;
            Some((old_slug.to_string(), format!("{new_prefix}{}", rest.strip_suffix(".md")?)))
        })
        .collect();
    // The paths the rows keep of their pictures and files follow: the whole
    // folder in case А, each moved file in case В with the pictures named
    // after its element.
    let moved_files: std::collections::HashMap<String, String> = moved_paths
        .iter()
        .filter_map(|old_path| Some((old_path.clone(), whole_folder_moved(old_path)?)))
        .collect();
    let moved_names: Vec<(String, String)> =
        moved_slugs.iter().map(|(old_slug, new_slug)| (format!("{old_slug}."), format!("{new_slug}."))).collect();
    let whole = matches!(case, MoveCase::Rename | MoveCase::RenameOverEmpty);
    let path_now = |path: &str| -> Option<String> {
        if whole {
            return whole_folder_moved(path);
        }
        moved_files.get(path).cloned().or_else(|| {
            moved_names
                .iter()
                .find_map(|(old_name, new_name)| path.strip_prefix(old_name.as_str()).map(|rest| format!("{new_name}{rest}")))
        })
    };
    rename_in_index(conn, vault, &moved_slugs, &path_now)?;
    let derived = move_derived(vault, case, &moved_slugs);
    hooks::fail_after(Step::Index)?;

    Ok(MoveOutcome::Moved(MoveReport {
        case,
        files: moved_paths.len(),
        left,
        layout: next,
        derived,
    }))
}

/// The paths of the notes the index holds under `prefix`, with `.md`.
fn indexed_paths_under(conn: &Connection, prefix: &str) -> Result<Vec<String>, ElementFolderMoveError> {
    let length = i64::try_from(prefix.chars().count()).unwrap_or(i64::MAX);
    let mut statement = conn
        .prepare("SELECT slug FROM elements WHERE substr(slug, 1, ?1) = ?2")
        .map_err(|error| ElementFolderMoveError::io(Path::new("index.db"), error))?;
    let slugs = statement
        .query_map(rusqlite::params![length, prefix], |row| row.get::<_, String>(0))
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(|error| ElementFolderMoveError::io(Path::new("index.db"), error))?;
    Ok(slugs.into_iter().map(|slug| format!("{slug}.md")).collect())
}

/// Case В: every file of the old folder goes to the same place inside
/// `Elements/` by its own `rename(2)`, a folder of the same name is walked
/// into, a taken name stays, and the old folder goes once it is empty
/// (`rmdir`, never recursive).
fn move_files_back(old: &Path, new: &Path, vault: &VaultLayout) -> Result<(Vec<String>, Vec<String>), ElementFolderMoveError> {
    let mut moved = Vec::new();
    let mut left = Vec::new();
    move_tree(old, new, vault, &mut moved, &mut left)?;
    Ok((moved, left))
}

fn move_tree(
    from: &Path,
    to: &Path,
    vault: &VaultLayout,
    moved: &mut Vec<String>,
    left: &mut Vec<String>,
) -> Result<(), ElementFolderMoveError> {
    let mut entries: Vec<_> = std::fs::read_dir(from)
        .map_err(|error| ElementFolderMoveError::io(from, error))?
        .collect::<Result<_, _>>()
        .map_err(|error| ElementFolderMoveError::io(from, error))?;
    entries.sort_by_key(std::fs::DirEntry::file_name);
    if !entries.is_empty() {
        std::fs::create_dir_all(to).map_err(|error| ElementFolderMoveError::io(to, error))?;
    }
    for entry in entries {
        let source = entry.path();
        let destination = to.join(entry.file_name());
        let kind = entry.file_type().map_err(|error| ElementFolderMoveError::io(&source, error))?;
        let relative = relative(vault, &source);
        if kind.is_dir() && !kind.is_symlink() {
            match real_folder(&destination)? {
                None => {
                    std::fs::rename(&source, &destination).map_err(|error| ElementFolderMoveError::io(&source, error))?;
                    collect_files(&destination, &relative, moved);
                }
                Some(true) => move_tree(&source, &destination, vault, moved, left)?,
                Some(false) => left.push(relative),
            }
            continue;
        }
        if std::fs::symlink_metadata(&destination).is_ok() {
            if entry.file_name() == FINDER_FILE {
                files::trash_user_file(&source).map_err(|error| ElementFolderMoveError::io(&source, error))?;
            } else {
                left.push(relative);
            }
            continue;
        }
        std::fs::rename(&source, &destination).map_err(|error| ElementFolderMoveError::io(&source, error))?;
        moved.push(relative);
    }
    sync_folder(to)?;
    match std::fs::remove_dir(from) {
        Ok(()) => {}
        // A name left behind keeps its folder for the next pass.
        Err(error) if error.kind() == std::io::ErrorKind::DirectoryNotEmpty => {}
        Err(error) => return Err(ElementFolderMoveError::io(from, error)),
    }
    Ok(())
}

/// The paths under a folder that moved whole, as they were before the move.
fn collect_files(folder: &Path, moved_from: &str, output: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let before = format!("{moved_from}/{name}");
        match entry.file_type() {
            Ok(kind) if kind.is_dir() && !kind.is_symlink() => collect_files(&entry.path(), &before, output),
            Ok(_) => output.push(before),
            Err(_) => {}
        }
    }
}

/// The entries of `folder` are on disk before the next step.
fn sync_folder(folder: &Path) -> Result<(), ElementFolderMoveError> {
    match File::open(folder).and_then(|directory| directory.sync_all()) {
        Ok(()) => Ok(()),
        // An empty old folder that never got a destination has nothing to sync.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(ElementFolderMoveError::io(folder, error)),
    }
}

fn relative(vault: &VaultLayout, path: &Path) -> String {
    path.strip_prefix(vault.root())
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// The tables that name a note by its path, with the column, besides the
/// row of the element itself.
const SLUG_COLUMNS: &[(&str, &str)] = &[
    // Before `source_index_state`: its update of the slug drops the names
    // kept under the old one.
    ("source_dependency_names", "slug"),
    ("source_index_state", "slug"),
    ("search_document_state", "slug"),
    ("search_chunks", "slug"),
    ("wikilinks", "target_slug"),
    ("related_note_links", "target_slug"),
];

/// Give each moved element its new slug in one transaction, the way a
/// rename does (`index::rename_slug`): the row and its id stay, so the feed
/// keeps its tiles. The stamps of the notes follow, so the next pass reads
/// none of them again, and so do the paths the rows keep of their files and
/// pictures ([`rewrite_index_paths`]).
fn rename_in_index(
    conn: &Connection,
    vault: &VaultLayout,
    moved: &[(String, String)],
    path_now: &dyn Fn(&str) -> Option<String>,
) -> Result<(), ElementFolderMoveError> {
    if moved.is_empty() {
        return Ok(());
    }
    let index_path = vault.index_db_path();
    let failed = |error: anyhow::Error| ElementFolderMoveError::io(&index_path, error);
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|error| failed(error.into()))?;
    let applied = (|| -> anyhow::Result<()> {
        for (old_slug, new_slug) in moved {
            match index::rename_slug(conn, old_slug, new_slug) {
                Ok(_) => {}
                Err(error) => {
                    log::warn!("the index keeps {old_slug} until its next pass: {error:#}");
                    continue;
                }
            }
            for (table, column) in SLUG_COLUMNS {
                conn.execute(&format!("UPDATE OR REPLACE {table} SET {column} = ?1 WHERE {column} = ?2"), [new_slug, old_slug])?;
            }
            conn.execute(
                "UPDATE OR REPLACE vault_conflicts SET path = ?1 WHERE path = ?2",
                [format!("{new_slug}.md"), format!("{old_slug}.md")],
            )?;
        }
        rewrite_index_paths(conn, path_now)?;
        Ok(())
    })();
    match applied.and_then(|()| conn.execute_batch("COMMIT").map_err(anyhow::Error::from)) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(failed(error))
        }
    }
}

/// The columns of the index that keep paths in the old folder inside JSON:
/// the preview of an element names its pictures in the derived store by the
/// element's path (`<old folder>/x.jpg`, `<old folder>/x.preview-1.jpg`) and its sources in
/// the space, and so does the poster of a video the feed plays; the stamps
/// name the files a note depends on. A path the move
/// left behind names a file that is gone: the feed draws an empty frame and
/// the preview pass makes the picture again. On 26.11.2026 the first move of
/// the person's space left 827 previews so, and 708 were made again.
const PATH_COLUMNS: &[(&str, &str, &str)] = &[
    ("elements", "id", "preview_manifest"),
    // The poster of a video the feed plays names its picture the same way.
    ("elements", "id", "feed_playback"),
    ("elements", "id", "preview_source_stamp"),
    ("source_index_state", "slug", "source_stamp"),
];

/// Give every path of [`PATH_COLUMNS`] in the old folder its place now, by
/// `path_now`: the start of the path for a whole folder that moved (case
/// А), the file itself for files moved one by one (case В). Part of the
/// caller's transaction. Returns how many values changed.
fn rewrite_index_paths(conn: &Connection, path_now: &dyn Fn(&str) -> Option<String>) -> anyhow::Result<usize> {
    let pattern = format!("%\"{LEGACY_ELEMENTS_DIR}/%");
    let mut changed = 0;
    for (table, key, column) in PATH_COLUMNS {
        let rows: Vec<(rusqlite::types::Value, String)> = {
            let mut statement =
                conn.prepare(&format!("SELECT {key}, {column} FROM {table} WHERE {column} LIKE ?1"))?;
            let rows = statement
                .query_map([&pattern], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<Result<_, _>>()?;
            rows
        };
        for (id, text) in rows {
            let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&text) else {
                continue;
            };
            if !rewrite_strings(&mut value, path_now) {
                continue;
            }
            let rewritten = serde_json::to_string(&value)?;
            if *table == "source_index_state" {
                // Writing the stamp drops the names kept with it (a trigger
                // of schema 9): they are the same names, put back.
                let names: Vec<String> = {
                    let mut statement = conn.prepare("SELECT name FROM source_dependency_names WHERE slug = ?1")?;
                    let names = statement
                        .query_map([&id], |row| row.get(0))?
                        .collect::<Result<_, _>>()?;
                    names
                };
                conn.execute(&format!("UPDATE {table} SET {column} = ?1 WHERE {key} = ?2"), rusqlite::params![rewritten, id])?;
                for name in names {
                    conn.execute(
                        "INSERT OR IGNORE INTO source_dependency_names (name, slug) VALUES (?1, ?2)",
                        rusqlite::params![name, id],
                    )?;
                }
            } else {
                conn.execute(&format!("UPDATE {table} SET {column} = ?1 WHERE {key} = ?2"), rusqlite::params![rewritten, id])?;
            }
            changed += 1;
        }
    }
    Ok(changed)
}

/// Every string of `value` that `path_now` moves, moved. Whether any did.
fn rewrite_strings(value: &mut serde_json::Value, path_now: &dyn Fn(&str) -> Option<String>) -> bool {
    match value {
        serde_json::Value::String(text) => match path_now(text) {
            Some(now) => {
                *text = now;
                true
            }
            None => false,
        },
        serde_json::Value::Array(items) => items.iter_mut().fold(false, |changed, item| rewrite_strings(item, path_now) | changed),
        serde_json::Value::Object(map) => map.values_mut().fold(false, |changed, item| rewrite_strings(item, path_now) | changed),
        _ => false,
    }
}

/// A path in the old folder of a space whose whole folder moved (case А).
fn whole_folder_moved(path: &str) -> Option<String> {
    let rest = path.strip_prefix(LEGACY_ELEMENTS_DIR)?.strip_prefix('/')?;
    Some(format!("{DEFAULT_ELEMENTS_DIR}/{rest}"))
}

/// What the move of the pictures in the derived store did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DerivedMove {
    /// The folder of pictures went whole, by one rename.
    pub whole_folder: bool,
    /// Files that went to their new place one by one.
    pub moved: usize,
    /// Files whose new place already held one of the same name, made for
    /// the same element by a pass that ran meanwhile; the old one goes.
    pub dropped: usize,
}

/// The previews and audio of the moved elements follow them, in this Mac's
/// derived store (`cache/thumbs/<path of the element>…`). In case А the
/// folder of previews moves by one rename, or, when `Elements/` is already
/// there, file by file into it ([`merge_folder`]). In case В each moved
/// element takes its picture, its levels, the pictures its preview names
/// and its audio. Nothing is made again.
fn move_derived(vault: &VaultLayout, case: MoveCase, moved: &[(String, String)]) -> DerivedMove {
    let mut report = DerivedMove::default();
    if matches!(case, MoveCase::Rename | MoveCase::RenameOverEmpty) {
        report = merge_derived_folder(vault);
        for (old_slug, new_slug) in moved {
            if let Err(error) = crate::storage::article_audio::rename_all_artifacts(vault, old_slug, new_slug) {
                log::warn!("the audio of {old_slug} did not follow it: {error:#}");
            }
        }
        return report;
    }
    for (old_slug, new_slug) in moved {
        // The pictures the preview names beyond the thumbnail and its
        // levels: the tiles of a gallery or an article.
        let tiles = (1..).map(|index| (crate::storage::preview_plan::tile_preview_path(old_slug, index - 1), crate::storage::preview_plan::tile_preview_path(new_slug, index - 1)));
        for (old_tile, new_tile) in tiles {
            let (from, to) = (vault.thumbs_dir().join(&old_tile), vault.thumbs_dir().join(&new_tile));
            if !from.is_file() {
                break;
            }
            match move_derived_file(&from, &to) {
                Ok(true) => report.moved += 1,
                Ok(false) => report.dropped += 1,
                Err(error) => log::warn!("the preview {} did not follow its element: {error}", from.display()),
            }
        }
        if let Err(error) = files::rename_derived_artifacts(vault, old_slug, new_slug) {
            log::warn!("the previews of {old_slug} are made again for {new_slug}: {error:#}");
        } else {
            report.moved += 1;
        }
    }
    report
}

/// `cache/thumbs/<old folder>` into `cache/thumbs/Elements`: by one rename
/// when the new folder is not there, file by file otherwise. Empty folders
/// left behind go (`rmdir`). Returns what moved.
fn merge_derived_folder(vault: &VaultLayout) -> DerivedMove {
    let old = vault.thumbs_dir().join(LEGACY_ELEMENTS_DIR);
    let new = vault.thumbs_dir().join(DEFAULT_ELEMENTS_DIR);
    if !old.is_dir() {
        return DerivedMove::default();
    }
    if !new.exists() {
        match std::fs::rename(&old, &new) {
            Ok(()) => return DerivedMove { whole_folder: true, ..DerivedMove::default() },
            Err(error) => log::warn!("the previews of {} did not move as a folder: {error}", old.display()),
        }
    }
    let mut report = DerivedMove::default();
    merge_folder(&old, &new, &mut report);
    if report.dropped > 0 || report.moved > 0 {
        log::info!(
            "the previews of {} went into {} file by file: {} moved, {} already there",
            old.display(),
            new.display(),
            report.moved,
            report.dropped
        );
    }
    report
}

/// Every file of `from` to the same place in `to`; one whose place is taken
/// goes. `from` and its folders go once empty. Derived files only.
fn merge_folder(from: &Path, to: &Path, report: &mut DerivedMove) {
    let Ok(entries) = std::fs::read_dir(from) else { return };
    for entry in entries.flatten() {
        let source = entry.path();
        let destination = to.join(entry.file_name());
        match entry.file_type() {
            Ok(kind) if kind.is_dir() && !kind.is_symlink() => merge_folder(&source, &destination, report),
            Ok(_) => match move_derived_file(&source, &destination) {
                Ok(true) => report.moved += 1,
                Ok(false) => report.dropped += 1,
                Err(error) => log::warn!("the preview {} did not follow its element: {error}", source.display()),
            },
            Err(_) => {}
        }
    }
    if let Err(error) = std::fs::remove_dir(from) {
        log::warn!("the folder of previews {} stays: {error}", from.display());
    }
}

/// One derived file to its new place: `Ok(true)` when it went there,
/// `Ok(false)` when the place held a file already and this one went away.
fn move_derived_file(from: &Path, to: &Path) -> std::io::Result<bool> {
    if std::fs::symlink_metadata(to).is_ok() {
        std::fs::remove_file(from)?;
        return Ok(false);
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::rename(from, to)?;
    Ok(true)
}

/// What the settling of a space that moved already did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Settled {
    pub derived: DerivedMove,
    /// Values of the index that named the old folder and name the new one now.
    pub index_paths: usize,
}

impl Settled {
    #[must_use]
    pub fn changed(&self) -> bool {
        self.derived.whole_folder || self.derived.moved + self.derived.dropped + self.index_paths > 0
    }
}

/// Whether the space moved already: its layout names `Elements` and the old
/// folder is not there. The layout may come from this Mac's copy while its
/// contents are in iCloud (`files::load_vault_write_layout`): the settling
/// touches only this Mac's derived store and index, never the space, so the
/// copy is enough, and the person does not wait for iCloud to see pictures.
///
/// # Errors
///
/// When the old folder cannot be looked at.
pub fn moved_already(vault: &VaultLayout) -> Result<bool, ElementFolderMoveError> {
    let Ok(layout) = files::load_vault_write_layout(vault) else {
        return Ok(false);
    };
    if layout.elements != DEFAULT_ELEMENTS_DIR || !vault.write_layout_path().exists() {
        return Ok(false);
    }
    Ok(real_folder(&old_folder(vault))?.is_none())
}

/// Whether [`settle_moved`] has something to do: pictures under the old
/// folder in this Mac's derived store, or a path of it in the index. Looks
/// without the lock; the settling looks again under it.
#[must_use]
pub fn needs_settling(vault: &VaultLayout, conn: &Connection) -> bool {
    if vault.thumbs_dir().join(LEGACY_ELEMENTS_DIR).is_dir() {
        return true;
    }
    let pattern = format!("%\"{LEGACY_ELEMENTS_DIR}/%");
    PATH_COLUMNS.iter().any(|(table, _, column)| {
        conn.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE {column} LIKE ?1)"),
            [&pattern],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false)
    })
}

/// A space that moved (its layout names `Elements`, the old folder is not
/// there) and still has pictures under the old folder in this Mac's derived
/// store, or paths of it in the index: they go to the new folder. A move
/// that ran beside a pass of previews of an earlier build left both on
/// 26.11.2026: that pass made 801 pictures again under the old paths after
/// the folder moved. Under the lock held alone (`_hold`) and the session
/// (`conn`), as the move.
///
/// # Errors
///
/// When the index cannot be written.
pub fn settle_moved(_hold: &ElementFolderHold, vault: &VaultLayout, conn: &Connection) -> Result<Settled, ElementFolderMoveError> {
    let Ok(_write) = crate::storage::source_mutation::begin_write() else {
        return Ok(Settled::default());
    };
    if !moved_already(vault)? {
        return Ok(Settled::default());
    }
    let derived = merge_derived_folder(vault);
    let index_path = vault.index_db_path();
    let failed = |error: anyhow::Error| ElementFolderMoveError::io(&index_path, error);
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|error| failed(error.into()))?;
    let index_paths = match rewrite_index_paths(conn, &whole_folder_moved)
        .and_then(|changed| conn.execute_batch("COMMIT").map(|()| changed).map_err(anyhow::Error::from))
    {
        Ok(changed) => changed,
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(failed(error));
        }
    };
    Ok(Settled { derived, index_paths })
}

/// The steps a test can make fail (ЭН-Т19).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Folder,
    Layout,
    Index,
}

#[cfg(test)]
pub(crate) mod hooks {
    use std::cell::Cell;
    use std::path::Path;

    use super::{ElementFolderMoveError, Step};

    thread_local! {
        static FAIL_AFTER: Cell<Option<Step>> = const { Cell::new(None) };
    }

    /// The next move fails right after `step`.
    pub(crate) fn fail_next_after(step: Step) {
        FAIL_AFTER.with(|fail| fail.set(Some(step)));
    }

    pub(super) fn fail_after(step: Step) -> Result<(), ElementFolderMoveError> {
        if FAIL_AFTER.with(|fail| fail.get()) == Some(step) {
            FAIL_AFTER.with(|fail| fail.set(None));
            return Err(ElementFolderMoveError::io(Path::new("test"), anyhow::anyhow!("failed after {step:?}")));
        }
        Ok(())
    }
}

#[cfg(not(test))]
mod hooks {
    use super::{ElementFolderMoveError, Step};

    #[inline]
    pub(super) fn fail_after(_step: Step) -> Result<(), ElementFolderMoveError> {
        Ok(())
    }
}

#[cfg(test)]
mod tests;
