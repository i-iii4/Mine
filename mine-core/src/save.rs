//! Shared capture construction and publication/recovery decisions.
//!
//! Executors supply prepared media, observed files, time and operation identity.
//! No operation here reads a filesystem, clock, database or network.
use std::collections::{BTreeSet, HashSet};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::domain::element::{
    derive_frontmatter_type, ensure_body_starts_with_h1, serialize_element, suggest_slug,
    ElementFile, FrontmatterType, DateTime, Frontmatter,
};
use crate::domain::collection::{normalize_collection_ref, validate_collection_ref};
use crate::domain::media_type::{extension_for_content_type, stored_media_extension};
use crate::domain::note_format::{in_current_form, with_canonical_youtube_lines};
pub use crate::domain::vault::VaultWriteLayout as CoreLayout;
use crate::domain::vault::{normalize_filename_stem, validate_slug, VaultWriteLayout};
use crate::links::LinkIndex;
use crate::page_files::{ext_from_url_opt, ASSUMED_EXTENSION};

/// A prepared capture. Resource acquisition belongs to the executor.
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct CaptureRequest {
    #[serde(default)]
    pub slug: String,
    pub frontmatter_type: String,
    #[serde(default)]
    pub intent: CaptureIntent,
    pub title: Option<String>,
    pub description: Option<String>,
    pub url: Option<String>,
    #[serde(default)]
    pub body: String,
    /// The element's prepared media file, as a link to it. The note names it
    /// in its text, as an embed (SPEC_NOTE_BODY_CONTENT.md, МТ7.1).
    pub file: Option<String>,
    pub thumbnail: Option<String>,
    /// The prepared covers of the YouTube videos the text shows, as links to
    /// their files, for `Mine Video Covers` (МТ11.5, МТ11.6).
    #[serde(default)]
    pub video_covers: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub saved_at: String,
    // No `source`: nothing read it, and it only cluttered the element's
    // properties (decision of the user, 28.09.2026). A client that still sends
    // it is not rejected; the value is ignored.
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub author: Option<String>,
    /// The body is text the person selected on the page. It is saved as it
    /// was shown: no page title is put above it (SPEC_AUDIT_FIXES.md, Ф5).
    #[serde(default)]
    pub selection: bool,
}

/// The existing client intent, separate from the derived document type.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum CaptureIntent {
    /// Browser extraction keeps its missing-content and required-media checks.
    #[default]
    WebClip,
    /// A local paste/import preserves its body; the title is a filename seed.
    Desktop,
    /// An explicit CLI title is content for a text note, not generated metadata.
    Manual,
}

/// Transport outcomes do not confuse an unobserved result with a rejected save.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SaveOutcome {
    Committed,
    NotCommitted,
    Unknown,
}

/// A started operation cannot move between these executors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SaveExecutor {
    Native,
    Browser,
}

/// A machine-readable core failure, safe to expose across the native/WASM bridge.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, thiserror::Error)]
#[error("{code}: {message}")]
pub struct SaveError {
    pub code: SaveErrorCode,
    pub message: String,
    /// The collection a [`SaveErrorCode::CollectionNotFound`] names, so a
    /// client never reads it out of `message`; none for every other code.
    #[serde(default)]
    pub collection: Option<String>,
}

/// Stable failure categories; clients never infer state from error text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SaveErrorCode {
    InvalidRequest,
    InvalidPath,
    InvalidCollection,
    /// A collection the capture names has no page (`type: channel`): a
    /// collection exists only as its page, and nothing was written
    /// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
    CollectionNotFound,
    MissingContent,
    MissingMedia,
    NameConflict,
    UnknownOutcome,
}

impl std::fmt::Display for SaveErrorCode {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{self:?}")
    }
}

fn failure(code: SaveErrorCode, message: impl ToString) -> SaveError {
    SaveError {
        code,
        message: message.to_string(),
        collection: None,
    }
}

/// The one rule both executors apply before any effect of a capture
/// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7): every collection the capture
/// names has a page. The executor gathers the facts: `with_pages` holds the
/// collections among `selected` it found a page for (a `<collections
/// folder>/<name>.md` note with `type: channel`, or a `channels` row of a
/// ready index). The first collection without a page refuses the capture
/// with [`SaveErrorCode::CollectionNotFound`] naming it.
pub fn require_collection_pages(selected: &[String], with_pages: &[String]) -> Result<(), SaveError> {
    let found: BTreeSet<String> = with_pages
        .iter()
        .map(|page| normalize_collection_ref(page))
        .collect();
    for collection in selected {
        let collection_ref = normalize_collection_ref(collection);
        if collection_ref.is_empty() || found.contains(&collection_ref) {
            continue;
        }
        return Err(SaveError {
            code: SaveErrorCode::CollectionNotFound,
            message: format!("collection \"{collection_ref}\" has no page; nothing was written"),
            collection: Some(collection_ref),
        });
    }
    Ok(())
}

/// Normalize and validate collection references while preserving their order.
pub fn normalize_collections(values: &[String]) -> Result<Vec<String>, SaveError> {
    let mut collections = Vec::new();
    for value in values {
        let normalized = normalize_collection_ref(value);
        if normalized.is_empty() {
            continue;
        }
        let checked = validate_collection_ref(&normalized)
            .map_err(|error| failure(SaveErrorCode::InvalidCollection, error))?;
        if !collections.contains(&checked) {
            collections.push(checked);
        }
    }
    Ok(collections)
}

/// Whether the page represents a social post rather than a headed article.
pub fn is_social_status_url(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_start_matches("www.");
    let path = url.path();
    ((host == "twitter.com" || host == "x.com" || host == "mobile.twitter.com")
        && path.contains("/status/"))
        || (host == "instagram.com"
            && ["/p/", "/reel/", "/stories/"]
                .iter()
                .any(|prefix| path.starts_with(prefix)))
}

/// Shared heading policy for every capture entry point.
pub fn should_write_body_h1(kind: FrontmatterType, url: Option<&str>) -> bool {
    let social = url.is_some_and(is_social_status_url);
    match kind {
        FrontmatterType::Link => true,
        FrontmatterType::Article => !social,
        FrontmatterType::Video => url.is_some() && !social,
        FrontmatterType::Image | FrontmatterType::File | FrontmatterType::Channel => false,
    }
}

/// Validate extraction semantics before an executor acquires resources. The
/// same check runs again on prepared content before source construction.
pub fn validate_capture_input(
    intent: CaptureIntent,
    kind: &str,
    body: &str,
    has_media: bool,
) -> Result<(), SaveError> {
    if intent == CaptureIntent::WebClip {
        let kind = FrontmatterType::from_str(kind)
            .map_err(|error| failure(SaveErrorCode::InvalidRequest, error))?;
        if kind == FrontmatterType::Channel {
            return Err(failure(
                SaveErrorCode::InvalidRequest,
                "use collection creation for channels",
            ));
        }
        if kind == FrontmatterType::Article && body.trim().is_empty() {
            return Err(failure(
                SaveErrorCode::MissingContent,
                "article element requires non-empty extracted content",
            ));
        }
        if kind == FrontmatterType::Image && !has_media {
            return Err(failure(
                SaveErrorCode::MissingMedia,
                "image element requires a media file or thumbnail",
            ));
        }
    }
    Ok(())
}

