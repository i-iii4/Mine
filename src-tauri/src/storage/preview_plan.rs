//! Shared preview-planning primitives.
//!
//! The app has two preview consumers for the same element:
//! - `<slug>.jpg` micro-preview thumbnail on disk;
//! - `preview_manifest` for full element rendering.
//!
//! Keep the stable asset path, media predicates, and preview budgets here so
//! the two pipelines cannot drift on the small-but-user-visible contract.

use std::path::{Path, PathBuf};

use crate::domain::element::{
    body_media_references, derive_element_kind, ElementFile, ElementKind, InlineMediaReference,
};
use crate::domain::vault::VaultLayout;
use crate::storage::media_refs;
use crate::storage::primary_media::{self, primary_media, PrimaryMediaOrigin};

pub const PREVIEW_TILE_LIMIT: usize = 4;
pub const MICRO_PREVIEW_IMAGE_LIMIT: usize = 1;

/// The one list of what a picture and a video are, by extension
/// (`mine_core::domain::element`): the feed, the index, the sizes, Orphans and
/// the element kind all ask it (SPEC_DEEP_AUDIT.md, Е5.16).
use mine_core::domain::element::{IMAGE_MEDIA_EXTS as IMAGE_EXTS, VIDEO_MEDIA_EXTS as VIDEO_EXTS};

pub fn primary_preview_path(slug: &str) -> String {
    format!("{slug}.jpg")
}

/// Stable derived-cache path for one visible feed tile. The element slug and
/// tile ordinal make the key collision-free even when two source files in
/// different folders share the same basename.
pub fn tile_preview_path(slug: &str, index: usize) -> String {
    format!("{slug}.preview-{}.jpg", index.saturating_add(1))
}

/// Preview-path value for a per-media tile poster: the media filename with its
/// extension swapped for `.jpg`. Mirrors `Vault::media_thumb_path`; the value
/// goes into `FeedPreviewTile.preview_path` and is resolved on the frontend
/// via `previewAssetUrl(thumbsRoot, value)`.
pub fn media_poster_path(media_name: &str) -> String {
    let stem = media_name
        .rsplit_once('.')
        .map_or(media_name, |(stem, _)| stem);
    format!("{stem}.jpg")
}

pub fn is_article_element(element: &ElementFile) -> bool {
    derive_element_kind(element) == ElementKind::Article
}

/// Whether this element's media lives in its body. This is the gate for every
/// body-scanning preview path. It used to be `is_article_element`, but since
/// decision 044 a body of bare embeds is a Media element — and its previews
/// still come from those embeds, so the gate asks about content shape, not
/// about the display kind.
///
/// A YouTube video line is no medium of the text (SPEC_NOTE_BODY_CONTENT.md,
/// МТ11.4): a text that embeds nothing but such lines has no body media.
pub fn has_body_media(element: &ElementFile) -> bool {
    body_media_references(&element.body)
        .iter()
        .any(|reference| !reference.source.is_empty())
}

/// Whether the previews of `element` are made from the media of its text one
/// by one: the text has media, and none of them is the element's primary
/// media file. An element whose only embed is its primary media file is drawn
/// from that file, exactly as the same note with the file in its `file`
/// property is (МТ2.4).
pub fn previews_from_body_media(element: &ElementFile) -> bool {
    has_body_media(element)
        && !primary_media(element).is_some_and(|primary| primary.origin == PrimaryMediaOrigin::Body)
}

/// A provider poster is a fallback; the article's own media stays authoritative.
pub fn body_precedes_source_poster(element: &ElementFile) -> bool {
    has_body_media(element)
        && element.frontmatter.url.as_deref()
            .and_then(mine_core::domain::video_source::parse_youtube_source)
            .is_some()
}

pub fn is_remote_media(src: &str) -> bool {
    src.starts_with("http://") || src.starts_with("https://")
}

pub fn media_ext_lower(src: &str) -> Option<String> {
    let clean = src.split('?').next().unwrap_or(src);
    Path::new(clean)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_lowercase)
}

pub fn is_image_ext(ext: &str) -> bool {
    IMAGE_EXTS.contains(&ext)
}

pub fn is_video_ext(ext: &str) -> bool {
    VIDEO_EXTS.contains(&ext)
}

pub fn is_image_media(src: &str) -> bool {
    media_ext_lower(src).as_deref().is_some_and(is_image_ext)
}

pub fn is_video_media(src: &str) -> bool {
    media_ext_lower(src).as_deref().is_some_and(is_video_ext)
}

