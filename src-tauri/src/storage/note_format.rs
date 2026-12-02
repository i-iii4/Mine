//! The conversion of the notes of a space to the form in which an element's
//! media stands in the text of its note (SPEC_NOTE_BODY_CONTENT.md, МТ9 and
//! МТ11.9).
//!
//! The text of one note is converted by the core
//! (`mine_core::domain::note_format::convert_note_format`). This module is
//! the executor: which notes of the queue are converted now and which wait
//! (МТ9.4, МТ9.5), the steps for one note (МТ9.6), the time the note keeps
//! (МТ9.7), the notes whose contents are in iCloud (МТ9.8), the copies of the
//! earlier bytes and the way back (МТ9.10). The app decides when a pass runs
//! and tells its tabs (`commands::note_format`).
//!
//! What a pass never does: read a note whose contents are in iCloud or wait
//! for one, read or ask for a media file, overwrite a note that holds
//! anything but the bytes it read, build a preview that is on disk already,
//! touch a note Mine did not save.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::Context;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::domain::element::body_media_references;
use crate::domain::vault::VaultLayout;
use crate::storage::derived_preview::{self, DerivedPreviewState};
use crate::storage::element_folder::{self, ElementFolderHold};
use crate::storage::media_refs::MediaResolver;
use crate::storage::note_write::{self, NoteWriteRefusal};
use crate::storage::primary_media::{self, PrimaryMediaOrigin};
use crate::storage::source_mutation::{self, SourceFileWrite, StagedSourceMutation};
use crate::storage::{
    cloud_files, file_identity, files, icloud_downloads, index, reconcile, root_guard, save_operations, vault_conflicts,
};
use mine_core::domain::note_format::{convert_note_format, pending_note_format, NoteFormatRefusal};

/// The one switch of the conversion in the app: while it is `false`, the
/// built app converts no note (`commands::note_format` asks it before every
/// pass). On since part Ч9 of SPEC_NOTE_BODY_CONTENT.md, 01.12.2026, after
/// the check on a copy of the person's space passed (МТ9.12). The functions
/// of this module do not ask it: the tests and the check on a copy call them
/// directly.
pub const NOTE_FORMAT_CONVERSION_ENABLED: bool = true;

/// How long a note is left alone after its last change (МТ9.5). Obsidian
/// saves a note about two seconds after the last keystroke; a minute covers
/// a pause in typing and the delivery of the file by iCloud.
pub const NOTE_FORMAT_QUIET_SECONDS: u64 = 60;

/// The folder of the copies of earlier bytes in this Mac's derived store of
/// the space (МТ9.10).
pub const COPIES_DIR: &str = "note-format";

/// The journal of the conversion in [`COPIES_DIR`]: one JSON line a note.
pub const JOURNAL_NAME: &str = "journal.jsonl";

const CONVERT_OPERATION: &str = "convert_note_format";
const ROLL_BACK_OPERATION: &str = "roll_back_note_format";

// ─── The queue ──────────────────────────────────────────────────────────────

/// The notes the index holds in the earlier form, by path: the queue of the
/// conversion (МТ9.3). The index sets the mark with the same rule of the core
/// that converts the text.
///
/// The mark of a row the index has not derived by its current reading is not
/// known yet: an index carried from the previous generation holds every row
/// out of the queue until the media backfill derives it (МТ8.2). So the
/// rows are derived first, by the same backfill and without a note read
/// (`index::backfill_media_index`); a backfill another thread runs is waited
/// for. Without this the first pass after the index of schema 12 read the
/// queue while the backfill of the opening was halfway through it.
///
/// # Errors
///
/// When the index cannot be read, or the backfill fails.
pub fn queue(conn: &Connection, vault: &VaultLayout) -> anyhow::Result<Vec<String>> {
    let derived = index::backfill_media_index(conn, vault).context("failed to derive the rows of the index before the queue")?;
    if derived > 0 {
        log::info!("note format: {derived} rows of the index derived by the current reading before the queue was read");
    }
    let mut statement = conn.prepare("SELECT slug FROM elements WHERE legacy_format = 1 ORDER BY slug")?;
    let slugs = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .context("failed to read the queue of the note conversion")?;
    Ok(slugs)
}

/// Whether a note of `slugs` is in the queue: a pass over the space that
/// wrote such a row is a reason to go through the queue again (МТ9.3).
///
/// # Errors
///
/// When the index cannot be read.
pub fn any_queued<'a>(conn: &Connection, slugs: impl IntoIterator<Item = &'a String>) -> anyhow::Result<bool> {
    let mut statement = conn.prepare_cached("SELECT legacy_format FROM elements WHERE slug = ?1")?;
    for slug in slugs {
        let queued: Option<bool> = statement.query_row([slug], |row| row.get(0)).optional()?;
        if queued == Some(true) {
            return Ok(true);
        }
    }
    Ok(false)
}

