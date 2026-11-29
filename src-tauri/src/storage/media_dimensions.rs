// Media dimensions extraction and serialization.
//
// At index time we walk every media file referenced by an element (main
// media_file, first_image extracted from body, every markdown image URL),
// read each file's image header via `image::ImageReader::into_dimensions`,
// and collect the results into a JSON object:
//
//     {"photo.jpg": [1920, 1080], "diagram.png": [800, 600]}
//
// This is cheap — ImageReader reads only the header bytes, typically ~1ms
// per file. Called once per element at index time and never at render time,
// so it has zero impact on runtime performance.
//
// The JSON string is stored in `elements.media_dimensions` and returned to
// the frontend inside LightElement, so ArticleElement and SocialElement can render
// every embedded image at its exact aspect ratio — no fixed aspect crops,
// no runtime image loading.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use crate::domain::element::iter_inline_media_references;
use crate::storage::media_refs;
use image::ImageReader;
use serde::{Deserialize, Serialize};

/// Pixel size of an original media file in the source vault.
///
/// Deliberately a distinct type from [`PreviewDimensions`]. Feed playback
/// decides its profile from the original's pixel budget, so handing it the
/// dimensions of a downscaled preview would silently lift every limit. Keeping
/// the two apart makes that mistake fail to compile rather than fail in the
/// field. See `SPEC_ELEMENT_MEDIA_GEOMETRY.md`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct SourceDimensions {
    pub width: u32,
    pub height: u32,
}

/// Pixel size of a derived preview artifact in the local derived store.
///
/// This is what the feed actually paints, and therefore the only legitimate
/// input to element geometry. Distinct from [`SourceDimensions`] by design.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct PreviewDimensions {
    pub width: u32,
    pub height: u32,
}

impl SourceDimensions {
    pub fn new(width: u32, height: u32) -> Option<Self> {
        (width > 0 && height > 0).then_some(Self { width, height })
    }

    pub fn from_pair(pair: Option<(u32, u32)>) -> Option<Self> {
        pair.and_then(|(width, height)| Self::new(width, height))
    }

    pub fn from_parts(width: Option<u32>, height: Option<u32>) -> Option<Self> {
        Self::new(width?, height?)
    }
}

impl PreviewDimensions {
    pub fn new(width: u32, height: u32) -> Option<Self> {
        (width > 0 && height > 0).then_some(Self { width, height })
    }

    pub fn from_parts(width: Option<u32>, height: Option<u32>) -> Option<Self> {
        Self::new(width?, height?)
    }
}

/// Extract (width, height) from an image file header. Returns None on any
/// error (missing file, unsupported format, corrupt header), and for a file
/// whose contents are in iCloud: reading its header would bring the whole
/// file down, and no size is worth that wait (SPEC_CLOUD_STORAGE.md, Х25).
/// Header-only read — does not decode the full image.
pub fn extract_image_dimensions(path: &Path) -> Option<(u32, u32)> {
    if crate::storage::cloud_files::is_content_offloaded(path) {
        return None;
    }
    // The format is sniffed, never taken from the name. Derived artifacts all
    // live under a `.jpg` path while their contents follow rule П6 — a picture
    // that uses its alpha channel is PNG inside — and trusting the extension
    // made those unreadable, which reconciliation reports as a broken preview.
    let reader = ImageReader::new(std::io::BufReader::new(
        crate::storage::cloud_files::open(path).ok()?,
    ))
        .with_guessed_format()
        .ok()?;
    if reader.format() == Some(image::ImageFormat::Jpeg) {
        return jpeg_header_dimensions(reader.into_inner());
    }
    reader.into_dimensions().ok()
}

/// The size of a JPEG read from its header alone.
///
/// `image`'s JPEG reader (0.25, `JpegDecoder::new`) reads the whole file into
/// memory before it looks at the header, so a 102 MB photograph cost 102 MB
/// of reading for two numbers (SPEC_THUMBNAILS.md, П11). `zune-jpeg` is the
/// decoder `image` hands those bytes to; given the stream itself it stops at
/// the start of the scan. Its options are the ones `image` passes: no strict
/// mode, and no ceiling on the sides, which by default stops at 16 384.
fn jpeg_header_dimensions(stream: std::io::BufReader<std::fs::File>) -> Option<(u32, u32)> {
    let options = zune_jpeg::zune_core::options::DecoderOptions::default()
        .set_strict_mode(false)
        .set_max_width(usize::MAX)
        .set_max_height(usize::MAX);
    let mut decoder = zune_jpeg::JpegDecoder::new_with_options(stream, options);
    decoder.decode_headers().ok()?;
    let (width, height) = decoder.dimensions()?;
    Some((u32::try_from(width).ok()?, u32::try_from(height).ok()?))
}

