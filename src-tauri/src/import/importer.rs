// Importer: converts Are.na blocks into local vault elements.
//
// For each Are.na block: creates a .md file with frontmatter,
// downloads media/thumbnail if available, generates local thumbnail.
// Reports progress via callback for each imported element.

use anyhow::{Context, Result};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashSet;

use crate::domain::element::{ElementFile, FrontmatterType, DateTime, Frontmatter};
use crate::domain::vault::VaultLayout;
use crate::import::arena_api::{self, ArenaBlock};
use crate::storage::source_mutation::{SourceFileWrite, StagedSourceMutation};
use crate::storage::{files, index, thumbnails};
use mine_core::links::LinkIndex;

// ─── Types ───────────────────────────────────────────────────────────────────

/// Result of importing a single channel.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ImportChannelResult {
    pub channel_slug: String,
    pub channel_title: String,
    pub imported: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

/// Progress update for a single element import.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ImportProgress {
    pub channel_slug: String,
    pub current: usize,
    pub total: usize,
    pub arena_block_title: Option<String>,
}

// ─── Public API ──────────────────────────────────────────────────────────────

/// Import all elements from an Are.na channel into the vault.
///
/// - `channel_slug`: Are.na channel slug (from URL)
/// - `tag`: the local collection all imported elements join
/// - `on_progress`: called for each element with progress info
///
/// A collection exists only as its page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md,
/// К5): before any element is written the import takes the page called `tag`,
/// or makes one the way `create_channel` does. A name the rules of a new
/// collection refuse stops this channel before the download, with the reason
/// in `errors`.
pub fn import_channel<F>(
    conn: &Connection,
    vault: &VaultLayout,
    channel_slug: &str,
    tag: &str,
    on_progress: F,
) -> Result<ImportChannelResult>
where
    F: Fn(ImportProgress),
{
    let _write = crate::storage::source_mutation::begin_write()?;
    let target = match crate::commands::channels::import_collection(conn, vault, tag) {
        Ok(target) => target,
        Err(error) => return Ok(refused_channel(channel_slug, tag, &error)),
    };
    let arena_blocks = arena_api::fetch_channel_arena_blocks(channel_slug)
        .with_context(|| format!("failed to fetch channel {}", channel_slug))?;
    import_arena_blocks(conn, vault, channel_slug, tag, target, &arena_blocks, on_progress)
}

/// The result of a channel whose collection could not be had: nothing
/// imported, the reason the only error.
fn refused_channel(
    channel_slug: &str,
    tag: &str,
    error: &crate::commands::state::CommandError,
) -> ImportChannelResult {
    ImportChannelResult {
        channel_slug: channel_slug.to_string(),
        channel_title: tag.to_string(),
        imported: 0,
        skipped: 0,
        errors: vec![error.to_string()],
    }
}

/// Write the fetched elements of one channel as elements of its collection: the
/// collection's page first (reused or made), then the elements.
fn import_arena_blocks<F>(
    conn: &Connection,
    vault: &VaultLayout,
    channel_slug: &str,
    tag: &str,
    target: crate::commands::channels::ImportCollection,
    arena_blocks: &[ArenaBlock],
    on_progress: F,
) -> Result<ImportChannelResult>
where
    F: Fn(ImportProgress),
{
    let collection = match target {
        crate::commands::channels::ImportCollection::Page(collection) => collection,
        crate::commands::channels::ImportCollection::Create(name) => {
            match crate::commands::channels::create_channel_inner(conn, vault, &name) {
                Ok(page) => page.tag,
                Err(error) => return Ok(refused_channel(channel_slug, tag, &error)),
            }
        }
    };
    let tag = collection.as_str();

    let total = arena_blocks.len();
    let mut imported = 0;
    let mut skipped = 0;
    let mut errors = Vec::new();

    // Track slugs created during this import session to avoid conflicts
    let mut session_slugs: HashSet<String> = HashSet::new();

    for (i, arena_block) in arena_blocks.iter().enumerate() {
        let arena_block_title = arena_block.title.clone();

        on_progress(ImportProgress {
            channel_slug: channel_slug.to_string(),
            current: i + 1,
            total,
            arena_block_title: arena_block_title.clone(),
        });

        match import_arena_block(conn, vault, arena_block, tag, &mut session_slugs) {
            Ok(_) => imported += 1,
            Err(e) => {
                let msg = format!(
                    "element {} ({}): {:#}",
                    arena_block.id,
                    arena_block_title.as_deref().unwrap_or("untitled"),
                    e
                );
                log::warn!("import error: {}", msg);
                errors.push(msg);
                skipped += 1;
            }
        }
    }

    Ok(ImportChannelResult {
        channel_slug: channel_slug.to_string(),
        channel_title: tag.to_string(),
        imported,
        skipped,
        errors,
    })
}

