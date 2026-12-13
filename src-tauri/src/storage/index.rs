// Index: SQLite CRUD for elements, channels, and tags.
//
// Converts domain::Element into database rows and reads them back.
// Handles FTS5 search queries with type and tag filters.
//
// Contract: SPEC_STORAGE.md#storage/index

use std::path::Path;

use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::domain::element::{
    body_media_references, build_preview_text, derive_frontmatter_type, derive_element_kind,
    derive_title_fields, extract_note_wikilinks, markdown_image_source,
    parse_markdown_document, strip_first_markdown_h1, youtube_video_of_embed, ElementFile,
    FrontmatterType, ElementKind, DateTime, Frontmatter, InlineMediaReference, InlineMediaSyntax,
    FEED_PREVIEW_TEXT_BUFFER_CHARS, FOREIGN_MARKDOWN_ORIGIN, MALFORMED_FRONTMATTER_ORIGIN,
};
use crate::storage::primary_media::{self, primary_media, PrimaryMediaOrigin};
#[cfg(test)]
use crate::domain::channel::Channel;
#[cfg(test)]
use crate::domain::search::{SearchFilter, SearchQuery};
use crate::domain::vault::{validate_slug, VaultLayout};
use crate::storage::element_associations;
use crate::storage::db;
use crate::storage::media_dimensions::{
    build_media_dimensions_json, build_media_dimensions_json_from_sources,
    extract_preview_dimensions, PreviewDimensions, SourceDimensions,
};
use crate::storage::media_refs;
use crate::storage::preview_plan::{
    is_image_media, is_remote_media, is_video_media, local_media_items, media_ext_lower,
    primary_preview_path, tile_preview_path, PREVIEW_TILE_LIMIT,
};

pub(crate) use crate::storage::element_queries::light_element_from_row;
pub use crate::storage::element_queries::{
    count_grid_elements, get_all_tags, get_element, get_element_indexed_at_map,
    get_pending_thumb_upgrade_element, list_elements, list_elements_by_tag, list_elements_light,
    list_grid_elements, list_pending_thumb_upgrade_elements, list_preview_elements,
    list_preview_elements_by_tag, search_elements,
};
#[cfg(test)]
pub(crate) use crate::storage::element_queries::{get_tags_for_element, list_grid_elements_with_query};
pub use crate::storage::channel_index::{
    apply_collection_order, channel_page_slugs, channel_source_slug, channel_tag_of_page,
    clear_collection_renames, collection_facts, collection_page_moved, list_channels, page_order_facts, pending_collection_renames,
    record_collection_rename, remove_channel, stored_collection_order,
    sweep_channels_without_documents, upsert_channel, upsert_channel_from_element,
    upsert_channel_from_element_in_vault, upsert_channel_from_element_with_ref,
    upsert_channel_with_source, PageOrderFacts,
};

// ─── Types ──────────────────────────────────────────────────────────────────

/// The version of everything the index derives from an element's body parse.
/// Raise it with every change to that parse: `backfill_media_index`
/// re-derives only rows of an older version, and the reconcile pass never
/// reads an unchanged note again. A test pins the parse to this version.
/// Version 9: an embed starting with `../` resolves from the note's folder.
/// Version 10: the only embed of a text without words of its own is the
/// element's media file, a YouTube video line is no medium of the text, and
/// the row says whether its note is in the earlier form
/// (SPEC_NOTE_BODY_CONTENT.md, МТ8.2).
const MEDIA_INDEX_VERSION: i64 = 10;
/// The media index version at which the media file of an element came to be
/// read from its text. A row of the version before it holds a preview made by
/// the same generator from the same files, so a row whose pictures the new
/// reading leaves as they were keeps its preview and its state.
const PRIMARY_MEDIA_IN_TEXT_VERSION: i64 = 10;
/// The media index version at which a `#` inside a media file name stopped
/// reading as a heading fragment. Elements indexed before it hold a text
/// placeholder where their media preview belongs; the backfill discards it.
const HASH_IN_MEDIA_NAMES_VERSION: i64 = 6;
/// The media index version at which Markdown destinations came to be read
/// the `CommonMark` way and decoded once (SPEC_AUDIT_FIXES.md, В1.1, Г1.2,
/// Г1.3). An element indexed before it may hold another type, kind, media and
/// preview text; the backfill derives them again and discards the previews
/// of an element whose reading changed.
const COMMONMARK_DESTINATIONS_VERSION: i64 = 8;
const COLLECTION_INDEX_VERSION: i64 = 1;
/// Version 4: a merged element is planned from every part of its body, its
/// videos included (`plans_every_part`).
pub const PREVIEW_SCHEMA_VERSION: i64 = 4;

/// An element as read from the database index.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct IndexedElement {
    pub id: i64,
    pub slug: String,
    pub element_kind: ElementKind,
    pub title: Option<String>,
    pub content_heading: Option<String>,
    pub display_title: Option<String>,
    pub fallback_label: String,
    pub description: Option<String>,
    pub url: Option<String>,
    /// The element's primary media file as a path from the space root
    /// (SPEC_NOTE_BODY_CONTENT.md, МТ2.3).
    pub media_file: Option<String>,
    /// Where the note names `media_file`: its `file` property or the only
    /// embed of its text. `None` exactly when `media_file` is.
    pub media_file_origin: Option<PrimaryMediaOrigin>,
    /// The cover files of the YouTube videos of the text, from the video
    /// identifier to the path from the space root (МТ11.5). The cover of the
    /// video of `url` is `thumbnail` and is not repeated here.
    pub video_covers: std::collections::BTreeMap<String, String>,
    /// Every file of `Mine Video Covers` as a path from the space root, the
    /// ones without a video identifier in their name included: the files of
    /// the element, for the readers of the application. The page gets
    /// `video_covers`.
    #[serde(skip)]
    #[specta(skip)]
    pub cover_files: Vec<String>,
    pub thumbnail: Option<String>,
    pub saved_at: String,
    pub source: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub author: Option<String>,
    pub body: String,
    pub preview_text: Option<String>,
    pub first_image: Option<String>,
    pub media_urls: Option<String>,
    pub media_dimensions: Option<String>,
    pub preview_manifest: Option<String>,
    pub feed_playback: Option<String>,
    pub thumb_format: Option<ThumbFormat>,
    pub thumb_mtime: u64,
    pub related_notes: Vec<String>,
    pub body_hash: Option<String>,
    pub origin: Option<String>,
    pub index_warning: Option<String>,
    pub tags: Vec<String>,
    /// The parts of the earlier form the text does not show yet, where the
    /// open element draws them (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5). Absent
    /// in an element a page made up (a test, a stand): none.
    #[serde(default)]
    pub pending_parts: Vec<PendingPartRow>,
}

/// What a part of the earlier form of a note is (SPEC_OPEN_ELEMENT_UNIFIED.md,
/// ОЭ5): the line of the video of `url`, or the file of the `file` property.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PendingPartKind {
    YoutubeLine,
    File,
}

/// A part of the earlier form of a note that its text does not show yet,
/// and where the open element draws it (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5).
/// Read from the row by the core's rule (`pending_part_places`) every time
/// the row is read: derived, never stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct PendingPartRow {
    /// Where the part stands in the element's whole text, in UTF-16 code
    /// units, the offsets of the page's strings: 0, or the end of the line
    /// of the first-level heading the text starts with (МТ1.2).
    pub at: u32,
    pub kind: PendingPartKind,
    /// The video's identifier, or the file of `file` as a path from the
    /// space root, the row's `media_file`.
    pub value: String,
}

impl IndexedElement {
    /// Project this DB snapshot back into a `domain::Element` suitable for
    /// thumb-pipeline consumers (`is_thumb_fresh`, `generate_for_element`,
    /// `preview_dependency_paths`).
    ///
    /// Channel-only frontmatter fields (`position`, `color`, `icon`) are
    /// not part of the `elements` projection — they belong to channel docs
    /// which the thumb pipeline does not consult — so they default to
    /// `None`. Returns an error only when `saved_at` fails ISO-8601
    /// validation, which should not happen for rows written by this
    /// codebase but is guarded defensively.
    pub fn to_domain_element(&self) -> Result<ElementFile, crate::domain::element::ElementFileError> {
        let saved_at = DateTime::new(&self.saved_at)?;
        // The row's kind keeps the only `type` the file holds, the collection
        // marker; the rest is derived from content again, as when it was read.
        let marker = if self.element_kind == ElementKind::Channel {
            FrontmatterType::Channel
        } else {
            FrontmatterType::Article
        };
        let mut element = ElementFile {
            slug: self.slug.clone(),
            frontmatter: Frontmatter {
                frontmatter_type: marker,
                title: self.title.clone(),
                description: self.description.clone(),
                url: self.url.clone(),
                file: primary_media::property_of_row(self.media_file.as_deref(), self.media_file_origin),
                thumbnail: self.thumbnail.clone(),
                video_covers: self.cover_files.clone(),
                tags: self.tags.clone(),
                related_notes: self.related_notes.clone(),
                source_media: None,
                saved_at,
                source: self.source.clone(),
                width: self.width,
                height: self.height,
                author: self.author.clone(),
                position: None,
                color: None,
                icon: None,
            },
            body: self.body.clone(),
        };
        element.frontmatter.frontmatter_type = derive_frontmatter_type(&element.frontmatter, &element.body);
        Ok(element)
    }
}

/// A lightweight element for list/grid views. Body is truncated (max 500 chars),
/// description is omitted, source is omitted. Read back from a page too: the
/// outside window shows the element a page sends (SPEC_OUTSIDE_WINDOW.md, НО7).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct LightElement {
    pub id: i64,
    pub slug: String,
    pub element_kind: ElementKind,
    pub title: Option<String>,
    pub content_heading: Option<String>,
    pub display_title: Option<String>,
    pub fallback_label: String,
    pub url: Option<String>,
    /// The element's primary media file as a path from the space root
    /// (SPEC_NOTE_BODY_CONTENT.md, МТ2.3).
    pub media_file: Option<String>,
    /// Where the note names `media_file`: its `file` property or the only
    /// embed of its text. `None` exactly when `media_file` is.
    #[serde(default)]
    pub media_file_origin: Option<PrimaryMediaOrigin>,
    /// The cover files of the YouTube videos of the text, from the video
    /// identifier to the path from the space root (МТ11.5). The cover of the
    /// video of `url` is `thumbnail` and is not repeated here.
    #[serde(default)]
    pub video_covers: std::collections::BTreeMap<String, String>,
    pub thumbnail: Option<String>,
    pub saved_at: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub author: Option<String>,
    pub body: String,
    pub preview_text: Option<String>,
    pub first_image: Option<String>,
    pub media_urls: Option<String>,
    pub media_dimensions: Option<String>,
    pub preview_manifest: Option<String>,
    pub feed_playback: Option<String>,
    /// The element's own media exists, but iCloud is holding its contents.
    ///
    /// Only ever true while a preview could not be built: once a preview
    /// exists the element draws from it and no longer cares where the original
    /// lives. See SPEC_CLOUD_STORAGE.md Х5–Х6.
    #[serde(default)]
    pub content_in_cloud: bool,
    /// The preview artifact is on disk but cannot be read out of it.
    ///
    /// A distinct state, not a flavour of "missing": the file exists, passed
    /// the readiness check by its header, and gave up no pixels. Without its
    /// own name on the element, a damaged cache file looks like a design
    /// decision. See SPEC_ELEMENT_MEDIA_GEOMETRY.md.
    #[serde(default)]
    pub preview_unreadable: bool,
    /// The collections the element is in, exactly as the membership table stores
    /// them (the refs `TagCount::tag` and a route's current tag use), in
    /// sidebar order: by the collection's `position`, then by name. A
    /// membership whose collection has no page sorts after every listed one.
    ///
    /// It travels with the row so an element's row of collections and its
    /// previews show them without another read.
    pub collections: Vec<String>,
    pub search_match: Option<SearchMatch>,
    /// The parts of the earlier form the text does not show yet
    /// (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5): the open element's first frame
    /// draws them at their place.
    #[serde(default)]
    pub pending_parts: Vec<PendingPartRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SearchMatchField {
    Title,
    Description,
    Author,
    Body,
    Url,
    Semantic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SearchMatchKind {
    Exact,
    Prefix,
    Fuzzy,
    Alias,
    Semantic,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct SearchTextRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct SearchMatch {
    pub field: SearchMatchField,
    pub kind: SearchMatchKind,
    pub excerpt: String,
    pub ranges: Vec<SearchTextRange>,
    pub score: f64,
    pub explanation: Option<String>,
}

/// Minimal element projection for Phase 2 thumbnail upgrade candidate scans.
/// Keeps only the fields needed to resolve the original media source
/// without touching thumbnail files or article bodies on the UI thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingThumbUpgradeElement {
    pub slug: String,
    pub media_file: Option<String>,
    pub thumbnail: Option<String>,
    pub first_image: Option<String>,
    pub media_urls: Option<String>,
    /// Serialized feed preview manifest — its video tiles drive per-video
    /// gallery poster upgrades (each video tile's `preview_path` poster).
    pub preview_manifest: Option<String>,
}

impl PendingThumbUpgradeElement {
    /// The fields `preview_plan::resolve_upgrade_media` chooses the browser's
    /// source from.
    pub fn upgrade_input(&self) -> crate::storage::preview_plan::PreviewUpgradeInput<'_> {
        crate::storage::preview_plan::PreviewUpgradeInput {
            slug: &self.slug,
            media_file: self.media_file.as_deref(),
            thumbnail: self.thumbnail.as_deref(),
            media_urls: self.media_urls.as_deref(),
            first_image: self.first_image.as_deref(),
            preview_manifest: self.preview_manifest.as_deref(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum FeedPreviewKind {
    Text,
    Image,
    VideoPoster,
    Composite,
}

impl FeedPreviewKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Image => "image",
            Self::VideoPoster => "video_poster",
            Self::Composite => "composite",
        }
    }
}

/// One preview tile.
///
/// `width`/`height` describe the **source** file and exist for playback
/// budgets. `preview_width`/`preview_height` describe the **derived artifact**
/// this tile actually paints and are the only legitimate input to element
/// geometry: the artifact is its source fitted into the preview size, so the
/// two pairs differ for any source larger than that. See
/// `SPEC_ELEMENT_MEDIA_GEOMETRY.md`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct FeedPreviewTile {
    pub source_path: String,
    pub preview_path: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default)]
    pub preview_width: Option<u32>,
    #[serde(default)]
    pub preview_height: Option<u32>,
    pub is_video: bool,
    pub is_video_poster: bool,
}

/// Preview plan for one element.
///
/// Same split as [`FeedPreviewTile`]: `width`/`height` are the source,
/// `preview_width`/`preview_height` are the artifact the feed paints. Absent
/// preview dimensions mean "geometry not known yet" — a legitimate state for
/// formats Rust cannot decode — and must never be substituted with a default
/// aspect.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct FeedPreviewManifest {
    pub kind: FeedPreviewKind,
    pub primary_preview_path: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default)]
    pub preview_width: Option<u32>,
    #[serde(default)]
    pub preview_height: Option<u32>,
    pub tiles: Vec<FeedPreviewTile>,
    pub overflow_count: usize,
}

impl FeedPreviewManifest {
    /// Dimensions of the artifact this element paints, when known.
    pub fn preview_dimensions(&self) -> Option<PreviewDimensions> {
        PreviewDimensions::from_parts(self.preview_width, self.preview_height)
    }
}