pub fn local_media_items(media_urls: Option<&str>, predicate: fn(&str) -> bool) -> Vec<String> {
    let Some(media_urls) = media_urls else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<String>>(media_urls)
        .map(|urls| {
            urls.into_iter()
                .filter(|src| !is_remote_media(src) && predicate(src))
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewMediaKind {
    Image,
    Video,
}

impl PreviewMediaKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Video => "video",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedPreviewMedia {
    pub source: String,
    pub path: PathBuf,
    pub kind: PreviewMediaKind,
}

#[derive(Debug, Clone, Copy)]
pub struct PreviewUpgradeInput<'a> {
    pub slug: &'a str,
    pub media_file: Option<&'a str>,
    pub thumbnail: Option<&'a str>,
    pub media_urls: Option<&'a str>,
    pub first_image: Option<&'a str>,
    pub preview_manifest: Option<&'a str>,
}

/// Resolve the one source that a browser decoder should use when Rust could
/// only produce a placeholder. Both watcher and command paths pass the same
/// indexed projection here, so source priority cannot drift between them.
pub fn resolve_upgrade_media(
    vault: &VaultLayout,
    input: PreviewUpgradeInput<'_>,
) -> Option<ResolvedPreviewMedia> {
    resolve_upgrade_media_with(&mut media_refs::MediaResolver::new(vault), input)
}

/// [`resolve_upgrade_media`] through a pass's own `resolver`, so a pass over
/// many elements walks the vault once in all.
pub fn resolve_upgrade_media_with(
    resolver: &mut media_refs::MediaResolver<'_>,
    input: PreviewUpgradeInput<'_>,
) -> Option<ResolvedPreviewMedia> {
    let mut candidates = Vec::<String>::new();
    if let Some(source) = input.media_file {
        candidates.push(source.to_string());
    }
    if let Some(manifest) = input.preview_manifest.and_then(|raw| {
        serde_json::from_str::<crate::storage::index::FeedPreviewManifest>(raw).ok()
    }) {
        if let Some(tile) = manifest.tiles.first() {
            candidates.push(tile.source_path.clone());
        }
    }
    if let Some(source) = input.thumbnail {
        candidates.push(source.to_string());
    }
    if let Some(raw_urls) = input.media_urls {
        if let Ok(urls) = serde_json::from_str::<Vec<String>>(raw_urls) {
            candidates.extend(urls);
        }
    }
    if let Some(source) = input.first_image {
        candidates.push(source.to_string());
    }

    let mut seen = std::collections::HashSet::new();
    for source in candidates {
        if !seen.insert(source.clone()) || is_remote_media(&source) {
            continue;
        }
        let ext = media_ext_lower(&source).unwrap_or_default();
        let kind = if is_image_ext(&ext) {
            PreviewMediaKind::Image
        } else if is_video_ext(&ext) {
            PreviewMediaKind::Video
        } else {
            continue;
        };
        let Some(path) = resolver.resolve_indexed_media(input.slug, &source) else {
            continue;
        };
        return Some(ResolvedPreviewMedia { source, path, kind });
    }
    None
}

pub fn find_local_media(body: &str, ext_predicate: fn(&str) -> bool, limit: usize) -> Vec<String> {
    if limit == 0 {
        return Vec::new();
    }

    let mut results = Vec::new();
    for src in body_media_references(body).into_iter().map(|reference| reference.source) {
        if src.is_empty() || is_remote_media(&src) {
            continue;
        }
        let ext = media_ext_lower(&src).unwrap_or_default();
        if ext_predicate(&ext) {
            results.push(src);
            if results.len() >= limit {
                break;
            }
        }
    }
    results
}

pub fn find_first_local_media(body: &str, ext_predicate: fn(&str) -> bool) -> Option<String> {
    find_local_media(body, ext_predicate, 1).into_iter().next()
}

pub fn find_first_local_media_any(body: &str) -> Option<(String, PreviewMediaKind)> {
    for src in body_media_references(body).into_iter().map(|reference| reference.source) {
        if src.is_empty() || is_remote_media(&src) {
            continue;
        }
        let ext = media_ext_lower(&src).unwrap_or_default();
        if is_image_ext(&ext) {
            return Some((src, PreviewMediaKind::Image));
        }
        if is_video_ext(&ext) {
            return Some((src, PreviewMediaKind::Video));
        }
    }
    None
}

fn find_local_media_refs(
    body: &str,
    ext_predicate: fn(&str) -> bool,
    limit: usize,
) -> Vec<InlineMediaReference> {
    if limit == 0 {
        return Vec::new();
    }

    let mut results = Vec::new();
    for reference in body_media_references(body) {
        if reference.source.is_empty() || is_remote_media(&reference.source) {
            continue;
        }
        let ext = media_ext_lower(&reference.source).unwrap_or_default();
        if ext_predicate(&ext) {
            results.push(reference);
            if results.len() >= limit {
                break;
            }
        }
    }
    results
}

/// The first body media matching `ext_predicate` that resolves to a file,
/// as `(source, path)`. Resolves through the caller's `resolver` so a pass
/// over many elements shares one snapshot of the vault.
pub fn find_first_existing_body_media(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
    ext_predicate: fn(&str) -> bool,
) -> Option<(String, PathBuf)> {
    for reference in find_local_media_refs(&element.body, ext_predicate, usize::MAX) {
        if let Some(path) = resolver.resolve_inline_media(&element.slug, &reference) {
            return Some((reference.source, path));
        }
    }
    None
}

/// The first body image or video that resolves to a file, in document order.
pub fn find_first_existing_article_media(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> Option<ResolvedPreviewMedia> {
    if !has_body_media(element) {
        return None;
    }
    for reference in body_media_references(&element.body) {
        if reference.source.is_empty() || is_remote_media(&reference.source) {
            continue;
        }
        let ext = media_ext_lower(&reference.source).unwrap_or_default();
        let kind = if is_image_ext(&ext) {
            PreviewMediaKind::Image
        } else if is_video_ext(&ext) {
            PreviewMediaKind::Video
        } else {
            continue;
        };
        if let Some(path) = resolver.resolve_inline_media(&element.slug, &reference) {
            return Some(ResolvedPreviewMedia {
                source: reference.source,
                path,
                kind,
            });
        }
    }
    None
}

/// The first file the pictures of `element` may be made from whose contents
/// are in iCloud, as the element names it and as a path: its primary media
/// file, its poster, or a picture or video of its body. Only file flags are read
/// (`cloud_files::is_content_offloaded`), so asking never brings a file down.
///
/// The paths that make an element's pictures ask it before they read: a reader
/// that may not wait for iCloud leaves such an element as it is, and none of
/// them ever stands a text placeholder for media that is merely elsewhere
/// (SPEC_CLOUD_STORAGE.md, «Отказ чтения»).
pub fn first_preview_source_in_cloud(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> Option<(String, PathBuf)> {
    if let Some((primary, Some(path))) = primary_media::resolve_of(resolver, element) {
        if crate::storage::cloud_files::is_content_offloaded(&path) {
            return Some((primary.reference, path));
        }
    }
    if let Some(reference) = element.frontmatter.thumbnail.as_deref().filter(|reference| !is_remote_media(reference)) {
        if let Some(path) = resolver.resolve_indexed_media(&element.slug, reference) {
            if crate::storage::cloud_files::is_content_offloaded(&path) {
                return Some((reference.to_string(), path));
            }
        }
    }
    if !has_body_media(element) {
        return None;
    }
    for reference in body_media_references(&element.body) {
        if reference.source.is_empty() || is_remote_media(&reference.source) {
            continue;
        }
        let ext = media_ext_lower(&reference.source).unwrap_or_default();
        if !is_image_ext(&ext) && !is_video_ext(&ext) {
            continue;
        }
        if let Some(path) = resolver.resolve_inline_media(&element.slug, &reference) {
            if crate::storage::cloud_files::is_content_offloaded(&path) {
                return Some((reference.source, path));
            }
        }
    }
    None
}

/// Up to `limit` decodable body images that resolve to files.
pub fn collect_article_preview_images(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
    limit: usize,
    is_decodable: fn(&Path) -> bool,
) -> Vec<PathBuf> {
    if !has_body_media(element) || limit == 0 {
        return Vec::new();
    }

    let mut seen = std::collections::HashSet::<String>::new();
    let mut paths = Vec::new();
    for reference in find_local_media_refs(&element.body, is_image_ext, limit.saturating_mul(3)) {
        if !seen.insert(reference.source.clone()) {
            continue;
        }
        if let Some(path) = resolver.resolve_inline_media(&element.slug, &reference) {
            if is_decodable(&path) {
                paths.push(path);
                if paths.len() >= limit {
                    break;
                }
            }
        }
    }
    paths
}

/// Resolve the body videos that occupy a visible gallery tile and therefore
/// need their own poster frame, as `(source, path)` pairs in document order.
///
/// Mirrors the manifest tile window — the first `PREVIEW_TILE_LIMIT` media
/// items (images and videos alike each consume a slot) — so the generated
/// posters line up 1:1 with the tiles the element renders. A video file cannot be
/// drawn into an `<img>`, so each such tile needs a `<media-stem>.jpg` poster,
/// distinct from the element's representative `<slug>.jpg`.
pub fn collect_gallery_video_posters(element: &ElementFile, vault: &VaultLayout) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let mut tile_count = 0usize;
    let mut resolver = media_refs::MediaResolver::new(vault);
    for reference in body_media_references(&element.body) {
        if tile_count >= PREVIEW_TILE_LIMIT {
            break;
        }
        if reference.source.is_empty() || is_remote_media(&reference.source) {
            continue;
        }
        let ext = media_ext_lower(&reference.source).unwrap_or_default();
        let is_image = is_image_ext(&ext);
        let is_video = is_video_ext(&ext);
        if !is_image && !is_video {
            continue;
        }
        tile_count += 1;
        if is_video {
            if let Some(path) = resolver.resolve_inline_media(&element.slug, &reference) {
                out.push((reference.source, path));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primary_preview_path_is_slug_jpg() {
        assert_eq!(primary_preview_path("Sunset Tokyo"), "Sunset Tokyo.jpg");
    }

    #[test]
    fn tile_preview_path_is_scoped_to_slug_and_ordinal() {
        assert_eq!(
            tile_preview_path("Library/Sunset Tokyo", 1),
            "Library/Sunset Tokyo.preview-2.jpg"
        );
    }

    #[test]
    fn media_poster_path_swaps_extension_for_jpg() {
        assert_eq!(
            media_poster_path("clip (video 1).mp4"),
            "clip (video 1).jpg"
        );
        // Only the final extension is replaced.
        assert_eq!(media_poster_path("a.b.mov"), "a.b.jpg");
        // No extension → append .jpg.
        assert_eq!(media_poster_path("noext"), "noext.jpg");
    }

    #[test]
    fn is_remote_media_only_http_schemes() {
        assert!(is_remote_media("http://x.com/a.jpg"));
        assert!(is_remote_media("https://x.com/a.jpg"));
        assert!(!is_remote_media("a.jpg"));
        assert!(!is_remote_media("sub/a.jpg"));
    }

    #[test]
    fn media_ext_lower_strips_query_and_lowercases() {
        assert_eq!(media_ext_lower("photo.JPG").as_deref(), Some("jpg"));
        assert_eq!(
            media_ext_lower("clip.MP4?name=large").as_deref(),
            Some("mp4")
        );
        assert_eq!(media_ext_lower("noext"), None);
    }

    #[test]
    fn image_and_video_ext_predicates() {
        assert!(is_image_ext("png"));
        assert!(is_image_ext("avif"));
        assert!(!is_image_ext("mp4"));
        assert!(is_video_ext("mp4"));
        assert!(is_video_ext("webm"));
        assert!(!is_video_ext("png"));
    }

    #[test]
    fn image_and_video_media_classify_by_extension() {
        assert!(is_image_media("a/b.png"));
        assert!(!is_image_media("a/b.mp4"));
        assert!(is_video_media("a/b.mov"));
        assert!(!is_video_media("a/b.txt"));
    }

    #[test]
    fn local_media_items_filters_remote_and_predicate() {
        let json = r#"["local.png","https://x.com/remote.png","clip.mp4"]"#;
        assert_eq!(
            local_media_items(Some(json), is_image_media),
            vec!["local.png".to_string()]
        );
        assert_eq!(
            local_media_items(Some(json), is_video_media),
            vec!["clip.mp4".to_string()]
        );
        assert!(local_media_items(None, is_image_media).is_empty());
    }

    #[test]
    fn youtube_source_preview_upgrade_preserves_the_manifest_media_before_the_poster() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::write(vault.root().join("article.heic"), b"native image").unwrap();
        std::fs::write(vault.root().join("source-poster.jpg"), b"source poster").unwrap();
        let manifest = r#"{"kind":"image","primary_preview_path":"element.jpg","tiles":[{"source_path":"article.heic","preview_path":"element.preview-1.jpg","is_video":false,"is_video_poster":false}],"overflow_count":0}"#;
        let resolved = resolve_upgrade_media(&vault, PreviewUpgradeInput {
            slug: "element", media_file: None, thumbnail: Some("source-poster.jpg"),
            media_urls: Some(r#"["article.heic"]"#), first_image: Some("article.heic"), preview_manifest: Some(manifest),
        }).unwrap();
        assert_eq!(resolved.source, "article.heic");
    }
}