// ─── Private ─────────────────────────────────────────────────────────────────

fn import_arena_block(
    conn: &Connection,
    vault: &VaultLayout,
    arena_block: &ArenaBlock,
    tag: &str,
    session_slugs: &mut HashSet<String>,
) -> Result<()> {
    let frontmatter_type = frontmatter_type_of_arena_class(&arena_block.class);
    let title = arena_block.title.clone();
    let url = arena_block.source.as_ref().and_then(|s| s.url.clone());

    let mut existing = files::scan_vault_file_paths(vault)?;
    existing.extend(session_slugs.iter().map(|slug| format!("{slug}.md")));
    let name = mine_core::save::select_name(
        vault.write_layout(),
        title.as_deref(),
        url.as_deref(),
        &existing,
    )?;
    let slug = vault.new_element_slug(&name);
    session_slugs.insert(slug.clone());

    // Download media file if applicable
    let DownloadedMedia {
        file_name: media_file,
        ext: media_ext,
        bytes: media_bytes,
    } = download_media(&name, arena_block)?;
    let media_file = media_file
        .map(|filename| -> Result<String> {
            let (stem, ext) = filename.rsplit_once('.').unwrap_or((&filename, ""));
            let free = mine_core::save::select_unique_file_stem(stem, ext, &existing)?;
            Ok(vault.new_media_stem(&format!("{free}.{ext}")))
        })
        .transpose()?;

    // Download thumbnail for links
    let thumbnail = if frontmatter_type == FrontmatterType::Link {
        download_thumbnail(&name, arena_block)?
    } else {
        (None, None)
    };
    let (thumbnail, thumbnail_bytes) = thumbnail;
    let thumbnail = thumbnail
        .map(|filename| -> Result<String> {
            let (stem, ext) = filename.rsplit_once('.').unwrap_or((&filename, ""));
            let mut occupied = existing.clone();
            occupied.push(format!("{slug}.md"));
            occupied.extend(media_file.iter().cloned());
            let free = mine_core::save::select_unique_file_stem(stem, ext, &occupied)?;
            let filename = if ext.is_empty() {
                free
            } else {
                format!("{free}.{ext}")
            };
            Ok(vault.new_media_stem(&filename))
        })
        .transpose()?;
    let mut link_paths = files::scan_vault_file_paths(vault)?;
    link_paths.push(format!("{slug}.md"));
    link_paths.extend(media_file.iter().chain(thumbnail.iter()).cloned());
    let links = LinkIndex::new(link_paths);

    // Parse saved_at
    let saved_at_str = normalize_datetime(&arena_block.created_at);
    let saved_at = DateTime::new(&saved_at_str)
        // infallible inner unwrap: parsing a hardcoded valid ISO-8601 literal.
        .unwrap_or_else(|_| DateTime::new("2026-01-01T00:00:00Z").unwrap());

    let element = arena_element(
        arena_block,
        &slug,
        tag,
        saved_at,
        media_file
            .as_deref()
            .and_then(|path| links.shortest_link(path, false)),
        thumbnail
            .as_deref()
            .and_then(|path| links.shortest_link(path, false)),
    );

    // Write .md file
    let mut writes = Vec::with_capacity(3);
    if let (Some(filename), Some(bytes)) = (media_file.as_ref(), media_bytes) {
        writes.push(SourceFileWrite::create(vault.root().join(filename), bytes));
    }
    if let (Some(filename), Some(bytes)) = (thumbnail.as_ref(), thumbnail_bytes) {
        writes.push(SourceFileWrite::create(vault.root().join(filename), bytes));
    }
    writes.push(SourceFileWrite::create(
        vault.element_path(&element.slug),
        crate::domain::element::serialize_element(&element).into_bytes(),
    ));
    let staged = StagedSourceMutation::stage(writes)?;
    staged.commit_with_index(conn, "import_element", |index_conn| {
        index::upsert_element(index_conn, &element, Some(vault.root())).map(|_| ())
    })?;

    if frontmatter_type == FrontmatterType::Image {
        if let Some(ref ext) = media_ext {
            let media_path = vault.media_path(&slug, ext);
            let thumb_path = vault.thumb_path(&slug);
            let _ = thumbnails::generate_thumbnail(
                &media_path,
                &thumb_path,
                thumbnails::DEFAULT_MAX_SIZE,
            );
            // SPEC_THUMBNAILS.md, «Уровни миниатюр».
            thumbnails::generate_thumb_levels(vault, &slug);
        }
    }

    Ok(())
}

