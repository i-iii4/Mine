//! Copies of the editor's text that did not reach its note (SPEC_EDITING.md,
//! Л3.10, ЛВ2 (в), decided by the user 29.11.2026).
//!
//! A session whose write failed, whose note changed on disk or went away, or
//! that ends before its text is in the file, keeps the text here, in the
//! space's derived store: `<derived root>/edit-recovery/`. One file per
//! session, a Markdown file a person can open with any app: a header with
//! the note's path in the space, the time of the text and the reason, then
//! the text exactly as the editor held it. Every keep replaces the file at
//! once (a temporary file renamed over it), so a crash leaves the last copy
//! whole.
//!
//! Nothing here is removed unless its text is in the note: the session that
//! kept a copy removes it once the file holds its text, and a listing removes
//! a copy whose text the note holds now. A copy the person was told about
//! stays on disk; the notice does not name it again
//! (`edit-recovery-shown.json` beside the folder).

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};

/// The folder of the copies in the space's derived store.
pub const EDIT_RECOVERY_DIR: &str = "edit-recovery";

/// The copies the notice already named, beside the folder: inside it the
/// file would stand among the person's copies in Finder.
pub const SHOWN_FILE: &str = "edit-recovery-shown.json";

/// Why the editor's text is not in its note (Л3.10). The log line and the
/// copy's header name it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum UnsavedReason {
    /// The file changed on disk while the editor held edits it has not (Л4.3).
    Conflict,
    /// The note's file is gone (Л4.9).
    NoteGone,
    /// The note's contents went to iCloud (Л4.5).
    InCloud,
    /// The note or its folder cannot be written (Л4.6).
    ReadOnly,
    /// The tab shows no space.
    NoVault,
    /// The space's identity file is in iCloud: the space is open for reading.
    SpaceIdentityInCloud,
    /// The text would make the note a collection page (Л3.3, step 5).
    NotAnElement,
    /// Another failure of the write.
    Internal,
    /// The write did not answer before the element, the tab or Mine closed
    /// (Л3.10, `EDIT_KEEP_WAIT_MS`).
    NotWrittenInTime,
}

impl UnsavedReason {
    /// The reason as the log line and the header spell it.
    pub fn tag(self) -> &'static str {
        match self {
            Self::Conflict => "conflict",
            Self::NoteGone => "note_gone",
            Self::InCloud => "in_cloud",
            Self::ReadOnly => "read_only",
            Self::NoVault => "no_vault",
            Self::SpaceIdentityInCloud => "space_identity_in_cloud",
            Self::NotAnElement => "not_an_element",
            Self::Internal => "internal",
            Self::NotWrittenInTime => "not_written_in_time",
        }
    }
}

/// A copy the notice names (Л3.10).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct KeptEdits {
    /// The copy's file name in the folder.
    pub copy: String,
    /// The note's path in the space, `Elements/Note.md`.
    pub note: String,
    /// When the text was kept, local wall-clock time `YYYY-MM-DDTHH:MM:SS`.
    pub kept_at: String,
    /// The copy's full path, for Reveal in Finder.
    pub path: String,
}

/// The copy's header and text, read back.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Copy {
    note: String,
    kept_at: String,
    body: String,
}

/// A copy just written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    pub copy: String,
    /// This keep made the file; later keeps of the session replace it.
    pub created: bool,
}

/// The folder of the copies of the space whose derived store is `derived_root`.
pub fn folder(derived_root: &Path) -> PathBuf {
    derived_root.join(EDIT_RECOVERY_DIR)
}

/// The note's path in the space for its slug.
pub fn note_path(slug: &str) -> String {
    format!("{slug}.md")
}

/// The slug of the note at `note`, a path in the space.
fn note_slug(note: &str) -> &str {
    note.strip_suffix(".md").unwrap_or(note)
}

/// A copy's name, as the page sends it back: a plain file name of a copy,
/// never a path.
fn checked_name(copy: &str) -> Result<&str> {
    let plain = !copy.is_empty()
        && copy.ends_with(".md")
        && !copy.contains('/')
        && !copy.contains('\\')
        && !copy.starts_with('.');
    if plain {
        Ok(copy)
    } else {
        Err(anyhow!("not the name of a copy: {copy:?}"))
    }
}