/// Extract the pixel size of a derived preview artifact. Header-only read, same
/// cost as [`extract_image_dimensions`], but typed as preview geometry so it
/// cannot be mistaken for source geometry.
pub fn extract_preview_dimensions(path: &Path) -> Option<PreviewDimensions> {
    let (width, height) = extract_image_dimensions(path)?;
    PreviewDimensions::new(width, height)
}

/// Extract (width, height) from an MP4 video file. Reads only the MP4
/// container header and the AVC1 sample entry — no decoding. Returns the
/// display dimensions of the first video track, which is what the browser
/// will render at.
///
/// Returns None on any error (missing file, not an MP4, no video track,
/// corrupt header), and for a file whose contents are in iCloud (Х25). Other
/// container formats (WebM, MOV) are not supported here; the frontend falls
/// back to a 16:9 aspect ratio for them.
pub fn extract_video_dimensions(path: &Path) -> Option<(u32, u32)> {
    if crate::storage::cloud_files::is_content_offloaded(path) {
        return None;
    }
    let file = crate::storage::cloud_files::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let reader = std::io::BufReader::new(file);
    let mp4 = mp4::Mp4Reader::read_header(reader, size).ok()?;

    for track in mp4.tracks().values() {
        if track.track_type().ok() == Some(mp4::TrackType::Video) {
            let w = track.width();
            let h = track.height();
            if w > 0 && h > 0 {
                return Some((w as u32, h as u32));
            }
        }
    }
    None
}

/// Build the `media_dimensions` JSON string for an element.
///
/// The set of files we measure is the union of:
///   - `primary_media`: the element's main `media_file` if it is an image or MP4 video
///   - every filename extracted from markdown image syntax in the body
///
/// For each file we resolve its absolute path relative to the resolver's
/// vault root and read the container header via [`extract_image_dimensions`]
/// or [`extract_video_dimensions`] depending on the extension. Files that
/// fail to open or have unsupported formats are silently skipped: their
/// absence means the frontend will fall back to a fixed aspect.
///
/// Body references are resolved through `resolver`, so an indexing pass that
/// shares one resolver across its elements walks the vault once in all.
///
/// Returns `None` when no dimensions could be extracted at all (element has
/// no media, or all files failed to read). The caller stores the result
/// as a nullable TEXT column.
pub fn build_media_dimensions_json(
    resolver: &mut media_refs::MediaResolver<'_>,
    element_slug: &str,
    primary_media: Option<&str>,
    body: &str,
) -> Option<String> {
    let media_sources = iter_inline_media_references(body)
        .into_iter()
        .filter_map(|reference| {
            if reference.source.starts_with("http://") || reference.source.starts_with("https://") {
                return None;
            }
            Some(
                resolver
                    .resolve_inline_media_root_relative(element_slug, &reference)
                    .unwrap_or(reference.source),
            )
        })
        .collect::<Vec<_>>();

    build_media_dimensions_json_from_sources(
        resolver.vault().root(),
        primary_media,
        &media_sources,
    )
}

/// Build the `media_dimensions` JSON string from already-resolved
/// vault-root-relative media sources. Used by bulk index backfills so the
/// expensive Obsidian basename lookup can be cached once outside this module.
pub fn build_media_dimensions_json_from_sources(
    vault_root: &Path,
    primary_media: Option<&str>,
    media_sources: &[String],
) -> Option<String> {
    let mut filenames: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    if let Some(name) = primary_media {
        if !name.is_empty()
            && (is_image_extension(name) || is_video_extension(name))
            && seen.insert(name.to_string())
        {
            filenames.push(name.to_string());
        }
    }
    for name in media_sources {
        if !is_image_extension(name) && !is_video_extension(name) {
            continue;
        }
        if seen.insert(name.clone()) {
            filenames.push(name.clone());
        }
    }

    if filenames.is_empty() {
        return None;
    }

    // BTreeMap for deterministic key ordering in the serialized JSON —
    // stable across re-indexings, easier to diff in tests.
    let mut dims: BTreeMap<String, [u32; 2]> = BTreeMap::new();
    for name in filenames {
        let path = vault_root.join(&name);
        let extracted = if is_image_extension(&name) {
            extract_image_dimensions(&path)
        } else if is_video_extension(&name) {
            extract_video_dimensions(&path)
        } else {
            None
        };
        if let Some((w, h)) = extracted {
            dims.insert(name, [w, h]);
        }
    }
    if dims.is_empty() {
        return None;
    }
    serde_json::to_string(&dims).ok()
}

