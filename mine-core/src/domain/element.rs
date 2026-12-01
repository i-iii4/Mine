// Element: the shared, portable core data type of Mine.
//
// An element represents a single piece of content saved by the user.
// On disk, it is a `.md` file with YAML frontmatter + an optional media file.
//
// This module contains pure business logic: types, parsing, validation.
// No dependencies on Tauri, SQLite, or filesystem.
//
// Contract: SPEC_ELEMENT.md

use std::ops::Range;

use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use serde_yaml::Value;
use thiserror::Error;

use crate::domain::collection::{
    collection_ref_from_canonical_value, collection_wikilink_value, MINE_COLLECTIONS_FIELD,
};
use crate::domain::markdown_link::{
    inline_link_at, inline_links_outside_code, local_destination_path,
    reference_definition_destinations, unescape_destination, wikilinks_outside_code,
};
use crate::links::LinkSyntax;
use crate::domain::source_patch::{frontmatter_bounds, FrontmatterBounds};
use crate::domain::video_source::{parse_youtube_source, YoutubeSource};

/// How `parse_markdown_document` read a note: without front matter, as an
/// implicit article.
pub const FOREIGN_MARKDOWN_ORIGIN: &str = "foreign_markdown";
/// With front matter, its type derived from the body.
pub const PARTIAL_FRONTMATTER_ORIGIN: &str = "partial_frontmatter";
/// With front matter that does not parse, as an implicit article.
pub const MALFORMED_FRONTMATTER_ORIGIN: &str = "malformed_frontmatter";

pub const MINE_RELATED_NOTES_FIELD: &str = "Mine Related Notes";
pub const MINE_SOURCE_MEDIA_FIELD: &str = "Mine Source Media";
/// The covers of the YouTube videos the text embeds, as links to their files
/// (SPEC_NOTE_BODY_CONTENT.md, МТ11.5).
pub const MINE_VIDEO_COVERS_FIELD: &str = "Mine Video Covers";
const MAX_FILENAME_STEM_CHARS: usize = 100;
const MAX_FILENAME_STEM_NFD_BYTES: usize = 220;

/// Indexed feed preview buffer, not the final visual clamp.
///
/// The frontend currently shows up to 8 article-preview lines without media.
/// At the widest one-column element (~512 CSS px, ~478 px inner text width), a
/// conservative 5 px average glyph width yields ~765 chars. Keep the indexed
/// buffer near that derived upper bound so the frontend, not SQLite payload
/// truncation, decides the final visible cutoff.
pub const FEED_PREVIEW_TEXT_BUFFER_CHARS: usize = 768;

// ─── Errors ─────────────────────────────────────────────────────────────────

#[derive(Debug, Error)]
pub enum ElementFileError {
    /// Frontmatter is empty (only whitespace or nothing between --- markers).
    #[error("empty frontmatter: no content between --- markers")]
    EmptyFrontmatter,

    /// Invalid YAML syntax.
    #[error("invalid YAML: {source}")]
    YamlParse {
        #[from]
        source: serde_yaml::Error,
    },

    /// A required field is missing from frontmatter.
    #[error("missing required field: {field}")]
    MissingRequiredField { field: &'static str },

    /// The `type` field has an unrecognized value.
    #[error("invalid frontmatter type: \"{value}\"")]
    InvalidFrontmatterType { value: String },

    /// The `saved_at` field is not a valid ISO 8601 date/time.
    #[error("invalid date/time: \"{value}\"")]
    InvalidDateTime { value: String },

    /// A tag value is not a string (e.g. tags is a scalar instead of a list).
    #[error("invalid tag value: expected array of strings")]
    InvalidTagValue,

    /// No `---` markers found in the file content.
    #[error("no frontmatter markers (---) found")]
    NoFrontmatter,

    /// Only an opening `---` marker found, no closing one.
    #[error("unclosed frontmatter: missing closing ---")]
    UnclosedFrontmatter,

    /// The slug (file name without extension) is empty.
    #[error("empty slug")]
    EmptySlug,

    /// The fenced frontmatter is YAML but not a set of properties.
    #[error("frontmatter is not a mapping of properties")]
    MalformedFrontmatter,
}

// ─── Types ──────────────────────────────────────────────────────────────────

/// The type of content an element represents.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum FrontmatterType {
    Image,
    Article,
    Link,
    Video,
    File,
    Channel,
}

impl FrontmatterType {
    /// Parse a string into a FrontmatterType.
    /// Accepts: "image", "article", "link", "video", "file".
    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Result<Self, ElementFileError> {
        match s {
            "image" => Ok(Self::Image),
            "article" => Ok(Self::Article),
            "link" => Ok(Self::Link),
            "video" => Ok(Self::Video),
            "file" => Ok(Self::File),
            "channel" => Ok(Self::Channel),
            other => Err(ElementFileError::InvalidFrontmatterType {
                value: other.to_string(),
            }),
        }
    }

    /// Return the canonical string representation.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Article => "article",
            Self::Link => "link",
            Self::Video => "video",
            Self::File => "file",
            Self::Channel => "channel",
        }
    }
}

/// Runtime element category derived from the Markdown document shape.
///
/// `type` remains legacy source metadata in frontmatter. Feed/detail rendering
/// should use this derived category instead. Body shape remains primary, while
/// ownership metadata distinguishes bodyless media from metadata-only links.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ElementKind {
    Article,
    Media,
    Link,
    Channel,
}

impl ElementKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Article => "article",
            Self::Media => "media",
            Self::Link => "link",
            Self::Channel => "channel",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "article" => Some(Self::Article),
            "media" => Some(Self::Media),
            "link" => Some(Self::Link),
            "channel" => Some(Self::Channel),
            _ => None,
        }
    }
}

/// An ISO 8601 date/time string, validated on construction.
///
/// Accepted formats:
/// - `2026-02-26T14:30:00Z`
/// - `2026-02-26T14:30:00+03:00`
/// - `2026-02-26` (date only)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateTime(String);

impl DateTime {
    /// Create a new DateTime, validating the format.
    pub fn new(value: &str) -> Result<Self, ElementFileError> {
        if validate_iso8601(value) {
            Ok(Self(value.to_string()))
        } else {
            Err(ElementFileError::InvalidDateTime {
                value: value.to_string(),
            })
        }
    }

    /// Return the inner string.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Parsed YAML frontmatter from a `.md` element file.
#[derive(Debug, Clone, PartialEq)]
pub struct Frontmatter {
    pub frontmatter_type: FrontmatterType,
    pub title: Option<String>,
    pub description: Option<String>,
    pub url: Option<String>,
    pub file: Option<String>,
    pub thumbnail: Option<String>,
    /// The cover files of the YouTube videos the text embeds, each as the
    /// target of its link; a cover is paired with its video by the video
    /// identifier in the file name (`video_source::video_cover_id`).
    pub video_covers: Vec<String>,
    pub tags: Vec<String>,
    pub related_notes: Vec<String>,
    pub source_media: Option<String>,
    pub saved_at: DateTime,
    pub source: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub author: Option<String>,
    // Channel-specific fields
    /// Manual order of a collection page; signed (`Channel::position`).
    pub position: Option<i64>,
    pub color: Option<String>,
    pub icon: Option<String>,
}

/// A complete element: frontmatter + body + file identity.
#[derive(Debug, Clone, PartialEq)]
pub struct ElementFile {
    /// The `.md` file name without extension (e.g. "sunset-tokyo").
    pub slug: String,
    /// Parsed frontmatter.
    pub frontmatter: Frontmatter,
    /// Body text after the frontmatter. May be empty.
    pub body: String,
}

/// Compatibility metadata returned by the permissive Markdown parser.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedElementFile {
    pub element: ElementFile,
    pub origin: String,
    pub index_warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DerivedTitleFields {
    pub content_heading: Option<String>,
    pub legacy_title: Option<String>,
    pub display_title: Option<String>,
    pub fallback_label: String,
}

// ─── Public API ─────────────────────────────────────────────────────────────

/// Parse a YAML string into a Frontmatter struct.
pub fn parse_frontmatter(yaml: &str) -> Result<Frontmatter, ElementFileError> {
    if yaml.trim().is_empty() {
        return Err(ElementFileError::EmptyFrontmatter);
    }

    let value: Value = serde_yaml::from_str(yaml)?;

    // `type` is dead for elements (decision 044): the only value still read is
    // `channel`, the collection-page marker — an empty collection in a flat
    // vault is recognisable by nothing else. Any other value, or none, is a
    // placeholder here; the real type is derived from content once the body
    // is known (`derive_frontmatter_type`).
    let frontmatter_type = match value.get("type").and_then(yaml_value_to_string) {
        Some(ref t) if t == "channel" => FrontmatterType::Channel,
        _ => FrontmatterType::Article,
    };

    // saved_at (required)
    let saved_val = value
        .get("saved_at")
        .ok_or(ElementFileError::MissingRequiredField { field: "saved_at" })?;
    let saved_str = yaml_value_to_string(saved_val)
        .ok_or(ElementFileError::MissingRequiredField { field: "saved_at" })?;
    let saved_at = DateTime::new(&saved_str)?;

    // Optional string fields
    let title = get_opt_string(&value, "title");
    let description = get_opt_string(&value, "description");
    let url = get_opt_string(&value, "url");
    let file = get_opt_string(&value, "file").and_then(|raw| normalize_attachment_reference(&raw));
    let thumbnail = get_opt_string(&value, "thumbnail");
    let video_covers = parse_video_covers(&value);
    let source = get_opt_string(&value, "source");
    let author = get_opt_string(&value, "author");

    // Optional numeric fields
    let width = get_opt_u64(&value, "width").map(|n| n as u32);
    let height = get_opt_u64(&value, "height").map(|n| n as u32);

    // Channel-specific fields
    let position = get_opt_i64(&value, "position");
    let color = get_opt_string(&value, "color");
    let icon = get_opt_string(&value, "icon");

    // Mine collections (optional, canonical `Mine Collections` wikilinks only)
    let tags = parse_collections(&value)?;
    let related_notes = parse_related_notes(&value);
    let source_media = get_opt_string(&value, MINE_SOURCE_MEDIA_FIELD);

    Ok(Frontmatter {
        frontmatter_type,
        title,
        description,
        url,
        file,
        thumbnail,
        video_covers,
        tags,
        related_notes,
        source_media,
        saved_at,
        source,
        width,
        height,
        author,
        position,
        color,
        icon,
    })
}

/// Parse full `.md` file content into an Element.
pub fn parse_element(slug: &str, content: &str) -> Result<ElementFile, ElementFileError> {
    if slug.is_empty() {
        return Err(ElementFileError::EmptySlug);
    }

    let mut lines = content.split('\n');

    // First line must be exactly "---"
    match lines.next() {
        Some("---") => {}
        _ => return Err(ElementFileError::NoFrontmatter),
    }

    // Collect YAML lines until we find the closing "---"
    let mut yaml_lines = Vec::new();
    let mut found_closing = false;
    for line in &mut lines {
        if line == "---" {
            found_closing = true;
            break;
        }
        yaml_lines.push(line);
    }

    if !found_closing {
        return Err(ElementFileError::UnclosedFrontmatter);
    }

    let yaml = yaml_lines.join("\n");
    let frontmatter = parse_frontmatter(&yaml)?;

    // Body is everything after the closing "---" line
    let body_lines: Vec<&str> = lines.collect();
    let body = body_lines.join("\n");

    let mut element = ElementFile {
        slug: slug.to_string(),
        frontmatter,
        body,
    };
    element.frontmatter.frontmatter_type = derive_frontmatter_type(&element.frontmatter, &element.body);
    Ok(element)
}

/// Parse Markdown for indexing, accepting ordinary Obsidian files without
/// Mine frontmatter. This is intentionally fail-open for read paths; keep
/// `parse_element` strict for Mine-owned serialization roundtrips.
pub fn parse_markdown_document(
    slug: &str,
    content: &str,
    fallback_saved_at: DateTime,
) -> Result<ParsedElementFile, ElementFileError> {
    if slug.is_empty() {
        return Err(ElementFileError::EmptySlug);
    }

    // A leading `---` without a closing fence is a Markdown horizontal rule:
    // the whole file is body, not an indexing error.
    let FrontmatterBounds::Valid {
        yaml_start,
        yaml_end,
        body_start,
    } = frontmatter_bounds(content)
    else {
        return Ok(ParsedElementFile {
            element: implicit_article_element(slug, content.to_string(), fallback_saved_at),
            origin: FOREIGN_MARKDOWN_ORIGIN.to_string(),
            index_warning: None,
        });
    };
    let yaml = &content[yaml_start..yaml_end];
    let body = &content[body_start..];

    match parse_frontmatter_compat(slug, yaml, fallback_saved_at.clone()) {
        Ok((frontmatter, warning)) => Ok(ParsedElementFile {
            element: {
                let mut element = ElementFile {
                    slug: slug.to_string(),
                    frontmatter,
                    body: body.to_string(),
                };
                element.frontmatter.frontmatter_type =
                    derive_frontmatter_type(&element.frontmatter, &element.body);
                element
            },
            origin: PARTIAL_FRONTMATTER_ORIGIN.to_string(),
            index_warning: warning,
        }),
        Err(_) => Ok(ParsedElementFile {
            element: implicit_article_element(slug, content.to_string(), fallback_saved_at),
            origin: MALFORMED_FRONTMATTER_ORIGIN.to_string(),
            index_warning: Some(MALFORMED_FRONTMATTER_ORIGIN.to_string()),
        }),
    }
}

/// `saved_at` exactly as a note's properties hold it: `None` when the note
/// has no properties, no such field, or a value that is no time. Unlike
/// [`parse_markdown_document`], nothing is substituted: the collection order
/// pairs a renamed page with its entry by this value, and a substitute such
/// as the file's time differs from device to device
/// (SPEC_COLLECTION_ORDER.md, КП4).
#[must_use]
pub fn written_saved_at(content: &str) -> Option<DateTime> {
    let FrontmatterBounds::Valid { yaml_start, yaml_end, .. } = frontmatter_bounds(content) else {
        return None;
    };
    let value: Value = serde_yaml::from_str(&content[yaml_start..yaml_end]).ok()?;
    let raw = value.get("saved_at").and_then(yaml_value_to_string)?;
    DateTime::new(&raw).ok()
}

/// Media extension classes — one source for "is this an image / a video",
/// shared with the preview planner. `File` is everything else that is still a
/// real attachment.
pub const IMAGE_MEDIA_EXTS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff", "tif", "heic", "heif", "avif",
];
pub const VIDEO_MEDIA_EXTS: &[&str] = &["mp4", "webm", "m4v", "mov"];

fn media_extension(reference: &str) -> Option<String> {
    let without_query = reference.split('?').next().unwrap_or(reference);
    let clean = crate::links::link_file_part(without_query);
    let ext = std::path::Path::new(clean).extension()?.to_str()?;
    Some(ext.to_ascii_lowercase())
}

/// What kind of element a media reference makes, judged by its extension. The
/// old `type:` field claimed this; the extension states it.
pub fn media_frontmatter_type(reference: &str) -> FrontmatterType {
    match media_extension(reference).as_deref() {
        Some(ext) if IMAGE_MEDIA_EXTS.contains(&ext) => FrontmatterType::Image,
        Some(ext) if VIDEO_MEDIA_EXTS.contains(&ext) => FrontmatterType::Video,
        _ => FrontmatterType::File,
    }
}

/// The body with its media embeds removed: what remains is the element's own
/// text. Embeds are the content itself, not information about it, so they do
/// not count when deciding whether the element has anything to say beyond its
/// pictures (decision 044).
pub fn body_without_media_embeds(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    while !rest.is_empty() {
        if let Some(stripped) = rest.strip_prefix("![[") {
            if let Some(end) = stripped.find("]]") {
                rest = &stripped[end + 2..];
                continue;
            }
        }
        if rest.starts_with("![") {
            if let Some(link) = inline_link_at(rest, 0) {
                rest = &rest[link.end..];
                continue;
            }
        }
        let mut chars = rest.chars();
        if let Some(c) = chars.next() {
            out.push(c);
            rest = chars.as_str();
        }
    }
    out
}

/// How the kind rules read a YouTube video line of the text
/// (SPEC_NOTE_BODY_CONTENT.md, МТ11.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum YoutubeLineReading {
    /// The line is a video on YouTube: neither the element's own text nor a
    /// medium of the space. The rule of МТ11.2.
    Video,
    /// The line is read as a picture at a web address, the way every release
    /// before МТ11 read it.
    Picture,
}