/// The copy's file: the header, then the text as it is.
fn render(note: &str, kept_at: &str, reason: UnsavedReason, body: &str) -> Result<String> {
    // JSON strings are YAML strings: the path of any name reads back as is.
    let note = serde_json::to_string(note).context("the note's path")?;
    Ok(format!(
        "---\nnote: {note}\nkept: {kept_at}\nreason: {}\n---\n{body}",
        reason.tag()
    ))
}

/// Read a copy back; `None` for a file that is not one.
fn parse(contents: &str) -> Option<Copy> {
    let rest = contents.strip_prefix("---\n")?;
    let end = rest.find("\n---\n")?;
    let header = &rest[..end];
    let body = &rest[end + "\n---\n".len()..];
    let mut note = None;
    let mut kept_at = None;
    for line in header.lines() {
        if let Some(value) = line.strip_prefix("note: ") {
            note = serde_json::from_str::<String>(value).ok();
        } else if let Some(value) = line.strip_prefix("kept: ") {
            kept_at = Some(value.to_string());
        }
    }
    Some(Copy {
        note: note?,
        kept_at: kept_at?,
        body: body.to_string(),
    })
}

/// The name of a new copy of the note `slug`: the note's own name, then
/// the time, so copies of one note sort by when they were kept.
fn new_name(slug: &str, kept_at: &str, attempt: u32) -> String {
    let stem = slug.rsplit('/').next().unwrap_or(slug);
    let time = kept_at.replace('T', " ").replace(':', ".");
    if attempt == 0 {
        format!("{stem} (edits from Mine {time}).md")
    } else {
        format!("{stem} (edits from Mine {time} {}).md", attempt + 1)
    }
}

/// Write `contents` to `path` whole: a temporary file in the folder,
/// synced, renamed over the copy. A crash leaves the old copy or the new
/// one, never a part.
fn write_whole(path: &Path, contents: &str) -> Result<()> {
    let folder = path.parent().ok_or_else(|| anyhow!("a copy without a folder"))?;
    let mut temporary = tempfile::Builder::new()
        .prefix(".keeping-")
        .tempfile_in(folder)
        .with_context(|| format!("a temporary file in {}", folder.display()))?;
    temporary.write_all(contents.as_bytes()).context("writing the copy")?;
    temporary.as_file().sync_all().context("syncing the copy")?;
    temporary
        .persist(path)
        .map_err(|error| anyhow!("placing the copy at {}: {}", path.display(), error.error))?;
    crate::storage::files::sync_parent_directory(path)
}

/// Keep `body`, the text of the editor of the note `slug`, for `reason`
/// (Л3.10). Without `copy` a new copy is made; with it the session's copy is
/// replaced. A copy the person removed meanwhile is made again under its
/// name: the text is still not in the note.
pub fn keep(
    derived_root: &Path,
    slug: &str,
    body: &str,
    reason: UnsavedReason,
    copy: Option<&str>,
    now: SystemTime,
) -> Result<Kept> {
    let folder = folder(derived_root);
    std::fs::create_dir_all(&folder).with_context(|| format!("creating {}", folder.display()))?;
    let kept_at = crate::util::local_timestamp(now);
    let contents = render(&note_path(slug), &kept_at, reason, body)?;
    if let Some(copy) = copy {
        let copy = checked_name(copy)?;
        write_whole(&folder.join(copy), &contents)?;
        return Ok(Kept {
            copy: copy.to_string(),
            created: false,
        });
    }
    for attempt in 0..100 {
        let name = new_name(slug, &kept_at, attempt);
        let path = folder.join(&name);
        // The name is taken first: two sessions keeping at the same second
        // never share a copy.
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => {
                write_whole(&path, &contents)?;
                return Ok(Kept { copy: name, created: true });
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error).with_context(|| format!("creating {}", path.display())),
        }
    }
    Err(anyhow!("no free name for a copy of {slug}"))
}

/// The session's text is in its note now: its copy goes (Л3.10). A copy
/// already gone is no failure.
pub fn discard(derived_root: &Path, copy: &str) -> Result<()> {
    let path = folder(derived_root).join(checked_name(copy)?);
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).with_context(|| format!("removing {}", path.display())),
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Shown {
    #[serde(default)]
    shown: Vec<String>,
}

fn shown_path(derived_root: &Path) -> PathBuf {
    derived_root.join(SHOWN_FILE)
}