impl FeedPreviewTile {
    /// Dimensions of the artifact this tile paints, when known.
    pub fn preview_dimensions(&self) -> Option<PreviewDimensions> {
        PreviewDimensions::from_parts(self.preview_width, self.preview_height)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub enum FeedPlaybackContainer {
    #[serde(rename = "mp4")]
    Mp4,
    #[serde(rename = "webm")]
    Webm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub enum FeedPlaybackKind {
    #[serde(rename = "single_video")]
    SingleVideo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub enum FeedPlaybackProfile {
    #[serde(rename = "standard")]
    Standard,
    #[serde(rename = "heavy")]
    Heavy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct FeedPlaybackDescriptor {
    pub kind: FeedPlaybackKind,
    pub source_path: String,
    pub poster_preview_path: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub container: FeedPlaybackContainer,
    pub profile: FeedPlaybackProfile,
}

pub(crate) const LIGHT_ELEMENT_BODY_PREVIEW_CHARS: i64 = 220;
// The standard profile plays through a blob URL (fully buffered in memory), so
// its byte ceiling bounds that allocation. The heavy profile streams from disk
// with bounded memory, so within its own much larger byte ceiling only the
// decoder's pixel limits (longest side / area) can force an element out.
const FEED_AUTOPLAY_STANDARD_MAX_SOURCE_BYTES: u64 = 24 * 1024 * 1024;
const FEED_AUTOPLAY_STANDARD_MAX_LONGEST_SIDE_PX: u32 = 2560;
const FEED_AUTOPLAY_STANDARD_MAX_PIXEL_AREA: u64 = 4_000_000;
// Upper byte bound for the heavy profile. A source larger than this is never
// autoplayed in the feed (feed_playback = null, poster only): on an iCloud
// vault a `<video src>` pointed at a dataless multi-gigabyte file forces the
// system to download the entire file just to scroll past it. Sized to clear
// legitimate large clips (≈100 MB DNA-repair reference footage, long phone
// recordings) while cutting off multi-gigabyte files; oversized videos stay
// playable on demand from the Detail view.
const FEED_AUTOPLAY_HARD_MAX_SOURCE_BYTES: u64 = 512 * 1024 * 1024;
const FEED_AUTOPLAY_HARD_MAX_LONGEST_SIDE_PX: u32 = 5120;
const FEED_AUTOPLAY_HARD_MAX_PIXEL_AREA: u64 = 12_000_000;

/// A tag with its usage count across elements.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ThumbFormat {
    Jpeg,
    Png,
}

impl ThumbFormat {
    fn as_str(self) -> &'static str {
        match self {
            Self::Jpeg => "jpeg",
            Self::Png => "png",
        }
    }

    pub(crate) fn from_db(value: &str) -> Option<Self> {
        match value {
            "jpeg" => Some(Self::Jpeg),
            "png" => Some(Self::Png),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewElement {
    pub slug: String,
    pub thumb_format: Option<ThumbFormat>,
    pub thumb_mtime: u64,
    /// Whether the preview is a baked text placeholder. Read from the preview
    /// manifest, never from the thumbnail's file format: a picture that uses
    /// its alpha channel is stored as PNG too (rule П6), and calling that text
    /// inverted real images in dark mode.
    pub is_text: bool,
}

/// Extract the first inline media reference from body text.
fn extract_first_image(
    element: &ElementFile,
    resolver: Option<&mut media_refs::MediaResolver<'_>>,
) -> Option<String> {
    extract_media_sources(element, resolver).into_iter().next()
}

/// Extract all inline media references from body text as a JSON array.
fn extract_media_urls(
    element: &ElementFile,
    resolver: Option<&mut media_refs::MediaResolver<'_>>,
) -> Option<String> {
    let urls = extract_media_sources(element, resolver);
    media_urls_from_sources(&urls)
}

/// Every inline media source of the body, local ones vault-root-relative
/// when they resolve. Without a vault to resolve against, sources stay as
/// written. A YouTube video line is no medium of the text and is left out
/// (SPEC_NOTE_BODY_CONTENT.md, МТ11.4).
fn extract_media_sources(
    element: &ElementFile,
    resolver: Option<&mut media_refs::MediaResolver<'_>>,
) -> Vec<String> {
    match resolver {
        Some(resolver) => extract_media_sources_with_resolver(element, resolver),
        None => body_media_references(&element.body)
            .into_iter()
            .map(|reference| reference.source)
            .collect(),
    }
}

fn extract_media_sources_with_resolver(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> Vec<String> {
    body_media_references(&element.body)
        .into_iter()
        .map(|reference| {
            if is_remote_media(&reference.source) {
                reference.source.clone()
            } else {
                resolver
                    .resolve_inline_media_root_relative(&element.slug, &reference)
                    .unwrap_or(reference.source)
            }
        })
        .collect()
}

fn media_urls_from_sources(sources: &[String]) -> Option<String> {
    if sources.is_empty() {
        None
    } else {
        serde_json::to_string(sources).ok()
    }
}

fn serialize_related_notes(related_notes: &[String]) -> Option<String> {
    if related_notes.is_empty() {
        None
    } else {
        serde_json::to_string(related_notes).ok()
    }
}

pub(crate) fn parse_related_notes_json(raw: Option<String>) -> Vec<String> {
    raw.and_then(|value| serde_json::from_str::<Vec<String>>(&value).ok())
        .unwrap_or_default()
}

pub(crate) fn is_social_url(url: Option<&str>) -> bool {
    let Some(url) = url else {
        return false;
    };
    let lc = url.to_lowercase();
    (lc.contains("twitter.com/") || lc.contains("x.com/")) && lc.contains("/status/")
        || lc.contains("instagram.com/p/")
        || lc.contains("instagram.com/reel/")
        || lc.contains("instagram.com/stories/")
}

fn parse_media_dimensions_json(
    media_dimensions: Option<&str>,
) -> std::collections::HashMap<String, [u32; 2]> {
    media_dimensions
        .and_then(|raw| {
            serde_json::from_str::<std::collections::HashMap<String, [u32; 2]>>(raw).ok()
        })
        .unwrap_or_default()
}

fn media_tile(
    src: &str,
    dims: &std::collections::HashMap<String, [u32; 2]>,
    is_video: bool,
    is_video_poster: bool,
) -> FeedPreviewTile {
    let dims_entry = dims.get(src).copied();
    FeedPreviewTile {
        source_path: src.to_string(),
        // Every visual tile receives its final derived path after the manifest
        // shape is known. Grid never falls back to `source_path`.
        preview_path: None,
        width: dims_entry.map(|[w, _]| w),
        height: dims_entry.map(|[_, h]| h),
        // The plan does not know artifact geometry — the generator writes it.
        preview_width: None,
        preview_height: None,
        is_video,
        is_video_poster,
    }
}

fn dimensions_for_src(
    dims: &std::collections::HashMap<String, [u32; 2]>,
    src: Option<&str>,
    width: Option<u32>,
    height: Option<u32>,
) -> (Option<u32>, Option<u32>) {
    if let Some([w, h]) = src.and_then(|s| dims.get(s)).copied() {
        return (Some(w), Some(h));
    }
    (width, height)
}

/// Parse a single inline-media reference from one markdown line.
///
/// Recognizes both `![[name]]` / `![[name|alt]]` wikilinks and legacy
/// `![alt](url)` markdown. Returns the resolved reference in filesystem
/// form: wikilink names pass through verbatim (they always match disk);
/// markdown URLs get percent-decoded when local so consumers do not
/// need to know the underlying syntax or apply decoding themselves.
///
/// A YouTube video line is no medium of the text (МТ11.4): it gives nothing,
/// as it gives no entry of `media_urls`, so the two stay in step.
fn parse_inline_media_src(line: &str) -> Option<String> {
    let start = line.find("![")?;
    let after_excl = start + 2;
    if line[after_excl..].starts_with('[') {
        // Wikilink `![[name]]` or `![[name|alt]]`
        let name_start = after_excl + 1;
        let close_offset = line[name_start..].find("]]")?;
        let inner = &line[name_start..name_start + close_offset];
        let name = inner.split('|').next().unwrap_or(inner).trim();
        (!name.is_empty()).then(|| name.to_string())
    } else {
        // Standard `![alt](url "title")`, read the way every Markdown
        // reader of Mine reads it (SPEC_AUDIT_FIXES.md, В1.1).
        let image = mine_core::domain::markdown_link::inline_link_at(line, start)?;
        let source = markdown_image_source(&line[image.destination])?;
        let reference = InlineMediaReference {
            source,
            syntax: InlineMediaSyntax::MarkdownImage,
        };
        youtube_video_of_embed(&reference).is_none().then_some(reference.source)
    }
}

fn extract_social_preview_tiles(
    body: &str,
    dims: &std::collections::HashMap<String, [u32; 2]>,
    media_urls: Option<&str>,
) -> Vec<FeedPreviewTile> {
    // Scan the whole body, across every part. Two producers emit multi-part
    // social bodies: a Twitter thread clip (one part per tweet, joined by
    // `***`) and an element merge (one part per merged element, joined by `---`).
    // Both carry real media in later parts, so restricting to the first part
    // drops those tiles and their posters.
    //
    // A quoted post is not a part: the clipper blockquotes it inside the post
    // that quotes it. Its media are the cover only while that post has none of
    // its own, a remote one included (SPEC_CLIPPER.md, «Пост с цитатой как в
    // оригинале», rule 4). Body order puts a post's own media before its
    // quote, the order the `<slug>.jpg` micro-preview also reads.
    //
    // Closes one part: its own tiles, or its quote's when it has no media.
    fn close_part(
        tiles: &mut Vec<FeedPreviewTile>,
        own_tiles: &mut Vec<FeedPreviewTile>,
        quote_tiles: &mut Vec<FeedPreviewTile>,
        has_own_media: &mut bool,
    ) {
        tiles.append(if *has_own_media {
            own_tiles
        } else {
            quote_tiles
        });
        own_tiles.clear();
        quote_tiles.clear();
        *has_own_media = false;
    }

    let mut tiles = Vec::new();
    let mut own_tiles = Vec::new();
    let mut quote_tiles = Vec::new();
    let mut has_own_media = false;
    let mut next_is_video_poster = false;
    // Index into the UNFILTERED media_urls list. media_urls records every
    // inline reference in body order, including remote URLs stored verbatim,
    // so its positions line up 1:1 with the body media scan below. Using the
    // remote-filtered list here instead would compact away remote entries and
    // shift every following local tile onto the wrong source_path/poster.
    let all_media = media_urls
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .unwrap_or_default();
    let mut media_index = 0usize;

    for line in body.lines() {
        // A tweet-video marker never spans parts; reset it at each boundary so
        // it cannot bleed into the next merged element / tweet.
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "***" {
            close_part(
                &mut tiles,
                &mut own_tiles,
                &mut quote_tiles,
                &mut has_own_media,
            );
            next_is_video_poster = false;
            continue;
        }
        if trimmed == "<!-- tweet-video -->" {
            next_is_video_poster = true;
            continue;
        }
        let Some(src) = parse_inline_media_src(line) else {
            continue;
        };
        let in_quote = line.trim_start().starts_with('>');
        has_own_media |= !in_quote;
        // Prefer media_urls because it has already passed through the canonical
        // backend resolver; fall back to the raw body src only if the lists
        // somehow diverge in length.
        let resolved_src = all_media.get(media_index).cloned().unwrap_or(src);
        media_index += 1;
        if is_remote_media(&resolved_src) {
            // Remote media cannot render as a local preview tile. Skip it, but
            // media_index already advanced so later local tiles keep aligning
            // to their real media_urls entry. Consume any pending marker too.
            next_is_video_poster = false;
            continue;
        }
        let tile = media_tile(
            &resolved_src,
            dims,
            is_video_media(&resolved_src),
            next_is_video_poster,
        );
        if in_quote {
            quote_tiles.push(tile);
        } else {
            own_tiles.push(tile);
        }
        next_is_video_poster = false;
    }
    close_part(
        &mut tiles,
        &mut own_tiles,
        &mut quote_tiles,
        &mut has_own_media,
    );

    tiles
}

/// A post whose text holds no picture shows its primary media file, `primary`
/// (a link saved in the earlier form keeps the page's picture in `file`). Only body embeds used to count, so a
/// saved link showed as bare text (30.09.2026). A body with media keeps its
/// own plan; `thumbnail` stays reserved for the YouTube source poster.
fn own_media_when_body_has_none(
    element: &ElementFile,
    primary: Option<&str>,
    body_plan: FeedPreviewManifest,
    dims: &std::collections::HashMap<String, [u32; 2]>,
    width: Option<u32>,
    height: Option<u32>,
) -> FeedPreviewManifest {
    if body_plan.kind != FeedPreviewKind::Text {
        return body_plan;
    }
    let own = primary.filter(|source| is_image_media(source) || is_video_media(source));
    let Some(source) = own else {
        return body_plan;
    };
    let (preview_width, preview_height) = dimensions_for_src(dims, Some(source), width, height);
    let is_video = is_video_media(source);
    FeedPreviewManifest {
        kind: if is_video {
            FeedPreviewKind::VideoPoster
        } else {
            FeedPreviewKind::Image
        },
        primary_preview_path: Some(primary_preview_path(&element.slug)),
        width: preview_width,
        height: preview_height,
        preview_width: None,
        preview_height: None,
        tiles: vec![FeedPreviewTile {
            source_path: source.to_string(),
            preview_path: None,
            width: preview_width,
            height: preview_height,
            preview_width: None,
            preview_height: None,
            is_video,
            is_video_poster: is_video,
        }],
        overflow_count: 0,
    }
}

/// Whether `element`'s tiles come from every part of its body, its videos as
/// posters, in document order: a post (one part per tweet) and a merged element
/// (one part per element it was made of, SPEC_ELEMENT_MERGE.md, «Preview Tiles»).
/// A merged element takes the address of its first element, which is often no
/// post: planned by the address alone, its videos were dropped whenever any
/// part held a picture (10.11.2026).
fn plans_every_part(element: &ElementFile) -> bool {
    is_social_url(element.frontmatter.url.as_deref())
        || crate::domain::element::is_element_merge_source(element.frontmatter.source.as_deref())
}

/// The preview plan of `element`. `primary` is its primary media file as a
/// path from the space root (`primary_media::indexed_path`): a note in the
/// earlier form and the same note with the file embedded in its text get one
/// plan (SPEC_NOTE_BODY_CONTENT.md, МТ2.4).
fn serialize_feed_preview_manifest(
    element: &ElementFile,
    primary: Option<&str>,
    width: Option<u32>,
    height: Option<u32>,
    media_dimensions: Option<&str>,
    media_urls: Option<&str>,
) -> Option<String> {
    let dims = parse_media_dimensions_json(media_dimensions);
    let element_kind = derive_element_kind(element);

    // Body-driven planning, shared by articles and by media elements whose
    // pictures live in the body as embeds (decision 044: such an element shows as
    // the image alone, but its gallery manifest is built the same way).
    let plan_from_body = || {

            if plans_every_part(element) {
                let mut tiles = extract_social_preview_tiles(&element.body, &dims, media_urls);
                if tiles.is_empty() {
                    tiles = local_media_items(media_urls, |_| true)
                        .into_iter()
                        .map(|src| media_tile(&src, &dims, false, false))
                        .collect();
                }
                let overflow_count = tiles.len().saturating_sub(PREVIEW_TILE_LIMIT);
                let tiles = tiles
                    .into_iter()
                    .take(PREVIEW_TILE_LIMIT)
                    .collect::<Vec<_>>();

                match tiles.as_slice() {
                    // Nothing local in the body, but the element may still have a
                    // thumbnail — a poster kept for a video too large to store.
                    // Without this the element falls back to text and the post
                    // looks empty in the feed.
                    [] => match element
                        .frontmatter
                        .thumbnail
                        .as_deref()
                        .filter(|source| is_image_media(source))
                    {
                        Some(source) => {
                            let tile = media_tile(source, &dims, false, false);
                            FeedPreviewManifest {
                                kind: FeedPreviewKind::Image,
                                primary_preview_path: Some(primary_preview_path(&element.slug)),
                                width: tile.width,
                                height: tile.height,
                                preview_width: None,
                                preview_height: None,
                                tiles: vec![tile],
                                overflow_count: 0,
                            }
                        }
                        None => FeedPreviewManifest {
                            preview_width: None,
                            preview_height: None,
                            kind: FeedPreviewKind::Text,
                            primary_preview_path: None,
                            width: None,
                            height: None,
                            tiles,
                            overflow_count: 0,
                        },
                    },
                    [single] => FeedPreviewManifest {
                        preview_width: None,
                        preview_height: None,
                        kind: if single.is_video {
                            FeedPreviewKind::VideoPoster
                        } else {
                            FeedPreviewKind::Image
                        },
                        primary_preview_path: Some(primary_preview_path(&element.slug)),
                        width: single.width,
                        height: single.height,
                        tiles,
                        overflow_count,
                    },
                    _ => FeedPreviewManifest {
                        preview_width: None,
                        preview_height: None,
                        kind: FeedPreviewKind::Composite,
                        primary_preview_path: Some(primary_preview_path(&element.slug)),
                        width: Some(1),
                        height: Some(1),
                        tiles,
                        overflow_count,
                    },
                }
            } else {
                let image_tiles = local_media_items(media_urls, is_image_media)
                    .into_iter()
                    .map(|src| media_tile(&src, &dims, false, false))
                    .collect::<Vec<_>>();
                let overflow_count = image_tiles.len().saturating_sub(PREVIEW_TILE_LIMIT);
                let image_tiles = image_tiles
                    .into_iter()
                    .take(PREVIEW_TILE_LIMIT)
                    .collect::<Vec<_>>();

                if image_tiles.len() >= 2 {
                    FeedPreviewManifest {
                        kind: FeedPreviewKind::Composite,
                        primary_preview_path: Some(primary_preview_path(&element.slug)),
                        width: Some(1),
                        height: Some(1),
                        preview_width: None,
                        preview_height: None,
                        tiles: image_tiles,
                        overflow_count,
                    }
                } else if let Some(single) = image_tiles.first() {
                    FeedPreviewManifest {
                        kind: FeedPreviewKind::Image,
                        primary_preview_path: Some(primary_preview_path(&element.slug)),
                        width: single.width,
                        height: single.height,
                        preview_width: None,
                        preview_height: None,
                        tiles: image_tiles,
                        overflow_count: 0,
                    }
                } else if let Some(video_src) = local_media_items(media_urls, is_video_media)
                    .into_iter()
                    .next()
                {
                    // Carry the tile's dimensions up, exactly as the image arm
                    // above does: the feed derives an element's aspect ratio from
                    // the manifest, and a manifest without dimensions makes it
                    // fall back to 16/9 — cropping portrait video to landscape.
                    let tile = media_tile(&video_src, &dims, true, true);
                    FeedPreviewManifest {
                        kind: FeedPreviewKind::VideoPoster,
                        primary_preview_path: Some(primary_preview_path(&element.slug)),
                        width: tile.width,
                        height: tile.height,
                        preview_width: None,
                        preview_height: None,
                        tiles: vec![tile],
                        overflow_count: 0,
                    }
                } else if let Some(source) = element.frontmatter.url.as_deref()
                    .and_then(mine_core::domain::video_source::parse_youtube_source)
                    .and(element.frontmatter.thumbnail.as_deref())
                    .filter(|source| !is_remote_media(source) && is_image_media(source))
                {
                    // An external video poster remains an image. The source
                    // player belongs to Detail, never to feed autoplay.
                    let tile = media_tile(source, &dims, false, false);
                    FeedPreviewManifest {
                        kind: FeedPreviewKind::Image,
                        primary_preview_path: Some(primary_preview_path(&element.slug)),
                        width: tile.width,
                        height: tile.height,
                        preview_width: None,
                        preview_height: None,
                        tiles: vec![tile],
                        overflow_count: 0,
                    }
                } else {
                    FeedPreviewManifest {
                        kind: FeedPreviewKind::Text,
                        primary_preview_path: None,
                        width: None,
                        height: None,
                        preview_width: None,
                        preview_height: None,
                        tiles: Vec::new(),
                        overflow_count: 0,
                    }
                }
            }
        
    };

    let mut manifest = match element_kind {
        ElementKind::Media => {
            let visual_source = primary
                .filter(|source| is_image_media(source) || is_video_media(source))
                .or_else(|| {
                    element
                        .frontmatter
                        .thumbnail
                        .as_deref()
                        .filter(|source| is_image_media(source))
                });
            let (preview_width, preview_height) =
                dimensions_for_src(&dims, visual_source, width, height);

            if let Some(source) = visual_source {
                let is_video = is_video_media(source);
                FeedPreviewManifest {
                    kind: if is_video {
                        FeedPreviewKind::VideoPoster
                    } else {
                        FeedPreviewKind::Image
                    },
                    primary_preview_path: Some(primary_preview_path(&element.slug)),
                    width: preview_width,
                    height: preview_height,
                    preview_width: None,
                    preview_height: None,
                    tiles: vec![FeedPreviewTile {
                        preview_width: None,
                        preview_height: None,
                        source_path: source.to_string(),
                        preview_path: None,
                        width: preview_width,
                        height: preview_height,
                        is_video,
                        is_video_poster: is_video,
                    }],
                    overflow_count: 0,
                }
            } else if body_media_references(&element.body)
                .iter()
                .any(|reference| !reference.source.is_empty())
            {
                // A media element without a primary picture or video: its
                // pictures are body embeds, and the gallery manifest comes
                // from them.
                plan_from_body()
            } else {
                FeedPreviewManifest {
                    kind: FeedPreviewKind::Text,
                    primary_preview_path: None,
                    width: None,
                    height: None,
                    preview_width: None,
                    preview_height: None,
                    tiles: Vec::new(),
                    overflow_count: 0,
                }
            }
        }
        ElementKind::Channel => FeedPreviewManifest {
            kind: FeedPreviewKind::Text,
            primary_preview_path: None,
            width: None,
            height: None,
            preview_width: None,
            preview_height: None,
            tiles: Vec::new(),
            overflow_count: 0,
        },
        ElementKind::Link => {
            let visual_source = element
                .frontmatter
                .thumbnail
                .as_deref()
                .filter(|source| is_image_media(source));
            if let Some(source) = visual_source {
                let (preview_width, preview_height) =
                    dimensions_for_src(&dims, Some(source), width, height);
                FeedPreviewManifest {
                    kind: FeedPreviewKind::Image,
                    primary_preview_path: Some(primary_preview_path(&element.slug)),
                    width: preview_width,
                    height: preview_height,
                    preview_width: None,
                    preview_height: None,
                    tiles: vec![FeedPreviewTile {
                        source_path: source.to_string(),
                        preview_path: None,
                        width: preview_width,
                        height: preview_height,
                        preview_width: None,
                        preview_height: None,
                        is_video: false,
                        is_video_poster: false,
                    }],
                    overflow_count: 0,
                }
            } else {
                FeedPreviewManifest {
                    kind: FeedPreviewKind::Text,
                    primary_preview_path: None,
                    width: None,
                    height: None,
                    preview_width: None,
                    preview_height: None,
                    tiles: Vec::new(),
                    overflow_count: 0,
                }
            }
        }
        ElementKind::Article => {
            own_media_when_body_has_none(element, primary, plan_from_body(), &dims, width, height)
        }
    };

    for (index, tile) in manifest.tiles.iter_mut().enumerate() {
        tile.preview_path = Some(tile_preview_path(&element.slug, index));
    }

    serde_json::to_string(&manifest).ok()
}

/// The indexed fields an element's preview plan is made from, as the manifest
/// backfill reads them from a row.
struct IndexedPlanFields<'a> {
    slug: &'a str,
    frontmatter_type: FrontmatterType,
    url: Option<&'a str>,
    media_file: Option<&'a str>,
    media_file_origin: Option<PrimaryMediaOrigin>,
    thumbnail: Option<&'a str>,
    width: Option<u32>,
    height: Option<u32>,
    body: &'a str,
    media_dimensions: Option<&'a str>,
    media_urls: Option<&'a str>,
    /// A merged element is planned from every part (`plans_every_part`).
    source: Option<&'a str>,
}

fn serialize_feed_preview_manifest_from_index_row(row: &IndexedPlanFields<'_>) -> Option<String> {
    let element = ElementFile {
        slug: row.slug.to_string(),
        frontmatter: Frontmatter {
            frontmatter_type: row.frontmatter_type,
            title: None,
            description: None,
            url: row.url.map(str::to_string),
            file: primary_media::property_of_row(row.media_file, row.media_file_origin),
            thumbnail: row.thumbnail.map(str::to_string),
            video_covers: Vec::new(),
            tags: Vec::new(),
            related_notes: Vec::new(),
            source_media: None,
            saved_at: DateTime::new("1970-01-01T00:00:00Z").ok()?,
            source: row.source.map(str::to_string),
            width: row.width,
            height: row.height,
            author: None,
            position: None,
            color: None,
            icon: None,
        },
        body: row.body.to_string(),
    };

    // The row's `media_file` is the path of the primary media file whatever
    // names it; an element whose reading gives none has none.
    let primary = primary_media(&element).and(row.media_file);
    serialize_feed_preview_manifest(&element, primary, row.width, row.height, row.media_dimensions, row.media_urls)
}

fn parse_feed_preview_manifest(raw: Option<&str>) -> Option<FeedPreviewManifest> {
    raw.and_then(|value| serde_json::from_str::<FeedPreviewManifest>(value).ok())
}

/// The part of a preview manifest that names pictures: its kind, its primary
/// preview, each tile's source and derived picture, and the count past the
/// tiles. Geometry is left out: the generator measures it into the manifest
/// after the fact, so it changes with no change to what is drawn.
type PicturePlan = (
    FeedPreviewKind,
    Option<String>,
    Vec<(String, Option<String>, bool, bool)>,
    usize,
);

fn picture_plan(raw: Option<&str>) -> Option<PicturePlan> {
    parse_feed_preview_manifest(raw).map(|manifest| {
        (
            manifest.kind,
            manifest.primary_preview_path,
            manifest
                .tiles
                .into_iter()
                .map(|tile| (tile.source_path, tile.preview_path, tile.is_video, tile.is_video_poster))
                .collect(),
            manifest.overflow_count,
        )
    })
}

/// Whether the manifests `before` and `after` of one element draw it from
/// different pictures, so its derived previews have to be made again
/// (SPEC_EDITING.md, Л3.3 step 8). New words in an element with the same
/// pictures are no such change; a picture added, dropped, moved or renamed
/// is.
pub fn picture_plans_differ(before: Option<&str>, after: Option<&str>) -> bool {
    picture_plan(before) != picture_plan(after)
}

fn autoplay_container_for_source(src: &str) -> Option<FeedPlaybackContainer> {
    if is_remote_media(src) {
        return None;
    }
    match media_ext_lower(src).as_deref() {
        // m4v is a plain MP4 container and mov (QuickTime) plays natively in
        // WKWebView; both share the mp4-family playback path. Mapping them onto
        // the existing Mp4 container keeps the descriptor's JSON schema and the
        // frontend container whitelist unchanged — playback resolves the real
        // `source_path` extension, so no new container value is needed.
        Some("mp4" | "m4v" | "mov") => Some(FeedPlaybackContainer::Mp4),
        Some("webm") => Some(FeedPlaybackContainer::Webm),
        _ => None,
    }
}

fn local_media_file_size_bytes(vault_root: &Path, source_path: &str) -> Option<u64> {
    if is_remote_media(source_path) {
        return None;
    }
    let metadata = std::fs::metadata(vault_root.join(source_path)).ok()?;
    metadata.is_file().then_some(metadata.len())
}

fn feed_autoplay_dimensions_within_limits(
    width: Option<u32>,
    height: Option<u32>,
    longest_side_limit: u32,
    pixel_area_limit: u64,
) -> bool {
    if let Some(longest_side) = width.max(height) {
        if longest_side > longest_side_limit {
            return false;
        }
    }

    if let (Some(width), Some(height)) = (width, height) {
        if u64::from(width) * u64::from(height) > pixel_area_limit {
            return false;
        }
    }

    true
}

/// Autoplay profile for a feed video.
///
/// Takes [`SourceDimensions`] and nothing else on purpose: every budget here is
/// a statement about the original file. Preview dimensions are a different type
/// and cannot reach this function, so the mistake of relaxing all limits by
/// handing it a downscaled artifact is a compile error. See
/// `SPEC_ELEMENT_MEDIA_GEOMETRY.md`.
fn feed_autoplay_profile_for_source(
    vault_root: Option<&Path>,
    source_path: &str,
    source: Option<SourceDimensions>,
) -> Option<FeedPlaybackProfile> {
    let width = source.map(|dims| dims.width);
    let height = source.map(|dims| dims.height);
    // Hard pixel caps disqualify autoplay outright, but only when a dimension
    // is actually known: a missing width/height passes this check trivially.
    if !feed_autoplay_dimensions_within_limits(
        width,
        height,
        FEED_AUTOPLAY_HARD_MAX_LONGEST_SIDE_PX,
        FEED_AUTOPLAY_HARD_MAX_PIXEL_AREA,
    ) {
        return None;
    }

    // The standard profile buffers the whole source in an in-memory blob and
    // decodes it in the feed, so it is only safe when the frame size is fully
    // known AND within the standard pixel budget. A video whose dimensions we
    // could not extract (any non-MP4 container, or an MP4 with an unreadable
    // header) must never be decoded blind at standard cost — it could be 4K/8K
    // — so it falls through to the heavy profile (direct disk streaming with
    // bounded memory) instead.
    let standard_dimensions_ok = width.is_some()
        && height.is_some()
        && feed_autoplay_dimensions_within_limits(
            width,
            height,
            FEED_AUTOPLAY_STANDARD_MAX_LONGEST_SIDE_PX,
            FEED_AUTOPLAY_STANDARD_MAX_PIXEL_AREA,
        );

    match vault_root {
        Some(root) => {
            // Contents in iCloud: never autoplay. A <video src> materializes the
            // whole file, so scrolling past a clip would silently pull it down
            // in full — iCloud has no partial materialization, a one-byte read
            // fetches everything. The element shows its poster, which is local, and
            // the file is fetched only when the user asks for it.
            // See SPEC_CLOUD_STORAGE.md Х7.
            if crate::storage::cloud_files::is_content_offloaded(&root.join(source_path)) {
                return None;
            }
            // A missing (evicted) source cannot be played back, so drop the
            // descriptor.
            let bytes = local_media_file_size_bytes(root, source_path)?;
            // Files above the heavy byte ceiling are never autoplayed: on an
            // iCloud vault a `<video src>` to a dataless multi-gigabyte file
            // forces a full download just to scroll past it.
            if bytes > FEED_AUTOPLAY_HARD_MAX_SOURCE_BYTES {
                return None;
            }
            if bytes <= FEED_AUTOPLAY_STANDARD_MAX_SOURCE_BYTES && standard_dimensions_ok {
                Some(FeedPlaybackProfile::Standard)
            } else {
                Some(FeedPlaybackProfile::Heavy)
            }
        }
        None => {
            if standard_dimensions_ok {
                Some(FeedPlaybackProfile::Standard)
            } else {
                Some(FeedPlaybackProfile::Heavy)
            }
        }
    }
}

fn serialize_feed_playback(
    vault_root: Option<&Path>,
    element_kind: ElementKind,
    media_file: Option<&str>,
    width: Option<u32>,
    height: Option<u32>,
    preview_manifest: Option<&str>,
    thumb_format: Option<ThumbFormat>,
) -> Option<String> {
    thumb_format?;

    let manifest = parse_feed_preview_manifest(preview_manifest)?;
    let poster_preview_path = manifest.primary_preview_path?;

    let (source_path, playback_source) = match element_kind {
        ElementKind::Media => {
            let source_path = media_file?;
            let container = autoplay_container_for_source(source_path)?;
            let profile = feed_autoplay_profile_for_source(
                vault_root,
                source_path,
                SourceDimensions::from_parts(width, height),
            )?;
            let descriptor = FeedPlaybackDescriptor {
                kind: FeedPlaybackKind::SingleVideo,
                source_path: source_path.to_string(),
                poster_preview_path,
                width,
                height,
                container,
                profile,
            };
            return serde_json::to_string(&descriptor).ok();
        }
        ElementKind::Article => {
            if manifest.kind != FeedPreviewKind::VideoPoster
                || manifest.overflow_count != 0
                || manifest.tiles.len() != 1
            {
                return None;
            }

            let tile = manifest.tiles.first()?;
            if !tile.is_video {
                return None;
            }
            // Source dimensions, never the tile's preview dimensions: this
            // feeds the autoplay pixel budget.
            (
                tile.source_path.clone(),
                SourceDimensions::from_parts(tile.width, tile.height)
                    .or_else(|| SourceDimensions::from_parts(manifest.width, manifest.height)),
            )
        }
        ElementKind::Link | ElementKind::Channel => return None,
    };

    let container = autoplay_container_for_source(&source_path)?;
    let profile = feed_autoplay_profile_for_source(vault_root, &source_path, playback_source)?;
    let descriptor = FeedPlaybackDescriptor {
        kind: FeedPlaybackKind::SingleVideo,
        source_path,
        poster_preview_path,
        width: playback_source.map(|dims| dims.width),
        height: playback_source.map(|dims| dims.height),
        container,
        profile,
    };
    serde_json::to_string(&descriptor).ok()
}

fn read_thumb_metadata_from_disk(path: &Path) -> Option<(ThumbFormat, u64)> {
    use mine_core::domain::media_type::ImageType;

    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();

    let format = match crate::storage::files::image_type(path)? {
        ImageType::Jpeg => ThumbFormat::Jpeg,
        ImageType::Png => ThumbFormat::Png,
        _ => return None,
    };

    Some((format, mtime))
}

pub(crate) fn row_to_preview_element(
    row: &rusqlite::Row<'_>,
    slug_index: usize,
) -> rusqlite::Result<PreviewElement> {
    let thumb_format = row
        .get::<_, Option<String>>(slug_index + 1)?
        .as_deref()
        .and_then(ThumbFormat::from_db);
    let thumb_mtime = row
        .get::<_, Option<i64>>(slug_index + 2)?
        .unwrap_or(0)
        .max(0) as u64;
    let is_text = row
        .get::<_, Option<String>>(slug_index + 3)?
        .and_then(|json| serde_json::from_str::<FeedPreviewManifest>(&json).ok())
        .map(|manifest| manifest.kind == FeedPreviewKind::Text)
        // No manifest at all is a legacy row: the format is all that is left.
        .unwrap_or(thumb_format == Some(ThumbFormat::Png));

    Ok(PreviewElement {
        slug: row.get(slug_index)?,
        thumb_format,
        thumb_mtime,
        is_text,
    })
}

pub(crate) fn parse_frontmatter_type_row(
    row: &rusqlite::Row<'_>,
    index: usize,
) -> rusqlite::Result<FrontmatterType> {
    let raw: String = row.get(index)?;
    FrontmatterType::from_str(&raw).map_err(|_| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            format!("unknown frontmatter_type: {}", raw).into(),
        )
    })
}

pub(crate) fn parse_element_kind_row(
    row: &rusqlite::Row<'_>,
    index: usize,
) -> rusqlite::Result<ElementKind> {
    let raw: String = row.get(index)?;
    ElementKind::parse(&raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            format!("unknown element_kind: {}", raw).into(),
        )
    })
}

// ─── Public API ─────────────────────────────────────────────────────────────

/// Insert or update an element in the index. Returns the element's row id.
///
/// On conflict (same slug): updates all fields, replaces tags and note wikilinks.
/// FTS5 is updated automatically through triggers.
///
/// `vault_root` is used to resolve media filenames when extracting image
/// dimensions for the `media_dimensions` JSON column. Callers that don't
/// have a vault path context (tests, migration tools) can pass `None`,
/// in which case the dimensions column is left NULL and the frontend
/// falls back to a fixed aspect ratio.
pub fn upsert_element(conn: &Connection, element: &ElementFile, vault_root: Option<&Path>) -> Result<i64> {
    upsert_element_with_diagnostics(conn, element, vault_root, None, None)
}

pub fn upsert_element_with_diagnostics(
    conn: &Connection,
    element: &ElementFile,
    vault_root: Option<&Path>,
    origin: Option<&str>,
    index_warning: Option<&str>,
) -> Result<i64> {
    let vault = vault_root.map(|root| VaultLayout::new(root.to_path_buf()));
    let mut resolver = vault.as_ref().map(media_refs::MediaResolver::new);
    upsert_element_savepoint(conn, element, resolver.as_mut(), origin, index_warning)
}

/// Insert or update an element, resolving its media through `resolver`.
///
/// Same row as [`upsert_element_with_diagnostics`] with the resolver's vault
/// root. A pass that indexes many notes hands each of them the same resolver,
/// so the vault's file list is walked once per pass instead of once per
/// media reference of every note.
pub fn upsert_element_with_resolver(
    conn: &Connection,
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
    origin: Option<&str>,
    index_warning: Option<&str>,
) -> Result<i64> {
    upsert_element_savepoint(conn, element, Some(resolver), origin, index_warning)
}

/// The media of a note as an upsert writes it, read from the files of the
/// space before the write begins: the index is not held while they are read.
/// A pass reads them when it reads the note (`reconcile::prepare_source`).
#[derive(Debug, Clone)]
pub(crate) struct UpsertMedia {
    /// The primary media file as a path from the space root, and where the
    /// note names it (SPEC_NOTE_BODY_CONTENT.md, МТ2.3).
    primary: Option<(String, PrimaryMediaOrigin)>,
    first_image: Option<String>,
    media_urls: Option<String>,
    media_dimensions: Option<String>,
    /// The `video_covers` column (МТ11.5).
    video_covers: Option<String>,
}

impl UpsertMedia {
    pub(crate) fn read(element: &ElementFile, mut resolver: Option<&mut media_refs::MediaResolver<'_>>) -> Self {
        let primary = primary_media(element).map(|primary| {
            (
                primary_media::indexed_path(resolver.as_deref_mut(), &element.slug, &primary),
                primary.origin,
            )
        });
        let first_image = extract_first_image(element, resolver.as_deref_mut());
        let media_urls = extract_media_urls(element, resolver.as_deref_mut());
        let video_covers = primary_media::cover_files_json(&primary_media::cover_files(
            resolver.as_deref_mut(),
            element,
        ));
        let media_dimensions = resolver.and_then(|resolver| {
            build_media_dimensions_json(
                resolver,
                &element.slug,
                primary.as_ref().map(|(path, _)| path.as_str()),
                &element.body,
            )
        });
        Self {
            primary,
            first_image,
            media_urls,
            media_dimensions,
            video_covers,
        }
    }
}

/// Whether the note of a row is still in the form notes had before their
/// media stood in the text, the queue of the conversion
/// (SPEC_NOTE_BODY_CONTENT.md, МТ9.3). Only a note read as an element Mine
/// saved is in the queue (МТ9.4): one without properties, or with properties
/// that do not parse, is never converted.
fn is_legacy_format_row(element: &ElementFile, origin: Option<&str>) -> bool {
    !origin.is_some_and(is_implicit_article_origin)
        && mine_core::domain::note_format::is_legacy_note_format(element)
}

/// One upsert is one write that nests: a transaction of its own outside a
/// caller's transaction, a savepoint of the caller's inside one
/// (`db::in_write_scope`). It reads the row before it writes it, so on its
/// own it takes the write lock before that read (SPEC_STORAGE.md, «Прагмы»).
fn upsert_element_savepoint(
    conn: &Connection,
    element: &ElementFile,
    resolver: Option<&mut media_refs::MediaResolver<'_>>,
    origin: Option<&str>,
    index_warning: Option<&str>,
) -> Result<i64> {
    let vault_root = resolver.as_deref().map(|resolver| resolver.vault().root());
    let media = UpsertMedia::read(element, resolver);
    upsert_element_with_media(conn, element, vault_root, media, origin, index_warning)
}

/// Insert or update an element whose media were read already
/// ([`UpsertMedia::read`]), resolved against `vault_root`.
pub(crate) fn upsert_element_with_media(
    conn: &Connection,
    element: &ElementFile,
    vault_root: Option<&Path>,
    media: UpsertMedia,
    origin: Option<&str>,
    index_warning: Option<&str>,
) -> Result<i64> {
    db::in_write_scope(conn, "upsert_element", || {
        upsert_element_inner(conn, element, vault_root, media, origin, index_warning)
    })
}

fn upsert_element_inner(
    conn: &Connection,
    element: &ElementFile,
    vault_root: Option<&Path>,
    media: UpsertMedia,
    origin: Option<&str>,
    index_warning: Option<&str>,
) -> Result<i64> {
    let UpsertMedia {
        primary,
        first_image,
        media_urls,
        media_dimensions,
        video_covers,
    } = media;
    let (media_file, media_file_origin) = match primary {
        Some((path, origin)) => (Some(path), Some(origin)),
        None => (None, None),
    };
    let legacy_format = is_legacy_format_row(element, origin);
    let title_fields =
        derive_title_fields(&element.slug, element.frontmatter.title.as_deref(), &element.body);
    let element_kind = derive_element_kind(element);
    let preview_body = strip_first_markdown_h1(&element.body);

    // Width/height priority: (1) existing DB row if present, (2) frontmatter,
    // (3) extract from file as last resort. Reading dimensions from image
    // files is expensive on main thread (image crate 0.25 reads whole JPEG,
    // not just header), so we avoid re-reading on every full_scan. File
    // extraction runs only for elements that truly lack dimensions.
    let existing_row = conn
        .query_row(
            "SELECT width, height, thumb_format FROM elements WHERE slug = ?1",
            [&element.slug],
            |row| {
                let w: Option<i64> = row.get(0)?;
                let h: Option<i64> = row.get(1)?;
                let thumb_format = row
                    .get::<_, Option<String>>(2)?
                    .as_deref()
                    .and_then(ThumbFormat::from_db);
                Ok((w.zip(h).map(|(w, h)| (w as u32, h as u32)), thumb_format))
            },
        )
        .ok();

    let is_new_row = existing_row.is_none();
    let existing_dims = existing_row.as_ref().and_then(|(dims, _)| *dims);
    let existing_thumb_format = existing_row.and_then(|(_, thumb_format)| thumb_format);

    let (width, height) = if let Some((w, h)) = existing_dims {
        (Some(w), Some(h))
    } else if let (Some(w), Some(h)) = (element.frontmatter.width, element.frontmatter.height) {
        (Some(w), Some(h))
    } else {
        // Last resort: read from file. One-time cost per element, cached in DB.
        vault_root
            .and_then(|root| {
                let file_name = media_file.as_deref()?;
                let path = root.join(file_name);
                use crate::storage::media_dimensions::{
                    extract_image_dimensions, extract_video_dimensions,
                };
                let ext = path.extension()?.to_str()?.to_lowercase();
                if matches!(ext.as_str(), "mp4" | "m4v") {
                    extract_video_dimensions(&path)
                } else {
                    extract_image_dimensions(&path)
                }
            })
            .map(|(w, h)| (Some(w), Some(h)))
            .unwrap_or((None, None))
    };
    let preview_manifest = serialize_feed_preview_manifest(
        element,
        media_file.as_deref(),
        width,
        height,
        media_dimensions.as_deref(),
        media_urls.as_deref(),
    );
    let feed_playback = serialize_feed_playback(
        vault_root,
        element_kind,
        media_file.as_deref(),
        width,
        height,
        preview_manifest.as_deref(),
        existing_thumb_format,
    );
    let related_notes = serialize_related_notes(&element.frontmatter.related_notes);

    // Compute body hash at index time so watcher rename detection
    // (Phase 18.G) can match Remove+Create events without reading the
    // file off disk at event time.
    let body_hash = crate::domain::element::compute_body_hash(&element.body);
    let preview_text = build_preview_text(&preview_body, FEED_PREVIEW_TEXT_BUFFER_CHARS);

    conn.execute(
        "INSERT INTO elements (slug, frontmatter_type, element_kind, title, content_heading, display_title, fallback_label, description, url, media_file,
            thumbnail, saved_at, source, width, height, author, body, first_image,
            media_urls, media_dimensions, preview_manifest, feed_playback, related_notes, preview_text, preview_text_cap,
            body_hash, origin, index_warning, media_index_version, collection_index_version, graph_link_index_version, preview_schema_version,
            media_file_origin, video_covers, legacy_format)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32,
            ?33, ?34, ?35)
         ON CONFLICT(slug) DO UPDATE SET
            frontmatter_type = excluded.frontmatter_type,
            element_kind = excluded.element_kind,
            title = excluded.title,
            content_heading = excluded.content_heading,
            display_title = excluded.display_title,
            fallback_label = excluded.fallback_label,
            description = excluded.description,
            url = excluded.url,
            media_file = excluded.media_file,
            media_file_origin = excluded.media_file_origin,
            video_covers = excluded.video_covers,
            legacy_format = excluded.legacy_format,
            thumbnail = excluded.thumbnail,
            saved_at = excluded.saved_at,
            source = excluded.source,
            width = excluded.width,
            height = excluded.height,
            author = excluded.author,
            body = excluded.body,
            first_image = excluded.first_image,
            media_urls = excluded.media_urls,
            media_dimensions = excluded.media_dimensions,
            preview_manifest = CASE
                WHEN elements.body = excluded.body
                 AND elements.element_kind = excluded.element_kind
                 AND elements.media_file IS excluded.media_file
                 AND elements.thumbnail IS excluded.thumbnail
                 AND elements.url IS excluded.url
                 AND elements.title IS excluded.title
                 AND elements.description IS excluded.description
                 AND elements.author IS excluded.author
                 AND elements.media_dimensions IS excluded.media_dimensions
                 AND elements.width IS excluded.width
                 AND elements.height IS excluded.height
                 AND elements.media_urls IS excluded.media_urls
                 AND elements.preview_schema_version = excluded.preview_schema_version
                THEN COALESCE(elements.preview_manifest, excluded.preview_manifest)
                ELSE excluded.preview_manifest END,
            preview_state = 'stale',
            preview_source_stamp = elements.preview_source_stamp,
            preview_error_kind = NULL,
            feed_playback = excluded.feed_playback,
            related_notes = excluded.related_notes,
            preview_text = excluded.preview_text,
            preview_text_cap = excluded.preview_text_cap,
            body_hash = excluded.body_hash,
            origin = excluded.origin,
            index_warning = excluded.index_warning,
            media_index_version = excluded.media_index_version,
            collection_index_version = excluded.collection_index_version,
            graph_link_index_version = excluded.graph_link_index_version,
            preview_schema_version = excluded.preview_schema_version,
            indexed_at = datetime('now')",
        params![
            element.slug,
            element.frontmatter.frontmatter_type.as_str(),
            element_kind.as_str(),
            title_fields.legacy_title,
            title_fields.content_heading,
            title_fields.display_title,
            title_fields.fallback_label,
            element.frontmatter.description,
            element.frontmatter.url,
            media_file,
            element.frontmatter.thumbnail,
            // Older files hold UTC, newer ones local time; the column keeps
            // one form so ordering by it stays chronological.
            crate::util::saved_at_local(element.frontmatter.saved_at.as_str()),
            element.frontmatter.source,
            width.map(|w| w as i64),
            height.map(|h| h as i64),
            element.frontmatter.author,
            element.body,
            first_image,
            media_urls,
            media_dimensions,
            preview_manifest,
            feed_playback,
            related_notes,
            preview_text,
            FEED_PREVIEW_TEXT_BUFFER_CHARS as i64,
            body_hash,
            origin,
            index_warning,
            MEDIA_INDEX_VERSION,
            COLLECTION_INDEX_VERSION,
            db::GRAPH_LINK_INDEX_VERSION,
            PREVIEW_SCHEMA_VERSION,
            media_file_origin.map(|origin| origin.as_str()),
            video_covers,
            legacy_format,
        ],
    )
    .context("failed to upsert element")?;