// ─── Why a note is left as it is ────────────────────────────────────────────

/// Why a pass left a note as it is. Nothing was written in any case; every
/// reason goes to the log, none to the person (МТ9.5, МТ9.11).
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum Left {
    #[error("the note is not on disk")]
    Gone,
    #[error("its contents are in iCloud; they were asked for and not waited for")]
    InCloud,
    #[error("Mine may not write the note or its folder")]
    ReadOnly,
    #[error("a tab holds an unsaved edit of it")]
    UnsavedEdit,
    #[error("the unfinished Save {operation_id} of the clipper names it")]
    UnfinishedSave { operation_id: String },
    #[error("it has an unresolved iCloud conflict")]
    Conflict,
    #[error("it changed less than {NOTE_FORMAT_QUIET_SECONDS} seconds ago")]
    ChangedRecently,
    #[error("it changed while it was converted; nothing was overwritten")]
    ChangedMeanwhile,
    #[error("Mine is quitting or updating: no write starts")]
    WritesClosed,
    #[error("the folder of the space is not there")]
    RootUnavailable,
    #[error("its file is in the current form already; the index is behind it")]
    AlreadyConverted,
    #[error("its `file` names “{reference}”, which is no file of the space")]
    FileMissing { reference: String },
    #[error("its `file` names the note “{reference}”")]
    FileIsNote { reference: String },
    #[error("embedded in the text, “{reference}” would name another file than `file` does")]
    EmbedNamesAnotherFile { reference: String },
    #[error("{0}")]
    Refused(NoteFormatRefusal),
    #[error("{0}")]
    Failed(String),
}

impl Left {
    fn failed(error: impl std::fmt::Display) -> Self {
        Self::Failed(format!("{error:#}"))
    }

    /// Whether the next pass may find the note ready: the reason is a state
    /// of the moment, not what the note holds.
    #[must_use]
    pub fn waits(&self) -> bool {
        matches!(
            self,
            Self::InCloud
                | Self::ReadOnly
                | Self::UnsavedEdit
                | Self::UnfinishedSave { .. }
                | Self::Conflict
                | Self::ChangedRecently
                | Self::ChangedMeanwhile
                | Self::WritesClosed
                | Self::RootUnavailable
        )
    }

    /// Whether no other note of the queue can be written either: the pass
    /// stops, and the queue waits for the next reason.
    #[must_use]
    pub fn ends_the_pass(&self) -> bool {
        matches!(self, Self::WritesClosed | Self::RootUnavailable)
    }

    /// A short name of the reason, for the counts of a report.
    #[must_use]
    pub fn name(&self) -> &'static str {
        match self {
            Self::Gone => "gone",
            Self::InCloud => "in iCloud",
            Self::ReadOnly => "read-only",
            Self::UnsavedEdit => "unsaved edit",
            Self::UnfinishedSave { .. } => "unfinished Save",
            Self::Conflict => "iCloud conflict",
            Self::ChangedRecently => "changed recently",
            Self::ChangedMeanwhile => "changed meanwhile",
            Self::WritesClosed => "writes closed",
            Self::RootUnavailable => "space folder missing",
            Self::AlreadyConverted => "already converted",
            Self::FileMissing { .. } => "file missing",
            Self::FileIsNote { .. } => "file is a note",
            Self::EmbedNamesAnotherFile { .. } => "embed names another file",
            Self::Refused(_) => "not converted by the core",
            Self::Failed(_) => "failed",
        }
    }
}

impl From<NoteWriteRefusal> for Left {
    fn from(refusal: NoteWriteRefusal) -> Self {
        match refusal {
            NoteWriteRefusal::SourceNotFound => Self::Gone,
            NoteWriteRefusal::InCloud { .. } => Self::InCloud,
            NoteWriteRefusal::ReadOnly { .. } => Self::ReadOnly,
            NoteWriteRefusal::Changed => Self::ChangedMeanwhile,
            NoteWriteRefusal::Internal(message) => Self::Failed(message),
        }
    }
}

// ─── What a pass is told and what it tells ──────────────────────────────────

/// What only the caller of a pass knows.
pub struct ConversionChecks<'a> {
    /// Whether a tab holds an edit of the note `slug` that is not in its
    /// file yet (МТ9.5).
    pub unsaved_edit: &'a dyn Fn(&str) -> bool,
    /// Ask iCloud to bring down the contents of these notes; it must not
    /// wait for them (МТ9.8).
    pub request_downloads: &'a dyn Fn(&[PathBuf]),
}

fn no_unsaved_edit(_slug: &str) -> bool {
    false
}

fn request_from_icloud(paths: &[PathBuf]) {
    icloud_downloads::request_downloads(paths.iter().map(PathBuf::as_path));
}