/// Build the canonical document from content prepared by any executor: the
/// one place where the note of a new element is made, for the clipper's
/// helper, the app, the `mine` tool and the browser folder
/// (SPEC_NOTE_BODY_CONTENT.md, МТ7.1).
///
/// The note is in the form its content stands in the text
/// ([`in_current_form`]): the prepared `file` is an embed under the heading,
/// not a property, and an element whose `url` is a YouTube video has the line
/// of that video (МТ11.6).
pub fn build_capture(request: &CaptureRequest) -> Result<ElementFile, SaveError> {
    let earlier = capture_with_file_property(request)?;
    let mut element = in_current_form(&earlier, "\n");
    element.frontmatter.frontmatter_type = derive_frontmatter_type(&element.frontmatter, &element.body);
    Ok(element)
}

/// The capture as it was written before 01.12.2026, with its media file in
/// the `file` property. [`build_capture`] brings it to the current form; the
/// conversion of existing notes is checked against this one (МТ9.2).
pub(crate) fn capture_with_file_property(request: &CaptureRequest) -> Result<ElementFile, SaveError> {
    validate_slug(&request.slug).map_err(|error| failure(SaveErrorCode::InvalidPath, error))?;
    validate_capture_input(
        request.intent,
        &request.frontmatter_type,
        &request.body,
        request.file.is_some() || request.thumbnail.is_some(),
    )?;
    let kind = if request.intent == CaptureIntent::WebClip {
        FrontmatterType::from_str(&request.frontmatter_type)
            .map_err(|error| failure(SaveErrorCode::InvalidRequest, error))?
    } else {
        FrontmatterType::Article
    };
    for reference in [&request.file, &request.thumbnail]
        .into_iter()
        .flatten()
        .chain(&request.video_covers)
    {
        validate_slug(reference).map_err(|error| failure(SaveErrorCode::InvalidPath, error))?;
    }
    let write_heading = match request.intent {
        CaptureIntent::WebClip => {
            !request.selection
                && !request.body.trim().is_empty()
                && should_write_body_h1(kind, request.url.as_deref())
        }
        CaptureIntent::Desktop => false,
        CaptureIntent::Manual => request.file.is_none() || !request.body.trim().is_empty(),
    };
    // A clip writes each video of its text in the one form Mine writes
    // (МТ11.6). A text the person wrote in the app or gave the `mine` tool
    // stays as they wrote it.
    let text = if request.intent == CaptureIntent::WebClip {
        with_canonical_youtube_lines(&request.body)
    } else {
        request.body.clone()
    };
    let body = if write_heading {
        ensure_body_starts_with_h1(&text, request.title.as_deref().unwrap_or_default())
    } else {
        text
    };
    let mut element = ElementFile {
        slug: request.slug.clone(),
        frontmatter: Frontmatter {
            frontmatter_type: kind,
            title: None,
            description: request.description.clone(),
            url: request.url.clone(),
            file: request.file.clone(),
            thumbnail: request.thumbnail.clone(),
            video_covers: request.video_covers.clone(),
            tags: normalize_collections(&request.tags)?,
            related_notes: Vec::new(),
            source_media: None,
            saved_at: DateTime::new(&request.saved_at)
                .map_err(|error| failure(SaveErrorCode::InvalidRequest, error))?,
            source: None,
            width: request.width,
            height: request.height,
            author: request.author.clone(),
            position: None,
            color: None,
            icon: None,
        },
        body,
    };
    element.frontmatter.frontmatter_type = derive_frontmatter_type(&element.frontmatter, &element.body);
    Ok(element)
}

/// Select a filename using the same namespace in native and browser clients.
pub fn select_name(
    layout: &VaultWriteLayout,
    title: Option<&str>,
    url: Option<&str>,
    existing: &[String],
) -> Result<String, SaveError> {
    layout.validate().map_err(|error| failure(SaveErrorCode::InvalidPath, error))?;
    select_unique_file_stem(&suggest_slug(title, url), "md", existing)
}

/// Select a free filename for one extension across the entire vault.
pub fn select_unique_file_stem(raw_name: &str, extension: &str, existing_paths: &[String]) -> Result<String, SaveError> {
    validate_slug(raw_name).map_err(|error| failure(SaveErrorCode::InvalidPath, error))?;
    if raw_name.contains('/') || raw_name.starts_with('.') || raw_name.contains("]]" ) {
        return Err(failure(SaveErrorCode::InvalidPath, "filename must be a safe visible basename"));
    }
    if extension.is_empty() || !extension.chars().all(|ch| ch.is_ascii_alphanumeric()) {
        return Err(failure(SaveErrorCode::InvalidRequest, "invalid file extension"));
    }
    let raw_name = normalize_filename_stem(raw_name);
    let occupied: HashSet<String> = existing_paths.iter().filter_map(|path| path.rsplit('/').next())
        .map(|name| normalize_filename_stem(name).to_lowercase()).collect();
    let extension = extension.to_lowercase();
    let free = |candidate: &str| !occupied.contains(&format!("{candidate}.{extension}").to_lowercase());
    if free(&raw_name) { return Ok(raw_name); }
    for n in 2..=1000 {
        let candidate = format!("{raw_name} ({n})");
        if free(&candidate) { return Ok(candidate); }
    }
    Err(failure(SaveErrorCode::NameConflict, "filename suffix exhausted"))
}

pub fn select_unique_file_bundle_stem(raw_name: &str, extensions: &[&str], existing_paths: &[String]) -> Result<String, SaveError> {
    let mut candidate = raw_name.to_string();
    for suffix in 1..=1000 {
        if extensions.iter().all(|extension| {
            select_unique_file_stem(&candidate, extension, existing_paths).is_ok_and(|selected| selected == candidate)
        }) { return Ok(candidate); }
        candidate = format!("{raw_name} ({})", suffix + 1);
    }
    Err(failure(SaveErrorCode::NameConflict, "filename suffix exhausted"))
}

/// Durable phases. Publishing intent is recorded before a filesystem side effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SavePhase {
    Prepared,
    MediaPublishing,
    MediaPublished,
    MarkdownPublishing,
    SourceCommitted,
    Committed,
}

/// What the executor can actually establish about the expected Markdown file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PublicationEvidence {
    NotRequired,
    Missing,
    Matches,
    Conflict,
    Unreadable,
}

/// Filesystem observations, never optimistic predictions.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct SaveEvidence {
    pub markdown: PublicationEvidence,
    pub media: PublicationEvidence,
}

/// The next domain decision; platform code performs only its concrete effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SaveAction {
    PublishMedia,
    PublishMarkdown,
    PersistReceipt,
    ReturnCommitted,
    UnknownOutcome,
    NameConflict,
}

