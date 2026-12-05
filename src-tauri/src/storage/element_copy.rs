//! A copy of an element in another space (SPEC_OUTSIDE_WINDOW.md, «Копия в
//! другое пространство»; decision of the user 02.12.2026).
//!
//! The copy is the note and every file it shows: its main media file, the
//! media of its text, the covers of its YouTube videos and its `thumbnail`.
//! The files go to the media folder of the target space; a name taken there
//! gives the copy a free name by the saving rule, and the note's references
//! follow it. Links to other notes stay as written, the collections of the
//! source space are taken off, every other property stays.
//!
//! The source is read without waiting for iCloud: a note or a file whose
//! contents are not on this Mac is asked for and the copy refused, nothing
//! written. An element the target already holds (the same `url` and
//! `saved_at`, or without `url` the same `saved_at` and text) is not copied
//! twice.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::Context;
use rusqlite::{params, Connection, OptionalExtension};

use crate::domain::element::{body_media_references, ElementFile};
use crate::domain::source_patch::apply_element_changes;
use crate::domain::vault::{normalize_filename_stem, VaultLayout};
use crate::storage::primary_media::{self, PropertyChange};
use crate::storage::preview_plan::is_remote_media;
use crate::storage::{cloud_files, files, icloud_downloads, media_refs, note_write};

/// What came of the copy of one element.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ElementCopy {
    /// The copy was written under `slug`.
    Copied { slug: String },
    /// The target space already holds the element as `slug`: nothing written.
    AlreadyThere { slug: String },
}

/// Why an element was not copied. Nothing of it was written.
#[derive(Debug, thiserror::Error)]
pub enum ElementCopyError {
    /// The element's note is not in the source space.
    #[error("the element {slug} is not in the space")]
    NotFound { slug: String },
    /// Files of the element are in iCloud and not on this Mac: Mine asked
    /// iCloud for them.
    #[error("{} still in iCloud; Mine asked iCloud for them, copy again once they are here", .names.join(", "))]
    InCloud { names: Vec<String> },
    #[error("{0:#}")]
    Internal(anyhow::Error),
}

impl From<anyhow::Error> for ElementCopyError {
    fn from(error: anyhow::Error) -> Self {
        Self::Internal(error)
    }
}

/// One file of the element as the copy plans it.
struct PlannedFile {
    source: PathBuf,
    destination: PathBuf,
    /// The name the copy's references give it: its file name, free in the
    /// target space.
    link: String,
}

/// Copy the element `slug` of `source` into `target`, whose index is
/// `target_conn`, in `collection` of the target or in none. The collection,
/// if any, has its page in the target space: the caller checked it.
///
/// # Errors
///
/// [`ElementCopyError`]: nothing of the element was written.
pub fn copy_element(
    source: &VaultLayout,
    target_conn: &Connection,
    target: &VaultLayout,
    slug: &str,
    collection: Option<&str>,
) -> Result<ElementCopy, ElementCopyError> {
    let path = note_write::local_note(source, slug).map_err(|refusal| match refusal {
        note_write::NoteWriteRefusal::SourceNotFound => ElementCopyError::NotFound { slug: slug.to_string() },
        note_write::NoteWriteRefusal::InCloud { file_name } => ElementCopyError::InCloud { names: vec![file_name] },
        other => ElementCopyError::Internal(anyhow::anyhow!("{other}")),
    })?;
    let read = note_write::read_note(source, &path).map_err(|refusal| ElementCopyError::Internal(anyhow::anyhow!("{refusal}")))?;
    let before = read.parsed.element;

    if let Some(existing) = copy_already_in(target_conn, &before)? {
        return Ok(ElementCopy::AlreadyThere { slug: existing });
    }

    let target = files::layout_for_new_files(target)?;
    let mut occupied = files::scan_vault_file_paths(&target)?;
    let mut planned: Vec<PlannedFile> = Vec::new();
    let mut plan = |found: PathBuf, occupied: &mut Vec<String>| -> anyhow::Result<String> {
        if let Some(known) = planned.iter().find(|file| file.source == found) {
            return Ok(known.link.clone());
        }
        let file = plan_file(&target, &found, occupied)?;
        let link = file.link.clone();
        occupied.push(target.root_relative_reference(&file.destination).unwrap_or_else(|| link.clone()));
        planned.push(file);
        Ok(link)
    };

    let mut after = before.clone();
    // The files of the properties: `file`, `thumbnail`, the covers.
    let mut resolver = media_refs::MediaResolver::new(source);
    let mut property_links: BTreeMap<String, String> = BTreeMap::new();
    for (_, reference) in primary_media::property_files(&before) {
        if is_remote_media(reference) {
            continue;
        }
        if let Some(found) = resolver.resolve_indexed_media(slug, reference) {
            property_links.insert(reference.to_string(), plan(found, &mut occupied)?);
        }
    }
    primary_media::rewrite_property_files(&mut after, |_, reference| {
        property_links
            .get(reference)
            .map_or(PropertyChange::Keep, |link| PropertyChange::Replace(link.clone()))
    });
    // The media of the text, by the references as written.
    let mut body_links: BTreeMap<String, String> = BTreeMap::new();
    for reference in body_media_references(&before.body) {
        if is_remote_media(&reference.source) || body_links.contains_key(&reference.source) {
            continue;
        }
        let Some(relative) = resolver.resolve_inline_media_root_relative(slug, &reference) else { continue };
        let link = plan(source.root().join(relative), &mut occupied)?;
        if link != reference.source {
            body_links.insert(reference.source.clone(), link);
        }
    }
    after.body = crate::domain::markdown::rename_inline_media_references(&before.body, &body_links);

    // Nothing is read that iCloud holds: the note and its files are here, or
    // the copy waits for them.
    let in_cloud: Vec<&Path> = planned
        .iter()
        .map(|file| file.source.as_path())
        .filter(|source| cloud_files::is_content_offloaded(source))
        .collect();
    if !in_cloud.is_empty() {
        icloud_downloads::request_downloads(in_cloud.iter().copied());
        return Err(ElementCopyError::InCloud {
            names: in_cloud
                .iter()
                .map(|path| path.file_name().map_or_else(String::new, |name| name.to_string_lossy().into_owned()))
                .collect(),
        });
    }

    // The collections of the source space are taken off; the one dropped on
    // is put on.
    after.frontmatter.tags = collection.map(|collection| vec![collection.to_string()]).unwrap_or_default();
    let name = before.slug.rsplit('/').next().unwrap_or(&before.slug).to_string();
    after.slug = files::unique_new_element_slug(target_conn, &target, &normalize_filename_stem(&name))
        .or_else(|_| files::unique_new_element_slug(target_conn, &target, "Element"))?;
    let text = apply_element_changes(&read.text, &before, &after)
        .map_err(|error| anyhow::anyhow!("the copy of {slug} could not be written: {error}"))?;
    let media = planned.into_iter().map(|file| (file.destination, file.source)).collect();
    let copied = files::persist_copied_element(target_conn, &target, &after, text, media)?;
    Ok(ElementCopy::Copied { slug: copied.slug })
}