/// The reading [`derive_element_kind`] and [`derive_frontmatter_type`] apply.
///
/// It stays `Picture` until the readers of the backend and of the page read
/// the line as a video (SPEC_NOTE_BODY_CONTENT.md, parts Ч2 and Ч3): the
/// preview plan and the open element still treat the line as a picture, and a
/// kind that already ignored it would disagree with them. Part Ч2 sets
/// `Video` here; the enum and the `*_reading` functions then fold into the
/// two derivations.
pub const APPLIED_YOUTUBE_LINE_READING: YoutubeLineReading = YoutubeLineReading::Picture;

/// The body embeds the kind rules count as media under `reading`.
fn kind_media_references(body: &str, reading: YoutubeLineReading) -> Vec<InlineMediaReference> {
    match reading {
        YoutubeLineReading::Video => body_media_references(body),
        YoutubeLineReading::Picture => iter_inline_media_references(body),
    }
}

/// The derived frontmatter type: content decides, the `type:` field does not exist
/// for elements (decision 044). Channel survives as the collection-page marker,
/// set during parsing.
pub fn derive_frontmatter_type(frontmatter: &Frontmatter, body: &str) -> FrontmatterType {
    frontmatter_type_reading(frontmatter, body, APPLIED_YOUTUBE_LINE_READING)
}

/// [`derive_frontmatter_type`] under a stated reading of YouTube video lines.
pub fn frontmatter_type_reading(
    frontmatter: &Frontmatter,
    body: &str,
    reading: YoutubeLineReading,
) -> FrontmatterType {
    if frontmatter.frontmatter_type == FrontmatterType::Channel {
        return FrontmatterType::Channel;
    }
    // Mirrors the display decision (044): an element with its own text is an
    // article whatever it embeds; an element of bare media takes the media's kind
    // from its extension; a bare url is a link.
    if !body_without_media_embeds(body).trim().is_empty() {
        return FrontmatterType::Article;
    }
    if let Some(ref file) = frontmatter.file {
        return media_frontmatter_type(file);
    }
    if let Some(first) = kind_media_references(body, reading).into_iter().next() {
        return media_frontmatter_type(&first.source);
    }
    if frontmatter.url.is_some() {
        return FrontmatterType::Link;
    }
    FrontmatterType::Article
}

pub fn derive_element_kind(element: &ElementFile) -> ElementKind {
    element_kind_reading(element, APPLIED_YOUTUBE_LINE_READING)
}

/// [`derive_element_kind`] under a stated reading of YouTube video lines.
pub fn element_kind_reading(element: &ElementFile, reading: YoutubeLineReading) -> ElementKind {
    if element.frontmatter.frontmatter_type == FrontmatterType::Channel {
        return ElementKind::Channel;
    }
    // One display decision, one parameter (decision 044): does the element hold
    // anything beyond its front matter and its own media? Text present —
    // the element shows information. Only media — the element is the image alone.
    let own_text = body_without_media_embeds(&element.body);
    if !own_text.trim().is_empty() {
        return ElementKind::Article;
    }
    let has_media = element.frontmatter.file.is_some()
        || !kind_media_references(&element.body, reading).is_empty();
    if has_media {
        ElementKind::Media
    } else if element.frontmatter.url.is_some() {
        ElementKind::Link
    } else {
        ElementKind::Article
    }
}

/// Where an element's primary media file is named
/// (SPEC_NOTE_BODY_CONTENT.md, МТ2.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum PrimaryMediaOrigin {
    /// The `file` property: the form every release before МТ1 wrote.
    Property,
    /// The only embed of a text that says nothing of its own.
    Body,
}

impl PrimaryMediaOrigin {
    /// The value the index keeps beside the path of the file (МТ2.3).
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Property => "property",
            Self::Body => "body",
        }
    }

    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "property" => Some(Self::Property),
            "body" => Some(Self::Body),
            _ => None,
        }
    }
}

/// The primary media file of an element: the one file the element is, as the
/// note names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrimaryMedia {
    /// The reference as the note holds it: the value of `file`, or the target
    /// of the embed. Resolving it to a file of the space is the caller's.
    pub reference: String,
    pub origin: PrimaryMediaOrigin,
    /// The embed of the text that names this file. Always present for
    /// [`PrimaryMediaOrigin::Body`]. For [`PrimaryMediaOrigin::Property`] it
    /// is the first embed that repeats the file of the property, if there is
    /// one: such a note still has one primary media file, shown once (МТ6.3).
    pub embed: Option<InlineMediaSpan>,
}

/// The primary media file of an element (SPEC_NOTE_BODY_CONTENT.md, МТ2.1):
///
/// 1. the `file` property, when the note has one;
/// 2. otherwise the only embed of the text, when it names a file of the space
///    rather than a note and the element has no text of its own;
/// 3. otherwise none.
///
/// A YouTube video line is no file of the space: it is never the primary
/// media file and does not count among the embeds (МТ2.9). A collection page
/// has none.
#[must_use]
pub fn primary_media(element: &ElementFile) -> Option<PrimaryMedia> {
    if element.frontmatter.frontmatter_type == FrontmatterType::Channel {
        return None;
    }
    if let Some(file) = element.frontmatter.file.as_ref() {
        let embed = inline_media_spans_outside_code(&element.body)
            .into_iter()
            .find(|span| names_same_media_file(file, &span.reference.source));
        return Some(PrimaryMedia {
            reference: file.clone(),
            origin: PrimaryMediaOrigin::Property,
            embed,
        });
    }
    if !body_without_media_embeds(&element.body).trim().is_empty() {
        return None;
    }
    let mut media = body_embeds(&element.body)
        .into_iter()
        .filter_map(|span| match span.embed {
            BodyEmbed::Media(reference) => Some(InlineMediaSpan {
                range: span.range,
                reference,
            }),
            BodyEmbed::YoutubeVideo(_) => None,
        });
    let only = media.next()?;
    if media.next().is_some() || !names_space_file(&only.reference.source) {
        return None;
    }
    Some(PrimaryMedia {
        reference: only.reference.source.clone(),
        origin: PrimaryMediaOrigin::Body,
        embed: Some(only),
    })
}

/// Whether an embed names a file of the space rather than a note or an
/// address outside it. An embed without an extension, or with `.md`, embeds a
/// note; one with a scheme is elsewhere.
#[must_use]
pub fn names_space_file(reference: &str) -> bool {
    if reference.contains("://") {
        return false;
    }
    media_extension(reference).is_some_and(|extension| extension != "md")
}

/// Whether two references of one note name the same media file, judged by
/// their text alone: equal paths, or one being the last segments of the other
/// (`Media/a.jpg` and `a.jpg`). Fragments and leading `./`, `../` and `/` are
/// left out of the comparison.
#[must_use]
pub fn names_same_media_file(left: &str, right: &str) -> bool {
    fn segments(reference: &str) -> Vec<&str> {
        crate::links::link_file_part(reference.trim())
            .split('/')
            .filter(|segment| !matches!(*segment, "" | "." | ".."))
            .collect()
    }
    let (left, right) = (segments(left), segments(right));
    if left.is_empty() || right.is_empty() {
        return false;
    }
    let (short, long) = if left.len() <= right.len() { (&left, &right) } else { (&right, &left) };
    long.ends_with(short)
}

/// Derive the human display fallback from a path-based slug.
///
/// Recursive vault support made `slug` a vault-relative path
/// (`Folder/Subfolder/File`), but display fallback should stay filename-first:
/// no folder prefixes unless the user explicitly put them in `title`.
pub fn fallback_title_from_slug(slug: &str) -> String {
    slug.rsplit('/').next().unwrap_or(slug).to_string()
}

pub fn derive_title_fields(
    slug: &str,
    legacy_title: Option<&str>,
    body: &str,
) -> DerivedTitleFields {
    let content_heading = extract_first_markdown_h1(body);
    let legacy_title = normalize_optional_title(legacy_title);
    let fallback_label = fallback_title_from_slug(slug);
    let display_title = content_heading.clone().or_else(|| legacy_title.clone());
    DerivedTitleFields {
        content_heading,
        legacy_title,
        display_title,
        fallback_label,
    }
}

pub fn extract_first_markdown_h1(body: &str) -> Option<String> {
    let mut in_fence = false;

    for raw_line in body.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }

        let heading = trimmed.strip_prefix("# ")?;
        let heading = trim_trailing_heading_hashes(heading);
        let heading = normalize_optional_title(Some(heading))?;
        return Some(heading);
    }

    None
}

pub fn strip_first_markdown_h1(body: &str) -> String {
    let mut out = Vec::new();
    let mut in_fence = false;
    let mut stripped = false;

    for raw_line in body.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out.push(raw_line);
            continue;
        }

        if !in_fence && !stripped && trimmed.starts_with("# ") {
            stripped = true;
            continue;
        }

        out.push(raw_line);
    }

    let joined = out.join("\n");
    joined.trim_start_matches('\n').trim_start().to_string()
}

/// Put `heading` above `body` as its first H1, unless the body already starts
/// with it. A heading without name text ([`is_name_text`]) is not written.
pub fn ensure_body_starts_with_h1(body: &str, heading: &str) -> String {
    let Some(normalized_heading) =
        normalize_optional_title(Some(heading)).filter(|heading| is_name_text(heading))
    else {
        return body.to_string();
    };

    if extract_first_markdown_h1(body).as_deref() == Some(normalized_heading.as_str()) {
        return body.to_string();
    }

    let trimmed_body = body.trim_start_matches('\n').trim_start();
    if trimmed_body.is_empty() {
        format!("# {normalized_heading}")
    } else {
        format!("# {normalized_heading}\n\n{trimmed_body}")
    }
}

/// Build a short, clean feed preview from full Markdown body text.
///
/// This is an indexed read-model value for list/grid views: strip markdown-ish
/// syntax once at indexing time, normalize whitespace, then truncate on a word
/// boundary with an ellipsis. Full article bodies remain in `elements.body`.
pub fn build_preview_text(body: &str, max_chars: usize) -> String {
    truncate_preview_text(&markdown_to_plain_text(body), max_chars)
}

fn normalize_optional_title(title: Option<&str>) -> Option<String> {
    title
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
}

fn trim_trailing_heading_hashes(heading: &str) -> &str {
    let trimmed = heading.trim_end();
    let without_hashes = trimmed.trim_end_matches('#').trim_end();
    if without_hashes.is_empty() {
        trimmed
    } else {
        without_hashes
    }
}

/// Flatten a markdown body into a single line of plain display text: drops
/// heading/list/quote prefixes, Obsidian wikilink embeds and text links,
/// markdown links/images, and inline emphasis/code markers, then collapses
/// whitespace. Single source of truth shared by preview-text indexing
/// (`build_preview_text`) and search-excerpt generation
/// (`search_engine::normalize_excerpt_text`) so both surfaces render identical
/// clean text — no `#` headings, no raw `![[name]]` wikilinks.
pub fn markdown_to_plain_text(body: &str) -> String {
    let mut parts = Vec::new();

    for raw_line in body.lines() {
        let line = strip_markdown_line_prefixes(raw_line.trim());
        let line = strip_inline_preview_markup(&line);
        let line = normalize_inline_whitespace(&line);
        if !line.is_empty() {
            parts.push(line);
        }
    }

    parts.join(" ")
}

fn strip_markdown_line_prefixes(line: &str) -> String {
    let mut s = line.trim();

    while let Some(rest) = s.strip_prefix('>') {
        s = rest.trim_start();
    }

    let hash_count = s.chars().take_while(|c| *c == '#').count();
    if (1..=6).contains(&hash_count) {
        let rest = &s[hash_count..];
        if rest.chars().next().is_some_and(char::is_whitespace) {
            s = rest.trim_start();
        }
    }

    if let Some(rest) = s
        .strip_prefix("- ")
        .or_else(|| s.strip_prefix("* "))
        .or_else(|| s.strip_prefix("+ "))
    {
        s = rest.trim_start();
        if let Some(after_task) = s
            .strip_prefix("[ ]")
            .or_else(|| s.strip_prefix("[x]"))
            .or_else(|| s.strip_prefix("[X]"))
        {
            s = after_task.trim_start();
        }
    } else {
        let mut digit_end = 0;
        for (idx, ch) in s.char_indices() {
            if ch.is_ascii_digit() {
                digit_end = idx + ch.len_utf8();
                continue;
            }
            break;
        }
        if digit_end > 0 {
            let rest = &s[digit_end..];
            if let Some(after_marker) = rest.strip_prefix('.').or_else(|| rest.strip_prefix(')')) {
                if after_marker.chars().next().is_some_and(char::is_whitespace) {
                    s = after_marker.trim_start();
                }
            }
        }
    }

    if s.chars().all(|ch| ch == '-' || ch == '*' || ch == '_') && s.chars().count() >= 3 {
        return String::new();
    }

    s.to_string()
}

fn strip_inline_preview_markup(input: &str) -> String {
    let without_obsidian = replace_obsidian_links_for_preview(input);
    let without_images = remove_markdown_images_for_preview(&without_obsidian);
    let without_links = replace_markdown_links_for_preview(&without_images);
    without_links
        .chars()
        .filter(|ch| !matches!(ch, '*' | '`'))
        .collect()
}

fn replace_obsidian_links_for_preview(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;

    loop {
        let Some(start) = rest.find("[[") else {
            out.push_str(rest);
            break;
        };
        let is_embed = start > 0 && rest[..start].ends_with('!');
        if is_embed {
            out.push_str(&rest[..start - 1]);
        } else {
            out.push_str(&rest[..start]);
        }

        let after_start = &rest[start + 2..];
        let Some(end) = after_start.find("]]") else {
            out.push_str(&rest[start..]);
            break;
        };

        if !is_embed {
            let content = &after_start[..end];
            let display = content
                .rsplit_once('|')
                .map(|(_, display)| display)
                .unwrap_or(content);
            out.push_str(display);
        }
        rest = &after_start[end + 2..];
    }

    out
}

fn remove_markdown_images_for_preview(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;

    loop {
        let Some(start) = rest.find("![") else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        if let Some(link) = inline_link_at(rest, start) {
            rest = &rest[link.end..];
        } else {
            out.push_str("![");
            rest = &rest[start + 2..];
        }
    }

    out
}

fn replace_markdown_links_for_preview(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;

    loop {
        let Some(start) = rest.find('[') else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        if let Some(link) = inline_link_at(rest, start) {
            out.push_str(&rest[link.text]);
            rest = &rest[link.end..];
        } else {
            out.push('[');
            rest = &rest[start + 1..];
        }
    }

    out
}

fn normalize_inline_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_preview_text(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }

    let char_count = text.chars().count();
    if char_count <= max_chars {
        return text.to_string();
    }

    let mut end_byte = text.len();
    for (count, (idx, _)) in text.char_indices().enumerate() {
        if count == max_chars {
            end_byte = idx;
            break;
        }
    }

    let candidate = text[..end_byte].trim_end();
    let word_cut = candidate
        .char_indices()
        .filter(|(_, ch)| ch.is_whitespace())
        .map(|(idx, _)| idx)
        .next_back();

    let cut = word_cut
        .filter(|idx| candidate[..*idx].chars().count() >= max_chars / 2)
        .unwrap_or(candidate.len());
    let mut truncated = candidate[..cut].trim_end().to_string();
    truncated.push('…');
    truncated
}

/// Normalize a primary attachment frontmatter value into a filesystem target.
///
/// Accepts both the legacy Mine form (`file: image.png`) and the canonical
/// Obsidian form (`file: "[[image.png]]"` or `file: "![[image.png]]"`).
/// Aliases after `|` are ignored because `file` is an attachment reference,
/// not display text.
pub fn normalize_attachment_reference(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let bracketed = trimmed
        .strip_prefix("![[")
        .and_then(|value| value.strip_suffix("]]"))
        .or_else(|| {
            trimmed
                .strip_prefix("[[")
                .and_then(|value| value.strip_suffix("]]"))
        });

    let target = bracketed.unwrap_or(trimmed);
    let target = target.split('|').next().unwrap_or(target).trim();

    if target.is_empty() {
        None
    } else if bracketed.is_some() {
        Some(target.to_string())
    } else {
        Some(normalize_local_markdown_url(target))
    }
}

pub fn canonical_attachment_wikilink(raw: &str) -> String {
    let target = normalize_attachment_reference(raw).unwrap_or_else(|| raw.trim().to_string());
    if target.contains("]]") {
        target
    } else {
        format!("[[{target}]]")
    }
}

/// Frontmatter keys Mine owns, in the order a new note writes them.
pub const MINE_FRONTMATTER_KEYS: [&str; 18] = [
    "type",
    "title",
    "description",
    "url",
    "file",
    "thumbnail",
    MINE_VIDEO_COVERS_FIELD,
    MINE_COLLECTIONS_FIELD,
    MINE_RELATED_NOTES_FIELD,
    MINE_SOURCE_MEDIA_FIELD,
    "saved_at",
    "source",
    "width",
    "height",
    "author",
    "position",
    "color",
    "icon",
];