fn load_shown(derived_root: &Path) -> BTreeSet<String> {
    std::fs::read(shown_path(derived_root))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Shown>(&bytes).ok())
        .map(|shown| shown.shown.into_iter().collect())
        .unwrap_or_default()
}

/// The copies on disk, by name, with what they hold; files that are not
/// copies stay where they are and are not named.
fn copies_on_disk(derived_root: &Path) -> Vec<(String, PathBuf, Copy)> {
    let Ok(entries) = std::fs::read_dir(folder(derived_root)) else {
        return Vec::new();
    };
    let mut copies: Vec<(String, PathBuf, Copy)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_string();
            checked_name(&name).ok()?;
            let path = entry.path();
            let copy = parse(&std::fs::read_to_string(&path).ok()?)?;
            Some((name, path, copy))
        })
        .collect();
    copies.sort_by(|a, b| b.2.kept_at.cmp(&a.2.kept_at).then_with(|| a.0.cmp(&b.0)));
    copies
}

/// The copies the notice names, newest first (Л3.10): every copy on disk but
/// those a live session holds (`held`, its text is still in its editor) and
/// those the notice named before. A copy whose text its note holds now
/// (`note_body` answers the note's body by slug) is in the note: it goes,
/// with a line in the log.
pub fn list(
    derived_root: &Path,
    held: &BTreeSet<String>,
    note_body: impl Fn(&str) -> Option<String>,
) -> Vec<KeptEdits> {
    let shown = load_shown(derived_root);
    let mut listed = Vec::new();
    for (name, path, copy) in copies_on_disk(derived_root) {
        if held.contains(&name) {
            continue;
        }
        if note_body(note_slug(&copy.note)).as_deref() == Some(copy.body.as_str()) {
            match std::fs::remove_file(&path) {
                Ok(()) => log::info!(
                    "removed the copy edit-recovery/{name} of {}: its note holds its text",
                    copy.note
                ),
                Err(error) => log::warn!("the copy edit-recovery/{name} stays: {error}"),
            }
            continue;
        }
        if shown.contains(&name) {
            continue;
        }
        listed.push(KeptEdits {
            copy: name,
            note: copy.note,
            kept_at: copy.kept_at,
            path: path.to_string_lossy().into_owned(),
        });
    }
    listed
}