/// Where the file `found` goes in `target`: its name if free there, else the
/// saving rule's free name (`select_unique_file_stem`), in the media folder.
fn plan_file(target: &VaultLayout, found: &Path, occupied: &[String]) -> anyhow::Result<PlannedFile> {
    let extension = found.extension().and_then(|value| value.to_str()).unwrap_or("bin").to_string();
    let stem = found.file_stem().and_then(|value| value.to_str()).unwrap_or("Media");
    let stem = normalize_filename_stem(stem);
    let free = mine_core::save::select_unique_file_stem(&stem, &extension, occupied)
        .or_else(|_| mine_core::save::select_unique_file_stem("Media", &extension, occupied))
        .context("no free name for a copied file")?;
    let relative = format!("{}.{extension}", target.new_media_stem(&free));
    Ok(PlannedFile {
        source: found.to_path_buf(),
        destination: target.root().join(&relative),
        link: format!("{free}.{extension}"),
    })
}

/// The element of the target that is `element` copied before: the same `url`
/// and `saved_at`, or without `url` the same `saved_at` and text.
fn copy_already_in(conn: &Connection, element: &ElementFile) -> anyhow::Result<Option<String>> {
    let saved_at = crate::util::saved_at_local(element.frontmatter.saved_at.as_str());
    let found = match element.frontmatter.url.as_deref() {
        Some(url) => conn
            .query_row(
                "SELECT slug FROM elements WHERE url = ?1 AND saved_at = ?2 LIMIT 1",
                params![url, saved_at],
                |row| row.get::<_, String>(0),
            )
            .optional()?,
        None => conn
            .query_row(
                "SELECT slug FROM elements WHERE url IS NULL AND saved_at = ?1 AND body = ?2 LIMIT 1",
                params![saved_at, element.body],
                |row| row.get::<_, String>(0),
            )
            .optional()?,
    };
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::{copy_element, ElementCopy, ElementCopyError};
    use crate::domain::vault::{VaultLayout, VaultWriteLayout};
    use crate::storage::{db, files, index};

    struct Space {
        _dir: tempfile::TempDir,
        vault: VaultLayout,
        conn: rusqlite::Connection,
    }

    fn space() -> Space {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let vault = VaultLayout::with_derived_root(root.join("space"), root.join("derived"))
            .with_write_layout(VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.root()).unwrap();
        files::ensure_vault_write_layout(&vault, &VaultWriteLayout::standard()).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        Space { _dir: dir, vault, conn }
    }

    fn write(space: &Space, relative: &str, bytes: &[u8]) {
        let path = space.vault.root().join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    fn note(space: &Space, slug: &str, text: &str) {
        write(space, &format!("{slug}.md"), text.as_bytes());
        let (read_slug, content) = files::read_element_file(&space.vault, &space.vault.element_path(slug)).unwrap();
        let parsed = crate::domain::element::parse_element(&read_slug, &content).unwrap();
        index::upsert_element(&space.conn, &parsed, Some(space.vault.root())).unwrap();
    }

    fn text_of(space: &Space, slug: &str) -> String {
        std::fs::read_to_string(space.vault.element_path(slug)).unwrap()
    }

    const ARTICLE: &str = "---\ntype: article\nurl: https://example.com/a\nsaved_at: 2026-12-01T10:00:00\nMine Collections:\n  - \"[[Reading]]\"\n---\n# A\n\nText [[Other note]].\n\n![[photo.jpg]]\n";

    #[test]
    fn copies_the_note_and_its_files_and_takes_the_collections_off() {
        let from = space();
        let to = space();
        write(&from, "Media/photo.jpg", b"picture");
        note(&from, "Elements/A", ARTICLE);

        let copied = copy_element(&from.vault, &to.conn, &to.vault, "Elements/A", None).unwrap();
        let ElementCopy::Copied { slug } = copied else { panic!("not copied: {copied:?}") };
        let text = text_of(&to, &slug);
        assert!(text.contains("![[photo.jpg]]"), "{text}");
        assert!(text.contains("[[Other note]]"), "{text}");
        assert!(text.contains("url: https://example.com/a"), "{text}");
        assert!(!text.contains("Reading"), "{text}");
        assert_eq!(std::fs::read(to.vault.root().join("Media/photo.jpg")).unwrap(), b"picture");
        // The source is as it was.
        assert_eq!(text_of(&from, "Elements/A"), ARTICLE);
    }

    #[test]
    fn a_taken_name_gives_the_copy_a_free_one_and_its_references_follow() {
        let from = space();
        let to = space();
        write(&from, "Media/photo.jpg", b"picture");
        note(&from, "Elements/A", ARTICLE);
        write(&to, "Media/photo.jpg", b"another picture");
        note(&to, "Elements/A", "---\ntype: article\nsaved_at: 2025-01-01T10:00:00\n---\nOther.\n");

        let ElementCopy::Copied { slug } = copy_element(&from.vault, &to.conn, &to.vault, "Elements/A", None).unwrap() else {
            panic!("not copied")
        };
        assert_ne!(slug, "Elements/A");
        let text = text_of(&to, &slug);
        assert!(text.contains("![[photo (2).jpg]]"), "{text}");
        assert_eq!(std::fs::read(to.vault.root().join("Media/photo (2).jpg")).unwrap(), b"picture");
        assert_eq!(std::fs::read(to.vault.root().join("Media/photo.jpg")).unwrap(), b"another picture");
    }

    #[test]
    fn a_second_copy_finds_the_first() {
        let from = space();
        let to = space();
        write(&from, "Media/photo.jpg", b"picture");
        note(&from, "Elements/A", ARTICLE);
        let ElementCopy::Copied { slug } = copy_element(&from.vault, &to.conn, &to.vault, "Elements/A", None).unwrap() else {
            panic!("not copied")
        };
        assert_eq!(
            copy_element(&from.vault, &to.conn, &to.vault, "Elements/A", None).unwrap(),
            ElementCopy::AlreadyThere { slug },
        );
        // Without a link, the same time and text make the copy.
        note(&from, "Elements/B", "---\ntype: article\nsaved_at: 2026-12-02T09:00:00\n---\nPlain.\n");
        let ElementCopy::Copied { slug } = copy_element(&from.vault, &to.conn, &to.vault, "Elements/B", None).unwrap() else {
            panic!("not copied")
        };
        assert_eq!(
            copy_element(&from.vault, &to.conn, &to.vault, "Elements/B", None).unwrap(),
            ElementCopy::AlreadyThere { slug },
        );
    }

    #[test]
    fn the_copy_goes_into_the_collection_dropped_on() {
        let from = space();
        let to = space();
        note(&from, "Elements/B", "---\ntype: article\nsaved_at: 2026-12-02T09:00:00\n---\nPlain.\n");
        let ElementCopy::Copied { slug } = copy_element(&from.vault, &to.conn, &to.vault, "Elements/B", Some("Ideas")).unwrap() else {
            panic!("not copied")
        };
        assert!(text_of(&to, &slug).contains("[[Ideas]]"), "{}", text_of(&to, &slug));
    }

    #[test]
    fn a_missing_note_is_refused() {
        let from = space();
        let to = space();
        assert!(matches!(
            copy_element(&from.vault, &to.conn, &to.vault, "Elements/Gone", None),
            Err(ElementCopyError::NotFound { .. })
        ));
    }
}