/// Render every Mine-owned key of the model as YAML: the key line plus its
/// value lines, without a trailing newline, or `None` when the model leaves
/// the key out. Paired with `MINE_FRONTMATTER_KEYS` by position.
///
/// One renderer serves both a new note (`serialize_frontmatter`) and a
/// surgical patch of an existing one (`source_patch`), so a field reads the
/// same whichever way it was written.
pub fn render_frontmatter_fields(frontmatter: &Frontmatter) -> [Option<String>; 18] {
    // Elements carry no `type`: their kind is derived from content, and a field
    // that duplicates a derivation lies the moment they disagree — the
    // clipper stamped `article` on every X post regardless of what it held.
    let frontmatter_type = (frontmatter.frontmatter_type == FrontmatterType::Channel).then(|| "type: channel".to_string());
    let quoted = |key: &str, value: &Option<String>| {
        value
            .as_ref()
            .map(|value| format!("{key}: {}", yaml_quote(value)))
    };
    let number = |key: &str, value: Option<u32>| value.map(|value| format!("{key}: {value}"));
    let signed = |key: &str, value: Option<i64>| value.map(|value| format!("{key}: {value}"));
    let file = frontmatter
        .file
        .as_ref()
        .map(|value| format!("file: {}", yaml_quote(&canonical_attachment_wikilink(value))));
    let video_covers = (!frontmatter.video_covers.is_empty()).then(|| {
        let mut lines = vec![format!("{MINE_VIDEO_COVERS_FIELD}:")];
        for cover in &frontmatter.video_covers {
            lines.push(format!("  - {}", yaml_quote(&canonical_attachment_wikilink(cover))));
        }
        lines.join("\n")
    });
    let collections = (!frontmatter.tags.is_empty()).then(|| {
        let mut lines = vec![format!("{MINE_COLLECTIONS_FIELD}:")];
        for tag in &frontmatter.tags {
            lines.push(format!("  - {}", yaml_quote(&collection_wikilink_value(tag))));
        }
        lines.join("\n")
    });
    let related_notes = (!frontmatter.related_notes.is_empty()).then(|| {
        let mut lines = vec![format!("{MINE_RELATED_NOTES_FIELD}:")];
        for note in &frontmatter.related_notes {
            lines.push(format!("  - {}", yaml_quote(&format!("[[{note}]]"))));
        }
        lines.join("\n")
    });
    [
        frontmatter_type,
        quoted("title", &frontmatter.title),
        quoted("description", &frontmatter.description),
        quoted("url", &frontmatter.url),
        file,
        quoted("thumbnail", &frontmatter.thumbnail),
        video_covers,
        collections,
        related_notes,
        quoted(MINE_SOURCE_MEDIA_FIELD, &frontmatter.source_media),
        Some(format!("saved_at: {}", frontmatter.saved_at.as_str())),
        quoted("source", &frontmatter.source),
        number("width", frontmatter.width),
        number("height", frontmatter.height),
        quoted("author", &frontmatter.author),
        signed("position", frontmatter.position),
        quoted("color", &frontmatter.color),
        quoted("icon", &frontmatter.icon),
    ]
}

/// Serialize a Frontmatter struct back to a YAML string.
///
/// For a new note only. An existing note is changed through
/// `source_patch::apply_element_changes`, which keeps what this model does not
/// know about.
pub fn serialize_frontmatter(frontmatter: &Frontmatter) -> String {
    render_frontmatter_fields(frontmatter)
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n")
}

/// Collapse 3+ consecutive newlines into a single blank line.
fn normalize_blank_lines(s: &str) -> String {
    let mut result = String::with_capacity(s.len());
    let mut newline_count = 0u32;
    for ch in s.chars() {
        if ch == '\n' {
            newline_count += 1;
            if newline_count <= 2 {
                result.push(ch);
            }
        } else {
            newline_count = 0;
            result.push(ch);
        }
    }
    result
}

/// Serialize an Element into full `.md` file content.
pub fn serialize_element(element: &ElementFile) -> String {
    let yaml = serialize_frontmatter(&element.frontmatter);
    if element.body.is_empty() {
        format!("---\n{}\n---\n", yaml)
    } else {
        let body = normalize_blank_lines(&element.body);
        format!("---\n{}\n---\n{}", yaml, body)
    }
}

/// Extract plain note links (`[[...]]`) from body text.
///
/// Media embeds (`![[...]]`) belong to the inline-media pipeline and are
/// intentionally excluded from element-to-element graph relations. Note-link
/// targets are kept verbatim so alias and element fragments can be normalized by
/// the graph projection after indexing.
pub fn extract_note_wikilinks(body: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let bytes = body.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i + 1 < len {
        if bytes[i] == b'[' && bytes[i + 1] == b'[' {
            let start = i + 2;
            let mut j = start;
            let mut real_start = start;
            let mut is_embed = i > 0 && bytes[i - 1] == b'!';

            while j + 1 < len {
                if bytes[j] == b'[' && bytes[j + 1] == b'[' {
                    // Nested [[ resets the match start
                    real_start = j + 2;
                    is_embed = is_embed || (j > 0 && bytes[j - 1] == b'!');
                    j += 2;
                } else if bytes[j] == b']' && bytes[j + 1] == b']' {
                    let content = &body[real_start..j];
                    let trimmed = content.trim();
                    if !is_embed && !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                        results.push(trimmed.to_string());
                    }
                    i = j + 2;
                    break;
                } else {
                    j += 1;
                }
            }

            if j + 1 >= len {
                break;
            }
        } else {
            i += 1;
        }
    }

    results
}

/// Decode a local markdown URL back to its filesystem name.
///
/// Remote URLs may contain legitimate percent-encoding that must survive
/// unchanged; only local vault-relative references are decoded.
pub fn normalize_local_markdown_url(url: &str) -> String {
    if url.starts_with("http://") || url.starts_with("https://") {
        return url.to_string();
    }
    percent_decode_str(url).decode_utf8_lossy().into_owned()
}

/// The concrete syntax used for an inline media reference.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InlineMediaSyntax {
    /// Obsidian embed syntax: `![[name]]` / `![[name|alt]]`.
    ObsidianEmbed,
    /// Standard Markdown image syntax: `![alt](path)`.
    MarkdownImage,
}

/// Inline media reference extracted from a markdown body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineMediaReference {
    pub source: String,
    pub syntax: InlineMediaSyntax,
}

/// An inline media reference and the bytes of the body it occupies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineMediaSpan {
    /// From the `!` to past the closing `]]` or `)`.
    pub range: Range<usize>,
    pub reference: InlineMediaReference,
}

/// Every inline media reference of a markdown body with the bytes it
/// occupies, in document order: the one enumeration that reading, counting
/// and removing references share (`SPEC_AUDIT_FIXES.md`, Г1.4).
///
/// An embed ends at the first `]]` on its line. A Markdown image's
/// destination is read the `CommonMark` way (`markdown_link::inline_link_at`):
/// without its title and angle brackets, with balanced parentheses and
/// backslash escapes resolved, then decoded once when local
/// (`markdown_image_source`). Code is not skipped: a reference that only
/// looks like one keeps its file from being called unused. What a rewrite
/// or a removal may touch is `inline_media_spans_outside_code`.
#[must_use]
pub fn inline_media_spans(body: &str) -> Vec<InlineMediaSpan> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < body.len() {
        let Some(rel) = body[i..].find("![") else {
            break;
        };
        let excl = i + rel;
        let after_excl = excl + 2;
        if after_excl >= body.len() {
            break;
        }

        if body[after_excl..].starts_with('[') {
            let name_start = after_excl + 1;
            let line_end = body[name_start..].find('\n').map_or(body.len(), |offset| name_start + offset);
            let Some(close_offset) = body[name_start..line_end].find("]]") else {
                i = name_start;
                continue;
            };
            let inner = &body[name_start..name_start + close_offset];
            let name = inner.split('|').next().unwrap_or(inner).trim();
            let end = name_start + close_offset + 2;
            if !name.is_empty() {
                out.push(InlineMediaSpan {
                    range: excl..end,
                    reference: InlineMediaReference {
                        source: name.to_string(),
                        syntax: InlineMediaSyntax::ObsidianEmbed,
                    },
                });
            }
            i = end;
        } else {
            let Some(link) = inline_link_at(body, excl) else {
                i = after_excl;
                continue;
            };
            if let Some(source) = markdown_image_source(&body[link.destination]) {
                out.push(InlineMediaSpan {
                    range: excl..link.end,
                    reference: InlineMediaReference {
                        source,
                        syntax: InlineMediaSyntax::MarkdownImage,
                    },
                });
            }
            i = link.end;
        }
    }
    out
}

/// The inline media references of `inline_media_spans` that stand outside
/// code, in document order: what a rewrite or a removal may touch
/// (`SPEC_AUDIT_FIXES.md`, Д2.5). An image or an embed in a code block or a
/// code span is an example, not a reference; code is told apart the way
/// `markdown_link::inline_links_outside_code` tells it.
#[must_use]
pub fn inline_media_spans_outside_code(body: &str) -> Vec<InlineMediaSpan> {
    let starts = inline_links_outside_code(body)
        .into_iter()
        .filter(|link| link.image)
        .map(|link| link.start)
        .chain(
            wikilinks_outside_code(body)
                .into_iter()
                .filter(|wikilink| wikilink.embed)
                .map(|wikilink| wikilink.start),
        )
        .collect::<std::collections::BTreeSet<_>>();
    inline_media_spans(body)
        .into_iter()
        .filter(|span| starts.contains(&span.range.start))
        .collect()
}

/// What an embed of the text is (SPEC_NOTE_BODY_CONTENT.md, МТ11.1, МТ11.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BodyEmbed {
    /// A picture, a video or another file, of the space or at a web address;
    /// an embedded note reads the same way.
    Media(InlineMediaReference),
    /// A YouTube video line: an embed in the picture syntax of Markdown whose
    /// address the shared grammar reads as a video
    /// (`video_source::parse_youtube_source`). It is neither a medium of the
    /// space nor the element's own text.
    YoutubeVideo(YoutubeSource),
}

/// An embed of the text and the bytes it occupies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BodyEmbedSpan {
    /// From the `!` to past the closing `]]` or `)`.
    pub range: Range<usize>,
    pub embed: BodyEmbed,
}

/// The YouTube video an embed stands for, when it is a video line (МТ11.1).
/// A wikilink embed, a plain link and a bare address are never one.
#[must_use]
pub fn youtube_video_of_embed(reference: &InlineMediaReference) -> Option<YoutubeSource> {
    if reference.syntax != InlineMediaSyntax::MarkdownImage {
        return None;
    }
    parse_youtube_source(&reference.source)
}

fn classify_embed(span: InlineMediaSpan) -> BodyEmbedSpan {
    let embed = match youtube_video_of_embed(&span.reference) {
        Some(video) => BodyEmbed::YoutubeVideo(video),
        None => BodyEmbed::Media(span.reference),
    };
    BodyEmbedSpan { range: span.range, embed }
}

/// Every embed of the text in document order, a YouTube video line told
/// apart from media: the one enumeration the kind of an element, its primary
/// media file, the media fields of the index and the clipper share
/// (SPEC_NOTE_BODY_CONTENT.md, МТ11.2). Code is read too, as in
/// [`inline_media_spans`].
#[must_use]
pub fn body_embeds(body: &str) -> Vec<BodyEmbedSpan> {
    inline_media_spans(body).into_iter().map(classify_embed).collect()
}

/// [`body_embeds`] without the embeds that stand in code: what a rewrite or
/// a removal may touch (`inline_media_spans_outside_code`).
#[must_use]
pub fn body_embeds_outside_code(body: &str) -> Vec<BodyEmbedSpan> {
    inline_media_spans_outside_code(body)
        .into_iter()
        .map(classify_embed)
        .collect()
}

/// The media the text embeds, in document order, without YouTube video
/// lines: a line is not a tile, not the first picture and not the source of a
/// thumbnail (МТ11.4).
#[must_use]
pub fn body_media_references(body: &str) -> Vec<InlineMediaReference> {
    body_embeds(body)
        .into_iter()
        .filter_map(|span| match span.embed {
            BodyEmbed::Media(reference) => Some(reference),
            BodyEmbed::YoutubeVideo(_) => None,
        })
        .collect()
}

/// Extract every inline media reference from a markdown body in document order,
/// preserving whether it came from an Obsidian embed or a Markdown image
/// (`inline_media_spans`).
#[must_use]
pub fn iter_inline_media_references(body: &str) -> Vec<InlineMediaReference> {
    inline_media_spans(body)
        .into_iter()
        .map(|span| span.reference)
        .collect()
}

/// The file a Markdown image destination names, in the form references are
/// compared and resolved (`LinkSyntax::MarkdownPath`): escapes resolved, a
/// written `#fragment` or `?query` cut and a local path percent-decoded
/// exactly once (`markdown_link::local_destination_path`; Г1.2). A
/// destination outside the space keeps its form, escapes resolved. `None` for
/// an empty destination.
#[must_use]
pub fn markdown_image_source(destination: &str) -> Option<String> {
    if destination.is_empty() {
        return None;
    }
    Some(
        local_destination_path(destination)
            .unwrap_or_else(|| unescape_destination(destination).into_owned()),
    )
}

/// A reference a body makes to a file of the space, in a form Obsidian reads
/// as a link to it (`iter_file_references`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileReference {
    /// The target as the resolver takes it: a wikilink target with any
    /// heading and without its alias, or a Markdown path read once from its
    /// destination.
    pub target: String,
    /// The rules the target resolves by: `Obsidian` or `MarkdownPath`.
    pub syntax: LinkSyntax,
}

/// Every reference a body makes to a file of the space, in document order,
/// in each form Obsidian reads as a link to the file (`SPEC_AUDIT_FIXES.md`,
/// Г1.1): wikilinks, embedded or not (`![[a.jpg]]`, `[[doc.pdf|alias]]`,
/// `[[doc.pdf#page=2]]`); Markdown images and links, an image inside a link
/// included (`[doc](../Media/doc.pdf)`, `[![x](a.jpg)](…)`); and link
/// reference definitions (`[r]: ../Media/doc.pdf`), which `![a][r]` and
/// `[a][r]` link through. Destinations outside the space are left out.
///
/// This is what decides whether a file is in use before it may be deleted,
/// so code is read too: a reference that only looks like one keeps its file,
/// the safe side of that decision.
#[must_use]
pub fn iter_file_references(body: &str) -> Vec<FileReference> {
    let mut found: Vec<(usize, FileReference)> = Vec::new();
    let mut line_start = 0;
    for line in body.split_inclusive('\n') {
        let mut offset = 0;
        while let Some(open) = line[offset..].find("[[") {
            let inner_start = offset + open + 2;
            let Some(close) = line[inner_start..].find("]]") else {
                break;
            };
            let inner = &line[inner_start..inner_start + close];
            let target = inner.split('|').next().unwrap_or(inner).trim();
            if !target.is_empty() {
                found.push((
                    line_start + inner_start,
                    FileReference {
                        target: target.to_string(),
                        syntax: LinkSyntax::Obsidian,
                    },
                ));
            }
            offset = inner_start + close + 2;
        }
        line_start += line.len();
    }
    let bytes = body.as_bytes();
    for (open, _) in body.match_indices('[') {
        let start = if open > 0 && bytes[open - 1] == b'!' { open - 1 } else { open };
        if let Some(link) = inline_link_at(body, start) {
            found.extend(markdown_file_reference(&body[link.destination.clone()]).map(|reference| (link.destination.start, reference)));
        }
    }
    for destination in reference_definition_destinations(body) {
        found.extend(markdown_file_reference(&body[destination.clone()]).map(|reference| (destination.start, reference)));
    }
    found.sort_by_key(|(offset, _)| *offset);
    found.into_iter().map(|(_, reference)| reference).collect()
}

fn markdown_file_reference(destination: &str) -> Option<FileReference> {
    local_destination_path(destination)
        .filter(|path| !path.is_empty())
        .map(|target| FileReference {
            target,
            syntax: LinkSyntax::MarkdownPath,
        })
}

/// Extract every inline media source from a markdown body in document order.
///
/// Supports both canonical local embeds (`![[name]]`, `![[name|alt]]`) and
/// legacy markdown image syntax (`![alt](url)`). Local markdown URLs are
/// percent-decoded back to their on-disk filenames; remote URLs are left
/// unchanged.
pub fn iter_inline_media_sources(body: &str) -> Vec<String> {
    iter_inline_media_references(body)
        .into_iter()
        .map(|reference| reference.source)
        .collect()
}

