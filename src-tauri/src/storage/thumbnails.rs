// Thumbnails: image resize and caching.
//
// Generates thumbnail previews for element images.
// Max side = 640px (2x for Retina), saves as JPEG (quality 85).
// Does not upscale images smaller than max_size.
//
// Contract: SPEC_STORAGE.md#storage/thumbnails

use ab_glyph::{FontArc, PxScale};
use anyhow::{Context, Result};
use image::{DynamicImage, GenericImageView, RgbImage, Rgba, RgbaImage};
use imageproc::drawing::draw_text_mut;
use mine_core::domain::media_type::{sniff_image_type, ImageType, IMAGE_HEAD_LEN};
use std::io::Write as _;
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};

use crate::domain::element::{derive_title_fields, strip_first_markdown_h1, ElementFile};
use crate::domain::vault::{ThumbLevel, VaultLayout};
use crate::storage::media_dimensions::PreviewDimensions;
use crate::storage::preview_plan::{
    self, media_ext_lower, PreviewMediaKind, ResolvedPreviewMedia, MICRO_PREVIEW_IMAGE_LIMIT,
};
pub use crate::storage::preview_plan::{is_image_ext, is_video_ext};
use crate::storage::primary_media::{self, primary_media, PrimaryMediaOrigin};
use crate::storage::{files, media_refs};

/// Default max side for thumbnails: 640px covers masonry columns up to
/// ~320px CSS at 2x Retina. Real columns run 220-304+ CSS px, and portrait
/// content cropped to the element aspect needs headroom above a flat 2x, so the
/// earlier 480px (a strict "240px column × 2x") upscaled in narrow windows.
pub const DEFAULT_MAX_SIZE: u32 = 640;
const JPEG_QUALITY: u8 = 85;

/// Write a thumbnail to `dest` atomically: encode into a per-process,
/// per-call temp file in the same directory, then rename onto the final
/// path. Same-directory rename is atomic on every filesystem we target
/// (APFS, HFS+, iCloud's overlay), so concurrent readers never observe
/// a partial file and concurrent writers cannot leave a half-encoded
/// JPEG/PNG behind if both call sites race to regenerate the same slug.
///
/// Used by every path that produces a file of the preview cache: the
/// generators here (single-image, text, video) and, through
/// [`write_preview_bytes`], the pictures the browser decodes and the tile
/// copied from a primary preview.
///
/// The file is handed to the system ([`flush_to_system`]), not waited onto
/// the disk, and its folder is not flushed (SPEC_THUMBNAILS.md, П10): the
/// cache is rebuilt from the space, and a preview a power loss cut short is
/// no preview ([`preview_origin`]) and is built again.
fn write_thumb_atomically<F>(dest: &Path, write_fn: F) -> Result<()>
where
    F: FnOnce(&mut std::io::BufWriter<std::fs::File>) -> Result<()>,
{
    let _write = crate::storage::source_mutation::begin_write()?;
    use std::sync::atomic::{AtomicU64, Ordering};
    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("failed to create directory: {}", parent.display()))?;
    }

    let file_name = dest.file_name().and_then(|n| n.to_str()).unwrap_or("thumb");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp = dest.with_file_name(format!(
        "{file_name}.tmp.{}.{}.{}",
        std::process::id(),
        nonce,
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));

    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .with_context(|| format!("failed to create temp thumb: {}", tmp.display()))?;
    let mut writer = std::io::BufWriter::new(file);

    let write_result = write_fn(&mut writer);
    if let Err(err) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }

    let file = writer.into_inner().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        anyhow::anyhow!(
            "failed to flush temp thumb {}: {}",
            tmp.display(),
            e.error()
        )
    })?;
    if let Err(err) = flush_to_system(&file) {
        let _ = std::fs::remove_file(&tmp);
        return Err(anyhow::Error::from(err)
            .context(format!("failed to fsync temp thumb {}", tmp.display())));
    }
    drop(file);

    if let Err(error) = std::fs::rename(&tmp, dest).with_context(|| {
        format!(
            "failed to rename temp thumb {} -> {}",
            tmp.display(),
            dest.display()
        )
    }) {
        let _ = std::fs::remove_file(&tmp);
        return Err(error);
    }
    Ok(())
}

/// Hand the bytes of a cache file to the system: `fsync(2)`. On macOS
/// `File::sync_all` and `File::sync_data` are both `F_FULLFSYNC`, the wait
/// for the disk itself, about 8 ms a file against 0,15 ms here; three files a
/// element made the first preview pass of a space wait for the disk 26 ms of
/// every 34 (AUDIT_PERFORMANCE.md, Б5). The notes and media of the space keep
/// the full flush (`files::write_atomically`): they are the person's data.
#[cfg(unix)]
fn flush_to_system(file: &std::fs::File) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: `file` owns an open descriptor for the whole call, and `fsync`
    // reads nothing but the descriptor.
    if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(unix))]
fn flush_to_system(file: &std::fs::File) -> std::io::Result<()> {
    file.sync_data()
}

/// Write the finished bytes of a preview to `dest`, as every file of the
/// preview cache is written ([`write_thumb_atomically`]): a picture the
/// browser decoded, or a tile copied from a primary preview.
pub fn write_preview_bytes(dest: &Path, bytes: &[u8]) -> Result<()> {
    write_thumb_atomically(dest, |writer| {
        writer
            .write_all(bytes)
            .with_context(|| format!("failed to write preview: {}", dest.display()))
    })
}

// ─── Freshness check ────────────────────────────────────────────────────────

/// Actual thumb file state on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbDiskState {
    Missing,
    Jpeg,
    Png,
    Invalid,
}

/// What thumb file format an element is expected to have on disk. Used
/// by `is_thumb_fresh` to detect stale thumbs that were written by
/// an older version of the pipeline in a format the current code
/// wouldn't produce (e.g. pure-text articles that have a JPEG thumb
/// from pre-PNG-switch days).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExpectedThumb {
    /// Rust can definitively produce a JPEG from the element's media
    /// (source is sniffed JPEG/PNG/GIF, or a video frame from AVFoundation).
    /// Only a JPEG thumb is considered fresh.
    OnlyJpeg,
    /// Element has no usable media — only a text placeholder PNG makes
    /// sense. Only a PNG thumb is considered fresh.
    OnlyPng,
    /// Element has media the WebView can decode but Rust can't
    /// (HEIC / VP8X WebP / AVIF / HEVC video). Phase 1 writes PNG
    /// placeholder, Phase 2 may overwrite with JPEG. Both valid.
    Either,
}

/// Classify what thumb format is expected for `element`. Mirrors the
/// cascade logic in `generate_for_element` but returns the CLASSIFICATION
/// of the final result rather than producing a thumb.
pub fn expected_thumb(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> ExpectedThumb {
    // 1. Element has a primary media file: its `file` property or the only
    //    embed of its text (SPEC_NOTE_BODY_CONTENT.md, МТ2.1). The note names
    //    it — the source of truth per Markdown File First principle. Do not
    //    construct from slug.
    if let Some((primary, media_path)) = primary_media::resolve_of(resolver, element) {
        let ext = ext_lower(&primary.reference);
        if let Some(media_path) = media_path {
            if is_image_ext(&ext) {
                if is_rust_decodable(&media_path) {
                    return ExpectedThumb::OnlyJpeg;
                }
                // Non-decodable image (HEIC/WebP/AVIF) — Phase 2 may upgrade
                return ExpectedThumb::Either;
            }
            if is_video_ext(&ext) {
                // Video: Rust may or may not handle it. Accept either.
                return ExpectedThumb::Either;
            }
        }
    }

    // 2. Frontmatter thumbnail field (OG image for link, video poster).
    if let Some(thumb_file) = element.frontmatter.thumbnail.as_ref()
        .filter(|_| !preview_plan::body_precedes_source_poster(element)) {
        let ext = ext_lower(thumb_file);
        if is_image_ext(&ext) {
            if let Some(media_path) = resolve_element_media_path(element, resolver, thumb_file) {
                if is_rust_decodable(&media_path) {
                    return ExpectedThumb::OnlyJpeg;
                }
                return ExpectedThumb::Either;
            }
        }
    }

    // 3. Article body: first embedded media in markdown order. If the
    //    article starts with a video and later includes images, the feed
    //    poster must still be derived from the video source.
    if preview_plan::previews_from_body_media(element) {
        if let Some(media) = preview_plan::find_first_existing_article_media(element, resolver) {
            if media.kind == PreviewMediaKind::Video {
                return ExpectedThumb::Either;
            }
            debug_assert!(media.path.exists());
        }

        let article_images = preview_plan::collect_article_preview_images(
            element,
            resolver,
            MICRO_PREVIEW_IMAGE_LIMIT,
            is_rust_decodable,
        );
        if !article_images.is_empty() {
            return ExpectedThumb::OnlyJpeg;
        }
        // 4. Article body: first video.
        if preview_plan::find_first_existing_body_media(element, resolver, is_video_ext).is_some() {
            // Video: Rust may succeed or fall through. Accept either.
            return ExpectedThumb::Either;
        }
    }

    // 5. No usable media — text placeholder PNG is the only valid state.
    ExpectedThumb::OnlyPng
}

/// Resolve the media dependencies that actually feed the current preview
/// cascade. Mirrors the precedence in `generate_for_element` / `expected_thumb`
/// so freshness only depends on files that the current thumbnail would use.
fn preview_dependency_paths(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> Vec<std::path::PathBuf> {
    if let Some((_, Some(media_path))) = primary_media::resolve_of(resolver, element) {
        return vec![media_path];
    }

    if let Some(thumb_file) = element.frontmatter.thumbnail.as_ref()
        .filter(|_| !preview_plan::body_precedes_source_poster(element)) {
        if let Some(media_path) = resolve_element_media_path(element, resolver, thumb_file) {
            return vec![media_path];
        }
    }

    if preview_plan::previews_from_body_media(element) {
        if let Some(media) = preview_plan::find_first_existing_article_media(element, resolver) {
            if media.kind == PreviewMediaKind::Video {
                return vec![media.path];
            }
        }

        let article_images = preview_plan::collect_article_preview_images(
            element,
            resolver,
            MICRO_PREVIEW_IMAGE_LIMIT,
            is_rust_decodable,
        );
        if let Some(media_path) = article_images.into_iter().next() {
            return vec![media_path];
        }
        if let Some((_first_video, media_path)) =
            preview_plan::find_first_existing_body_media(element, resolver, is_video_ext)
        {
            return vec![media_path];
        }
    }

    Vec::new()
}

/// True when `generate_for_element` could produce something for this element: it
/// has a media file, a poster, a title, or non-empty body to bake into a text
/// thumb. An element with none of these (an empty `.md`) produces no thumb at
/// all, so there is nothing to draw, ever.
pub fn element_has_renderable_source(element: &ElementFile) -> bool {
    primary_media(element).is_some()
        || element.frontmatter.thumbnail.is_some()
        || element.frontmatter.title.is_some()
        || !element.body.trim().is_empty()
}

/// Returns `true` if the thumbnail at `thumb_path` is still usable for
/// `element`. False means the thumb must be regenerated.
///
/// Freshness checks, in order:
/// 1. File exists on disk.
/// 2. Thumb mtime is not older than source .md mtime.
/// 3. Thumb mtime is not older than the media dependency that currently
///    drives the preview cascade.
/// 3. Magic bytes match a recognized image format (JPEG or PNG).
/// 4. The on-disk format matches what the current pipeline would
///    produce for this element. Catches legacy thumbs written by earlier
///    code — e.g. JPEG text placeholders from before the switch to PNG
///    — so they auto-regenerate on the next full_scan without any
///    manual migration step.
///
/// The thumb's PIXEL SIZE is deliberately NOT a freshness signal, so a
/// `DEFAULT_MAX_SIZE` increase (480 → 640) is applied forward-only: a legacy
/// thumb smaller than the current cap stays fresh until its source `.md` or a
/// preview dependency changes, at which point mtime drift regenerates it at
/// the new size. Deciding size-staleness correctly would require reading the
/// SOURCE image's dimensions (the thumb is not upscaled, so its expected
/// longest side is `min(DEFAULT_MAX_SIZE, source_longest_side)`), but this
/// function is a stat-only hot path — it runs on every window-focus sweep and
/// is budgeted at ~50 ms for a 5000-element vault (see `thumb_sweep`). Opening
/// and header-reading every source image here would blow that budget and
/// re-introduce the multi-second focus stall the sweep was built to avoid, and
/// a thumb-only size heuristic cannot distinguish a legitimately small thumb
/// from an old-cap one without thrashing sources whose longest side is exactly
/// the old cap. A version bump is likewise avoided: it would force-regenerate
/// every thumb in one storm. Forward-only trades an eventual size upgrade for a
/// cheap, storm-free sweep.
///
/// One-off check: a sweep over many elements uses
/// [`is_thumb_fresh_with_resolver`] with one resolver for all of them.
pub fn is_thumb_fresh(
    thumb_path: &Path,
    source_path: &Path,
    element: &ElementFile,
    vault: &VaultLayout,
) -> bool {
    is_thumb_fresh_with_resolver(
        thumb_path,
        source_path,
        element,
        &mut media_refs::MediaResolver::new(vault),
    )
}

/// [`is_thumb_fresh`] resolving the element's media through `resolver`, so a
/// sweep over every element walks the vault once rather than once per element.
pub fn is_thumb_fresh_with_resolver(
    thumb_path: &Path,
    source_path: &Path,
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> bool {
    // An element with no renderable source can never produce a thumb, so treat it
    // as fresh — otherwise the sweep loops forever on it: thumb missing →
    // regenerate → ThumbSource::None → still missing → regenerate → … An empty
    // `.md` file is the canonical trigger for this.
    if !element_has_renderable_source(element) {
        return true;
    }
    let Ok(thumb_meta) = std::fs::metadata(thumb_path) else {
        log::debug!("is_thumb_fresh({}): thumb missing", element.slug);
        return false;
    };
    let Ok(source_meta) = std::fs::metadata(source_path) else {
        log::debug!("is_thumb_fresh({}): source missing", element.slug);
        return false;
    };
    let Ok(thumb_mtime) = thumb_meta.modified() else {
        return false;
    };
    let Ok(source_mtime) = source_meta.modified() else {
        return false;
    };
    if thumb_mtime < source_mtime {
        log::debug!(
            "is_thumb_fresh({}): thumb older than source .md",
            element.slug
        );
        return false;
    }
    // Which file the thumbnail depends on is found by reading the head of
    // each candidate picture; a candidate in iCloud would be brought down
    // for it, on every sweep, and a refused read would name another
    // candidate each time. With media of the element in iCloud the thumbnail
    // there is kept as it is (SPEC_CLOUD_STORAGE.md, Х5): iCloud keeps a
    // file's size and time when it takes the contents, and a file that did
    // change is the preview pass's, which sees it in the note's source stamp.
    let dependencies = if preview_plan::first_preview_source_in_cloud(element, resolver).is_some() {
        Vec::new()
    } else {
        preview_dependency_paths(element, resolver)
    };
    for dependency in dependencies {
        let Ok(dep_meta) = std::fs::metadata(&dependency) else {
            log::debug!(
                "is_thumb_fresh({}): dependency missing: {}",
                element.slug,
                dependency.display()
            );
            return false;
        };
        let Ok(dep_mtime) = dep_meta.modified() else {
            return false;
        };
        if thumb_mtime < dep_mtime {
            log::debug!(
                "is_thumb_fresh({}): thumb older than dep {}",
                element.slug,
                dependency.display()
            );
            return false;
        }
    }

    // Accept any thumb with valid magic bytes as fresh.
    //
    // The earlier, stricter rule compared `expected_thumb` (what the
    // cascade would pick based on *currently visible* dependencies)
    // against `thumb_disk_state` (the format actually written). On a
    // vault stored in iCloud Drive those two readings can disagree
    // purely because of placeholder materialization timing:
    // `collect_article_preview_images` needs `exists()` +
    // `is_rust_decodable()` to both succeed, and iCloud flips that
    // state back and forth as it offloads cold files and rehydrates
    // them on access. An element whose inline images are offloaded when
    // the sweep checks freshness, then rehydrated a millisecond later
    // when `generate_for_element` runs, produces a JPEG that
    // the next sweep reads back as "format mismatch" — a thrash loop
    // that touches the same slug every focus event without delivering
    // a different thumb.
    //
    // Mtime-based staleness (source or dependency newer than the
    // cached thumb) is still enforced above — that is the real signal
    // that the preview is out of date. The format equality check was
    // only meant to catch legacy JPEG text-placeholders written before
    // the PNG migration, and those are already covered by mtime drift
    // the first time `generate_for_element` rewrites them.
    match thumb_disk_state(thumb_path) {
        ThumbDiskState::Jpeg | ThumbDiskState::Png => true,
        ThumbDiskState::Missing | ThumbDiskState::Invalid => false,
    }
}

/// Classify the actual thumb content on disk. A thumb cut short is invalid
/// (SPEC_THUMBNAILS.md, П10): the sweep makes it again.
pub fn thumb_disk_state(thumb_path: &Path) -> ThumbDiskState {
    if !thumb_path.exists() {
        return ThumbDiskState::Missing;
    }
    let whole = read_preview_ends(thumb_path)
        .ok()
        .and_then(|(head, end)| whole_preview_type(&head, &end));
    match whole {
        Some(ImageType::Jpeg) => ThumbDiskState::Jpeg,
        Some(ImageType::Png) => ThumbDiskState::Png,
        _ => ThumbDiskState::Invalid,
    }
}

// ─── Wholeness ──────────────────────────────────────────────────────────────

/// How a whole JPEG ends: its end-of-image marker.
const JPEG_END: &[u8] = &[0xFF, 0xD9];

/// How a whole PNG ends: its `IEND` chunk, an empty chunk with its checksum.
const PNG_END: &[u8] = &[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xAE, 0x42, 0x60, 0x82];

/// The format of a preview that is all there (SPEC_THUMBNAILS.md, П10): `head`
/// starts as a JPEG or a PNG does and `end`, the last bytes of the file, ends
/// as that format ends. `None` for a file a power loss emptied or cut short:
/// files of the preview cache are not waited onto the disk
/// ([`write_thumb_atomically`]).
fn whole_preview_type(head: &[u8], end: &[u8]) -> Option<ImageType> {
    match sniff_image_type(head)? {
        ImageType::Jpeg if end.ends_with(JPEG_END) => Some(ImageType::Jpeg),
        ImageType::Png if end.ends_with(PNG_END) => Some(ImageType::Png),
        _ => None,
    }
}

/// The first `IMAGE_HEAD_LEN` bytes of a preview file and its last
/// `PNG_END.len()` bytes, each shorter when the file is: what
/// [`whole_preview_type`] and the placeholder record are read from.
fn read_preview_ends(path: &Path) -> std::io::Result<(Vec<u8>, Vec<u8>)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let mut head = Vec::with_capacity(IMAGE_HEAD_LEN);
    (&mut file)
        .take(IMAGE_HEAD_LEN as u64)
        .read_to_end(&mut head)?;
    let length = file.seek(SeekFrom::End(0))?;
    file.seek(SeekFrom::Start(length.saturating_sub(PNG_END.len() as u64)))?;
    let mut end = Vec::with_capacity(PNG_END.len());
    file.read_to_end(&mut end)?;
    Ok((head, end))
}

// ─── Provenance ─────────────────────────────────────────────────────────────

/// What a derived preview on disk is (SPEC_THUMBNAILS.md, rule П7).
///
/// A preview is either a picture of the element's media (decoded by Rust, or by
/// the browser when Rust cannot read the format) or the text placeholder that
/// stands in until such a picture exists. Both may be PNG (rule П6), so the
/// format cannot tell them apart, and neither can the source: an AVIF with
/// transparency is undecodable here yet its browser picture is finished. The
/// placeholder therefore records what it is inside its own file, and that
/// record is the only thing "is this preview done" asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewOrigin {
    /// Decoded from the element's media, by Rust or by the browser.
    Picture,
    /// Baked from the element's text by [`generate_text_thumbnail`].
    TextPlaceholder,
}

/// The record a text placeholder carries: a PNG `tEXt` chunk, keyword `Mine`.
const PLACEHOLDER_RECORD: &[u8] = b"Mine\0text-placeholder";

/// Where the record sits: the first chunk after the signature (8 bytes) and the
/// header chunk, whose data is always 13 bytes (4 + 4 + 13 + 4).
const PLACEHOLDER_RECORD_OFFSET: usize = 33;

/// The provenance of the preview at `path`; `None` when there is no preview
/// there: the file is missing, unreadable, neither JPEG nor PNG, or cut short
/// (П10).
pub fn preview_origin(path: &Path) -> Option<PreviewOrigin> {
    let (head, end) = read_preview_ends(path).ok()?;
    origin_of(&head, &end)
}

/// [`preview_origin`] for all the bytes of a preview.
pub fn preview_origin_of(bytes: &[u8]) -> Option<PreviewOrigin> {
    origin_of(bytes, bytes)
}

fn origin_of(head: &[u8], end: &[u8]) -> Option<PreviewOrigin> {
    match whole_preview_type(head, end)? {
        ImageType::Png if carries_placeholder_record(head) => Some(PreviewOrigin::TextPlaceholder),
        _ => Some(PreviewOrigin::Picture),
    }
}

/// How far the preview at a path is from done (SPEC_THUMBNAILS.md, П7, П8).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewReadiness {
    /// Nothing to draw: the file is missing, unreadable, neither JPEG nor PNG,
    /// or cut short (П10).
    Absent,
    /// The text placeholder, waiting for a picture of the element's media.
    Placeholder,
    /// A picture an earlier generator version wrote. It is drawn until its
    /// rebuild replaces it, and it is never done: a placeholder written before
    /// the placeholder record existed reads as a picture too.
    Outdated,
    /// A picture the current generator wrote.
    Finished,
}