/// The person closed the notice naming `copies`: it does not name them
/// again. The copies stay on disk (Л3.10). Names of copies no longer on disk
/// are forgotten.
pub fn dismiss(derived_root: &Path, copies: &[String]) -> Result<()> {
    let on_disk: BTreeSet<String> = copies_on_disk(derived_root).into_iter().map(|(name, _, _)| name).collect();
    let mut shown = load_shown(derived_root);
    shown.extend(copies.iter().cloned());
    shown.retain(|name| on_disk.contains(name));
    let json = serde_json::to_string_pretty(&Shown {
        shown: shown.into_iter().collect(),
    })?;
    std::fs::create_dir_all(derived_root).with_context(|| format!("creating {}", derived_root.display()))?;
    write_whole(&shown_path(derived_root), &json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    const BODY: &str = "# Plan\r\n\r\nThe line typed while the file changed.\n---\nnot a header\n";

    fn at(seconds: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(1_790_000_000 + seconds)
    }

    /// Л3.10: a copy holds the note's path, the time and the text byte for
    /// byte, and a later keep of the session replaces it.
    #[test]
    fn a_copy_holds_the_note_the_time_and_the_text() {
        let store = tempfile::tempdir().unwrap();
        let first = keep(store.path(), "Elements/Plan", "draft", UnsavedReason::Conflict, None, at(0)).unwrap();
        assert!(first.created);
        assert!(first.copy.starts_with("Plan (edits from Mine "), "{}", first.copy);
        let again = keep(store.path(), "Elements/Plan", BODY, UnsavedReason::Conflict, Some(&first.copy), at(5)).unwrap();
        assert_eq!(again, Kept { copy: first.copy.clone(), created: false });

        let path = folder(store.path()).join(&first.copy);
        let written = std::fs::read_to_string(&path).unwrap();
        let copy = parse(&written).unwrap();
        assert_eq!(copy.note, "Elements/Plan.md");
        assert_eq!(copy.kept_at, crate::util::local_timestamp(at(5)));
        assert_eq!(copy.body, BODY);
        assert!(written.contains("reason: conflict\n"));
        let names: Vec<_> = std::fs::read_dir(folder(store.path())).unwrap().flatten().map(|entry| entry.file_name()).collect();
        assert_eq!(names.len(), 1, "a keep left more than the copy: {names:?}");
    }

    /// Л3.10: two sessions keeping the same note in the same second keep two
    /// copies, and a session's name never reaches outside the folder.
    #[test]
    fn copies_of_two_sessions_never_share_a_file() {
        let store = tempfile::tempdir().unwrap();
        let one = keep(store.path(), "Plan", "one", UnsavedReason::ReadOnly, None, at(0)).unwrap();
        let two = keep(store.path(), "Plan", "two", UnsavedReason::ReadOnly, None, at(0)).unwrap();
        assert_ne!(one.copy, two.copy);
        assert!(keep(store.path(), "Plan", "x", UnsavedReason::ReadOnly, Some("../Plan.md"), at(0)).is_err());
        assert!(discard(store.path(), "../../index.db").is_err());
    }

    /// Л3.10: Mine fell before the session ended: the copy is on disk, and the
    /// next listing, with no live session, names it.
    #[test]
    fn a_copy_outlives_a_crash_and_is_named_next_time() {
        let store = tempfile::tempdir().unwrap();
        let kept = keep(store.path(), "Elements/Plan", BODY, UnsavedReason::NoteGone, None, at(0)).unwrap();
        let held: BTreeSet<String> = [kept.copy.clone()].into_iter().collect();
        assert!(list(store.path(), &held, |_| None).is_empty(), "a copy its session holds was named");

        // The process is gone: nothing holds the copy any more.
        let listed = list(store.path(), &BTreeSet::new(), |_| Some("what the file holds".into()));
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].copy, kept.copy);
        assert_eq!(listed[0].note, "Elements/Plan.md");
        assert_eq!(listed[0].path, folder(store.path()).join(&kept.copy).to_string_lossy());
    }

    /// Л3.10: nothing goes that is not in the note: a copy whose text the
    /// note holds now goes at listing, a closed notice keeps its copies on
    /// disk and only stops naming them, a new copy is named again.
    #[test]
    fn only_a_copy_whose_text_is_in_the_note_goes() {
        let log = crate::test_log::capture();
        let store = tempfile::tempdir().unwrap();
        let written = keep(store.path(), "Elements/Written", "the same text", UnsavedReason::NotWrittenInTime, None, at(0)).unwrap();
        let other = keep(store.path(), "Elements/Other", "text the note lacks", UnsavedReason::Conflict, None, at(1)).unwrap();
        let note_body = |slug: &str| match slug {
            "Elements/Written" => Some("the same text".to_string()),
            "Elements/Other" => Some("the file's own text".to_string()),
            _ => None,
        };
        let listed = list(store.path(), &BTreeSet::new(), note_body);
        assert_eq!(listed.iter().map(|kept| kept.copy.as_str()).collect::<Vec<_>>(), [other.copy.as_str()]);
        assert!(!folder(store.path()).join(&written.copy).exists());
        assert!(log.lines().iter().all(|(_, line)| !line.contains("the same text")));

        dismiss(store.path(), std::slice::from_ref(&other.copy)).unwrap();
        assert!(list(store.path(), &BTreeSet::new(), note_body).is_empty());
        assert!(folder(store.path()).join(&other.copy).exists(), "a dismissed copy was removed");

        let newer = keep(store.path(), "Elements/Other", "more text", UnsavedReason::Conflict, None, at(2)).unwrap();
        let listed = list(store.path(), &BTreeSet::new(), note_body);
        assert_eq!(listed.iter().map(|kept| kept.copy.as_str()).collect::<Vec<_>>(), [newer.copy.as_str()]);
    }

    /// Files in the folder that are not copies are neither named nor removed.
    #[test]
    fn other_files_in_the_folder_stay() {
        let store = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(folder(store.path())).unwrap();
        let stray = folder(store.path()).join("notes.md");
        std::fs::write(&stray, "mine").unwrap();
        assert!(list(store.path(), &BTreeSet::new(), |_| Some("mine".into())).is_empty());
        assert!(stray.exists());
    }
}