/// Compute a stable content hash of an element body.
///
/// Used by Phase 18.G watcher rename detection to match a `Remove` event
/// on the old filename with a `Create` event on the new filename: if both
/// yield the same body hash inside the debounce window, the watcher treats
/// them as a rename and preserves the DB identity (thumb cache, audio
/// position, wikilinks) instead of deleting the old row and creating a
/// new one.
///
/// The hash is computed over the raw body string (after frontmatter is
/// stripped upstream). It is stable across NFC-normalized filenames and
/// any purely cosmetic changes to the filename itself.
///
/// Returns a 16-char hex prefix of SHA-256. Collisions are astronomically
/// unlikely for text bodies; this width keeps DB rows small.
pub fn compute_body_hash(body: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(body.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(16);
    for byte in digest.iter().take(8) {
        out.push_str(&format!("{:02x}", byte));
    }
    out
}

/// Unicode ranges of punctuation, dashes, separators and invisible marks. The
/// same table as `PUNCTUATION_RANGES` in `extension/lib/pageTitle.js`, which
/// applies this rule when the clipper chooses a page's name.
const TITLE_PUNCTUATION_RANGES: [(char, char); 12] = [
    ('\u{00A0}', '\u{00BF}'),
    ('\u{00D7}', '\u{00D7}'),
    ('\u{00F7}', '\u{00F7}'),
    ('\u{2000}', '\u{206F}'),
    ('\u{2E00}', '\u{2E7F}'),
    ('\u{3000}', '\u{303F}'),
    ('\u{30FB}', '\u{30FB}'),
    ('\u{FE10}', '\u{FE1F}'),
    ('\u{FE30}', '\u{FE6F}'),
    ('\u{FEFF}', '\u{FEFF}'),
    ('\u{FF01}', '\u{FF65}'),
    ('\u{FFE0}', '\u{FFEE}'),
];

/// Whether `title` can name an element: it holds a letter, a digit or another
/// visible sign such as an emoji. A title of punctuation, dashes and
/// separators alone (`-`, `|`, `…`, `・`) is a page template's placeholder,
/// not a name: it becomes neither the file name nor the H1
/// (SPEC_CLIPPER.md, «Название страницы»).
pub fn is_name_text(title: &str) -> bool {
    title.chars().any(|ch| {
        ch.is_alphanumeric()
            || !(ch.is_whitespace()
                || ch.is_control()
                || ch.is_ascii()
                || TITLE_PUNCTUATION_RANGES
                    .iter()
                    .any(|&(first, last)| (first..=last).contains(&ch)))
    })
}

/// Generate a human-readable filesystem-safe slug from a title or URL.
///
/// Title takes precedence over URL when it has name text ([`is_name_text`]).
/// Unicode, spaces, parentheses and most
/// punctuation are preserved as-is. Only characters that break filesystem
/// semantics (`/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `|`, NUL, control
/// characters) are stripped or replaced with a space. Whitespace runs are
/// collapsed. Leading/trailing spaces and dots are trimmed.
///
/// The result is NFC-normalized so HFS+ and APFS filesystems agree on
/// identity. Maximum length 100 characters (char count, not bytes).
/// Fallback to `Untitled` when neither input yields usable content.
pub fn suggest_slug(title: Option<&str>, url: Option<&str>) -> String {
    let raw = if let Some(title) = title.filter(|t| is_name_text(t)) {
        title.to_string()
    } else if let Some(url) = url {
        url.strip_prefix("https://")
            .or_else(|| url.strip_prefix("http://"))
            .unwrap_or(url)
            .to_string()
    } else {
        return "Untitled".to_string();
    };

    sanitize_for_filename(&raw)
}

// ─── Private helpers ────────────────────────────────────────────────────────

/// Quote a YAML string value if it contains characters that need escaping.
/// Uses double quotes with internal double quotes escaped as \".
/// Public face of the YAML quoting rule, for surgical field patches (CLI).
/// One rule for every writer — a second implementation would drift.
pub fn yaml_quote_public(s: &str) -> String {
    yaml_quote(s)
}

fn yaml_quote(s: &str) -> String {
    // Characters/patterns that require quoting in YAML plain scalars:
    // `: ` (colon-space) — mapping separator
    // `#` — comment start
    // `[`, `]`, `{`, `}` — flow collections
    // `,` — flow separator
    // `"`, `'` — quotes at start
    // Leading/trailing whitespace
    let needs_quoting = s.contains(": ")
        // A colon that ends the scalar is a mapping separator too: `title: a b:`
        // makes the whole line a key with no value, and a standard YAML parser
        // refuses the document. Posts that introduce the next one end this way
        // — "turning my notes into a garden:" — and one saved element was already
        // unreadable because of it.
        || s.ends_with(':')
        || s.contains(":\n")
        || s.contains(" #")
        || s.contains('[')
        || s.contains(']')
        || s.contains('{')
        || s.contains('}')
        || s.contains(',')
        || s.contains('"')
        || s.contains('\'')
        || s.starts_with(' ')
        || s.ends_with(' ')
        || s.starts_with('#')
        || s.starts_with('&')
        || s.starts_with('*')
        || s.starts_with('!')
        || s.starts_with('|')
        || s.starts_with('>')
        || s.starts_with('%')
        || s.starts_with('@')
        || s.starts_with('`')
        || s.is_empty()
        // A line break inside a plain scalar starts a new key, and a literal
        // one inside quotes folds into a space: either way the value reads
        // back different (SPEC_DEEP_AUDIT.md, Н1, Е1.2).
        || s.chars().any(|ch| ch.is_control() && ch != '\t');

    if needs_quoting {
        let mut quoted = String::with_capacity(s.len() + 2);
        quoted.push('"');
        for ch in s.chars() {
            match ch {
                '\\' => quoted.push_str("\\\\"),
                '"' => quoted.push_str("\\\""),
                '\n' => quoted.push_str("\\n"),
                '\r' => quoted.push_str("\\r"),
                '\t' => quoted.push('\t'),
                ch if ch.is_control() => quoted.push_str(&format!("\\u{:04X}", u32::from(ch))),
                ch => quoted.push(ch),
            }
        }
        quoted.push('"');
        quoted
    } else {
        s.to_string()
    }
}

/// Convert a serde_yaml Value to a String, handling tagged values.
fn yaml_value_to_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Tagged(t) => yaml_value_to_string(&t.value),
        _ => None,
    }
}

fn get_opt_string(parent: &Value, key: &str) -> Option<String> {
    parent.get(key).and_then(|v| match v {
        Value::String(s) => Some(s.clone()),
        Value::Tagged(t) => yaml_value_to_string(&t.value),
        _ => None,
    })
}

fn get_opt_u64(parent: &Value, key: &str) -> Option<u64> {
    parent.get(key).and_then(|v| v.as_u64())
}

fn get_opt_i64(parent: &Value, key: &str) -> Option<i64> {
    parent.get(key).and_then(Value::as_i64)
}

fn parse_collections(parent: &Value) -> Result<Vec<String>, ElementFileError> {
    let Some(tags_val) = parent.get(MINE_COLLECTIONS_FIELD) else {
        return Ok(vec![]);
    };

    let seq = tags_val.as_sequence().ok_or(ElementFileError::InvalidTagValue)?;

    let mut tags = Vec::with_capacity(seq.len());
    for item in seq {
        let Some(s) = item.as_str() else {
            return Err(ElementFileError::InvalidTagValue);
        };
        if let Some(collection_ref) = collection_ref_from_canonical_value(s) {
            if !tags.contains(&collection_ref) {
                tags.push(collection_ref);
            }
        }
    }

    Ok(tags)
}

fn parse_related_notes(parent: &Value) -> Vec<String> {
    let Some(value) = parent.get(MINE_RELATED_NOTES_FIELD) else {
        return Vec::new();
    };
    let Some(seq) = value.as_sequence() else {
        return Vec::new();
    };

    let mut notes = Vec::with_capacity(seq.len());
    for item in seq {
        let Some(raw) = item.as_str() else {
            continue;
        };
        let normalized = normalize_related_note(raw);
        if !normalized.is_empty() && !notes.contains(&normalized) {
            notes.push(normalized);
        }
    }
    notes
}

/// The cover files `Mine Video Covers` links to, each once, in the order
/// written. A value that is not a list, and an entry that is not text, name
/// no file.
fn parse_video_covers(parent: &Value) -> Vec<String> {
    let Some(seq) = parent.get(MINE_VIDEO_COVERS_FIELD).and_then(Value::as_sequence) else {
        return Vec::new();
    };
    let mut covers = Vec::with_capacity(seq.len());
    for target in seq
        .iter()
        .filter_map(Value::as_str)
        .filter_map(normalize_attachment_reference)
    {
        if !covers.contains(&target) {
            covers.push(target);
        }
    }
    covers
}

fn normalize_related_note(raw: &str) -> String {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix("[[")
        .and_then(|value| value.strip_suffix("]]"))
        .unwrap_or(trimmed);
    inner.split('|').next().unwrap_or("").trim().to_string()
}

fn implicit_article_element(slug: &str, body: String, saved_at: DateTime) -> ElementFile {
    ElementFile {
        slug: slug.to_string(),
        frontmatter: Frontmatter {
            frontmatter_type: FrontmatterType::Article,
            title: None,
            description: None,
            url: None,
            file: None,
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
        body,
    }
}

fn parse_frontmatter_compat(
    _slug: &str,
    yaml: &str,
    fallback_saved_at: DateTime,
) -> Result<(Frontmatter, Option<String>), ElementFileError> {
    let value: Value = if yaml.trim().is_empty() {
        Value::Mapping(Default::default())
    } else {
        serde_yaml::from_str(yaml)?
    };
    // Text between two horizontal rules parses as a YAML scalar. It is not a
    // set of properties, and reading it as one would hide that text.
    if !matches!(value, Value::Mapping(_) | Value::Null) {
        return Err(ElementFileError::MalformedFrontmatter);
    }

    let mut warning = None;

    // `type` is dead for elements (decision 044); only the channel marker is
    // read, and an unknown value is no longer a warning — it is ignored the
    // same way a missing one is.
    let frontmatter_type = match value.get("type").and_then(yaml_value_to_string) {
        Some(ref t) if t == "channel" => FrontmatterType::Channel,
        _ => FrontmatterType::Article,
    };

    let saved_at = value
        .get("saved_at")
        .and_then(yaml_value_to_string)
        .and_then(|raw| match DateTime::new(&raw) {
            Ok(dt) => Some(dt),
            Err(_) => {
                warning.get_or_insert_with(|| "invalid_saved_at".to_string());
                None
            }
        })
        .unwrap_or(fallback_saved_at);

    let (tags, tag_warning) = parse_collections_compat(&value);
    if tag_warning {
        warning.get_or_insert_with(|| "unsupported_tag_shape".to_string());
    }

    Ok((
        Frontmatter {
            frontmatter_type,
            title: get_opt_string(&value, "title"),
            description: get_opt_string(&value, "description"),
            url: get_opt_string(&value, "url"),
            file: get_opt_string(&value, "file")
                .and_then(|raw| normalize_attachment_reference(&raw)),
            thumbnail: get_opt_string(&value, "thumbnail"),
            video_covers: parse_video_covers(&value),
            tags,
            related_notes: parse_related_notes(&value),
            source_media: get_opt_string(&value, MINE_SOURCE_MEDIA_FIELD),
            saved_at,
            source: get_opt_string(&value, "source"),
            width: get_opt_u64(&value, "width").map(|n| n as u32),
            height: get_opt_u64(&value, "height").map(|n| n as u32),
            author: get_opt_string(&value, "author"),
            position: get_opt_i64(&value, "position"),
            color: get_opt_string(&value, "color"),
            icon: get_opt_string(&value, "icon"),
        },
        warning,
    ))
}

fn parse_collections_compat(parent: &Value) -> (Vec<String>, bool) {
    let Some(tags_val) = parent.get(MINE_COLLECTIONS_FIELD) else {
        return (Vec::new(), false);
    };

    parse_collection_value_compat(tags_val)
}

fn parse_collection_value_compat(tags_val: &Value) -> (Vec<String>, bool) {
    let mut warning = false;
    let raw_values: Vec<String> = match tags_val {
        Value::Sequence(seq) => seq
            .iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .collect(),
        Value::String(s) => vec![s.clone()],
        _ => {
            warning = true;
            Vec::new()
        }
    };

    let mut tags = Vec::new();
    for raw in raw_values {
        match collection_ref_from_canonical_value(&raw) {
            Some(collection_ref) if !tags.contains(&collection_ref) => tags.push(collection_ref),
            Some(_) => {}
            None => warning = true,
        }
    }

    (tags, warning)
}

/// Validate an ISO 8601 date or datetime string.
///
/// Accepted: `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM:SSZ`, `YYYY-MM-DDTHH:MM:SS+HH:MM`.
fn validate_iso8601(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() < 10 {
        return false;
    }

    // Date part: YYYY-MM-DD
    if !b[0..4].iter().all(u8::is_ascii_digit)
        || b[4] != b'-'
        || !b[5..7].iter().all(u8::is_ascii_digit)
        || b[7] != b'-'
        || !b[8..10].iter().all(u8::is_ascii_digit)
    {
        return false;
    }

    let month: u32 = s[5..7].parse().unwrap_or(0);
    let day: u32 = s[8..10].parse().unwrap_or(0);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }

    // Date only
    if b.len() == 10 {
        return true;
    }

    // Must have T separator and full time: YYYY-MM-DDTHH:MM:SS (19 chars min)
    if b.len() < 19 || b[10] != b'T' {
        return false;
    }

    if !b[11..13].iter().all(u8::is_ascii_digit)
        || b[13] != b':'
        || !b[14..16].iter().all(u8::is_ascii_digit)
        || b[16] != b':'
        || !b[17..19].iter().all(u8::is_ascii_digit)
    {
        return false;
    }

    let hour: u32 = s[11..13].parse().unwrap_or(99);
    let min: u32 = s[14..16].parse().unwrap_or(99);
    let sec: u32 = s[17..19].parse().unwrap_or(99);
    if hour > 23 || min > 59 || sec > 59 {
        return false;
    }

    // Local wall-clock time without a zone: how Mine writes saved_at now.
    if b.len() == 19 {
        return true;
    }

    // UTC suffix
    if b.len() == 20 && b[19] == b'Z' {
        return true;
    }

    // Timezone offset: +HH:MM or -HH:MM
    if b.len() == 25 && (b[19] == b'+' || b[19] == b'-') {
        return b[20..22].iter().all(u8::is_ascii_digit)
            && b[22] == b':'
            && b[23..25].iter().all(u8::is_ascii_digit)
            && s[20..22].parse::<u32>().unwrap_or(99) <= 23
            && s[23..25].parse::<u32>().unwrap_or(99) <= 59;
    }

    false
}

/// Transliterate Cyrillic characters to Latin equivalents.
/// Convert an arbitrary title/url string into a filesystem-safe filename stem
/// while preserving human readability.
///
/// Behavior:
/// - NFC-normalize so filesystem variants (HFS+/APFS) agree on identity
/// - Replace filesystem-hostile characters with a space, and the characters
///   Obsidian refuses in a name (`#`, `^`, `[`, `]`): `#` would read as a
///   heading fragment in `![[name]]` and the file could not be found
/// - Strip control characters entirely
/// - Collapse whitespace runs
/// - Trim leading/trailing spaces and dots
/// - Cap at 100 chars and 220 NFD bytes; trim again post-truncate
/// - Fall back to "Untitled" on empty result
fn sanitize_for_filename(raw: &str) -> String {
    use unicode_normalization::UnicodeNormalization;

    let normalized: String = raw.nfc().collect();

    let mut result = String::with_capacity(normalized.len());
    let mut prev_space = false;

    for c in normalized.chars() {
        match c {
            // Filesystem-reserved on macOS (/, :) and Windows (* ? " < > |)
            // plus backslash and NUL, and what Obsidian refuses in a name
            // (# ^ [ ]). Replace with space to preserve word gaps.
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' | '#' | '^' | '[' | ']' => {
                if !prev_space {
                    result.push(' ');
                    prev_space = true;
                }
            }
            // Whitespace first — covers \t, \n, \r which are also `is_control()`.
            c if c.is_whitespace() => {
                if !prev_space {
                    result.push(' ');
                    prev_space = true;
                }
            }
            c if c.is_control() => continue,
            c => {
                result.push(c);
                prev_space = false;
            }
        }
    }

    // Trim spaces and trailing dots (Windows rejects trailing dots/spaces).
    let trimmed = result.trim_matches(|c: char| c == ' ' || c == '.');

    let truncated = truncate_filename_stem(trimmed);

    if truncated.is_empty() {
        "Untitled".to_string()
    } else {
        truncated
    }
}