    let element_id: i64 = conn
        .query_row(
            "SELECT id FROM elements WHERE slug = ?1",
            [&element.slug],
            |row| row.get(0),
        )
        .context("failed to get block id after upsert")?;

    // Replace tags: delete old, insert new.
    conn.execute("DELETE FROM element_tags WHERE element_id = ?1", [element_id])
        .context("failed to delete old tags")?;
    for tag in &element.frontmatter.tags {
        conn.execute(
            "INSERT INTO element_tags (element_id, tag) VALUES (?1, ?2)",
            params![element_id, tag],
        )
        .context("failed to insert tag")?;
    }

    // Replace plain note links and related-note provenance independently.
    // Inline media embeds stay in the media pipeline and never become graph
    // relations.
    conn.execute("DELETE FROM wikilinks WHERE source_id = ?1", [element_id])
        .context("failed to delete old wikilinks")?;
    conn.execute(
        "DELETE FROM related_note_links WHERE source_id = ?1",
        [element_id],
    )
    .context("failed to delete old related-note links")?;
    for link in extract_note_wikilinks(&element.body) {
        conn.execute(
            "INSERT OR IGNORE INTO wikilinks (source_id, target_slug) VALUES (?1, ?2)",
            params![element_id, link],
        )
        .context("failed to insert wikilink")?;
    }
    for note in &element.frontmatter.related_notes {
        conn.execute(
            "INSERT OR IGNORE INTO related_note_links (source_id, target_slug)
             VALUES (?1, ?2)",
            params![element_id, note],
        )
        .context("failed to insert related-note link")?;
    }

    // Element associations (SPEC_ELEMENT_ASSOCIATIONS.md): this row's keys, then
    // the elements extracted from it when its author changed or its name is
    // new and may now resolve their source links.
    let author_change = element_associations::write_row_keys(conn, element_id, element)?;
    if is_new_row || author_change.changed() {
        if let Some(name) = mine_core::links::note_name_key(&element.slug) {
            element_associations::refresh_inherited_authors(conn, &[name])?;
        }
    }

    Ok(element_id)
}

/// Remove an element from the index by slug. Returns true if an element was removed.
pub fn remove_element(conn: &Connection, slug: &str) -> Result<bool> {
    let name = element_associations::note_name_of(conn, slug)?;
    let count = conn
        .execute("DELETE FROM elements WHERE slug = ?1", [slug])
        .context("failed to delete element")?;
    // Elements extracted from it lose the author they took from it, or take the
    // one of a note their link names now.
    if count > 0 {
        if let Some(name) = name {
            element_associations::refresh_inherited_authors(conn, &[name])?;
        }
    }
    Ok(count > 0)
}

/// Sync thumbnail metadata columns from the on-disk thumb file.
/// Returns true when the row changed.
pub fn sync_thumb_metadata(
    conn: &Connection,
    slug: &str,
    thumb_path: &Path,
    vault_root: Option<&Path>,
) -> Result<bool> {
    let current = conn
        .query_row(
            "SELECT thumb_format, thumb_mtime FROM elements WHERE slug = ?1",
            [slug],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                ))
            },
        )
        .optional()?;
    let Some((current_format, current_mtime)) = current else {
        return Ok(false);
    };

    let next = read_thumb_metadata_from_disk(thumb_path);
    let next_format = next.map(|(format, _)| format.as_str().to_string());
    let next_mtime = next.map(|(_, mtime)| mtime as i64);

    if current_format == next_format && current_mtime == next_mtime {
        return Ok(false);
    }

    let feed_playback = conn
        .query_row(
            "SELECT element_kind, media_file, width, height, preview_manifest
             FROM elements WHERE slug = ?1",
            [slug],
            |row| {
                let element_kind = parse_element_kind_row(row, 0)?;
                Ok(serialize_feed_playback(
                    vault_root,
                    element_kind,
                    row.get::<_, Option<String>>(1)?.as_deref(),
                    row.get::<_, Option<i64>>(2)?.map(|v| v as u32),
                    row.get::<_, Option<i64>>(3)?.map(|v| v as u32),
                    row.get::<_, Option<String>>(4)?.as_deref(),
                    next.map(|(format, _)| format),
                ))
            },
        )
        .optional()?
        .flatten();

    conn.execute(
        "UPDATE elements
         SET thumb_format = ?2, thumb_mtime = ?3, feed_playback = ?4
         WHERE slug = ?1",
        params![slug, next_format, next_mtime, feed_playback],
    )?;
    restamp_primary_preview_dimensions(conn, slug, thumb_path)?;
    Ok(true)
}