impl ConversionChecks<'static> {
    /// The checks of a pass that no app runs: no tab edits a note, and
    /// iCloud is asked the usual way.
    #[must_use]
    pub fn outside_the_app() -> Self {
        Self {
            unsaved_edit: &no_unsaved_edit,
            request_downloads: &request_from_icloud,
        }
    }
}

/// What the conversion changes in one note.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Change {
    /// The `file` property leaves the properties (МТ1.4).
    pub drops_file_property: bool,
    /// The text gets the embed of the file. `false` with
    /// `drops_file_property`: the text embedded the file already.
    pub embeds_file: bool,
    /// The text gets the line of the YouTube video of `url` (МТ11.9).
    pub adds_youtube_line: bool,
}

/// What became of the pictures of a converted note (МТ9.6, step 5).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pictures {
    /// The preview was ready and the new note is drawn from the same
    /// pictures: it stays ready, nothing is made.
    Kept,
    /// The preview was not ready, or the note is drawn from other pictures
    /// now: it is made the usual way.
    ToMake,
}

/// One converted note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Converted {
    pub slug: String,
    pub change: Change,
    pub bytes_before: usize,
    pub bytes_after: usize,
    /// The file kept the time of its last change (МТ9.7).
    pub time_kept: bool,
    pub pictures: Pictures,
}

/// What one pass over the queue did.
#[derive(Debug, Default)]
pub struct PassReport {
    pub converted: Vec<Converted>,
    /// The notes left as they are, each with the reason.
    pub left: Vec<(String, Left)>,
    /// The notes whose contents iCloud was asked for, in one request.
    pub asked_from_icloud: usize,
}

impl PassReport {
    /// How many notes each reason left, by the reason's short name.
    #[must_use]
    pub fn left_by_reason(&self) -> BTreeMap<&'static str, usize> {
        let mut counts = BTreeMap::new();
        for (_, left) in &self.left {
            *counts.entry(left.name()).or_default() += 1;
        }
        counts
    }
}

// ─── One pass ───────────────────────────────────────────────────────────────

/// A note found ready for the conversion, read and converted in memory.
struct Planned {
    slug: String,
    note: note_write::WritableNote,
    /// The bytes the note was read as: the write is refused over any other.
    before: String,
    after: String,
    /// The time of the note's last change, to give it back (МТ9.7).
    modified: SystemTime,
    change: Change,
}

/// One pass over the queue of a space: the files of the space are listed
/// once for all its notes, and iCloud is asked once for every note the pass
/// met without its contents.
pub struct Pass<'a> {
    vault: &'a VaultLayout,
    checks: &'a ConversionChecks<'a>,
    resolver: MediaResolver<'a>,
    /// The files unfinished Saves of the clipper name, each with its Save.
    unfinished_saves: Option<BTreeMap<String, String>>,
    root_there: Option<bool>,
    in_cloud: Vec<PathBuf>,
    report: PassReport,
}

impl<'a> Pass<'a> {
    #[must_use]
    pub fn new(vault: &'a VaultLayout, checks: &'a ConversionChecks<'a>) -> Self {
        Self {
            vault,
            checks,
            resolver: MediaResolver::new(vault),
            unfinished_saves: None,
            root_there: None,
            in_cloud: Vec::new(),
            report: PassReport::default(),
        }
    }

    /// The steps of МТ9.6 for the note `slug` of the queue, under the lock
    /// of the folder of elements held shared (`_hold`) and with the index
    /// `conn`. What happened is kept for the report and returned.
    ///
    /// The lock comes before the session of a space in the app, as in the
    /// move of the folder (SPEC_ELEMENT_NAMING.md, ЭН7.5).
    pub fn convert(&mut self, _hold: &ElementFolderHold, conn: &Connection, slug: &str) -> Result<Converted, &Left> {
        let outcome = self.convert_note(conn, slug);
        match outcome {
            Ok(converted) => {
                log::info!(
                    "note format: converted {slug}: {} → {} bytes, time {}, pictures {}",
                    converted.bytes_before,
                    converted.bytes_after,
                    if converted.time_kept { "kept" } else { "new" },
                    match converted.pictures {
                        Pictures::Kept => "kept",
                        Pictures::ToMake => "to make",
                    }
                );
                self.report.converted.push(converted.clone());
                Ok(converted)
            }
            Err(left) => {
                log::info!("note format: {slug} stays as it is: {left}");
                self.report.left.push((slug.to_string(), left));
                Err(&self.report.left[self.report.left.len() - 1].1)
            }
        }
    }

    /// What [`Self::convert`] would do with the note `slug`, with nothing
    /// written, nothing asked from iCloud and nothing kept for the report:
    /// the trial run of the check on a copy (МТ9.12).
    pub fn survey(&mut self, conn: &Connection, slug: &str) -> Result<Change, Left> {
        let asked = self.in_cloud.len();
        let planned = self.examine(conn, slug);
        self.in_cloud.truncate(asked);
        planned.map(|planned| planned.change)
    }