fn truncate_filename_stem(stem: &str) -> String {
    use unicode_normalization::UnicodeNormalization;

    let mut truncated = String::new();
    let mut used_nfd_bytes = 0usize;

    for c in stem.chars().take(MAX_FILENAME_STEM_CHARS) {
        let mut char_nfd_bytes = 0usize;
        let mut buf = [0u8; 4];
        for decomposed in c.encode_utf8(&mut buf).nfd() {
            char_nfd_bytes += decomposed.len_utf8();
        }

        if used_nfd_bytes + char_nfd_bytes > MAX_FILENAME_STEM_NFD_BYTES {
            break;
        }

        truncated.push(c);
        used_nfd_bytes += char_nfd_bytes;
    }

    truncated
        .trim_end_matches([' ', '.'])
        .to_string()
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    #[test]
    fn file_names_keep_out_what_obsidian_refuses() {
        assert_eq!(
            sanitize_for_filename("Force-directed #touchdesigner graph"),
            "Force-directed touchdesigner graph"
        );
        assert_eq!(sanitize_for_filename("a^b [c] #d"), "a b c d");
    }

    #[test]
    fn a_hash_inside_a_media_name_keeps_its_type() {
        assert_eq!(
            media_frontmatter_type("Force-directed #touchdesigner graph (video 1).mp4"),
            FrontmatterType::Video
        );
    }

    use super::*;

    // ── Helpers ─────────────────────────────────────────────────────────

    /// Minimal valid YAML frontmatter.
    fn minimal_yaml() -> String {
        "type: image\nsaved_at: 2026-02-26T14:30:00Z".to_string()
    }

    /// Full YAML frontmatter with all optional fields.
    fn full_yaml() -> String {
        indoc::indoc! {r#"
            type: article
            title: Test Article
            description: A test description
            url: https://example.com
            file: test.pdf
            thumbnail: test-thumb.png
            Mine Collections:
              - "[[Design]]"
              - "[[Rust]]"
            saved_at: 2026-02-26T14:30:00Z
            source: manual
            width: 1920
            height: 1080
            author: Test Author
        "#}
        .to_string()
    }

    /// Wrap YAML into a full .md file with frontmatter markers.
    fn wrap_md(yaml: &str, body: &str) -> String {
        if body.is_empty() {
            format!("---\n{}\n---\n", yaml)
        } else {
            format!("---\n{}\n---\n{}", yaml, body)
        }
    }

    fn fallback_dt() -> DateTime {
        DateTime::new("2026-04-24T00:00:00Z").unwrap()
    }

    // ── FrontmatterType ───────────────────────────────────────────────────────

    #[test]
    fn frontmatter_type_parse_image() {
        assert_eq!(FrontmatterType::from_str("image").unwrap(), FrontmatterType::Image);
    }

    #[test]
    fn frontmatter_type_parse_article() {
        assert_eq!(FrontmatterType::from_str("article").unwrap(), FrontmatterType::Article);
    }

    #[test]
    fn frontmatter_type_parse_link() {
        assert_eq!(FrontmatterType::from_str("link").unwrap(), FrontmatterType::Link);
    }

    #[test]
    fn frontmatter_type_parse_video() {
        assert_eq!(FrontmatterType::from_str("video").unwrap(), FrontmatterType::Video);
    }

    #[test]
    fn frontmatter_type_parse_file() {
        assert_eq!(FrontmatterType::from_str("file").unwrap(), FrontmatterType::File);
    }

    #[test]
    fn frontmatter_type_parse_unknown() {
        let err = FrontmatterType::from_str("unknown").unwrap_err();
        assert!(matches!(err, ElementFileError::InvalidFrontmatterType { ref value } if value == "unknown"));
    }

    #[test]
    fn frontmatter_type_as_str_roundtrip() {
        let types = [
            FrontmatterType::Image,
            FrontmatterType::Article,
            FrontmatterType::Link,
            FrontmatterType::Video,
            FrontmatterType::File,
        ];
        for bt in types {
            let s = bt.as_str();
            assert_eq!(FrontmatterType::from_str(s).unwrap(), bt);
        }
    }

    // ── DateTime ────────────────────────────────────────────────────────

    #[test]
    fn datetime_full_utc() {
        let dt = DateTime::new("2026-02-26T14:30:00Z").unwrap();
        assert_eq!(dt.as_str(), "2026-02-26T14:30:00Z");
    }

    #[test]
    fn datetime_with_timezone() {
        let dt = DateTime::new("2026-02-26T14:30:00+03:00").unwrap();
        assert_eq!(dt.as_str(), "2026-02-26T14:30:00+03:00");
    }

    #[test]
    fn datetime_local_without_zone() {
        // saved_at is written as local wall-clock time; Obsidian reads it as a date.
        let dt = DateTime::new("2026-09-27T22:25:11").unwrap();
        assert_eq!(dt.as_str(), "2026-09-27T22:25:11");
        assert!(DateTime::new("2026-09-27T22:25").is_err());
        assert!(DateTime::new("2026-09-27T24:25:11").is_err());
    }

    #[test]
    fn datetime_date_only() {
        // E20: saved_at date only is valid.
        let dt = DateTime::new("2026-02-26").unwrap();
        assert_eq!(dt.as_str(), "2026-02-26");
    }

    #[test]
    fn datetime_invalid() {
        let err = DateTime::new("not a date").unwrap_err();
        assert!(matches!(err, ElementFileError::InvalidDateTime { ref value } if value == "not a date"));
    }

    #[test]
    fn datetime_empty() {
        let err = DateTime::new("").unwrap_err();
        assert!(matches!(err, ElementFileError::InvalidDateTime { .. }));
    }

    // ── parse_frontmatter ───────────────────────────────────────────────

    #[test]
    fn parse_frontmatter_minimal() {
        let fm = parse_frontmatter(&minimal_yaml()).unwrap();
        // The `type` field is dead for elements (decision 044): whatever it says,
        // the placeholder is Article until content-based derivation runs.
        assert_eq!(fm.frontmatter_type, FrontmatterType::Article);
        assert_eq!(fm.saved_at.as_str(), "2026-02-26T14:30:00Z");
        assert!(fm.title.is_none());
        assert!(fm.tags.is_empty());
    }

    #[test]
    fn parse_frontmatter_full() {
        let fm = parse_frontmatter(&full_yaml()).unwrap();
        assert_eq!(fm.frontmatter_type, FrontmatterType::Article);
        assert_eq!(fm.title.as_deref(), Some("Test Article"));
        assert_eq!(fm.description.as_deref(), Some("A test description"));
        assert_eq!(fm.url.as_deref(), Some("https://example.com"));
        assert_eq!(fm.file.as_deref(), Some("test.pdf"));
        assert_eq!(fm.thumbnail.as_deref(), Some("test-thumb.png"));
        assert_eq!(fm.tags, vec!["Design", "Rust"]);
        assert_eq!(fm.saved_at.as_str(), "2026-02-26T14:30:00Z");
        assert_eq!(fm.source.as_deref(), Some("manual"));
        assert_eq!(fm.width, Some(1920));
        assert_eq!(fm.height, Some(1080));
        assert_eq!(fm.author.as_deref(), Some("Test Author"));
    }

    #[test]
    fn parse_frontmatter_normalizes_file_wikilink() {
        let yaml = indoc::indoc! {r#"
            type: image
            file: "[[Assets/photo 1.png|Photo]]"
            saved_at: 2026-02-26T14:30:00Z
        "#};
        let fm = parse_frontmatter(yaml).unwrap();
        assert_eq!(fm.file.as_deref(), Some("Assets/photo 1.png"));
    }

    #[test]
    fn parse_frontmatter_accepts_bang_file_wikilink() {
        let yaml = indoc::indoc! {r#"
            type: image
            file: "![[photo.png]]"
            saved_at: 2026-02-26T14:30:00Z
        "#};
        let fm = parse_frontmatter(yaml).unwrap();
        assert_eq!(fm.file.as_deref(), Some("photo.png"));
    }

    #[test]
    fn derive_element_kind_uses_body_presence_not_legacy_type() {
        let media = ElementFile {
            slug: "media".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: None,
                description: None,
                url: None,
                file: Some("photo.png".to_string()),
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-02-26T14:30:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: String::new(),
        };
        assert_eq!(derive_element_kind(&media), ElementKind::Media);

        // Decision 044: embeds are the content itself, not information about
        // it. A body holding nothing but an embed shows as the image alone.
        let embeds_only = ElementFile {
            slug: "embeds-only".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Image,
                ..media.frontmatter.clone()
            },
            body: "![[photo.png]]".to_string(),
        };
        assert_eq!(derive_element_kind(&embeds_only), ElementKind::Media);

        // Text beside the embed is the element's own voice — information shows.
        let embed_with_text = ElementFile {
            slug: "embed-with-text".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Image,
                ..media.frontmatter.clone()
            },
            body: "![[photo.png]]\n\nwhat this picture is about".to_string(),
        };
        assert_eq!(derive_element_kind(&embed_with_text), ElementKind::Article);

        let link = ElementFile {
            slug: "ai-2027".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Link,
                url: Some("https://ai-2027.com/race".to_string()),
                file: None,
                ..media.frontmatter.clone()
            },
            body: String::new(),
        };
        assert_eq!(derive_element_kind(&link), ElementKind::Link);

        let metadata_only_video = ElementFile {
            slug: "metadata-video".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Video,
                url: Some("https://example.com/watch".to_string()),
                file: None,
                ..media.frontmatter.clone()
            },
            body: String::new(),
        };
        assert_eq!(derive_element_kind(&metadata_only_video), ElementKind::Link);

        let empty_note = ElementFile {
            slug: "empty-note".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                url: None,
                file: None,
                ..media.frontmatter
            },
            body: String::new(),
        };
        assert_eq!(derive_element_kind(&empty_note), ElementKind::Article);
    }

    #[test]
    fn parse_markdown_document_no_frontmatter_defaults_article() {
        let parsed =
            parse_markdown_document("Plain Note", "# Heading\n\nBody", fallback_dt()).unwrap();
        assert_eq!(parsed.origin, "foreign_markdown");
        assert!(parsed.index_warning.is_none());
        assert_eq!(parsed.element.frontmatter.frontmatter_type, FrontmatterType::Article);
        assert!(parsed.element.frontmatter.title.is_none());
        assert_eq!(parsed.element.body, "# Heading\n\nBody");
    }

    #[test]
    fn parse_markdown_document_nested_slug_title_uses_filename_leaf() {
        let parsed = parse_markdown_document(
            "Gaming Platform/Встречи/12.04.2026 Встреча с Владом",
            "## Мои задачи\n\nBody",
            fallback_dt(),
        )
        .unwrap();
        assert!(parsed.element.frontmatter.title.is_none());
    }

    #[test]
    fn derive_title_fields_prefers_body_h1_then_legacy_title_then_filename() {
        let with_h1 = derive_title_fields("Folder/Note", Some("Legacy"), "# Heading\n\nBody");
        assert_eq!(with_h1.content_heading.as_deref(), Some("Heading"));
        assert_eq!(with_h1.display_title.as_deref(), Some("Heading"));
        assert_eq!(with_h1.fallback_label, "Note");

        let legacy_only = derive_title_fields("Folder/Note", Some("Legacy"), "Body");
        assert!(legacy_only.content_heading.is_none());
        assert_eq!(legacy_only.display_title.as_deref(), Some("Legacy"));
        assert_eq!(legacy_only.fallback_label, "Note");

        let fallback_only = derive_title_fields("Folder/Note", None, "Body");
        assert!(fallback_only.content_heading.is_none());
        assert!(fallback_only.display_title.is_none());
        assert_eq!(fallback_only.fallback_label, "Note");
    }

    #[test]
    fn strip_first_markdown_h1_removes_only_the_leading_h1_line() {
        let body = "# Heading\n\nParagraph\n\n## Subheading";
        assert_eq!(strip_first_markdown_h1(body), "Paragraph\n\n## Subheading");
    }

    #[test]
    fn build_preview_text_strips_markdown_and_truncates_on_word_boundary() {
        let body = "## Мои задачи\n\n- [ ] Создать **plan.md** проекта — формализовать все договорённости и роудмап в одном документе\n- [ ] Dogfood всех сценариев: пройти полный путь игрока, разработчика, фандера и спекулянта на платформе\n![[image.jpg]]";
        let preview = build_preview_text(body, 120);
        assert_eq!(
            preview,
            "Мои задачи Создать plan.md проекта — формализовать все договорённости и роудмап в одном документе Dogfood всех…"
        );
        assert!(!preview.contains("[ ]"));
        assert!(!preview.contains("![["));
        assert!(!preview.ends_with("платфор…"));
    }

    #[test]
    fn markdown_to_plain_text_strips_article_heading_and_wikilink_embed() {
        // Mirrors a clipped article: H1 title, an inline-media wikilink whose
        // name carries dots and parens, then caption and body. Search excerpts
        // build on this output, so the raw `#` and `![[...]]` must be gone.
        let body = "# Как искусственный интеллект повлияет на рынок труда\n\n![[Как искусственный интеллект повлияет на рынок труда (image 1).webp]]\n\nSmith Collection / Gado / Getty Images\n\nАмериканский The Wall Street Journal провёл опрос.";
        let plain = markdown_to_plain_text(body);
        assert!(!plain.contains("![["));
        assert!(!plain.contains(".webp"));
        assert!(!plain.contains('#'));
        assert!(plain
            .starts_with("Как искусственный интеллект повлияет на рынок труда Smith Collection"));
        assert!(plain.contains("Американский The Wall Street Journal провёл опрос."));
    }

    #[test]
    fn parse_markdown_document_hr_at_top_without_closing_fence_is_foreign() {
        let parsed =
            parse_markdown_document("hr", "---\n\n# Header\n\nBody", fallback_dt()).unwrap();
        assert_eq!(parsed.origin, "foreign_markdown");
        assert_eq!(parsed.element.body, "---\n\n# Header\n\nBody");
    }

    #[test]
    fn parse_markdown_document_ignores_unknown_type_without_warning() {
        // Decision 044: `type` is dead for elements, so an unknown value is not
        // a defect worth warning about — it is simply not read.
        let input = "---\ntype: meeting\nMine Collections: [\"[[Design/Typography]]\"]\n---\nBody";
        let parsed = parse_markdown_document("meeting-note", input, fallback_dt()).unwrap();
        assert_eq!(parsed.index_warning, None);
        assert_eq!(parsed.element.frontmatter.frontmatter_type, FrontmatterType::Article);
        assert_eq!(parsed.element.frontmatter.tags, vec!["Design/Typography"]);
    }

    #[test]
    fn parse_markdown_document_invalid_saved_at_uses_fallback_with_warning() {
        let input = "---\ntype: article\nsaved_at: not-a-date\n---\nBody";
        let parsed = parse_markdown_document("bad-date", input, fallback_dt()).unwrap();
        assert_eq!(parsed.index_warning.as_deref(), Some("invalid_saved_at"));
        assert_eq!(
            parsed.element.frontmatter.saved_at.as_str(),
            "2026-04-24T00:00:00Z"
        );
    }

    #[test]
    fn parse_markdown_document_malformed_yaml_indexes_whole_file_with_warning() {
        let input = "---\ntype: article\n\tsaved_at: broken\n---\nBody";
        let parsed = parse_markdown_document("bad-yaml", input, fallback_dt()).unwrap();
        assert_eq!(parsed.origin, "malformed_frontmatter");
        assert_eq!(
            parsed.index_warning.as_deref(),
            Some("malformed_frontmatter")
        );
        assert_eq!(parsed.element.body, input);
    }

    #[test]
    fn parse_markdown_document_obsidian_tags_are_user_metadata() {
        let input = "---\ntags: \"#design typography\"\n---\nBody";
        let parsed = parse_markdown_document("tags", input, fallback_dt()).unwrap();
        assert!(parsed.element.frontmatter.tags.is_empty());
    }

    #[test]
    fn parse_markdown_document_mine_collections_are_canonical_wikilinks() {
        let input =
            "---\ntags: \"#design typography\"\nMine Collections:\n  - \"[[Аркада]]\"\n---\nBody";
        let parsed = parse_markdown_document("tags", input, fallback_dt()).unwrap();
        assert_eq!(parsed.element.frontmatter.tags, vec!["Аркада"]);
    }

    #[test]
    fn parse_markdown_document_inline_body_tag_does_not_mutate_tags() {
        let parsed = parse_markdown_document("inline", "Body #typography", fallback_dt()).unwrap();
        assert!(parsed.element.frontmatter.tags.is_empty());
        assert_eq!(parsed.element.body, "Body #typography");
    }

    #[test]
    fn parse_frontmatter_empty_string() {
        // E3: empty frontmatter.
        let err = parse_frontmatter("").unwrap_err();
        assert!(matches!(err, ElementFileError::EmptyFrontmatter));
    }

    #[test]
    fn parse_frontmatter_whitespace_only() {
        let err = parse_frontmatter("   \n  \n  ").unwrap_err();
        assert!(matches!(err, ElementFileError::EmptyFrontmatter));
    }

    #[test]
    fn parse_frontmatter_missing_type() {
        // Decision 044: `type` is not required — an element without it is simply a
        // element, and content derivation names it later.
        let yaml = "saved_at: 2026-02-26T14:30:00Z";
        let fm = parse_frontmatter(yaml).unwrap();
        assert_eq!(fm.frontmatter_type, FrontmatterType::Article);
    }

    #[test]
    fn parse_frontmatter_invalid_type() {
        // Decision 044: an unknown `type` is ignored, not rejected — the field
        // is dead for elements and only `channel` is still read.
        let yaml = "type: unknown\nsaved_at: 2026-02-26T14:30:00Z";
        let fm = parse_frontmatter(yaml).unwrap();
        assert_eq!(fm.frontmatter_type, FrontmatterType::Article);

        let channel = parse_frontmatter("type: channel\nsaved_at: 2026-02-26T14:30:00Z").unwrap();
        assert_eq!(channel.frontmatter_type, FrontmatterType::Channel);
    }

    /// SPEC_COLLECTION_ORDER.md, КП4: `saved_at` as written, nothing in its
    /// place when the note has none, a bad one or no properties.
    #[test]
    fn written_saved_at_substitutes_nothing() {
        assert_eq!(
            written_saved_at("---\ntype: channel\nsaved_at: 2026-02-02T00:00:00Z\n---\n"),
            Some(DateTime::new("2026-02-02T00:00:00Z").unwrap())
        );
        assert_eq!(written_saved_at("---\ntype: channel\n---\n"), None);
        assert_eq!(written_saved_at("---\nsaved_at: yesterday\n---\n"), None);
        assert_eq!(written_saved_at("# A note without properties\n"), None);
        assert_eq!(written_saved_at("---\n: : broken\n---\n"), None);
    }

    /// Pages written before positions became signed read as they did; a new
    /// collection's place before 0 reads back and is written as it reads
    /// (SPEC_DEEP_AUDIT.md, Е6.2).
    #[test]
    fn a_collection_position_reads_from_zero_up_and_below_zero() {
        for (written, read) in [("0", Some(0)), ("12", Some(12)), ("-3", Some(-3)), ("first", None)] {
            let fm = parse_frontmatter(&format!(
                "type: channel\nposition: {written}\nsaved_at: 2026-02-26T14:30:00Z"
            ))
            .unwrap();
            assert_eq!(fm.position, read, "position: {written}");
        }
        let mut fm = parse_frontmatter("type: channel\nsaved_at: 2026-02-26T14:30:00Z").unwrap();
        fm.position = Some(-3);
        let rendered = render_frontmatter_fields(&fm);
        assert!(rendered.iter().flatten().any(|line| line == "position: -3"));
    }

    #[test]
    fn parse_frontmatter_missing_saved_at() {
        // E6
        let yaml = "type: image";
        let err = parse_frontmatter(yaml).unwrap_err();
        assert!(matches!(
            err,
            ElementFileError::MissingRequiredField { field: "saved_at" }
        ));
    }

    #[test]
    fn parse_frontmatter_invalid_saved_at() {
        // E7
        let yaml = "type: image\nsaved_at: not a date";
        let err = parse_frontmatter(yaml).unwrap_err();
        assert!(matches!(err, ElementFileError::InvalidDateTime { .. }));
    }

    #[test]
    fn parse_frontmatter_no_tags() {
        // E8: missing tags is OK, defaults to empty vec.
        let yaml = "type: image\nsaved_at: 2026-02-26T14:30:00Z";
        let fm = parse_frontmatter(yaml).unwrap();
        assert!(fm.tags.is_empty());
    }

    #[test]
    fn parse_frontmatter_obsidian_tags_ignored_for_collections() {
        let yaml = "type: image\nsaved_at: 2026-02-26T14:30:00Z\ntags: single-string";
        let fm = parse_frontmatter(yaml).unwrap();
        assert!(fm.tags.is_empty());
    }

    #[test]
    fn parse_frontmatter_mine_collections_rejects_non_string_items() {
        let yaml = "type: link\nsaved_at: 2026-02-26T14:30:00Z\nMine Collections:\n  - \"[[Design]]\"\n  - 1";
        let err = parse_frontmatter(yaml).unwrap_err();
        assert!(matches!(err, ElementFileError::InvalidTagValue));
    }

    #[test]
    fn parse_frontmatter_mine_collections_ignores_raw_non_wikilinks() {
        let yaml = "type: link\nsaved_at: 2026-02-26T14:30:00Z\ntags:\n  - obsidian\nMine Collections:\n  - raw\n  - \"[[Mine]]\"";
        let fm = parse_frontmatter(yaml).unwrap();
        assert_eq!(fm.tags, vec!["Mine"]);
    }

    #[test]
    fn parse_frontmatter_related_notes_normalizes_wikilinks() {
        let yaml = "type: image\nsaved_at: 2026-02-26T14:30:00Z\nMine Related Notes:\n  - \"[[Source Note]]\"\n  - \"[[Aliased Note|display]]\"\n  - Raw Note\n  - 42\nMine Source Media: Source Note (image 1).jpg";
        let fm = parse_frontmatter(yaml).unwrap();
        assert_eq!(
            fm.related_notes,
            vec!["Source Note", "Aliased Note", "Raw Note"]
        );
        assert_eq!(
            fm.source_media.as_deref(),
            Some("Source Note (image 1).jpg")
        );
    }

    #[test]
    fn serialize_frontmatter_related_notes_as_wikilinks() {
        let yaml = "type: image\nsaved_at: 2026-02-26T14:30:00Z\nMine Related Notes:\n  - Source Note\nMine Source Media: source.jpg";
        let fm = parse_frontmatter(yaml).unwrap();
        let serialized = serialize_frontmatter(&fm);
        assert!(serialized.contains("Mine Related Notes:\n  - \"[[Source Note]]\""));
        assert!(serialized.contains("Mine Source Media: source.jpg"));
    }

    #[test]
    fn parse_frontmatter_unknown_fields_ignored() {
        // E10: unknown fields are silently ignored (forward compatibility).
        let yaml =
            "type: image\nsaved_at: 2026-02-26T14:30:00Z\ncustom_field: whatever\nanother: 42";
        let fm = parse_frontmatter(yaml).unwrap();
        // `type: image` is one more ignored field now (decision 044).
        assert_eq!(fm.frontmatter_type, FrontmatterType::Article);
    }

    #[test]
    fn parse_frontmatter_invalid_yaml() {
        // E19: tabs used for indentation (YAML forbids tab indentation).
        let yaml = "type: image\n\tsaved_at: 2026-02-26T14:30:00Z";
        let err = parse_frontmatter(yaml).unwrap_err();
        assert!(matches!(err, ElementFileError::YamlParse { .. }));
    }

    #[test]
    fn parse_frontmatter_saved_at_date_only() {
        // E20
        let yaml = "type: image\nsaved_at: 2026-02-26";
        let fm = parse_frontmatter(yaml).unwrap();
        assert_eq!(fm.saved_at.as_str(), "2026-02-26");
    }

    // ── parse_element ─────────────────────────────────────────────────────

    #[test]
    fn parse_element_minimal() {
        let content = wrap_md(&minimal_yaml(), "");
        let element = parse_element("test-slug", &content).unwrap();
        assert_eq!(element.slug, "test-slug");
        // No file, no body, no url: the derived type is an empty article,
        // whatever the legacy `type:` line used to claim (decision 044).
        assert_eq!(element.frontmatter.frontmatter_type, FrontmatterType::Article);
        assert!(element.body.is_empty());
    }

    #[test]
    fn parse_element_with_body() {
        let content = wrap_md(&minimal_yaml(), "Hello, world!\n\nSecond paragraph.");
        let element = parse_element("my-element", &content).unwrap();
        assert_eq!(element.body, "Hello, world!\n\nSecond paragraph.");
    }

    #[test]
    fn parse_element_no_frontmatter() {
        // E1
        let err = parse_element("slug", "no dashes here").unwrap_err();
        assert!(matches!(err, ElementFileError::NoFrontmatter));
    }

    #[test]
    fn parse_element_unclosed_frontmatter() {
        // E2
        let err = parse_element("slug", "---\ntype: image\nno closing marker").unwrap_err();
        assert!(matches!(err, ElementFileError::UnclosedFrontmatter));
    }

    #[test]
    fn parse_element_empty_frontmatter() {
        // E3
        let err = parse_element("slug", "---\n---\n").unwrap_err();
        assert!(matches!(err, ElementFileError::EmptyFrontmatter));
    }

    #[test]
    fn parse_element_empty_slug() {
        // E18
        let content = wrap_md(&minimal_yaml(), "");
        let err = parse_element("", &content).unwrap_err();
        assert!(matches!(err, ElementFileError::EmptySlug));
    }

    #[test]
    fn parse_element_body_with_triple_dashes() {
        // E11: --- inside body is just text, not a frontmatter marker.
        let body = "Some text\n---\nMore text after dashes";
        let content = wrap_md(&minimal_yaml(), body);
        let element = parse_element("slug", &content).unwrap();
        assert_eq!(element.body, body);
    }

    #[test]
    fn parse_element_only_frontmatter_no_body() {
        // E17: file with only frontmatter is valid, body is empty.
        let content = format!("---\n{}\n---\n", minimal_yaml());
        let element = parse_element("slug", &content).unwrap();
        assert!(element.body.is_empty());
    }

    #[test]
    fn parse_element_unicode_body() {
        // E12: unicode in body.
        let body = "Привет, мир! 日本語テスト 🌸";
        let content = wrap_md(&minimal_yaml(), body);
        let element = parse_element("slug", &content).unwrap();
        assert_eq!(element.body, body);
    }

    // ── serialize_frontmatter ───────────────────────────────────────────

    #[test]
    fn quotes_a_title_that_ends_in_a_colon() {
        // Unquoted, `title: … garden:` reads as a key with no value and the
        // whole front matter fails to parse — a real clipped post did this.
        assert_eq!(
            super::yaml_quote("turning my notes into a garden:"),
            "\"turning my notes into a garden:\""
        );
        // A colon inside a word still needs no quotes: YAML only breaks on the
        // separator forms.
        assert_eq!(super::yaml_quote("ratio 16:9"), "ratio 16:9");
    }

    /// SPEC_DEEP_AUDIT.md, Е1.2: a value with line breaks is written as an
    /// escaped double-quoted scalar and reads back as the same value.
    #[test]
    fn a_value_with_line_breaks_reads_back_unchanged() {
        for value in ["one\ntwo", "one\r\ntwo: \"x\"\n", "bell\u{7}\ttab", "trailing\n"] {
            let line = format!("title: {}", super::yaml_quote(value));
            assert!(!line.contains('\n'), "{line:?}");
            let read: serde_yaml::Value = serde_yaml::from_str(&line).unwrap();
            assert_eq!(read["title"].as_str(), Some(value), "{line:?}");
        }
    }

    #[test]
    fn serialize_frontmatter_minimal() {
        let fm = Frontmatter {
            frontmatter_type: FrontmatterType::Image,
            title: None,
            description: None,
            url: None,
            file: None,
            thumbnail: None,
            video_covers: Vec::new(),
            tags: vec![],
            related_notes: Vec::new(),
            source_media: None,
            saved_at: DateTime::new("2026-02-26T14:30:00Z").unwrap(),
            source: None,
            width: None,
            height: None,
            author: None,
            position: None,
            color: None,
            icon: None,
        };
        let yaml = serialize_frontmatter(&fm);
        // Elements carry no `type` line at all (decision 044); saved_at stays.
        assert!(!yaml.contains("type:"));
        assert!(yaml.contains("saved_at: 2026-02-26T14:30:00Z"));
        // None fields must not appear.
        assert!(!yaml.contains("title:"));
        assert!(!yaml.contains("description:"));
        // Empty collections must not appear.
        assert!(!yaml.contains("tags:"));
        assert!(!yaml.contains("Mine Collections:"));
    }

    #[test]
    fn serialize_frontmatter_with_optional_fields() {
        let fm = Frontmatter {
            frontmatter_type: FrontmatterType::Article,
            title: Some("My Title".to_string()),
            description: Some("Desc".to_string()),
            url: Some("https://example.com".to_string()),
            file: None,
            thumbnail: None,
            video_covers: Vec::new(),
            tags: vec!["tag1".to_string(), "tag2".to_string()],
            related_notes: Vec::new(),
            source_media: None,
            saved_at: DateTime::new("2026-02-26T14:30:00Z").unwrap(),
            source: Some("manual".to_string()),
            width: None,
            height: None,
            author: Some("Author".to_string()),
            position: None,
            color: None,
            icon: None,
        };
        let yaml = serialize_frontmatter(&fm);
        assert!(!yaml.contains("type:"));
        assert!(yaml.contains("title: My Title"));
        assert!(yaml.contains("Mine Collections:"));
        assert!(!yaml.contains("tags:"));
        assert!(yaml.contains("- \"[[tag1]]\""));
        assert!(yaml.contains("- \"[[tag2]]\""));
        assert!(yaml.contains("author: Author"));
    }

    #[test]
    fn serialize_frontmatter_writes_file_as_wikilink() {
        let fm = Frontmatter {
            frontmatter_type: FrontmatterType::Image,
            title: None,
            description: None,
            url: None,
            file: Some("photo.png".to_string()),
            thumbnail: None,
            video_covers: Vec::new(),
            tags: vec![],
            related_notes: Vec::new(),
            source_media: None,
            saved_at: DateTime::new("2026-02-26T14:30:00Z").unwrap(),
            source: None,
            width: None,
            height: None,
            author: None,
            position: None,
            color: None,
            icon: None,
        };
        let yaml = serialize_frontmatter(&fm);
        assert!(yaml.contains("file: \"[[photo.png]]\""));
    }

    #[test]
    fn serialize_frontmatter_field_order() {
        let fm = Frontmatter {
            frontmatter_type: FrontmatterType::Image,
            title: Some("T".to_string()),
            description: Some("D".to_string()),
            url: Some("U".to_string()),
            file: Some("F".to_string()),
            thumbnail: Some("TH".to_string()),
            video_covers: Vec::new(),
            tags: vec!["tag".to_string()],
            related_notes: vec!["Related".to_string()],
            source_media: Some("Source (image 1).jpg".to_string()),
            saved_at: DateTime::new("2026-02-26").unwrap(),
            source: Some("S".to_string()),
            width: Some(100),
            height: Some(200),
            author: Some("A".to_string()),
            position: None,
            color: None,
            icon: None,
        };
        let yaml = serialize_frontmatter(&fm);
        // Per spec: type, title, description, url, file, thumbnail,
        // Mine Collections, Mine Related Notes, Mine Source Media, saved_at,
        // source, width, height, author.
        // Elements have no `type` line (decision 044); the order starts at title.
        assert!(yaml.find("type:").is_none());
        let pos_title = yaml.find("title:").unwrap();
        let pos_desc = yaml.find("description:").unwrap();
        let pos_url = yaml.find("url:").unwrap();
        let pos_file = yaml.find("file:").unwrap();
        let pos_thumb = yaml.find("thumbnail:").unwrap();
        let pos_tags = yaml.find("Mine Collections:").unwrap();
        let pos_related = yaml.find("Mine Related Notes:").unwrap();
        let pos_source_media = yaml.find("Mine Source Media:").unwrap();
        let pos_saved = yaml.find("saved_at:").unwrap();
        let pos_source = yaml.find("source:").unwrap();
        let pos_width = yaml.find("width:").unwrap();
        let pos_height = yaml.find("height:").unwrap();
        let pos_author = yaml.find("author:").unwrap();
        assert!(pos_title < pos_desc);
        assert!(pos_desc < pos_url);
        assert!(pos_url < pos_file);
        assert!(pos_file < pos_thumb);
        assert!(pos_thumb < pos_tags);
        assert!(pos_tags < pos_related);
        assert!(pos_related < pos_source_media);
        assert!(pos_source_media < pos_saved);
        assert!(pos_saved < pos_source);
        assert!(pos_source < pos_width);
        assert!(pos_width < pos_height);
        assert!(pos_height < pos_author);
    }

    // ── serialize_element ─────────────────────────────────────────────────

    #[test]
    fn serialize_element_empty_body() {
        let element = ElementFile {
            slug: "test".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Image,
                title: None,
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-02-26T14:30:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: String::new(),
        };
        let output = serialize_element(&element);
        assert!(output.starts_with("---\n"));
        assert!(output.contains("\n---\n"));
    }

    #[test]
    fn serialize_element_with_body() {
        let element = ElementFile {
            slug: "test".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: Some("Hello".to_string()),
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-02-26T14:30:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: "Article body here.".to_string(),
        };
        let output = serialize_element(&element);
        assert!(output.ends_with("Article body here."));
    }

    // ── Roundtrip (E16) ─────────────────────────────────────────────────

    #[test]
    fn roundtrip_minimal() {
        let content = wrap_md(&minimal_yaml(), "");
        let element = parse_element("slug", &content).unwrap();
        let serialized = serialize_element(&element);
        let reparsed = parse_element("slug", &serialized).unwrap();
        assert_eq!(element, reparsed);
    }

    #[test]
    fn roundtrip_full() {
        let content = wrap_md(&full_yaml(), "Body with **markdown** and [[wikilinks]].");
        let element = parse_element("my-article", &content).unwrap();
        let serialized = serialize_element(&element);
        let reparsed = parse_element("my-article", &serialized).unwrap();
        assert_eq!(element, reparsed);
    }

    #[test]
    fn roundtrip_with_dashes_in_body() {
        // E11: body containing --- should survive roundtrip.
        let body = "Text before\n---\nText after dashes\n---\nMore";
        let content = wrap_md(&minimal_yaml(), body);
        let element = parse_element("slug", &content).unwrap();
        let serialized = serialize_element(&element);
        let reparsed = parse_element("slug", &serialized).unwrap();
        assert_eq!(element.body, reparsed.body);
    }

    // ── extract_note_wikilinks ──────────────────────────────────────────

    #[test]
    fn note_wikilinks_basic() {
        let result = extract_note_wikilinks("text [[foo]] more [[bar]]");
        assert_eq!(result, vec!["foo", "bar"]);
    }

    #[test]
    fn note_wikilinks_exclude_media_embeds() {
        let result = extract_note_wikilinks("![[image.png]]");
        assert!(result.is_empty());
    }

    #[test]
    fn note_wikilinks_mixed_body_preserves_alias_and_fragment() {
        let result = extract_note_wikilinks(
            "See [[Existing Note#^block-id|Label]]\n\
             ![[photo.jpg|Caption]]\n\
             and [[Second Note|Second]].",
        );
        assert_eq!(
            result,
            vec!["Existing Note#^block-id|Label", "Second Note|Second"]
        );
    }

    #[test]
    fn note_wikilinks_ignore_media_filename_containing_hash() {
        let result = extract_note_wikilinks(
            "![[Building weather #indiegame (video 1).mp4|Preview]]\n\
             [[Actual Note#Section|Read it]]",
        );
        assert_eq!(result, vec!["Actual Note#Section|Read it"]);
    }

    #[test]
    fn note_wikilinks_empty_ignored() {
        // E14: empty wikilinks are ignored.
        let result = extract_note_wikilinks("[[]] [[ ]]");
        assert!(result.is_empty());
    }

    #[test]
    fn note_wikilinks_trimmed() {
        let result = extract_note_wikilinks("[[ spaces ]]");
        assert_eq!(result, vec!["spaces"]);
    }

    #[test]
    fn note_wikilinks_no_links() {
        let result = extract_note_wikilinks("no links here");
        assert!(result.is_empty());
    }

    #[test]
    fn note_wikilinks_dedup() {
        // E15: duplicates removed.
        let result = extract_note_wikilinks("[[a]] text [[a]]");
        assert_eq!(result, vec!["a"]);
    }

    #[test]
    fn note_wikilinks_nested_takes_inner() {
        // Per spec: nested [[foo [[bar]]]] — each [[ resets the match start,
        // so the first ]] matches the most recent [[ → result is ["bar"].
        let result = extract_note_wikilinks("[[foo [[bar]]]]");
        assert!(result.contains(&"bar".to_string()));
        assert!(!result.contains(&"foo [[bar".to_string()));
    }

    #[test]
    fn note_wikilinks_multiple_on_same_line() {
        let result = extract_note_wikilinks("see [[alpha]] and [[beta]] and [[gamma]]");
        assert_eq!(result.len(), 3);
        assert!(result.contains(&"alpha".to_string()));
        assert!(result.contains(&"beta".to_string()));
        assert!(result.contains(&"gamma".to_string()));
    }

    #[test]
    fn note_wikilinks_multiline() {
        let result = extract_note_wikilinks("line one [[foo]]\nline two [[bar]]");
        assert_eq!(result, vec!["foo", "bar"]);
    }

    // ── inline media parsing ───────────────────────────────────────────

    #[test]
    fn normalize_local_markdown_url_decodes_local_filename() {
        assert_eq!(
            normalize_local_markdown_url("Title%20%28image%201%29.jpg"),
            "Title (image 1).jpg"
        );
    }

    #[test]
    fn normalize_local_markdown_url_preserves_remote_url() {
        let url = "https://cdn.example.com/path%20with%20space.jpg";
        assert_eq!(normalize_local_markdown_url(url), url);
    }

    #[test]
    fn inline_media_reads_wikilink() {
        let body = "intro\n\n![[Title (image 1).jpg]]\n\nmore";
        assert_eq!(iter_inline_media_sources(body), vec!["Title (image 1).jpg"]);
    }

    #[test]
    fn inline_media_reads_wikilink_with_alt() {
        let body = "![[Title (image 1).jpg|a caption]]";
        assert_eq!(iter_inline_media_sources(body), vec!["Title (image 1).jpg"]);
    }

    #[test]
    fn inline_media_reads_mixed_wikilink_and_markdown() {
        let body = "![[Note (image 1).png]]\n\ncontext\n\n\
                    ![](https://cdn.example.com/remote.jpg)\n\n\
                    ![](Title%20%28video%201%29.mp4)";
        assert_eq!(
            iter_inline_media_sources(body),
            vec![
                "Note (image 1).png",
                "https://cdn.example.com/remote.jpg",
                "Title (video 1).mp4",
            ]
        );
    }

    #[test]
    fn inline_media_ignores_malformed_wikilink_without_closing() {
        let body = "![[Unclosed wikilink";
        assert!(iter_inline_media_sources(body).is_empty());
    }

    /// В1.1: a Markdown image destination ends where CommonMark ends it, not
    /// at the first `)`: a title in any of its three forms, a destination in
    /// angle brackets and the balanced parentheses of Mine's own media names
    /// all leave the file name as it is on disk.
    #[test]
    fn inline_media_reads_markdown_destinations_the_commonmark_way() {
        let body = "![x](../Media/p.jpg \"t\")\n\
                    ![x](../Media/s.jpg 't')\n\
                    ![x](../Media/r.jpg (t))\n\
                    ![x](<../Media/p q.jpg>)\n\
                    ![x](<../Media/a (b).jpg> \"t\")\n\
                    ![x](../Media/Foo (image 1).jpg)\n\
                    ![x](../Media/Bar%20%28image%202%29.jpg \"t\")\n\
                    ![x](../Media/esc\\(1\\).jpg)";
        assert_eq!(
            iter_inline_media_sources(body),
            vec![
                "../Media/p.jpg",
                "../Media/s.jpg",
                "../Media/r.jpg",
                "../Media/p q.jpg",
                "../Media/a (b).jpg",
                "../Media/Foo (image 1).jpg",
                "../Media/Bar (image 2).jpg",
                "../Media/esc(1).jpg",
            ]
        );
    }

    /// Г1.2: a destination is decoded once and a fragment exists only where
    /// `#` is written: `%23` and `%25` stay in the file name.
    #[test]
    fn inline_media_sources_are_decoded_once() {
        let body = "![](../Media/photo%23tag.jpg) ![](../Media/a%2520b.jpg) ![](a.jpg#crop) ![](https://e.com/a%20b.jpg)";
        assert_eq!(
            iter_inline_media_sources(body),
            vec!["../Media/photo#tag.jpg", "../Media/a%20b.jpg", "a.jpg", "https://e.com/a%20b.jpg"]
        );
    }

    /// Г1.4: each reference comes with the bytes it occupies; an embed ends
    /// on its own line.
    #[test]
    fn inline_media_spans_locate_each_reference() {
        let body = "a ![x](p.jpg \"t\") ![[q.jpg|y]] ![[broken\n![](<r s.jpg>)";
        let found = inline_media_spans(body);
        let spans: Vec<(&str, &str)> = found
            .iter()
            .map(|span| (&body[span.range.clone()], span.reference.source.as_str()))
            .collect();
        assert_eq!(
            spans,
            vec![("![x](p.jpg \"t\")", "p.jpg"), ("![[q.jpg|y]]", "q.jpg"), ("![](<r s.jpg>)", "r s.jpg")]
        );
    }

    /// Г1.1: every form Obsidian reads as a link to a file is a reference to
    /// it, code included; remote destinations are none.
    #[test]
    fn file_references_cover_every_link_form() {
        let body = "[[doc.pdf]] [[alias.pdf|a]] [[page.pdf#page=2]] ![[e.jpg]]\n\
                    [m](../Media/m.pdf) [![x](../Media/n%20o.jpg)](https://e.com) ![a][r]\n\
                    [w](https://e.com/w.pdf) `[c](code.pdf)`\n\n\
                    [r]: ../Media/r.pdf \"t\"\n";
        let found = iter_file_references(body);
        let references: Vec<(&str, LinkSyntax)> = found
            .iter()
            .map(|reference| (reference.target.as_str(), reference.syntax))
            .collect();
        assert_eq!(
            references,
            vec![
                ("doc.pdf", LinkSyntax::Obsidian),
                ("alias.pdf", LinkSyntax::Obsidian),
                ("page.pdf#page=2", LinkSyntax::Obsidian),
                ("e.jpg", LinkSyntax::Obsidian),
                ("../Media/m.pdf", LinkSyntax::MarkdownPath),
                ("../Media/n o.jpg", LinkSyntax::MarkdownPath),
                ("code.pdf", LinkSyntax::MarkdownPath),
                ("../Media/r.pdf", LinkSyntax::MarkdownPath),
            ]
        );
    }

    /// В1.1: what is left of an element once its media is removed does not keep
    /// the tail of a destination with a title or with parentheses.
    #[test]
    fn body_without_media_embeds_drops_whole_markdown_images() {
        assert_eq!(
            body_without_media_embeds("![x](Foo (image 1).jpg)![y](p.jpg \"t\")"),
            ""
        );
    }

    // ── suggest_slug ────────────────────────────────────────────────────

    #[test]
    fn slug_from_title_ascii_preserves_case_and_spaces() {
        let slug = suggest_slug(Some("Hello World"), None);
        assert_eq!(slug, "Hello World");
    }

    #[test]
    fn slug_from_title_cyrillic_preserved() {
        let slug = suggest_slug(Some("Как устроен CRDT"), None);
        assert_eq!(slug, "Как устроен CRDT");
    }

    #[test]
    fn slug_from_title_mixed_unicode() {
        let slug = suggest_slug(Some("日本語 テスト"), None);
        assert_eq!(slug, "日本語 テスト");
    }

    #[test]
    fn slug_from_url_preserves_domain_and_path() {
        let slug = suggest_slug(None, Some("https://stripe.com/blog/api"));
        // URL path separators collapse to single space.
        assert_eq!(slug, "stripe.com blog api");
    }

    #[test]
    fn slug_no_input_defaults_to_untitled() {
        let slug = suggest_slug(None, None);
        assert_eq!(slug, "Untitled");
    }

    #[test]
    fn slug_empty_title_falls_back_to_url() {
        let slug = suggest_slug(Some("   "), Some("https://example.com"));
        assert_eq!(slug, "example.com");
    }

    #[test]
    fn a_title_of_separators_alone_names_nothing() {
        for placeholder in [
            "-", " - ", "|", "—", "– | –", "...", "…", "・", "－", "｜", "·", "•", "»", "* * *",
            "\u{200B}", "\u{00A0}-\u{00A0}", "",
        ] {
            assert!(!is_name_text(placeholder), "{placeholder:?} is a placeholder");
        }
        for name in [
            "Parachute Wide Track Pants - Navy", "앵글런", "2026", "Ⅻ", "🔥", "★", "a", "-a-", "日本語",
        ] {
            assert!(is_name_text(name), "{name:?} is a name");
        }
    }

    #[test]
    fn slug_title_of_separators_alone_falls_back_to_url_then_untitled() {
        let url = "https://m.en.anglan.co.kr/product/parachute-wide-track-pants-navy/4455/";
        assert_eq!(
            suggest_slug(Some("-"), Some(url)),
            "m.en.anglan.co.kr product parachute-wide-track-pants-navy 4455"
        );
        assert_eq!(suggest_slug(Some("—"), None), "Untitled");
        assert_eq!(suggest_slug(Some("🔥"), None), "🔥");
    }

    #[test]
    fn a_heading_of_separators_alone_is_not_written() {
        assert_eq!(ensure_body_starts_with_h1("Text", "-"), "Text");
        assert_eq!(ensure_body_starts_with_h1("Text", " | "), "Text");
        assert_eq!(ensure_body_starts_with_h1("Text", "Navy - Pants"), "# Navy - Pants\n\nText");
    }

    #[test]
    fn slug_title_takes_precedence() {
        let slug = suggest_slug(Some("My Title"), Some("https://example.com"));
        assert_eq!(slug, "My Title");
    }

    #[test]
    fn slug_truncated_to_100_chars() {
        let long_title = "a".repeat(200);
        let slug = suggest_slug(Some(&long_title), None);
        assert_eq!(slug.chars().count(), 100);
    }

    #[test]
    fn slug_truncated_to_filesystem_byte_budget_for_cjk() {
        use unicode_normalization::UnicodeNormalization;

        let long_title: String = "日".repeat(200);
        let slug = suggest_slug(Some(&long_title), None);

        assert!(slug.chars().count() < 100);
        assert!(slug.nfd().map(|c| c.len_utf8()).sum::<usize>() <= MAX_FILENAME_STEM_NFD_BYTES);
        assert!(slug.ends_with('日'));
    }

    #[test]
    fn slug_truncation_preserves_unicode_boundaries() {
        use unicode_normalization::UnicodeNormalization;

        let long_title = "到着時刻に変更しました。その他、駅名の誤植とJRの管轄が違うとのことで２箇所修正しました。"
            .repeat(20);
        let slug = suggest_slug(Some(&long_title), None);

        assert!(slug.nfd().map(|c| c.len_utf8()).sum::<usize>() <= MAX_FILENAME_STEM_NFD_BYTES);
        assert!(!slug.ends_with('\u{fffd}'));
    }

    #[test]
    fn slug_filesystem_unsafe_chars_become_spaces() {
        let slug = suggest_slug(Some("file/with:bad*chars?"), None);
        assert!(!slug.contains('/'));
        assert!(!slug.contains(':'));
        assert!(!slug.contains('*'));
        assert!(!slug.contains('?'));
        // Runs of replacements collapse into a single space.
        assert!(!slug.contains("  "));
    }

    #[test]
    fn slug_keeps_parentheses_brackets_punctuation() {
        let slug = suggest_slug(Some("Note (draft, v1)"), None);
        assert_eq!(slug, "Note (draft, v1)");
    }

    #[test]
    fn slug_trims_leading_trailing_spaces_and_dots() {
        let slug = suggest_slug(Some(". . .Hello World. . ."), None);
        assert_eq!(slug, "Hello World");
    }

    #[test]
    fn slug_collapses_whitespace_runs() {
        let slug = suggest_slug(Some("Hello     world\t\tthere"), None);
        assert_eq!(slug, "Hello world there");
    }

    #[test]
    fn slug_strips_control_characters() {
        let slug = suggest_slug(Some("Hello\x01World\x07"), None);
        assert_eq!(slug, "HelloWorld");
    }

    #[test]
    fn slug_nfc_normalizes_decomposed_cyrillic() {
        // NFD: "и" + combining breve
        let nfd_title = "\u{0438}\u{0306}ог";
        let slug = suggest_slug(Some(nfd_title), None);
        // Expected NFC: "йог"
        assert_eq!(slug, "\u{0439}ог");
    }

    // ── compute_body_hash (18.G) ────────────────────────────────────────

    #[test]
    fn body_hash_is_16_char_lowercase_hex() {
        let hash = compute_body_hash("some body");
        assert_eq!(hash.len(), 16);
        assert!(hash.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(hash.chars().all(|c| !c.is_ascii_uppercase()));
    }

    #[test]
    fn body_hash_deterministic() {
        let a = compute_body_hash("Hello, world!");
        let b = compute_body_hash("Hello, world!");
        assert_eq!(a, b);
    }

    #[test]
    fn body_hash_differs_for_different_inputs() {
        let a = compute_body_hash("Hello");
        let b = compute_body_hash("Hello.");
        assert_ne!(a, b);
    }

    #[test]
    fn body_hash_empty_body_is_stable() {
        // Empty body is legitimate (e.g. link elements) and must produce a
        // well-defined hash, not a special sentinel.
        let hash = compute_body_hash("");
        assert_eq!(hash.len(), 16);
        assert_eq!(hash, compute_body_hash(""));
    }

    #[test]
    fn body_hash_unicode_content_stable() {
        let a = compute_body_hash("Закат в Токио — прекрасный вид");
        let b = compute_body_hash("Закат в Токио — прекрасный вид");
        assert_eq!(a, b);
    }

    // ── Primary media file (SPEC_NOTE_BODY_CONTENT.md, МТ2.1) ───────────

    fn note(properties: &str, body: &str) -> ElementFile {
        parse_element("Note", &format!("---\n{properties}saved_at: 2026-01-01\n---\n{body}")).unwrap()
    }

    #[test]
    fn the_file_property_is_the_primary_media_file() {
        for body in ["", "# Title\n\nText\n", "![[other.png]]\n", "![[a.png]]\n\n![[b.png]]\n"] {
            let primary = primary_media(&note("file: \"[[photo.jpg]]\"\n", body)).unwrap();
            assert_eq!(primary.reference, "photo.jpg", "{body:?}");
            assert_eq!(primary.origin, PrimaryMediaOrigin::Property);
            assert_eq!(primary.embed, None, "no embed of {body:?} repeats the file");
        }
        // The form without a wikilink reads the same.
        let primary = primary_media(&note("file: My%20photo.jpg\n", "")).unwrap();
        assert_eq!((primary.reference.as_str(), primary.origin), ("My photo.jpg", PrimaryMediaOrigin::Property));
    }

    #[test]
    fn the_only_embed_of_a_text_without_words_is_the_primary_media_file() {
        for (body, reference, syntax) in [
            ("![[photo.jpg]]", "photo.jpg", InlineMediaSyntax::ObsidianEmbed),
            ("\n![[Media/clip.mp4]]\n\n", "Media/clip.mp4", InlineMediaSyntax::ObsidianEmbed),
            ("![[paper.pdf#page=2|the paper]]\n", "paper.pdf#page=2", InlineMediaSyntax::ObsidianEmbed),
            ("![alt](../Media/My%20photo.jpg)\n", "../Media/My photo.jpg", InlineMediaSyntax::MarkdownImage),
        ] {
            let element = note("url: https://x.com/a/status/1\n", body);
            let primary = primary_media(&element).unwrap_or_else(|| panic!("{body:?} has a primary media file"));
            assert_eq!(primary.reference, reference);
            assert_eq!(primary.origin, PrimaryMediaOrigin::Body);
            let embed = primary.embed.expect("the embed of the text");
            assert_eq!(embed.reference.syntax, syntax);
            assert_eq!(&element.body[embed.range.clone()], body.trim());
        }
    }

    #[test]
    fn several_embeds_notes_addresses_and_words_give_no_primary_media_file() {
        for body in [
            // Nothing at all.
            "",
            // Two embeds (МТ2.8).
            "![[a.jpg]]\n\n![[b.jpg]]\n",
            "![[a.jpg]]\n\n![](https://example.com/b.jpg)\n",
            // The embed of a note is not a file of the space.
            "![[Another note]]\n",
            "![[Another note#Heading]]\n",
            "![[Another note.md]]\n",
            // A picture outside the space.
            "![](https://example.com/photo.jpg)\n",
            // The element has text of its own.
            "A thought.\n\n![[photo.jpg]]\n",
            "# Title\n\n![[photo.jpg]]\n",
            "![[photo.jpg]] caption\n",
        ] {
            assert_eq!(primary_media(&note("", body)), None, "{body:?}");
        }
        // A collection page has none, whatever it holds.
        assert_eq!(primary_media(&note("type: channel\nfile: \"[[cover.jpg]]\"\n", "")), None);
    }

    #[test]
    fn a_file_and_an_embed_of_it_are_one_primary_media_file() {
        for (file, body) in [
            ("photo.jpg", "![[photo.jpg]]\n"),
            ("Media/photo.jpg", "Text\n\n![[photo.jpg|caption]]\n"),
            ("photo.jpg", "![](../Media/photo.jpg)\n"),
        ] {
            let element = note(&format!("file: \"[[{file}]]\"\n"), body);
            let primary = primary_media(&element).unwrap();
            assert_eq!(primary.origin, PrimaryMediaOrigin::Property);
            assert_eq!(primary.reference, file);
            let embed = primary.embed.unwrap_or_else(|| panic!("{body:?} repeats {file}"));
            assert!(element.body[embed.range].contains("photo.jpg"));
        }
        // An embed of another file is not the same file.
        let primary = primary_media(&note("file: \"[[Media/photo.jpg]]\"\n", "![[Other/photo.jpg]]\n![[photo.png]]\n")).unwrap();
        assert_eq!((primary.origin, primary.embed), (PrimaryMediaOrigin::Property, None));
    }

    #[test]
    fn two_references_name_one_file_when_one_ends_the_path_of_the_other() {
        assert!(names_same_media_file("photo.jpg", "photo.jpg"));
        assert!(names_same_media_file("Media/photo.jpg", "photo.jpg"));
        assert!(names_same_media_file("photo.jpg", "../Media/photo.jpg"));
        assert!(names_same_media_file("Space/Media/photo.jpg", "/Media/photo.jpg"));
        assert!(names_same_media_file("paper.pdf", "paper.pdf#page=2"));
        assert!(!names_same_media_file("Media/photo.jpg", "Other/photo.jpg"));
        assert!(!names_same_media_file("photo.jpg", "photo.png"));
        assert!(!names_same_media_file("photo.jpg", "Photo.jpg"));
        assert!(!names_same_media_file("", "photo.jpg"));
    }

    #[test]
    fn the_origin_of_the_primary_media_file_has_two_index_values() {
        for origin in [PrimaryMediaOrigin::Property, PrimaryMediaOrigin::Body] {
            assert_eq!(PrimaryMediaOrigin::parse(origin.as_str()), Some(origin));
        }
        assert_eq!(PrimaryMediaOrigin::Property.as_str(), "property");
        assert_eq!(PrimaryMediaOrigin::Body.as_str(), "body");
        assert_eq!(PrimaryMediaOrigin::parse("frontmatter"), None);
    }

    // ── YouTube video line (МТ11.1, МТ11.2) ─────────────────────────────

    #[derive(serde::Deserialize)]
    struct YoutubeFixture {
        url: String,
        id: Option<String>,
    }

    fn youtube_fixtures() -> Vec<YoutubeFixture> {
        serde_json::from_str(include_str!("../../../extension/lib/youtubeSource.fixtures.json"))
            .expect("valid provider fixtures")
    }

    #[test]
    fn every_address_of_the_grammar_reads_as_a_video_line() {
        let fixtures = youtube_fixtures();
        assert!(fixtures.iter().filter(|fixture| fixture.id.is_some()).count() >= 7);
        for fixture in fixtures {
            let body = format!("Before\n\n![]({})\n\nAfter", fixture.url);
            let videos: Vec<String> = body_embeds(&body)
                .into_iter()
                .filter_map(|span| match span.embed {
                    BodyEmbed::YoutubeVideo(video) => Some(video.video_id),
                    BodyEmbed::Media(_) => None,
                })
                .collect();
            assert_eq!(videos, fixture.id.into_iter().collect::<Vec<_>>(), "{}", fixture.url);
        }
    }

    #[test]
    fn a_video_line_is_told_apart_with_its_place_in_the_text() {
        let body = "![[photo.jpg]]\n![cover](https://youtu.be/9KDDhAOyv9k \"title\")\n![](https://example.com/a.png)";
        let embeds = body_embeds(body);
        assert_eq!(embeds.len(), 3);
        assert!(matches!(&embeds[0].embed, BodyEmbed::Media(reference) if reference.source == "photo.jpg"));
        assert_eq!(embeds[1].embed, BodyEmbed::YoutubeVideo(YoutubeSource { video_id: "9KDDhAOyv9k".to_string() }));
        assert_eq!(&body[embeds[1].range.clone()], "![cover](https://youtu.be/9KDDhAOyv9k \"title\")");
        assert!(matches!(&embeds[2].embed, BodyEmbed::Media(reference) if reference.source == "https://example.com/a.png"));
        let media: Vec<String> = body_media_references(body).into_iter().map(|reference| reference.source).collect();
        assert_eq!(media, ["photo.jpg", "https://example.com/a.png"]);
    }

    #[test]
    fn a_link_a_bare_address_and_a_wikilink_embed_are_not_video_lines() {
        for body in [
            "[Film](https://www.youtube.com/watch?v=9KDDhAOyv9k)",
            "https://www.youtube.com/watch?v=9KDDhAOyv9k",
            "<https://youtu.be/9KDDhAOyv9k>",
            "![[https://www.youtube.com/watch?v=9KDDhAOyv9k]]",
            "!(https://youtu.be/9KDDhAOyv9k)",
        ] {
            assert!(
                !body_embeds(body).iter().any(|span| matches!(span.embed, BodyEmbed::YoutubeVideo(_))),
                "{body}"
            );
        }
        // A line shown as an example in code is found by the full enumeration
        // only, as every embed is.
        let code = "`![](https://youtu.be/9KDDhAOyv9k)`";
        assert_eq!(body_embeds(code).len(), 1);
        assert!(body_embeds_outside_code(code).is_empty());
    }

    #[test]
    fn the_kind_of_a_note_with_video_lines_follows_the_table() {
        let line = "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)";
        let youtube = "url: https://www.youtube.com/watch?v=E_Mqf-Guuik\n";
        let reading = YoutubeLineReading::Video;
        for (properties, body, kind, frontmatter_type) in [
            // A heading, the line, a transcript.
            (youtube, format!("# Film\n\n{line}\n\n**0:04** · words\n"), ElementKind::Article, FrontmatterType::Article),
            // A `url` on YouTube and nothing but the line.
            (youtube, format!("{line}\n"), ElementKind::Link, FrontmatterType::Link),
            // Nothing but the line, no `url`: an empty note with a player.
            ("", format!("{line}\n"), ElementKind::Article, FrontmatterType::Article),
            // An article with videos in its text.
            ("url: https://example.com/post\n", format!("# Post\n\nText\n\n{line}\n\n![](https://youtu.be/9KDDhAOyv9k)\n"), ElementKind::Article, FrontmatterType::Article),
            // The line beside one picture: the picture decides (МТ2.9).
            (youtube, format!("{line}\n\n![[still.jpg]]\n"), ElementKind::Media, FrontmatterType::Image),
            ("", format!("{line}\n\n![[clip.mp4]]\n"), ElementKind::Media, FrontmatterType::Video),
        ] {
            let element = note(properties, &body);
            assert_eq!(element_kind_reading(&element, reading), kind, "{body}");
            assert_eq!(frontmatter_type_reading(&element.frontmatter, &element.body, reading), frontmatter_type, "{body}");
        }
    }

    #[test]
    fn a_video_line_is_never_the_primary_media_file() {
        let line = "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)";
        assert_eq!(primary_media(&note("", &format!("{line}\n"))), None);
        assert_eq!(primary_media(&note("", &format!("{line}\n\n![](https://youtu.be/9KDDhAOyv9k)\n"))), None);
        // It does not count among the embeds: one picture beside it is the
        // primary media file (МТ2.9).
        let primary = primary_media(&note("", &format!("{line}\n\n![[still.jpg]]\n"))).unwrap();
        assert_eq!((primary.reference.as_str(), primary.origin), ("still.jpg", PrimaryMediaOrigin::Body));
        assert_eq!(primary_media(&note("", &format!("{line}\n\n![[a.jpg]]\n\n![[b.jpg]]\n"))), None);
    }

    #[test]
    fn the_application_reads_a_video_line_as_a_picture_until_its_readers_change() {
        // SPEC_NOTE_BODY_CONTENT.md, Ч1: the kind the application shows stays
        // as it was until parts Ч2 and Ч3 read the line as a video. Part Ч2
        // sets `YoutubeLineReading::Video` and removes this test.
        assert_eq!(APPLIED_YOUTUBE_LINE_READING, YoutubeLineReading::Picture);
        let element = note("url: https://youtu.be/E_Mqf-Guuik\n", "![](https://youtu.be/E_Mqf-Guuik)\n");
        assert_eq!(derive_element_kind(&element), ElementKind::Media);
        assert_eq!(derive_frontmatter_type(&element.frontmatter, &element.body), FrontmatterType::File);
        assert_eq!(element_kind_reading(&element, YoutubeLineReading::Picture), ElementKind::Media);
        assert_eq!(element_kind_reading(&element, YoutubeLineReading::Video), ElementKind::Link);
        // Without a video line both readings agree.
        for (properties, body) in [("file: \"[[a.jpg]]\"\n", ""), ("", "![[a.jpg]]\n"), ("url: https://example.com\n", ""), ("", "Text\n")] {
            let element = note(properties, body);
            assert_eq!(
                element_kind_reading(&element, YoutubeLineReading::Picture),
                element_kind_reading(&element, YoutubeLineReading::Video)
            );
        }
    }

    // ── `Mine Video Covers` (МТ11.5) ────────────────────────────────────

    #[test]
    fn video_covers_are_read_as_the_files_their_links_name() {
        let element = note(
            "Mine Video Covers:\n  - \"[[Статья (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[Media/Статья (poster 9KDDhAOyv9k).jpg]]\"\n  - \"[[Статья (poster dQw4w9WgXcQ).jpg]]\"\n  - Статья (poster _-_-_-_-_-_).jpg\n  - 42\n  - \"\"\n",
            "",
        );
        assert_eq!(
            element.frontmatter.video_covers,
            [
                "Статья (poster dQw4w9WgXcQ).jpg",
                "Media/Статья (poster 9KDDhAOyv9k).jpg",
                "Статья (poster _-_-_-_-_-_).jpg",
            ]
        );
        // The property does not make the element media, and is not its file.
        assert_eq!(derive_element_kind(&element), ElementKind::Article);
        assert_eq!(primary_media(&element), None);
        // A value that is not a list names no file.
        assert!(note("Mine Video Covers: cover.jpg\n", "").frontmatter.video_covers.is_empty());
        assert!(note("", "").frontmatter.video_covers.is_empty());
    }

    #[test]
    fn video_covers_are_written_as_plain_links_after_the_thumbnail() {
        let mut element = note("url: https://example.com/post\nthumbnail: cover.jpg\n", "# Post\n\nText\n");
        element.frontmatter.video_covers = vec![
            "Статья (poster dQw4w9WgXcQ).jpg".to_string(),
            "Статья (poster 9KDDhAOyv9k).jpg".to_string(),
        ];
        let text = serialize_element(&element);
        assert_eq!(
            text,
            "---\nurl: https://example.com/post\nthumbnail: cover.jpg\nMine Video Covers:\n  - \"[[Статья (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[Статья (poster 9KDDhAOyv9k).jpg]]\"\nsaved_at: 2026-01-01\n---\n# Post\n\nText\n"
        );
        assert_eq!(parse_element("Note", &text).unwrap(), element);
        // The compatible parser, which the index reads with, agrees.
        let read = parse_markdown_document("Note", &text, fallback_dt()).unwrap().element;
        assert_eq!(read.frontmatter.video_covers, element.frontmatter.video_covers);
        // No covers, no property.
        element.frontmatter.video_covers.clear();
        assert!(!serialize_element(&element).contains(MINE_VIDEO_COVERS_FIELD));
    }

    #[test]
    fn video_covers_are_a_property_mine_owns() {
        assert!(MINE_FRONTMATTER_KEYS.contains(&MINE_VIDEO_COVERS_FIELD));
        assert_eq!(MINE_VIDEO_COVERS_FIELD, "Mine Video Covers");
        let after_thumbnail = MINE_FRONTMATTER_KEYS.iter().position(|key| *key == "thumbnail").unwrap() + 1;
        assert_eq!(MINE_FRONTMATTER_KEYS[after_thumbnail], MINE_VIDEO_COVERS_FIELD);
    }

    // ── Edge cases summary ──────────────────────────────────────────────
    // E1:  parse_element_no_frontmatter
    // E2:  parse_element_unclosed_frontmatter
    // E3:  parse_element_empty_frontmatter, parse_frontmatter_empty_string
    // E4:  parse_frontmatter_missing_type
    // E5:  parse_frontmatter_invalid_type
    // E6:  parse_frontmatter_missing_saved_at
    // E7:  parse_frontmatter_invalid_saved_at
    // E8:  parse_frontmatter_no_tags
    // E9:  parse_frontmatter_tags_scalar_not_array
    // E10: parse_frontmatter_unknown_fields_ignored
    // E11: parse_element_body_with_triple_dashes, roundtrip_with_dashes_in_body
    // E12: parse_element_unicode_body, slug_from_title_cyrillic
    // E13: slug_max_length
    // E14: wikilinks_empty_ignored
    // E15: wikilinks_dedup
    // E16: roundtrip_minimal, roundtrip_full
    // E17: parse_element_only_frontmatter_no_body
    // E18: parse_element_empty_slug
    // E19: parse_frontmatter_invalid_yaml
    // E20: parse_frontmatter_saved_at_date_only, datetime_date_only
}