/// The note of an imported Are.na block, its files prepared: `file` and
/// `thumbnail` are the links to them. The note is written in the current
/// form (SPEC_NOTE_BODY_CONTENT.md, МТ7.2, МТ11.6): the media file stands in
/// the text as an embed, and an Are.na block whose source is a YouTube video has the
/// line of that video.
fn arena_element(
    arena_block: &ArenaBlock,
    slug: &str,
    tag: &str,
    saved_at: DateTime,
    file: Option<String>,
    thumbnail: Option<String>,
) -> ElementFile {
    mine_core::domain::note_format::in_current_form(
        &ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: frontmatter_type_of_arena_class(&arena_block.class),
                title: arena_block.title.clone(),
                description: arena_block.description.clone(),
                url: arena_block.source.as_ref().and_then(|source| source.url.clone()),
                file,
                thumbnail,
                video_covers: Vec::new(),
                tags: vec![tag.to_string()],
                related_notes: Vec::new(),
                source_media: None,
                saved_at,
                source: Some("arena-import".to_string()),
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: extract_body(arena_block),
        },
        "\n",
    )
}

/// Map Are.na block class to local FrontmatterType.
fn frontmatter_type_of_arena_class(arena_class: &str) -> FrontmatterType {
    match arena_class {
        "Image" => FrontmatterType::Image,
        "Text" => FrontmatterType::Article,
        "Link" => FrontmatterType::Link,
        "Media" => FrontmatterType::Video,
        "Attachment" => FrontmatterType::File,
        _ => FrontmatterType::Link,
    }
}

/// The main media file of an Are.na block, downloaded. Every field is `None`
/// when the Are.na block has no media file.
#[derive(Default)]
struct DownloadedMedia {
    file_name: Option<String>,
    ext: Option<String>,
    bytes: Option<Vec<u8>>,
}

/// Download the main media file (image or attachment).
fn download_media(slug: &str, arena_block: &ArenaBlock) -> Result<DownloadedMedia> {
    let (url, fallback_ext) = match arena_block.class.as_str() {
        "Image" => {
            let img_url = arena_block
                .image
                .as_ref()
                .and_then(|i| i.original.as_ref())
                .map(|v| v.url.as_str());
            match img_url {
                Some(u) => (u.to_string(), arena_api::ext_from_url(u)),
                None => return Ok(DownloadedMedia::default()),
            }
        }
        "Attachment" => {
            let att_url = arena_block.attachment.as_ref().map(|a| a.url.as_str());
            match att_url {
                Some(u) => (u.to_string(), arena_api::ext_from_url(u)),
                None => return Ok(DownloadedMedia::default()),
            }
        }
        _ => return Ok(DownloadedMedia::default()),
    };

    let bytes = arena_api::download_file(&url)?;
    let ext = &fallback_ext;
    let file_name = format!("{}.{}", slug, ext);
    Ok(DownloadedMedia {
        file_name: Some(file_name),
        ext: Some(ext.clone()),
        bytes: Some(bytes),
    })
}

/// Download thumbnail for link elements from Are.na's thumb image.
fn download_thumbnail(
    slug: &str,
    arena_block: &ArenaBlock,
) -> Result<(Option<String>, Option<Vec<u8>>)> {
    let thumb_url = arena_block
        .image
        .as_ref()
        .and_then(|i| i.thumb.as_ref())
        .map(|v| v.url.as_str());

    let url = match thumb_url {
        Some(u) => u,
        None => return Ok((None, None)),
    };

    match arena_api::download_file(url) {
        Ok(bytes) => {
            let ext = arena_api::ext_from_url(url);
            let thumb_name = format!("{}-thumb.{}", slug, ext);
            Ok((Some(thumb_name), Some(bytes)))
        }
        Err(e) => {
            log::warn!("failed to download thumbnail for {}: {:#}", slug, e);
            Ok((None, None))
        }
    }
}

/// Extract body text from an Are.na block (for text/article elements).
fn extract_body(arena_block: &ArenaBlock) -> String {
    if arena_block.class == "Text" {
        arena_block.content.clone().unwrap_or_default()
    } else {
        String::new()
    }
}

