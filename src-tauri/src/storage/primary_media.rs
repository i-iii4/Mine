//! The primary media file of an element, as the readers of the application
//! resolve it, and the cover files of the YouTube videos of its text.
//!
//! Contract: SPEC_NOTE_BODY_CONTENT.md, МТ2.2, МТ2.3, МТ11.5.
//!
//! Which file is primary is the core's to say
//! (`mine_core::domain::element::primary_media`): the `file` property of a
//! note in the earlier form, or the only embed of a text without words of its
//! own. This module is the one place of the application that reads the
//! property itself: it brings the property to a path, builds a note back from
//! an index row, and changes the property where a command renames or removes
//! the file. Every other reader asks [`primary_media`]
//! (`scripts/primary-media-readers.mjs`).

use std::collections::BTreeMap;
use std::path::PathBuf;

use crate::domain::element::{
    DateTime, ElementFile, ElementKind, Frontmatter, FrontmatterType, InlineMediaReference, InlineMediaSyntax,
};
use crate::storage::index::{PendingPartKind, PendingPartRow};
use crate::storage::media_refs::MediaResolver;

pub use mine_core::domain::element::{primary_media, PrimaryMedia, PrimaryMediaOrigin};
use mine_core::domain::video_source::video_cover_id;

/// The reference of `primary` as an embed of the text reads it.
fn embed_reference(primary: &PrimaryMedia) -> InlineMediaReference {
    primary.embed.as_ref().map_or_else(
        || InlineMediaReference {
            source: primary.reference.clone(),
            syntax: InlineMediaSyntax::ObsidianEmbed,
        },
        |embed| embed.reference.clone(),
    )
}

/// The file of the space `primary` names, if it is there.
///
/// A property is resolved the way an indexed path is (`resolve_indexed_media`:
/// the exact path from the space root first, then the rule of a property); an
/// embed by the rule of its syntax (`resolve_inline_media`).
pub fn resolve(
    resolver: &mut MediaResolver<'_>,
    slug: &str,
    primary: &PrimaryMedia,
) -> Option<PathBuf> {
    match primary.origin {
        PrimaryMediaOrigin::Property => resolver.resolve_indexed_media(slug, &primary.reference),
        PrimaryMediaOrigin::Body => resolver.resolve_inline_media(slug, &embed_reference(primary)),
    }
}

/// The primary media file of `element` and the file of the space it names.
pub fn resolve_of(
    resolver: &mut MediaResolver<'_>,
    element: &ElementFile,
) -> Option<(PrimaryMedia, Option<PathBuf>)> {
    let primary = primary_media(element)?;
    let path = resolve(resolver, &element.slug, &primary);
    Some((primary, path))
}

/// The path of the primary media file from the space root, as the index
/// keeps it in `media_file` (МТ2.3). A file that is not in the space keeps
/// the reference the note holds, as the `file` property always has.
pub fn indexed_path(
    resolver: Option<&mut MediaResolver<'_>>,
    slug: &str,
    primary: &PrimaryMedia,
) -> String {
    let Some(resolver) = resolver else {
        return primary.reference.clone();
    };
    let vault = resolver.vault();
    resolve(resolver, slug, primary)
        .and_then(|path| vault.root_relative_reference(&path))
        .unwrap_or_else(|| primary.reference.clone())
}

/// Bring the `file` and `thumbnail` properties of a note read from the space
/// to paths from the space root, for the index.
///
/// Obsidian reads a local reference relative to the note. The page and the
/// preview manifest read paths from the root, so the index stores those
/// without the note being written.
pub fn normalize_property_references(resolver: &mut MediaResolver<'_>, element: &mut ElementFile) {
    let vault = resolver.vault();
    let slug = element.slug.clone();
    for property in [&mut element.frontmatter.file, &mut element.frontmatter.thumbnail] {
        let Some(reference) = property.as_deref() else {
            continue;
        };
        if let Some(root_relative) = resolver
            .resolve_frontmatter_media(&slug, reference)
            .and_then(|path| vault.root_relative_reference(&path))
        {
            *property = Some(root_relative);
        }
    }
}