    /// End the pass: iCloud is asked, in one request, for every note the
    /// pass met without its contents (МТ9.8). Their arrival is an event of
    /// the watcher and a pass over the space, after which the queue is gone
    /// through again.
    #[must_use]
    pub fn finish(mut self) -> PassReport {
        if !self.in_cloud.is_empty() {
            (self.checks.request_downloads)(&self.in_cloud);
            self.report.asked_from_icloud = self.in_cloud.len();
        }
        self.report
    }

    fn convert_note(&mut self, conn: &Connection, slug: &str) -> Result<Converted, Left> {
        let Ok(_write) = source_mutation::begin_write() else {
            return Err(Left::WritesClosed);
        };
        let planned = self.examine(conn, slug)?;
        // МТ9.6, step 3: the earlier bytes are on this Mac before the note
        // is written.
        let after_hash = save_operations::sha256_bytes(planned.after.as_bytes());
        record_copy(self.vault, &planned.slug, planned.before.as_bytes(), &after_hash).map_err(Left::failed)?;
        let bytes_before = planned.before.len();
        let bytes_after = planned.after.len();
        let published = publish(
            conn,
            &mut self.resolver,
            Publication {
                slug: &planned.slug,
                path: &planned.note.path,
                file_name: &planned.note.file_name,
                expected: planned.before.into_bytes(),
                bytes: planned.after.into_bytes(),
                modified: planned.modified,
                operation: CONVERT_OPERATION,
            },
        )?;
        Ok(Converted {
            slug: planned.slug,
            change: planned.change,
            bytes_before,
            bytes_after,
            time_kept: published.time_kept,
            pictures: published.pictures,
        })
    }

    /// The conditions of МТ9.5 from the cheapest, none of which reads the
    /// note; then the note read and converted in memory, and the conditions
    /// of МТ9.4 on what it holds.
    fn examine(&mut self, conn: &Connection, slug: &str) -> Result<Planned, Left> {
        if !*self.root_there.get_or_insert_with(|| root_guard::root_still_there(self.vault)) {
            return Err(Left::RootUnavailable);
        }
        let path = self.vault.element_path(slug);
        if !path.is_file() {
            return Err(Left::Gone);
        }
        // МТ9.8: a note without its contents is neither read nor waited
        // for; the pass asks for all of them at its end.
        if cloud_files::is_content_offloaded(&path) {
            self.in_cloud.push(path);
            return Err(Left::InCloud);
        }
        let note = note_write::writable_note(self.vault, slug)?;
        if (self.checks.unsaved_edit)(slug) {
            return Err(Left::UnsavedEdit);
        }
        let relative = format!("{slug}.md");
        if let Some(operation_id) = self.unfinished_saves().get(&relative) {
            return Err(Left::UnfinishedSave {
                operation_id: operation_id.clone(),
            });
        }
        if vault_conflicts::conflict_detected_at(conn, &relative)
            .map_err(Left::failed)?
            .is_some()
        {
            return Err(Left::Conflict);
        }
        let modified = std::fs::metadata(&note.path)
            .and_then(|metadata| metadata.modified())
            .map_err(Left::failed)?;
        if !quiet_since(modified, SystemTime::now()) {
            return Err(Left::ChangedRecently);
        }

        let read = note_write::read_note(self.vault, &note.path)?;
        let after = match convert_note_format(slug, &read.text) {
            Ok(Some(after)) => after,
            Ok(None) => return Err(Left::AlreadyConverted),
            Err(refusal) => return Err(Left::Refused(refusal)),
        };
        let pending = pending_note_format(&read.parsed.element);
        let written = read.read_back(&after)?;
        let mut change = Change {
            drops_file_property: false,
            embeds_file: false,
            adds_youtube_line: pending.youtube_video.is_some(),
        };
        if let Some(reference) = pending.file {
            // МТ9.4: `file` names a file of the space that is there, not a
            // note. A lost file is not fixed in the text as a link to
            // nowhere.
            let file = primary_media::resolve_of(&mut self.resolver, &read.parsed.element)
                .filter(|(primary, _)| primary.origin == PrimaryMediaOrigin::Property)
                .and_then(|(_, file)| file)
                .filter(|file| file.is_file());
            let Some(file) = file else {
                return Err(Left::FileMissing { reference });
            };
            if is_note(&file) {
                return Err(Left::FileIsNote { reference });
            }
            // The property and the embed are resolved by different rules
            // (`primary_media::resolve`): the converted note has to name
            // the very file the property named.
            let mut embedded = |body: &str| {
                body_media_references(body).iter().any(|embed| {
                    self.resolver
                        .resolve_inline_media(slug, embed)
                        .is_some_and(|named| same_file(&named, &file))
                })
            };
            if !embedded(&written.element.body) {
                return Err(Left::EmbedNamesAnotherFile { reference });
            }
            change.drops_file_property = true;
            change.embeds_file = !embedded(&read.parsed.element.body);
        }
        Ok(Planned {
            slug: slug.to_string(),
            note,
            before: read.text,
            after,
            modified,
            change,
        })
    }