/// Decide save/recovery without treating a lost acknowledgement as a failed write.
pub fn next_save_action(phase: SavePhase, evidence: &SaveEvidence) -> SaveAction {
    use PublicationEvidence::{Matches, Missing, NotRequired};
    use SaveAction::*;
    // A durable receipt records the completed operation, not ownership of the
    // document forever. Later user edits/deletion must not turn replay into a write.
    if phase == SavePhase::Committed {
        return ReturnCommitted;
    }
    let media_ready = matches!(evidence.media, Matches | NotRequired);
    if matches!(
        phase,
        SavePhase::MediaPublishing | SavePhase::MediaPublished
    ) && !media_ready
    {
        return UnknownOutcome;
    }
    if matches!(
        phase,
        SavePhase::MarkdownPublishing | SavePhase::SourceCommitted
    ) {
        if evidence.markdown != Matches || !media_ready {
            return UnknownOutcome;
        }
        return PersistReceipt;
    }
    if evidence.markdown != Missing {
        return if evidence.markdown == PublicationEvidence::Unreadable {
            UnknownOutcome
        } else {
            NameConflict
        };
    }
    if evidence.media == PublicationEvidence::Unreadable {
        return UnknownOutcome;
    }
    if phase == SavePhase::Prepared
        && matches!(evidence.media, Matches | PublicationEvidence::Conflict)
    {
        return NameConflict;
    }
    if media_ready {
        PublishMarkdown
    } else {
        PublishMedia
    }
}

/// One word for what the media of a save show, from what each file shows: a
/// conflict outweighs a file that cannot be read, and that a missing one; no
/// file at all needs none.
#[must_use]
pub fn media_evidence(observations: &[PublicationEvidence]) -> PublicationEvidence {
    use PublicationEvidence::{Conflict, Matches, Missing, NotRequired, Unreadable};
    if observations.is_empty() {
        NotRequired
    } else if observations.contains(&Conflict) {
        Conflict
    } else if observations.contains(&Unreadable) {
        Unreadable
    } else if observations.contains(&Missing) {
        Missing
    } else {
        Matches
    }
}

/// The next step of a save with any number of files, by the one rule of
/// [`next_save_action`]. A mixed set of missing and existing files cannot be
/// summarized as all missing before the first effect, so in `Prepared` the rule
/// is asked about each one.
#[must_use]
pub fn next_plan_action(
    phase: SavePhase,
    markdown: PublicationEvidence,
    media: &[PublicationEvidence],
) -> SaveAction {
    if phase == SavePhase::Prepared {
        for observed in media {
            let action = next_save_action(phase, &SaveEvidence { markdown, media: *observed });
            if !matches!(action, SaveAction::PublishMedia | SaveAction::PublishMarkdown) {
                return action;
            }
        }
    }
    next_save_action(phase, &SaveEvidence { markdown, media: media_evidence(media) })
}

/// A stable fingerprint of the semantic request, independent of map-key ordering.
pub fn request_fingerprint(value: &serde_json::Value) -> String {
    // serde_json's default Map is a BTreeMap; canonicalize recursively even if
    // a downstream package enables preserve_order through feature unification.
    fn canonical(value: &serde_json::Value) -> String {
        match value {
            serde_json::Value::Object(map) => {
                let mut entries: Vec<_> = map.iter().collect();
                entries.sort_by(|a, b| a.0.cmp(b.0));
                format!(
                    "{{{}}}",
                    entries
                        .into_iter()
                        .map(|(key, value)| format!(
                            "{}:{}",
                            serde_json::Value::String(key.clone()),
                            canonical(value)
                        ))
                        .collect::<Vec<_>>()
                        .join(",")
                )
            }
            serde_json::Value::Array(values) => format!(
                "[{}]",
                values.iter().map(canonical).collect::<Vec<_>>().join(",")
            ),
            other => other.to_string(),
        }
    }
    format!("{:x}", Sha256::digest(canonical(value).as_bytes()))
}

/// Hash prepared source bytes for recovery verification.
pub fn content_hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Commands supported by the JSON/WASM bridge, generated into TypeScript.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum CoreCommand {
    Capture {
        request: CaptureRequest,
    },
    Name {
        title: Option<String>,
        url: Option<String>,
        layout: CoreLayout,
        existing: Vec<String>,
    },
    UniqueFileName {
        name: String,
        extension: String,
        existing: Vec<String>,
    },
    ShortestLink {
        target: String,
        paths: Vec<String>,
        omit_md_ext: bool,
    },
    Layout {
        layout: CoreLayout,
    },
    DetectLayout {
        stored: Option<CoreLayout>,
        empty: bool,
        elements: bool,
        media: bool,
        collections: bool,
    },
    /// A new collection page. It carries no `position`: a page the order
    /// file does not know stands first (SPEC_COLLECTION_ORDER.md, КП5). A
    /// `positions` field from an older extension is ignored.
    Collection {
        slug: String,
        saved_at: String,
    },
    Inspect {
        slug: String,
        markdown: String,
    },
    /// The collection list of a space read without an index, in the order
    /// of collections. `order` is the text of `.mine/collection-order.json`,
    /// `null` without the file; an unusable text counts as no file
    /// (SPEC_COLLECTION_ORDER.md, КП3, КП14).
    Collections {
        pages: Vec<crate::domain::collection::CollectionPage>,
        memberships: Vec<Vec<String>>,
        #[serde(default)]
        order: Option<String>,
    },
    /// Whether every collection a capture names has a page
    /// ([`require_collection_pages`]); `with_pages` are the ones the
    /// executor found a page for.
    CollectionPages {
        selected: Vec<String>,
        with_pages: Vec<String>,
    },
    Advance {
        phase: SavePhase,
        evidence: SaveEvidence,
    },
    Fingerprint {
        value: String,
    },
    /// The extension a downloaded medium is saved under: what its first
    /// bytes are, else what was declared ([`stored_media_extension`]). With
    /// `url`, the file has an address: what the address states is declared
    /// first, then the type the server answered with, and silence means
    /// [`ASSUMED_EXTENSION`], as with the helper (SPEC_CLIPPER.md, Б13).
    MediaExtension {
        head: Vec<u8>,
        content_type: Option<String>,
        #[serde(default)]
        url: Option<String>,
    },
    /// The next step of a save from what its note and each of its files show,
    /// with one word for the files (SPEC_CLIPPER.md, Б13).
    MediaEvidence {
        phase: SavePhase,
        markdown: PublicationEvidence,
        media: Vec<PublicationEvidence>,
    },
    /// What a browser may ask for, and how, for the files of a clip
    /// (SPEC_CLIPPER.md, «Один путь файла со страницы», Б7, Б13).
    PageFilePlan(crate::page_files::PageFilesRequest),
    /// Whether an address may be asked for, judged by the address alone (Б13).
    AddressCheck {
        url: String,
    },
    /// The media of a body that can become local files. `types` names the
    /// extension of an address that states none, where the executor knows it.
    InlineMedia {
        body: String,
        slug: String,
        #[serde(default)]
        types: std::collections::HashMap<String, String>,
    },
    /// The body with each placed medium embedded as a local file; `paths` are
    /// the files of the space the links are shortened against.
    RewriteBody {
        body: String,
        placements: Vec<crate::page_files::BodyPlacement>,
        paths: Vec<String>,
    },
    /// Why a file was not obtained, in the clipper's words (Б3).
    MediaFailure {
        url: String,
        failure: crate::page_files::MediaFailure,
    },
    /// Where a saved path of an element is now, after the folder of
    /// elements moved (SPEC_ELEMENT_NAMING.md, ЭН5.4): `paths` are the
    /// files of the space, `layout` its layout now. Answers `null` when the
    /// path stands as it was.
    MovedElementPath {
        path: String,
        layout: CoreLayout,
        paths: Vec<String>,
    },
    /// What the file at an element's `image_url` becomes (Б9).
    ElementPictureRole {
        frontmatter_type: String,
        extension: String,
    },
    /// The covers a clip saves for the YouTube videos its text shows
    /// (SPEC_NOTE_BODY_CONTENT.md, МТ11.6): `name` is the name of the note,
    /// `url` the address of the element.
    VideoCovers {
        body: String,
        #[serde(default)]
        url: Option<String>,
        name: String,
    },
}