/// Where the preview at `path` stands, against the generator `epoch`.
pub fn preview_readiness(path: &Path, epoch: GeneratorEpoch) -> PreviewReadiness {
    match preview_origin(path) {
        None => PreviewReadiness::Absent,
        Some(PreviewOrigin::TextPlaceholder) => PreviewReadiness::Placeholder,
        Some(PreviewOrigin::Picture) if epoch.wrote(path) => PreviewReadiness::Finished,
        Some(PreviewOrigin::Picture) => PreviewReadiness::Outdated,
    }
}

/// Whether the preview at `path` is a finished picture: the one readiness
/// question for a derived preview, whatever its format and whatever decoded it.
/// A picture an earlier generator wrote is not finished (П8).
pub fn is_finished_picture(path: &Path, epoch: GeneratorEpoch) -> bool {
    preview_readiness(path, epoch) == PreviewReadiness::Finished
}

/// Whether an outdated preview of `source` waits for the browser rather than
/// for Rust (П8): a video frame, or a picture Rust cannot decode. The browser
/// queue and every Rust rebuild ask this one question, so a preview is rebuilt
/// by exactly one of them.
pub fn browser_rebuilds(source: &Path, kind: PreviewMediaKind) -> bool {
    kind == PreviewMediaKind::Video || !is_rust_decodable(source)
}

/// Whether the browser may be asked to decode `source` at all. A picture over
/// a decode limit never is where the system decoder builds it
/// ([`SYSTEM_DECODER`]): WebKit decodes a picture whole, a gigabyte for one of
/// 259 Mp (SPEC_THUMBNAILS.md, П11), and it decodes through the same ImageIO,
/// so a picture ImageIO could not reduce the browser could not read either.
pub fn browser_may_decode(source: &Path, kind: PreviewMediaKind) -> bool {
    kind == PreviewMediaKind::Video || !SYSTEM_DECODER || decode_limit_breach(source).is_none()
}

/// Whether the preview at `preview` waits for the browser to decode `source`:
/// there is no picture yet, or there is an outdated one the browser rebuilds.
/// Never for a source the browser may not decode ([`browser_may_decode`]).
pub fn waits_for_browser(
    preview: &Path,
    epoch: GeneratorEpoch,
    source: &Path,
    kind: PreviewMediaKind,
) -> bool {
    match preview_readiness(preview, epoch) {
        PreviewReadiness::Finished => false,
        PreviewReadiness::Absent | PreviewReadiness::Placeholder => {
            browser_may_decode(source, kind)
        }
        PreviewReadiness::Outdated => browser_rebuilds(source, kind),
    }
}

// ─── Generator version ──────────────────────────────────────────────────────

/// Version of the preview generator (SPEC_THUMBNAILS.md, П8). Bump it when the
/// pipeline changes in a way that previews written before have to be built
/// again (e.g. text placeholders switched from JPEG to PNG, or a new font).
/// A bump deletes nothing: every preview written before it is outdated, stays
/// on screen, and is replaced by its rebuild.
///
/// 8: a text placeholder records that it is one (П7), and readiness asks that
/// record alone. A placeholder written before carries no record and would read
/// as a finished picture, and the previews that failed because the browser's
/// PNG picture was refused have to be built again.
pub const GENERATOR_VERSION: &str = "8";

/// The file in the preview cache recording the generator version and the
/// moment it took over: `<version>\n<nanoseconds since the Unix epoch>\n`, or
/// `<version>\n` alone when everything in the cache is current.
const GENERATOR_MARKER: &str = ".format-version";

/// Which previews of a cache the current generator wrote (П8).
///
/// Written by: a preview file's modification time, compared with the moment
/// the version took over. The time lives in the file and changes with its
/// bytes in the same atomic rename, so the answer needs neither SQLite nor a
/// record inside each format, and the browser's pictures carry it as well as
/// Rust's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GeneratorEpoch {
    /// Every preview. There is no marker (a first cache: whatever is in it
    /// was written by this build's clipper), or the marker names the current
    /// version without a moment (the version-8 migration cleared the cache
    /// and wrote the version alone, so everything in it was written since).
    AllCurrent,
    /// Previews written at or after this moment.
    Since(SystemTime),
    /// None. The marker names another version: the cache has not been
    /// adopted by this generator yet.
    NoneCurrent,
}

/// The moments this process adopted the current generator for caches whose
/// marker it could not write, by preview folder (SPEC_DEEP_AUDIT.md, Е5.15).
static UNRECORDED_ADOPTIONS: std::sync::Mutex<Option<std::collections::HashMap<std::path::PathBuf, SystemTime>>> =
    std::sync::Mutex::new(None);

fn unrecorded_adoption(thumbs_dir: &Path) -> Option<SystemTime> {
    UNRECORDED_ADOPTIONS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()?
        .get(thumbs_dir)
        .copied()
}

fn remember_unrecorded_adoption(thumbs_dir: &Path, moment: Option<SystemTime>) {
    let mut adoptions = UNRECORDED_ADOPTIONS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let adoptions = adoptions.get_or_insert_with(std::collections::HashMap::new);
    match moment {
        Some(moment) => {
            adoptions.insert(thumbs_dir.to_path_buf(), moment);
        }
        None => {
            adoptions.remove(thumbs_dir);
        }
    }
}

impl GeneratorEpoch {
    /// The epoch recorded in `vault`'s preview cache. A version this process
    /// adopted without being able to record it holds here from the moment it
    /// did (`adopt_generator_version`), so the previews it rebuilt count as
    /// current and are not rebuilt again on every pass.
    pub fn read(vault: &VaultLayout) -> Self {
        let recorded = match std::fs::read_to_string(vault.thumbs_dir().join(GENERATOR_MARKER)) {
            Ok(marker) => Self::parse(&marker),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Self::AllCurrent,
            Err(error) => {
                // An unreadable marker must not start a rebuild of everything.
                log::warn!("failed to read the preview generator version: {error}");
                Self::AllCurrent
            }
        };
        match (recorded, unrecorded_adoption(&vault.thumbs_dir())) {
            (Self::NoneCurrent, Some(moment)) => Self::Since(moment),
            (Self::Since(since), Some(moment)) if since > SystemTime::now() => Self::Since(moment),
            (recorded, _) => recorded,
        }
    }

    fn parse(marker: &str) -> Self {
        let mut lines = marker.lines().map(str::trim);
        if lines.next() != Some(GENERATOR_VERSION) {
            return Self::NoneCurrent;
        }
        match lines.next().filter(|line| !line.is_empty()) {
            None => Self::AllCurrent,
            Some(nanos) => nanos.parse::<u64>().map_or(Self::NoneCurrent, |nanos| {
                Self::Since(SystemTime::UNIX_EPOCH + Duration::from_nanos(nanos))
            }),
        }
    }

    /// Whether the current generator wrote the file at `path`.
    pub fn wrote(self, path: &Path) -> bool {
        match self {
            Self::AllCurrent => true,
            Self::NoneCurrent => false,
            Self::Since(since) => std::fs::metadata(path)
                .and_then(|metadata| metadata.modified())
                .is_ok_and(|modified| modified >= since),
        }
    }
}

/// Make the current generator version the one `vault`'s preview cache records.
///
/// On a version change the cache keeps every file: the previews already there
/// become outdated from this moment and are rebuilt in the background, each
/// replaced only by its finished successor (П8). Returns whether the marker
/// was written: `Ok(true)` for a first cache, a version change, or a moment
/// ahead of the clock (a clock set back would otherwise leave every new
/// preview outdated); `Ok(false)` when there was nothing to adopt.
///
/// A marker that cannot be written is an error, not an adoption: until
/// 13.10.2026 the function answered true, the cache kept the old version, and
/// every preview, the rebuilt ones too, stayed outdated, so every pass rebuilt
/// them all (SPEC_DEEP_AUDIT.md, Е5.15). The version change still holds in
/// this process from this moment (`GeneratorEpoch::read`): the previews are
/// rebuilt once, and the next opening tries to record it again.
pub fn adopt_generator_version(vault: &VaultLayout) -> anyhow::Result<bool> {
    let marker = vault.thumbs_dir().join(GENERATOR_MARKER);
    let now = SystemTime::now();
    let (record, changes_version) = if marker.exists() {
        match GeneratorEpoch::read(vault) {
            GeneratorEpoch::AllCurrent => return Ok(false),
            GeneratorEpoch::Since(since) if since <= now => return Ok(false),
            GeneratorEpoch::Since(_) | GeneratorEpoch::NoneCurrent => {}
        }
        let nanos = now
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |elapsed| u64::try_from(elapsed.as_nanos()).unwrap_or(u64::MAX));
        log::info!("preview generator {GENERATOR_VERSION} adopts the cache; earlier previews are outdated");
        (format!("{GENERATOR_VERSION}\n{nanos}\n"), true)
    } else {
        // A first cache: everything in it is current, as without a marker.
        (format!("{GENERATOR_VERSION}\n"), false)
    };
    match files::write_atomically(&marker, record.as_bytes()) {
        Ok(()) => {
            remember_unrecorded_adoption(&vault.thumbs_dir(), None);
            Ok(true)
        }
        Err(error) => {
            if changes_version {
                remember_unrecorded_adoption(&vault.thumbs_dir(), Some(now));
            }
            Err(error.context(format!(
                "record the preview generator version in {}",
                marker.display()
            )))
        }
    }
}

fn carries_placeholder_record(png: &[u8]) -> bool {
    let start = PLACEHOLDER_RECORD_OFFSET;
    let Some(length) = png.get(start..start + 4) else {
        return false;
    };
    usize::try_from(u32::from_be_bytes([length[0], length[1], length[2], length[3]]))
        .is_ok_and(|length| length == PLACEHOLDER_RECORD.len())
        && png.get(start + 4..start + 8) == Some(b"tEXt".as_slice())
        && png.get(start + 8..start + 8 + PLACEHOLDER_RECORD.len()) == Some(PLACEHOLDER_RECORD)
}

/// Put the placeholder record right after the header chunk of an encoded PNG.
fn with_placeholder_record(png: Vec<u8>) -> Result<Vec<u8>> {
    anyhow::ensure!(
        png.get(12..16) == Some(b"IHDR".as_slice()) && png.len() > PLACEHOLDER_RECORD_OFFSET,
        "encoded text thumbnail is not a PNG with a leading header chunk"
    );
    let length = u32::try_from(PLACEHOLDER_RECORD.len()).context("placeholder record length")?;
    let mut chunk = Vec::with_capacity(PLACEHOLDER_RECORD.len() + 12);
    chunk.extend_from_slice(&length.to_be_bytes());
    chunk.extend_from_slice(b"tEXt");
    chunk.extend_from_slice(PLACEHOLDER_RECORD);
    chunk.extend_from_slice(&png_crc(&chunk[4..]).to_be_bytes());
    let mut marked = png;
    marked.splice(PLACEHOLDER_RECORD_OFFSET..PLACEHOLDER_RECORD_OFFSET, chunk);
    Ok(marked)
}

/// The CRC-32 a PNG chunk carries over its type and data (ISO 3309, as the
/// PNG specification defines it).
fn png_crc(bytes: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

// ─── Decode limits ──────────────────────────────────────────────────────────

/// Memory one decode may take, in bytes (SPEC_THUMBNAILS.md, П11). The
/// budget `image` 0.25 itself defaults to, set explicitly ([`decode_limits`])
/// so the limits below do not hang on a default that may change.
const DECODE_ALLOC_LIMIT: u64 = 512 * 1024 * 1024;

/// The widest pixel among the formats Rust decodes ([`is_rust_decodable`]):
/// a 16-bit PNG with alpha, four channels of two bytes.
const WIDEST_DECODED_PIXEL_BYTES: u64 = 8;

/// Most pixels a picture Rust decodes may have: 8192 × 8192. Any picture
/// within it fits the decode budget whatever its pixel format, so a picture is
/// turned away by its header and never by a decoder halfway in (П11).
pub const MAX_DECODE_PIXELS: u64 = DECODE_ALLOC_LIMIT / WIDEST_DECODED_PIXEL_BYTES;

/// Largest picture file Rust decodes. `image`'s JPEG decoder reads the whole
/// file into memory before its header, so the file is part of the same
/// budget (П11).
pub const MAX_DECODE_FILE_BYTES: u64 = DECODE_ALLOC_LIMIT;

const _: () = assert!(MAX_DECODE_PIXELS == 8192 * 8192);

/// Whether Rust builds a preview of a picture over a decode limit through the
/// system decoder, ImageIO, without decoding the picture whole
/// (SPEC_THUMBNAILS.md, П11): on macOS, the only platform Mine ships for.
pub const SYSTEM_DECODER: bool = cfg!(target_os = "macos");

/// Why `image` does not decode a picture: it is over one of the limits read
/// before decoding (SPEC_THUMBNAILS.md, П11). On macOS the system decoder
/// builds its preview instead ([`SYSTEM_DECODER`]); elsewhere this is the
/// refusal.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DecodeLimitError {
    #[error("picture file is {bytes} bytes, over the {MAX_DECODE_FILE_BYTES}-byte decode limit: {path}")]
    FileTooLarge { path: std::path::PathBuf, bytes: u64 },
    #[error("picture is {width}×{height}, over the {MAX_DECODE_PIXELS}-pixel decode limit: {path}")]
    TooManyPixels {
        path: std::path::PathBuf,
        width: u32,
        height: u32,
    },
}

/// Whether the picture at `path` is over a decode limit, read from its file
/// size and its header, never by decoding it. A picture whose header gives no
/// size is not turned away here: its decoder refuses it within
/// [`decode_limits`].
pub fn decode_limit_breach(path: &Path) -> Option<DecodeLimitError> {
    let bytes = std::fs::metadata(path).ok()?.len();
    if bytes > MAX_DECODE_FILE_BYTES {
        return Some(DecodeLimitError::FileTooLarge {
            path: path.to_path_buf(),
            bytes,
        });
    }
    let (width, height) = crate::storage::media_dimensions::extract_image_dimensions(path)?;
    (u64::from(width) * u64::from(height) > MAX_DECODE_PIXELS).then(|| {
        DecodeLimitError::TooManyPixels {
            path: path.to_path_buf(),
            width,
            height,
        }
    })
}

/// The limits every decode of a space picture runs under: the decode budget
/// and nothing else, the pixel limit having been checked from the header.
fn decode_limits() -> image::Limits {
    let mut limits = image::Limits::no_limits();
    limits.max_alloc = Some(DECODE_ALLOC_LIMIT);
    limits
}

/// A PNG whose header claims `width × height` while it holds one pixel: a
/// picture of any size without the memory to make one.
#[cfg(test)]
pub(crate) fn png_claiming(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    image::RgbImage::from_pixel(1, 1, image::Rgb([200, 100, 50]))
        .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png)
        .expect("encode a one-pixel PNG");
    // The header chunk: its type at 12..16, width and height at 16..24, its
    // CRC over type and data at 29..33.
    bytes[16..20].copy_from_slice(&width.to_be_bytes());
    bytes[20..24].copy_from_slice(&height.to_be_bytes());
    let crc = png_crc(&bytes[12..29]);
    bytes[29..33].copy_from_slice(&crc.to_be_bytes());
    bytes
}

/// A JPEG whose frame header claims `width × height` while its scan is 16×8.
#[cfg(test)]
pub(crate) fn jpeg_claiming(width: u16, height: u16) -> Vec<u8> {
    let mut bytes = Vec::new();
    image::RgbImage::from_pixel(16, 8, image::Rgb([200, 100, 50]))
        .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Jpeg)
        .expect("encode a small JPEG");
    // The baseline frame header: marker FF C0, length, precision, then
    // height and width.
    let frame = bytes
        .windows(2)
        .position(|pair| pair == [0xFF, 0xC0])
        .expect("the encoder writes a baseline frame header");
    bytes[frame + 5..frame + 7].copy_from_slice(&height.to_be_bytes());
    bytes[frame + 7..frame + 9].copy_from_slice(&width.to_be_bytes());
    bytes
}