    /// The files the unfinished Saves of the clipper on this Mac name in
    /// the space, read once a pass (МТ9.5; SPEC_ELEMENT_NAMING.md, ЭН7.4,
    /// step 1). A journal that cannot be read holds no note back: the write
    /// of the conversion is refused over any bytes but the ones it read.
    fn unfinished_saves(&mut self) -> &BTreeMap<String, String> {
        let vault = self.vault;
        self.unfinished_saves.get_or_insert_with(|| {
            let mut named = BTreeMap::new();
            let Some(store) = save_operations::SaveOperationStore::for_space(vault) else {
                return named;
            };
            let bindings = [
                save_operations::binding_id(vault).ok(),
                save_operations::legacy_binding_id(vault).ok(),
            ];
            for binding in bindings.into_iter().flatten() {
                match store.unfinished_targets(&binding) {
                    Ok(records) => {
                        for (operation_id, paths) in records {
                            for path in paths {
                                named.entry(path).or_insert_with(|| operation_id.clone());
                            }
                        }
                    }
                    Err(error) => {
                        log::warn!("the Save journal of {} was not read: {error:#}", vault.root().display());
                    }
                }
            }
            named
        })
    }
}

/// Whether a note last changed at `modified` has been left alone for
/// [`NOTE_FORMAT_QUIET_SECONDS`] by `now`. A time ahead of the clock is a
/// change of this moment.
fn quiet_since(modified: SystemTime, now: SystemTime) -> bool {
    now.duration_since(modified)
        .is_ok_and(|since| since >= Duration::from_secs(NOTE_FORMAT_QUIET_SECONDS))
}

fn is_note(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// Whether two paths are one file on disk. Two spellings of one name (the
/// two Unicode forms of a letter with a mark) are one file and two paths.
fn same_file(left: &Path, right: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(left), std::fs::metadata(right)) {
        (Ok(left), Ok(right)) => left.dev() == right.dev() && left.ino() == right.ino(),
        _ => false,
    }
}

// ─── The write of one note ──────────────────────────────────────────────────

struct Publication<'p> {
    slug: &'p str,
    path: &'p Path,
    file_name: &'p str,
    /// The bytes the file has to hold for the write to go through.
    expected: Vec<u8>,
    bytes: Vec<u8>,
    /// The time of the file's last change before the write.
    modified: SystemTime,
    operation: &'static str,
}

struct Published {
    time_kept: bool,
    pictures: Pictures,
}

/// What the index holds of the preview of a note.
struct PreviewRow {
    manifest: Option<String>,
    state: String,
    stamp: Option<String>,
    error_kind: Option<String>,
    element_kind: String,
    schema_version: i64,
    /// The stamp of the note's source, the one a ready preview was made for.
    source_stamp: Option<String>,
}

impl PreviewRow {
    fn read(conn: &Connection, slug: &str) -> anyhow::Result<Option<Self>> {
        conn.query_row(
            "SELECT e.preview_manifest, e.preview_state, e.preview_source_stamp, e.preview_error_kind,
                    e.element_kind, e.preview_schema_version, source.source_stamp
             FROM elements e
             LEFT JOIN source_index_state source ON source.slug = e.slug
             WHERE e.slug = ?1",
            [slug],
            |row| {
                Ok(Self {
                    manifest: row.get(0)?,
                    state: row.get(1)?,
                    stamp: row.get(2)?,
                    error_kind: row.get(3)?,
                    element_kind: row.get(4)?,
                    schema_version: row.get(5)?,
                    source_stamp: row.get(6)?,
                })
            },
        )
        .optional()
        .with_context(|| format!("failed to read the preview of '{slug}'"))
    }

    /// Whether the preview was ready for the note as the index last read it.
    fn was_ready(&self) -> bool {
        self.state == DerivedPreviewState::Ready.as_str() && self.stamp.is_some() && self.stamp == self.source_stamp
    }

    /// Whether `after`, the row of the same note written anew, is drawn
    /// from the pictures this row was drawn from, by the same recipe.
    fn same_pictures(&self, after: &Self) -> bool {
        self.element_kind == after.element_kind
            && self.schema_version == after.schema_version
            && !index::picture_plans_differ(self.manifest.as_deref(), after.manifest.as_deref())
    }
}