/// Execute a pure bridge command. Native fixtures and WASM use this same entry point.
pub fn execute(command: CoreCommand) -> Result<serde_json::Value, SaveError> {
    use serde_json::json;
    match command {
        CoreCommand::Capture { request } => {
            let element = build_capture(&request)?;
            let markdown = serialize_element(&element);
            Ok(
                json!({ "slug": element.slug, "markdown": markdown, "hash": content_hash(markdown.as_bytes()) }),
            )
        }
        CoreCommand::Name {
            title,
            url,
            layout,
            existing,
        } => {
            let layout = layout
                .validate()
                .map_err(|e| failure(SaveErrorCode::InvalidPath, e))?;
            let name = select_name(&layout, title.as_deref(), url.as_deref(), &existing)?;
            Ok(json!({ "name": name, "slug": layout.new_element_slug(&name) }))
        }
        CoreCommand::UniqueFileName { name, extension, existing } => {
            Ok(json!({ "name": select_unique_file_stem(&name, &extension, &existing)? }))
        }
        CoreCommand::ShortestLink {
            target,
            paths,
            omit_md_ext,
        } => {
            let value = LinkIndex::new(paths)
                .shortest_link(&target, omit_md_ext)
                .ok_or_else(|| {
                    failure(
                        SaveErrorCode::InvalidPath,
                        "target is missing from link index",
                    )
                })?;
            Ok(json!({ "target": value }))
        }
        CoreCommand::Layout { layout } => {
            let layout = layout
                .validate()
                .map_err(|e| failure(SaveErrorCode::InvalidPath, e))?;
            Ok(json!(layout))
        }
        CoreCommand::DetectLayout {
            stored,
            empty,
            elements: _,
            media: _,
            collections: _,
        } => {
            let layout = stored
                .unwrap_or_else(|| {
                    if empty {
                        CoreLayout::standard()
                    } else {
                        CoreLayout::flat()
                    }
                })
                .validate()
                .map_err(|e| failure(SaveErrorCode::InvalidPath, e))?;
            Ok(json!(layout))
        }
        CoreCommand::Collection { slug, saved_at } => {
            validate_slug(&slug).map_err(|e| failure(SaveErrorCode::InvalidPath, e))?;
            let mut element = build_capture(&CaptureRequest {
                slug,
                frontmatter_type: "link".into(),
                saved_at,
                ..Default::default()
            })?;
            element.frontmatter.frontmatter_type = FrontmatterType::Channel;
            Ok(json!({ "markdown": serialize_element(&element) }))
        }
        CoreCommand::Inspect { slug, markdown } => {
            // Read the way the index reads: a note Obsidian accepts counts,
            // with or without Mine's own properties.
            let epoch = DateTime::new("1970-01-01T00:00:00Z")
                .map_err(|e| failure(SaveErrorCode::InvalidRequest, e))?;
            let element = crate::domain::element::parse_markdown_document(&slug, &markdown, epoch)
                .map_err(|e| failure(SaveErrorCode::InvalidRequest, e))?
                .element;
            Ok(json!({
                "collection": element.frontmatter.frontmatter_type == FrontmatterType::Channel,
                "position": element.frontmatter.position,
                "saved_at": crate::domain::element::written_saved_at(&markdown).map(|time| time.as_str().to_string()),
                "collections": element.frontmatter.tags,
            }))
        }
        CoreCommand::Collections { pages, memberships, order } => {
            let order = order.and_then(|text| {
                crate::domain::collection_order::parse(text.as_bytes()).ok()
            });
            Ok(json!(crate::domain::collection::list_collections(
                &pages,
                &memberships,
                order.as_ref()
            )))
        }
        CoreCommand::CollectionPages { selected, with_pages } => {
            require_collection_pages(&selected, &with_pages)?;
            Ok(json!(null))
        }
        CoreCommand::Advance { phase, evidence } => Ok(json!(next_save_action(phase, &evidence))),
        CoreCommand::Fingerprint { value } => {
            let value = serde_json::from_str(&value)
                .map_err(|e| failure(SaveErrorCode::InvalidRequest, e))?;
            Ok(json!(request_fingerprint(&value)))
        }
        CoreCommand::MediaExtension { head, content_type, url } => {
            let answered = content_type.as_deref().and_then(extension_for_content_type);
            let declared = match url.as_deref() {
                Some(url) => Some(ext_from_url_opt(url).or(answered).unwrap_or(ASSUMED_EXTENSION)),
                None => answered,
            };
            Ok(json!({ "extension": stored_media_extension(&head, declared) }))
        }
        CoreCommand::MediaEvidence { phase, markdown, media } => Ok(json!({
            "media": media_evidence(&media),
            "action": next_plan_action(phase, markdown, &media),
        })),
        CoreCommand::PageFilePlan(request) => Ok(json!(crate::page_files::page_file_plan(&request))),
        CoreCommand::AddressCheck { url } => Ok(match crate::page_files::address_check(&url) {
            Ok(()) => json!({ "allowed": true }),
            Err(refusal) => json!({ "allowed": false, "refusal": refusal }),
        }),
        CoreCommand::InlineMedia { body, slug, types } => Ok(json!(crate::page_files::inline_media(
            &body,
            &slug,
            |url| types.get(url).cloned(),
        ))),
        CoreCommand::RewriteBody { body, placements, paths } => Ok(json!({
            "body": crate::page_files::rewrite_body(&body, &placements, &crate::links::LinkIndex::new(paths)),
        })),
        CoreCommand::MediaFailure { url, failure } => Ok(json!({
            "reason": crate::page_files::media_failure_reason(&crate::page_files::site_of(&url), &failure),
        })),
        CoreCommand::MovedElementPath { path, layout, paths } => {
            let layout = layout
                .validate()
                .map_err(|e| failure(SaveErrorCode::InvalidPath, e))?;
            let present: std::collections::HashSet<&str> = paths.iter().map(String::as_str).collect();
            Ok(json!({
                "path": crate::legacy_names::moved_element_path(&path, &layout, |candidate| present.contains(candidate)),
            }))
        }
        CoreCommand::ElementPictureRole { frontmatter_type, extension } => {
            Ok(json!(crate::page_files::element_picture_role(&frontmatter_type, &extension)))
        }
        CoreCommand::VideoCovers { body, url, name } => {
            Ok(json!(crate::page_files::video_covers(&body, url.as_deref(), &name)))
        }
    }
}