/// A real baseline JPEG of `width × height` mid grey, 4:2:0, a few
/// megabytes however many pixels it has: every 8 × 8 square of the scan is a
/// zero DC difference and an end marker, two-bit codes each, so the whole scan
/// is zero bytes.
/// Decoded whole, 16384 × 8192 takes 384 MiB as RGB and 512 MiB as RGBA.
#[cfg(test)]
pub(crate) fn grey_jpeg(width: u16, height: u16) -> Vec<u8> {
    fn segment(out: &mut Vec<u8>, marker: u8, payload: &[u8]) {
        out.extend_from_slice(&[0xFF, marker]);
        let length = u16::try_from(payload.len() + 2).expect("a short segment");
        out.extend_from_slice(&length.to_be_bytes());
        out.extend_from_slice(payload);
    }
    assert!(width.is_multiple_of(16) && height.is_multiple_of(16), "whole 16 × 16 units");
    let mut out = vec![0xFF, 0xD8];
    let mut quantization = vec![0];
    quantization.extend_from_slice(&[1; 64]);
    segment(&mut out, 0xDB, &quantization);
    let mut frame = vec![8];
    frame.extend_from_slice(&height.to_be_bytes());
    frame.extend_from_slice(&width.to_be_bytes());
    frame.extend_from_slice(&[3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0]);
    segment(&mut out, 0xC0, &frame);
    // Two codes of two bits: symbol 0 is `00` (a zero DC difference in the DC
    // table, the end marker in the AC table).
    let mut code_counts = vec![0, 2];
    code_counts.extend_from_slice(&[0; 14]);
    for class in [0x00, 0x10] {
        let mut table = vec![class];
        table.extend_from_slice(&code_counts);
        table.extend_from_slice(&[0, 1]);
        segment(&mut out, 0xC4, &table);
    }
    segment(&mut out, 0xDA, &[3, 1, 0, 2, 0, 3, 0, 0, 0x3F, 0]);
    // Six squares of four bits in each 16 × 16 unit.
    let units = usize::from(width / 16) * usize::from(height / 16);
    out.resize(out.len() + units * 3, 0);
    out.extend_from_slice(&[0xFF, 0xD9]);
    out
}

// ─── Public API ─────────────────────────────────────────────────────────────

/// A reader of the picture at `source`, a file of the space, with its format
/// guessed from its bytes and the decode budget set. Opened through the one
/// door of reads of space files (`cloud_files::open`): a picture whose contents
/// iCloud refuses to bring down fails here with that refusal in its error chain
/// (`cloud_files::is_refusal`).
fn open_source_image(source: &Path) -> Result<image::ImageReader<std::io::BufReader<std::fs::File>>> {
    let file = crate::storage::cloud_files::open(source)
        .with_context(|| format!("failed to open image: {}", source.display()))?;
    let mut reader = image::ImageReader::new(std::io::BufReader::new(file))
        .with_guessed_format()
        .with_context(|| format!("failed to read image header: {}", source.display()))?;
    reader.limits(decode_limits());
    Ok(reader)
}

/// Generate a thumbnail from a source image.
///
/// - Reads source image (JPEG, PNG, WebP, GIF)
/// - Reduces a picture over a decode limit through ImageIO, without decoding
///   it whole, on macOS; refuses it with [`DecodeLimitError`] before decoding
///   it elsewhere (SPEC_THUMBNAILS.md, rule П11)
/// - Resizes with aspect ratio preserved: max side = `max_size`
/// - If image is smaller than max_size, saves as-is (no upscaling)
/// - Saves as PNG when the source actually uses alpha, JPEG (quality 85)
///   otherwise (SPEC_THUMBNAILS.md, rule П6)
/// - Creates destination directories if needed
/// - Returns (width, height) of the result
pub fn generate_thumbnail(source: &Path, dest: &Path, max_size: u32) -> Result<PreviewDimensions> {
    // Guessed from the bytes, not from the extension. Text placeholders are
    // PNGs written as `<slug>.jpg`, and `image::open` picks its decoder by
    // extension — it handed those files to the JPEG decoder and failed, which
    // is why 38 elements had no levels and drew as dark squares.
    let resized = if let Some(breach) = decode_limit_breach(source) {
        reduce_beyond_decode_limits(source, max_size, breach)?
    } else {
        let img = open_source_image(source)?
            .decode()
            .with_context(|| format!("failed to decode image: {}", source.display()))?;

        let (w, h) = img.dimensions();

        if w <= max_size && h <= max_size {
            img
        } else {
            img.resize(max_size, max_size, image::imageops::FilterType::Lanczos3)
        }
    };

    let (rw, rh) = resized.dimensions();

    // The output codec is picked by content, like the decoder above it
    // (SPEC_THUMBNAILS.md, rule П6). A text placeholder is ink on a
    // transparent background and the surface underneath supplies the fill, so
    // a level that drops alpha is not a smaller copy of it — it is a black
    // square. `to_rgb8` collapses RGBA(0,0,0,0) into RGB(0,0,0), which is what
    // the sidebar and the graph were drawing.
    if has_transparency(&resized) {
        let rgba = resized.to_rgba8();
        write_thumb_atomically(dest, |writer| {
            let encoder = image::codecs::png::PngEncoder::new(writer);
            rgba.write_with_encoder(encoder)
                .with_context(|| format!("failed to encode thumbnail: {}", dest.display()))
        })?;
    } else {
        let rgb = resized.to_rgb8();
        write_thumb_atomically(dest, |writer| {
            let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(writer, JPEG_QUALITY);
            rgb.write_with_encoder(encoder)
                .with_context(|| format!("failed to encode thumbnail: {}", dest.display()))
        })?;
    }

    PreviewDimensions::new(rw, rh).with_context(|| {
        format!(
            "generated thumbnail has a zero dimension: {}",
            dest.display()
        )
    })
}

/// A picture over a decode limit reduced by the system decoder without being
/// decoded whole (SPEC_THUMBNAILS.md, П11). The file is opened through the one
/// door of reads of space files first, so a read iCloud refuses fails here as
/// it does for `image`.
#[cfg(target_os = "macos")]
fn reduce_beyond_decode_limits(
    source: &Path,
    max_size: u32,
    breach: DecodeLimitError,
) -> Result<DynamicImage> {
    drop(
        crate::storage::cloud_files::open(source)
            .with_context(|| format!("failed to open image: {}", source.display()))?,
    );
    crate::storage::system_picture::reduced_picture(source, max_size)
        .map(DynamicImage::ImageRgba8)
        .with_context(|| format!("failed to reduce image ({breach})"))
}

/// Without a system decoder a picture over a decode limit is refused before
/// any decoder opens (SPEC_THUMBNAILS.md, П11).
#[cfg(not(target_os = "macos"))]
fn reduce_beyond_decode_limits(
    _source: &Path,
    _max_size: u32,
    breach: DecodeLimitError,
) -> Result<DynamicImage> {
    Err(breach.into())
}

/// Whether the image actually uses its alpha channel.
///
/// Carrying an alpha channel is not the same as needing one: a PNG screenshot
/// arrives as RGBA with every pixel opaque, and routing those into the PNG
/// branch would inflate media levels for nothing. The channel check is the
/// cheap gate; the pixel scan only runs behind it, and at level sizes
/// (64 and 256 on the long side) it costs nothing.
fn has_transparency(img: &DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    img.to_rgba8().pixels().any(|p| p.0[3] < u8::MAX)
}

// ─── Text thumbnail ─────────────────────────────────────────────────────────

/// Embedded font for text thumbnails (Geist Regular, Latin + Cyrillic).
/// Parsed once via LazyLock — avoids re-parsing TTF tables on every call.
static FONT: LazyLock<FontArc> = LazyLock::new(|| {
    FontArc::try_from_slice(include_bytes!("../../assets/Geist-Regular.ttf"))
        .expect("embedded Geist font must be valid")
});

/// Thumbnail dimensions for text elements (square, 2x Retina at 240 CSS px).
const TEXT_THUMB_SIZE: u32 = 480;

/// Font size in pixels for text rendering.
const FONT_SIZE: f32 = 24.0;

/// Padding from edges in pixels.
const PADDING: u32 = 32;

/// Line height multiplier.
const LINE_HEIGHT: f32 = 1.6;

/// Background color: transparent (PNG with alpha for theme-adaptive rendering).
const BG_COLOR: Rgba<u8> = Rgba([0, 0, 0, 0]);

/// Text color (dark gray — inverted via CSS `dark:invert` in dark mode).
const TEXT_COLOR: Rgba<u8> = Rgba([80, 80, 80, 255]);

/// Title text color (darker).
const TITLE_COLOR: Rgba<u8> = Rgba([51, 51, 51, 255]);

/// Generate a text thumbnail: renders article title + first lines of body as an image.
///
/// - Creates a 480x480 PNG with **transparent background**
/// - Renders title in larger text, then body lines below
/// - Strips markdown formatting before rendering
/// - Saves as PNG carrying the placeholder record ([`PreviewOrigin`]); the
///   app asset protocol sniffs the content because the stable thumbnail path
///   is still `<slug>.jpg`
/// - Sidebar wraps in `bg-background` div + `dark:invert` for theme adaptation
pub fn generate_text_thumbnail(
    title: Option<&str>,
    body: &str,
    dest: &Path,
) -> Result<PreviewDimensions> {
    let font = &*FONT;

    let size = TEXT_THUMB_SIZE;
    let mut img = RgbaImage::from_pixel(size, size, BG_COLOR);

    let usable_width = size - PADDING * 2;
    let line_step = (FONT_SIZE * LINE_HEIGHT) as u32;
    let mut y = PADDING;

    // Draw title (larger font)
    if let Some(title) = title {
        let title_scale = PxScale::from(FONT_SIZE * 1.3);
        let title_clean = strip_markdown(title);
        let wrapped = wrap_text(&title_clean, font, title_scale, usable_width as f32);
        for line in wrapped.iter().take(2) {
            if y + line_step > size - PADDING {
                break;
            }
            draw_text_mut(
                &mut img,
                TITLE_COLOR,
                PADDING as i32,
                y as i32,
                title_scale,
                font,
                line,
            );
            y += (FONT_SIZE * 1.3 * LINE_HEIGHT) as u32;
        }
        y += line_step / 2;
    }

    // Draw body lines
    let body_scale = PxScale::from(FONT_SIZE);
    let clean_body = strip_markdown(body);
    let wrapped = wrap_text(&clean_body, font, body_scale, usable_width as f32);

    for line in &wrapped {
        if y + line_step > size - PADDING {
            break;
        }
        draw_text_mut(
            &mut img,
            TEXT_COLOR,
            PADDING as i32,
            y as i32,
            body_scale,
            font,
            line,
        );
        y += line_step;
    }

    // Save as PNG (transparent background, theme-adaptive via CSS). The file
    // may have a .jpg extension; the app asset protocol serves the MIME type
    // from the content, not the extension. The file records that it is a
    // placeholder: a transparent picture is PNG too (rule П6), and only this
    // record tells the two apart (rule П7).
    let mut png = Vec::new();
    img.write_with_encoder(image::codecs::png::PngEncoder::new(&mut png))
        .with_context(|| format!("failed to encode text thumbnail: {}", dest.display()))?;
    let png = with_placeholder_record(png)?;
    write_thumb_atomically(dest, |writer| {
        writer
            .write_all(&png)
            .with_context(|| format!("failed to write text thumbnail: {}", dest.display()))
    })?;

    PreviewDimensions::new(size, size)
        .with_context(|| format!("text thumbnail has a zero dimension: {}", dest.display()))
}

/// Generate a thumbnail from a frame of a video.
///
/// - Opens the file through [`crate::storage::cloud_files::open`], the one
///   door of reads of space files, so a read iCloud refuses fails here as it
///   does for a picture
/// - Takes the frame from the system decoder, turned as the video is shown
///   and reduced to `max_size` inside it (SPEC_THUMBNAILS.md, «Кадр видео
///   строит AVFoundation»)
/// - Saves it as JPEG: a frame has no transparency (П6)
pub fn generate_video_thumbnail(
    source: &Path,
    dest: &Path,
    max_size: u32,
) -> Result<PreviewDimensions> {
    drop(
        crate::storage::cloud_files::open(source)
            .with_context(|| format!("failed to open video: {}", source.display()))?,
    );
    let rgb = video_frame(source, max_size)?;
    let (rw, rh) = rgb.dimensions();

    write_thumb_atomically(dest, |writer| {
        let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(writer, JPEG_QUALITY);
        rgb.write_with_encoder(encoder)
            .with_context(|| format!("failed to encode video thumbnail: {}", dest.display()))
    })?;

    PreviewDimensions::new(rw, rh).with_context(|| {
        format!(
            "generated video thumbnail has a zero dimension: {}",
            dest.display()
        )
    })
}

/// The frame of the video at `source` that stands for it, from AVFoundation.
#[cfg(target_os = "macos")]
fn video_frame(source: &Path, max_size: u32) -> Result<RgbImage> {
    crate::storage::system_video::poster_frame(source, max_size)
}

/// Mine is built for macOS alone; elsewhere there is no system video decoder,
/// and the browser's queue keeps the element's placeholder.
#[cfg(not(target_os = "macos"))]
fn video_frame(source: &Path, _max_size: u32) -> Result<RgbImage> {
    anyhow::bail!("no system video decoder for {}", source.display())
}

/// Simple word-wrap: splits text into lines that fit within `max_width` pixels.
fn wrap_text(text: &str, font: &FontArc, scale: PxScale, max_width: f32) -> Vec<String> {
    use ab_glyph::Font;

    let mut lines = Vec::new();

    for paragraph in text.lines() {
        if paragraph.trim().is_empty() {
            lines.push(String::new());
            continue;
        }

        let words: Vec<&str> = paragraph.split_whitespace().collect();
        if words.is_empty() {
            lines.push(String::new());
            continue;
        }

        let mut current_line = String::new();
        let mut current_width: f32 = 0.0;
        let scale_factor = scale.x / font.height_unscaled();
        let space_width = font.h_advance_unscaled(font.glyph_id(' ')) * scale_factor;

        for word in words {
            let word_width: f32 = word
                .chars()
                .map(|c| font.h_advance_unscaled(font.glyph_id(c)) * scale_factor)
                .sum();

            if current_line.is_empty() {
                current_line = word.to_string();
                current_width = word_width;
            } else if current_width + space_width + word_width <= max_width {
                current_line.push(' ');
                current_line.push_str(word);
                current_width += space_width + word_width;
            } else {
                lines.push(current_line);
                current_line = word.to_string();
                current_width = word_width;
            }
        }
        if !current_line.is_empty() {
            lines.push(current_line);
        }
    }

    lines
}

/// Strip common markdown formatting for cleaner thumbnail text.
fn strip_markdown(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for line in text.lines() {
        let trimmed = line.trim();
        // Skip headings markers but keep text
        let cleaned = if let Some(rest) = trimmed.strip_prefix("# ") {
            rest
        } else if let Some(rest) = trimmed.strip_prefix("## ") {
            rest
        } else if let Some(rest) = trimmed.strip_prefix("### ") {
            rest
        } else if let Some(rest) = trimmed.strip_prefix("- ") {
            rest
        } else if let Some(rest) = trimmed.strip_prefix("* ") {
            rest
        } else {
            trimmed
        };
        // Strip bold/italic markers
        let cleaned = cleaned
            .replace("**", "")
            .replace("__", "")
            .replace('*', "")
            .replace('_', " ");
        // Strip links: [text](url) -> text
        let cleaned = strip_links(&cleaned);
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str(&cleaned);
    }
    result
}

/// Replace `[text](url)` with just `text`.
fn strip_links(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '[' {
            let mut link_text = String::new();
            let mut found_close = false;
            for inner in chars.by_ref() {
                if inner == ']' {
                    found_close = true;
                    break;
                }
                link_text.push(inner);
            }
            if found_close && chars.peek() == Some(&'(') {
                chars.next(); // skip '('
                              // skip until ')'
                for inner in chars.by_ref() {
                    if inner == ')' {
                        break;
                    }
                }
                result.push_str(&link_text);
            } else {
                result.push('[');
                result.push_str(&link_text);
                if found_close {
                    result.push(']');
                }
            }
        } else {
            result.push(c);
        }
    }
    result
}

// ─── Unified dispatch ───────────────────────────────────────────────────────

/// Extension extraction for the shared media predicates re-exported above.
fn ext_lower(path_str: &str) -> String {
    media_ext_lower(path_str).unwrap_or_default()
}

/// Whether Rust's `image` crate (version 0.25, default features) decodes the
/// file: **JPEG**, **PNG**, **GIF** or a **still WebP** (lossy, lossless and
/// the extended form without animation). Animated WebP, HEIC/HEIF, AVIF and
/// everything else go through the WebView upgrade path instead.
///
/// This is the critical gate for Phase 1 of the two-phase pipeline (see
/// SPEC_THUMBNAILS.md): if the media file is not one of these formats,
/// `generate_for_element` must NOT call `generate_thumbnail` on it; instead it
/// falls through the cascade to the text placeholder and the element gets queued
/// for WebView upgrade in Phase 2.
///
/// The format is read from the bytes (`mine_core::domain::media_type`), never
/// from the name: a server that negotiates formats sends AVIF for a URL ending
/// in `.png`, and `is_image_ext` accepts formats this decoder cannot handle.
/// Treating every WebP as undecodable once sent them all through the browser
/// path, where gallery tiles then hit the poster-name guard and were never
/// written at all.
///
/// A picture over a decode limit ([`decode_limit_breach`]) stays Rust's on
/// macOS: [`generate_thumbnail`] reduces it through ImageIO without decoding
/// it whole (SPEC_THUMBNAILS.md, П11). Elsewhere it is not decodable, and the
/// browser builds it. Before 29.11.2026 the browser built it on macOS too and
/// decoded it whole, a gigabyte for a picture of 259 Mp.
pub fn is_rust_decodable(path: &std::path::Path) -> bool {
    matches!(
        files::image_type(path),
        Some(ImageType::Jpeg | ImageType::Png | ImageType::Gif | ImageType::WebP)
    ) && (SYSTEM_DECODER || decode_limit_breach(path).is_none())
}