/// Steps 4 and 5 of МТ9.6: publish `bytes` over the note, refused unless the
/// file still holds `expected`, and bring the index to the written note in
/// the same step.
///
/// The published file gets back the time of its last change (МТ9.7) unless
/// its size stayed the same, which would hide the change from every reader
/// that knows a file by its size and time. A preview that was ready stays
/// ready when the note is drawn from the same pictures: only the stamp it
/// was made for moves to the stamp of the written note. A note drawn from
/// other pictures is an ordinary write: it takes the time of the write, and
/// its pictures are made the usual way.
///
/// The write is marked as Mine's own for the watcher before it becomes
/// visible (`note_write::expect_own_write`), as `note_write::publish_note`
/// marks it.
fn publish(conn: &Connection, resolver: &mut MediaResolver<'_>, publication: Publication<'_>) -> Result<Published, Left> {
    let Publication {
        slug,
        path,
        file_name,
        expected,
        bytes,
        modified,
        operation,
    } = publication;
    let vault = resolver.vault();
    let refused =
        |error: source_mutation::SourceMutationError| Left::from(note_write::mutation_refusal(&error, path, file_name));
    let keeps_time = expected.len() != bytes.len();
    let staged = StagedSourceMutation::stage(vec![SourceFileWrite::replace(
        path.to_path_buf(),
        expected.clone(),
        bytes.clone(),
    )])
    .map_err(refused)?;
    note_write::expect_own_write(vault, slug, &bytes);
    let published = staged
        .commit_with_index(conn, operation, |index_conn| {
            let before = PreviewRow::read(index_conn, slug)?;
            if keeps_time {
                set_modified(path, modified)?;
            }
            reconcile::project_source_path_with(index_conn, resolver, path)?;
            let after = PreviewRow::read(index_conn, slug)?
                .with_context(|| format!("'{slug}' is missing from the index after it was written"))?;
            #[cfg(test)]
            hooks::fail_index()?;
            let same_pictures = before.as_ref().is_some_and(|before| before.same_pictures(&after));
            if let Some(before) = before.filter(|before| same_pictures && before.was_ready()) {
                // The geometry the generator measured into the manifest
                // stays with the pictures it was measured from.
                index_conn.execute(
                    "UPDATE elements
                     SET preview_manifest = ?2, preview_state = ?3, preview_source_stamp = ?4, preview_error_kind = ?5
                     WHERE slug = ?1",
                    params![
                        slug,
                        before.manifest,
                        DerivedPreviewState::Ready.as_str(),
                        after.source_stamp,
                        before.error_kind
                    ],
                )?;
                return Ok(Published {
                    time_kept: keeps_time,
                    pictures: Pictures::Kept,
                });
            }
            if keeps_time && !same_pictures {
                set_modified(path, SystemTime::now())?;
                reconcile::project_source_path_with(index_conn, resolver, path)?;
                return Ok(Published {
                    time_kept: false,
                    pictures: Pictures::ToMake,
                });
            }
            Ok(Published {
                time_kept: keeps_time,
                pictures: Pictures::ToMake,
            })
        });
    if published.is_err() && std::fs::read(path).is_ok_and(|current| current == expected) {
        // A write that did not go through put the earlier bytes back as a
        // new file: it gets the earlier time too, or every reader would
        // take the note for a changed one.
        if let Err(error) = set_modified(path, modified) {
            log::warn!("note format: {error:#}");
        }
    }
    published.map_err(refused)
}

fn set_modified(path: &Path, modified: SystemTime) -> anyhow::Result<()> {
    std::fs::File::options()
        .write(true)
        .open(path)
        .and_then(|file| file.set_modified(modified))
        .with_context(|| format!("failed to set the time of {}", path.display()))
}

// ─── The copies of earlier bytes and the journal ────────────────────────────

/// One line of the journal: the note at `path` from the space root held the
/// bytes hashing to `before`, and the conversion was about to write the
/// bytes hashing to `after` (МТ9.10). The line is written before the note:
/// a pass broken between the two leaves a line whose note still holds
/// `before`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JournalLine {
    pub path: String,
    pub before: String,
    pub after: String,
    /// When the line was written, UTC, ISO 8601.
    pub at: String,
}

/// The folder of the copies of `vault`.
#[must_use]
pub fn copies_dir(vault: &VaultLayout) -> PathBuf {
    vault.derived_root().join(COPIES_DIR)
}

fn copy_path(vault: &VaultLayout, hash: &str) -> PathBuf {
    copies_dir(vault).join(format!("{hash}.md"))
}