/// JSON envelope, shared by the actual native and WebAssembly fixture runners.
pub fn execute_json(input: &str) -> String {
    let result = serde_json::from_str(input)
        .map_err(|error| failure(SaveErrorCode::InvalidRequest, error))
        .and_then(execute);
    match result {
        Ok(value) => serde_json::json!({ "ok": true, "value": value }).to_string(),
        Err(error) => serde_json::json!({ "ok": false, "error": error }).to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// К7 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): a capture whose collections
    /// all have pages passes; the first one without a page refuses it with
    /// `collection_not_found` naming that collection.
    #[test]
    fn a_capture_needs_a_page_for_every_collection() {
        let selected = vec!["Art".to_string(), "[[Pageless]]".to_string(), "Gone".to_string()];
        assert!(require_collection_pages(&selected[..1], &["Art".into()]).is_ok());
        assert!(require_collection_pages(&[], &[]).is_ok());

        let refused = require_collection_pages(&selected, &["Art".into(), "Gone".into()]).unwrap_err();
        assert_eq!(refused.code, SaveErrorCode::CollectionNotFound);
        assert_eq!(refused.collection.as_deref(), Some("Pageless"));
        assert_eq!(refused.message, "collection \"Pageless\" has no page; nothing was written");

        let reply: serde_json::Value = serde_json::from_str(&execute_json(
            r#"{"op":"collection_pages","selected":["Art","Pageless"],"with_pages":["Art"]}"#,
        ))
        .unwrap();
        assert_eq!(reply["ok"], false);
        assert_eq!(reply["error"]["code"], "collection_not_found");
        assert_eq!(reply["error"]["collection"], "Pageless");
    }

    /// A collection page the browser folder writes carries no `position`:
    /// it stands first because the order file does not know it
    /// (SPEC_COLLECTION_ORDER.md, КП5). A request from an older extension
    /// with `positions` still writes the page, and the field is ignored.
    #[test]
    fn a_browser_folder_collection_page_has_no_position() {
        let page = |request: &str| -> String {
            let reply: serde_json::Value = serde_json::from_str(&execute_json(request)).unwrap();
            assert_eq!(reply["ok"], true, "{reply}");
            reply["value"]["markdown"].as_str().unwrap().to_string()
        };
        let older = page(r#"{"op":"collection","slug":"Collections/New","saved_at":"2026-10-13T00:00:00Z","positions":[0,1,2]}"#);
        let current = page(r#"{"op":"collection","slug":"Collections/New","saved_at":"2026-10-13T00:00:00Z"}"#);
        assert_eq!(older, current);
        assert!(!current.contains("position"), "{current}");
        assert!(current.contains("saved_at: 2026-10-13T00:00:00Z"), "{current}");
    }

    /// The browser folder sends the order file's text with the pages; the
    /// list follows it, a new page first, and an unusable text reads as no
    /// file (SPEC_COLLECTION_ORDER.md, КП3, КП-Т23).
    #[test]
    fn the_collections_command_follows_the_order_text() {
        let order = r#"{\"version\":1,\"collections\":[{\"name\":\"B\",\"saved_at\":null,\"placed_at\":null},{\"name\":\"A\",\"saved_at\":null,\"placed_at\":null}]}"#;
        let request = |order: &str| {
            format!(
                r#"{{"op":"collections","pages":[{{"slug":"A","position":0}},{{"slug":"B","position":1}},{{"slug":"New","saved_at":"2026-11-24T00:00:00Z"}}],"memberships":[["[[A]]"]],"order":{order}}}"#
            )
        };
        let tags = |request: String| -> Vec<String> {
            let reply: serde_json::Value = serde_json::from_str(&execute_json(&request)).unwrap();
            assert_eq!(reply["ok"], true, "{reply}");
            reply["value"]
                .as_array()
                .unwrap()
                .iter()
                .map(|collection| collection["tag"].as_str().unwrap().to_string())
                .collect()
        };
        assert_eq!(tags(request(&format!("\"{order}\""))), ["New", "B", "A"]);
        assert_eq!(tags(request("null")), ["New", "A", "B"]);
        assert_eq!(tags(request("\"not json\"")), ["New", "A", "B"]);
    }

    /// `inspect` answers `saved_at` as the page holds it, `null` without the
    /// field (SPEC_COLLECTION_ORDER.md, КП16).
    #[test]
    fn inspect_answers_the_written_saved_at() {
        let reply = |markdown: &str| -> serde_json::Value {
            let request = serde_json::json!({ "op": "inspect", "slug": "A", "markdown": markdown });
            serde_json::from_str::<serde_json::Value>(&execute_json(&request.to_string())).unwrap()["value"].clone()
        };
        assert_eq!(
            reply("---\ntype: channel\nsaved_at: 2026-02-02T00:00:00Z\n---\n")["saved_at"],
            "2026-02-02T00:00:00Z"
        );
        assert_eq!(reply("---\ntype: channel\n---\n")["saved_at"], serde_json::Value::Null);
    }

    #[test]
    fn new_filename_is_unique_across_unrelated_folders_by_extension() {
        let layout = VaultWriteLayout::standard();
        let existing = vec!["Other/Photo.md".into(), "Archive/Photo (2).md".into(), "Images/Photo.jpg".into()];
        assert_eq!(
            select_name(&layout, Some("Photo"), None, &existing).unwrap(),
            "Photo (3)"
        );
        assert_eq!(select_unique_file_stem("Photo", "jpg", &existing).unwrap(), "Photo (2)");
        let result = execute(CoreCommand::UniqueFileName {
            name: "Photo".into(),
            extension: "md".into(),
            existing,
        })
        .unwrap();
        assert_eq!(result["name"], "Photo (3)");
    }
    #[test]
    fn file_namer_rejects_paths_and_matches_unicode_and_case() {
        assert!(select_unique_file_stem("../outside", "md", &[]).is_err());
        assert!(select_unique_file_stem("Note", "../md", &[]).is_err());
        assert_eq!(select_unique_file_stem("Cafe\u{301}", "MD", &["Elsewhere/CAFÉ.md".into()]).unwrap(), "Café (2)");
    }
    fn request() -> CaptureRequest {
        CaptureRequest {
            slug: "Elements/Example".into(),
            frontmatter_type: "article".into(),
            title: Some("Example".into()),
            body: "Text".into(),
            saved_at: "2026-08-31T12:00:00Z".into(),
            ..Default::default()
        }
    }
    #[test]
    fn a_selection_is_saved_without_the_page_title_above_it() {
        let mut input = request();
        input.url = Some("https://example.com/article".into());
        input.body = "Selected passage".into();
        input.selection = true;
        assert_eq!(build_capture(&input).expect("capture").body, "Selected passage");
        input.selection = false;
        assert_eq!(
            build_capture(&input).expect("capture").body,
            "# Example\n\nSelected passage"
        );
    }
    #[test]
    fn capture_writes_no_source_even_when_a_client_sends_one() {
        let json = r#"{"slug":"Elements/Example","frontmatter_type":"article","body":"Text","saved_at":"2026-09-27T22:25:11","source":"web-clipper","title":null,"description":null,"url":null,"file":null,"thumbnail":null,"width":null,"height":null,"author":null}"#;
        let input: CaptureRequest = serde_json::from_str(json).expect("an old client's request still parses");
        let element = build_capture(&input).expect("capture");
        assert_eq!(element.frontmatter.source, None);
        assert!(!crate::domain::element::serialize_element(&element).contains("source:"));
        assert_eq!(element.frontmatter.saved_at.as_str(), "2026-09-27T22:25:11");
    }
    #[test]
    fn desktop_capture_preserves_body_and_ignores_the_obsolete_declared_type() {
        let mut input = request();
        input.intent = CaptureIntent::Desktop;
        input.frontmatter_type = "unknown legacy value".into();
        input.body = "A pasted quote".into();
        let element = build_capture(&input).expect("local content is authoritative");
        assert_eq!(element.body, "A pasted quote");
        assert_eq!(element.frontmatter.title, None);
        input.body.clear();
        input.url = Some("https://example.com".into());
        assert!(build_capture(&input)
            .expect("URL-only local capture remains valid")
            .body
            .is_empty());
        input.url = None;
        assert!(
            build_capture(&input).is_ok(),
            "existing empty local create remains valid"
        );
    }
    #[test]
    fn manual_title_only_becomes_body_content_without_legacy_title() {
        let mut input = request();
        input.intent = CaptureIntent::Manual;
        input.body.clear();
        let element = build_capture(&input).expect("title-only CLI creation remains valid");
        assert_eq!(element.body, "# Example");
        assert_eq!(element.frontmatter.title, None);
        input.body = "# Example\n\nText".into();
        assert_eq!(
            build_capture(&input).expect("existing H1 is retained").body,
            input.body
        );
    }
    #[test]
    fn manual_media_import_does_not_turn_its_filename_seed_into_a_heading() {
        let mut input = request();
        input.intent = CaptureIntent::Manual;
        input.file = Some("Example.jpg".into());
        input.body.clear();
        let element = build_capture(&input).expect("media-only CLI capture remains valid");
        assert_eq!(element.body, "![[Example.jpg]]\n", "the file alone, no heading above it");
        assert_eq!(element.frontmatter.title, None);
    }

    // ── SPEC_NOTE_BODY_CONTENT.md, МТ-Т2: the file of a new note stands in its text ──

    fn media_request(mode: &str, intent: CaptureIntent, body: &str, file: &str) -> CaptureRequest {
        CaptureRequest {
            slug: "Elements/Example".into(),
            frontmatter_type: mode.into(),
            intent,
            title: Some("Example".into()),
            url: Some("https://example.com/page".into()),
            body: body.into(),
            file: Some(file.into()),
            saved_at: "2026-08-31T12:00:00Z".into(),
            width: Some(1200),
            height: Some(800),
            ..Default::default()
        }
    }

    #[test]
    fn a_capture_names_its_file_in_the_text_and_never_in_a_property() {
        use crate::domain::element::{derive_element_kind, primary_media, ElementKind, PrimaryMediaOrigin};
        for (mode, intent, body, file, expected_body, kind) in [
            // A picture, a video and a file of the clipper: the embed alone.
            ("image", CaptureIntent::WebClip, "", "Example.png", "![[Example.png]]\n", FrontmatterType::Image),
            ("video", CaptureIntent::WebClip, "", "Example.mp4", "![[Example.mp4]]\n", FrontmatterType::Video),
            ("file", CaptureIntent::WebClip, "", "Example.pdf", "![[Example.pdf]]\n", FrontmatterType::File),
            // A link without a text of its own has no heading: its picture alone.
            ("link", CaptureIntent::WebClip, "", "Example.jpg", "![[Example.jpg]]\n", FrontmatterType::Image),
            // A link and an article with a text: the picture under the heading (МТ3.1).
            (
                "link",
                CaptureIntent::WebClip,
                "Kept description.",
                "Example.jpg",
                "# Example\n\n![[Example.jpg]]\n\nKept description.",
                FrontmatterType::Article,
            ),
            (
                "article",
                CaptureIntent::WebClip,
                "First.\n\nSecond.",
                "Media/Example.jpg",
                "# Example\n\n![[Media/Example.jpg]]\n\nFirst.\n\nSecond.",
                FrontmatterType::Article,
            ),
            // A file dropped into the app, with and without a pasted text.
            ("image", CaptureIntent::Desktop, "", "Example.gif", "![[Example.gif]]\n", FrontmatterType::Image),
            (
                "image",
                CaptureIntent::Desktop,
                "A pasted quote",
                "Example.gif",
                "![[Example.gif]]\n\nA pasted quote",
                FrontmatterType::Article,
            ),
            // The `mine` tool: a file alone, and a file with a text under the title.
            ("link", CaptureIntent::Manual, "", "Example.webm", "![[Example.webm]]\n", FrontmatterType::Video),
            (
                "link",
                CaptureIntent::Manual,
                "A note.",
                "Example.jpg",
                "# Example\n\n![[Example.jpg]]\n\nA note.",
                FrontmatterType::Article,
            ),
        ] {
            let element = build_capture(&media_request(mode, intent, body, file)).expect("a valid capture");
            let case = format!("{mode} {intent:?} {body:?}");
            assert_eq!(element.frontmatter.file, None, "{case}");
            assert_eq!(element.body, expected_body, "{case}");
            assert_eq!(element.frontmatter.frontmatter_type, kind, "{case}");
            assert_eq!((element.frontmatter.width, element.frontmatter.height), (Some(1200), Some(800)), "{case}");
            let markdown = serialize_element(&element);
            assert!(!markdown.contains("\nfile:"), "{case}: {markdown}");
            // A note of the file alone is a media element with that file as its
            // primary media; a note with a text of its own is an article.
            if body.is_empty() {
                assert_eq!(derive_element_kind(&element), ElementKind::Media, "{case}");
                let primary = primary_media(&element).expect("the embed is the primary media");
                assert_eq!((primary.reference.as_str(), primary.origin), (file, PrimaryMediaOrigin::Body), "{case}");
            } else {
                assert_eq!(derive_element_kind(&element), ElementKind::Article, "{case}");
            }
        }
    }

    #[test]
    fn a_capture_keeps_its_thumbnail_in_the_property() {
        let mut input = media_request("video", CaptureIntent::WebClip, "", "Example.mp4");
        input.thumbnail = Some("Example (poster).jpg".into());
        let element = build_capture(&input).expect("a valid capture");
        assert_eq!(element.frontmatter.thumbnail.as_deref(), Some("Example (poster).jpg"));
        assert_eq!(element.body, "![[Example.mp4]]\n");
        let markdown = serialize_element(&element);
        assert!(markdown.contains("\nthumbnail: "), "{markdown}");
        assert!(!markdown.contains("![[Example (poster).jpg]]"), "the cover is not a picture of the text: {markdown}");
    }

    #[test]
    fn a_selection_saved_with_a_picture_gets_no_heading_above_the_picture() {
        let mut input = media_request("article", CaptureIntent::WebClip, "Selected passage", "Example.jpg");
        input.selection = true;
        assert_eq!(build_capture(&input).expect("capture").body, "![[Example.jpg]]\n\nSelected passage");
    }

    // ── МТ-Т13, МТ-Т16: a YouTube page and the videos of an article ──────

    const YOUTUBE_PAGE: &str = "https://www.youtube.com/watch?v=E_Mqf-Guuik&t=42s";
    const YOUTUBE_LINE: &str = "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)";

    fn youtube_page(intent: CaptureIntent, body: &str) -> CaptureRequest {
        CaptureRequest {
            slug: "Elements/Film".into(),
            frontmatter_type: "video".into(),
            intent,
            title: Some("Film".into()),
            url: Some(YOUTUBE_PAGE.into()),
            body: body.into(),
            thumbnail: Some("Film.jpg".into()),
            saved_at: "2026-08-31T12:00:00Z".into(),
            ..Default::default()
        }
    }

    #[test]
    fn a_note_of_a_youtube_page_has_the_line_of_its_video_under_the_heading() {
        let element = build_capture(&youtube_page(CaptureIntent::WebClip, "**0:04** · Transcript")).expect("capture");
        assert_eq!(element.body, format!("# Film\n\n{YOUTUBE_LINE}\n\n**0:04** · Transcript"));
        // The address stays in `url` as it was saved, the cover in `thumbnail`.
        assert_eq!(element.frontmatter.url.as_deref(), Some(YOUTUBE_PAGE));
        assert_eq!(element.frontmatter.thumbnail.as_deref(), Some("Film.jpg"));
        assert!(element.frontmatter.video_covers.is_empty());
        assert_eq!(element.frontmatter.frontmatter_type, FrontmatterType::Article);

        // A page without a transcript: the line alone, and the element is a link.
        let bare = build_capture(&youtube_page(CaptureIntent::WebClip, "")).expect("capture");
        assert_eq!(bare.body, format!("{YOUTUBE_LINE}\n"));
        assert_eq!(bare.frontmatter.frontmatter_type, FrontmatterType::Link);
    }

    #[test]
    fn the_line_of_a_youtube_page_is_not_put_twice() {
        for body in [
            format!("{YOUTUBE_LINE}\n\nTranscript"),
            // The same video written in another address of the grammar.
            "![](https://youtu.be/E_Mqf-Guuik)\n\nTranscript".to_string(),
        ] {
            let element = build_capture(&youtube_page(CaptureIntent::WebClip, &body)).expect("capture");
            assert_eq!(element.body, format!("# Film\n\n{YOUTUBE_LINE}\n\nTranscript"), "{body}");
        }
        // The note has the video itself: no player beside it.
        let mut downloaded = youtube_page(CaptureIntent::WebClip, "");
        downloaded.file = Some("Film.mp4".into());
        assert_eq!(build_capture(&downloaded).expect("capture").body, "![[Film.mp4]]\n");
    }

    #[test]
    fn every_writer_of_a_note_with_a_youtube_address_puts_the_line() {
        // The `mine` tool: `element create --url` (МТ11.8).
        let mut manual = youtube_page(CaptureIntent::Manual, "");
        manual.thumbnail = None;
        assert_eq!(build_capture(&manual).expect("capture").body, format!("# Film\n\n{YOUTUBE_LINE}\n"));
        manual.title = None;
        assert_eq!(build_capture(&manual).expect("capture").body, format!("{YOUTUBE_LINE}\n"));
        // The app: an address pasted into the feed.
        let mut desktop = youtube_page(CaptureIntent::Desktop, "");
        desktop.thumbnail = None;
        assert_eq!(build_capture(&desktop).expect("capture").body, format!("{YOUTUBE_LINE}\n"));
        // An address that is not a video gets nothing.
        desktop.url = Some("https://www.youtube.com/@channel".into());
        assert!(build_capture(&desktop).expect("capture").body.is_empty());
    }

    #[test]
    fn an_article_keeps_its_videos_as_canonical_lines_and_names_their_covers() {
        let input = CaptureRequest {
            slug: "Elements/Post".into(),
            frontmatter_type: "article".into(),
            title: Some("Post".into()),
            url: Some("https://example.com/post".into()),
            body: "Intro.\n\n![](https://youtu.be/dQw4w9WgXcQ?t=5)\n\nMiddle.\n\n![clip](https://www.youtube.com/embed/9KDDhAOyv9k)\n".into(),
            video_covers: vec!["Post (poster dQw4w9WgXcQ).jpg".into(), "Post (poster 9KDDhAOyv9k).jpg".into()],
            saved_at: "2026-08-31T12:00:00Z".into(),
            ..Default::default()
        };
        let element = build_capture(&input).expect("capture");
        assert_eq!(
            element.body,
            "# Post\n\nIntro.\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n\nMiddle.\n\n![](https://www.youtube.com/watch?v=9KDDhAOyv9k)\n"
        );
        assert_eq!(element.frontmatter.video_covers, input.video_covers);
        let markdown = serialize_element(&element);
        assert!(
            markdown.contains("Mine Video Covers:\n  - \"[[Post (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[Post (poster 9KDDhAOyv9k).jpg]]\"\n"),
            "{markdown}"
        );
        // The covers are no pictures of the text and no player is added: the
        // address of the article is no video.
        assert_eq!(element.body.matches("![").count(), 2);
    }

    #[test]
    fn a_text_the_person_wrote_keeps_its_video_lines_as_written() {
        for intent in [CaptureIntent::Desktop, CaptureIntent::Manual] {
            let mut input = request();
            input.intent = intent;
            input.title = None;
            input.body = "![](https://youtu.be/dQw4w9WgXcQ?t=5)\n\nMy note".into();
            assert_eq!(build_capture(&input).expect("capture").body, input.body, "{intent:?}");
        }
    }

    #[test]
    fn a_cover_outside_the_space_is_refused_before_io() {
        let mut input = request();
        input.video_covers = vec!["../Outside (poster dQw4w9WgXcQ).jpg".into()];
        assert_eq!(build_capture(&input).expect_err("outside").code, SaveErrorCode::InvalidPath);
    }

    #[test]
    fn the_bridge_lists_the_covers_of_a_text() {
        let answer = execute(CoreCommand::VideoCovers {
            body: "![](https://youtu.be/dQw4w9WgXcQ)\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n".into(),
            url: Some(YOUTUBE_PAGE.into()),
            name: "Статья".into(),
        })
        .expect("a pure command");
        assert_eq!(
            answer,
            serde_json::json!([{
                "video_id": "dQw4w9WgXcQ",
                "file_stem": "Статья (poster dQw4w9WgXcQ)",
                "addresses": [
                    "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
                    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
                ],
            }])
        );
    }
    #[test]
    fn web_clip_still_rejects_missing_extracted_content() {
        let mut input = request();
        input.body.clear();
        assert_eq!(
            build_capture(&input)
                .expect_err("missing article body")
                .code,
            SaveErrorCode::MissingContent
        );
        input.frontmatter_type = "image".into();
        assert_eq!(
            build_capture(&input).expect_err("missing image").code,
            SaveErrorCode::MissingMedia
        );
    }
    #[test]
    fn a_title_of_separators_alone_names_neither_the_file_nor_the_heading() {
        let url = "https://m.en.anglan.co.kr/product/parachute-wide-track-pants-navy/4455/";
        let mut input = request();
        input.title = Some("-".into());
        input.url = Some(url.into());
        assert_eq!(build_capture(&input).expect("capture").body, "Text");
        assert_eq!(
            select_name(&VaultWriteLayout::standard(), Some("-"), Some(url), &[]).unwrap(),
            "m.en.anglan.co.kr product parachute-wide-track-pants-navy 4455"
        );
        input.title = Some("Parachute Wide Track Pants - Navy".into());
        assert_eq!(
            build_capture(&input).expect("capture").body,
            "# Parachute Wide Track Pants - Navy\n\nText"
        );
    }
    #[test]
    fn capture_uses_body_heading_and_no_element_type_or_title_frontmatter() {
        let markdown = serialize_element(&build_capture(&request()).expect("valid fixture"));
        assert!(markdown.contains("# Example\n\nText"));
        assert!(!markdown.contains("type:"));
        assert!(!markdown.contains("title:"));
    }
    #[test]
    fn missing_article_or_image_material_is_rejected() {
        let mut input = request();
        input.body.clear();
        assert_eq!(
            build_capture(&input).expect_err("empty article").code,
            SaveErrorCode::MissingContent
        );
        input.frontmatter_type = "image".into();
        assert_eq!(
            build_capture(&input).expect_err("missing image").code,
            SaveErrorCode::MissingMedia
        );
    }
    #[test]
    fn invalid_paths_and_collections_are_rejected_before_io() {
        let mut input = request();
        input.slug = "../outside".into();
        assert_eq!(
            build_capture(&input).expect_err("outside").code,
            SaveErrorCode::InvalidPath
        );
        input.slug = "Safe".into();
        input.tags = vec!["../outside".into()];
        assert!(build_capture(&input).is_err());
    }
    #[test]
    fn interrupted_publication_never_blindly_retries() {
        let missing = SaveEvidence {
            markdown: PublicationEvidence::Missing,
            media: PublicationEvidence::NotRequired,
        };
        assert_eq!(
            next_save_action(SavePhase::Prepared, &missing),
            SaveAction::PublishMarkdown
        );
        assert_eq!(
            next_save_action(SavePhase::MarkdownPublishing, &missing),
            SaveAction::UnknownOutcome
        );
        let present = SaveEvidence {
            markdown: PublicationEvidence::Matches,
            media: PublicationEvidence::NotRequired,
        };
        assert_eq!(
            next_save_action(SavePhase::MarkdownPublishing, &present),
            SaveAction::PersistReceipt
        );
        assert_eq!(
            next_save_action(SavePhase::Committed, &present),
            SaveAction::ReturnCommitted
        );
    }
    #[test]
    fn one_word_for_the_files_names_the_worst_of_them() {
        use PublicationEvidence::{Conflict, Matches, Missing, NotRequired, Unreadable};
        assert_eq!(media_evidence(&[]), NotRequired);
        assert_eq!(media_evidence(&[Matches, Matches]), Matches);
        assert_eq!(media_evidence(&[Matches, Missing]), Missing);
        assert_eq!(media_evidence(&[Missing, Unreadable]), Unreadable);
        assert_eq!(media_evidence(&[Unreadable, Conflict, Missing]), Conflict);
    }
    #[test]
    fn a_save_with_many_files_follows_the_one_rule() {
        use PublicationEvidence::{Conflict, Matches, Missing, Unreadable};
        let plan = |phase, media: &[PublicationEvidence]| next_plan_action(phase, Missing, media);
        assert_eq!(plan(SavePhase::Prepared, &[]), SaveAction::PublishMarkdown);
        assert_eq!(plan(SavePhase::Prepared, &[Missing, Missing]), SaveAction::PublishMedia);
        // One file already there before any effect is another writer's.
        assert_eq!(plan(SavePhase::Prepared, &[Missing, Matches]), SaveAction::NameConflict);
        assert_eq!(plan(SavePhase::Prepared, &[Conflict, Missing]), SaveAction::NameConflict);
        assert_eq!(plan(SavePhase::Prepared, &[Missing, Unreadable]), SaveAction::UnknownOutcome);
        // A break among the files is not a failed write: nothing is written anew.
        assert_eq!(plan(SavePhase::MediaPublishing, &[Matches, Missing]), SaveAction::UnknownOutcome);
        assert_eq!(plan(SavePhase::MediaPublished, &[Matches, Matches]), SaveAction::PublishMarkdown);
        assert_eq!(
            next_plan_action(SavePhase::SourceCommitted, Matches, &[Matches, Matches]),
            SaveAction::PersistReceipt
        );
        assert_eq!(
            next_plan_action(SavePhase::MarkdownPublishing, Matches, &[Matches, Missing]),
            SaveAction::UnknownOutcome
        );
    }
    #[test]
    fn a_file_with_an_address_always_gets_an_extension() {
        let extension = |head: &[u8], content_type: Option<&str>, url: Option<&str>| {
            execute(CoreCommand::MediaExtension {
                head: head.to_vec(),
                content_type: content_type.map(str::to_string),
                url: url.map(str::to_string),
            })
            .unwrap()["extension"]
                .clone()
        };
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        // The bytes win over everything.
        assert_eq!(extension(&png, Some("image/jpeg"), Some("https://h.example/a.jpg")), "png");
        // Then what the address states, as the helper reads it.
        assert_eq!(extension(b"....", Some("video/webm"), Some("https://h.example/a.mp4")), "mp4");
        // Then what the server answered with.
        assert_eq!(extension(b"....", Some("video/webm"), Some("https://h.example/getBlob")), "webm");
        // Silence is the helper's assumption.
        assert_eq!(extension(b"....", None, Some("https://h.example/getBlob")), "jpg");
        // Without an address there is nothing to assume about: the bytes of a
        // screenshot say what they are or the file is refused.
        assert!(extension(b"....", None, None).is_null());
    }
    #[test]
    fn fingerprint_is_independent_of_object_key_order() {
        assert_eq!(
            request_fingerprint(&serde_json::json!({"a":1,"b":2})),
            request_fingerprint(&serde_json::json!({"b":2,"a":1}))
        );
    }
}