/// Outcome of `generate_for_element` — which source pipeline produced the thumb.
/// Returned for telemetry and tests; callers can ignore it.
#[derive(Debug, PartialEq, Eq)]
pub enum ThumbSource {
    /// Resized from a raster image file (JPEG/PNG/GIF/etc).
    Image,
    /// Extracted first visible frame from an H.264 MP4.
    Video,
    /// Baked from article title + body when no usable media was found,
    /// or when video frame extraction failed and we fell back.
    Text,
    /// No thumbnail was produced (not an article, no media) — valid for
    /// non-article elements that have no visible preview.
    None,
}

/// Generate a thumbnail for an element following the full cascade:
///
/// 1. The primary media file (`primary_media`) is an existing image or video
/// 2. `frontmatter.thumbnail` points to an existing image
/// 3. First `![](...)` in body is an existing local image
/// 4. First `![](...)` in body is an existing local video (frame extraction)
/// 5. Article → text-only baked PNG from title + body
///
/// At each step a failure falls through to the next source. Video frame
/// extraction specifically falls through to text fallback on failure (a
/// container AVFoundation does not open, such as WebM, or a damaged file),
/// so the element does not disappear from sidebar previews.
///
/// This is the SINGLE source of truth for thumbnail generation — both
/// the native host (at clip time) and the watcher handler (at full_scan
/// and on file change) call this function. Previously each had its own
/// copy of the dispatch logic and they drifted.
/// Produce the reduced levels beside a freshly written full thumbnail.
///
/// Wrapped around the cascade rather than repeated inside it: the cascade has a
/// dozen ways to finish, and levels must exist after every one of them that
/// leaves a file on disk.
///
/// One-off generation: a pass over many elements uses
/// [`generate_for_element_with_resolver`] with one resolver for all of them.
pub fn generate_for_element(element: &ElementFile, vault: &VaultLayout) -> ThumbSource {
    generate_for_element_with_resolver(element, &mut media_refs::MediaResolver::new(vault))
}

/// [`generate_for_element`] resolving the element's media through `resolver`, so
/// a pass that generates many thumbnails walks the vault once in all.
pub fn generate_for_element_with_resolver(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> ThumbSource {
    let Ok(_write) = crate::storage::source_mutation::begin_write() else {
        return ThumbSource::None;
    };
    let source = generate_for_element_inner(element, resolver, TextFallback::Always);
    generate_thumb_levels(resolver.vault(), &element.slug);
    source
}

/// Rebuild `<slug>.jpg` that an earlier generator version wrote (П8) and whose
/// source has not changed since. `upgrade` is the element's browser upgrade media
/// (`preview_plan::resolve_upgrade_media`).
///
/// The outdated file stays until a finished successor replaces it:
/// - media the browser rebuilds ([`browser_rebuilds`]) is left to the browser
///   queue, and nothing is written here;
/// - media Rust decodes is rebuilt here, and if decoding fails the outdated
///   picture stays rather than a text placeholder taking its place;
/// - an element without media gets its text placeholder baked again: there the
///   placeholder is the finished preview.
///
/// Returns [`ThumbSource::None`] when nothing was written.
pub fn rebuild_outdated_with_resolver(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
    upgrade: Option<&ResolvedPreviewMedia>,
) -> ThumbSource {
    let fallback = match upgrade {
        Some(media) if browser_rebuilds(&media.path, media.kind) => return ThumbSource::None,
        Some(_) => TextFallback::NotOverPicture,
        None => TextFallback::Always,
    };
    let Ok(_write) = crate::storage::source_mutation::begin_write() else {
        return ThumbSource::None;
    };
    let source = generate_for_element_inner(element, resolver, fallback);
    if source != ThumbSource::None {
        generate_thumb_levels(resolver.vault(), &element.slug);
    }
    source
}

/// Whether the cascade's last step, the text placeholder, may replace what is
/// already at the destination.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TextFallback {
    Always,
    /// Not over a picture: rebuilding an outdated preview must never trade a
    /// picture of the element's media for its text (П8).
    NotOverPicture,
}

impl TextFallback {
    fn allows(self, destination: &Path) -> bool {
        self == Self::Always || preview_origin(destination) != Some(PreviewOrigin::Picture)
    }
}

/// Write `micro` and `zoom` from the full thumbnail, replacing whatever was
/// there. Failure is never fatal: a missing level means a surface falls back to
/// its waiting state, not that the element disappears.
pub fn generate_thumb_levels(vault: &VaultLayout, slug: &str) {
    let Ok(_write) = crate::storage::source_mutation::begin_write() else {
        return;
    };
    let full = vault.thumb_path(slug);
    if !full.is_file() {
        return;
    }
    for level in ThumbLevel::ALL {
        let dest = vault.thumb_level_path(slug, level);
        if let Err(e) = generate_thumbnail(&full, &dest, level.max_size()) {
            log::warn!(
                "failed to write {} thumb level for {}: {e:#}",
                level.suffix(),
                slug
            );
        }
    }
}

/// Write the levels of the thumbnail of `slug` when one of them is missing
/// beside the full thumbnail, from that thumbnail as it is: the picture is
/// not made again. Returns whether levels were written.
///
/// A surface that reads a level asks for it as soon as the full thumbnail is
/// indexed, so a level missing is a picture missing there
/// (SPEC_THUMBNAILS.md, «Уровни миниатюр», 09.11.2026). A stat per level:
/// cheap enough for the focus sweep.
pub fn ensure_thumb_levels(vault: &VaultLayout, slug: &str) -> bool {
    if !vault.thumb_path(slug).is_file()
        || ThumbLevel::ALL
            .iter()
            .all(|level| vault.thumb_level_path(slug, *level).is_file())
    {
        return false;
    }
    generate_thumb_levels(vault, slug);
    true
}

/// Write missing levels for thumbnails that predate them.
///
/// Existing vaults hold full thumbnails and nothing else, and the surfaces that
/// now read `micro` would show their waiting state for every element until the
/// file was touched. One pass on startup fixes that; it skips whatever is
/// already there, so the second launch costs a directory walk.
///
/// The same pass repairs levels written before rule П6, which dropped the
/// alpha of a text placeholder and left a black square where the sidebar and
/// the graph read it. Those levels exist, so the skip above would keep them
/// forever; `levels_dropped_alpha` is what tells them apart from levels that
/// are merely already done.
///
/// And it makes again a level that is not whole (П10): files of the cache are
/// not waited onto the disk, so a power loss may leave one empty or cut
/// short. The check reads the first and the last bytes of each level, two
/// small reads a level on every launch, beside the header read above.
///
/// Returns how many thumbnails gained levels.
pub fn backfill_thumb_levels(vault: &VaultLayout) -> usize {
    let root = vault.thumbs_dir();
    if !root.is_dir() {
        return 0;
    }
    let mut written = 0usize;
    let mut stack = vec![root];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some(stem) = name.strip_suffix(".jpg") else {
                continue;
            };
            // Levels and multi-tile previews are not sources for levels.
            if ThumbLevel::ALL
                .iter()
                .any(|l| stem.ends_with(&format!(".{}", l.suffix())))
                || stem.contains(".preview-")
            {
                continue;
            }
            let Ok(relative) = path.strip_prefix(vault.thumbs_dir()) else {
                continue;
            };
            let Some(slug) = relative.to_str().and_then(|p| p.strip_suffix(".jpg")) else {
                continue;
            };
            let micro = vault.thumb_level_path(slug, ThumbLevel::Micro);
            // A level a power loss cut short is no level (П10): this pass
            // makes it again, like one that is missing.
            let levels_whole = ThumbLevel::ALL
                .iter()
                .all(|level| preview_origin(&vault.thumb_level_path(slug, *level)).is_some());
            if levels_whole && !levels_dropped_alpha(&path, &micro) {
                continue;
            }
            generate_thumb_levels(vault, slug);
            written += 1;
        }
    }
    written
}

/// Whether a slug's levels predate rule П6 and were written without alpha.
///
/// Levels used to go through `to_rgb8` and a JPEG encoder whatever the source
/// was, so a transparent text placeholder came back as a black square. The
/// full thumbnail was never touched by that path, which makes the pair its own
/// evidence: a PNG source beside a non-PNG level is a level written by the old
/// encoder, and the fix is to write it again.
///
/// Costs one header read per thumbnail on startup, and a second one only for
/// the PNG thumbnails: JPEG thumbnails fail the first check and stop there.
/// Both reads sit inside a directory walk that already stats every file.
fn levels_dropped_alpha(full: &Path, micro: &Path) -> bool {
    if files::image_type(full) != Some(ImageType::Png) {
        return false;
    }
    files::image_type(micro) != Some(ImageType::Png)
}

/// Remove every derived picture of an element that left the space: its
/// thumbnail, the thumbnail's levels and its feed tiles
/// (`<slug>.preview-<n>.jpg`, at most `PREVIEW_TILE_LIMIT`). Every command
/// that removes elements (delete, group delete, merge) comes here. Until
/// 10.11.2026 each removed only the thumbnail: the tiles of a removed element
/// stayed until a full preview pass, its levels for good.
pub fn remove_element_pictures(vault: &VaultLayout, slug: &str) {
    let thumb = vault.thumb_path(slug);
    if let Err(error) = std::fs::remove_file(&thumb) {
        if error.kind() != std::io::ErrorKind::NotFound {
            log::warn!("the thumbnail of removed '{slug}' stays: {error}");
        }
    }
    remove_thumb_levels(vault, slug);
    for index in 0..crate::storage::preview_plan::PREVIEW_TILE_LIMIT {
        let tile = vault
            .thumbs_dir()
            .join(crate::storage::preview_plan::tile_preview_path(slug, index));
        if let Err(error) = std::fs::remove_file(&tile) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("a tile of removed '{slug}' stays: {error}");
            }
        }
    }
}