/// Keep `before`, the bytes of the note `slug`, in the copies of this Mac
/// and write the line of the journal.
fn record_copy(vault: &VaultLayout, slug: &str, before: &[u8], after_hash: &str) -> anyhow::Result<()> {
    let directory = copies_dir(vault);
    std::fs::create_dir_all(&directory).with_context(|| format!("failed to create {}", directory.display()))?;
    let before_hash = save_operations::sha256_bytes(before);
    let copy = copy_path(vault, &before_hash);
    // The name of a copy is the hash of its bytes: a copy that reads back
    // as these bytes is this copy.
    if std::fs::read(&copy).ok().as_deref() != Some(before) {
        files::write_atomically(&copy, before).with_context(|| format!("failed to write {}", copy.display()))?;
    }
    let line = JournalLine {
        path: format!("{slug}.md"),
        before: before_hash,
        after: after_hash.to_string(),
        at: crate::util::now_iso8601(),
    };
    let mut text = serde_json::to_string(&line).context("failed to write a line of the conversion journal")?;
    text.push('\n');
    let journal = directory.join(JOURNAL_NAME);
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&journal)
        .with_context(|| format!("failed to open {}", journal.display()))?;
    file.write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .with_context(|| format!("failed to write {}", journal.display()))
}

/// The lines of the journal of `vault`, oldest first. No journal is an
/// empty one.
///
/// # Errors
///
/// When the journal cannot be read or holds a line that is no line of it.
pub fn read_journal(vault: &VaultLayout) -> anyhow::Result<Vec<JournalLine>> {
    let journal = copies_dir(vault).join(JOURNAL_NAME);
    let text = match std::fs::read_to_string(&journal) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).with_context(|| format!("failed to read {}", journal.display())),
    };
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .enumerate()
        .map(|(number, line)| {
            serde_json::from_str(line).with_context(|| format!("line {} of {} does not read", number + 1, journal.display()))
        })
        .collect()
}

// ─── The history of files ───────────────────────────────────────────────────

/// Let the history of files (`file_identity`) take up the notes a pass
/// wrote, right after the pass, as the move of the folder of elements does
/// (SPEC_ELEMENT_NAMING.md, ЭН7.4, step 8).
///
/// The history knows a note by its size and time and names a note that
/// changed to the next pass over the space, which then reads the note and
/// writes its row again whatever the index holds. The index holds the
/// written notes already (МТ9.6, step 5): left to the next pass, each of
/// them would be read once more and its preview looked at again, hundreds of
/// rows at once. Taken up here, the history reads the notes for the links
/// they hold now, and the next pass finds them unchanged.
pub fn settle_file_history(vault: &VaultLayout) {
    match file_identity::reconcile(vault) {
        Ok(refresh) if !refresh.moved_markdown.is_empty() => log::warn!(
            "note format: the history of files of {} met {} moved notes while it took up the converted ones; the next pass reads them as new",
            vault.root().display(),
            refresh.moved_markdown.len()
        ),
        Ok(_) => {}
        Err(error) => log::warn!(
            "note format: the history of files of {} did not take up the written notes: {error:#}",
            vault.root().display()
        ),
    }
}

// ─── The whole queue outside the app ────────────────────────────────────────

/// Go through the whole queue of `vault` once, a note at a time, each under
/// the lock of the folder of elements held shared, and make the pictures of
/// the notes whose preview could not be kept
/// (`derived_preview::refresh_written_element`). The check on a copy and the
/// tests run the conversion by this; the app goes through the queue itself,
/// a note at a time under the session of its space
/// (`commands::note_format`).
///
/// # Errors
///
/// When the queue cannot be read or the lock cannot be taken. A note that
/// was not converted is no error: the report names it.
pub fn convert_queue(conn: &Connection, vault: &VaultLayout, checks: &ConversionChecks<'_>) -> anyhow::Result<PassReport> {
    let mut pass = Pass::new(vault, checks);
    for slug in queue(conn, vault)? {
        let hold = element_folder::hold_shared(vault)?;
        let outcome = pass.convert(&hold, conn, &slug);
        if outcome.as_ref().is_err_and(|left| left.ends_the_pass()) {
            break;
        }
        if outcome.is_ok_and(|converted| converted.pictures == Pictures::ToMake) {
            if let Err(error) = derived_preview::refresh_written_element(conn, vault, &slug) {
                log::warn!("note format: '{slug}' converted, its pictures not made: {error:#}");
            }
        }
    }
    let report = pass.finish();
    if !report.converted.is_empty() {
        settle_file_history(vault);
    }
    Ok(report)
}

/// What a pass would do with each note of the queue of `vault`, with
/// nothing written and nothing asked from iCloud (МТ9.12).
///
/// # Errors
///
/// When the queue cannot be read.
pub fn survey_queue(
    conn: &Connection,
    vault: &VaultLayout,
    checks: &ConversionChecks<'_>,
) -> anyhow::Result<Vec<(String, Result<Change, Left>)>> {
    let mut pass = Pass::new(vault, checks);
    Ok(queue(conn, vault)?
        .into_iter()
        .map(|slug| {
            let outcome = pass.survey(conn, &slug);
            (slug, outcome)
        })
        .collect())
}

// ─── The way back ───────────────────────────────────────────────────────────