/// Normalize an ISO 8601 datetime string.
/// Removes milliseconds and ensures Z suffix.
fn normalize_datetime(dt: &str) -> String {
    // Are.na returns "2024-03-15T10:30:00.000Z" or similar
    // Our DateTime expects "2024-03-15T10:30:00Z" or "2024-03-15T10:30:00+03:00"
    if let Some(dot_pos) = dt.find('.') {
        // Remove fractional seconds
        let before = &dt[..dot_pos];
        // Find the timezone part after the fractional seconds
        let after = &dt[dot_pos..];
        let tz = if after.contains('Z') {
            "Z"
        } else if let Some(plus_pos) = after.rfind('+') {
            &after[plus_pos..]
        } else if let Some(minus_pos) = after.rfind('-') {
            &after[minus_pos..]
        } else {
            "Z"
        };
        format!("{}{}", before, tz)
    } else {
        dt.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_import_uses_configured_elements_folder() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf()).with_write_layout(
            crate::domain::vault::VaultWriteLayout {
                elements: "Notes/Imported".into(),
                media: "Assets".into(),
                collections: "Sets".into(),
            },
        );
        let conn = crate::storage::db::open_or_create(&vault.index_db_path()).unwrap();
        let arena_block: ArenaBlock = serde_json::from_value(serde_json::json!({
            "id": 1, "title": "Example", "content": "Imported text", "class": "Text",
            "created_at": "2026-04-25T14:00:40Z"
        }))
        .unwrap();
        import_arena_block(&conn, &vault, &arena_block, "Reading", &mut HashSet::new()).unwrap();
        assert!(vault.element_path("Notes/Imported/Example").exists());
        assert!(!vault.element_path("Example").exists());
    }

    /// SPEC_NOTE_BODY_CONTENT.md, МТ7.2, МТ-Т11: an imported picture stands
    /// in the text of its note, and the note has no `file` property.
    #[test]
    fn an_imported_picture_stands_in_the_text_of_its_note() {
        use crate::domain::element::{derive_element_kind, primary_media, serialize_element, ElementKind, PrimaryMediaOrigin};
        let arena_block: ArenaBlock = serde_json::from_value(serde_json::json!({
            "id": 7, "title": "Poster", "class": "Image", "created_at": "2026-04-25T14:00:40Z",
            "source": { "url": "https://example.com/poster" },
        }))
        .unwrap();
        let saved_at = DateTime::new("2026-04-25T14:00:40Z").unwrap();
        let element = arena_element(&arena_block, "Elements/Poster", "Reading", saved_at, Some("Poster.jpg".into()), None);

        assert_eq!(element.body, "![[Poster.jpg]]\n");
        let markdown = serialize_element(&element);
        assert!(!markdown.contains("\nfile:"), "{markdown}");
        assert_eq!(derive_element_kind(&element), ElementKind::Media);
        let primary = primary_media(&element).expect("the embed is the primary media");
        assert_eq!((primary.reference.as_str(), primary.origin), ("Poster.jpg", PrimaryMediaOrigin::Body));
        assert!(!mine_core::domain::note_format::is_legacy_note_format(&element));
    }

    /// МТ11.6: an Are.na block whose source is a YouTube video has the line of that
    /// video; the thumbnail of a link stays in its property (МТ5.1).
    #[test]
    fn an_imported_youtube_video_has_the_line_of_its_video() {
        let arena_block: ArenaBlock = serde_json::from_value(serde_json::json!({
            "id": 8, "title": "Film", "class": "Media", "created_at": "2026-04-25T14:00:40Z",
            "source": { "url": "https://www.youtube.com/watch?v=E_Mqf-Guuik" },
        }))
        .unwrap();
        let saved_at = DateTime::new("2026-04-25T14:00:40Z").unwrap();
        let element = arena_element(&arena_block, "Elements/Film", "Reading", saved_at, None, Some("Film-thumb.jpg".into()));

        assert_eq!(element.body, "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n");
        assert_eq!(element.frontmatter.thumbnail.as_deref(), Some("Film-thumb.jpg"));
        assert!(!mine_core::domain::note_format::is_legacy_note_format(&element));
    }

    fn text_arena_blocks() -> Vec<ArenaBlock> {
        ["First", "Second"]
            .iter()
            .enumerate()
            .map(|(id, title)| {
                serde_json::from_value(serde_json::json!({
                    "id": id, "title": title, "content": format!("{title} text"), "class": "Text",
                    "created_at": "2026-04-25T14:00:40Z"
                }))
                .unwrap()
            })
            .collect()
    }

    fn standard_space() -> (tempfile::TempDir, VaultLayout, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::with_derived_root(dir.path().join("space"), dir.path().join("derived"))
            .with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        for folder in ["Elements", "Collections", "Media"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
        }
        let conn = crate::storage::db::open_or_create(&vault.index_db_path()).unwrap();
        (dir, vault, conn)
    }

    /// The collection pages of the space: `.md` notes with `type: channel`.
    fn collection_pages(vault: &VaultLayout) -> Vec<String> {
        let mut pages: Vec<String> = files::scan_vault_file_paths(vault)
            .unwrap()
            .into_iter()
            .filter(|path| path.ends_with(".md"))
            .filter(|path| {
                std::fs::read_to_string(vault.root().join(path))
                    .unwrap()
                    .contains("type: channel")
            })
            .collect();
        pages.sort();
        pages
    }

    /// К5 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): a channel without a page gets
    /// one, made as `create_channel` makes it, and its elements link it.
    #[test]
    fn importing_a_channel_without_a_page_makes_the_page() {
        let (_dir, vault, conn) = standard_space();

        let target = crate::commands::channels::import_collection(&conn, &vault, "Reading").unwrap();
        assert!(matches!(&target, crate::commands::channels::ImportCollection::Create(name) if name == "Reading"));
        let result = import_arena_blocks(&conn, &vault, "reading", "Reading", target, &text_arena_blocks(), |_| {}).unwrap();

        assert_eq!(result.imported, 2, "{:?}", result.errors);
        assert_eq!(result.channel_title, "Reading");
        assert_eq!(collection_pages(&vault), vec!["Collections/Reading.md".to_string()]);
        let element = std::fs::read_to_string(vault.element_path("Elements/First")).unwrap();
        assert!(element.contains("\"[[Reading]]\""), "{element}");
        let counts = index::get_all_tags(&conn).unwrap();
        assert_eq!(counts.len(), 1);
        assert_eq!((counts[0].tag.as_str(), counts[0].count), ("Reading", 2));
    }

    /// К5: a channel whose page is there reuses it; no second page.
    #[test]
    fn importing_a_channel_with_a_page_reuses_it() {
        let (_dir, vault, conn) = standard_space();
        crate::commands::channels::create_channel_inner(&conn, &vault, "Reading").unwrap();

        let target = crate::commands::channels::import_collection(&conn, &vault, "Reading").unwrap();
        assert!(matches!(&target, crate::commands::channels::ImportCollection::Page(name) if name == "Reading"));
        let result = import_arena_blocks(&conn, &vault, "reading", "Reading", target, &text_arena_blocks(), |_| {}).unwrap();

        assert_eq!(result.imported, 2, "{:?}", result.errors);
        assert_eq!(collection_pages(&vault), vec!["Collections/Reading.md".to_string()]);
    }

    /// К5: a name the rules of a new collection refuse stops the channel
    /// before the download and before any element, with the reason in `errors`.
    #[test]
    fn a_refused_collection_name_stops_the_channel_before_any_element() {
        let (_dir, vault, conn) = standard_space();
        let files_before = files::scan_vault_file_paths(&vault).unwrap();

        let result = import_channel(&conn, &vault, "unreachable-channel", "Shelf/Reading", |_| {
            panic!("a refused channel reported progress")
        })
        .unwrap();

        assert_eq!((result.imported, result.skipped), (0, 0));
        assert_eq!(result.errors.len(), 1);
        assert!(result.errors[0].contains("folder"), "{:?}", result.errors);
        assert_eq!(files::scan_vault_file_paths(&vault).unwrap(), files_before);
    }

    #[test]
    fn normalize_datetime_with_millis() {
        assert_eq!(
            normalize_datetime("2024-03-15T10:30:00.000Z"),
            "2024-03-15T10:30:00Z"
        );
    }

    #[test]
    fn normalize_datetime_without_millis() {
        assert_eq!(
            normalize_datetime("2024-03-15T10:30:00Z"),
            "2024-03-15T10:30:00Z"
        );
    }

    #[test]
    fn normalize_datetime_with_offset() {
        assert_eq!(
            normalize_datetime("2024-03-15T10:30:00.123+03:00"),
            "2024-03-15T10:30:00+03:00"
        );
    }

    #[test]
    fn map_arena_types() {
        assert_eq!(frontmatter_type_of_arena_class("Image"), FrontmatterType::Image);
        assert_eq!(frontmatter_type_of_arena_class("Text"), FrontmatterType::Article);
        assert_eq!(frontmatter_type_of_arena_class("Link"), FrontmatterType::Link);
        assert_eq!(frontmatter_type_of_arena_class("Media"), FrontmatterType::Video);
        assert_eq!(frontmatter_type_of_arena_class("Attachment"), FrontmatterType::File);
        assert_eq!(frontmatter_type_of_arena_class("Unknown"), FrontmatterType::Link);
    }
}