/// Remove the reduced levels for a slug, for when its thumbnail is discarded.
pub fn remove_thumb_levels(vault: &VaultLayout, slug: &str) {
    let Ok(_write) = crate::storage::source_mutation::begin_write() else {
        return;
    };
    for level in ThumbLevel::ALL {
        let path = vault.thumb_level_path(slug, level);
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn generate_for_element_inner(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
    text_fallback: TextFallback,
) -> ThumbSource {
    let vault = resolver.vault();
    let slug = &element.slug;
    let thumb_path = vault.thumb_path(slug);
    let title_fields = derive_title_fields(slug, element.frontmatter.title.as_deref(), &element.body);
    let primary = primary_media::resolve_of(resolver, element);
    // The words a text placeholder is baked from. An element whose only embed
    // is its primary media file has none, as the same note with the file in
    // its property has none (МТ2.4).
    let preview_body = if primary.as_ref().is_some_and(|(primary, _)| primary.origin == PrimaryMediaOrigin::Body) {
        String::new()
    } else {
        strip_first_markdown_h1(&element.body)
    };

    // 1. Element has a primary media file, named by its `file` property or
    //    by the only embed of its text (МТ2.1). We only try Rust decode if the
    //    file bytes start with one of the formats image crate can actually
    //    handle (JPEG/PNG/GIF). Everything else — VP8X WebP, HEIC, AVIF,
    //    TIFF — goes through the cascade so text placeholder can be written
    //    and the element gets queued for WebView upgrade in Phase 2.
    if let Some((primary, media_path)) = primary.as_ref() {
        let ext = ext_lower(&primary.reference);
        if let Some(media_path) = media_path {
            if is_image_ext(&ext) && is_rust_decodable(media_path) {
                match generate_thumbnail(media_path, &thumb_path, DEFAULT_MAX_SIZE) {
                    Ok(_) => return ThumbSource::Image,
                    Err(e) => log::warn!("image thumb failed for {}: {}", slug, e),
                }
            } else if is_video_ext(&ext) {
                match generate_video_thumbnail(media_path, &thumb_path, DEFAULT_MAX_SIZE) {
                    Ok(_) => return ThumbSource::Video,
                    Err(e) => log::warn!("video thumb failed for {}: {}", slug, e),
                }
            }
        }
    }

    // 2. Frontmatter thumbnail field (video poster, OG image). Same
    //    content-sniff gate as above.
    if let Some(thumb_file) = element.frontmatter.thumbnail.as_ref()
        .filter(|_| !preview_plan::body_precedes_source_poster(element)) {
        let ext = ext_lower(thumb_file);
        if is_image_ext(&ext) {
            if let Some(media_path) = resolve_element_media_path(element, resolver, thumb_file) {
                if is_rust_decodable(&media_path) {
                    match generate_thumbnail(&media_path, &thumb_path, DEFAULT_MAX_SIZE) {
                        Ok(_) => return ThumbSource::Image,
                        Err(e) => log::warn!("thumbnail-field thumb failed for {}: {}", slug, e),
                    }
                }
            }
        }
    }

    // 3-5. Scan body for embedded image/video previews (articles). `<slug>.jpg`
    //      is a micro-preview asset: use one representative media file, never a
    //      baked composite. Rich multi-tile rendering belongs to
    //      `preview_manifest`, not the hot sidebar/related-notes thumbnail.
    //      An element whose only embed is its primary media file was handled
    //      above and takes the universal fallback below, as the same note
    //      with the file in its property does (МТ2.4).
    if preview_plan::previews_from_body_media(element) {
        if let Some(media) = preview_plan::find_first_existing_article_media(element, resolver) {
            if media.kind == PreviewMediaKind::Video {
                match generate_video_thumbnail(&media.path, &thumb_path, DEFAULT_MAX_SIZE) {
                    Ok(_) => return ThumbSource::Video,
                    Err(e) => log::warn!(
                        "first-video thumb failed for {}, falling back through article media cascade: {}",
                        slug,
                        e
                    ),
                }
            }
        }

        let article_images = preview_plan::collect_article_preview_images(
            element,
            resolver,
            MICRO_PREVIEW_IMAGE_LIMIT,
            is_rust_decodable,
        );
        if let Some(media_path) = article_images.into_iter().next() {
            match generate_thumbnail(&media_path, &thumb_path, DEFAULT_MAX_SIZE) {
                Ok(_) => return ThumbSource::Image,
                Err(e) => log::warn!("first-image thumb failed for {}: {}", slug, e),
            }
        }
        if let Some((_first_video, media_path)) =
            preview_plan::find_first_existing_body_media(element, resolver, is_video_ext)
        {
            match generate_video_thumbnail(&media_path, &thumb_path, DEFAULT_MAX_SIZE) {
                Ok(_) => return ThumbSource::Video,
                Err(e) => log::warn!(
                    "first-video thumb failed for {}, falling back to text: {}",
                    slug,
                    e
                ),
            }
        }

        // 5. Text fallback — runs for pure-text articles AND for articles
        //    whose embedded media isn't Rust-decodable. In the latter case
        //    the placeholder is temporary: Phase 2 will overwrite it with
        //    a WebView-decoded JPEG.
        if !text_fallback.allows(&thumb_path) || media_left_in_cloud(element, resolver) {
            return ThumbSource::None;
        }
        let title = title_fields.display_title.as_deref();
        match generate_text_thumbnail(title, &preview_body, &thumb_path) {
            Ok(_) => return ThumbSource::Text,
            Err(e) => log::warn!("text thumb failed for {}: {}", slug, e),
        }
    }

    // 6. Universal fallback for media-bearing elements with
    //    non-Rust-decodable media (HEIC, VP8X WebP, AVIF, WebM video,
    //    missing file, etc.): write a text placeholder using the best
    //    available label. New media clips intentionally do not synthesize
    //    frontmatter.title and have an empty body, so fallback_label
    //    (derived from the slug/file stem) is the only stable material here.
    //
    //    This maintains the invariant "Phase 1 always leaves a thumb file
    //    on disk" for elements that have preview intent, so Phase 2
    //    (list_pending_thumb_upgrades) can upgrade to a real decoded JPEG
    //    via the WebView.
    let has_preview_intent = primary.is_some()
        || element.frontmatter.thumbnail.is_some()
        || title_fields.display_title.is_some()
        || !preview_body.is_empty();
    if has_preview_intent
        && text_fallback.allows(&thumb_path)
        && !media_may_still_be_arriving(element, resolver)
        && !media_left_in_cloud(element, resolver)
    {
        let title = title_fields
            .display_title
            .as_deref()
            .or(Some(title_fields.fallback_label.as_str()));
        match generate_text_thumbnail(title, &preview_body, &thumb_path) {
            Ok(_) => return ThumbSource::Text,
            Err(e) => log::warn!("fallback text thumb failed for {}: {}", slug, e),
        }
    }

    ThumbSource::None
}

/// Scan a markdown body for the first local embedded media reference whose
/// extension matches `ext_predicate`. Supports both `![[name]]` and
/// legacy `![](name)` syntax via the shared domain parser.
pub fn find_first_local_media(body: &str, ext_predicate: fn(&str) -> bool) -> Option<String> {
    preview_plan::find_first_local_media(body, ext_predicate)
}

pub fn find_first_local_media_any(body: &str) -> Option<(String, &'static str)> {
    preview_plan::find_first_local_media_any(body).map(|(src, kind)| (src, kind.as_str()))
}

/// Whether the cascade reached its text placeholder because media of the
/// element is in iCloud: its read was refused, or this reader did not wait for
/// it. The media is elsewhere, not missing nor undecodable, and the text of
/// the element must not stand for it: the picture already there stays, an element
/// without one waits for its media as `content_in_cloud`
/// (SPEC_CLOUD_STORAGE.md, «Отказ чтения»). Until 17.11.2026 every refused
/// read of a picture wrote the element's text over its thumbnail.
fn media_left_in_cloud(element: &ElementFile, resolver: &mut media_refs::MediaResolver<'_>) -> bool {
    preview_plan::first_preview_source_in_cloud(element, resolver).is_some()
}

/// How long an element's declared-but-absent media counts as still on its way.
const MEDIA_ARRIVAL_GRACE: Duration = Duration::from_secs(30);

/// Whether the element names local media that is missing on an element that has
/// only just appeared on disk.
///
/// An element and its media land as two separate filesystem events, so an element is
/// routinely indexed a moment before its picture exists. Baking the text
/// placeholder for that instant publishes a lie: the feed paints the element as
/// text, its own file name standing in for a body, until the real thumbnail
/// replaces it seconds later. Inside the grace window the picture counts as
/// arriving and the element waits with an empty tile instead — an absent preview
/// is not a failed one. Past the window the reference counts as broken and the
/// placeholder is written as before, so an element whose media is genuinely gone
/// still shows its name. The existence-backed preview reconciliation
/// (storage/derived_preview.rs) revisits whatever stays without a thumb.
fn media_may_still_be_arriving(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
) -> bool {
    let vault = resolver.vault();
    let primary_missing = primary_media(element)
        .filter(|primary| !preview_plan::is_remote_media(&primary.reference))
        .is_some_and(|primary| primary_media::resolve(resolver, &element.slug, &primary).is_none());
    let declares_missing = primary_missing
        || element
            .frontmatter
            .thumbnail
            .as_deref()
            .filter(|reference| !preview_plan::is_remote_media(reference))
            .is_some_and(|reference| resolve_element_media_path(element, resolver, reference).is_none());
    if !declares_missing {
        return false;
    }
    // Freshness comes from the element file, not from `saved_at`: an element synced
    // in from another device carries an old timestamp while its media is only
    // now downloading.
    let Ok(modified) =
        std::fs::metadata(vault.element_path(&element.slug)).and_then(|metadata| metadata.modified())
    else {
        return false;
    };
    SystemTime::now()
        .duration_since(modified)
        .map(|age| age < MEDIA_ARRIVAL_GRACE)
        .unwrap_or(true)
}

fn resolve_element_media_path(
    element: &ElementFile,
    resolver: &mut media_refs::MediaResolver<'_>,
    reference: &str,
) -> Option<std::path::PathBuf> {
    resolver.resolve_indexed_media(&element.slug, reference)
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    #[test]
    fn treats_webp_as_rust_decodable() {
        // The `image` crate decodes WebP; leaving it out of this check sent
        // every WebP down the browser path, where gallery tiles then hit the
        // poster-name guard and were never written at all.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.webp");
        let img = image::RgbImage::from_pixel(8, 8, image::Rgb([10, 20, 30]));
        image::DynamicImage::ImageRgb8(img)
            .save_with_format(&path, image::ImageFormat::WebP)
            .unwrap();

        assert!(super::is_rust_decodable(&path));
    }

    #[test]
    fn does_not_mistake_a_plain_riff_file_for_webp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sound.wav");
        std::fs::write(&path, b"RIFF\x00\x00\x00\x00WAVEfmt ").unwrap();

        assert!(!super::is_rust_decodable(&path));
    }

    use super::*;
    use crate::domain::element::FrontmatterType;
    use ab_glyph::Font;

    /// Create a solid-color test image of given dimensions.
    fn create_test_image_with_color(path: &Path, width: u32, height: u32, color: [u8; 3]) {
        let img = image::RgbImage::from_fn(width, height, |_, _| image::Rgb(color));
        img.save(path).unwrap();
    }

    fn create_test_image(path: &Path, width: u32, height: u32) {
        create_test_image_with_color(path, width, height, [100, 150, 200]);
    }

    #[test]
    fn atomic_thumb_write_failure_preserves_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("thumb.jpg");
        std::fs::write(&dest, b"complete-old-thumb").unwrap();

        let error = write_thumb_atomically(&dest, |writer| {
            writer.write_all(b"partial-new-thumb")?;
            anyhow::bail!("injected encoder failure")
        })
        .unwrap_err();

        assert!(error.to_string().contains("injected encoder failure"));
        assert_eq!(std::fs::read(&dest).unwrap(), b"complete-old-thumb");
        assert!(std::fs::read_dir(dir.path()).unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .contains(".tmp.")
        }));
    }

    #[test]
    fn resize_large_image() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("big.png");
        let dest = dir.path().join("thumb.jpg");

        create_test_image(&source, 800, 600);
        let PreviewDimensions {
            width: w,
            height: h,
        } = generate_thumbnail(&source, &dest, 240).unwrap();

        assert!(dest.exists());
        assert!(w <= 240);
        assert!(h <= 240);
        // 800x600 scaled to fit 240: 240x180
        assert_eq!(w, 240);
        assert_eq!(h, 180);
    }

    #[test]
    fn small_image_no_upscale() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("small.png");
        let dest = dir.path().join("thumb.jpg");

        create_test_image(&source, 100, 80);
        let PreviewDimensions {
            width: w,
            height: h,
        } = generate_thumbnail(&source, &dest, 240).unwrap();

        assert!(dest.exists());
        assert_eq!(w, 100);
        assert_eq!(h, 80);
    }

    #[test]
    fn creates_destination_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("src.png");
        let dest = dir.path().join("sub").join("deep").join("thumb.jpg");

        create_test_image(&source, 400, 400);
        let PreviewDimensions {
            width: w,
            height: h,
        } = generate_thumbnail(&source, &dest, 240).unwrap();

        assert!(dest.exists());
        assert_eq!(w, 240);
        assert_eq!(h, 240);
    }

    #[test]
    fn invalid_source_returns_error() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("nonexistent.png");
        let dest = dir.path().join("thumb.jpg");

        let result = generate_thumbnail(&source, &dest, 240);
        assert!(result.is_err());
    }

    #[test]
    fn text_thumbnail_generates_valid_png() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("text-thumb.jpg");

        let PreviewDimensions { width: w, height: h } = generate_text_thumbnail(
            Some("Design Patterns in Rust"),
            "This is a sample article body.\n\nIt has multiple paragraphs with **bold** and [links](http://example.com).\n\n## Section Header\n\nMore content follows here.",
            &dest,
        ).unwrap();

        assert!(dest.exists());
        assert_eq!(w, 480);
        assert_eq!(h, 480);

        // Verify it's a valid image. Text thumbnails are encoded as PNG
        // (even when the destination path has a .jpg extension) to preserve
        // transparency for the dark-mode invert CSS effect. Use a format
        // detector instead of image::open which trusts the file extension.
        let img = image::ImageReader::open(&dest)
            .unwrap()
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        let (iw, ih) = img.dimensions();
        assert_eq!(iw, 480);
        assert_eq!(ih, 480);
    }

    #[test]
    fn text_thumbnail_font_covers_cyrillic() {
        let font = &*FONT;
        for ch in ['А', 'в', 'т', 'о', 'р', 'к', 'я'] {
            assert_ne!(font.glyph_id(ch).0, 0, "missing glyph for {ch}");
        }
    }

    #[test]
    fn text_thumbnail_empty_body() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("empty-thumb.jpg");

        let PreviewDimensions {
            width: w,
            height: h,
        } = generate_text_thumbnail(Some("Title Only"), "", &dest).unwrap();
        assert!(dest.exists());
        assert_eq!(w, 480);
        assert_eq!(h, 480);
    }

    #[test]
    fn is_thumb_fresh_true_for_contentless_element_avoids_regenerate_loop() {
        use crate::domain::element::{DateTime, Frontmatter};
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        // Empty `.md`: no media, no title, empty body → ThumbSource::None.
        // Without the freshness guard this loops forever: missing thumb →
        // regenerate → None → still missing → regenerate → …
        let element = ElementFile {
            slug: "ghost".to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: None,
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-01-15T12:00:00Z").unwrap(),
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
        assert!(is_thumb_fresh(
            &vault.thumb_path("ghost"),
            &vault.element_path("ghost"),
            &element,
            &vault,
        ));
    }

    #[test]
    fn output_is_valid_jpeg() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("test.png");
        let dest = dir.path().join("thumb.jpg");

        create_test_image(&source, 500, 300);
        generate_thumbnail(&source, &dest, 240).unwrap();

        // Read back and verify it's a valid image
        let img = image::open(&dest).unwrap();
        let (w, h) = img.dimensions();
        assert_eq!(w, 240);
        assert_eq!(h, 144); // 500x300 → 240x144
    }

    // ─── Tests for reduced thumbnail levels ────────────────────────────────

    fn write_source_jpeg(path: &Path, width: u32, height: u32) {
        let mut img = image::RgbImage::new(width, height);
        for (x, y, pixel) in img.enumerate_pixels_mut() {
            *pixel = image::Rgb([(x % 256) as u8, (y % 256) as u8, 128]);
        }
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        img.save(path).unwrap();
    }

    #[test]
    fn levels_are_written_beside_the_full_thumbnail_at_their_own_sizes() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Element"), 640, 480);

        generate_thumb_levels(&vault, "Element");

        for (level, expected_long_side) in [(ThumbLevel::Micro, 64), (ThumbLevel::Zoom, 256)] {
            let path = vault.thumb_level_path("Element", level);
            assert!(path.is_file(), "{} level missing", level.suffix());
            let (w, h) = image::image_dimensions(&path).unwrap();
            assert_eq!(
                w.max(h),
                expected_long_side,
                "{} level has the wrong long side",
                level.suffix(),
            );
        }
    }

    #[test]
    fn levels_are_smaller_on_disk_than_the_full_thumbnail() {
        // The whole point is bytes: a level that weighs the same as the source
        // would move the cost around instead of removing it.
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Element"), 640, 480);

        generate_thumb_levels(&vault, "Element");

        let full = std::fs::metadata(vault.thumb_path("Element")).unwrap().len();
        let micro = std::fs::metadata(vault.thumb_level_path("Element", ThumbLevel::Micro))
            .unwrap()
            .len();
        assert!(
            micro * 4 < full,
            "micro {micro} is not much smaller than full {full}"
        );
    }

    #[test]
    fn regenerating_levels_replaces_the_previous_picture() {
        // A WebView upgrade rewrites the full thumbnail; levels left from the
        // old picture would leave the graph and the sidebar showing something
        // the feed no longer shows.
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Element"), 640, 480);
        generate_thumb_levels(&vault, "Element");
        let first = std::fs::read(vault.thumb_level_path("Element", ThumbLevel::Micro)).unwrap();

        write_source_jpeg(&vault.thumb_path("Element"), 400, 400);
        generate_thumb_levels(&vault, "Element");
        let second = std::fs::read(vault.thumb_level_path("Element", ThumbLevel::Micro)).unwrap();

        assert_ne!(first, second);
    }

    #[test]
    fn no_full_thumbnail_means_no_levels_and_no_failure() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());

        generate_thumb_levels(&vault, "Missing");

        assert!(!vault
            .thumb_level_path("Missing", ThumbLevel::Micro)
            .exists());
    }

    #[test]
    fn backfill_writes_levels_for_old_thumbnails_and_skips_the_rest() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Old"), 640, 480);
        write_source_jpeg(&vault.thumb_path("Fresh"), 640, 480);
        generate_thumb_levels(&vault, "Fresh");
        // A multi-tile preview file is not an element thumbnail and must not gain
        // levels of its own.
        write_source_jpeg(&vault.thumbs_dir().join("Old.preview-2.jpg"), 640, 480);

        let written = backfill_thumb_levels(&vault);

        assert_eq!(written, 1, "only the thumbnail without levels is processed");
        assert!(vault.thumb_level_path("Old", ThumbLevel::Micro).is_file());
        assert!(!vault.thumbs_dir().join("Old.preview-2.micro.jpg").exists());
    }

    #[test]
    fn levels_are_written_for_a_png_saved_under_a_jpg_name() {
        // Text placeholders are PNGs written as `<slug>.jpg`. Choosing the
        // decoder by extension handed them to the JPEG decoder, which failed,
        // and the element drew as a dark square with no levels at all.
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        let path = vault.thumb_path("Placeholder");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut png = image::RgbaImage::new(480, 480);
        for (x, y, pixel) in png.enumerate_pixels_mut() {
            *pixel = image::Rgba([(x % 256) as u8, (y % 256) as u8, 90, 255]);
        }
        png.save_with_format(&path, image::ImageFormat::Png)
            .unwrap();

        generate_thumb_levels(&vault, "Placeholder");

        assert!(vault
            .thumb_level_path("Placeholder", ThumbLevel::Micro)
            .is_file());
        assert!(vault
            .thumb_level_path("Placeholder", ThumbLevel::Zoom)
            .is_file());
    }

    #[test]
    fn a_transparent_source_keeps_its_alpha_through_a_level() {
        // The whole point of a text placeholder is that the surface under it
        // supplies the background. A level that drops alpha cannot sit on any
        // background: RGBA(0,0,0,0) becomes RGB(0,0,0) and the element draws as a
        // black square wherever the level is read — the sidebar and the graph.
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("text.png");
        let mut png = image::RgbaImage::from_pixel(480, 480, image::Rgba([0, 0, 0, 0]));
        png.put_pixel(10, 10, image::Rgba([80, 80, 80, 255]));
        png.save_with_format(&source, image::ImageFormat::Png)
            .unwrap();

        let dest = tmp.path().join("text.micro.jpg");
        generate_thumbnail(&source, &dest, 64).unwrap();

        assert_eq!(
            files::image_type(&dest),
            Some(ImageType::Png),
            "a transparent source must not be encoded as JPEG"
        );
        let level = image::ImageReader::open(&dest)
            .unwrap()
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert!(has_transparency(&level), "the level lost its transparency");
    }

    #[test]
    fn an_opaque_rgba_source_still_encodes_as_jpeg() {
        // Carrying an alpha channel is not the same as using one. A PNG
        // screenshot is RGBA with every pixel opaque, and sending those down
        // the PNG branch would inflate media levels for no gain.
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("screenshot.png");
        let png = image::RgbaImage::from_pixel(480, 480, image::Rgba([10, 20, 30, 255]));
        png.save_with_format(&source, image::ImageFormat::Png)
            .unwrap();

        let dest = tmp.path().join("screenshot.micro.jpg");
        generate_thumbnail(&source, &dest, 64).unwrap();

        assert_eq!(files::image_type(&dest), Some(ImageType::Jpeg));
    }

    #[test]
    fn backfill_rewrites_a_level_that_lost_its_alpha() {
        // Levels written before rule П6 exist on disk, so the "already there"
        // skip would keep them black forever. The pair is its own evidence: a
        // PNG full thumbnail beside a non-PNG level.
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        let full = vault.thumb_path("Text");
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        let mut png = image::RgbaImage::from_pixel(480, 480, image::Rgba([0, 0, 0, 0]));
        png.put_pixel(10, 10, image::Rgba([80, 80, 80, 255]));
        png.save_with_format(&full, image::ImageFormat::Png)
            .unwrap();

        // What the old encoder produced: alpha collapsed, JPEG on disk.
        for level in ThumbLevel::ALL {
            let dest = vault.thumb_level_path("Text", level);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            image::RgbImage::from_pixel(level.max_size(), level.max_size(), image::Rgb([0, 0, 0]))
                .save_with_format(&dest, image::ImageFormat::Jpeg)
                .unwrap();
        }

        assert_eq!(
            backfill_thumb_levels(&vault),
            1,
            "the black level is repaired"
        );
        assert_eq!(
            files::image_type(&vault.thumb_level_path("Text", ThumbLevel::Micro)),
            Some(ImageType::Png)
        );

        assert_eq!(
            backfill_thumb_levels(&vault),
            0,
            "a repaired level is not repaired again"
        );
    }

    #[test]
    fn backfill_leaves_media_levels_alone() {
        // A media element has a JPEG full thumbnail, so the alpha check must stop
        // at the first read and never touch its levels.
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Photo"), 640, 480);
        generate_thumb_levels(&vault, "Photo");
        let micro = vault.thumb_level_path("Photo", ThumbLevel::Micro);
        let before = std::fs::metadata(&micro).unwrap().len();

        assert_eq!(backfill_thumb_levels(&vault), 0);
        assert_eq!(std::fs::metadata(&micro).unwrap().len(), before);
    }

    #[test]
    fn backfill_is_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Element"), 640, 480);

        assert_eq!(backfill_thumb_levels(&vault), 1);
        assert_eq!(
            backfill_thumb_levels(&vault),
            0,
            "second launch does no work"
        );
    }

    /// SPEC_THUMBNAILS.md, П10: a level a power loss emptied, cut short or
    /// left without its last bytes is made again on launch from the full
    /// thumbnail, which is whole.
    #[test]
    fn a_level_cut_short_is_made_again_on_launch() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Element"), 640, 480);
        generate_thumb_levels(&vault, "Element");
        assert_eq!(backfill_thumb_levels(&vault), 0);

        for level in ThumbLevel::ALL {
            let path = vault.thumb_level_path("Element", level);
            let whole = std::fs::read(&path).unwrap();
            let mut without_end = whole.clone();
            let end = without_end.len() - 2;
            without_end[end..].fill(0);
            let damaged = [0, 20, whole.len() / 2, whole.len() - 1]
                .map(|kept| whole[..kept].to_vec())
                .into_iter()
                .chain([without_end]);
            for bytes in damaged {
                std::fs::write(&path, &bytes).unwrap();

                assert_eq!(
                    backfill_thumb_levels(&vault),
                    1,
                    "{} with {} of {} bytes",
                    level.suffix(),
                    bytes.len(),
                    whole.len()
                );
                assert_eq!(std::fs::read(&path).unwrap(), whole);
            }
        }
        assert_eq!(backfill_thumb_levels(&vault), 0, "whole levels are left alone");
    }

    #[test]
    fn removing_levels_leaves_the_full_thumbnail_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = make_vault(tmp.path());
        write_source_jpeg(&vault.thumb_path("Element"), 640, 480);
        generate_thumb_levels(&vault, "Element");

        remove_thumb_levels(&vault, "Element");

        assert!(!vault.thumb_level_path("Element", ThumbLevel::Micro).exists());
        assert!(!vault.thumb_level_path("Element", ThumbLevel::Zoom).exists());
        assert!(vault.thumb_path("Element").is_file());
    }

    // ─── Tests for generate_for_element cascade ──────────────────────────────

    fn make_vault(root: &Path) -> VaultLayout {
        let vault = VaultLayout::new(root.to_path_buf());
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
        vault
    }

    fn make_article(slug: &str, body: &str) -> ElementFile {
        use crate::domain::element::{DateTime, Frontmatter};
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: Some(format!("Title of {}", slug)),
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-01-15T12:00:00Z").unwrap(),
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

    fn make_media_element(slug: &str, file: &str) -> ElementFile {
        use crate::domain::element::{DateTime, Frontmatter};
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Image,
                title: None,
                description: None,
                url: Some("https://example.com/image".into()),
                file: Some(file.to_string()),
                thumbnail: None,
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-01-15T12:00:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: String::new(),
        }
    }

    /// «Отказ чтения» (SPEC_CLOUD_STORAGE.md): iCloud took the picture of a
    /// element and refuses this Mac's reads of it (`EDEADLK`). Making the element's
    /// thumbnail again writes nothing: the picture made while the file was
    /// here stays, and no text placeholder takes its place. A sweep finds that
    /// thumbnail fresh without reading the picture. Until 17.11.2026 the
    /// refused read made the picture look undecodable, and the cascade wrote
    /// the element's text over its thumbnail.
    #[test]
    fn a_picture_icloud_refuses_never_trades_its_thumbnail_for_text() {
        use crate::storage::cloud_files::test_seam;
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let picture = vault.root().join("photo.jpg");
        create_test_image(&picture, 120, 80);
        let element = make_media_element("photo", "photo.jpg");
        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Image);
        let thumb = vault.thumb_path(&element.slug);
        let made = std::fs::read(&thumb).unwrap();
        test_seam::refuse_reads_of(&picture);

        assert_eq!(generate_for_element(&element, &vault), ThumbSource::None);
        assert_eq!(std::fs::read(&thumb).unwrap(), made);
        assert_eq!(preview_origin(&thumb), Some(PreviewOrigin::Picture));

    }

    /// «Отказ чтения»: which picture an article's thumbnail depends on is
    /// found by reading the head of each candidate. With a candidate in
    /// iCloud the sweep keeps the thumbnail there and reads none of them, so
    /// it neither brings the picture down on every return of the window nor
    /// meets a refusal that names another candidate each time.
    #[test]
    fn the_freshness_of_an_article_with_a_picture_in_icloud_reads_no_picture() {
        use crate::storage::cloud_files::test_seam;
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let picture = vault.root().join("inside.jpg");
        create_test_image(&picture, 120, 80);
        let element = make_article("article", "Text\n\n![](inside.jpg)");
        let source = vault.element_path(&element.slug);
        std::fs::write(&source, "---\ntype: article\n---\nText\n\n![](inside.jpg)\n").unwrap();
        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Image);
        test_seam::refuse_reads_of(&picture);

        let thumb = vault.thumb_path(&element.slug);
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));
        assert_eq!(test_seam::reads_of(&picture), 0, "freshness read the picture in iCloud");
    }

    #[test]
    fn youtube_source_preview_uses_the_body_image_before_the_source_poster() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        create_test_image_with_color(&vault.root().join("body.jpg"), 120, 240, [220, 10, 10]);
        create_test_image_with_color(&vault.root().join("poster.jpg"), 240, 120, [10, 10, 220]);
        let mut element = make_article("youtube-gallery", "Transcript\n\n![](body.jpg)");
        element.frontmatter.url = Some("https://youtu.be/9KDDhAOyv9k".into());
        element.frontmatter.thumbnail = Some("poster.jpg".into());
        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Image);
        let generated = image::open(vault.thumb_path(&element.slug)).unwrap();
        assert_eq!(generated.dimensions(), (120, 240));
        let mut resolver = media_refs::MediaResolver::new(&vault);
        assert_eq!(preview_dependency_paths(&element, &mut resolver), vec![vault.root().join("body.jpg")]);
        assert_eq!(expected_thumb(&element, &mut resolver), ExpectedThumb::OnlyJpeg);
    }

    #[test]
    fn youtube_source_preview_reuses_its_saved_poster_when_no_body_media_exists() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        create_test_image(&vault.root().join("poster.jpg"), 1280, 720);
        let mut element = make_article("youtube-transcript", "# Film\n\nTranscript");
        element.frontmatter.url = Some("https://www.youtube.com/watch?v=9KDDhAOyv9k".into());
        element.frontmatter.thumbnail = Some("poster.jpg".into());
        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Image);
        assert_eq!(image::open(vault.thumb_path(&element.slug)).unwrap().dimensions(), (640, 360));
        let mut resolver = media_refs::MediaResolver::new(&vault);
        assert_eq!(preview_dependency_paths(&element, &mut resolver), vec![vault.root().join("poster.jpg")]);
    }

    #[test]
    fn generate_for_element_article_with_first_image() {
        // Article with an inline image that actually exists on disk
        // should produce a JPEG image thumbnail, not a text fallback.
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let img_path = dir.path().join("my-article-img0.jpg");
        create_test_image(&img_path, 800, 600);

        let element = make_article(
            "my-article",
            "Hello world\n\n![](my-article-img0.jpg)\n\nMore text.",
        );

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Image);

        let thumb_path = vault.thumb_path("my-article");
        assert!(thumb_path.exists());

        // Verify thumb content is JPEG (not text PNG fallback)
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Jpeg));
    }

    /// A screenshot saved into the vault arrives as two filesystem events: the
    /// element, then its picture. Indexed in that gap, the element used to get a
    /// baked text placeholder naming its own file, and the feed showed that
    /// text image for seconds until the real thumbnail replaced it.
    /// The real vault keeps elements in `Elements/` and pictures in `Media/`, and a
    /// frontmatter `file:` is a bare name, not a path. The picture must be
    /// found from there — anything else bakes a text placeholder over an element
    /// that has a perfectly good image sitting next to it.
    #[test]
    fn media_in_a_sibling_folder_produces_an_image_thumb() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::create_dir_all(dir.path().join("Elements")).unwrap();
        std::fs::create_dir_all(dir.path().join("Media")).unwrap();
        create_test_image(&dir.path().join("Media/laid-out.jpg"), 640, 480);
        let element = make_media_element("Elements/laid-out", "laid-out.jpg");
        std::fs::write(vault.element_path("Elements/laid-out"), "---\n---\n").unwrap();

        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Image);
    }

    #[test]
    fn missing_media_on_a_fresh_element_waits_instead_of_baking_a_text_placeholder() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let element = make_media_element("just-saved", "just-saved.png");
        std::fs::write(vault.element_path("just-saved"), "---\n---\n").unwrap();

        let source = generate_for_element(&element, &vault);

        assert_eq!(source, ThumbSource::None);
        assert!(
            !vault.thumb_path("just-saved").exists(),
            "no thumb at all beats a text thumb that lies about the element",
        );
    }

    #[test]
    fn missing_media_on_an_old_element_still_gets_its_placeholder() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let element = make_media_element("long-broken", "long-broken.png");
        let element_path = vault.element_path("long-broken");
        std::fs::write(&element_path, "---\n---\n").unwrap();
        // Past the arrival window the reference is broken, not in flight, and
        // the element must still show its name rather than vanish into a blank.
        let file = std::fs::OpenOptions::new()
            .write(true)
            .open(&element_path)
            .unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(600))
            .unwrap();
        drop(file);

        let source = generate_for_element(&element, &vault);

        assert_eq!(source, ThumbSource::Text);
        assert!(vault.thumb_path("long-broken").exists());
    }

    #[test]
    fn present_media_is_unaffected_by_the_arrival_window() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let media = vault.root().join("with-media.jpg");
        create_test_image(&media, 640, 480);
        let element = make_media_element("with-media", "with-media.jpg");
        std::fs::write(vault.element_path("with-media"), "---\n---\n").unwrap();

        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Image);
    }

    /// The media note of `make_media_element` in the current form: the file is
    /// the only embed of its text (SPEC_NOTE_BODY_CONTENT.md, МТ1.1).
    fn make_embedded_media_element(slug: &str, file: &str) -> ElementFile {
        let mut element = make_media_element(slug, file);
        element.frontmatter.file = None;
        element.body = format!("![[{file}]]\n");
        element
    }

    /// МТ2.4: the thumbnail of a note in the current form is the thumbnail of
    /// the same note in the earlier form, byte for byte: a picture Rust
    /// decodes, and the placeholder of one it does not.
    #[test]
    fn a_note_in_the_current_form_gets_the_thumbnail_of_its_earlier_form() {
        let avif = |path: &Path| std::fs::write(path, b"\x00\x00\x00\x1cftypavif\x00\x00").unwrap();
        let jpeg = |path: &Path| create_test_image(path, 640, 480);
        type Case<'a> = (&'a str, &'a dyn Fn(&Path), ThumbSource, ExpectedThumb);
        let cases: [Case<'_>; 2] = [
            ("Shot.jpg", &jpeg, ThumbSource::Image, ExpectedThumb::OnlyJpeg),
            ("Shot.avif", &avif, ThumbSource::Text, ExpectedThumb::Either),
        ];
        for (file, write, source, expected) in cases {
            let made: Vec<Vec<u8>> = [make_media_element("Shot", file), make_embedded_media_element("Shot", file)]
                .into_iter()
                .map(|element| {
                    let dir = tempfile::tempdir().unwrap();
                    let vault = make_vault(dir.path());
                    write(&vault.root().join(file));
                    let mut resolver = media_refs::MediaResolver::new(&vault);

                    assert!(element_has_renderable_source(&element));
                    assert_eq!(expected_thumb(&element, &mut resolver), expected, "{file}");
                    assert_eq!(
                        preview_dependency_paths(&element, &mut resolver),
                        [vault.root().join(file)],
                        "{file}"
                    );
                    assert_eq!(generate_for_element(&element, &vault), source, "{file}");
                    std::fs::read(vault.thumb_path("Shot")).unwrap()
                })
                .collect();
            assert_eq!(made[0], made[1], "{file}");
        }
    }

    /// The note of a new element lands a moment before its picture in the
    /// current form too: no text placeholder is baked for that moment.
    #[test]
    fn missing_media_on_a_fresh_element_in_the_current_form_waits_too() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let element = make_embedded_media_element("just-saved", "just-saved.png");
        std::fs::write(vault.element_path("just-saved"), "---\n---\n![[just-saved.png]]\n").unwrap();

        assert_eq!(generate_for_element(&element, &vault), ThumbSource::None);
        assert!(!vault.thumb_path("just-saved").exists());
    }

    /// A media file iCloud holds is found by its flags in both forms, so a
    /// pass that may not wait for iCloud leaves the element as it is.
    #[test]
    fn the_media_file_in_icloud_is_found_in_both_forms_of_a_note() {
        for element in [
            make_media_element("Cloud", "cloud.jpg"),
            make_embedded_media_element("Cloud", "cloud.jpg"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let vault = make_vault(dir.path());
            let picture = vault.root().join("cloud.jpg");
            create_test_image(&picture, 64, 48);
            crate::storage::cloud_files::test_seam::mark_offloaded(&picture);
            let mut resolver = media_refs::MediaResolver::new(&vault);

            let waiting = preview_plan::first_preview_source_in_cloud(&element, &mut resolver);

            assert_eq!(waiting, Some(("cloud.jpg".to_string(), picture.clone())));
            assert_eq!(crate::storage::cloud_files::test_seam::reads_of(&picture), 0);
        }
    }

    /// МТ11.4: a text that embeds nothing but YouTube video lines has no
    /// media of its own: its thumbnail is the poster of its video, or its
    /// text.
    #[test]
    fn a_youtube_video_line_is_no_source_of_a_thumbnail() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        create_test_image(&vault.root().join("Film.jpg"), 640, 360);
        let line = "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)";

        let mut film = make_article("Film", &format!("# Film\n\n{line}\n\nwords\n"));
        film.frontmatter.url = Some("https://www.youtube.com/watch?v=E_Mqf-Guuik".into());
        film.frontmatter.thumbnail = Some("Film.jpg".into());
        assert!(!preview_plan::has_body_media(&film));
        assert!(!preview_plan::body_precedes_source_poster(&film));
        assert_eq!(generate_for_element(&film, &vault), ThumbSource::Image);

        let article = make_article("Article", &format!("# Article\n\nText\n\n{line}\n"));
        assert!(!preview_plan::has_body_media(&article));
        assert_eq!(generate_for_element(&article, &vault), ThumbSource::Text);
    }

    #[test]
    fn generate_for_element_article_with_multiple_images_uses_first_image_jpeg() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let red = dir.path().join("img-red.jpg");
        let green = dir.path().join("img-green.jpg");
        let blue = dir.path().join("img-blue.jpg");
        create_test_image_with_color(&red, 240, 640, [240, 20, 20]);
        create_test_image_with_color(&green, 480, 240, [20, 240, 20]);
        create_test_image_with_color(&blue, 360, 360, [20, 20, 240]);

        let element = make_article(
            "multi-image",
            "![](img-red.jpg)\n![](img-green.jpg)\n![](img-blue.jpg)\n",
        );

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Image);

        let thumb_path = vault.thumb_path("multi-image");
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Jpeg));

        let thumb = image::open(&thumb_path).unwrap().to_rgb8();
        assert_eq!(thumb.dimensions(), (240, DEFAULT_MAX_SIZE));

        let center = thumb.get_pixel(thumb.width() / 2, thumb.height() / 2);
        assert!(center[0] > center[1] && center[0] > center[2]);
    }

    #[test]
    fn article_video_first_preview_depends_on_video_before_later_images() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let video = dir.path().join("clip.mp4");
        let image = dir.path().join("later.jpg");
        std::fs::write(&video, b"fake mp4").unwrap();
        create_test_image(&image, 120, 80);

        let element = make_article("video-first", "![](clip.mp4)\n\n![](later.jpg)\n");

        let mut resolver = media_refs::MediaResolver::new(&vault);
        assert_eq!(expected_thumb(&element, &mut resolver), ExpectedThumb::Either);
        assert_eq!(preview_dependency_paths(&element, &mut resolver), vec![video]);
    }

    #[test]
    fn generate_for_element_article_pure_text_falls_back_to_text_png() {
        // Article with no media — falls through the whole cascade to
        // text thumbnail (which is PNG with transparency for dark-mode
        // invert effect).
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let element = make_article("pure-text", "Just some plain text, no images or videos.");

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Text);

        let thumb_path = vault.thumb_path("pure-text");
        assert!(thumb_path.exists());

        // Text thumb is PNG — first 3 bytes are PNG magic
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Png));
    }

    #[test]
    fn generate_for_element_article_with_missing_image_falls_back_to_text() {
        // Body references an image that doesn't exist on disk — cascade
        // should skip it and land on text fallback without panicking.
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let element = make_article(
            "ghost-image",
            "See this image:\n\n![](does-not-exist.jpg)\n\nEnd.",
        );

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Text);
        assert!(vault.thumb_path("ghost-image").exists());
    }

    #[test]
    fn generate_for_element_article_skips_non_decodable_first_image_and_uses_next_decodable_image() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let undecodable = dir.path().join("cover.webp");
        std::fs::write(&undecodable, b"RIFFxxxxWEBPVP8X").unwrap();

        let decodable = dir.path().join("fallback.jpg");
        create_test_image(&decodable, 640, 480);

        let element = make_article("mixed-article", "![](cover.webp)\n![](fallback.jpg)\n");

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Image);

        let thumb_path = vault.thumb_path("mixed-article");
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Jpeg));
    }

    #[test]
    fn is_thumb_fresh_rejects_non_image_content() {
        // Thumb file with a newer mtime but wrong content (plain text,
        // not JPEG or PNG) must NOT be considered fresh — forces the
        // pipeline to regenerate it.
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let source = dir.path().join("source.md");
        std::fs::write(&source, "# Source\n").unwrap();

        // Article where the first image is non-Rust-decodable but a later
        // image is decodable. The new preview pipeline must still classify
        // the element as JPEG-backed via the later image, so this test keeps
        // exercising the magic-bytes freshness gate rather than the format
        // classifier itself.
        let webp = dir.path().join("source-img0.webp");
        std::fs::write(&webp, b"RIFF\x00\x00\x00\x00WEBPVP8X").unwrap();
        let fallback = dir.path().join("source-img1.jpg");
        create_test_image(&fallback, 100, 100);
        let element = make_article("source", "![](source-img0.webp)\n![](source-img1.jpg)");

        let thumb = vault.thumb_path("source");
        std::fs::create_dir_all(thumb.parent().unwrap()).unwrap();
        std::fs::write(&thumb, b"\x00\x01\x02garbage").unwrap();
        assert!(!is_thumb_fresh(&thumb, &source, &element, &vault));

        // Write a real JPEG — freshness check passes because the preview
        // classifier now resolves to the later decodable image.
        create_test_image(&dir.path().join("real.png"), 100, 100);
        generate_thumbnail(&dir.path().join("real.png"), &thumb, 240).unwrap();
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));
    }

    #[test]
    fn is_thumb_fresh_accepts_any_valid_magic_bytes_regardless_of_expected_format() {
        // The freshness check deliberately ignores the "expected"
        // format (JPEG vs PNG) when the thumb magic is valid. Reason:
        // on iCloud Drive the `exists()` + decodability checks that
        // drive `expected_thumb` flip between offloaded and hydrated
        // states, which would otherwise thrash the cache by demanding
        // regeneration of thumbs that are perfectly correct just in a
        // different encoding than the cascade currently thinks it would
        // produce. Legacy format migrations still happen, but through
        // the mtime comparison above — the next `.md` edit bumps the
        // source mtime and forces regeneration.
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let source = dir.path().join("pure.md");
        std::fs::write(&source, "# Source\n").unwrap();
        let element = make_article("pure", "Just plain text, no images.");

        let thumb = vault.thumb_path("pure");
        // JPEG thumb for a pure-text article — previously rejected,
        // now accepted as long as the magic bytes are valid.
        create_test_image(&dir.path().join("real.png"), 100, 100);
        generate_thumbnail(&dir.path().join("real.png"), &thumb, 240).unwrap();
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));

        // PNG thumb — also accepted.
        generate_text_thumbnail(Some("pure"), "body", &thumb).unwrap();
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));
    }

    #[test]
    fn is_thumb_fresh_rejects_thumb_older_than_embedded_preview_dependency() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let source = dir.path().join("article.md");
        std::fs::write(&source, "# Source\n").unwrap();

        let embedded = dir.path().join("hero.png");
        create_test_image(&embedded, 80, 80);
        let element = make_article("article", "![](hero.png)");

        let thumb = vault.thumb_path("article");
        generate_thumbnail(&embedded, &thumb, 240).unwrap();
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));

        std::thread::sleep(std::time::Duration::from_millis(20));
        create_test_image(&embedded, 120, 120);

        assert!(!is_thumb_fresh(&thumb, &source, &element, &vault));
    }

    #[test]
    fn is_thumb_fresh_ignores_thumb_pixel_size_forward_only() {
        // A DEFAULT_MAX_SIZE increase is forward-only: a legacy thumb capped at
        // the old 480 size stays fresh even though the current cap (640) is
        // larger, because is_thumb_fresh is a stat-only hot path and must not
        // read the source image's dimensions to detect an upscale opportunity.
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let source = dir.path().join("article.md");
        std::fs::write(&source, "# Source\n").unwrap();

        // Large embedded image: a fresh 640-cap thumb would be bigger than the
        // legacy 480-cap thumb produced below.
        let embedded = dir.path().join("hero.png");
        create_test_image(&embedded, 1200, 900);
        let element = make_article("article", "![](hero.png)");

        let thumb = vault.thumb_path("article");
        generate_thumbnail(&embedded, &thumb, 480).unwrap();
        let (tw, th) = image::open(&thumb).unwrap().dimensions();
        assert_eq!(tw.max(th), 480);

        // Smaller than DEFAULT_MAX_SIZE, yet still fresh — size is not a signal.
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));
    }

    #[test]
    fn is_thumb_fresh_tracks_only_first_micro_preview_dependency() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let source = dir.path().join("article.md");
        std::fs::write(&source, "# Source\n").unwrap();

        let first = dir.path().join("first.png");
        let second = dir.path().join("second.png");
        create_test_image(&first, 80, 80);
        create_test_image(&second, 90, 90);
        let element = make_article("article", "![](first.png)\n![](second.png)\n");

        let thumb = vault.thumb_path("article");
        generate_thumbnail(&first, &thumb, 240).unwrap();
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));

        std::thread::sleep(std::time::Duration::from_millis(20));
        create_test_image(&second, 120, 120);

        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));

        std::thread::sleep(std::time::Duration::from_millis(20));
        create_test_image(&first, 130, 130);

        assert!(!is_thumb_fresh(&thumb, &source, &element, &vault));
    }

    #[test]
    fn is_thumb_fresh_rejects_thumb_older_than_frontmatter_thumbnail_dependency() {
        use crate::domain::element::{ElementFile, FrontmatterType, DateTime, Frontmatter};

        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let source = dir.path().join("link.md");
        std::fs::write(&source, "# Source\n").unwrap();

        let poster = dir.path().join("poster.jpg");
        create_test_image(&poster, 80, 80);

        let element = ElementFile {
            slug: "link".into(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Link,
                title: Some("Link".into()),
                description: None,
                url: Some("https://example.com".into()),
                file: None,
                thumbnail: Some("poster.jpg".into()),
                video_covers: Vec::new(),
                tags: vec![],
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-01-15T12:00:00Z").unwrap(),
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

        let thumb = vault.thumb_path("link");
        generate_thumbnail(&poster, &thumb, 240).unwrap();
        assert!(is_thumb_fresh(&thumb, &source, &element, &vault));

        std::thread::sleep(std::time::Duration::from_millis(20));
        create_test_image(&poster, 120, 120);

        assert!(!is_thumb_fresh(&thumb, &source, &element, &vault));
    }

    // ─── Tests for is_rust_decodable content sniff ─────────────────────────

    #[test]
    fn is_rust_decodable_accepts_jpeg_png_gif() {
        let dir = tempfile::tempdir().unwrap();

        // Real JPEG — produce via generate_thumbnail from a synthetic PNG
        let src_png = dir.path().join("src.png");
        create_test_image(&src_png, 20, 20);
        let jpeg = dir.path().join("real.jpg");
        generate_thumbnail(&src_png, &jpeg, 240).unwrap();
        assert!(is_rust_decodable(&jpeg));

        // Synthetic PNG from create_test_image
        assert!(is_rust_decodable(&src_png));

        // GIF — write minimal GIF89a header (we only sniff first 4 bytes)
        let gif = dir.path().join("anim.gif");
        std::fs::write(&gif, b"GIF89a\x01\x00\x01\x00").unwrap();
        assert!(is_rust_decodable(&gif));
    }

    #[test]
    fn is_rust_decodable_rejects_animation_heic_avif_and_garbage() {
        let dir = tempfile::tempdir().unwrap();

        // Animated WebP: VP8X with the animation flag set. The crate reads
        // still WebP but not animation, so this one still belongs to the
        // browser path.
        let animated = dir.path().join("anim.webp");
        std::fs::write(
            &animated,
            b"RIFF\x00\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x02\x00\x00\x00\x00\x00",
        )
        .unwrap();
        assert!(!is_rust_decodable(&animated));

        // The same extended form without animation is a still image.
        let still = dir.path().join("still.webp");
        std::fs::write(
            &still,
            b"RIFF\x00\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x08\x00\x00\x00\x00\x00",
        )
        .unwrap();
        assert!(is_rust_decodable(&still));

        // HEIC: starts with `\x00\x00\x00\x20ftypheic`
        let heic = dir.path().join("pic.heic");
        std::fs::write(&heic, b"\x00\x00\x00\x20ftypheic").unwrap();
        assert!(!is_rust_decodable(&heic));

        // AVIF: `\x00\x00\x00\x1cftypavif`
        let avif = dir.path().join("pic.avif");
        std::fs::write(&avif, b"\x00\x00\x00\x1cftypavif").unwrap();
        assert!(!is_rust_decodable(&avif));

        // Arbitrary garbage
        let junk = dir.path().join("junk.bin");
        std::fs::write(&junk, b"hello world, not an image").unwrap();
        assert!(!is_rust_decodable(&junk));

        // Missing file
        assert!(!is_rust_decodable(&dir.path().join("does-not-exist")));

        // Too-short file (<6 bytes)
        let tiny = dir.path().join("tiny.bin");
        std::fs::write(&tiny, b"abc").unwrap();
        assert!(!is_rust_decodable(&tiny));
    }

    // ─── Decode limits (SPEC_THUMBNAILS.md, П11) ───────────────────────────

    /// A picture one pixel past 8192 × 8192 is over the limit of `image`,
    /// and on macOS it stays Rust's: ImageIO reduces it (П11). The browser is
    /// never asked for it, even while its preview is a placeholder, because it
    /// would decode it whole. Before 29.11.2026 the browser built it.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_picture_over_the_pixel_limit_is_never_the_browsers() {
        let dir = tempfile::tempdir().unwrap();
        let huge = dir.path().join("huge.png");
        std::fs::write(&huge, png_claiming(8192, 8193)).unwrap();
        let preview = dir.path().join("huge.jpg");
        generate_text_thumbnail(Some("huge"), "", &preview).unwrap();

        assert_eq!(
            decode_limit_breach(&huge),
            Some(DecodeLimitError::TooManyPixels {
                path: huge.clone(),
                width: 8192,
                height: 8193,
            })
        );
        assert!(is_rust_decodable(&huge));
        assert!(!browser_rebuilds(&huge, PreviewMediaKind::Image));
        assert!(!browser_may_decode(&huge, PreviewMediaKind::Image));
        assert!(
            !waits_for_browser(&preview, GeneratorEpoch::AllCurrent, &huge, PreviewMediaKind::Image),
            "a placeholder over a picture over the limit waits for nobody"
        );
    }

    /// The size the user's largest picture has (18086 × 14324, 259 Mp) read
    /// from a JPEG header: past the 16 384 side the JPEG reader stops at by
    /// default, and far past the pixel limit. Rust builds it on macOS.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_jpeg_over_the_pixel_limit_stays_with_rust() {
        let dir = tempfile::tempdir().unwrap();
        let roses = dir.path().join("roses.jpg");
        std::fs::write(&roses, jpeg_claiming(18086, 14324)).unwrap();

        assert_eq!(
            crate::storage::media_dimensions::extract_image_dimensions(&roses),
            Some((18086, 14324))
        );
        assert!(is_rust_decodable(&roses));
        assert!(!browser_rebuilds(&roses, PreviewMediaKind::Image));
    }

    /// A picture file past 512 MiB is not read into memory by `image`; ImageIO
    /// reduces it instead. The file is sparse: it takes no room on disk.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_picture_file_over_the_byte_limit_is_reduced_by_the_system_decoder() {
        let dir = tempfile::tempdir().unwrap();
        let padded = dir.path().join("padded.png");
        std::fs::write(&padded, png_claiming(1, 1)).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&padded)
            .unwrap()
            .set_len(MAX_DECODE_FILE_BYTES + 1)
            .unwrap();

        assert_eq!(
            decode_limit_breach(&padded),
            Some(DecodeLimitError::FileTooLarge {
                path: padded.clone(),
                bytes: MAX_DECODE_FILE_BYTES + 1,
            })
        );
        assert!(is_rust_decodable(&padded));
        let PreviewDimensions { width, height } =
            generate_thumbnail(&padded, &dir.path().join("padded.jpg"), DEFAULT_MAX_SIZE).unwrap();
        assert_eq!((width, height), (1, 1));
    }

    /// The variable naming the picture [`build_the_measured_preview`] reduces.
    #[cfg(target_os = "macos")]
    const MEASURED_PICTURE: &str = "MINE_TEST_MEASURED_PICTURE";

    /// Run in a process of its own by
    /// `a_picture_over_the_pixel_limit_is_reduced_within_its_memory_budget`:
    /// builds the preview of one picture and reports the peak physical
    /// footprint of the process. Without the variable it does nothing.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "a measurement run in its own process by the memory budget test"]
    fn build_the_measured_preview() {
        let Some(source) = std::env::var_os(MEASURED_PICTURE) else {
            return;
        };
        let source = std::path::PathBuf::from(source);
        let PreviewDimensions { width, height } =
            generate_thumbnail(&source, &source.with_extension("preview"), DEFAULT_MAX_SIZE)
                .expect("the preview is built");
        // SAFETY: `info` is a `rusage_info_v4`, the flavour asked for.
        let peak = unsafe {
            let mut info = std::mem::zeroed::<libc::rusage_info_v4>();
            let status = libc::proc_pid_rusage(
                libc::getpid(),
                libc::RUSAGE_INFO_V4,
                (&raw mut info).cast(),
            );
            assert_eq!(status, 0, "proc_pid_rusage");
            info.ri_lifetime_max_phys_footprint
        };
        println!("measured-preview={width}x{height}");
        println!("measured-peak-footprint={peak}");
    }

    /// SPEC_THUMBNAILS.md, П11: a picture over the pixel limit gets its
    /// preview without being decoded whole. A real JPEG of 16384 × 8192
    /// (134 Mp) takes 384 MiB decoded whole as RGB; its preview is built here
    /// in a process whose whole peak stays under 128 MiB (ImageIO measured
    /// 24 MB for it, 29.11.2026). The measurement runs in a process of its
    /// own, so the other tests do not count, started from a link to this test
    /// binary in a folder of its own: run from `target/debug/deps`, the
    /// process's main bundle is that folder of some 200 000 files, and the
    /// first ImageIO call spends 110 MB and seconds on looking through it.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_picture_over_the_pixel_limit_is_reduced_within_its_memory_budget() {
        const BUDGET: u64 = 128 * 1024 * 1024;
        let dir = tempfile::tempdir().unwrap();
        let picture = dir.path().join("wide.jpg");
        std::fs::write(&picture, grey_jpeg(16384, 8192)).unwrap();
        assert!(decode_limit_breach(&picture).is_some(), "the picture is over the limit");

        let module = module_path!().split_once("::").expect("a crate path").1;
        let runner_dir = tempfile::tempdir().unwrap();
        let runner = runner_dir.path().join("measure");
        let binary = std::env::current_exe().unwrap();
        if std::fs::hard_link(&binary, &runner).is_err() {
            std::fs::copy(&binary, &runner).unwrap();
        }
        let output = std::process::Command::new(&runner)
            .args([
                &format!("{module}::build_the_measured_preview"),
                "--exact",
                "--ignored",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(MEASURED_PICTURE, &picture)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success(),
            "the measured build failed: {stdout}{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let reported = |key: &str| {
            stdout
                .lines()
                .find_map(|line| line.split_once(key).map(|(_, value)| value))
                .unwrap_or_else(|| panic!("no {key} in {stdout}"))
                .to_string()
        };
        assert_eq!(reported("measured-preview="), "640x320");
        let peak: u64 = reported("measured-peak-footprint=").parse().unwrap();
        assert!(
            peak < BUDGET,
            "building the preview took {peak} bytes at its peak, over {BUDGET}"
        );

        let preview = picture.with_extension("preview");
        assert_eq!(preview_origin(&preview), Some(PreviewOrigin::Picture));
        let decoded = image::ImageReader::open(&preview)
            .unwrap()
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert_eq!(decoded.dimensions(), (640, 320));
        let pixel = decoded.to_rgb8().get_pixel(320, 160).0;
        assert!(
            pixel.iter().all(|channel| channel.abs_diff(128) <= 3),
            "the preview is the picture's grey, not {pixel:?}"
        );
    }

    /// An element whose picture is over the limit gets a picture of it from
    /// its first pass, not a text placeholder waiting for the browser.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_element_with_a_picture_over_the_limit_gets_a_picture_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(dir.path().join("wide.jpg"), grey_jpeg(8208, 8192)).unwrap();
        let element = make_media_element("wide", "wide.jpg");
        std::fs::write(vault.element_path("wide"), "---\n---\n").unwrap();

        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Image);
        let preview = vault.thumb_path("wide");
        assert_eq!(preview_origin(&preview), Some(PreviewOrigin::Picture));
        assert!(is_finished_picture(&preview, GeneratorEpoch::AllCurrent));
        assert!(vault.thumb_level_path("wide", ThumbLevel::Micro).is_file());
    }

    /// The limit itself is Rust's: 8192 × 8192 exactly stays decodable.
    #[test]
    fn a_picture_at_the_pixel_limit_stays_with_rust() {
        let dir = tempfile::tempdir().unwrap();
        let square = dir.path().join("square.png");
        std::fs::write(&square, png_claiming(8192, 8192)).unwrap();
        let tall = dir.path().join("tall.jpg");
        std::fs::write(&tall, jpeg_claiming(4096, 16384)).unwrap();

        assert!(is_rust_decodable(&square));
        assert!(is_rust_decodable(&tall));
        assert_eq!(decode_limit_breach(&square), None);
    }

    #[test]
    fn find_first_local_media_reads_wikilink_image() {
        let body = "intro\n\n![[Title (image 1).jpg]]\n\nmore";
        assert_eq!(
            find_first_local_media(body, is_image_ext),
            Some("Title (image 1).jpg".to_string())
        );
    }

    #[test]
    fn find_first_local_media_reads_wikilink_with_alt() {
        let body = "![[Title (image 1).jpg|caption]]";
        assert_eq!(
            find_first_local_media(body, is_image_ext),
            Some("Title (image 1).jpg".to_string())
        );
    }

    #[test]
    fn find_first_local_media_reads_mixed_markdown_and_wikilink_in_order() {
        let body = "![](legacy.png)\n\n![[Later (image 1).jpg]]";
        assert_eq!(
            find_first_local_media(body, is_image_ext),
            Some("legacy.png".to_string())
        );
    }

    #[test]
    fn find_first_local_media_any_preserves_video_first_order() {
        let body = "![[Title (video 1).mp4]]\n\n![[Title (image 1).jpg]]";
        assert_eq!(
            find_first_local_media_any(body),
            Some(("Title (video 1).mp4".to_string(), "video"))
        );
    }

    #[test]
    fn generate_for_element_resolves_obsidian_attachment_by_basename() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::create_dir_all(dir.path().join("Библиотека/images/images")).unwrap();
        create_test_image(&dir.path().join("Библиотека/images/images/01.jpg"), 120, 80);
        let element = make_article("Библиотека/Азбука", "![[01.jpg]]");

        let source = generate_for_element(&element, &vault);

        assert_eq!(source, ThumbSource::Image);
        assert!(vault.thumb_path("Библиотека/Азбука").exists());
    }

    #[test]
    fn generate_for_element_article_with_non_decodable_webp_falls_back_to_text() {
        // Article embeds a WebP file that Rust's image crate cannot decode
        // (VP8X with alpha, animation, etc). The cascade must NOT attempt
        // Rust decode — instead it should fall through to the text
        // placeholder. Phase 2 (WebView upgrade) will overwrite the
        // placeholder with a real decoded JPEG later.
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        // Write a file with WebP magic bytes (RIFF....WEBP) — is_rust_decodable
        // must reject it on content sniff, regardless of extension.
        let webp_path = dir.path().join("webp-article-img0.webp");
        std::fs::write(&webp_path, b"RIFF\x00\x00\x00\x00WEBPVP8X\x00\x00").unwrap();

        let element = make_article(
            "webp-article",
            "Article with unsupported image:\n\n![](webp-article-img0.webp)\n\nEnd.",
        );

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Text);

        let thumb_path = vault.thumb_path("webp-article");
        assert!(thumb_path.exists());

        // Text placeholder is PNG (transparent background for dark-mode invert)
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Png));
    }

    #[test]
    fn generate_for_element_media_avif_empty_body_writes_fallback_label_placeholder() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let avif_path = dir.path().join("Opal Camera.avif");
        std::fs::write(&avif_path, b"\x00\x00\x00\x1cftypavif\x00\x00").unwrap();

        let element = make_media_element("Opal Camera", "Opal Camera.avif");

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Text);

        let thumb_path = vault.thumb_path("Opal Camera");
        assert!(thumb_path.exists());
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Png));
    }

    #[test]
    fn generate_for_element_article_with_wikilink_image_returns_image() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let image_path = dir.path().join("Title (image 1).jpg");
        create_test_image(&image_path, 120, 80);

        let element = make_article(
            "Human Readable Title",
            "Article with image\n\n![[Title (image 1).jpg]]\n",
        );

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Image);

        let thumb_path = vault.thumb_path("Human Readable Title");
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Jpeg));
    }

    #[test]
    fn generate_for_element_article_with_two_wikilink_images_uses_first_image_jpeg() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        create_test_image(&dir.path().join("First (image 1).jpg"), 120, 80);
        create_test_image(&dir.path().join("Second (image 2).jpg"), 90, 90);

        let element = make_article(
            "Human Readable Title",
            "![[First (image 1).jpg]]\n\n![[Second (image 2).jpg]]",
        );

        let source = generate_for_element(&element, &vault);
        assert_eq!(source, ThumbSource::Image);

        let thumb_path = vault.thumb_path("Human Readable Title");
        assert_eq!(files::image_type(&thumb_path), Some(ImageType::Jpeg));
    }

    // ─── Provenance (rule П7) ──────────────────────────────────────────────

    /// The placeholder records what it is, and the record is valid PNG: the
    /// decoder that builds its levels still reads it.
    #[test]
    fn a_text_placeholder_records_that_it_is_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.jpg");
        generate_text_thumbnail(Some("Note"), "Body text", &path).unwrap();

        assert_eq!(files::image_type(&path), Some(ImageType::Png));
        assert_eq!(preview_origin(&path), Some(PreviewOrigin::TextPlaceholder));
        assert!(!is_finished_picture(&path, GeneratorEpoch::AllCurrent));
        image::ImageReader::open(&path)
            .unwrap()
            .with_guessed_format()
            .unwrap()
            .decode()
            .expect("the placeholder record keeps the PNG valid");
    }

    /// A transparent picture is PNG too (rule П6), yet it is finished: the
    /// format does not decide, the record does.
    #[test]
    fn a_png_or_jpeg_picture_is_finished_and_nothing_else_is_a_preview() {
        let dir = tempfile::tempdir().unwrap();
        let transparent = dir.path().join("logo.png");
        image::RgbaImage::from_pixel(32, 32, image::Rgba([10, 20, 30, 0]))
            .save_with_format(&transparent, image::ImageFormat::Png)
            .unwrap();
        let png = dir.path().join("logo.thumb.jpg");
        generate_thumbnail(&transparent, &png, 64).unwrap();
        assert_eq!(files::image_type(&png), Some(ImageType::Png));
        assert_eq!(preview_origin(&png), Some(PreviewOrigin::Picture));
        assert!(is_finished_picture(&png, GeneratorEpoch::AllCurrent));

        let jpeg = dir.path().join("photo.jpg");
        create_test_image(&jpeg, 20, 20);
        assert_eq!(preview_origin(&jpeg), Some(PreviewOrigin::Picture));

        let gif = dir.path().join("anim.jpg");
        std::fs::write(&gif, b"GIF89a\x01\x00\x01\x00").unwrap();
        assert_eq!(preview_origin(&gif), None);
        assert_eq!(preview_origin(&dir.path().join("missing.jpg")), None);
        assert!(!is_finished_picture(&dir.path().join("missing.jpg"), GeneratorEpoch::AllCurrent));
    }

    /// SPEC_THUMBNAILS.md, П10: a preview a power loss emptied, cut short,
    /// in its header or after it, or left at its full length without its
    /// last bytes is no preview, whatever wrote it; the sweep finds it
    /// invalid. The same bytes whole are the preview again.
    #[test]
    fn a_preview_cut_short_is_no_preview() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.png");
        create_test_image(&source, 200, 120);
        let picture = dir.path().join("picture.jpg");
        generate_thumbnail(&source, &picture, 64).unwrap();
        let transparent = dir.path().join("transparent.jpg");
        image::RgbaImage::from_pixel(32, 32, image::Rgba([10, 20, 30, 0]))
            .save_with_format(&source, image::ImageFormat::Png)
            .unwrap();
        generate_thumbnail(&source, &transparent, 64).unwrap();
        let placeholder = dir.path().join("placeholder.jpg");
        generate_text_thumbnail(Some("Note"), "Body text", &placeholder).unwrap();

        for (path, origin, state) in [
            (&picture, PreviewOrigin::Picture, ThumbDiskState::Jpeg),
            (&transparent, PreviewOrigin::Picture, ThumbDiskState::Png),
            (&placeholder, PreviewOrigin::TextPlaceholder, ThumbDiskState::Png),
        ] {
            let whole = std::fs::read(path).unwrap();
            assert_eq!(preview_origin(path), Some(origin));
            assert_eq!(preview_origin_of(&whole), Some(origin));
            for kept in [0, 2, 20, 60, whole.len() / 2, whole.len() - 1] {
                std::fs::write(path, &whole[..kept]).unwrap();
                let name = format!("{} with {kept} of {} bytes", path.display(), whole.len());
                assert_eq!(preview_origin(path), None, "{name}");
                assert_eq!(preview_origin_of(&whole[..kept]), None, "{name}");
                assert_eq!(
                    preview_readiness(path, GeneratorEpoch::AllCurrent),
                    PreviewReadiness::Absent,
                    "{name}"
                );
                assert_eq!(thumb_disk_state(path), ThumbDiskState::Invalid, "{name}");
            }
            for lost in [2, 64] {
                let mut bytes = whole.clone();
                let kept = bytes.len() - lost.min(bytes.len());
                bytes[kept..].fill(0);
                std::fs::write(path, &bytes).unwrap();
                let name = format!("{} without its last {lost} bytes", path.display());
                assert_eq!(preview_origin(path), None, "{name}");
                assert_eq!(preview_origin_of(&bytes), None, "{name}");
                assert_eq!(thumb_disk_state(path), ThumbDiskState::Invalid, "{name}");
            }
            std::fs::write(path, &whole).unwrap();
            assert_eq!(preview_origin(path), Some(origin));
            assert_eq!(thumb_disk_state(path), state);
        }
    }

    /// A file of the cache is written whole or not at all, and leaves no
    /// temporary file beside it.
    #[test]
    fn preview_bytes_are_written_in_place_of_what_was_there() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("Elements").join("thumb.jpg");
        write_preview_bytes(&dest, b"first").unwrap();
        write_preview_bytes(&dest, b"second and longer").unwrap();

        assert_eq!(std::fs::read(&dest).unwrap(), b"second and longer");
        let names: Vec<_> = std::fs::read_dir(dest.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["thumb.jpg"]);
    }

    /// The record is the standard checksum PNG readers verify.
    #[test]
    fn the_png_checksum_matches_the_reference_value() {
        assert_eq!(png_crc(b"IEND"), 0xAE42_6082);
    }

    // ── Generator version (П8) ───────────────────────────────────────────

    /// Move a file an hour back, as if an earlier generator had written it.
    fn backdate(path: &Path) {
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(3600))
            .unwrap();
    }

    /// The cache as an earlier version left it: its marker names version 7
    /// and every file in it was written before this generator took over.
    fn written_by_version_7(vault: &VaultLayout, previews: &[&Path]) {
        std::fs::write(vault.thumbs_dir().join(GENERATOR_MARKER), "7").unwrap();
        for preview in previews {
            backdate(preview);
        }
    }

    fn transparent_png(path: &Path) {
        image::RgbaImage::from_fn(32, 24, |x, _| {
            image::Rgba([200, 40, 90, if x < 16 { 0 } else { 255 }])
        })
        .save_with_format(path, image::ImageFormat::Png)
        .unwrap();
    }

    /// A placeholder from before the placeholder record: PNG ink on a
    /// transparent ground and nothing to say what it is.
    fn recordless_placeholder(path: &Path) {
        transparent_png(path);
        assert_eq!(preview_origin(path), Some(PreviewOrigin::Picture));
    }

    /// Е5.15: a marker that could not be written left the cache of the old
    /// version, and the function answered that it adopted the new one: every
    /// preview, the ones just rebuilt included, stayed outdated, and every
    /// pass rebuilt them all again. The adoption holds in this process
    /// whether the marker took it or not.
    #[test]
    fn a_marker_that_cannot_be_written_does_not_outdate_every_new_preview() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let full = vault.thumb_path("photo");
        create_test_image(&full, 40, 30);
        written_by_version_7(&vault, &[&full]);
        let marker = vault.thumbs_dir().join(GENERATOR_MARKER);
        let immutable = |set: bool| {
            let path = std::ffi::CString::new(marker.as_os_str().as_encoded_bytes()).unwrap();
            let flags = if set { libc::UF_IMMUTABLE } else { 0 };
            // SAFETY: `path` is a NUL-terminated path the call only reads.
            assert_eq!(unsafe { libc::chflags(path.as_ptr(), flags) }, 0);
        };
        immutable(true);

        let adopted = adopt_generator_version(&vault);
        create_test_image(&full, 40, 30);
        let epoch = GeneratorEpoch::read(&vault);
        let marker_text = std::fs::read_to_string(&marker).unwrap();
        immutable(false);

        assert_eq!(marker_text, "7", "the marker could not be written");
        assert!(adopted.is_err(), "an unrecorded version was answered as adopted");
        assert_eq!(preview_readiness(&full, epoch), PreviewReadiness::Finished);
    }

    #[test]
    fn a_version_change_deletes_no_preview_and_outdates_every_earlier_one() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let full = vault.thumb_path("photo");
        let micro = vault.thumb_level_path("photo", ThumbLevel::Micro);
        create_test_image(&full, 40, 30);
        create_test_image(&micro, 8, 6);
        let before = std::fs::read(&full).unwrap();
        written_by_version_7(&vault, &[&full, &micro]);
        assert_eq!(GeneratorEpoch::read(&vault), GeneratorEpoch::NoneCurrent);

        assert!(adopt_generator_version(&vault).unwrap());

        assert_eq!(std::fs::read(&full).unwrap(), before, "the old preview stays");
        assert!(micro.is_file(), "its levels stay too");
        let epoch = GeneratorEpoch::read(&vault);
        assert!(matches!(epoch, GeneratorEpoch::Since(_)));
        assert_eq!(preview_readiness(&full, epoch), PreviewReadiness::Outdated);
        assert!(!is_finished_picture(&full, epoch));

        // Whatever is written from now on is the current generator's.
        create_test_image(&full, 40, 30);
        assert_eq!(preview_readiness(&full, epoch), PreviewReadiness::Finished);
        assert!(!adopt_generator_version(&vault).unwrap(), "adopted once");
    }

    #[test]
    fn a_first_cache_and_the_version_8_marker_count_every_preview_as_current() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let full = vault.thumb_path("photo");
        create_test_image(&full, 40, 30);
        backdate(&full);

        assert_eq!(GeneratorEpoch::read(&vault), GeneratorEpoch::AllCurrent);
        assert!(adopt_generator_version(&vault).unwrap(), "the first cache gets its marker");
        assert_eq!(GeneratorEpoch::read(&vault), GeneratorEpoch::AllCurrent);
        assert!(is_finished_picture(&full, GeneratorEpoch::read(&vault)));

        // The version-8 migration emptied the cache and wrote "8" alone.
        std::fs::write(vault.thumbs_dir().join(GENERATOR_MARKER), "8").unwrap();
        assert_eq!(GeneratorEpoch::read(&vault), GeneratorEpoch::AllCurrent);
        assert!(!adopt_generator_version(&vault).unwrap());
    }

    #[test]
    fn a_moment_ahead_of_the_clock_is_brought_back() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let ahead = SystemTime::now() + Duration::from_secs(86_400);
        let nanos = ahead.duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        std::fs::write(
            vault.thumbs_dir().join(GENERATOR_MARKER),
            format!("{GENERATOR_VERSION}\n{nanos}\n"),
        )
        .unwrap();

        assert!(adopt_generator_version(&vault).unwrap());

        let GeneratorEpoch::Since(since) = GeneratorEpoch::read(&vault) else {
            panic!("the marker keeps its moment");
        };
        assert!(since <= SystemTime::now());
    }

    /// Rust rebuilds an outdated picture of media it decodes, in place.
    #[test]
    fn an_outdated_picture_of_decodable_media_is_rebuilt_and_becomes_finished() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        create_test_image(&dir.path().join("photo.png"), 80, 60);
        let element = make_media_element("photo", "photo.png");
        let thumb = vault.thumb_path("photo");
        recordless_placeholder(&thumb);
        written_by_version_7(&vault, &[&thumb]);
        adopt_generator_version(&vault).unwrap();
        let epoch = GeneratorEpoch::read(&vault);
        let upgrade = preview_plan::resolve_upgrade_media(
            &vault,
            preview_plan::PreviewUpgradeInput {
                slug: "photo",
                media_file: Some("photo.png"),
                thumbnail: None,
                media_urls: None,
                first_image: None,
                preview_manifest: None,
            },
        );
        assert_eq!(preview_readiness(&thumb, epoch), PreviewReadiness::Outdated);

        let source = rebuild_outdated_with_resolver(
            &element,
            &mut media_refs::MediaResolver::new(&vault),
            upgrade.as_ref(),
        );

        assert_eq!(source, ThumbSource::Image);
        assert_eq!(preview_readiness(&thumb, epoch), PreviewReadiness::Finished);
        assert!(vault.thumb_level_path("photo", ThumbLevel::Micro).is_file());
    }

    /// An outdated picture of media only the browser decodes is not Rust's to
    /// rebuild, and a text placeholder must never take its place.
    #[test]
    fn an_outdated_picture_of_browser_only_media_stays_for_the_browser() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(
            dir.path().join("logo.avif"),
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();
        let element = make_media_element("logo", "logo.avif");
        let thumb = vault.thumb_path("logo");
        transparent_png(&thumb);
        let before = std::fs::read(&thumb).unwrap();
        written_by_version_7(&vault, &[&thumb]);
        adopt_generator_version(&vault).unwrap();
        let epoch = GeneratorEpoch::read(&vault);
        let mut resolver = media_refs::MediaResolver::new(&vault);
        let upgrade = preview_plan::resolve_upgrade_media_with(
            &mut resolver,
            preview_plan::PreviewUpgradeInput {
                slug: "logo",
                media_file: Some("logo.avif"),
                thumbnail: None,
                media_urls: None,
                first_image: None,
                preview_manifest: None,
            },
        )
        .expect("the AVIF is the browser's source");
        assert!(waits_for_browser(&thumb, epoch, &upgrade.path, upgrade.kind));

        let source = rebuild_outdated_with_resolver(&element, &mut resolver, Some(&upgrade));

        assert_eq!(source, ThumbSource::None);
        assert_eq!(std::fs::read(&thumb).unwrap(), before, "the outdated picture stays");
        assert_eq!(preview_readiness(&thumb, epoch), PreviewReadiness::Outdated);
    }

    /// A Rust decode that fails leaves the outdated picture, not a placeholder.
    #[test]
    fn a_failed_rebuild_keeps_the_outdated_picture() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(dir.path().join("broken.jpg"), b"\xff\xd8\xffnot a picture at all").unwrap();
        let element = make_media_element("broken", "broken.jpg");
        let thumb = vault.thumb_path("broken");
        create_test_image(&thumb, 40, 30);
        let before = std::fs::read(&thumb).unwrap();
        written_by_version_7(&vault, &[&thumb]);
        adopt_generator_version(&vault).unwrap();
        let mut resolver = media_refs::MediaResolver::new(&vault);
        let upgrade = preview_plan::resolve_upgrade_media_with(
            &mut resolver,
            preview_plan::PreviewUpgradeInput {
                slug: "broken",
                media_file: Some("broken.jpg"),
                thumbnail: None,
                media_urls: None,
                first_image: None,
                preview_manifest: None,
            },
        );

        let source = rebuild_outdated_with_resolver(&element, &mut resolver, upgrade.as_ref());

        assert_eq!(source, ThumbSource::None);
        assert_eq!(std::fs::read(&thumb).unwrap(), before);
    }

    /// The trap the version check exists for: a placeholder from before the
    /// placeholder record reads as a picture. On an element without media it is
    /// outdated, never finished, and is baked again with its record.
    #[test]
    fn a_recordless_placeholder_of_a_text_element_is_baked_again_with_its_record() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let element = make_article("note", "Some text");
        let thumb = vault.thumb_path("note");
        recordless_placeholder(&thumb);
        written_by_version_7(&vault, &[&thumb]);
        adopt_generator_version(&vault).unwrap();
        let epoch = GeneratorEpoch::read(&vault);
        assert!(!is_finished_picture(&thumb, epoch));

        let source =
            rebuild_outdated_with_resolver(&element, &mut media_refs::MediaResolver::new(&vault), None);

        assert_eq!(source, ThumbSource::Text);
        assert_eq!(preview_readiness(&thumb, epoch), PreviewReadiness::Placeholder);
    }

    // ─── Video frames from AVFoundation (29.11.2026) ─────────────────────────

    /// 64×36, H.264 High with B-frames, dark grey (RGB 20) for its 3 seconds,
    /// as the 23 screen recordings of dark interfaces whose frames openh264
    /// refused: it decoded only the I- and P-frames of the first second,
    /// all below the near-black threshold.
    const DARK_H264_HIGH: &[u8] = include_bytes!("fixtures/dark-h264-high.mp4");
    /// 64×36 HEVC (`hvc1`), green (48, 192, 96), 3 seconds.
    const GREEN_HEVC: &[u8] = include_bytes!("fixtures/green-hevc.mp4");
    /// Coded 64×36, red over blue, with a display matrix that turns it by
    /// 90°: shown as 36×64, red and blue side by side.
    const RED_OVER_BLUE_ROTATED: &[u8] = include_bytes!("fixtures/red-over-blue-rotated.mp4");
    /// 64×36 H.264 High with B-frames: black for 0.7 s, then light grey.
    const FADE_IN_H264_HIGH: &[u8] = include_bytes!("fixtures/fade-in-h264-high.mp4");

    fn video_frame_of(bytes: &[u8]) -> (PreviewDimensions, RgbImage) {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("clip.mp4");
        std::fs::write(&source, bytes).unwrap();
        let dest = dir.path().join("clip.jpg");
        let dimensions = generate_video_thumbnail(&source, &dest, DEFAULT_MAX_SIZE).unwrap();
        assert_eq!(files::image_type(&dest), Some(ImageType::Jpeg));
        (dimensions, image::open(&dest).unwrap().to_rgb8())
    }

    /// Within 40 of each channel: the clips are YUV 4:2:0 at a low bit rate,
    /// and the frame passes the colour conversion of the decoder and JPEG.
    fn near(pixel: image::Rgb<u8>, want: [u8; 3]) -> bool {
        pixel.0.iter().zip(want).all(|(got, want)| got.abs_diff(want) <= 40)
    }

    /// A dark video is a picture of itself: its frame, not the element's text.
    #[test]
    fn a_dark_h264_high_video_gives_its_dark_frame() {
        let (dimensions, frame) = video_frame_of(DARK_H264_HIGH);

        assert_eq!((dimensions.width, dimensions.height), (64, 36));
        let mean = crate::storage::system_video::mean_value(&frame);
        assert!(mean < crate::storage::system_video::NEAR_BLACK_MEAN, "a dark frame, mean {mean}");
        assert!(near(*frame.get_pixel(32, 18), [20, 20, 20]), "{:?}", frame.get_pixel(32, 18));
    }

    #[test]
    fn an_hevc_video_gives_its_frame() {
        let (dimensions, frame) = video_frame_of(GREEN_HEVC);

        assert_eq!((dimensions.width, dimensions.height), (64, 36));
        assert!(near(*frame.get_pixel(32, 18), [48, 192, 96]), "{:?}", frame.get_pixel(32, 18));
    }

    #[test]
    fn a_turned_video_gives_its_frame_as_it_is_shown() {
        let (dimensions, frame) = video_frame_of(RED_OVER_BLUE_ROTATED);

        assert_eq!((dimensions.width, dimensions.height), (36, 64), "portrait, as shown");
        let (left, right) = (*frame.get_pixel(4, 32), *frame.get_pixel(31, 32));
        let red = [255, 0, 0];
        let blue = [0, 0, 255];
        assert!(
            (near(left, red) && near(right, blue)) || (near(left, blue) && near(right, red)),
            "red and blue side by side: {left:?}, {right:?}"
        );
        assert_eq!(
            near(*frame.get_pixel(4, 4), red),
            near(*frame.get_pixel(4, 60), red),
            "one colour from top to bottom"
        );
    }

    /// A black opening is passed over: 0.1 and 0.5 s are black, 1 s is not.
    #[test]
    fn a_black_opening_gives_the_first_frame_that_is_not_near_black() {
        let (_, frame) = video_frame_of(FADE_IN_H264_HIGH);

        assert!(near(*frame.get_pixel(32, 18), [224, 224, 224]), "{:?}", frame.get_pixel(32, 18));
    }

    /// A large frame is reduced to the preview's side and keeps its shape.
    #[test]
    fn a_video_frame_is_no_larger_than_the_preview() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("clip.mp4");
        std::fs::write(&source, GREEN_HEVC).unwrap();
        let dest = dir.path().join("clip.jpg");

        let dimensions = generate_video_thumbnail(&source, &dest, 32).unwrap();

        assert_eq!((dimensions.width, dimensions.height), (32, 18));
    }

    /// The element of a dark video post gets the video's frame from the
    /// cascade, where until 29.11.2026 it got its text.
    #[test]
    fn a_post_with_a_dark_video_gets_the_frame_and_not_its_text() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(dir.path().join("night (video 1).mp4"), DARK_H264_HIGH).unwrap();
        let element = make_article("night", "good night\n\n![[night (video 1).mp4]]\n");

        assert_eq!(generate_for_element(&element, &vault), ThumbSource::Video);
        assert_eq!(preview_origin(&vault.thumb_path("night")), Some(PreviewOrigin::Picture));
    }
}