/// Carry the size of a rewritten thumb into the manifest that paints it.
///
/// The thumb is the element's primary preview artifact (`primary_preview_path`
/// names the same file), and the element takes its shape from that artifact's
/// size (SPEC_ELEMENT_MEDIA_GEOMETRY.md). The sweep rewrites it in place, so
/// the size recorded for the file it replaced must not outlive it. Guarded
/// by the manifest it replaces: a writer that changed the plan meanwhile wins.
fn restamp_primary_preview_dimensions(conn: &Connection, slug: &str, thumb_path: &Path) -> Result<()> {
    let raw = conn
        .query_row(
            "SELECT preview_manifest FROM elements WHERE slug = ?1",
            [slug],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    let Some(mut manifest) = parse_feed_preview_manifest(raw.as_deref()) else {
        return Ok(());
    };
    if manifest.primary_preview_path.as_deref() != Some(primary_preview_path(slug).as_str()) {
        return Ok(());
    }
    // A thumb that is gone or unreadable leaves the size unknown, and the
    // preview pass measures again what it writes next.
    let measured = extract_preview_dimensions(thumb_path);
    let next = (measured.map(|d| d.width), measured.map(|d| d.height));
    if (manifest.preview_width, manifest.preview_height) == next {
        return Ok(());
    }
    (manifest.preview_width, manifest.preview_height) = next;
    let stamped = serde_json::to_string(&manifest)
        .context("failed to serialize preview manifest with the thumb's size")?;
    conn.execute(
        "UPDATE elements SET preview_manifest = ?3 WHERE slug = ?1 AND preview_manifest IS ?2",
        params![slug, raw, stamped],
    )?;
    Ok(())
}

/// Clear thumbnail metadata for an indexed element. Returns true when changed.
pub fn clear_thumb_metadata(conn: &Connection, slug: &str) -> Result<bool> {
    let changed = conn.execute(
        "UPDATE elements
         SET thumb_format = NULL, thumb_mtime = NULL, feed_playback = NULL
         WHERE slug = ?1
           AND (thumb_format IS NOT NULL OR thumb_mtime IS NOT NULL)",
        [slug],
    )?;
    Ok(changed > 0)
}

/// Backfill thumbnail metadata for legacy vaults that already have thumb files
/// on disk but predate the `thumb_format` / `thumb_mtime` columns.
/// Returns the number of rows updated.
pub fn backfill_missing_thumb_metadata(conn: &Connection, vault: &VaultLayout) -> Result<usize> {
    let mut stmt = conn.prepare(
        "SELECT slug
         FROM elements
         WHERE slug != ''
           AND element_kind != 'channel'
           AND (thumb_format IS NULL OR thumb_mtime IS NULL)",
    )?;

    let slugs = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;

    let mut updated = 0usize;
    for slug in slugs {
        if sync_thumb_metadata(conn, &slug, &vault.thumb_path(&slug), Some(vault.root()))? {
            updated += 1;
        }
    }

    Ok(updated)
}

/// Rebuild media-derived read-model columns after media resolution rules
/// change. Source Markdown stays untouched; only the SQLite cache is updated.
///
/// This is versioned because fields such as `media_urls` and
/// `preview_manifest` may be non-null but stale after a resolver migration,
/// and the type, kind and preview text after a change to the body parse.
/// No note is read: every row is derived again from its own columns, so a
/// note whose contents are in iCloud is derived like any other
/// (SPEC_NOTE_BODY_CONTENT.md, МТ8.2).
///
/// A row of the version before the media file came to be read from the text
/// keeps its preview and the state of that preview when the new reading draws
/// it from the same pictures (`picture_plans_differ`): nothing is made again
/// and the feed goes on showing it. A row whose pictures changed is marked
/// stale without a stamp, and the preview pass adopts the artifacts that are
/// on disk or makes the missing ones.
/// The dependencies the element's source stamp records follow the new parse in
/// the same savepoint, or an edit to a file only the new parse reads would go
/// unnoticed (`reconcile::rederive_source_dependencies`; Д1.5).
///
/// One backfill runs at a time in the process: a caller that comes while
/// another runs waits for it, then derives what is left, usually nothing.
/// The conversion of notes reads its queue after a backfill of its own
/// (`note_format::queue`), so it waits for the backfill of the opening
/// instead of reading rows that backfill has not reached yet.
///
/// # Errors
///
/// A read or write of the index fails, or a row holds a type or a source
/// stamp that does not parse; the element being derived keeps its previous
/// state.
pub fn backfill_media_index(conn: &Connection, vault: &VaultLayout) -> Result<usize> {
    static RUNNING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one_at_a_time = RUNNING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut stmt = conn.prepare(
        "SELECT slug, frontmatter_type, url, media_file, thumbnail, width, height, body, thumb_format, body_hash,
                media_index_version, origin, element_kind, media_urls, preview_manifest,
                media_file_origin, video_covers, source, preview_schema_version
         FROM elements
         WHERE slug != ''
           AND element_kind != 'channel'
           AND (media_index_version IS NULL OR media_index_version < ?1)",
    )?;

    let rows = stmt
        .query_map([MEDIA_INDEX_VERSION], |row| {
            Ok(MediaBackfillRow {
                slug: row.get(0)?,
                frontmatter_type: row.get(1)?,
                url: row.get(2)?,
                media_file: row.get(3)?,
                thumbnail: row.get(4)?,
                width: row.get(5)?,
                height: row.get(6)?,
                body: row.get(7)?,
                thumb_format: row.get(8)?,
                body_hash: row.get(9)?,
                indexed_version: row.get(10)?,
                origin: row.get(11)?,
                element_kind: row.get(12)?,
                media_urls: row.get(13)?,
                preview_manifest: row.get(14)?,
                media_file_origin: row.get(15)?,
                video_covers: row.get(16)?,
                source: row.get(17)?,
                preview_schema_version: row.get(18)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut resolver = media_refs::MediaResolver::new(vault);
    let mut updated = 0usize;

    for MediaBackfillRow {
        slug,
        frontmatter_type: raw_type,
        url,
        media_file,
        thumbnail,
        width,
        height,
        body,
        thumb_format: raw_thumb_format,
        body_hash,
        indexed_version,
        origin,
        element_kind: indexed_element_kind,
        media_urls: indexed_media_urls,
        preview_manifest: indexed_preview_manifest,
        media_file_origin,
        video_covers: indexed_video_covers,
        source,
        preview_schema_version: indexed_preview_schema_version,
    } in rows
    {
        let media_file_origin = media_file_origin.as_deref().and_then(PrimaryMediaOrigin::parse);
        let stored_type = FrontmatterType::from_str(&raw_type)
            .with_context(|| format!("unknown frontmatter_type in media index backfill: {raw_type}"))?;
        let width = width.map(|value| value as u32);
        let height = height.map(|value| value as u32);
        let mut element = ElementFile {
            slug: slug.clone(),
            frontmatter: Frontmatter {
                frontmatter_type: stored_type,
                title: None,
                description: None,
                url,
                file: primary_media::property_of_row(media_file.as_deref(), media_file_origin),
                thumbnail,
                video_covers: primary_media::parse_cover_files(indexed_video_covers.as_deref()),
                tags: Vec::new(),
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("1970-01-01T00:00:00Z")?,
                source,
                width,
                height,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body,
        };
        // A note read as an implicit article keeps that type, as
        // `parse_markdown_document` gives it; any other element's type follows
        // its body.
        if !origin.as_deref().is_some_and(is_implicit_article_origin) {
            element.frontmatter.frontmatter_type = derive_frontmatter_type(&element.frontmatter, &element.body);
        }
        let preview_text = build_preview_text(
            &strip_first_markdown_h1(&element.body),
            FEED_PREVIEW_TEXT_BUFFER_CHARS,
        );
        let media_sources = extract_media_sources_with_resolver(&element, &mut resolver);
        let first_image = media_sources.first().cloned();
        let media_urls = media_urls_from_sources(&media_sources);
        let primary = primary_media(&element).map(|primary| {
            (
                primary_media::indexed_path(Some(&mut resolver), &element.slug, &primary),
                primary.origin,
            )
        });
        let primary_path = primary.as_ref().map(|(path, _)| path.as_str());
        let video_covers = primary_media::cover_files_json(&primary_media::cover_files(
            Some(&mut resolver),
            &element,
        ));
        let legacy_format = is_legacy_format_row(&element, origin.as_deref());
        let media_dimensions = build_media_dimensions_json_from_sources(
            vault.root(),
            primary_path,
            &media_sources,
        );
        let preview_manifest = serialize_feed_preview_manifest(
            &element,
            primary_path,
            width,
            height,
            media_dimensions.as_deref(),
            media_urls.as_deref(),
        );
        let thumb_format = raw_thumb_format.as_deref().and_then(ThumbFormat::from_db);
        let feed_playback = serialize_feed_playback(
            Some(vault.root()),
            derive_element_kind(&element),
            primary_path,
            width,
            height,
            preview_manifest.as_deref(),
            thumb_format,
        );

        // Guard against a concurrent full_scan/watcher having reindexed this
        // file between the snapshot SELECT above and this UPDATE: if it did,
        // the row's body_hash no longer matches the snapshot, so skip it and
        // leave the fresh data (and its version stamp) in place. `IS` matches
        // NULL == NULL so legacy rows with no stored hash still backfill.
        let element_kind = derive_element_kind(&element);
        let indexed_version = indexed_version.unwrap_or(0);
        if indexed_version < HASH_IN_MEDIA_NAMES_VERSION && names_media_with_hash(&element) {
            discard_derived_previews(vault, &element.slug, preview_manifest.as_deref());
        }
        // A preview built from the previous reading of the body is not
        // adopted for another one: the preview pass builds it again. The
        // reading is the element's kind and its media; a manifest only gains
        // what the backfill measures anew.
        let reading_changed = indexed_element_kind.as_deref() != Some(element_kind.as_str())
            || indexed_media_urls != media_urls;
        if indexed_version < COMMONMARK_DESTINATIONS_VERSION && reading_changed {
            discard_derived_previews(vault, &element.slug, indexed_preview_manifest.as_deref());
            discard_derived_previews(vault, &element.slug, preview_manifest.as_deref());
        }
        // The preview of a row stays as it is when nothing it is made from
        // changed: the row is of the version just before this reading, of the
        // current preview recipe, of the same kind, and drawn from the same
        // pictures.
        let keeps_preview = indexed_version == PRIMARY_MEDIA_IN_TEXT_VERSION - 1
            && indexed_preview_schema_version == PREVIEW_SCHEMA_VERSION
            && indexed_element_kind.as_deref() == Some(element_kind.as_str())
            && !picture_plans_differ(indexed_preview_manifest.as_deref(), preview_manifest.as_deref());
        // The element and the dependencies its source stamp records move to the
        // new parse together, or neither does (Д1.5).
        conn.execute_batch("SAVEPOINT media_backfill_element")
            .context("begin media backfill savepoint")?;
        let result = (|| -> Result<usize> {
            let changed = conn.execute(
                "UPDATE elements
                 SET first_image = ?2,
                     media_urls = ?3,
                     media_dimensions = ?4,
                     preview_manifest = CASE WHEN ?18 THEN preview_manifest ELSE ?5 END,
                     preview_state = CASE WHEN ?18 THEN preview_state ELSE 'stale' END,
                     preview_source_stamp = CASE WHEN ?18 THEN preview_source_stamp ELSE NULL END,
                     preview_error_kind = CASE WHEN ?18 THEN preview_error_kind ELSE NULL END,
                     feed_playback = ?6,
                     media_index_version = ?7,
                     element_kind = ?9,
                     preview_schema_version = ?10,
                     frontmatter_type = ?11,
                     preview_text = ?12,
                     preview_text_cap = ?13,
                     media_file = ?14,
                     media_file_origin = ?15,
                     video_covers = ?16,
                     legacy_format = ?17
                 WHERE slug = ?1 AND body_hash IS ?8",
                params![
                    slug,
                    first_image,
                    media_urls,
                    media_dimensions,
                    preview_manifest,
                    feed_playback,
                    MEDIA_INDEX_VERSION,
                    body_hash,
                    element_kind.as_str(),
                    PREVIEW_SCHEMA_VERSION,
                    element.frontmatter.frontmatter_type.as_str(),
                    preview_text,
                    FEED_PREVIEW_TEXT_BUFFER_CHARS as i64,
                    primary_path,
                    primary.as_ref().map(|(_, origin)| origin.as_str()),
                    video_covers,
                    legacy_format,
                    keeps_preview,
                ],
            )?;
            if changed > 0 {
                crate::storage::reconcile::rederive_source_dependencies(
                    conn,
                    vault,
                    &element,
                    &mut resolver,
                )
                .with_context(|| format!("record the dependencies of {slug}"))?;
            }
            Ok(changed)
        })();
        match result {
            Ok(changed) => {
                conn.execute_batch("RELEASE SAVEPOINT media_backfill_element")
                    .context("release media backfill savepoint")?;
                updated += changed;
            }
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT media_backfill_element");
                let _ = conn.execute_batch("RELEASE SAVEPOINT media_backfill_element");
                return Err(error);
            }
        }
    }

    Ok(updated)
}

/// One row `backfill_media_index` derives again.
struct MediaBackfillRow {
    slug: String,
    frontmatter_type: String,
    url: Option<String>,
    media_file: Option<String>,
    thumbnail: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
    body: String,
    thumb_format: Option<String>,
    body_hash: Option<String>,
    indexed_version: Option<i64>,
    origin: Option<String>,
    element_kind: Option<String>,
    media_urls: Option<String>,
    preview_manifest: Option<String>,
    media_file_origin: Option<String>,
    video_covers: Option<String>,
    /// A merged element is planned from every part (`plans_every_part`).
    source: Option<String>,
    preview_schema_version: i64,
}

/// Whether a note indexed with this origin is read as an implicit article,
/// whatever its body holds: a note without front matter, or with front
/// matter that does not parse (`parse_markdown_document`).
fn is_implicit_article_origin(origin: &str) -> bool {
    origin == FOREIGN_MARKDOWN_ORIGIN || origin == MALFORMED_FRONTMATTER_ORIGIN
}

/// Whether the element names a media file with `#` in it: its own file or an
/// embed in the body.
fn names_media_with_hash(element: &ElementFile) -> bool {
    primary_media(element).is_some_and(|primary| primary.reference.contains('#'))
        || body_media_references(&element.body)
            .iter()
            .any(|reference| reference.source.contains('#'))
}

/// Remove an element's preview artifacts so the preview pass builds them again
/// instead of adopting what is on disk.
fn discard_derived_previews(vault: &VaultLayout, slug: &str, manifest: Option<&str>) {
    let _ = std::fs::remove_file(vault.thumb_path(slug));
    crate::storage::thumbnails::remove_thumb_levels(vault, slug);
    let tiles = manifest
        .and_then(|raw| serde_json::from_str::<FeedPreviewManifest>(raw).ok())
        .map_or(0, |manifest| manifest.tiles.len());
    for index in 0..tiles {
        let path = vault
            .thumbs_dir()
            .join(crate::storage::preview_plan::tile_preview_path(slug, index));
        let _ = std::fs::remove_file(path);
    }
}

/// Rebuild Mine collection memberships after collection parsing rules change.
///
/// Older indexes treated Obsidian's user-owned `tags` frontmatter as Mine
/// collection membership. The source of truth is now only `Mine Collections`,
/// so this reparses Markdown files once and replaces the `element_tags` read
/// model without touching user files.
pub fn backfill_collection_index(conn: &Connection, vault: &VaultLayout) -> Result<usize> {
    let mut stmt = conn.prepare(
        "SELECT slug
         FROM elements
         WHERE slug != ''
           AND element_kind != 'channel'
           AND (collection_index_version IS NULL OR collection_index_version < ?1)",
    )?;

    let slugs = stmt
        .query_map([COLLECTION_INDEX_VERSION], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let fallback_saved_at = DateTime::new("1970-01-01T00:00:00Z")?;
    let mut updated = 0usize;

    for slug in slugs {
        let path = vault.element_path(&slug);
        let content = match std::fs::read_to_string(&path) {
            Ok(content) => content,
            Err(err) => {
                log::warn!(
                    "collection index backfill: failed to read {}: {err:#}",
                    path.display()
                );
                continue;
            }
        };

        let parsed = parse_markdown_document(&slug, &content, fallback_saved_at.clone())
            .with_context(|| format!("failed to parse collection membership for {slug}"))?;

        let element_id: i64 = conn
            .query_row("SELECT id FROM elements WHERE slug = ?1", [&slug], |row| {
                row.get(0)
            })
            .with_context(|| format!("failed to get block id for {slug}"))?;

        conn.execute_batch("SAVEPOINT collection_index_backfill")
            .with_context(|| format!("failed to begin collection index savepoint for {slug}"))?;

        let result = (|| -> Result<()> {
            conn.execute("DELETE FROM element_tags WHERE element_id = ?1", [element_id])
                .with_context(|| format!("failed to clear collection tags for {slug}"))?;

            for tag in parsed.element.frontmatter.tags {
                conn.execute(
                    "INSERT INTO element_tags (element_id, tag) VALUES (?1, ?2)",
                    params![element_id, tag],
                )
                .with_context(|| format!("failed to insert collection tag for {slug}"))?;
            }

            conn.execute(
                "UPDATE elements SET collection_index_version = ?2 WHERE id = ?1",
                params![element_id, COLLECTION_INDEX_VERSION],
            )
            .with_context(|| format!("failed to mark collection index version for {slug}"))?;

            Ok(())
        })();

        if let Err(err) = result {
            let _ = conn.execute_batch("ROLLBACK TO SAVEPOINT collection_index_backfill");
            let _ = conn.execute_batch("RELEASE SAVEPOINT collection_index_backfill");
            return Err(err);
        }

        conn.execute_batch("RELEASE SAVEPOINT collection_index_backfill")
            .with_context(|| format!("failed to release collection index savepoint for {slug}"))?;
        updated += 1;
    }

    Ok(updated)
}

/// Backfill preview manifests for legacy rows that predate the
/// `preview_manifest` column but already have enough indexed content to derive
/// the current feed preview contract.
pub fn backfill_missing_preview_manifest(conn: &Connection) -> Result<usize> {
    let mut stmt = conn.prepare(
        "SELECT slug, frontmatter_type, url, media_file, thumbnail, width, height, body, media_dimensions, media_urls,
                preview_schema_version, preview_manifest, source, media_file_origin
         FROM elements
         WHERE slug != ''
           AND element_kind != 'channel'
           AND (preview_manifest IS NULL OR preview_schema_version != ?1)",
    )?;

    let rows = stmt
        .query_map([PREVIEW_SCHEMA_VERSION], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<i64>>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, i64>(10)?,
                row.get::<_, Option<String>>(11)?,
                row.get::<_, Option<String>>(12)?,
                row.get::<_, Option<String>>(13)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut updated = 0usize;
    for (
        slug,
        raw_type,
        url,
        media_file,
        thumbnail,
        width,
        height,
        body,
        media_dimensions,
        media_urls,
        previous_version,
        previous_manifest,
        source,
        media_file_origin,
    ) in rows
    {
        // Each recipe since version 2 changes the plan of a few elements only:
        // recipe 3 saved provider posters, recipe 4 merged elements
        // (`plans_every_part`). Every other element keeps its ready artifacts
        // and measured geometry instead of regenerating a vault.
        let provider_poster = url.as_deref()
            .and_then(mine_core::domain::video_source::parse_youtube_source)
            .is_some() && thumbnail.is_some();
        let merged_element = crate::domain::element::is_element_merge_source(source.as_deref());
        let replanned = (previous_version < 3 && provider_poster)
            || (previous_version < 4 && merged_element);
        if previous_version >= 2
            && parse_feed_preview_manifest(previous_manifest.as_deref()).is_some()
            && !replanned
        {
            updated += conn.execute(
                "UPDATE elements SET preview_schema_version = ?2 WHERE slug = ?1 AND preview_schema_version = ?3",
                params![slug, PREVIEW_SCHEMA_VERSION, previous_version],
            )?;
            continue;
        }
        let frontmatter_type = FrontmatterType::from_str(&raw_type).with_context(|| {
            format!("unknown frontmatter_type in preview manifest backfill: {raw_type}")
        })?;
        let Some(preview_manifest) = serialize_feed_preview_manifest_from_index_row(&IndexedPlanFields {
            slug: &slug,
            frontmatter_type,
            url: url.as_deref(),
            media_file: media_file.as_deref(),
            media_file_origin: media_file_origin.as_deref().and_then(PrimaryMediaOrigin::parse),
            thumbnail: thumbnail.as_deref(),
            width: width.map(|value| value as u32),
            height: height.map(|value| value as u32),
            body: &body,
            media_dimensions: media_dimensions.as_deref(),
            media_urls: media_urls.as_deref(),
            source: source.as_deref(),
        }) else {
            continue;
        };

        updated += conn.execute(
            "UPDATE elements
             SET preview_manifest = ?2,
                 preview_state = 'stale',
                 preview_source_stamp = NULL,
                 preview_error_kind = NULL,
                 preview_schema_version = ?3
             WHERE slug = ?1
               AND (preview_manifest IS NULL OR preview_schema_version != ?3)",
            params![slug, preview_manifest, PREVIEW_SCHEMA_VERSION],
        )?;
    }

    Ok(updated)
}

/// Reconcile feed playback descriptors against the current autoplay policy.
///
/// This restores missing descriptors for legacy rows and clears stale ones
/// when the current policy no longer allows autoplay for an element.
pub fn backfill_missing_feed_playback(conn: &Connection, vault: &VaultLayout) -> Result<usize> {
    let mut stmt = conn.prepare(
        "SELECT slug, element_kind, media_file, width, height, preview_manifest, thumb_format, feed_playback
         FROM elements
         WHERE slug != ''
           AND element_kind IN ('media', 'article')",
    )?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut updated = 0usize;
    for (
        slug,
        raw_element_kind,
        media_file,
        width,
        height,
        preview_manifest,
        raw_thumb_format,
        current_feed_playback,
    ) in rows
    {
        let element_kind = ElementKind::parse(&raw_element_kind).with_context(|| {
            format!("unknown element_kind in feed playback backfill: {raw_element_kind}")
        })?;
        let thumb_format = raw_thumb_format.as_deref().and_then(ThumbFormat::from_db);
        let next_feed_playback = serialize_feed_playback(
            Some(vault.root()),
            element_kind,
            media_file.as_deref(),
            width.map(|value| value as u32),
            height.map(|value| value as u32),
            preview_manifest.as_deref(),
            thumb_format,
        );

        if current_feed_playback == next_feed_playback {
            continue;
        }

        updated += conn.execute(
            "UPDATE elements
             SET feed_playback = ?2
             WHERE slug = ?1",
            params![slug, next_feed_playback],
        )?;
    }

    Ok(updated)
}

/// Backfill title + preview read-model fields introduced after older indexes
/// were created.
///
/// Re-parses source `.md` files when available so `legacy_title` can recover
/// from older index rows that had a synthetic fallback copied into `title`.
/// Falls back to the current SQLite snapshot when the file is missing or
/// unreadable.
pub fn backfill_missing_preview_text(conn: &Connection, vault: &VaultLayout) -> Result<usize> {
    let mut stmt = conn.prepare(
        "SELECT id, slug, title, body, content_heading, display_title, fallback_label
         FROM elements
         WHERE slug != ''
           AND (preview_text IS NULL
            OR preview_text_cap IS NULL
            OR preview_text_cap < ?1
            OR content_heading IS NULL
            OR display_title IS NULL
            OR fallback_label IS NULL)",
    )?;
    let rows = stmt
        .query_map([FEED_PREVIEW_TEXT_BUFFER_CHARS as i64], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let fallback_saved_at = DateTime::new("1970-01-01T00:00:00Z")?;
    let mut updated = 0usize;

    for (
        id,
        slug,
        stored_title,
        stored_body,
        stored_heading,
        stored_display_title,
        stored_fallback_label,
    ) in rows
    {
        if let Err(err) = validate_slug(&slug) {
            log::warn!(
                "preview text backfill: skipping element with invalid slug {:?}: {}",
                slug,
                err
            );
            continue;
        }

        let (legacy_title, body) = match std::fs::read_to_string(vault.element_path(&slug)) {
            Ok(content) => {
                match parse_markdown_document(&slug, &content, fallback_saved_at.clone()) {
                    Ok(parsed) => (parsed.element.frontmatter.title, parsed.element.body),
                    Err(_) => (stored_title.clone(), stored_body.clone()),
                }
            }
            Err(_) => (stored_title.clone(), stored_body.clone()),
        };
        let title_fields = derive_title_fields(&slug, legacy_title.as_deref(), &body);
        let preview_body = strip_first_markdown_h1(&body);
        let preview_text = build_preview_text(&preview_body, FEED_PREVIEW_TEXT_BUFFER_CHARS);

        if stored_title == title_fields.legacy_title
            && stored_heading == title_fields.content_heading
            && stored_display_title == title_fields.display_title
            && stored_fallback_label.as_deref() == Some(title_fields.fallback_label.as_str())
        {
            updated += conn.execute(
                "UPDATE elements
                 SET preview_text = ?1,
                     preview_text_cap = ?2
                 WHERE id = ?3",
                params![preview_text, FEED_PREVIEW_TEXT_BUFFER_CHARS as i64, id],
            )?;
            continue;
        }

        updated += conn.execute(
            "UPDATE elements
             SET preview_text = ?1,
                 preview_text_cap = ?2,
                 title = ?3,
                 content_heading = ?4,
                 display_title = ?5,
                 fallback_label = ?6
             WHERE id = ?7",
            params![
                preview_text,
                FEED_PREVIEW_TEXT_BUFFER_CHARS as i64,
                title_fields.legacy_title,
                title_fields.content_heading,
                title_fields.display_title,
                title_fields.fallback_label,
                id
            ],
        )?;
    }

    Ok(updated)
}

/// Check if a slug already exists in the index.
pub fn slug_exists(conn: &Connection, slug: &str) -> Result<bool> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM elements WHERE slug = ?1)",
            [slug],
            |row| row.get(0),
        )
        .context("failed to check slug existence")?;
    Ok(exists)
}

/// Escape SQL LIKE wildcards so they match as literal characters.
///
/// SQLite LIKE treats `%` as "any sequence" and `_` as "any single char".
/// A slug that itself contains `%`, `_`, or `\` would otherwise cause the
/// LIKE pattern to match far more than intended (e.g. a slug "50%" would
/// silently match every other slug in the table).
///
/// Paired with `ESCAPE '\'` in the SQL statement.
fn escape_like_pattern(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Given a raw slug, return a unique variant that does not collide with existing slugs.
/// Tries `raw_slug` first, then `raw_slug (2)`, `raw_slug (3)`, ..., up to `raw_slug (1000)`.
///
/// The parenthetical suffix matches the human-readable filename convention
/// established in Phase 18.C and the Obsidian duplicate-rename behavior.
/// Safe for slugs containing Unicode, spaces, parentheses, and any characters
/// allowed by filesystem naming. LIKE wildcards (`%`, `_`, `\`) in the slug
/// are escaped so they match literally.
pub fn resolve_unique_slug(conn: &Connection, raw_slug: &str) -> Result<String> {
    let escaped = escape_like_pattern(raw_slug);
    let pattern = format!("{escaped} (%)");
    let mut stmt = conn.prepare(
        "SELECT slug
         FROM elements
         WHERE slug = ?1 OR slug LIKE ?2 ESCAPE '\\'",
    )?;

    let rows = stmt.query_map(params![raw_slug, pattern], |row| row.get::<_, String>(0))?;

    let mut exact_exists = false;
    let mut used_suffixes = std::collections::HashSet::<u32>::new();
    for row in rows {
        let slug = row?;
        if slug == raw_slug {
            exact_exists = true;
            continue;
        }
        // Parse `<raw_slug> (N)` suffix — strip the literal " (" prefix
        // and the trailing ")", then parse N.
        let Some(tail) = slug
            .strip_prefix(raw_slug)
            .and_then(|rest| rest.strip_prefix(" ("))
            .and_then(|rest| rest.strip_suffix(')'))
        else {
            continue;
        };
        if let Ok(n) = tail.parse::<u32>() {
            used_suffixes.insert(n);
        }
    }

    if !exact_exists {
        return Ok(raw_slug.to_string());
    }

    for n in 2..=1000u32 {
        if !used_suffixes.contains(&n) {
            return Ok(format!("{} ({})", raw_slug, n));
        }
    }

    anyhow::bail!(
        "could not resolve slug conflict for '{}' after 1000 attempts",
        raw_slug
    );
}

/// Look up the stored body hash for a given slug.
///
/// Returns `None` if the slug does not exist or its `body_hash` column is
/// NULL (e.g. a pre-18.G row that has not been re-indexed yet). Used by
/// watcher rename detection to match a pending Remove against a later
/// Create with identical content.
pub fn lookup_body_hash(conn: &Connection, slug: &str) -> Result<Option<String>> {
    let hash: Option<String> = conn
        .query_row(
            "SELECT body_hash FROM elements WHERE slug = ?1",
            [slug],
            |row| row.get(0),
        )
        .optional()
        .context("failed to look up body_hash")?
        .flatten();
    Ok(hash)
}

/// Rename an element's slug in place, preserving its `id` and all relations
/// (tags, wikilinks, preview_manifest, feed_playback, cached metadata).
///
/// Returns `Ok(true)` if the rename was performed, `Ok(false)` if
/// `old_slug` does not exist. Returns an error if `new_slug` is already
/// taken by another element (caller should either finalize as two separate
/// elements or resolve conflict beforehand).
///
/// Contract: Phase 18.G watcher invokes this when a Remove+Create event
/// pair shares the same body_hash in the pending debounce window.
pub fn rename_slug(conn: &Connection, old_slug: &str, new_slug: &str) -> Result<bool> {
    if old_slug == new_slug {
        return Ok(false);
    }
    let existing: Option<i64> = conn
        .query_row("SELECT id FROM elements WHERE slug = ?1", [new_slug], |row| {
            row.get(0)
        })
        .optional()
        .context("failed to check target slug availability")?;
    if existing.is_some() {
        anyhow::bail!("rename target slug '{}' already exists in index", new_slug);
    }

    let old_name = element_associations::note_name_of(conn, old_slug)?;
    let affected = conn
        .execute(
            "UPDATE elements SET slug = ?1, indexed_at = datetime('now') WHERE slug = ?2",
            params![new_slug, old_slug],
        )
        .context("failed to update slug")?;
    if affected > 0 {
        // Source links name notes by path: the old name may stop resolving,
        // the new one may start.
        let new_name = element_associations::write_note_name(conn, new_slug)?;
        let names: Vec<String> = old_name.into_iter().chain(new_name).collect();
        element_associations::refresh_inherited_authors(conn, &names)?;
        // The plan names the element's pictures by its slug: it follows the
        // slug in the same write (SPEC_THUMBNAILS.md, П13).
        rekey_preview_paths(conn, new_slug)?;
    }
    Ok(affected > 0)
}

/// Whether `manifest` names every picture of the derived store by `slug`, as
/// the plan of the element `slug` does (`primary_preview_path`,
/// `tile_preview_path`).
pub(crate) fn preview_paths_are_of(manifest: &FeedPreviewManifest, slug: &str) -> bool {
    manifest
        .primary_preview_path
        .as_deref()
        .is_none_or(|path| path == primary_preview_path(slug))
        && manifest.tiles.iter().enumerate().all(|(index, tile)| {
            tile.preview_path
                .as_deref()
                .is_none_or(|path| path == tile_preview_path(slug, index))
        })
}

/// Make the row of the element `slug` name its pictures in the derived store
/// by `slug`: the plan (`preview_manifest`) and the poster of the video the
/// feed plays (`feed_playback`). Everything else of both values stays, the
/// measured sizes too: the pictures are the same files under another name.
///
/// Returns each path that changed with its path now, relative to the folder
/// of previews, so the caller can move the files. Empty when the row already
/// names its own pictures (SPEC_THUMBNAILS.md, П13).
pub(crate) fn rekey_preview_paths(conn: &Connection, slug: &str) -> Result<Vec<(String, String)>> {
    let row = conn
        .query_row(
            "SELECT preview_manifest, feed_playback FROM elements WHERE slug = ?1",
            [slug],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .optional()
        .context("failed to read the preview plan to carry to the slug")?;
    let Some((raw_manifest, raw_playback)) = row else {
        return Ok(Vec::new());
    };
    let Some(mut manifest) = parse_feed_preview_manifest(raw_manifest.as_deref()) else {
        return Ok(Vec::new());
    };
    if preview_paths_are_of(&manifest, slug) {
        return Ok(Vec::new());
    }
    let mut moved = Vec::new();
    let mut carry = |path: &mut Option<String>, now: String| {
        if let Some(old) = path.as_mut().filter(|old| **old != now) {
            moved.push((std::mem::replace(old, now.clone()), now));
        }
    };
    let old_primary = manifest.primary_preview_path.clone();
    carry(&mut manifest.primary_preview_path, primary_preview_path(slug));
    for (index, tile) in manifest.tiles.iter_mut().enumerate() {
        carry(&mut tile.preview_path, tile_preview_path(slug, index));
    }
    let manifest = serde_json::to_string(&manifest)
        .context("failed to serialize the preview plan carried to the slug")?;
    // The poster of the feed's video is the primary picture of the plan.
    let playback = raw_playback.as_deref().and_then(|raw| {
        let mut value = serde_json::from_str::<serde_json::Value>(raw).ok()?;
        let poster = value.get_mut("poster_preview_path")?;
        if poster.as_str() != old_primary.as_deref() {
            return None;
        }
        *poster = serde_json::Value::String(primary_preview_path(slug));
        Some(value.to_string())
    });
    conn.execute(
        "UPDATE elements
         SET preview_manifest = ?2, feed_playback = COALESCE(?3, feed_playback)
         WHERE slug = ?1 AND preview_manifest IS ?4",
        params![slug, manifest, playback, raw_manifest],
    )
    .context("failed to carry the preview plan to the slug")?;
    Ok(moved)
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod body_media_tests;

#[cfg(test)]
mod tests {
    /// The primary media file of a test element as its note names it: the
    /// tests of the plan resolve nothing.
    fn written_primary(element: &ElementFile) -> Option<String> {
        primary_media(element).map(|primary| primary.reference)
    }

    use super::*;
    use crate::domain::element::{normalize_local_markdown_url, Frontmatter};
    use crate::storage::db;

    fn test_conn() -> Connection {
        db::open_memory().unwrap()
    }

    /// A picture that uses its alpha channel is stored as a PNG thumbnail, and
    /// the sidebar used to mark it as text and invert it in dark mode. The
    /// preview manifest is what knows the difference.
    #[test]
    fn preview_rows_take_text_ness_from_the_manifest_not_the_format() {
        fn manifest_json(kind: FeedPreviewKind) -> String {
            serde_json::to_string(&FeedPreviewManifest {
                kind,
                primary_preview_path: None,
                width: None,
                height: None,
                preview_width: None,
                preview_height: None,
                tiles: Vec::new(),
                overflow_count: 0,
            })
            .unwrap()
        }

        let conn = test_conn();
        let element = make_element("transparent-shot", &[]);
        upsert_element(&conn, &element, None).unwrap();
        conn.execute(
            "UPDATE elements SET thumb_format = 'png', thumb_mtime = 1, preview_manifest = ?1
             WHERE slug = 'transparent-shot'",
            [manifest_json(FeedPreviewKind::Image)],
        )
        .unwrap();

        let previews = list_preview_elements(&conn).unwrap();
        let row = previews
            .iter()
            .find(|preview| preview.slug == "transparent-shot")
            .expect("the element is previewable");
        assert_eq!(row.thumb_format, Some(ThumbFormat::Png));
        assert!(!row.is_text, "a PNG picture is not a text placeholder");

        // A real text placeholder keeps its flag.
        conn.execute(
            "UPDATE elements SET preview_manifest = ?1 WHERE slug = 'transparent-shot'",
            [manifest_json(FeedPreviewKind::Text)],
        )
        .unwrap();
        let previews = list_preview_elements(&conn).unwrap();
        assert!(previews
            .iter()
            .any(|preview| preview.slug == "transparent-shot" && preview.is_text));
    }

    fn make_element(slug: &str, tags: &[&str]) -> ElementFile {
        make_element_full(slug, "image", None, "2026-01-15T12:00:00Z", tags, "")
    }

    fn make_element_full(
        slug: &str,
        frontmatter_type: &str,
        title: Option<&str>,
        saved_at: &str,
        tags: &[&str],
        body: &str,
    ) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::from_str(frontmatter_type).unwrap(),
                title: title.map(|t| t.to_string()),
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: tags.iter().map(|t| t.to_string()).collect(),
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new(saved_at).unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: body.to_string(),
        }
    }

    /// Collection pages in `channels` for `names`: a link is a membership only
    /// while its collection has a page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К9).
    fn collection_pages(conn: &Connection, names: &[&str]) {
        let created = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        for name in names {
            upsert_channel(conn, &Channel::new(name, created.clone()).unwrap()).unwrap();
        }
    }

    fn media_test_element(body: &str) -> ElementFile {
        make_element_full("note", "article", None, "2026-01-15T12:00:00Z", &[], body)
    }

    fn sync_test_jpeg_thumb(conn: &Connection, slug: &str) {
        let dir = tempfile::tempdir().unwrap();
        let thumb_path = dir.path().join(format!("{slug}.jpg"));
        std::fs::write(&thumb_path, [0xFF, 0xD8, 0xFF, 0x00]).unwrap();
        assert!(sync_thumb_metadata(conn, slug, &thumb_path, None).unwrap());
    }

    fn write_test_media(vault: &VaultLayout, name: &str, size_bytes: usize) {
        std::fs::write(vault.root().join(name), vec![0u8; size_bytes]).unwrap();
    }

    fn write_test_image(vault: &VaultLayout, name: &str, width: u32, height: u32) {
        let img = image::RgbImage::from_pixel(width, height, image::Rgb([120, 180, 200]));
        img.save(vault.root().join(name)).unwrap();
    }

    // ── upsert_element ─────────────────────────────────────────────────────

    /// SPEC_STORAGE.md, «Прагмы»: an upsert outside a transaction is a write
    /// of its own, and it waits for another writer of the index. It read the
    /// row first and was refused `database is locked` at its first write.
    #[test]
    fn an_upsert_of_its_own_waits_for_another_writer() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let conn = db::open_or_create(&path).unwrap();

        let outcome = db::busy_index::while_another_connection_writes(
            &conn,
            &path,
            db::busy_index::ANOTHER_WRITE,
            || upsert_element(&conn, &make_element("alpha", &["tag"]), None),
        );

        assert!(outcome.is_ok(), "{outcome:?}");
        assert!(get_element(&conn, "alpha").unwrap().is_some());
    }

    #[test]
    fn indexed_rows_carry_no_frontmatter_type_and_a_legacy_one_is_ignored() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("sunset", &[]), None).unwrap();

        let indexed = serde_json::to_value(get_element(&conn, "sunset").unwrap().unwrap()).unwrap();
        assert!(indexed.get("frontmatter_type").is_none());
        let light = list_elements_light(&conn).unwrap().remove(0);
        let mut row = serde_json::to_value(&light).unwrap();
        assert!(row.get("frontmatter_type").is_none());

        // A page that still sends the field hands the same element over.
        row["frontmatter_type"] = serde_json::json!("image");
        assert_eq!(serde_json::from_value::<LightElement>(row).unwrap(), light);
    }

    #[test]
    fn upsert_insert_new_element() {
        let conn = test_conn();
        collection_pages(&conn, &["photography"]);
        let element = make_element("sunset", &["photography"]);
        let id = upsert_element(&conn, &element, None).unwrap();
        assert!(id > 0);

        let got = get_element(&conn, "sunset").unwrap().unwrap();
        assert_eq!(got.slug, "sunset");
        assert_eq!(got.element_kind, derive_element_kind(&element));
        assert_eq!(got.tags, vec!["photography"]);
    }

    #[test]
    fn upsert_update_existing_element() {
        let conn = test_conn();
        collection_pages(&conn, &["old-tag", "new-tag"]);
        let element1 = make_element_full(
            "sunset",
            "image",
            Some("Old"),
            "2026-01-01T00:00:00Z",
            &["old-tag"],
            "",
        );
        upsert_element(&conn, &element1, None).unwrap();

        let element2 = make_element_full(
            "sunset",
            "link",
            Some("New"),
            "2026-02-01T00:00:00Z",
            &["new-tag"],
            "body",
        );
        upsert_element(&conn, &element2, None).unwrap();

        let got = get_element(&conn, "sunset").unwrap().unwrap();
        assert_eq!(got.to_domain_element().unwrap().frontmatter.frontmatter_type, FrontmatterType::Article);
        assert_eq!(got.title.as_deref(), Some("New"));
        assert_eq!(got.tags, vec!["new-tag"]);
        assert_eq!(got.body, "body");
    }

    #[test]
    fn upsert_replaces_tags() {
        let conn = test_conn();
        collection_pages(&conn, &["a", "b", "c", "x", "y"]);
        let element = make_element("test", &["a", "b", "c"]);
        upsert_element(&conn, &element, None).unwrap();

        let element2 = make_element("test", &["x", "y"]);
        upsert_element(&conn, &element2, None).unwrap();

        let got = get_element(&conn, "test").unwrap().unwrap();
        assert_eq!(got.tags, vec!["x", "y"]);
    }

    #[test]
    fn upsert_replaces_wikilinks() {
        let conn = test_conn();
        let element = make_element_full(
            "src",
            "article",
            None,
            "2026-01-01T00:00:00Z",
            &[],
            "See [[target-a]]",
        );
        upsert_element(&conn, &element, None).unwrap();

        let count1: i64 = conn
            .query_row("SELECT count(*) FROM wikilinks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count1, 1);

        let element2 = make_element_full(
            "src",
            "article",
            None,
            "2026-01-01T00:00:00Z",
            &[],
            "See [[target-b]] and [[target-c]]",
        );
        upsert_element(&conn, &element2, None).unwrap();

        let count2: i64 = conn
            .query_row("SELECT count(*) FROM wikilinks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count2, 2);
    }

    #[test]
    fn upsert_separates_media_embeds_from_note_link_and_related_provenance() {
        let conn = test_conn();
        let mut element = make_element_full(
            "extracted",
            "image",
            Some("Extracted"),
            "2026-01-01T00:00:00Z",
            &["inspiration"],
            "![[extracted #1.jpg|Preview]]\nSee [[Source Note#^block-id|Source]]",
        );
        element.frontmatter.related_notes = vec!["Source Article".to_string()];
        upsert_element(&conn, &element, None).unwrap();

        let raw_related_notes: Option<String> = conn
            .query_row(
                "SELECT related_notes FROM elements WHERE slug = ?1",
                ["extracted"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            parse_related_notes_json(raw_related_notes),
            vec!["Source Article".to_string()]
        );

        let got = get_element(&conn, "extracted").unwrap().unwrap();
        assert!(got.related_notes.is_empty());

        let wikilink_targets = conn
            .prepare(
                "SELECT target_slug FROM wikilinks
                 JOIN elements ON elements.id = wikilinks.source_id
                 WHERE elements.slug = ?1
                 ORDER BY target_slug",
            )
            .unwrap()
            .query_map(["extracted"], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(wikilink_targets, vec!["Source Note#^block-id|Source"]);
        let related_targets = conn
            .prepare(
                "SELECT target_slug FROM related_note_links
                 JOIN elements ON elements.id = related_note_links.source_id
                 WHERE elements.slug = ?1
                 ORDER BY target_slug",
            )
            .unwrap()
            .query_map(["extracted"], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(related_targets, vec!["Source Article"]);
    }

    // ── remove_element ─────────────────────────────────────────────────────

    #[test]
    fn remove_existing_element() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("test", &["tag"]), None).unwrap();
        assert!(remove_element(&conn, "test").unwrap());
        assert!(get_element(&conn, "test").unwrap().is_none());
    }

    #[test]
    fn remove_nonexistent_element() {
        let conn = test_conn();
        assert!(!remove_element(&conn, "nope").unwrap());
    }

    // ── get_element ────────────────────────────────────────────────────────

    #[test]
    fn get_element_not_found() {
        let conn = test_conn();
        assert!(get_element(&conn, "nope").unwrap().is_none());
    }

    #[test]
    fn get_element_with_all_fields() {
        let conn = test_conn();
        collection_pages(&conn, &["design", "web"]);
        let mut element = make_element_full(
            "full",
            "article",
            Some("Title"),
            "2026-03-15T10:00:00Z",
            &["design", "web"],
            "Body text",
        );
        element.frontmatter.description = Some("Desc".to_string());
        element.frontmatter.url = Some("https://example.com".to_string());
        element.frontmatter.file = Some("full.png".to_string());
        element.frontmatter.thumbnail = Some("thumb.jpg".to_string());
        element.frontmatter.source = Some("browser-extension".to_string());
        element.frontmatter.width = Some(1920);
        element.frontmatter.height = Some(1080);
        element.frontmatter.author = Some("Author".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let got = get_element(&conn, "full").unwrap().unwrap();
        assert_eq!(got.title.as_deref(), Some("Title"));
        assert_eq!(got.description.as_deref(), Some("Desc"));
        assert_eq!(got.url.as_deref(), Some("https://example.com"));
        assert_eq!(got.media_file.as_deref(), Some("full.png"));
        assert_eq!(got.thumbnail.as_deref(), Some("thumb.jpg"));
        assert_eq!(got.source.as_deref(), Some("browser-extension"));
        assert_eq!(got.width, Some(1920));
        assert_eq!(got.height, Some(1080));
        assert_eq!(got.author.as_deref(), Some("Author"));
        assert_eq!(got.body, "Body text");
        assert_eq!(got.tags, vec!["design", "web"]);
    }

    #[test]
    fn get_element_related_notes_are_bidirectional() {
        let conn = test_conn();

        let current = make_element_full(
            "current",
            "article",
            Some("Current"),
            "2026-01-01T00:00:00Z",
            &[],
            "See [[outgoing]] [[aliased|Shown]] [[current]] [[channel-home]]",
        );
        upsert_element(&conn, &current, None).unwrap();

        let outgoing = make_element_full(
            "outgoing",
            "article",
            Some("Outgoing"),
            "2026-01-04T00:00:00Z",
            &[],
            "",
        );
        upsert_element(&conn, &outgoing, None).unwrap();

        let aliased = make_element_full(
            "aliased",
            "article",
            Some("Aliased"),
            "2026-01-03T00:00:00Z",
            &[],
            "",
        );
        upsert_element(&conn, &aliased, None).unwrap();

        let mut extracted = make_element_full(
            "extracted",
            "image",
            Some("Extracted"),
            "2026-01-06T00:00:00Z",
            &[],
            "![[extracted.jpg]]",
        );
        extracted.frontmatter.related_notes = vec!["current#^source".to_string()];
        upsert_element(&conn, &extracted, None).unwrap();

        let incoming = make_element_full(
            "incoming",
            "article",
            Some("Incoming"),
            "2026-01-05T00:00:00Z",
            &[],
            "Backlink [[current#Heading]] and [[current|Alias]]",
        );
        upsert_element(&conn, &incoming, None).unwrap();

        let channel = make_element_full(
            "channel-home",
            "channel",
            Some("Channel"),
            "2026-01-07T00:00:00Z",
            &[],
            "[[current]]",
        );
        upsert_element(&conn, &channel, None).unwrap();

        let got = get_element(&conn, "current").unwrap().unwrap();
        assert_eq!(
            got.related_notes,
            vec![
                "extracted".to_string(),
                "incoming".to_string(),
                "outgoing".to_string(),
                "aliased".to_string(),
            ]
        );
    }

    #[test]
    fn get_element_related_notes_exclude_nonexistent_targets_and_channels() {
        let conn = test_conn();

        let mut current = make_element_full(
            "current",
            "article",
            Some("Current"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        current.frontmatter.related_notes = vec![
            "missing note".to_string(),
            "channel-home".to_string(),
            "existing note".to_string(),
        ];
        upsert_element(&conn, &current, None).unwrap();

        let existing = make_element_full(
            "existing note",
            "article",
            Some("Existing"),
            "2026-01-03T00:00:00Z",
            &[],
            "",
        );
        upsert_element(&conn, &existing, None).unwrap();

        let channel = make_element_full(
            "channel-home",
            "channel",
            Some("Channel"),
            "2026-01-04T00:00:00Z",
            &[],
            "",
        );
        upsert_element(&conn, &channel, None).unwrap();

        let got = get_element(&conn, "current").unwrap().unwrap();
        assert_eq!(got.related_notes, vec!["existing note".to_string()]);
    }

    // ── list_elements ──────────────────────────────────────────────────────

    #[test]
    fn list_elements_empty() {
        let conn = test_conn();
        let elements = list_elements(&conn).unwrap();
        assert!(elements.is_empty());
    }

    #[test]
    fn list_elements_ordered_by_saved_at() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full("old", "image", None, "2026-01-01T00:00:00Z", &[], ""),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full("new", "image", None, "2026-03-01T00:00:00Z", &[], ""),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full("mid", "image", None, "2026-02-01T00:00:00Z", &[], ""),
            None,
        )
        .unwrap();

        let elements = list_elements(&conn).unwrap();
        let slugs: Vec<&str> = elements.iter().map(|b| b.slug.as_str()).collect();
        assert_eq!(slugs, vec!["new", "mid", "old"]);
    }

    // ── list_elements_by_tag ───────────────────────────────────────────────

    #[test]
    fn list_by_tag_filters_correctly() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("a", &["design"]), None).unwrap();
        upsert_element(&conn, &make_element("b", &["design", "web"]), None).unwrap();
        upsert_element(&conn, &make_element("c", &["web"]), None).unwrap();

        let design = list_elements_by_tag(&conn, "design").unwrap();
        let slugs: Vec<&str> = design.iter().map(|b| b.slug.as_str()).collect();
        assert_eq!(slugs.len(), 2);
        assert!(slugs.contains(&"a"));
        assert!(slugs.contains(&"b"));
    }

    #[test]
    fn list_by_tag_empty_result() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("a", &["design"]), None).unwrap();
        let result = list_elements_by_tag(&conn, "nonexistent").unwrap();
        assert!(result.is_empty());
    }

    // ── get_all_tags ─────────────────────────────────────────────────────

    #[test]
    fn get_all_tags_with_counts() {
        let conn = test_conn();
        collection_pages(&conn, &["design", "web", "photo"]);
        upsert_element(&conn, &make_element("a", &["design", "web"]), None).unwrap();
        upsert_element(&conn, &make_element("b", &["design"]), None).unwrap();
        upsert_element(&conn, &make_element("c", &["photo"]), None).unwrap();

        let tags = get_all_tags(&conn).unwrap();
        assert_eq!(
            tags[0],
            TagCount {
                tag: "design".to_string(),
                count: 2
            }
        );
        assert_eq!(tags.len(), 3);
    }

    #[test]
    fn element_collections_pair_every_element_with_each_of_its_collections() {
        let conn = test_conn();
        collection_pages(&conn, &["design", "web"]);
        let a = upsert_element(&conn, &make_element("a", &["design", "web"]), None).unwrap();
        let b = upsert_element(&conn, &make_element("b", &["design"]), None).unwrap();
        upsert_element(&conn, &make_element("c", &[]), None).unwrap();

        let pairs = crate::storage::element_queries::list_element_collections(&conn).unwrap();

        assert_eq!(
            pairs,
            vec![(a, "design".to_string()), (a, "web".to_string()), (b, "design".to_string())]
        );
    }

    #[test]
    fn get_all_tags_empty() {
        let conn = test_conn();
        let tags = get_all_tags(&conn).unwrap();
        assert!(tags.is_empty());
    }

    /// What every read that shows or counts collections sees of one name.
    #[derive(Debug, PartialEq, Eq)]
    struct CollectionReadings {
        counted: bool,
        on_feed_row: bool,
        on_indexed_element: bool,
        on_listed_element: bool,
        in_hover_pairs: bool,
        feed_elements: usize,
        route_count: u64,
        tag_filter_hits: usize,
        search_route_hits: usize,
        previews: bool,
    }

    fn collection_readings(conn: &Connection, name: &str) -> CollectionReadings {
        use crate::storage::element_queries::list_element_collections;
        let named = |tags: &[String]| tags.iter().any(|tag| tag == name);
        let element = get_element(conn, "element").unwrap().unwrap();
        CollectionReadings {
            counted: get_all_tags(conn).unwrap().iter().any(|tag| tag.tag == name),
            on_feed_row: list_elements_light(conn)
                .unwrap()
                .iter()
                .any(|element| element.slug == "element" && named(&element.collections)),
            on_indexed_element: named(&element.tags),
            on_listed_element: list_elements(conn)
                .unwrap()
                .iter()
                .any(|element| element.slug == "element" && named(&element.tags)),
            in_hover_pairs: list_element_collections(conn)
                .unwrap()
                .iter()
                .any(|(id, tag)| *id == element.id && tag == name),
            feed_elements: list_grid_elements(conn, Some(name), 0, 10).unwrap().0.len(),
            route_count: crate::storage::vault_stats::count_current_collection_elements(
                conn,
                Some(name),
            )
            .unwrap(),
            tag_filter_hits: search_elements(
                conn,
                &crate::domain::search::parse_search_query(&format!("tag:{name}")),
            )
            .unwrap()
            .len(),
            search_route_hits: list_grid_elements_with_query(conn, Some(name), 0, 10, Some("Aristotle"))
                .unwrap()
                .0
                .len(),
            previews: list_preview_elements_by_tag(conn).unwrap().contains_key(name),
        }
    }

    /// К3 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): the page deleted outside
    /// Mine hides the collection; its file returned (from the Trash, a
    /// backup, a sync) brings the collection back with every element. The
    /// elements' files are never written.
    #[test]
    fn a_page_deleted_and_returned_outside_mine_hides_and_restores_the_collection() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let page = "---\ntype: channel\nposition: 0\nsaved_at: 2026-01-01T00:00:00Z\n---\n";
        let element = "---\nsaved_at: 2026-01-01T00:00:00Z\nMine Collections:\n  - \"[[Design]]\"\n---\nBody";
        std::fs::write(vault.element_path("Design"), page).unwrap();
        std::fs::write(vault.element_path("Element"), element).unwrap();
        let conn = crate::storage::db::open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        let seen = |conn: &Connection| {
            (
                get_element(conn, "Element").unwrap().unwrap().tags,
                get_all_tags(conn).unwrap().into_iter().map(|t| t.tag).collect::<Vec<_>>(),
                list_channels(conn).unwrap().into_iter().map(|c| c.tag).collect::<Vec<_>>(),
            )
        };
        let member = (vec!["Design".to_string()], vec!["Design".to_string()], vec!["Design".to_string()]);
        assert_eq!(seen(&conn), member);

        std::fs::remove_file(vault.element_path("Design")).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert_eq!(seen(&conn), (Vec::new(), Vec::new(), Vec::new()));
        assert_eq!(std::fs::read_to_string(vault.element_path("Element")).unwrap(), element);

        std::fs::write(vault.element_path("Design"), page).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert_eq!(seen(&conn), member);
        assert_eq!(std::fs::read_to_string(vault.element_path("Element")).unwrap(), element);
    }

    /// К4 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): two pages with one file name
    /// are collections by their paths, so a bare `[[Name]]` matches neither
    /// and is no membership; a link by path is.
    #[test]
    fn a_bare_link_to_a_name_two_pages_share_is_no_membership() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        for folder in ["A", "B"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
            std::fs::write(
                vault.element_path(&format!("{folder}/Design")),
                "---\ntype: channel\nsaved_at: 2026-01-01T00:00:00Z\n---\n",
            )
            .unwrap();
        }
        std::fs::write(
            vault.element_path("Element"),
            "---\nsaved_at: 2026-01-01T00:00:00Z\nMine Collections:\n  - \"[[Design]]\"\n  - \"[[A/Design]]\"\n---\nBody",
        )
        .unwrap();
        let conn = crate::storage::db::open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let pages: Vec<String> = list_channels(&conn).unwrap().into_iter().map(|c| c.tag).collect();
        assert_eq!(pages, vec!["A/Design", "B/Design"]);
        assert_eq!(get_element(&conn, "Element").unwrap().unwrap().tags, vec!["A/Design"]);
        let counted: Vec<String> = get_all_tags(&conn).unwrap().into_iter().map(|t| t.tag).collect();
        assert_eq!(counted, vec!["A/Design"]);
    }

    /// К3 and К9 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): `element_tags` mirrors
    /// every link of the file, membership is that row paired with a page in
    /// `channels`. A link whose name has no page is shown and counted nowhere;
    /// the page appearing makes the element a member without touching the element's
    /// row, and the page going hides it again.
    #[test]
    fn a_link_without_a_collection_page_is_a_membership_only_while_the_page_exists() {
        let conn = test_conn();
        let created = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        upsert_channel(&conn, &Channel::new("Design", created.clone()).unwrap()).unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "element",
                "article",
                None,
                "2026-02-01T00:00:00Z",
                &["Design", "Pageless"],
                "Aristotle notes",
            ),
            None,
        )
        .unwrap();
        sync_test_jpeg_thumb(&conn, "element");
        let mirror = |conn: &Connection| -> Vec<String> {
            let mut stmt = conn
                .prepare("SELECT tag FROM element_tags ORDER BY tag")
                .unwrap();
            stmt.query_map([], |row| row.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        };
        let links = vec!["Design".to_string(), "Pageless".to_string()];
        let member = CollectionReadings {
            counted: true,
            on_feed_row: true,
            on_indexed_element: true,
            on_listed_element: true,
            in_hover_pairs: true,
            feed_elements: 1,
            route_count: 1,
            tag_filter_hits: 1,
            search_route_hits: 1,
            previews: true,
        };
        let nowhere = CollectionReadings {
            counted: false,
            on_feed_row: false,
            on_indexed_element: false,
            on_listed_element: false,
            in_hover_pairs: false,
            feed_elements: 0,
            route_count: 0,
            tag_filter_hits: 0,
            search_route_hits: 0,
            previews: false,
        };

        assert_eq!(collection_readings(&conn, "Design"), member);
        assert_eq!(collection_readings(&conn, "Pageless"), nowhere);
        // The file's link stays mirrored: the rename and deletion of a
        // collection still find every file that names it.
        assert_eq!(list_elements_by_tag(&conn, "Pageless").unwrap().len(), 1);

        // The page appears (created, restored, synced): the element is a member.
        upsert_channel(&conn, &Channel::new("Pageless", created).unwrap()).unwrap();
        assert_eq!(collection_readings(&conn, "Pageless"), member);
        assert_eq!(mirror(&conn), links);

        // The page goes: the collection is hidden again, the link stays.
        assert!(remove_channel(&conn, "Pageless").unwrap());
        assert_eq!(collection_readings(&conn, "Pageless"), nowhere);
        assert_eq!(collection_readings(&conn, "Design"), member);
        assert_eq!(mirror(&conn), links);
    }

    /// К4 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): `[[Collections/Collection]]`
    /// names the page at that path, as Obsidian opens it, so the element is a
    /// member of that page's collection in every read, under the page's name.
    /// An element naming the page both ways is one membership. The link stays in
    /// `element_tags` as the file has it.
    #[test]
    fn a_link_by_the_page_path_is_a_membership_under_the_page_name() {
        let created = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        let member = CollectionReadings {
            counted: true,
            on_feed_row: true,
            on_indexed_element: true,
            on_listed_element: true,
            in_hover_pairs: true,
            feed_elements: 1,
            route_count: 1,
            tag_filter_hits: 1,
            search_route_hits: 1,
            previews: true,
        };
        for links in [
            &["Collections/Collection"][..],
            &["Collection", "Collections/Collection"][..],
        ] {
            let conn = test_conn();
            upsert_channel_with_source(
                &conn,
                &Channel::new("Collection", created.clone()).unwrap(),
                Some("Collections/Collection"),
            )
            .unwrap();
            upsert_element(
                &conn,
                &make_element_full("element", "article", None, "2026-02-01T00:00:00Z", links, "Aristotle notes"),
                None,
            )
            .unwrap();
            sync_test_jpeg_thumb(&conn, "element");

            assert_eq!(collection_readings(&conn, "Collection"), member, "{links:?}");
            assert!(!collection_readings(&conn, "Collections/Collection").counted);
            let element = get_element(&conn, "element").unwrap().unwrap();
            assert_eq!(element.tags, vec!["Collection"], "{links:?}");
            let light = list_elements_light(&conn).unwrap();
            assert_eq!(light[0].collections, vec!["Collection"], "{links:?}");
            assert_eq!(
                get_all_tags(&conn).unwrap(),
                vec![TagCount { tag: "Collection".into(), count: 1 }]
            );
            assert_eq!(
                crate::storage::element_queries::list_element_collections(&conn).unwrap(),
                vec![(element.id, "Collection".to_string())]
            );
            assert_eq!(list_preview_elements_by_tag(&conn).unwrap()["Collection"].len(), 1);
            assert_eq!(list_elements_by_tag(&conn, "Collections/Collection").unwrap().len(), 1);
        }
    }

    // ── search_elements ────────────────────────────────────────────────────

    #[test]
    fn search_empty_returns_all() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("a", &[]), None).unwrap();
        upsert_element(&conn, &make_element("b", &[]), None).unwrap();

        let query = SearchQuery {
            text: String::new(),
            filters: vec![],
        };
        let results = search_elements(&conn, &query).unwrap();
        assert_eq!(results.len(), 2);
    }

    #[test]
    fn search_by_text() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "sunset",
                "image",
                Some("Sunset in Tokyo"),
                "2026-01-01T00:00:00Z",
                &[],
                "",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "coffee",
                "image",
                Some("Morning Coffee"),
                "2026-01-02T00:00:00Z",
                &[],
                "",
            ),
            None,
        )
        .unwrap();

        let query = SearchQuery {
            text: "sunset".to_string(),
            filters: vec![],
        };
        let results = search_elements(&conn, &query).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].slug, "sunset");
    }

    #[test]
    fn search_by_type_filter_uses_derived_element_kind() {
        let conn = test_conn();
        upsert_element(
            &conn,
            // Decision 044: kind comes from content, so the media fixture needs
            // real media — a bare embed — rather than a `type: image` claim.
            &make_element_full("img", "image", None, "2026-01-01T00:00:00Z", &[], "![[img.jpg]]"),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full("art", "image", None, "2026-01-01T00:00:00Z", &[], "body"),
            None,
        )
        .unwrap();

        let query = SearchQuery {
            text: String::new(),
            filters: vec![SearchFilter::Type(ElementKind::Article)],
        };
        let results = search_elements(&conn, &query).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].slug, "art");
    }

    #[test]
    fn search_by_tag_filter() {
        let conn = test_conn();
        collection_pages(&conn, &["design", "web"]);
        upsert_element(&conn, &make_element("a", &["design"]), None).unwrap();
        upsert_element(&conn, &make_element("b", &["web"]), None).unwrap();

        let query = SearchQuery {
            text: String::new(),
            filters: vec![SearchFilter::Tag("design".to_string())],
        };
        let results = search_elements(&conn, &query).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].slug, "a");
    }

    #[test]
    fn search_combined_text_and_filters() {
        let conn = test_conn();
        collection_pages(&conn, &["photo"]);
        upsert_element(
            &conn,
            &make_element_full(
                "match",
                "image",
                Some("Beautiful sunset"),
                "2026-01-01T00:00:00Z",
                &["photo"],
                "",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "no-tag",
                "image",
                Some("Another sunset"),
                "2026-01-01T00:00:00Z",
                &[],
                "",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "no-text",
                "image",
                Some("Morning coffee"),
                "2026-01-01T00:00:00Z",
                &["photo"],
                "",
            ),
            None,
        )
        .unwrap();

        let query = SearchQuery {
            text: "sunset".to_string(),
            filters: vec![SearchFilter::Tag("photo".to_string())],
        };
        let results = search_elements(&conn, &query).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].slug, "match");
    }

    #[test]
    fn search_multiple_tag_filters_is_and() {
        let conn = test_conn();
        collection_pages(&conn, &["design", "web"]);
        upsert_element(&conn, &make_element("both", &["design", "web"]), None).unwrap();
        upsert_element(&conn, &make_element("one", &["design"]), None).unwrap();

        let query = SearchQuery {
            text: String::new(),
            filters: vec![
                SearchFilter::Tag("design".to_string()),
                SearchFilter::Tag("web".to_string()),
            ],
        };
        let results = search_elements(&conn, &query).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].slug, "both");
    }

    // ── list_elements_light ─────────────────────────────────────────────────

    #[test]
    fn list_elements_light_truncates_body() {
        let conn = test_conn();
        let long_body = "x".repeat(1000);
        upsert_element(
            &conn,
            &make_element_full(
                "article",
                "article",
                Some("Test"),
                "2026-01-01T00:00:00Z",
                &[],
                &long_body,
            ),
            None,
        )
        .unwrap();

        let light = list_elements_light(&conn).unwrap();
        assert_eq!(light.len(), 1);
        assert!(light[0].body.len() <= LIGHT_ELEMENT_BODY_PREVIEW_CHARS as usize);
    }

    #[test]
    fn list_grid_elements_returns_indexed_preview_text() {
        let conn = test_conn();
        let body = "## Мои задачи\n\n- [ ] Создать **plan.md** проекта — формализовать все договорённости и роудмап в одном документе\n- [ ] Dogfood всех сценариев: пройти полный путь игрока, разработчика, фандера и спекулянта на платформе";
        upsert_element(
            &conn,
            &make_element_full(
                "Gaming Platform/Встречи/12.04.2026 Встреча с Владом",
                "article",
                None,
                "2026-01-01T00:00:00Z",
                &[],
                body,
            ),
            None,
        )
        .unwrap();

        let (elements, has_more) = list_grid_elements(&conn, None, 0, 20).unwrap();
        assert!(!has_more);
        assert_eq!(elements.len(), 1);
        let preview = elements[0].preview_text.as_deref().unwrap();
        assert!(preview.starts_with("Мои задачи Создать plan.md проекта"));
        assert!(!preview.contains("[ ]"));
        assert!(!preview.contains("**"));

        let preview_text_cap: Option<i64> = conn
            .query_row(
                "SELECT preview_text_cap FROM elements WHERE slug = ?1",
                ["Gaming Platform/Встречи/12.04.2026 Встреча с Владом"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            preview_text_cap,
            Some(FEED_PREVIEW_TEXT_BUFFER_CHARS as i64)
        );
    }

    #[test]
    fn the_feed_reads_newest_or_oldest_first_and_pages_without_gaps() {
        // SPEC_FEED_DISPLAY.md, Д6 and Д8: equal dates by name in both orders,
        // so a page boundary never repeats or skips an element.
        use crate::storage::element_queries::{list_grid_elements_in_order, FeedOrder, FeedPageToken};
        let conn = test_conn();
        for (slug, saved_at) in [
            ("first", "2026-01-01T00:00:00Z"),
            ("second", "2026-02-01T00:00:00Z"),
            ("same-b", "2026-03-01T00:00:00Z"),
            ("same-a", "2026-03-01T00:00:00Z"),
        ] {
            upsert_element(&conn, &make_element_full(slug, "article", None, saved_at, &[], "text"), None)
                .unwrap();
        }
        // A page starts after the place of the last element of the one before.
        let page = |order: FeedOrder, after: Option<&crate::storage::index::LightElement>, limit: usize| {
            let after = after.map(FeedPageToken::of);
            list_grid_elements_in_order(
                &conn,
                &crate::domain::windows::TabLocation::Everything,
                after.as_ref(),
                limit,
                order,
            )
            .unwrap()
        };
        let slugs = |elements: &[crate::storage::index::LightElement]| {
            elements.iter().map(|element| element.slug.clone()).collect::<Vec<_>>()
        };

        assert_eq!(slugs(&page(FeedOrder::Newest, None, 10).0), ["same-a", "same-b", "second", "first"]);
        assert_eq!(slugs(&page(FeedOrder::Oldest, None, 10).0), ["first", "second", "same-a", "same-b"]);
        let (oldest, has_more) = page(FeedOrder::Oldest, None, 2);
        assert_eq!((slugs(&oldest), has_more), (vec!["first".to_string(), "second".to_string()], true));
        let (rest, has_more) = page(FeedOrder::Oldest, oldest.last(), 2);
        assert_eq!((slugs(&rest), has_more), (vec!["same-a".to_string(), "same-b".to_string()], false));
        // A page boundary between two elements of one date neither repeats nor
        // skips an element, in either order.
        let (newest, _) = page(FeedOrder::Newest, None, 1);
        assert_eq!(slugs(&newest), ["same-a"]);
        let (after_tie, has_more) = page(FeedOrder::Newest, newest.last(), 2);
        assert_eq!((slugs(&after_tie), has_more), (vec!["same-b".to_string(), "second".to_string()], true));
        let (third, _) = page(FeedOrder::Oldest, rest.first(), 2);
        assert_eq!(slugs(&third), ["same-b"]);
        // The place stands when its element is gone: the page after it is the same.
        let gone = newest[0].clone();
        remove_element(&conn, "same-a").unwrap();
        assert_eq!(slugs(&page(FeedOrder::Newest, Some(&gone), 2).0), ["same-b", "second"]);
        upsert_element(&conn, &make_element_full("same-a", "article", None, "2026-03-01T00:00:00Z", &[], "text"), None)
            .unwrap();
        // The default stays newest first for every other reader.
        assert_eq!(
            list_grid_elements(&conn, None, 0, 10).unwrap().0[0].slug,
            "same-a"
        );
    }

    /// The feed lays elements out from element data alone, so an element's collection
    /// pills arrive with its row: in sidebar order, and fresh on the read that
    /// follows a membership write or a reorder.
    #[test]
    fn a_feed_element_carries_its_collections_in_sidebar_order() {
        use crate::storage::element_queries::{grid_rows_by_slug, FeedOrder};
        use crate::storage::projection::{current_generation, read_grid_snapshot};

        let conn = test_conn();
        let created = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        // Sidebar order: Zines, then Art and Cities tied on position, by name.
        for (name, position) in [("Zines", 0), ("Cities", 1), ("Art", 1)] {
            let mut channel = Channel::new(name, created.clone()).unwrap();
            channel.legacy_position = Some(position);
            upsert_channel(&conn, &channel).unwrap();
        }
        let member = |tags: &[&str]| {
            make_element_full("member", "article", None, "2026-02-01T00:00:00Z", tags, "Aristotle notes")
        };
        // "Pageless" has no collection page: it is no collection and not on
        // the element (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К2).
        upsert_element(&conn, &member(&["Cities", "Pageless", "Art", "Zines"]), None).unwrap();
        upsert_element(
            &conn,
            &make_element_full("loose", "article", None, "2026-01-01T00:00:00Z", &[], "Aristotle draft"),
            None,
        )
        .unwrap();
        let collections_of = |elements: &[LightElement], slug: &str| {
            elements
                .iter()
                .find(|element| element.slug == slug)
                .unwrap_or_else(|| panic!("{slug} missing from the read"))
                .collections
                .clone()
        };
        let feed = |tag: Option<&str>| {
            let location = tag.map_or(crate::domain::windows::TabLocation::Everything, |tag: &str| {
                crate::domain::windows::TabLocation::Collection { tag: tag.to_string() }
            });
            read_grid_snapshot(&conn, &location, None, 10, FeedOrder::Newest).unwrap().elements
        };
        let sidebar_order = ["Zines", "Art", "Cities"];

        assert_eq!(collections_of(&feed(None), "member"), sidebar_order);
        assert!(collections_of(&feed(None), "loose").is_empty());

        // Every reader that builds a feed row carries the same list.
        assert_eq!(collections_of(&feed(Some("Art")), "member"), sidebar_order);
        assert_eq!(
            collections_of(&grid_rows_by_slug(&conn, &["member".to_string()]).unwrap(), "member"),
            sidebar_order
        );
        assert_eq!(collections_of(&list_elements_light(&conn).unwrap(), "member"), sidebar_order);
        let (found, _) =
            list_grid_elements_with_query(&conn, None, 0, 10, Some("Aristotle")).unwrap();
        assert_eq!(collections_of(&found, "member"), sidebar_order);
        assert!(collections_of(&found, "loose").is_empty());

        // Disconnecting moves the projection revision the feed reloads on,
        // and the next read has the new list.
        let before_disconnect = current_generation(&conn).unwrap();
        upsert_element(&conn, &member(&["Cities", "Zines"]), None).unwrap();
        assert!(current_generation(&conn).unwrap() > before_disconnect);
        assert_eq!(collections_of(&feed(None), "member"), ["Zines", "Cities"]);
        assert!(feed(Some("Art")).is_empty());

        // A reorder in the sidebar reorders the pills on the next read.
        let before_reorder = current_generation(&conn).unwrap();
        let order = mine_core::domain::collection_order::parse(
            br#"{"version":1,"collections":[{"name":"Cities"},{"name":"Art"},{"name":"Zines"}]}"#,
        )
        .unwrap();
        apply_collection_order(&conn, Some(&order)).unwrap();
        assert!(current_generation(&conn).unwrap() > before_reorder);
        assert_eq!(collections_of(&feed(None), "member"), ["Cities", "Zines"]);
    }

    #[test]
    fn list_grid_elements_exposes_previews_only_after_ready_state() {
        let conn = test_conn();
        let mut element = make_element_full(
            "ready-gate",
            "image",
            Some("Ready gate"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("photo.jpg".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let (stale, _) = list_grid_elements(&conn, None, 0, 20).unwrap();
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].preview_manifest, None);
        assert_eq!(stale[0].feed_playback, None);

        conn.execute(
            "INSERT INTO source_index_state (slug, source_kind, source_stamp)
             VALUES ('ready-gate', 'element', 'source-v1')",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE elements
             SET preview_state = 'ready', preview_source_stamp = 'source-v1'
             WHERE slug = 'ready-gate'",
            [],
        )
        .unwrap();
        let (ready, _) = list_grid_elements(&conn, None, 0, 20).unwrap();
        assert!(ready[0].preview_manifest.is_some());
    }

    #[test]
    fn list_grid_elements_keeps_serving_a_preview_that_only_went_stale() {
        // Editing frontmatter tags marks every element stale, and the source
        // stamp covers the whole `.md`, so connecting an element to a collection
        // invalidated a poster no medium had touched. Withholding it left the
        // element text-only until the preview queue came round — minutes of a
        // video missing from the feed for an edit that changed no media.
        let conn = test_conn();
        let mut element = make_element_full(
            "stale-but-drawn",
            "image",
            Some("Stale but drawn"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("photo.jpg".to_string());
        upsert_element(&conn, &element, None).unwrap();
        conn.execute(
            "INSERT INTO source_index_state (slug, source_kind, source_stamp)
             VALUES ('stale-but-drawn', 'element', 'source-v1')",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE elements SET preview_state = 'ready', preview_source_stamp = 'source-v1'
             WHERE slug = 'stale-but-drawn'",
            [],
        )
        .unwrap();

        conn.execute("UPDATE elements SET preview_manifest = json_set(preview_manifest,
            '$.preview_width', 480, '$.preview_height', 640) WHERE slug = 'stale-but-drawn'", []).unwrap();
        // A tag edit: the element is rewritten, which marks the preview stale
        // while leaving the stamp of the artifact already on disk.
        element.frontmatter.tags.push("Красивый веб".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let state: String = conn
            .query_row(
                "SELECT preview_state FROM elements WHERE slug = 'stale-but-drawn'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state, "stale");

        let geometry: (i64, i64) = conn.query_row("SELECT
            json_extract(preview_manifest, '$.preview_width'),
            json_extract(preview_manifest, '$.preview_height') FROM elements
            WHERE slug = 'stale-but-drawn'", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!(geometry, (480, 640));

        let (elements, _) = list_grid_elements(&conn, None, 0, 20).unwrap();
        assert!(
            elements[0].preview_manifest.is_some(),
            "a stale preview that exists on disk must still be drawn",
        );
        element.frontmatter.file = Some("different-photo.jpg".to_string());
        upsert_element(&conn, &element, None).unwrap();
        let old_width: Option<i64> = conn.query_row("SELECT
            json_extract(preview_manifest, '$.preview_width') FROM elements
            WHERE slug = 'stale-but-drawn'", [], |row| row.get(0)).unwrap();
        assert_eq!(old_width, None, "changed media must not inherit the old artifact geometry");
    }

    #[test]
    fn list_grid_elements_with_query_filters_route_and_returns_match_excerpt() {
        let conn = test_conn();
        collection_pages(&conn, &["alpha", "beta"]);
        // The title field is the file name, without its folder.
        upsert_element(
            &conn,
            &make_element_full(
                "Elements/Aristotle notes",
                "article",
                None,
                "2026-01-01T00:00:00Z",
                &["alpha"],
                "",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "alpha-body",
                "article",
                Some("Greek philosophy"),
                "2026-01-03T00:00:00Z",
                &["alpha"],
                "Plato opens the section. Aristotle appears in the body excerpt and should be highlighted.",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "beta-title",
                "article",
                Some("Aristotle elsewhere"),
                "2026-01-04T00:00:00Z",
                &["beta"],
                "",
            ),
            None,
        )
        .unwrap();

        let (elements, has_more) =
            list_grid_elements_with_query(&conn, Some("alpha"), 0, 20, Some("Aristotle")).unwrap();

        assert!(!has_more);
        assert_eq!(elements.len(), 2);
        assert_eq!(elements[0].slug, "Elements/Aristotle notes");
        let title_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(title_match.field, SearchMatchField::Title);
        assert_eq!(title_match.excerpt, "Aristotle notes");
        assert_eq!(
            title_match.ranges,
            vec![SearchTextRange { start: 0, end: 9 }]
        );
        let body_match = elements
            .iter()
            .find(|element| element.slug == "alpha-body")
            .and_then(|element| element.search_match.as_ref())
            .unwrap();
        assert_eq!(body_match.field, SearchMatchField::Body);
        assert!(body_match.excerpt.contains("Aristotle"));
        assert_eq!(body_match.ranges.len(), 1);

        let (prefix_elements, prefix_has_more) =
            list_grid_elements_with_query(&conn, Some("alpha"), 0, 20, Some("Aris")).unwrap();
        assert!(!prefix_has_more);
        assert_eq!(prefix_elements.len(), 2);
        assert!(prefix_elements
            .iter()
            .any(|element| element.slug == "Elements/Aristotle notes"));
        assert!(prefix_elements.iter().any(|element| element.slug == "alpha-body"));
    }

    #[test]
    fn list_grid_elements_with_query_names_social_elements_by_file_name_never_hidden_title() {
        // Every result row shows the element's file name, social elements included:
        // a match there is the visible title match. A legacy frontmatter
        // title is shown nowhere in the row, so it never becomes the reason;
        // the body match is.
        let conn = test_conn();
        let mut named = make_element_full(
            "Elements/memory in slug",
            "article",
            None,
            "2026-01-01T00:00:00Z",
            &[],
            "Social element body contains Memory too.",
        );
        named.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        upsert_element(&conn, &named, None).unwrap();
        let mut hidden = make_element_full(
            "Elements/x post",
            "article",
            Some("Memory Machines hidden social title"),
            "2026-01-02T00:00:00Z",
            &[],
            "Social element body contains Memory and must be highlighted.",
        );
        hidden.frontmatter.url = Some("https://x.com/user/status/2".to_string());
        upsert_element(&conn, &hidden, None).unwrap();

        let (elements, has_more) =
            list_grid_elements_with_query(&conn, None, 0, 20, Some("memo")).unwrap();

        assert!(!has_more);
        assert_eq!(
            elements.iter().map(|element| element.slug.as_str()).collect::<Vec<_>>(),
            vec!["Elements/memory in slug", "Elements/x post"]
        );
        let highlighted = |search_match: &SearchMatch| {
            let range = search_match.ranges.first().unwrap();
            search_match
                .excerpt
                .chars()
                .skip(range.start)
                .take(range.end - range.start)
                .collect::<String>()
        };

        let name_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(name_match.field, SearchMatchField::Title);
        assert_eq!(name_match.excerpt, "memory in slug");
        assert_eq!(highlighted(name_match), "memo");

        let body_match = elements[1].search_match.as_ref().unwrap();
        assert_eq!(body_match.field, SearchMatchField::Body);
        assert!(body_match.excerpt.contains("Memory"));
        assert_eq!(highlighted(body_match), "Memo");
    }

    #[test]
    fn list_grid_elements_with_query_matches_cross_language_alias_phrase() {
        let conn = test_conn();
        collection_pages(&conn, &["research", "other"]);
        // The file name holds none of the phrase: the alias match is the body's.
        upsert_element(
            &conn,
            &make_element_full(
                "hopfield-sketch",
                "article",
                Some("Hopfield sketch"),
                "2026-01-01T00:00:00Z",
                &["research"],
                "Memory is a flock of birds in a small Hopfield network.",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "unrelated-memory",
                "article",
                Some("Memory table"),
                "2026-01-02T00:00:00Z",
                &["other"],
                "Memory appears here without birds or flock context.",
            ),
            None,
        )
        .unwrap();

        let (elements, has_more) = list_grid_elements_with_query(
            &conn,
            Some("research"),
            0,
            20,
            Some("память как стая птиц"),
        )
        .unwrap();

        assert!(!has_more);
        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0].slug, "hopfield-sketch");
        let search_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(search_match.field, SearchMatchField::Body);
        assert_eq!(search_match.kind, SearchMatchKind::Alias);
        assert!(search_match.excerpt.contains("Memory"));
    }

    #[test]
    fn image_preview_manifest_prefers_media_dimensions_over_stale_frontmatter_size() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        write_test_image(&vault, "wide-screenshot.jpg", 2880, 980);

        let mut element = make_element_full(
            "wide-screenshot",
            "image",
            Some("Wide Screenshot"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("wide-screenshot.jpg".to_string());
        element.frontmatter.width = Some(4036);
        element.frontmatter.height = Some(2578);
        upsert_element(&conn, &element, Some(vault.root())).unwrap();

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.width, Some(2880));
        assert_eq!(manifest.height, Some(980));
    }

    #[test]
    fn list_elements_light_persists_article_preview_manifest() {
        let conn = test_conn();
        let element = make_element_full(
            "gallery-article",
            "article",
            Some("Gallery"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n![](a.jpg)\n![](b.jpg)\n![](c.jpg)",
        );
        upsert_element(&conn, &element, None).unwrap();

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Composite);
        assert_eq!(
            manifest.primary_preview_path.as_deref(),
            Some("gallery-article.jpg")
        );
        assert_eq!(manifest.tiles.len(), 3);
        assert_eq!(manifest.overflow_count, 0);
    }

    #[test]
    fn youtube_source_preview_is_an_image_without_changing_article_kind() {
        let conn = test_conn();
        let mut element = make_element_full("saved-film", "article", None, "2026-01-01T00:00:00Z", &[], "# Film\n\nTranscript");
        element.frontmatter.url = Some("https://www.youtube.com/watch?feature=shared&v=9KDDhAOyv9k".into());
        element.frontmatter.thumbnail = Some("film.jpg".into());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "saved-film");
        let light = list_elements_light(&conn).unwrap();
        assert_eq!(light[0].element_kind, ElementKind::Article);
        let manifest: FeedPreviewManifest = serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Image);
        assert_eq!(manifest.tiles[0].source_path, "film.jpg");
        assert!(!manifest.tiles[0].is_video);
        assert!(!manifest.tiles[0].is_video_poster);
        assert!(light[0].feed_playback.is_none());
    }

    #[test]
    fn youtube_source_preview_preserves_body_gallery_and_local_video() {
        for (body, urls, kind) in [
            ("Transcript\n![](a.jpg)\n![](b.jpg)", r#"["a.jpg","b.jpg"]"#, FeedPreviewKind::Composite),
            ("Transcript\n![](local.mp4)", r#"["local.mp4"]"#, FeedPreviewKind::VideoPoster),
        ] {
            let mut element = make_element_full("film", "article", None, "2026-01-01T00:00:00Z", &[], body);
            element.frontmatter.url = Some("https://youtu.be/9KDDhAOyv9k".into());
            element.frontmatter.thumbnail = Some("source-poster.jpg".into());
            let manifest: FeedPreviewManifest = serde_json::from_str(&serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, Some(urls)).unwrap()).unwrap();
            assert_eq!(manifest.kind, kind);
            assert!(manifest.tiles.iter().all(|tile| tile.source_path != "source-poster.jpg"));
        }
    }

    #[test]
    fn youtube_source_preview_does_not_activate_from_body_links_or_false_domains() {
        for url in ["https://example.org/article", "https://youtube.com.evil.example/watch?v=9KDDhAOyv9k"] {
            let mut element = make_element_full("article", "article", None, "2026-01-01T00:00:00Z", &[], "[Film](https://youtu.be/9KDDhAOyv9k)");
            element.frontmatter.url = Some(url.into());
            element.frontmatter.thumbnail = Some("source-poster.jpg".into());
            let manifest: FeedPreviewManifest = serde_json::from_str(&serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, None).unwrap()).unwrap();
            assert_eq!(manifest.kind, FeedPreviewKind::Text);
        }
    }

    #[test]
    fn youtube_source_preview_backfills_the_previous_recipe_without_rewriting_content() {
        let conn = test_conn();
        let mut element = make_element_full("old-film", "article", None, "2026-01-01T00:00:00Z", &[], "# Existing title\n\nExisting transcript");
        element.frontmatter.url = Some("https://www.youtube.com/watch?v=9KDDhAOyv9k".into());
        element.frontmatter.thumbnail = Some("existing-poster.jpg".into());
        upsert_element(&conn, &element, None).unwrap();
        conn.execute("UPDATE elements SET preview_schema_version = 2, preview_manifest = '{\"kind\":\"text\",\"tiles\":[],\"overflow_count\":0}' WHERE slug = 'old-film'", []).unwrap();
        assert_eq!(backfill_missing_preview_manifest(&conn).unwrap(), 1);
        assert_eq!(backfill_missing_preview_manifest(&conn).unwrap(), 0);
        let row = get_element(&conn, "old-film").unwrap().unwrap();
        assert_eq!(row.body, element.body);
        assert_eq!(row.thumbnail, element.frontmatter.thumbnail);
        let manifest: FeedPreviewManifest = serde_json::from_str(row.preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Image);
        assert_eq!(manifest.tiles[0].source_path, "existing-poster.jpg");
    }

    #[test]
    fn youtube_source_preview_recipe_keeps_unaffected_ready_geometry_and_cache_stamp() {
        let conn = test_conn();
        let element = make_element_full("ordinary-gallery", "article", None, "2026-01-01T00:00:00Z", &[], "Article\n![](photo.jpg)");
        upsert_element(&conn, &element, None).unwrap();
        conn.execute("UPDATE elements SET preview_schema_version = 2, preview_state = 'ready',
            preview_source_stamp = 'retained-stamp', preview_manifest = json_set(preview_manifest, '$.preview_width', 640, '$.preview_height', 360)
            WHERE slug = 'ordinary-gallery'", []).unwrap();
        let before: String = conn.query_row("SELECT preview_manifest FROM elements WHERE slug = 'ordinary-gallery'", [], |row| row.get(0)).unwrap();
        assert_eq!(backfill_missing_preview_manifest(&conn).unwrap(), 1);
        let (manifest, state, stamp): (String, String, String) = conn.query_row(
            "SELECT preview_manifest, preview_state, preview_source_stamp FROM elements WHERE slug = 'ordinary-gallery'", [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap();
        assert_eq!(manifest, before);
        assert_eq!(state, "ready");
        assert_eq!(stamp, "retained-stamp");
    }

    #[test]
    fn social_post_falls_back_to_its_poster_when_the_video_stayed_remote() {
        // A video too large to store leaves only a remote URL in the body, which
        // never becomes a tile. The poster is what keeps the element from going
        // text-only in the feed.
        let mut element = make_element_full(
            "oversized-clip",
            "article",
            Some("Oversized clip"),
            "2026-01-01T00:00:00Z",
            &[],
            "text\n\n![](https://video.twimg.com/amplify_video/1/vid/720x1280/a.mp4)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        element.frontmatter.thumbnail = Some("oversized-clip (poster).jpg".to_string());

        let manifest: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(
                &element, written_primary(&element).as_deref(),
                None,
                None,
                Some(r#"{"oversized-clip (poster).jpg":[720,1280]}"#),
                Some("[]"),
            )
            .unwrap(),
        )
        .unwrap();

        assert_eq!(manifest.kind, FeedPreviewKind::Image);
        assert_eq!((manifest.width, manifest.height), (Some(720), Some(1280)));
        assert_eq!(
            manifest.tiles[0].source_path,
            "oversized-clip (poster).jpg"
        );
    }

    #[test]
    fn social_post_without_media_or_poster_stays_text() {
        let mut element = make_element_full(
            "plain-post",
            "article",
            Some("Plain post"),
            "2026-01-01T00:00:00Z",
            &[],
            "just text",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());

        let manifest: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, Some("[]")).unwrap(),
        )
        .unwrap();

        assert_eq!(manifest.kind, FeedPreviewKind::Text);
    }

    #[test]
    fn article_video_manifest_carries_the_clip_dimensions() {
        // Without these the feed has nothing to derive an aspect ratio from and
        // falls back to 16/9, cropping a portrait clip to landscape while the
        // image next to it keeps its own proportions.
        let element = make_element_full(
            "portrait-clip",
            "article",
            Some("Portrait clip"),
            "2026-01-01T00:00:00Z",
            &[],
            "text\n\n![[clip.mp4]]",
        );
        let manifest: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(
                &element, written_primary(&element).as_deref(),
                None,
                None,
                Some(r#"{"clip.mp4":[588,720]}"#),
                Some(r#"["clip.mp4"]"#),
            )
            .unwrap(),
        )
        .unwrap();

        assert_eq!(manifest.kind, FeedPreviewKind::VideoPoster);
        assert_eq!((manifest.width, manifest.height), (Some(588), Some(720)));
        assert_eq!(
            (manifest.tiles[0].width, manifest.tiles[0].height),
            (Some(588), Some(720))
        );
    }

    #[test]
    fn a_saved_link_shows_the_page_picture_it_carries() {
        // The Link clip of 30.09.2026: a heading as its text, the page's
        // picture as its own file. It showed as bare text.
        let mut element = make_element_full(
            "Kevin – Product Designer",
            "article",
            None,
            "2026-09-30T12:51:15Z",
            &[],
            "# Kevin – Product Designer",
        );
        element.frontmatter.url = Some("https://kevn.co/".to_string());
        element.frontmatter.file = Some("Media/Kevin – Product Designer.jpg".to_string());
        let manifest: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(
                &element, written_primary(&element).as_deref(),
                None,
                None,
                Some(r#"{"Media/Kevin – Product Designer.jpg":[1200,630]}"#),
                None,
            )
            .unwrap(),
        )
        .unwrap();

        assert_eq!(derive_element_kind(&element), ElementKind::Article);
        assert_eq!(manifest.kind, FeedPreviewKind::Image);
        assert_eq!(manifest.tiles.len(), 1);
        assert_eq!(manifest.tiles[0].source_path, "Media/Kevin – Product Designer.jpg");
        assert_eq!((manifest.width, manifest.height), (Some(1200), Some(630)));
    }

    #[test]
    fn a_saved_x_post_shows_its_own_picture_too() {
        // The social branch had the same gap: no body media, no thumbnail,
        // an own file ignored.
        let mut element = make_element_full(
            "Dinkus",
            "article",
            None,
            "2026-09-30T12:50:50Z",
            &[],
            "# By popular demand, I am adding draggable dividers",
        );
        element.frontmatter.url = Some("https://x.com/willmcgugan/status/2105290478795010239".to_string());
        element.frontmatter.file = Some("Media/Dinkus.png".to_string());
        let manifest: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), Some(1202), Some(634), None, None).unwrap(),
        )
        .unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Image);
        assert_eq!((manifest.width, manifest.height), (Some(1202), Some(634)));
    }

    #[test]
    fn a_post_with_pictures_in_its_text_keeps_them_over_its_own_file() {
        let mut element = make_element_full(
            "post",
            "article",
            None,
            "2026-01-01T00:00:00Z",
            &[],
            "text\n\n![[a.jpg]]\n\n![[b.jpg]]",
        );
        element.frontmatter.file = Some("cover.jpg".to_string());
        let manifest: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, Some(r#"["a.jpg","b.jpg"]"#))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Composite);
        assert!(manifest.tiles.iter().all(|tile| tile.source_path != "cover.jpg"));
    }

    #[test]
    fn article_video_manifest_without_dimensions_stays_empty() {
        let element = make_element_full(
            "unmeasured-clip",
            "article",
            Some("Unmeasured clip"),
            "2026-01-01T00:00:00Z",
            &[],
            "text\n\n![[clip.mp4]]",
        );
        let manifest: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, Some(r#"["clip.mp4"]"#))
                .unwrap(),
        )
        .unwrap();

        assert_eq!(manifest.kind, FeedPreviewKind::VideoPoster);
        assert_eq!((manifest.width, manifest.height), (None, None));
    }

    #[test]
    fn list_elements_light_persists_social_video_preview_manifest() {
        let conn = test_conn();
        let mut element = make_element_full(
            "tweet-video",
            "article",
            Some("Tweet"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n<!-- tweet-video -->\n![](clip.mp4)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::VideoPoster);
        assert_eq!(manifest.tiles.len(), 1);
        assert!(manifest.tiles[0].is_video);
        assert!(manifest.tiles[0].is_video_poster);
        assert_eq!(
            manifest.tiles[0].preview_path.as_deref(),
            Some("tweet-video.preview-1.jpg")
        );
    }

    #[test]
    fn social_gallery_assigns_unique_derived_path_to_every_tile() {
        let conn = test_conn();
        let mut element = make_element_full(
            "ig-mixed",
            "article",
            Some("Mixed"),
            "2026-01-01T00:00:00Z",
            &[],
            "![](one.mp4)\n![](two.jpg)\n![](three.mp4)",
        );
        element.frontmatter.url = Some("https://www.instagram.com/p/X/".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Composite);
        assert_eq!(manifest.tiles.len(), 3);
        assert_eq!(
            manifest.tiles[0].preview_path.as_deref(),
            Some("ig-mixed.preview-1.jpg")
        );
        assert_eq!(
            manifest.tiles[1].preview_path.as_deref(),
            Some("ig-mixed.preview-2.jpg")
        );
        assert_eq!(
            manifest.tiles[2].preview_path.as_deref(),
            Some("ig-mixed.preview-3.jpg")
        );
    }

    #[test]
    fn social_preview_collects_tiles_across_all_dash_sections() {
        // An element merge (or a threaded tweet) joins sections with `\n\n---\n\n`.
        // Media in later sections must still become tiles and posters, not be
        // dropped by a first-section-only scan.
        let conn = test_conn();
        let mut element = make_element_full(
            "merged-social",
            "article",
            Some("Merged"),
            "2026-01-01T00:00:00Z",
            &[],
            "first tweet\n<!-- tweet-video -->\n![](a.mp4)\n\n---\n\n![](b.jpg)\n\n---\n\nlast tweet\n![](c.mp4)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Composite);
        assert_eq!(manifest.tiles.len(), 3);
        assert_eq!(manifest.tiles[0].source_path, "a.mp4");
        assert!(manifest.tiles[0].is_video);
        assert_eq!(
            manifest.tiles[0].preview_path.as_deref(),
            Some("merged-social.preview-1.jpg")
        );
        assert_eq!(manifest.tiles[1].source_path, "b.jpg");
        assert!(!manifest.tiles[1].is_video);
        assert_eq!(
            manifest.tiles[1].preview_path.as_deref(),
            Some("merged-social.preview-2.jpg")
        );
        // Third section: the video that a first-section scan used to drop.
        assert_eq!(manifest.tiles[2].source_path, "c.mp4");
        assert!(manifest.tiles[2].is_video);
        assert_eq!(
            manifest.tiles[2].preview_path.as_deref(),
            Some("merged-social.preview-3.jpg")
        );
    }

    #[test]
    fn list_elements_light_serializes_feed_playback_for_dedicated_mp4_video() {
        let conn = test_conn();
        let mut element = make_element_full(
            "feed-video",
            "video",
            Some("Demo"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("demo.mp4".to_string());
        element.frontmatter.width = Some(1280);
        element.frontmatter.height = Some(720);
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "feed-video");

        let light = list_elements_light(&conn).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(playback.kind, FeedPlaybackKind::SingleVideo);
        assert_eq!(playback.source_path, "demo.mp4");
        assert_eq!(playback.poster_preview_path, "feed-video.jpg");
        assert_eq!(playback.width, Some(1280));
        assert_eq!(playback.height, Some(720));
        assert_eq!(playback.container, FeedPlaybackContainer::Mp4);
        assert_eq!(playback.profile, FeedPlaybackProfile::Standard);
    }

    #[test]
    fn list_elements_light_serializes_feed_playback_for_dedicated_webm_video() {
        let conn = test_conn();
        let mut element = make_element_full(
            "feed-video-webm",
            "video",
            Some("Demo"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("demo.webm".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "feed-video-webm");

        let light = list_elements_light(&conn).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(playback.source_path, "demo.webm");
        assert_eq!(playback.container, FeedPlaybackContainer::Webm);
        // WebM dimensions are never extracted (no frontmatter, no probe), so
        // the frame size is unknown and the source must stream as heavy rather
        // than be buffered/decoded blind at standard cost.
        assert_eq!(playback.profile, FeedPlaybackProfile::Heavy);
    }

    #[test]
    fn list_elements_light_serializes_feed_playback_for_dedicated_mov_video() {
        let conn = test_conn();
        let mut element = make_element_full(
            "feed-video-mov",
            "video",
            Some("Demo"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("demo.mov".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "feed-video-mov");

        let light = list_elements_light(&conn).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(playback.source_path, "demo.mov");
        // QuickTime `.mov` plays natively; it maps onto the mp4-family path.
        assert_eq!(playback.container, FeedPlaybackContainer::Mp4);
        // `.mov` dimensions are not probed, so the unknown frame size forces
        // the heavy (direct-stream) profile rather than the in-memory standard.
        assert_eq!(playback.profile, FeedPlaybackProfile::Heavy);
    }

    #[test]
    fn list_elements_light_serializes_feed_playback_for_dedicated_m4v_video() {
        let conn = test_conn();
        let mut element = make_element_full(
            "feed-video-m4v",
            "video",
            Some("Demo"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("demo.m4v".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "feed-video-m4v");

        let light = list_elements_light(&conn).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(playback.source_path, "demo.m4v");
        // `.m4v` is a plain MP4 container.
        assert_eq!(playback.container, FeedPlaybackContainer::Mp4);
        // No frontmatter dimensions and no on-disk file to probe in this test,
        // so the unknown frame size resolves to the heavy profile.
        assert_eq!(playback.profile, FeedPlaybackProfile::Heavy);
    }

    #[test]
    fn feed_autoplay_profile_unknown_dimensions_never_uses_standard() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        write_test_media(&vault, "clip.mov", 4 * 1024 * 1024);

        // Unknown frame size (e.g. a `.mov` we cannot probe) must stream as
        // heavy, never buffer/decode blind at standard cost, even when small.
        assert_eq!(
            feed_autoplay_profile_for_source(Some(vault.root()), "clip.mov", None),
            Some(FeedPlaybackProfile::Heavy)
        );
        // The same small file with known, in-limit dimensions is standard.
        assert_eq!(
            feed_autoplay_profile_for_source(Some(vault.root()), "clip.mov", SourceDimensions::new(1280, 720)),
            Some(FeedPlaybackProfile::Standard)
        );
    }

    #[test]
    fn feed_autoplay_profile_byte_ceiling_streams_large_but_drops_oversized() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());

        // Sparse files report a large logical size without writing the bytes.
        let write_sparse = |name: &str, len: u64| {
            let file = std::fs::File::create(dir.path().join(name)).unwrap();
            file.set_len(len).unwrap();
        };

        // 200 MiB with known in-limit dimensions is a valid heavy clip.
        write_sparse("big.mp4", 200 * 1024 * 1024);
        assert_eq!(
            feed_autoplay_profile_for_source(Some(vault.root()), "big.mp4", SourceDimensions::new(1920, 1080)),
            Some(FeedPlaybackProfile::Heavy)
        );

        // Beyond the 512 MiB ceiling autoplay is dropped entirely (poster only,
        // playable on demand from Detail).
        write_sparse("huge.mp4", 600 * 1024 * 1024);
        assert_eq!(
            feed_autoplay_profile_for_source(
                Some(vault.root()),
                "huge.mp4",
                SourceDimensions::new(1920, 1080)
            ),
            None
        );
    }

    #[test]
    fn extract_social_preview_tiles_skips_remote_media_without_shifting_local_tiles() {
        let dims = std::collections::HashMap::new();
        // A remote image sits between two local videos. It must be dropped as a
        // tile WITHOUT shifting the second video onto the first video's source.
        let body = "![](vid1.mp4)\n![](https://cdn.example.com/remote.jpg)\n![](vid2.mp4)";
        let media_urls =
            serde_json::to_string(&["vid1.mp4", "https://cdn.example.com/remote.jpg", "vid2.mp4"])
                .unwrap();

        let tiles = extract_social_preview_tiles(body, &dims, Some(&media_urls));

        assert_eq!(tiles.len(), 2);
        assert_eq!(tiles[0].source_path, "vid1.mp4");
        assert!(tiles[0].is_video);
        assert_eq!(tiles[0].preview_path, None);
        assert_eq!(tiles[1].source_path, "vid2.mp4");
        assert!(tiles[1].is_video);
        assert_eq!(tiles[1].preview_path, None);
    }

    #[test]
    fn extract_social_preview_tiles_leave_quote_media_out_while_the_post_has_its_own() {
        // SPEC_CLIPPER.md, «Пост с цитатой как в оригинале», rule 4: two photos
        // of the post, then a quote with a video. The cover is the post's.
        let dims = std::collections::HashMap::new();
        let body = "Post text\n\n![](one.jpg)\n\n![](two.jpg)\n\n\
            > **Quoted** [@quoted](https://x.com/quoted/status/2)\n> \n> Quote text\n> \n> ![](quote.mp4)";
        let media_urls = serde_json::to_string(&["one.jpg", "two.jpg", "quote.mp4"]).unwrap();

        let tiles = extract_social_preview_tiles(body, &dims, Some(&media_urls));

        let sources: Vec<_> = tiles.iter().map(|tile| tile.source_path.as_str()).collect();
        assert_eq!(sources, ["one.jpg", "two.jpg"]);
    }

    #[test]
    fn extract_social_preview_tiles_use_quote_media_when_the_post_has_none() {
        let dims = std::collections::HashMap::new();
        let body = "Post text\n\n> [@quoted](https://x.com/quoted/status/2)\n> \n> ![](quote.mp4)";
        let media_urls = serde_json::to_string(&["quote.mp4"]).unwrap();

        let tiles = extract_social_preview_tiles(body, &dims, Some(&media_urls));

        assert_eq!(tiles.len(), 1);
        assert_eq!(tiles[0].source_path, "quote.mp4");
        assert!(tiles[0].is_video);
    }

    #[test]
    fn extract_social_preview_tiles_decide_the_quote_rule_per_thread_part() {
        // Part one has its own photo and a quoted video; part two only quotes
        // a photo. A remote own video in part three still counts as its own.
        let dims = std::collections::HashMap::new();
        let body = "one\n\n![](own.jpg)\n\n> ![](quoted-one.mp4)\n\n***\n\n\
            two\n\n> ![](quoted-two.jpg)\n\n***\n\n\
            three\n\n![](https://video.twimg.com/big.mp4)\n\n> ![](quoted-three.jpg)";
        let media_urls = serde_json::to_string(&[
            "own.jpg",
            "quoted-one.mp4",
            "quoted-two.jpg",
            "https://video.twimg.com/big.mp4",
            "quoted-three.jpg",
        ])
        .unwrap();

        let tiles = extract_social_preview_tiles(body, &dims, Some(&media_urls));

        let sources: Vec<_> = tiles.iter().map(|tile| tile.source_path.as_str()).collect();
        assert_eq!(sources, ["own.jpg", "quoted-two.jpg"]);
    }

    /// SPEC_ELEMENT_MERGE.md, «Preview Tiles»: a merged element shows every
    /// medium of its parts in document order, a video as its poster tile,
    /// whatever address its first element gave it. An ordinary article with the
    /// same body keeps its pictures-first plan.
    #[test]
    fn a_merged_element_takes_a_tile_from_every_part_its_video_included() {
        let body = "![[Playground.jpg]]\n\nSource: [emmiwu.com](<https://emmiwu.com/playground/>)\n\n---\n\n\
            post\n\n![[clip (video 1).mp4]]\n\nSource: [x.com](<https://x.com/someone/status/1>)";
        let urls = serde_json::to_string(&["Playground.jpg", "clip (video 1).mp4"]).unwrap();
        let mut element = make_element_full("Playground — merged", "article", None, "2026-11-10T16:11:22Z", &[], body);
        element.frontmatter.url = Some("https://emmiwu.com/playground/".into());
        let ordinary: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, Some(&urls)).unwrap(),
        )
        .unwrap();
        element.frontmatter.source = Some(crate::domain::element::ELEMENT_MERGE_SOURCE.into());

        let merged: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, Some(&urls)).unwrap(),
        )
        .unwrap();

        assert_eq!(merged.kind, FeedPreviewKind::Composite);
        let tiles: Vec<_> = merged
            .tiles
            .iter()
            .map(|tile| (tile.source_path.as_str(), tile.is_video, tile.preview_path.as_deref()))
            .collect();
        assert_eq!(
            tiles,
            [
                ("Playground.jpg", false, Some("Playground — merged.preview-1.jpg")),
                ("clip (video 1).mp4", true, Some("Playground — merged.preview-2.jpg")),
            ]
        );
        assert_eq!(ordinary.kind, FeedPreviewKind::Image);
        assert_eq!(ordinary.tiles.len(), 1);

        // A merge before 25.11.2026 wrote its old name (SPEC_ELEMENT_NAMING.md, ЭН5).
        element.frontmatter.source = Some(mine_core::legacy_names::LEGACY_ELEMENT_MERGE_SOURCE.into());
        let merged_earlier: FeedPreviewManifest = serde_json::from_str(
            &serialize_feed_preview_manifest(&element, written_primary(&element).as_deref(), None, None, None, Some(&urls)).unwrap(),
        )
        .unwrap();
        assert_eq!(merged_earlier, merged);
    }

    /// Recipe 4 plans merged elements again; every other element keeps its ready
    /// artifacts and measured geometry.
    #[test]
    fn preview_recipe_four_plans_merged_elements_again_and_keeps_the_rest() {
        let conn = test_conn();
        let mut merged = make_element_full(
            "Pair — merged",
            "article",
            None,
            "2026-11-10T16:11:22Z",
            &[],
            "![](photo.jpg)\n\n---\n\npost\n\n![](clip.mp4)",
        );
        merged.frontmatter.url = Some("https://example.com/page".into());
        merged.frontmatter.source = Some(crate::domain::element::ELEMENT_MERGE_SOURCE.into());
        let gallery = make_element_full("ordinary", "article", None, "2026-01-01T00:00:00Z", &[], "Article\n![](photo.jpg)\n![](clip.mp4)");
        upsert_element(&conn, &merged, None).unwrap();
        upsert_element(&conn, &gallery, None).unwrap();
        // Both as recipe 3 left them: one picture tile, ready, stamped.
        let one_tile = r#"{"kind":"image","primary_preview_path":"x.jpg","tiles":[{"source_path":"photo.jpg","preview_path":"x.preview-1.jpg","is_video":false,"is_video_poster":false}],"overflow_count":0}"#;
        conn.execute(
            "UPDATE elements SET preview_schema_version = 3, preview_state = 'ready',
                 preview_source_stamp = 'kept-stamp', preview_manifest = ?1",
            [one_tile],
        )
        .unwrap();

        assert_eq!(backfill_missing_preview_manifest(&conn).unwrap(), 2);
        assert_eq!(backfill_missing_preview_manifest(&conn).unwrap(), 0);

        let row = |slug: &str| -> (String, String, Option<String>, i64) {
            conn.query_row(
                "SELECT preview_manifest, preview_state, preview_source_stamp, preview_schema_version
                 FROM elements WHERE slug = ?1",
                [slug],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap()
        };
        let (manifest, state, stamp, version) = row("Pair — merged");
        let manifest: FeedPreviewManifest = serde_json::from_str(&manifest).unwrap();
        assert_eq!(
            manifest.tiles.iter().map(|tile| tile.source_path.as_str()).collect::<Vec<_>>(),
            ["photo.jpg", "clip.mp4"]
        );
        assert_eq!((state.as_str(), stamp, version), ("stale", None, PREVIEW_SCHEMA_VERSION));
        assert_eq!(
            row("ordinary"),
            (one_tile.to_string(), "ready".to_string(), Some("kept-stamp".to_string()), PREVIEW_SCHEMA_VERSION)
        );
    }

    #[test]
    fn extract_social_preview_tiles_resets_video_poster_marker_at_section_break() {
        let dims = std::collections::HashMap::new();
        // A tweet-video marker precedes a `---` section break with no media in
        // between: it must not leak onto the media in the next section.
        let body = "<!-- tweet-video -->\n---\n![](a.mp4)\n![](b.jpg)";
        let media_urls = serde_json::to_string(&["a.mp4", "b.jpg"]).unwrap();

        let tiles = extract_social_preview_tiles(body, &dims, Some(&media_urls));

        assert_eq!(tiles.len(), 2);
        assert_eq!(tiles[0].source_path, "a.mp4");
        assert!(!tiles[0].is_video_poster);
        assert_eq!(tiles[1].source_path, "b.jpg");
        assert!(!tiles[1].is_video_poster);
    }

    #[test]
    fn list_elements_light_serializes_feed_playback_for_single_video_social_preview() {
        let conn = test_conn();
        let mut element = make_element_full(
            "tweet-video-playback",
            "article",
            Some("Tweet"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n<!-- tweet-video -->\n![](clip.mp4)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "tweet-video-playback");

        let light = list_elements_light(&conn).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(playback.source_path, "clip.mp4");
        assert_eq!(playback.poster_preview_path, "tweet-video-playback.jpg");
        assert_eq!(playback.container, FeedPlaybackContainer::Mp4);
        // The inline clip carries no extracted dimensions, so playback streams
        // as heavy rather than buffering an unknown frame size in memory.
        assert_eq!(playback.profile, FeedPlaybackProfile::Heavy);
    }

    #[test]
    fn list_elements_light_keeps_feed_playback_null_for_multi_media_social_preview() {
        let conn = test_conn();
        let mut element = make_element_full(
            "tweet-gallery",
            "article",
            Some("Tweet"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n<!-- tweet-video -->\n![](clip.mp4)\n![](still.jpg)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "tweet-gallery");

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.tiles.len(), 2);
        assert!(manifest.tiles[0].is_video);
        assert_eq!(
            manifest.tiles[0].preview_path.as_deref(),
            Some("tweet-gallery.preview-1.jpg")
        );
        assert_eq!(light[0].feed_playback, None);
    }

    #[test]
    fn list_elements_light_keeps_feed_playback_null_for_remote_video_sources() {
        let conn = test_conn();
        let mut element = make_element_full(
            "tweet-remote-video",
            "article",
            Some("Tweet"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n<!-- tweet-video -->\n![](https://cdn.example.com/clip.mp4)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "tweet-remote-video");

        let light = list_elements_light(&conn).unwrap();
        assert_eq!(light[0].feed_playback, None);
    }

    #[test]
    fn clear_thumb_metadata_clears_feed_playback() {
        let conn = test_conn();
        let mut element = make_element_full(
            "feed-video-clear",
            "video",
            Some("Demo"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("demo.mp4".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "feed-video-clear");

        let before = list_elements_light(&conn).unwrap();
        assert!(before[0].feed_playback.is_some());

        assert!(clear_thumb_metadata(&conn, "feed-video-clear").unwrap());

        let after = list_elements_light(&conn).unwrap();
        assert_eq!(after[0].feed_playback, None);
    }

    #[test]
    fn list_grid_elements_filters_channels_and_tag() {
        let conn = test_conn();
        collection_pages(&conn, &["design", "web"]);
        upsert_element(&conn, &make_element("design-a", &["design"]), None).unwrap();
        upsert_element(&conn, &make_element("design-b", &["design", "web"]), None).unwrap();
        upsert_element(&conn, &make_element("web-only", &["web"]), None).unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "channel",
                "channel",
                Some("Design"),
                "2026-01-01T00:00:00Z",
                &[],
                "",
            ),
            None,
        )
        .unwrap();

        let (all, has_more_all) = list_grid_elements(&conn, None, 0, 50).unwrap();
        assert_eq!(all.len(), 3);
        assert!(!has_more_all);
        assert!(all
            .iter()
            .all(|element| element.element_kind != ElementKind::Channel));

        let (design, has_more_design) = list_grid_elements(&conn, Some("design"), 0, 50).unwrap();
        assert_eq!(design.len(), 2);
        assert!(!has_more_design);
        assert!(design.iter().all(|element| element.slug.starts_with("design")));
    }

    #[test]
    fn list_grid_elements_paginates() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("one", &[]), None).unwrap();
        upsert_element(&conn, &make_element("two", &[]), None).unwrap();
        upsert_element(&conn, &make_element("three", &[]), None).unwrap();

        let (page1, has_more1) = list_grid_elements(&conn, None, 0, 2).unwrap();
        let (page2, has_more2) = list_grid_elements(&conn, None, 2, 2).unwrap();

        assert_eq!(page1.len(), 2);
        assert!(has_more1);
        assert_eq!(page2.len(), 1);
        assert!(!has_more2);
    }

    #[test]
    fn list_grid_elements_breaks_saved_at_ties_by_slug() {
        let conn = test_conn();
        for slug in ["Zulu", "alpha", "Beta"] {
            upsert_element(
                &conn,
                &make_element_full(
                    slug,
                    "article",
                    Some(slug),
                    "2026-01-01T00:00:00Z",
                    &[],
                    "body",
                ),
                None,
            )
            .unwrap();
        }

        let (elements, has_more) = list_grid_elements(&conn, None, 0, 20).unwrap();

        assert!(!has_more);
        assert_eq!(
            elements
                .iter()
                .map(|element| element.slug.as_str())
                .collect::<Vec<_>>(),
            vec!["alpha", "Beta", "Zulu"]
        );
    }

    #[test]
    fn sync_thumb_metadata_carries_a_rewritten_thumbs_size_into_the_manifest() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("clip", &[]), None).unwrap();
        // The size of the 480x480 text preview the thumb used to be.
        let manifest = FeedPreviewManifest {
            kind: FeedPreviewKind::VideoPoster,
            primary_preview_path: Some(primary_preview_path("clip")),
            width: Some(1280),
            height: Some(720),
            preview_width: Some(480),
            preview_height: Some(480),
            tiles: Vec::new(),
            overflow_count: 0,
        };
        conn.execute(
            "UPDATE elements SET preview_manifest = ?2 WHERE slug = ?1",
            params!["clip", serde_json::to_string(&manifest).unwrap()],
        )
        .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let thumb = dir.path().join("clip.jpg");
        image::RgbImage::from_pixel(640, 360, image::Rgb([10, 20, 30])).save(&thumb).unwrap();
        assert!(sync_thumb_metadata(&conn, "clip", &thumb, None).unwrap());

        let raw: String = conn
            .query_row("SELECT preview_manifest FROM elements WHERE slug = 'clip'", [], |row| row.get(0))
            .unwrap();
        let stamped: FeedPreviewManifest = serde_json::from_str(&raw).unwrap();
        assert_eq!(stamped.preview_dimensions().map(|d| (d.width, d.height)), Some((640, 360)));
        // The source's own size is not the artifact's and stays as it was.
        assert_eq!((stamped.width, stamped.height), (Some(1280), Some(720)));
    }

    #[test]
    fn sync_thumb_metadata_and_preview_queries_use_db_columns() {
        let conn = test_conn();
        collection_pages(&conn, &["design"]);
        upsert_element(&conn, &make_element("design-a", &["design"]), None).unwrap();
        upsert_element(&conn, &make_element("design-b", &["design"]), None).unwrap();

        let dir = tempfile::tempdir().unwrap();
        let png_thumb = dir.path().join("design-a.jpg");
        std::fs::write(&png_thumb, mine_core::domain::media_type::PNG_SIGNATURE).unwrap();
        let jpeg_thumb = dir.path().join("design-b.jpg");
        std::fs::write(&jpeg_thumb, [0xFF, 0xD8, 0xFF, 0x00]).unwrap();

        assert!(sync_thumb_metadata(&conn, "design-a", &png_thumb, None).unwrap());
        assert!(sync_thumb_metadata(&conn, "design-b", &jpeg_thumb, None).unwrap());

        let all = list_preview_elements(&conn).unwrap();
        assert_eq!(all.len(), 2);
        let all_by_slug = all
            .iter()
            .map(|item| (item.slug.clone(), item.thumb_format))
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(all_by_slug["design-a"], Some(ThumbFormat::Png));
        assert_eq!(all_by_slug["design-b"], Some(ThumbFormat::Jpeg));
        assert!(all.iter().all(|item| item.thumb_mtime > 0));

        let by_tag = list_preview_elements_by_tag(&conn).unwrap();
        let design = by_tag.get("design").unwrap();
        assert_eq!(design.len(), 2);
        let design_by_slug = design
            .iter()
            .map(|item| (item.slug.clone(), item.thumb_format))
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(design_by_slug["design-a"], Some(ThumbFormat::Png));
        assert_eq!(design_by_slug["design-b"], Some(ThumbFormat::Jpeg));

        let full_element = get_element(&conn, "design-a").unwrap().unwrap();
        assert_eq!(full_element.thumb_format, Some(ThumbFormat::Png));
        assert!(full_element.thumb_mtime > 0);

        assert!(clear_thumb_metadata(&conn, "design-a").unwrap());
        let cleared = list_preview_elements(&conn).unwrap();
        assert!(cleared.iter().all(|item| item.slug != "design-a"));
        assert!(cleared.iter().any(|item| item.slug == "design-b"));
    }

    #[test]
    fn backfill_missing_thumb_metadata_restores_legacy_preview_rows() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();

        let conn = test_conn();
        upsert_element(&conn, &make_element("legacy-thumb", &["design"]), None).unwrap();

        let before = list_preview_elements(&conn).unwrap();
        assert!(before.iter().all(|item| item.slug != "legacy-thumb"));

        std::fs::write(vault.thumb_path("legacy-thumb"), [0xFF, 0xD8, 0xFF, 0x00]).unwrap();

        let updated = backfill_missing_thumb_metadata(&conn, &vault).unwrap();
        assert_eq!(updated, 1);

        let after = list_preview_elements(&conn).unwrap();
        let legacy_after = after
            .iter()
            .find(|item| item.slug == "legacy-thumb")
            .unwrap();
        assert_eq!(legacy_after.thumb_format, Some(ThumbFormat::Jpeg));
        assert!(legacy_after.thumb_mtime > 0);
    }

    #[test]
    fn backfill_missing_preview_manifest_restores_legacy_social_video_rows() {
        let conn = test_conn();
        let mut element = make_element_full(
            "legacy-social-video",
            "article",
            Some("Tweet"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n<!-- tweet-video -->\n![](clip.mp4)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "legacy-social-video");

        conn.execute(
            "UPDATE elements SET preview_manifest = NULL, feed_playback = NULL WHERE slug = ?1",
            ["legacy-social-video"],
        )
        .unwrap();

        let updated = backfill_missing_preview_manifest(&conn).unwrap();
        assert_eq!(updated, 1);

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::VideoPoster);
        assert_eq!(manifest.tiles.len(), 1);
        assert!(manifest.tiles[0].is_video);
    }

    #[test]
    fn backfill_media_index_rebuilds_previews_of_media_named_with_a_hash() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(vault.root().join("Media")).unwrap();
        std::fs::write(vault.root().join("Media/Graph #touchdesigner (video 1).mp4"), b"video").unwrap();
        std::fs::create_dir_all(vault.thumbs_dir().join("Elements")).unwrap();
        let text_placeholder = vault.thumb_path("Elements/Graph #touchdesigner");
        std::fs::write(&text_placeholder, b"text placeholder").unwrap();
        let untouched = vault.thumb_path("Elements/Plain");
        std::fs::write(&untouched, b"a real preview").unwrap();

        let conn = test_conn();
        for (slug, body, element_kind) in [
            ("Elements/Graph #touchdesigner", "![[Graph #touchdesigner (video 1).mp4]]", "article"),
            ("Elements/Plain", "Just text", "article"),
        ] {
            conn.execute(
                "INSERT INTO elements (slug, frontmatter_type, element_kind, title, saved_at, body, media_index_version)
                 VALUES (?1, 'article', ?3, NULL, '2026-04-24T15:53:13Z', ?2, 5)",
                params![slug, body, element_kind],
            )
            .unwrap();
        }

        backfill_media_index(&conn, &vault).unwrap();

        assert!(!text_placeholder.exists(), "the placeholder is rebuilt, not adopted");
        assert!(untouched.exists());
        let (media_urls, state): (Option<String>, String) = conn
            .query_row(
                "SELECT media_urls, preview_state FROM elements WHERE slug = 'Elements/Graph #touchdesigner'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(media_urls.as_deref(), Some("[\"Media/Graph #touchdesigner (video 1).mp4\"]"));
        assert_eq!(state, "stale");
    }

    /// Everything the index derives from an element's body parse.
    type BodyDerived = (
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        i64,
    );

    fn body_derived(conn: &Connection, slug: &str) -> BodyDerived {
        conn.query_row(
            "SELECT frontmatter_type, element_kind, first_image, media_urls, media_dimensions,
                    preview_manifest, feed_playback, preview_text, media_index_version
             FROM elements WHERE slug = ?1",
            [slug],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                ))
            },
        )
        .unwrap()
    }

    /// Г1.3: stages 10 and 11 changed how a body is read (`CommonMark`
    /// destinations, one decoding). A note indexed by the previous parse and
    /// unchanged since holds that parse's derived data; on the next open the
    /// backfill derives it again, to what a fresh index holds, and drops the
    /// previews built from the old reading.
    #[test]
    fn backfill_media_index_rederives_notes_indexed_by_the_previous_parse() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        write_test_image(&vault, "image.jpg", 40, 30);
        write_test_image(&vault, "Foo (image 1).jpg", 20, 10);
        write_test_image(&vault, "a%20b.jpg", 10, 20);
        write_test_image(&vault, "a b.jpg", 30, 30);
        let element = "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n";
        let notes = [
            ("Titled", "![x](image.jpg \"title\")".to_string()),
            ("Parens", format!("{element}![x](Foo (image 1).jpg)")),
            ("Encoded", format!("{element}Text ![x](a%2520b.jpg)")),
            ("Plain", "Just text".to_string()),
        ];
        let fresh = test_conn();
        let conn = test_conn();
        for (slug, content) in &notes {
            let parsed =
                parse_markdown_document(slug, content, DateTime::new("2026-04-22T00:00:00Z").unwrap())
                    .unwrap();
            for target in [&fresh, &conn] {
                upsert_element_with_diagnostics(target, &parsed.element, Some(vault.root()), Some(&parsed.origin), None)
                    .unwrap();
            }
        }
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
        for (slug, _) in &notes {
            std::fs::write(vault.thumb_path(slug), b"old preview").unwrap();
        }
        // What the previous parse left in place.
        conn.execute(
            "UPDATE elements
             SET frontmatter_type = 'article', element_kind = 'article', first_image = 'stale',
                 media_urls = '[\"stale\"]', media_dimensions = NULL, preview_manifest = NULL,
                 preview_text = 'stale', media_index_version = 7
             WHERE slug != 'Plain'",
            [],
        )
        .unwrap();
        conn.execute("UPDATE elements SET media_index_version = 7 WHERE slug = 'Plain'", [])
            .unwrap();

        backfill_media_index(&conn, &vault).unwrap();

        for (slug, _) in &notes {
            assert_eq!(body_derived(&conn, slug), body_derived(&fresh, slug), "{slug}");
        }
        for slug in ["Titled", "Parens", "Encoded"] {
            assert!(!vault.thumb_path(slug).exists(), "{slug}: rebuilt, not adopted");
        }
        assert!(vault.thumb_path("Plain").exists(), "an unchanged reading keeps its preview");
    }

    /// Д1.5: the dependencies a note's source stamp records come from the
    /// parse that indexed it. After the backfill derives the element again, the
    /// file the new parse reads is a dependency: editing it is noticed by the
    /// next reconcile pass, which measures the element again and invalidates its
    /// preview, though the note itself never changed.
    #[test]
    fn backfill_media_index_records_the_dependencies_of_the_new_parse() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        write_test_image(&vault, "a b.jpg", 30, 30);
        std::fs::write(
            vault.root().join("Note.md"),
            "---\nsaved_at: 2026-04-22T00:00:00Z\n---\n![x](<a b.jpg> \"t\")\n",
        )
        .unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        // What an index built by the previous parse holds: older derived
        // data, and a source stamp whose dependency is a path that parse
        // read from the destination and that names no file.
        let stamp: String = conn
            .query_row("SELECT source_stamp FROM source_index_state WHERE slug = 'Note'", [], |row| {
                row.get(0)
            })
            .unwrap();
        let mut stamp: serde_json::Value = serde_json::from_str(&stamp).unwrap();
        stamp["dependencies"] =
            serde_json::json!([{ "vault_relative_path": "<a b.jpg> \"t\"", "file": null }]);
        conn.execute(
            "UPDATE source_index_state SET source_stamp = ?1 WHERE slug = 'Note'",
            [stamp.to_string()],
        )
        .unwrap();
        conn.execute(
            "UPDATE elements SET media_urls = '[\"stale\"]', media_dimensions = NULL,
                               preview_manifest = NULL, media_index_version = 7
             WHERE slug = 'Note'",
            [],
        )
        .unwrap();

        backfill_media_index(&conn, &vault).unwrap();
        let derived = || -> (Option<String>, String) {
            conn.query_row(
                "SELECT media_dimensions, preview_state FROM elements WHERE slug = 'Note'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
        };
        assert_eq!(derived().0.as_deref(), Some("{\"a b.jpg\":[30,30]}"));
        conn.execute(
            "UPDATE elements SET preview_state = 'ready' WHERE slug = 'Note'",
            [],
        )
        .unwrap();
        write_test_image(&vault, "a b.jpg", 60, 20);
        let edited = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        std::fs::File::options()
            .write(true)
            .open(vault.root().join("a b.jpg"))
            .unwrap()
            .set_modified(edited)
            .unwrap();

        let report = crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        assert_eq!(report.dependency_changed, ["Note"]);
        assert_eq!(derived(), (Some("{\"a b.jpg\":[60,20]}".to_string()), "stale".to_string()));
    }

    /// Г1.3: what the index derives from a body is pinned for the current
    /// `MEDIA_INDEX_VERSION`. A change to the parse changes the fingerprint;
    /// the version must rise with it, or unchanged notes keep the old
    /// derived data (`backfill_media_index` re-derives only older versions).
    #[test]
    fn the_body_parse_is_pinned_to_the_media_index_version() {
        const CORPUS: &[&str] = &[
            "![x](image.jpg \"title\")",
            "![x](image.jpg 'title') ![y](r.jpg (t))",
            "![x](<p q.jpg>) ![x](<a (b).jpg> \"t\")",
            "![x](Foo (image 1).jpg)",
            "![x](Bar%20%28image%202%29.jpg) ![x](esc\\(1\\).jpg)",
            "![x](photo%23tag.jpg) ![x](a%2520b.jpg) ![x](a.jpg#crop) ![x](a.jpg?v=2)",
            "![[Title (image 1).jpg]] ![[clip #tag (video 1).mp4|alt]] ![[broken\n![[ok.png]]",
            "Text ![](https://cdn.example.com/a%20b.jpg) [link](x.md) [[Note]]",
            "# Heading\n\n```\n![x](code.jpg)\n```\n\n    ![x](indented.jpg)\n\n`![x](span.jpg)`",
            "[![x](nested.jpg)](https://e.com) ![a][r]\n\n[r]: ref.jpg",
            "- item ![x](list.jpg)\n> quote ![[quoted.jpg]]",
            "",
            // Version 10: the only embed of a text without words of its own
            // is the element's media file, and a YouTube video line is no
            // medium of the text.
            "![[only.jpg]]\n",
            "# Title\n\n![[under-heading.jpg]]\n",
            "![[Note]]\n",
            "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n",
            "![](https://youtu.be/E_Mqf-Guuik)\n\n![[beside-video.mp4]]\n",
            "Text\n\n![](https://www.youtube.com/shorts/E_Mqf-Guuik)\n\n![x](after-video.jpg)",
        ];
        const PINNED: (i64, &str) = (10, "29062d8f8e76d194");
        let fallback = DateTime::new("2026-04-22T00:00:00Z").unwrap();
        let mut outputs = String::new();
        for body in CORPUS {
            let element = parse_markdown_document("Element", body, fallback.clone()).unwrap().element;
            let references: Vec<String> = body_media_references(body)
                .into_iter()
                .map(|reference| format!("{:?}:{}", reference.syntax, reference.source))
                .collect();
            let primary = primary_media(&element).map(|primary| (primary.reference, primary.origin));
            outputs.push_str(&format!(
                "{references:?}|{primary:?}|{}|{}|{:?}|{}|{:?}\n",
                element.frontmatter.frontmatter_type.as_str(),
                derive_element_kind(&element).as_str(),
                crate::domain::element::body_without_media_embeds(body),
                build_preview_text(&strip_first_markdown_h1(body), FEED_PREVIEW_TEXT_BUFFER_CHARS),
                body.lines().map(parse_inline_media_src).collect::<Vec<_>>(),
            ));
        }
        let fingerprint = crate::domain::element::compute_body_hash(&outputs);
        assert_eq!(
            (MEDIA_INDEX_VERSION, fingerprint.as_str()),
            PINNED,
            "the body parse changed: raise MEDIA_INDEX_VERSION and pin the new fingerprint\n{outputs}"
        );
    }

    #[test]
    fn backfill_media_index_rebuilds_stale_obsidian_attachment_paths() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(vault.root().join("Журнал")).unwrap();
        std::fs::create_dir_all(vault.root().join("Медиафайлы")).unwrap();
        write_test_image(
            &vault,
            "Медиафайлы/telegram-cloud-photo-size-2-5298783204590424341-x.jpg",
            388,
            340,
        );

        let conn = test_conn();
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, title, saved_at, body, first_image, media_urls, preview_manifest)
             VALUES (?1, 'article', '04.12.2025', '2025-12-04T00:00:00Z', ?2, ?3, ?4, ?5)",
            params![
                "Журнал/04.12.2025",
                "![[telegram-cloud-photo-size-2-5298783204590424341-x.jpg]]",
                "Журнал/telegram-cloud-photo-size-2-5298783204590424341-x.jpg",
                "[\"Журнал/telegram-cloud-photo-size-2-5298783204590424341-x.jpg\"]",
                "{\"kind\":\"image\",\"primary_preview_path\":\"Журнал/04.12.2025.jpg\",\"width\":null,\"height\":null,\"tiles\":[{\"source_path\":\"Журнал/telegram-cloud-photo-size-2-5298783204590424341-x.jpg\",\"preview_path\":null,\"width\":null,\"height\":null,\"is_video\":false,\"is_video_poster\":false}],\"overflow_count\":0}",
            ],
        )
        .unwrap();

        let updated = backfill_media_index(&conn, &vault).unwrap();
        assert_eq!(updated, 1);

        let (first_image, media_urls, media_dimensions, preview_manifest, media_index_version) = conn
            .query_row(
                "SELECT first_image, media_urls, media_dimensions, preview_manifest, media_index_version
                 FROM elements WHERE slug = 'Журнал/04.12.2025'",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                    ))
                },
            )
            .unwrap();

        assert_eq!(
            first_image.as_deref(),
            Some("Медиафайлы/telegram-cloud-photo-size-2-5298783204590424341-x.jpg")
        );
        assert_eq!(
            media_urls.as_deref(),
            Some("[\"Медиафайлы/telegram-cloud-photo-size-2-5298783204590424341-x.jpg\"]")
        );
        assert_eq!(
            media_dimensions.as_deref(),
            Some(
                "{\"Медиафайлы/telegram-cloud-photo-size-2-5298783204590424341-x.jpg\":[388,340]}"
            )
        );
        let manifest: FeedPreviewManifest =
            serde_json::from_str(preview_manifest.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Image);
        assert_eq!(
            manifest.tiles[0].source_path,
            "Медиафайлы/telegram-cloud-photo-size-2-5298783204590424341-x.jpg"
        );
        assert_eq!(manifest.tiles[0].width, Some(388));
        assert_eq!(manifest.tiles[0].height, Some(340));
        assert_eq!(media_index_version, Some(MEDIA_INDEX_VERSION));
    }

    #[test]
    fn backfill_media_index_repairs_legacy_metadata_only_remote_video_semantics() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let mut element = make_element_full(
            "design-talk-2026",
            "video",
            Some("The Future of Design Tools"),
            "2026-03-12T19:19:25Z",
            &[],
            "",
        );
        element.frontmatter.url = Some("https://youtube.com/watch?v=example1".to_string());
        upsert_element(&conn, &element, Some(vault.root())).unwrap();
        conn.execute(
            "UPDATE elements
             SET element_kind = 'media',
                 preview_state = 'ready',
                 preview_schema_version = 1,
                 media_index_version = ?2
             WHERE slug = ?1",
            params!["design-talk-2026", MEDIA_INDEX_VERSION - 1],
        )
        .unwrap();

        assert_eq!(backfill_media_index(&conn, &vault).unwrap(), 1);

        let (element_kind, preview_state, preview_manifest, preview_schema_version, media_index_version): (
            String,
            String,
            String,
            i64,
            i64,
        ) = conn
            .query_row(
                "SELECT element_kind, preview_state, preview_manifest, preview_schema_version, media_index_version
                 FROM elements WHERE slug = 'design-talk-2026'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
        let manifest: FeedPreviewManifest = serde_json::from_str(&preview_manifest).unwrap();
        assert_eq!(element_kind, "link");
        assert_eq!(preview_state, "stale");
        assert_eq!(manifest.kind, FeedPreviewKind::Text);
        assert!(manifest.primary_preview_path.is_none());
        assert!(manifest.tiles.is_empty());
        assert_eq!(preview_schema_version, PREVIEW_SCHEMA_VERSION);
        assert_eq!(media_index_version, MEDIA_INDEX_VERSION);
    }

    #[test]
    fn backfill_media_index_update_guard_skips_row_changed_after_snapshot() {
        // Isolates the `AND body_hash IS ?` guard that backfill_media_index
        // adds to its UPDATE. It models the race where a concurrent
        // full_scan/watcher reindexes the file (new body_hash + fresh derived
        // columns + version stamp) between backfill's snapshot SELECT and its
        // write: the stale write must become a no-op so the fresh row survives.
        let conn = test_conn();
        let element = make_element_full(
            "racy",
            "article",
            Some("Racy"),
            "2026-01-01T00:00:00Z",
            &[],
            "![](old.jpg)",
        );
        upsert_element(&conn, &element, None).unwrap();

        // The body_hash backfill would have captured in its snapshot.
        let snapshot_hash: Option<String> = conn
            .query_row(
                "SELECT body_hash FROM elements WHERE slug = 'racy'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(snapshot_hash.is_some());

        // A concurrent reindexer rewrites the row to newer content after the
        // snapshot was taken.
        conn.execute(
            "UPDATE elements
             SET media_urls = 'fresh', body_hash = 'reindexed-hash', media_index_version = ?1
             WHERE slug = 'racy'",
            params![MEDIA_INDEX_VERSION],
        )
        .unwrap();

        // The guarded UPDATE carrying the STALE snapshot hash must not fire.
        let changed = conn
            .execute(
                "UPDATE elements
                 SET media_urls = 'stale', media_index_version = ?2
                 WHERE slug = 'racy' AND body_hash IS ?1",
                params![snapshot_hash, MEDIA_INDEX_VERSION],
            )
            .unwrap();
        assert_eq!(changed, 0);

        let media_urls: Option<String> = conn
            .query_row(
                "SELECT media_urls FROM elements WHERE slug = 'racy'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(media_urls.as_deref(), Some("fresh"));

        // With the row's current hash the same guard permits the write, so a
        // non-racing backfill still updates normally.
        let changed = conn
            .execute(
                "UPDATE elements
                 SET media_urls = 'applied'
                 WHERE slug = 'racy' AND body_hash IS 'reindexed-hash'",
                [],
            )
            .unwrap();
        assert_eq!(changed, 1);
    }

    #[test]
    fn backfill_collection_index_rebuilds_memberships_from_mine_collections_only() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        std::fs::write(
            vault.element_path("Obsidian Tags"),
            "---\ntags: \"design typography\"\n---\nBody",
        )
        .unwrap();
        std::fs::write(
            vault.element_path("Mine Collections"),
            "---\ntags:\n  - design\nMine Collections:\n  - \"[[Design]]\"\n  - \"[[Типография]]\"\n---\nBody",
        )
        .unwrap();

        let conn = test_conn();
        collection_pages(&conn, &["design", "typography", "Design", "Типография"]);
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, title, saved_at, body)
             VALUES ('Obsidian Tags', 'article', 'Obsidian Tags', '2026-01-01T00:00:00Z', 'Body')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, title, saved_at, body)
             VALUES ('Mine Collections', 'article', 'Mine Collections', '2026-01-01T00:00:00Z', 'Body')",
            [],
        )
        .unwrap();
        let obsidian_id: i64 = conn
            .query_row(
                "SELECT id FROM elements WHERE slug = 'Obsidian Tags'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mine_id: i64 = conn
            .query_row(
                "SELECT id FROM elements WHERE slug = 'Mine Collections'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        for tag in ["design", "typography"] {
            conn.execute(
                "INSERT INTO element_tags (element_id, tag) VALUES (?1, ?2)",
                params![obsidian_id, tag],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO element_tags (element_id, tag) VALUES (?1, 'design')",
            [mine_id],
        )
        .unwrap();

        let updated = backfill_collection_index(&conn, &vault).unwrap();
        assert_eq!(updated, 2);
        assert!(get_tags_for_element(&conn, obsidian_id).unwrap().is_empty());
        assert_eq!(
            get_tags_for_element(&conn, mine_id).unwrap(),
            vec!["Design", "Типография"]
        );
        assert_eq!(backfill_collection_index(&conn, &vault).unwrap(), 0);
    }

    #[test]
    fn backfill_missing_feed_playback_restores_legacy_rows_with_existing_thumb_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let mut element = make_element_full(
            "legacy-feed-video",
            "video",
            Some("Demo"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("demo.mp4".to_string());
        element.frontmatter.width = Some(1280);
        element.frontmatter.height = Some(720);
        write_test_media(&vault, "demo.mp4", 256 * 1024);
        upsert_element(&conn, &element, Some(vault.root())).unwrap();
        sync_test_jpeg_thumb(&conn, "legacy-feed-video");

        conn.execute(
            "UPDATE elements SET feed_playback = NULL WHERE slug = ?1",
            ["legacy-feed-video"],
        )
        .unwrap();

        let updated = backfill_missing_feed_playback(&conn, &vault).unwrap();
        assert_eq!(updated, 1);

        let light = list_elements_light(&conn).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(playback.source_path, "demo.mp4");
        assert_eq!(playback.container, FeedPlaybackContainer::Mp4);
        assert_eq!(playback.profile, FeedPlaybackProfile::Standard);
    }

    #[test]
    fn backfill_missing_preview_text_restores_legacy_rows() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let path = vault.element_path("Gaming Platform/Встречи/12.04.2026 Встреча с Владом");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "## Мои задачи\n\n- [ ] Создать **plan.md** проекта").unwrap();
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, title, saved_at, body)
             VALUES (?1, 'article', ?1, '2026-01-01T00:00:00Z', ?2)",
            params![
                "Gaming Platform/Встречи/12.04.2026 Встреча с Владом",
                "## Мои задачи\n\n- [ ] Создать **plan.md** проекта"
            ],
        )
        .unwrap();

        let updated = backfill_missing_preview_text(&conn, &vault).unwrap();
        assert_eq!(updated, 1);

        let (title, display_title, fallback_label, preview_text, preview_text_cap) =
            conn.query_row(
                "SELECT title, display_title, fallback_label, preview_text, preview_text_cap FROM elements WHERE slug = ?1",
                ["Gaming Platform/Встречи/12.04.2026 Встреча с Владом"],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                    ))
                },
            )
            .unwrap();
        assert!(title.is_none());
        assert!(display_title.is_none());
        assert_eq!(
            fallback_label.as_deref(),
            Some("12.04.2026 Встреча с Владом")
        );
        assert_eq!(
            preview_text.as_deref(),
            Some("Мои задачи Создать plan.md проекта")
        );
        assert_eq!(
            preview_text_cap,
            Some(FEED_PREVIEW_TEXT_BUFFER_CHARS as i64)
        );
    }

    #[test]
    fn backfill_missing_preview_text_rebuilds_older_short_cap() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let body = format!(
            "## Notes\n\n{}",
            (0..180)
                .map(|i| format!("word{i}"))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let old_preview = build_preview_text(&body, 220);
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, title, saved_at, body, preview_text, preview_text_cap)
             VALUES ('notes', 'article', 'Notes', '2026-01-01T00:00:00Z', ?1, ?2, 220)",
            params![body, old_preview],
        )
        .unwrap();

        let updated = backfill_missing_preview_text(&conn, &vault).unwrap();
        assert_eq!(updated, 1);

        let (preview_text, preview_text_cap): (String, i64) = conn
            .query_row(
                "SELECT preview_text, preview_text_cap FROM elements WHERE slug = 'notes'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(preview_text.chars().count() > old_preview.chars().count());
        assert!(preview_text.chars().count() <= FEED_PREVIEW_TEXT_BUFFER_CHARS);
        assert_eq!(preview_text_cap, FEED_PREVIEW_TEXT_BUFFER_CHARS as i64);
    }

    #[test]
    fn backfill_missing_preview_text_skips_empty_legacy_slug() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, saved_at, body)
             VALUES ('', 'article', '2026-01-01T00:00:00Z', '# Empty')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO elements (slug, frontmatter_type, saved_at, body)
             VALUES ('valid', 'article', '2026-01-01T00:00:00Z', '# Valid')",
            [],
        )
        .unwrap();

        let updated = backfill_missing_preview_text(&conn, &vault).unwrap();

        let empty_preview: Option<String> = conn
            .query_row(
                "SELECT preview_text FROM elements WHERE slug = ''",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let valid_preview: Option<String> = conn
            .query_row(
                "SELECT preview_text FROM elements WHERE slug = 'valid'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(updated, 1);
        assert!(empty_preview.is_none());
        assert_eq!(valid_preview.as_deref(), Some(""));
    }

    #[test]
    fn combined_metadata_backfills_restore_feed_video_contract_for_legacy_rows() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let mut element = make_element_full(
            "legacy-contract-video",
            "article",
            Some("Tweet"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n<!-- tweet-video -->\n![](clip.mp4)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        write_test_media(&vault, "clip.mp4", 256 * 1024);
        upsert_element(&conn, &element, Some(vault.root())).unwrap();
        sync_test_jpeg_thumb(&conn, "legacy-contract-video");

        conn.execute(
            "UPDATE elements
             SET preview_manifest = NULL, feed_playback = NULL
             WHERE slug = ?1",
            ["legacy-contract-video"],
        )
        .unwrap();

        assert_eq!(backfill_missing_preview_manifest(&conn).unwrap(), 1);
        assert_eq!(backfill_missing_feed_playback(&conn, &vault).unwrap(), 1);

        let light = list_elements_light(&conn).unwrap();
        let manifest: FeedPreviewManifest =
            serde_json::from_str(light[0].preview_manifest.as_deref().unwrap()).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::VideoPoster);
        assert_eq!(playback.source_path, "clip.mp4");
        assert_eq!(playback.poster_preview_path, "legacy-contract-video.jpg");
        // The inline clip has no extracted dimensions, so the restored
        // descriptor streams as heavy rather than buffering an unknown frame
        // size in memory.
        assert_eq!(playback.profile, FeedPlaybackProfile::Heavy);
    }

    #[test]
    fn backfill_missing_feed_playback_skips_multi_media_social_rows() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let mut element = make_element_full(
            "legacy-multi-social",
            "article",
            Some("Tweet"),
            "2026-01-01T00:00:00Z",
            &[],
            "hello\n<!-- tweet-video -->\n![](clip.mp4)\n![](still.jpg)",
        );
        element.frontmatter.url = Some("https://x.com/user/status/1".to_string());
        write_test_media(&vault, "clip.mp4", 256 * 1024);
        write_test_media(&vault, "still.jpg", 64 * 1024);
        upsert_element(&conn, &element, Some(vault.root())).unwrap();
        sync_test_jpeg_thumb(&conn, "legacy-multi-social");

        conn.execute(
            "UPDATE elements SET feed_playback = NULL WHERE slug = ?1",
            ["legacy-multi-social"],
        )
        .unwrap();

        assert_eq!(backfill_missing_feed_playback(&conn, &vault).unwrap(), 0);

        let light = list_elements_light(&conn).unwrap();
        assert_eq!(light[0].feed_playback, None);
    }

    #[test]
    fn upsert_element_with_vault_root_marks_large_but_valid_videos_as_heavy_profile() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let mut element = make_element_full(
            "heavy-feed-video",
            "video",
            Some("Heavy clip"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("heavy.mp4".to_string());
        element.frontmatter.width = Some(4096);
        element.frontmatter.height = Some(1956);
        write_test_media(&vault, "heavy.mp4", 24 * 1024 * 1024);

        upsert_element(&conn, &element, Some(vault.root())).unwrap();
        sync_test_jpeg_thumb(&conn, "heavy-feed-video");

        let light = list_elements_light(&conn).unwrap();
        let playback: FeedPlaybackDescriptor =
            serde_json::from_str(light[0].feed_playback.as_deref().unwrap()).unwrap();
        assert_eq!(playback.profile, FeedPlaybackProfile::Heavy);
    }

    /// Classify a dedicated video of `size_bytes` with in-limits dimensions, so
    /// only the byte budget decides between the standard and heavy profiles.
    fn profile_for_video_of_size(size_bytes: usize) -> Option<FeedPlaybackProfile> {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("clip.mp4"), vec![0u8; size_bytes]).unwrap();
        feed_autoplay_profile_for_source(Some(dir.path()), "clip.mp4", SourceDimensions::new(1280, 720))
    }

    #[test]
    fn feed_playback_profile_is_standard_at_byte_budget_boundary() {
        assert_eq!(
            profile_for_video_of_size(24 * 1024 * 1024),
            Some(FeedPlaybackProfile::Standard),
        );
    }

    #[test]
    fn video_whose_contents_are_in_icloud_never_autoplays() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Mine");
        std::fs::create_dir_all(&root).unwrap();
        let clip = root.join("clip.mp4");
        std::fs::write(&clip, vec![0u8; 1024]).unwrap();

        // Present and playable while its contents are on disk.
        assert_eq!(
            feed_autoplay_profile_for_source(
                Some(&root),
                "clip.mp4",
                SourceDimensions::new(1280, 720)
            ),
            Some(FeedPlaybackProfile::Standard)
        );

        // iCloud takes the contents away (`SF_DATALESS`, which only the kernel
        // sets). iCloud has no partial materialization, so a <video src>
        // would pull the whole clip down just to scroll past it.
        crate::storage::cloud_files::test_seam::mark_offloaded(&clip);

        assert_eq!(
            feed_autoplay_profile_for_source(
                Some(&root),
                "clip.mp4",
                SourceDimensions::new(1280, 720)
            ),
            None,
            "offloaded contents must fall back to a poster instead of autoplaying"
        );
    }

    /// Е5.2: a sparse file has the old signature of an evicted one (its full
    /// size, no elements) and is a local file.
    #[test]
    fn a_sparse_file_is_not_treated_as_offloaded() {
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("big.mp4");
        let file = std::fs::File::create(&clip).unwrap();
        file.set_len(200 * 1024 * 1024).unwrap();
        drop(file);

        // Treating it as offloaded would silently remove autoplay from
        // ordinary local video.
        assert_eq!(
            feed_autoplay_profile_for_source(
                Some(dir.path()),
                "big.mp4",
                SourceDimensions::new(1920, 1080)
            ),
            Some(FeedPlaybackProfile::Heavy)
        );
    }

    #[test]
    fn feed_playback_profile_is_heavy_one_byte_over_budget() {
        assert_eq!(
            profile_for_video_of_size(24 * 1024 * 1024 + 1),
            Some(FeedPlaybackProfile::Heavy),
        );
    }

    #[test]
    fn feed_playback_profile_is_heavy_for_oversized_but_decodable_video() {
        // 65 MiB used to be hard-cut to None; it is now a playable heavy source.
        assert_eq!(
            profile_for_video_of_size(65 * 1024 * 1024),
            Some(FeedPlaybackProfile::Heavy),
        );
    }

    #[test]
    fn feed_playback_profile_is_none_for_pixel_excessive_video() {
        // Pixel hard caps survive the byte-cap removal: a 6000px source that a
        // decoder cannot handle stays disqualified regardless of file size.
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("clip.mp4"), vec![0u8; 1024]).unwrap();
        assert_eq!(
            feed_autoplay_profile_for_source(Some(dir.path()), "clip.mp4", SourceDimensions::new(6000, 6000)),
            None,
        );
    }

    #[test]
    fn backfill_missing_feed_playback_clears_descriptor_for_evicted_source() {
        let dir = tempfile::tempdir().unwrap();
        let vault = crate::domain::vault::VaultLayout::new(dir.path().to_path_buf());
        let conn = test_conn();
        let mut element = make_element_full(
            "evicted-video",
            "video",
            Some("Clip"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("gone.mp4".to_string());
        element.frontmatter.width = Some(1280);
        element.frontmatter.height = Some(720);
        // Derive without a vault root so a descriptor is stored from dimensions
        // alone, without the file existing on disk.
        upsert_element(&conn, &element, None).unwrap();
        sync_test_jpeg_thumb(&conn, "evicted-video");

        let before = list_elements_light(&conn).unwrap();
        assert!(before[0].feed_playback.is_some());

        // The source never materializes in the vault: stat() fails, so the
        // descriptor is dropped rather than downgraded to a heavy profile.
        assert_eq!(backfill_missing_feed_playback(&conn, &vault).unwrap(), 1);

        let after = list_elements_light(&conn).unwrap();
        assert_eq!(after[0].feed_playback, None);
    }

    // ── resolve_unique_slug ─────────────────────────────────────────────

    #[test]
    fn resolve_unique_slug_no_conflict() {
        let conn = test_conn();
        let slug = resolve_unique_slug(&conn, "fresh").unwrap();
        assert_eq!(slug, "fresh");
    }

    #[test]
    fn resolve_unique_slug_with_conflict() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("taken", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "taken").unwrap();
        assert_eq!(slug, "taken (2)");
    }

    #[test]
    fn resolve_unique_slug_multiple_conflicts() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("doc", &[]), None).unwrap();
        upsert_element(&conn, &make_element("doc (2)", &[]), None).unwrap();
        upsert_element(&conn, &make_element("doc (3)", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "doc").unwrap();
        assert_eq!(slug, "doc (4)");
    }

    #[test]
    fn resolve_unique_slug_fills_first_gap() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("note", &[]), None).unwrap();
        upsert_element(&conn, &make_element("note (2)", &[]), None).unwrap();
        upsert_element(&conn, &make_element("note (4)", &[]), None).unwrap();
        upsert_element(&conn, &make_element("note-archive", &[]), None).unwrap();

        let slug = resolve_unique_slug(&conn, "note").unwrap();
        assert_eq!(slug, "note (3)");
    }

    #[test]
    fn resolve_unique_slug_ignores_legacy_kebab_suffix() {
        // Pre-Phase-18.D files with `-N` kebab suffix must not be counted
        // as parenthetical suffix owners, so the new sequence starts at (2).
        let conn = test_conn();
        upsert_element(&conn, &make_element("clip", &[]), None).unwrap();
        upsert_element(&conn, &make_element("clip-2", &[]), None).unwrap();
        upsert_element(&conn, &make_element("clip-3", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "clip").unwrap();
        assert_eq!(slug, "clip (2)");
    }

    // ── resolve_unique_slug: LIKE pattern safety ────────────────────────

    #[test]
    fn resolve_unique_slug_with_percent_does_not_match_unrelated_slugs() {
        // A raw slug "50%" must NOT match "50abc-5" via LIKE wildcard expansion.
        let conn = test_conn();
        upsert_element(&conn, &make_element("50abc-5", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "50%").unwrap();
        // No conflict: "50%" itself is not in DB and "50abc-5" is unrelated.
        assert_eq!(slug, "50%");
    }

    #[test]
    fn resolve_unique_slug_with_percent_still_detects_literal_conflict() {
        // If the raw slug "50%" itself exists, collision must still be detected.
        let conn = test_conn();
        upsert_element(&conn, &make_element("50%", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "50%").unwrap();
        assert_eq!(slug, "50% (2)");
    }

    #[test]
    fn resolve_unique_slug_with_underscore_is_literal() {
        // Underscore is a LIKE single-char wildcard; must be escaped.
        let conn = test_conn();
        upsert_element(&conn, &make_element("foo_bar", &[]), None).unwrap();
        upsert_element(&conn, &make_element("fooXbar (2)", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "foo_bar").unwrap();
        // Only the literal "foo_bar" and "foo_bar (N)" may count; "fooXbar (2)" does not.
        assert_eq!(slug, "foo_bar (2)");
    }

    #[test]
    fn resolve_unique_slug_with_backslash_is_literal() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("path\\segment", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "path\\segment").unwrap();
        assert_eq!(slug, "path\\segment (2)");
    }

    #[test]
    fn resolve_unique_slug_with_unicode_and_spaces() {
        let conn = test_conn();
        upsert_element(&conn, &make_element("Закат в Токио", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "Закат в Токио").unwrap();
        assert_eq!(slug, "Закат в Токио (2)");
    }

    #[test]
    fn resolve_unique_slug_with_parentheses_in_base() {
        // Base contains parens from user content; suffix still appends
        // as a new parenthetical group.
        let conn = test_conn();
        upsert_element(&conn, &make_element("Note (draft)", &[]), None).unwrap();
        let slug = resolve_unique_slug(&conn, "Note (draft)").unwrap();
        assert_eq!(slug, "Note (draft) (2)");
    }

    // ── normalize_local_markdown_url (18.F.2) ───────────────────────────

    #[test]
    fn normalize_url_decodes_local_percent_encoded_parens_and_spaces() {
        let encoded = "Title%20%28image%201%29.jpg";
        assert_eq!(normalize_local_markdown_url(encoded), "Title (image 1).jpg");
    }

    #[test]
    fn normalize_url_decodes_cyrillic_names() {
        let encoded = "Закат%20%28image%201%29.jpg";
        assert_eq!(normalize_local_markdown_url(encoded), "Закат (image 1).jpg");
    }

    #[test]
    fn normalize_url_passes_remote_urls_through_unchanged() {
        // Remote URLs may have legitimate percent-encoded query strings
        // that must survive unchanged.
        let url = "https://cdn.example.com/path?x=%20y&z=%28";
        assert_eq!(normalize_local_markdown_url(url), url);
    }

    #[test]
    fn normalize_url_is_noop_for_plain_ascii_names() {
        assert_eq!(normalize_local_markdown_url("photo.jpg"), "photo.jpg");
    }

    #[test]
    fn extract_media_urls_decodes_local_filenames() {
        let body = "![](Title%20%28image%201%29.jpg)\n\nsome text\n\n\
                    ![](Other%20%28video%201%29.mp4)";
        let element = media_test_element(body);
        let json = extract_media_urls(&element, None).unwrap();
        assert_eq!(json, "[\"Title (image 1).jpg\",\"Other (video 1).mp4\"]");
    }

    #[test]
    fn extract_first_image_decodes_local_filename() {
        let body = "prelude\n\n![alt](Title%20%28image%201%29.jpg)\n\nend";
        let element = media_test_element(body);
        assert_eq!(
            extract_first_image(&element, None),
            Some("Title (image 1).jpg".to_string())
        );
    }

    #[test]
    fn extract_media_urls_preserves_remote_encoded_urls() {
        let body = "![](https://cdn.example.com/path%20with%20space.jpg)";
        let element = media_test_element(body);
        let json = extract_media_urls(&element, None).unwrap();
        assert_eq!(
            json,
            "[\"https://cdn.example.com/path%20with%20space.jpg\"]"
        );
    }

    // ── Wikilink syntax parsing (18.H.1) ────────────────────────────────

    #[test]
    fn extract_media_urls_reads_wikilink() {
        let body = "intro\n\n![[Title (image 1).jpg]]\n\nmore text";
        let element = media_test_element(body);
        let json = extract_media_urls(&element, None).unwrap();
        assert_eq!(json, "[\"Title (image 1).jpg\"]");
    }

    #[test]
    fn extract_media_urls_resolves_obsidian_wikilink_attachment_by_basename() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(vault.root().join("Библиотека/images/images")).unwrap();
        std::fs::write(vault.root().join("Библиотека/images/images/01.jpg"), b"img").unwrap();
        let element = make_element_full(
            "Библиотека/Азбука",
            "article",
            None,
            "2026-01-15T12:00:00Z",
            &[],
            "![[01.jpg]]",
        );

        let mut resolver = media_refs::MediaResolver::new(&vault);
        let json = extract_media_urls(&element, Some(&mut resolver)).unwrap();

        assert_eq!(json, "[\"Библиотека/images/images/01.jpg\"]");
    }

    #[test]
    fn extract_media_urls_reads_wikilink_with_alt() {
        let body = "![[Title (image 1).jpg|a caption]]";
        let element = media_test_element(body);
        let json = extract_media_urls(&element, None).unwrap();
        assert_eq!(json, "[\"Title (image 1).jpg\"]");
    }

    #[test]
    fn extract_media_urls_reads_mixed_wikilink_and_markdown() {
        // Both syntaxes in one body; order preserved.
        let body = "![[Note (image 1).png]]\n\ncontext\n\n\
                    ![](https://cdn.example.com/remote.jpg)\n\n\
                    ![[Other (video 1).mp4]]";
        let element = media_test_element(body);
        let json = extract_media_urls(&element, None).unwrap();
        assert_eq!(
            json,
            "[\"Note (image 1).png\",\"https://cdn.example.com/remote.jpg\",\"Other (video 1).mp4\"]"
        );
    }

    #[test]
    fn extract_first_image_picks_wikilink_when_first() {
        let body = "![[First (image 1).jpg]]\n\n![](later.png)";
        let element = media_test_element(body);
        assert_eq!(
            extract_first_image(&element, None),
            Some("First (image 1).jpg".to_string())
        );
    }

    #[test]
    fn extract_first_image_picks_markdown_when_first() {
        let body = "![alt](early.png)\n\n![[Later (image 1).jpg]]";
        let element = media_test_element(body);
        assert_eq!(
            extract_first_image(&element, None),
            Some("early.png".to_string())
        );
    }

    #[test]
    fn extract_ignores_malformed_wikilink_without_closing() {
        let body = "![[Unclosed wikilink";
        let element = media_test_element(body);
        assert_eq!(extract_media_urls(&element, None), None);
    }

    #[test]
    fn extract_ignores_empty_wikilink() {
        let body = "![[]] and ![[  ]]";
        let element = media_test_element(body);
        assert_eq!(extract_media_urls(&element, None), None);
    }

    // ── FTS5 escaping ───────────────────────────────────────────────────

    #[test]
    fn search_with_special_characters_does_not_error() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "test",
                "article",
                Some("Hello World"),
                "2026-01-01T00:00:00Z",
                &[],
                "body",
            ),
            None,
        )
        .unwrap();

        // These would cause FTS5 syntax errors without escaping
        for query_text in &["\"quoted\"", "hello*world", "(parens)", "a OR b", "prefix*"] {
            let query = SearchQuery {
                text: query_text.to_string(),
                filters: vec![],
            };
            let result = search_elements(&conn, &query);
            assert!(result.is_ok(), "query '{}' should not error", query_text);
        }
    }

    // ── channels ─────────────────────────────────────────────────────────

    #[test]
    fn upsert_and_list_channels() {
        let conn = test_conn();
        let dt = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        let ch = Channel::new("design", dt).unwrap();
        let id = upsert_channel(&conn, &ch).unwrap();
        assert!(id > 0);

        let channels = list_channels(&conn).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].tag, "design");
    }

    #[test]
    fn upsert_channel_updates_existing() {
        let conn = test_conn();
        let dt = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        let ch1 = Channel::new("design", dt.clone()).unwrap();
        upsert_channel(&conn, &ch1).unwrap();

        let mut ch2 = Channel::new("design", dt).unwrap();
        ch2.legacy_position = Some(5);
        upsert_channel(&conn, &ch2).unwrap();

        let channels = list_channels(&conn).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].legacy_position, Some(5));
        // The place in the shown order, not the page's field.
        assert_eq!(channels[0].position, 0);
    }

    #[test]
    fn list_channels_preserves_distinct_human_collection_refs() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO channels (tag, title, description, color, icon, position, created_at)
             VALUES (?1, ?2, NULL, NULL, NULL, ?3, ?4)",
            params!["Красивый веб", "Human", 0i64, "2026-01-01T00:00:00Z"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO channels (tag, title, description, color, icon, position, created_at)
             VALUES (?1, ?2, NULL, NULL, NULL, ?3, ?4)",
            params!["красивый-веб", "Kebab", 5i64, "2026-01-01T00:00:00Z"],
        )
        .unwrap();

        let channels = list_channels(&conn).unwrap();
        assert_eq!(channels.len(), 2);
        assert_eq!(channels[0].tag, "Красивый веб");
        assert_eq!(channels[1].tag, "красивый-веб");
    }

    #[test]
    fn upsert_channel_from_element_preserves_filename_collection_ref() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO channels (tag, title, description, color, icon, position, created_at)
             VALUES (?1, ?2, NULL, NULL, NULL, ?3, ?4)",
            params!["Красивый веб", "Legacy Alias", 0i64, "2026-01-01T00:00:00Z"],
        )
        .unwrap();

        let mut element = make_element_full(
            "Красивый веб",
            "channel",
            Some("Красивый веб"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.position = Some(3);
        let facts = PageOrderFacts { saved_at: None, legacy_position: Some(3) };
        upsert_channel_from_element(&conn, &element, &facts).unwrap();

        let channels = list_channels(&conn).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].tag, "Красивый веб");
        assert_eq!(channels[0].legacy_position, Some(3));

        let human_ref_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM channels WHERE tag = ?1",
                ["Красивый веб"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(human_ref_count, 1);
    }

    #[test]
    fn remove_channel_existing() {
        let conn = test_conn();
        let dt = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        let ch = Channel::new("design", dt).unwrap();
        upsert_channel(&conn, &ch).unwrap();
        assert!(remove_channel(&conn, "design").unwrap());
        assert!(list_channels(&conn).unwrap().is_empty());
    }

    #[test]
    fn remove_channel_nonexistent() {
        let conn = test_conn();
        assert!(!remove_channel(&conn, "nope").unwrap());
    }

    /// Without an order file the rows follow the pages' `position`
    /// (SPEC_COLLECTION_ORDER.md, КП4, step 5), and `position` is the place
    /// from `0` without gaps (КП11).
    #[test]
    fn channels_ordered_by_legacy_position_without_a_file() {
        let conn = test_conn();
        let dt = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        for (name, position) in [("beta", 9), ("alpha", 4), ("gamma", -2)] {
            let mut channel = Channel::new(name, dt.clone()).unwrap();
            channel.legacy_position = Some(position);
            upsert_channel(&conn, &channel).unwrap();
        }

        let channels = list_channels(&conn).unwrap();
        let placed: Vec<(&str, i64)> = channels.iter().map(|c| (c.tag.as_str(), c.position)).collect();
        assert_eq!(placed, vec![("gamma", 0), ("alpha", 1), ("beta", 2)]);
    }

    /// КП11: the order file places every row, a row it does not know first;
    /// a removed row closes its gap; a rename this Mac saw keeps the place.
    #[test]
    fn the_order_file_places_every_collection() {
        let conn = test_conn();
        let dt = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        for name in ["A", "B", "C"] {
            upsert_channel(&conn, &Channel::new(name, dt.clone()).unwrap()).unwrap();
        }
        let order = mine_core::domain::collection_order::parse(
            br#"{"version":1,"collections":[{"name":"C"},{"name":"A"},{"name":"B"}]}"#,
        )
        .unwrap();
        apply_collection_order(&conn, Some(&order)).unwrap();
        let placed = |conn: &Connection| -> Vec<(String, i64)> {
            list_channels(conn).unwrap().into_iter().map(|c| (c.tag, c.position)).collect()
        };
        assert_eq!(placed(&conn), [("C".into(), 0), ("A".into(), 1), ("B".into(), 2)]);

        let mut fresh = Channel::new("New", dt.clone()).unwrap();
        fresh.page_saved_at = Some(DateTime::new("2026-11-24T00:00:00Z").unwrap());
        upsert_channel(&conn, &fresh).unwrap();
        assert_eq!(placed(&conn)[0], ("New".into(), 0));

        remove_channel(&conn, "A").unwrap();
        assert_eq!(
            placed(&conn),
            [("New".into(), 0), ("C".into(), 1), ("B".into(), 2)]
        );

        record_collection_rename(&conn, "C", "Renamed").unwrap();
        remove_channel(&conn, "C").unwrap();
        upsert_channel(&conn, &Channel::new("Renamed", dt).unwrap()).unwrap();
        assert_eq!(
            placed(&conn),
            [("New".into(), 0), ("Renamed".into(), 1), ("B".into(), 2)]
        );
        assert_eq!(pending_collection_renames(&conn).unwrap(), [("C".into(), "Renamed".into())]);
    }
}