/// What [`roll_back`] did, by the path of each note of the journal.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct RollbackReport {
    /// Holds the bytes from before its conversion again.
    pub restored: Vec<String>,
    /// Held those bytes already: never written, or rolled back before.
    pub already_original: Vec<String>,
    /// Changed since it was converted: left as it is.
    pub changed_since: Vec<String>,
    /// Not on disk any more.
    pub gone: Vec<String>,
    /// Its contents are in iCloud: not read, left as it is.
    pub in_cloud: Vec<String>,
    /// Could not be given back, with why: the copy is missing or does not
    /// hash to its name, the write was refused.
    pub failed: Vec<(String, String)>,
}

/// Give every note the conversion wrote the bytes it held before (МТ9.10).
///
/// A note is given back only while it holds exactly the bytes the journal
/// says the conversion wrote; a note changed since is left and named. The
/// write is the write of the conversion run backwards: refused over any
/// other bytes, with the index in the same step, the time of the file and a
/// ready preview kept.
///
/// # Errors
///
/// When the journal cannot be read or the lock of the folder cannot be
/// taken.
pub fn roll_back(conn: &Connection, vault: &VaultLayout) -> anyhow::Result<RollbackReport> {
    let mut lines_of_note: BTreeMap<String, Vec<JournalLine>> = BTreeMap::new();
    for line in read_journal(vault)? {
        lines_of_note.entry(line.path.clone()).or_default().push(line);
    }
    let mut resolver = MediaResolver::new(vault);
    let mut report = RollbackReport::default();
    for (relative, lines) in lines_of_note {
        let _hold = element_folder::hold_shared(vault)?;
        let path = vault.root().join(&relative);
        if !path.is_file() {
            report.gone.push(relative);
            continue;
        }
        if cloud_files::is_content_offloaded(&path) {
            report.in_cloud.push(relative);
            continue;
        }
        match roll_back_note(conn, &mut resolver, &path, &relative, &lines) {
            Ok(RolledBack::Restored) => report.restored.push(relative),
            Ok(RolledBack::AlreadyOriginal) => report.already_original.push(relative),
            Ok(RolledBack::ChangedSince) => report.changed_since.push(relative),
            Err(error) => report.failed.push((relative, format!("{error:#}"))),
        }
    }
    if !report.restored.is_empty() {
        settle_file_history(vault);
    }
    Ok(report)
}

enum RolledBack {
    Restored,
    AlreadyOriginal,
    ChangedSince,
}

fn roll_back_note(
    conn: &Connection,
    resolver: &mut MediaResolver<'_>,
    path: &Path,
    relative: &str,
    lines: &[JournalLine],
) -> anyhow::Result<RolledBack> {
    let vault = resolver.vault();
    let _write = source_mutation::begin_write()?;
    let slug = vault.slug_for_path(path).map_err(|error| anyhow::anyhow!("{error}"))?;
    let modified = std::fs::metadata(path)?.modified()?;
    let current = cloud_files::read_contents(path)?;
    let current_hash = save_operations::sha256_bytes(&current);
    // The last conversion that wrote what the note holds now.
    let Some(line) = lines.iter().rev().find(|line| line.after == current_hash) else {
        return Ok(if lines.iter().any(|line| line.before == current_hash) {
            RolledBack::AlreadyOriginal
        } else {
            RolledBack::ChangedSince
        });
    };
    let copy = copy_path(vault, &line.before);
    let before = std::fs::read(&copy).with_context(|| format!("the copy {} does not read", copy.display()))?;
    anyhow::ensure!(
        save_operations::sha256_bytes(&before) == line.before,
        "the copy {} does not hold the bytes it is named by",
        copy.display()
    );
    let published = publish(
        conn,
        resolver,
        Publication {
            slug: &slug,
            path,
            file_name: &note_write::note_file_name(path, &slug),
            expected: current,
            bytes: before,
            modified,
            operation: ROLL_BACK_OPERATION,
        },
    );
    match published {
        Ok(published) => {
            if published.pictures == Pictures::ToMake {
                derived_preview::refresh_written_element(conn, vault, &slug)?;
            }
            log::info!("note format: {relative} holds the bytes from before its conversion again");
            Ok(RolledBack::Restored)
        }
        Err(Left::ChangedMeanwhile) => Ok(RolledBack::ChangedSince),
        Err(left) => Err(anyhow::anyhow!("{left}")),
    }
}

#[cfg(test)]
pub(crate) mod hooks {
    use std::cell::Cell;

    thread_local! {
        static FAIL_INDEX: Cell<bool> = const { Cell::new(false) };
    }

    /// The next write of a note on this thread fails in its index step,
    /// after the file was published.
    pub(crate) fn fail_next_index() {
        FAIL_INDEX.with(|fail| fail.set(true));
    }

    pub(super) fn fail_index() -> anyhow::Result<()> {
        if FAIL_INDEX.with(Cell::take) {
            anyhow::bail!("the index step was failed by the test");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