/// Whether a filename names a picture, by the space's one list of picture
/// extensions (`preview_plan::is_image_ext`, SPEC_DEEP_AUDIT.md, Е5.16).
/// Until 13.10.2026 this kept a list of its own without TIFF. The decoder
/// reads the header of whatever it can; a format it cannot read (HEIC, AVIF)
/// gives no size.
fn is_image_extension(name: &str) -> bool {
    let lower = name.to_lowercase();
    crate::storage::preview_plan::is_image_ext(lower.rsplit_once('.').map(|(_, ext)| ext).unwrap_or(""))
}

/// The video containers whose header the `mp4` reader understands: the MP4
/// ones of the space's video list. Other containers (WebM, MOV) fall back to
/// the frontend's default aspect ratio.
const MP4_CONTAINER_EXTS: &[&str] = &["mp4", "m4v"];

/// Whether a filename names a video whose size this module reads.
fn is_video_extension(name: &str) -> bool {
    let lower = name.to_lowercase();
    let ext = lower.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    MP4_CONTAINER_EXTS.contains(&ext) && crate::storage::preview_plan::is_video_ext(ext)
}

#[cfg(test)]
fn collect_body_media(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for reference in iter_inline_media_references(body) {
        if reference.source.starts_with("http://") || reference.source.starts_with("https://") {
            continue;
        }
        if seen.insert(reference.source.clone()) {
            out.push(reference.source);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::vault::VaultLayout;
    use std::fs;
    use tempfile::tempdir;

    fn dimensions_json(
        root: &Path,
        element_slug: &str,
        primary_media: Option<&str>,
        body: &str,
    ) -> Option<String> {
        let vault = VaultLayout::new(root.to_path_buf());
        build_media_dimensions_json(
            &mut media_refs::MediaResolver::new(&vault),
            element_slug,
            primary_media,
            body,
        )
    }

    #[test]
    fn collect_body_media_extracts_local_filenames() {
        let body = "Some ![alt](photo.jpg) text ![](diagram.png) and ![](https://x.com/a.jpg)";
        let got = collect_body_media(body);
        assert_eq!(
            got,
            vec!["photo.jpg".to_string(), "diagram.png".to_string()]
        );
    }

    #[test]
    fn collect_body_media_skips_remote_urls() {
        let body = "![](https://example.com/a.jpg) ![](local.png)";
        let got = collect_body_media(body);
        assert_eq!(got, vec!["local.png".to_string()]);
    }

    #[test]
    fn collect_body_media_deduplicates() {
        let body = "![](a.jpg) and ![](a.jpg) and ![](b.jpg)";
        let got = collect_body_media(body);
        assert_eq!(got, vec!["a.jpg".to_string(), "b.jpg".to_string()]);
    }

    #[test]
    fn build_media_dimensions_resolves_obsidian_attachment_by_basename() {
        let dir = tempdir().unwrap();
        let nested = dir.path().join("Библиотека/images/images");
        fs::create_dir_all(&nested).unwrap();
        let image_path = nested.join("01.jpg");
        let img = image::RgbImage::from_pixel(32, 24, image::Rgb([120, 180, 200]));
        img.save(&image_path).unwrap();

        let json =
            dimensions_json(dir.path(), "Библиотека/Азбука", None, "![[01.jpg]]")
                .unwrap();

        assert_eq!(json, "{\"Библиотека/images/images/01.jpg\":[32,24]}");
    }

    #[test]
    fn is_image_extension_recognizes_common_formats() {
        assert!(is_image_extension("photo.jpg"));
        assert!(is_image_extension("Photo.JPEG"));
        assert!(is_image_extension("diagram.png"));
        assert!(is_image_extension("pic.webp"));
        assert!(!is_image_extension("video.mp4"));
        assert!(!is_image_extension("file.txt"));
        assert!(!is_image_extension("noext"));
    }

    /// Е5.16: the sizes of every picture the space's one list calls an
    /// image are read, TIFF included: a scan saved as `.tiff` got no size.
    #[test]
    fn every_image_extension_of_the_one_list_is_measured() {
        for extension in mine_core::domain::element::IMAGE_MEDIA_EXTS {
            assert!(is_image_extension(&format!("picture.{extension}")), "{extension}");
        }
        let dir = tempdir().unwrap();
        image::RgbImage::from_pixel(5, 3, image::Rgb([1, 2, 3]))
            .save(dir.path().join("scan.tiff"))
            .unwrap();
        assert_eq!(
            build_media_dimensions_json_from_sources(dir.path(), Some("scan.tiff"), &[]).as_deref(),
            Some("{\"scan.tiff\":[5,3]}")
        );
    }

    #[test]
    fn is_video_extension_recognizes_mp4() {
        assert!(is_video_extension("clip.mp4"));
        assert!(is_video_extension("Clip.MP4"));
        assert!(is_video_extension("movie.m4v"));
        assert!(!is_video_extension("photo.jpg"));
        assert!(!is_video_extension("webm-not-supported.webm"));
    }

    #[test]
    fn build_media_dimensions_returns_none_when_no_media() {
        let dir = tempdir().unwrap();
        let result = dimensions_json(dir.path(), "note", None, "just plain text");
        assert!(result.is_none());
    }

    #[test]
    fn build_media_dimensions_returns_none_when_files_missing() {
        let dir = tempdir().unwrap();
        let result = dimensions_json(
            dir.path(),
            "note",
            Some("missing.jpg"),
            "![](also_missing.png)",
        );
        assert!(result.is_none());
    }

    #[test]
    fn build_media_dimensions_reads_real_image_file() {
        let dir = tempdir().unwrap();
        // Create a minimal 2×3 PNG
        let img = image::RgbImage::from_fn(2, 3, |_, _| image::Rgb([0, 0, 0]));
        let path = dir.path().join("tiny.png");
        img.save(&path).unwrap();

        let result = dimensions_json(dir.path(), "note", None, "![](tiny.png)");
        let json = result.expect("should return JSON for existing image");
        assert!(json.contains("\"tiny.png\""));
        assert!(json.contains("[2,3]"));
    }

    /// A JPEG's size comes from its frame header, sides past 16 384 included:
    /// the JPEG reader read directly stops there unless told otherwise
    /// (SPEC_THUMBNAILS.md, П11).
    #[test]
    fn the_size_of_a_jpeg_comes_from_its_header() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("wide.jpg");
        fs::write(&path, crate::storage::thumbnails::jpeg_claiming(18146, 12356)).unwrap();

        assert_eq!(extract_image_dimensions(&path), Some((18146, 12356)));
    }

    #[test]
    fn build_media_dimensions_includes_primary_media_and_body() {
        let dir = tempdir().unwrap();
        let img_a = image::RgbImage::from_fn(10, 20, |_, _| image::Rgb([0, 0, 0]));
        img_a.save(dir.path().join("primary.png")).unwrap();
        let img_b = image::RgbImage::from_fn(30, 40, |_, _| image::Rgb([0, 0, 0]));
        img_b.save(dir.path().join("secondary.png")).unwrap();

        let json = dimensions_json(
            dir.path(),
            "note",
            Some("primary.png"),
            "![](secondary.png)",
        )
        .unwrap();

        assert!(json.contains("\"primary.png\""));
        assert!(json.contains("[10,20]"));
        assert!(json.contains("\"secondary.png\""));
        assert!(json.contains("[30,40]"));
    }

    #[test]
    fn build_media_dimensions_skips_unparseable_video() {
        // A file with a video extension but bogus contents should not panic;
        // extraction fails gracefully and the entry is skipped.
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("broken.mp4"), b"not really mp4").unwrap();
        let result = dimensions_json(dir.path(), "note", None, "![](broken.mp4)");
        assert!(result.is_none());
    }

    #[test]
    fn build_media_dimensions_skips_non_media_extensions() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("doc.txt"), b"hello").unwrap();
        let result = dimensions_json(dir.path(), "note", None, "![](doc.txt)");
        assert!(result.is_none());
    }

    #[test]
    fn build_media_dimensions_deduplicates_primary_and_body() {
        let dir = tempdir().unwrap();
        let img = image::RgbImage::from_fn(5, 7, |_, _| image::Rgb([0, 0, 0]));
        img.save(dir.path().join("same.png")).unwrap();

        let json =
            dimensions_json(dir.path(), "note", Some("same.png"), "![](same.png)")
                .unwrap();

        // Only one key in the JSON object.
        let occurrences = json.matches("\"same.png\"").count();
        assert_eq!(occurrences, 1);
    }
}