/// The value of the `file` property of a note built back from its index row
/// (МТ2.3): the row's `media_file` when the note names the file in the
/// property. A file named by an embed is already in the row's text, and a
/// note given both would name it twice.
pub fn property_of_row(media_file: Option<&str>, origin: Option<PrimaryMediaOrigin>) -> Option<String> {
    match origin {
        Some(PrimaryMediaOrigin::Property) => media_file.map(str::to_string),
        Some(PrimaryMediaOrigin::Body) | None => None,
    }
}

/// The parts of the earlier form a row's note does not show in its text yet
/// (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5), by the core's rule
/// (`note_format::pending_part_places`) on the note built back from the row:
/// its kind, `url`, the `file` property ([`property_of_row`]) and its whole
/// text. A note with neither a `file` property nor a YouTube `url` has none,
/// and its text is not read.
#[must_use]
pub fn pending_parts_of_row(
    element_kind: ElementKind,
    url: Option<&str>,
    media_file: Option<&str>,
    origin: Option<PrimaryMediaOrigin>,
    body: &str,
) -> Vec<PendingPartRow> {
    use mine_core::domain::note_format::{pending_part_places, PendingPart};
    let file = property_of_row(media_file, origin);
    let youtube = url.and_then(mine_core::domain::video_source::parse_youtube_source).is_some();
    if file.is_none() && !youtube {
        return Vec::new();
    }
    // Only the type that is a marker of the file matters to the rule: a
    // collection page has no parts.
    let frontmatter_type = if element_kind == ElementKind::Channel {
        FrontmatterType::Channel
    } else {
        FrontmatterType::Article
    };
    let Ok(saved_at) = DateTime::new("1970-01-01T00:00:00Z") else {
        return Vec::new();
    };
    let note = ElementFile {
        slug: String::new(),
        frontmatter: Frontmatter {
            frontmatter_type,
            title: None,
            description: None,
            url: url.map(str::to_string),
            file,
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
        body: body.to_string(),
    };
    pending_part_places(&note)
        .into_iter()
        .map(|place| {
            // The offset is a char boundary of the text: the end of a line or 0.
            let at = body.get(..place.offset).map_or(0, |before| before.encode_utf16().count());
            let (kind, value) = match place.part {
                PendingPart::YoutubeLine(video) => (PendingPartKind::YoutubeLine, video.video_id),
                PendingPart::File(name) => (PendingPartKind::File, name),
            };
            PendingPartRow { at: u32::try_from(at).unwrap_or(u32::MAX), kind, value }
        })
        .collect()
}

/// The files of `Mine Video Covers` as paths from the space root, in the
/// order of the list (МТ11.5). A cover is a file of the element for every
/// rule about files: a dependency of its source stamp, never an orphan,
/// removed with the element. A file that is not in the space keeps the
/// reference the note holds.
pub fn cover_files(mut resolver: Option<&mut MediaResolver<'_>>, element: &ElementFile) -> Vec<String> {
    let mut files = Vec::new();
    for reference in &element.frontmatter.video_covers {
        let path = resolver.as_deref_mut().map_or_else(
            || reference.clone(),
            |resolver| {
                let vault = resolver.vault();
                resolver
                    .resolve_frontmatter_media(&element.slug, reference)
                    .and_then(|path| vault.root_relative_reference(&path))
                    .unwrap_or_else(|| reference.clone())
            },
        );
        if !files.contains(&path) {
            files.push(path);
        }
    }
    files
}

/// The cover of each YouTube video among `cover_files`, by the identifier of
/// the video (МТ11.5): a file whose name ends in `(poster <video id>)` is the
/// cover of that video, and the first such file of a video stands for it. A
/// file without the ending is the cover of no video and is left out; it
/// stays a file of the element.
pub fn video_covers(cover_files: &[String]) -> BTreeMap<String, String> {
    let mut covers = BTreeMap::new();
    for file in cover_files {
        if let Some(video) = video_cover_id(file) {
            covers.entry(video).or_insert_with(|| file.clone());
        }
    }
    covers
}

/// The `video_covers` column of an index row: [`cover_files`] as a JSON
/// array, `None` for an element without covers. The column keeps every file
/// of the list, with or without a video identifier in its name, because each
/// of them is a file of the element; the identifier is read from the name
/// ([`video_covers`]).
pub fn cover_files_json(cover_files: &[String]) -> Option<String> {
    if cover_files.is_empty() {
        None
    } else {
        serde_json::to_string(cover_files).ok()
    }
}

/// Read the `video_covers` column back; a row without covers reads empty.
pub fn parse_cover_files(raw: Option<&str>) -> Vec<String> {
    raw.and_then(|value| serde_json::from_str(value).ok())
        .unwrap_or_default()
}

/// Which property of a note names a file of the space.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropertyFile {
    /// `file`: the primary media file of a note in the earlier form.
    File,
    /// `thumbnail`: the cover of the element.
    Thumbnail,
    /// An entry of `Mine Video Covers`.
    VideoCover,
}

/// What [`rewrite_property_files`] does with one reference.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PropertyChange {
    Keep,
    Replace(String),
    Remove,
}

/// Every reference the properties of `element` make to a file of the space:
/// `file`, `thumbnail` and the entries of `Mine Video Covers`. Together with
/// the references of the text these are the files the note names.
pub fn property_files(element: &ElementFile) -> Vec<(PropertyFile, &str)> {
    let frontmatter = &element.frontmatter;
    frontmatter
        .file
        .as_deref()
        .map(|reference| (PropertyFile::File, reference))
        .into_iter()
        .chain(frontmatter.thumbnail.as_deref().map(|reference| (PropertyFile::Thumbnail, reference)))
        .chain(frontmatter.video_covers.iter().map(|reference| (PropertyFile::VideoCover, reference.as_str())))
        .collect()
}

/// Change the references the properties of `element` make to files, one by
/// one: a command that renames a file writes its new name, one that removes
/// a file removes the reference. Returns whether anything changed.
pub fn rewrite_property_files(
    element: &mut ElementFile,
    mut change: impl FnMut(PropertyFile, &str) -> PropertyChange,
) -> bool {
    let mut changed = false;
    let frontmatter = &mut element.frontmatter;
    for (kind, property) in [
        (PropertyFile::File, &mut frontmatter.file),
        (PropertyFile::Thumbnail, &mut frontmatter.thumbnail),
    ] {
        let Some(reference) = property.as_deref() else {
            continue;
        };
        match change(kind, reference) {
            PropertyChange::Keep => {}
            PropertyChange::Replace(value) => {
                changed |= property.as_deref() != Some(value.as_str());
                *property = Some(value);
            }
            PropertyChange::Remove => {
                *property = None;
                changed = true;
            }
        }
    }
    let mut covers = Vec::with_capacity(frontmatter.video_covers.len());
    for reference in std::mem::take(&mut frontmatter.video_covers) {
        match change(PropertyFile::VideoCover, &reference) {
            PropertyChange::Keep => covers.push(reference),
            PropertyChange::Replace(value) => {
                changed |= value != reference;
                if !covers.contains(&value) {
                    covers.push(value);
                }
            }
            PropertyChange::Remove => changed = true,
        }
    }
    frontmatter.video_covers = covers;
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::parse_element;
    use crate::domain::vault::VaultLayout;

    fn note(properties: &str, body: &str) -> ElementFile {
        parse_element(
            "Elements/Note",
            &format!("---\n{properties}saved_at: 2026-12-01T10:00:00\n---\n{body}"),
        )
        .unwrap()
    }

    fn space() -> (tempfile::TempDir, VaultLayout) {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        std::fs::create_dir_all(vault.root().join("Media")).unwrap();
        (dir, vault)
    }

    #[test]
    fn both_forms_of_a_note_resolve_to_the_same_file_and_indexed_path() {
        let (_dir, vault) = space();
        std::fs::write(vault.root().join("Media/photo.jpg"), b"jpeg").unwrap();
        let mut resolver = MediaResolver::new(&vault);
        let mut earlier = note("file: \"[[photo.jpg]]\"\n", "");
        normalize_property_references(&mut resolver, &mut earlier);
        let current = note("", "![[photo.jpg]]\n");

        let (earlier_primary, earlier_path) = resolve_of(&mut resolver, &earlier).unwrap();
        let (current_primary, current_path) = resolve_of(&mut resolver, &current).unwrap();

        assert_eq!(earlier_primary.origin, PrimaryMediaOrigin::Property);
        assert_eq!(current_primary.origin, PrimaryMediaOrigin::Body);
        assert_eq!(earlier_path, Some(vault.root().join("Media/photo.jpg")));
        assert_eq!(current_path, earlier_path);
        assert_eq!(indexed_path(Some(&mut resolver), &earlier.slug, &earlier_primary), "Media/photo.jpg");
        assert_eq!(indexed_path(Some(&mut resolver), &current.slug, &current_primary), "Media/photo.jpg");
    }

    #[test]
    fn a_markdown_picture_of_the_text_resolves_from_the_folder_of_the_note() {
        let (_dir, vault) = space();
        std::fs::write(vault.root().join("Media/a b.png"), b"png").unwrap();
        let mut resolver = MediaResolver::new(&vault);
        let element = note("", "![](../Media/a%20b.png)\n");

        let (primary, path) = resolve_of(&mut resolver, &element).unwrap();

        assert_eq!(primary.origin, PrimaryMediaOrigin::Body);
        assert_eq!(path, Some(vault.root().join("Media/a b.png")));
        assert_eq!(indexed_path(Some(&mut resolver), &element.slug, &primary), "Media/a b.png");
    }

    #[test]
    fn a_file_that_is_not_in_the_space_keeps_the_reference_of_the_note() {
        let (_dir, vault) = space();
        let mut resolver = MediaResolver::new(&vault);
        let element = note("", "![[gone.jpg]]\n");

        let (primary, path) = resolve_of(&mut resolver, &element).unwrap();

        assert_eq!(path, None);
        assert_eq!(indexed_path(Some(&mut resolver), &element.slug, &primary), "gone.jpg");
        assert_eq!(indexed_path(None, &element.slug, &primary), "gone.jpg");
    }

    #[test]
    fn a_row_gives_the_property_back_only_when_the_note_holds_it() {
        assert_eq!(
            property_of_row(Some("Media/a.jpg"), Some(PrimaryMediaOrigin::Property)).as_deref(),
            Some("Media/a.jpg")
        );
        assert_eq!(property_of_row(Some("Media/a.jpg"), Some(PrimaryMediaOrigin::Body)), None);
        assert_eq!(property_of_row(Some("Media/a.jpg"), None), None);
        assert_eq!(property_of_row(None, Some(PrimaryMediaOrigin::Property)), None);
    }

    #[test]
    fn covers_are_paired_with_videos_by_the_identifier_in_the_file_name() {
        let (_dir, vault) = space();
        for name in [
            "Article (poster dQw4w9WgXcQ).jpg",
            "Article (poster 9KDDhAOyv9k) (2).jpg",
            "Renamed by hand.jpg",
        ] {
            std::fs::write(vault.root().join("Media").join(name), b"jpeg").unwrap();
        }
        let mut resolver = MediaResolver::new(&vault);
        let element = note(
            "Mine Video Covers:\n  - \"[[Article (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[Article (poster 9KDDhAOyv9k) (2).jpg]]\"\n  - \"[[Renamed by hand.jpg]]\"\n  - \"[[Missing (poster aaaaaaaaaaa).jpg]]\"\n",
            "",
        );

        let files = cover_files(Some(&mut resolver), &element);

        // Every file of the list is a file of the element, the one without
        // the ending included.
        assert_eq!(
            files,
            [
                "Media/Article (poster dQw4w9WgXcQ).jpg",
                "Media/Article (poster 9KDDhAOyv9k) (2).jpg",
                "Media/Renamed by hand.jpg",
                "Missing (poster aaaaaaaaaaa).jpg",
            ]
        );
        // The file without the ending is the cover of no video.
        assert_eq!(
            video_covers(&files),
            BTreeMap::from([
                ("dQw4w9WgXcQ".to_string(), "Media/Article (poster dQw4w9WgXcQ).jpg".to_string()),
                ("9KDDhAOyv9k".to_string(), "Media/Article (poster 9KDDhAOyv9k) (2).jpg".to_string()),
                ("aaaaaaaaaaa".to_string(), "Missing (poster aaaaaaaaaaa).jpg".to_string()),
            ])
        );
        let json = cover_files_json(&files).unwrap();
        assert_eq!(parse_cover_files(Some(&json)), files);
        assert_eq!(cover_files_json(&[]), None);
        assert!(parse_cover_files(None).is_empty());
    }

    #[test]
    fn identifiers_that_differ_only_by_letter_case_are_two_videos() {
        let element = note(
            "Mine Video Covers:\n  - \"[[A (poster abcdefghijk).jpg]]\"\n  - \"[[A (poster ABCDEFGHIJK) (2).jpg]]\"\n",
            "",
        );
        let covers = video_covers(&cover_files(None, &element));
        assert_eq!(covers.get("abcdefghijk").map(String::as_str), Some("A (poster abcdefghijk).jpg"));
        assert_eq!(covers.get("ABCDEFGHIJK").map(String::as_str), Some("A (poster ABCDEFGHIJK) (2).jpg"));
    }

    #[test]
    fn the_first_cover_of_a_video_stands_for_it() {
        let element = note(
            "Mine Video Covers:\n  - \"[[A (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[B (poster dQw4w9WgXcQ).jpg]]\"\n",
            "",
        );
        assert_eq!(
            video_covers(&cover_files(None, &element)).get("dQw4w9WgXcQ").map(String::as_str),
            Some("A (poster dQw4w9WgXcQ).jpg")
        );
    }

    #[test]
    fn the_properties_name_the_file_the_cover_and_the_video_covers() {
        let element = note(
            "file: \"[[a.jpg]]\"\nthumbnail: a.thumb.jpg\nMine Video Covers:\n  - \"[[A (poster dQw4w9WgXcQ).jpg]]\"\n",
            "![[b.jpg]]\n",
        );
        assert_eq!(
            property_files(&element),
            [
                (PropertyFile::File, "a.jpg"),
                (PropertyFile::Thumbnail, "a.thumb.jpg"),
                (PropertyFile::VideoCover, "A (poster dQw4w9WgXcQ).jpg"),
            ]
        );
        // The embed of the text is no property.
        assert!(property_files(&note("", "![[b.jpg]]\n")).is_empty());
    }

    #[test]
    fn a_command_renames_and_removes_the_references_of_the_properties() {
        let source = "file: \"[[a.jpg]]\"\nthumbnail: a.thumb.jpg\nMine Video Covers:\n  - \"[[A (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[A (poster 9KDDhAOyv9k).jpg]]\"\n";
        let mut renamed = note(source, "");
        assert!(rewrite_property_files(&mut renamed, |kind, reference| match kind {
            PropertyFile::File => PropertyChange::Replace("b.jpg".into()),
            PropertyFile::VideoCover if reference.contains("9KDDhAOyv9k") => {
                PropertyChange::Replace("B (poster 9KDDhAOyv9k).jpg".into())
            }
            _ => PropertyChange::Keep,
        }));
        assert_eq!(
            property_files(&renamed),
            [
                (PropertyFile::File, "b.jpg"),
                (PropertyFile::Thumbnail, "a.thumb.jpg"),
                (PropertyFile::VideoCover, "A (poster dQw4w9WgXcQ).jpg"),
                (PropertyFile::VideoCover, "B (poster 9KDDhAOyv9k).jpg"),
            ]
        );

        let mut removed = note(source, "");
        assert!(rewrite_property_files(&mut removed, |kind, reference| {
            if kind == PropertyFile::Thumbnail || reference.contains("dQw4w9WgXcQ") {
                PropertyChange::Remove
            } else {
                PropertyChange::Keep
            }
        }));
        assert_eq!(
            property_files(&removed),
            [(PropertyFile::File, "a.jpg"), (PropertyFile::VideoCover, "A (poster 9KDDhAOyv9k).jpg")]
        );

        let mut kept = note(source, "");
        assert!(!rewrite_property_files(&mut kept, |_, _| PropertyChange::Keep));
        assert_eq!(kept, note(source, ""));
    }
}
