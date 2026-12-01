// Thumbnail commands: WebView ↔ Rust bridge for the two-phase pipeline.
//
// Phase 2 (see SPEC_THUMBNAILS.md) runs decoded JPEG or PNG bytes back from
// a Web Worker in the frontend into the vault cache via `save_thumb`, and
// enumerates pending upgrades at startup via `list_pending_thumb_upgrades`.
//
// Contract: SPEC_THUMBNAILS.md#contracts

use serde::Serialize;
use std::borrow::Cow;
use std::path::PathBuf;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, State};

use crate::commands::state::{
    read_owned_projection, schedule_preview_reconcile, AppState, CommandError,
};
use crate::domain::vault::validate_slug;
use crate::storage::media_refs::MediaResolver;
use crate::storage::preview_plan::{
    resolve_upgrade_media_with, PreviewMediaKind, ResolvedPreviewMedia,
};
use crate::storage::{db, index, thumbnails};

// ─── Types ──────────────────────────────────────────────────────────────────

/// One entry in the startup upgrade queue. Describes an element whose current
/// on-disk thumb is a text placeholder (PNG) but whose element metadata or
/// body references an embedded media file that a browser decoder can
/// render.
#[derive(Debug, Clone, Serialize)]
pub struct ThumbUpgradeRequest {
    pub slug: String,
    /// Absolute path to the media file on disk. Frontend uses
    /// `convertFileSrc` to turn it into an `asset://` URL that `fetch()`
    /// can pull into the worker.
    #[serde(rename = "mediaPath")]
    pub media_path: String,
    /// `"image"` or `"video"` — tells the worker which decoder branch to
    /// use (`createImageBitmap` vs `<video>` frame capture).
    pub kind: String,
    /// Per-video gallery tile posters to (re)generate for this element, batched
    /// into the element's request so one upgrade pass decodes every video the
    /// element needs. Empty for non-gallery elements. Each is decoded by the
    /// browser and saved via `save_tile_poster`. Note `slug`/`media_path`
    /// above may be empty when only tile posters are missing (the element thumb
    /// is already a finished picture); the frontend skips an empty
    /// `media_path`.
    #[serde(rename = "tilePosters")]
    pub tile_posters: Vec<TilePosterUpgrade>,
    /// The state of `media_path` when the request was made
    /// ([`media_revision`]); the browser hands it back with the picture, so
    /// a decode of a file that changed since is not written (Е2.20). Empty
    /// without a media path.
    pub revision: String,
}

/// The state of a media file a browser decode starts from: its size and
/// modification time. A file replaced, or an element that moved to another file,
/// gives another revision (SPEC_DEEP_AUDIT.md, Е2.20).
pub(crate) fn media_revision(path: &std::path::Path) -> String {
    let Ok(metadata) = std::fs::metadata(path) else {
        return String::new();
    };
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_nanos());
    format!("{}:{modified}", metadata.len())
}

/// Whether a browser decode of `decoded` (its media path and revision, as
/// the request carried them) is still the element's picture to write: the element
/// still takes its preview from that file, and the file has not changed
/// since. A decode from before carries neither and is written as before.
fn decode_is_current(decoded: Option<(&str, &str)>, current: Option<&std::path::Path>) -> bool {
    let Some((path, revision)) = decoded else {
        return true;
    };
    current.is_some_and(|current| current == std::path::Path::new(path) && media_revision(current) == revision)
}

/// One per-video gallery tile poster to generate via the browser.
#[derive(Debug, Clone, Serialize)]
pub struct TilePosterUpgrade {
    /// Destination poster filename (`<media-stem>.jpg`) — the exact value
    /// carried in the tile's `preview_path`. Saved via `save_tile_poster`.
    #[serde(rename = "posterName")]
    pub poster_name: String,
    #[serde(rename = "mediaPath")]
    pub media_path: String,
    /// `"image"` or `"video"`, selecting the browser decoder branch.
    pub kind: String,
}

// ─── Commands ───────────────────────────────────────────────────────────────

/// Write a thumbnail the browser decoded for `slug` into the vault cache.
///
/// Called by the frontend after a Web Worker decodes a media file that
/// Rust's `image` crate can't handle (animated WebP, HEIC, AVIF, HEVC video
/// frame, …). The worker does the actual decode via `createImageBitmap`
/// / `<video>` and encodes by content, as Rust does (rule П6): PNG for a
/// picture that uses its alpha channel, JPEG otherwise. Either is a finished
/// picture; neither carries the text placeholder record (rule П7).
///
/// Transport: the picture travels as the raw IPC request body
/// (`application/octet-stream`), not a JSON number array, so a 40–80 KB
/// thumb no longer inflates ~4x into a JSON payload the main thread has to
/// build and Rust has to parse. `slug` rides in the percent-encoded
/// `x-slug` header (see `decode_header`).
///
/// Preconditions enforced in code:
///   - Vault is open
///   - `slug` is a safe filename stem (`validate_slug`)
///   - `bytes` is a JPEG or a PNG picture, each recognised by its own
///     signature (`validate_picture_bytes`)
///
/// Writes atomically (temp file + rename) so a concurrent read of the
/// thumb from the sidebar never sees a half-written file. Emits
/// `thumb:updated { slug }` on success so any `<img>` element pointing
/// at `<slug>.jpg` can cache-bust itself.
#[tauri::command(async)]
pub fn save_thumb(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<(), CommandError> {
    let slug = decode_header(&request, "x-slug")?;
    let bytes = request_picture_bytes(&request)?;
    validate_thumb_write_request(&slug, &bytes)?;

    let vault = {
        let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
        // A picture from the page goes into the derived store (П22а).
        space.may_write()?;
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        vault_state
            .as_ref()
            .ok_or(CommandError::NoVault)?
            .vault
            .clone()
    };
    // The folder of elements does not move between the check below and the
    // write; a slug the move renamed has no media now, and its decode is
    // not written (SPEC_ELEMENT_NAMING.md, ЭН7.5).
    let _hold = crate::storage::element_folder::hold_shared(&vault)
        .map_err(|error| CommandError::Internal(format!("{error:#}")))?;
    let known = crate::storage::db::open_or_create(&vault.index_db_path())
        .and_then(|conn| crate::storage::index::slug_exists(&conn, &slug))
        .unwrap_or(true);
    if !known {
        log::info!("a browser decode of {slug} came for no element of the index; not written");
        return Ok(());
    }
    let thumb_path = vault.thumb_path(&slug);

    // A decode that started before the element's media changed is not written
    // over the picture of the media it has now (Е2.20): the decode of the
    // current media is asked for instead.
    let decoded = match (
        optional_header(&request, "x-media-path")?,
        optional_header(&request, "x-media-revision")?,
    ) {
        (Some(path), Some(revision)) => Some((path, revision)),
        _ => None,
    };
    let current = current_upgrade_media(&vault, &slug);
    if !decode_is_current(
        decoded.as_ref().map(|(path, revision)| (path.as_str(), revision.as_str())),
        current.as_ref().map(|media| media.path.as_path()),
    ) {
        log::info!("a browser decode of {slug} came after its media changed; not written");
        if let Some(media) = current {
            crate::commands::space_events::emit_to_lead(
                &app,
                vault.root(),
                "thumb:upgrade-requested",
                ThumbUpgradeRequest {
                    slug: slug.clone(),
                    revision: media_revision(&media.path),
                    media_path: media.path.to_string_lossy().into_owned(),
                    kind: media.kind.as_str().to_string(),
                    tile_posters: Vec::new(),
                },
            );
        }
        return Ok(());
    }

    if let Some(parent) = thumb_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| CommandError::Internal(format!("create thumbs dir: {}", e)))?;
    }

    thumbnails::write_preview_bytes(&thumb_path, &bytes)
        .map_err(|e| CommandError::Internal(format!("write decoded thumb: {e:#}")))?;

    // The WebView upgrade replaces the full thumbnail, so the reduced levels
    // beside it now describe the old picture. Rewriting them here keeps every
    // surface on the same image, whichever level it reads.
    thumbnails::generate_thumb_levels(&vault, &slug);

    let conn = db::open_or_create(&vault.index_db_path())
        .map_err(|e| CommandError::Internal(format!("open thumb metadata db: {e:#}")))?;
    index::sync_thumb_metadata(&conn, &slug, &thumb_path, Some(vault.root()))
        .map_err(|e| CommandError::Internal(format!("sync_thumb_metadata: {e:#}")))?;
    schedule_preview_reconcile(&app, vault.clone(), [slug.clone()], false)?;

    // save_thumb writes a picture, never a text placeholder.
    let _ = crate::commands::space_events::emit_to_vault(&app, &vault, 
        "thumb:updated",
        ThumbUpdatedPayload {
            path: vault.root().to_string_lossy().into_owned(),
            slug,
            is_text: false,
        },
    );
    Ok(())
}

fn validate_thumb_write_request(slug: &str, bytes: &[u8]) -> Result<(), CommandError> {
    validate_slug(slug).map_err(|e| CommandError::Internal(e.to_string()))?;
    validate_picture_bytes("save_thumb", bytes)
}

/// The bytes a browser upgrade may write: a JPEG or a PNG picture, each
/// recognised by its own signature (`mine_core::domain::media_type`). A PNG
/// carrying the text placeholder record is refused: the browser writes
/// pictures only, and a placeholder written here would read as one forever.
fn validate_picture_bytes(command: &str, bytes: &[u8]) -> Result<(), CommandError> {
    match thumbnails::preview_origin_of(bytes) {
        Some(thumbnails::PreviewOrigin::Picture) => Ok(()),
        Some(thumbnails::PreviewOrigin::TextPlaceholder) => Err(CommandError::Internal(format!(
            "{command}: bytes are a text placeholder, not a picture"
        ))),
        None => Err(CommandError::Internal(format!(
            "{command}: bytes are neither a JPEG nor a PNG"
        ))),
    }
}

// ─── Binary IPC transport ─────────────────────────────────────────────────────

/// Percent-decode an IPC metadata header value into its original Unicode string.
///
/// The picture rides in the raw request body, so metadata (slug, poster name)
/// travels in request headers instead. HTTP header values are ASCII-only, yet
/// slugs are routinely Unicode (Cyrillic, symbols like `⊷`), so the frontend
/// percent-encodes them with `encodeURIComponent`. This reverses that.
fn percent_decode_header(name: &str, raw: &str) -> Result<String, CommandError> {
    percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map(|decoded| decoded.into_owned())
        .map_err(|_| CommandError::Internal(format!("{name} header is not valid UTF-8")))
}

/// Read a metadata header that may be absent, percent-decoded.
fn optional_header(request: &Request<'_>, name: &str) -> Result<Option<String>, CommandError> {
    if request.headers().get(name).is_none() {
        return Ok(None);
    }
    decode_header(request, name).map(Some)
}

/// The media the element `slug` takes its browser-decoded preview from now,
/// per the index.
fn current_upgrade_media(vault: &crate::domain::vault::VaultLayout, slug: &str) -> Option<ResolvedPreviewMedia> {
    let conn = db::open_read_only(&vault.index_db_path()).ok()?;
    let element = index::get_pending_thumb_upgrade_element(&conn, slug).ok()??;
    crate::storage::preview_plan::resolve_upgrade_media(vault, element.upgrade_input())
}

/// Read a required metadata header off a raw-IPC request and percent-decode it.
fn decode_header(request: &Request<'_>, name: &str) -> Result<String, CommandError> {
    let raw = request
        .headers()
        .get(name)
        .ok_or_else(|| CommandError::Internal(format!("missing {name} header")))?
        .to_str()
        .map_err(|_| CommandError::Internal(format!("{name} header value must be ASCII")))?;
    percent_decode_header(name, raw)
}

/// Extract the picture bytes carried as the raw IPC request body.
///
/// The desktop custom-protocol transport delivers them as `InvokeBody::Raw`
/// (the fast path — borrowed, zero-copy). The postMessage fallback, used only
/// when the custom protocol is unavailable (e.g. blocked by CSP), serializes
/// the payload to a JSON number array instead; accept that too so the command
/// stays transport-agnostic.
fn request_picture_bytes<'a>(request: &'a Request<'_>) -> Result<Cow<'a, [u8]>, CommandError> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes.as_slice())),
        InvokeBody::Json(value) => serde_json::from_value::<Vec<u8>>(value.clone())
            .map(Cow::Owned)
            .map_err(|_| CommandError::Internal("request body is not a picture byte array".into())),
    }
}

#[derive(Debug, Clone, Serialize)]
struct ThumbUpdatedPayload {
    path: String,
    slug: String,
    is_text: bool,
}

/// Write a poster the browser decoded for a single gallery tile into the vault
/// cache, JPEG or PNG as for `save_thumb`. `poster_name` is the tile's
/// `preview_path` value (`<media-stem>.jpg`): a media filename, not an element
/// slug, so it is validated as a plain
/// filename rather than via `validate_slug`. `slug` is the owning element, used
/// only to emit `thumb:updated` so its element refreshes the tile.
///
/// Transport mirrors `save_thumb`: the picture is the raw request body while
/// `poster_name` and `slug` ride in the percent-encoded `x-poster-name` and
/// `x-slug` headers.
#[tauri::command(async)]
pub fn save_tile_poster(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<(), CommandError> {
    let poster_name = decode_header(&request, "x-poster-name")?;
    let slug = decode_header(&request, "x-slug")?;
    let bytes = request_picture_bytes(&request)?;
    validate_tile_poster_request(&poster_name, &bytes)?;
    validate_slug(&slug).map_err(|error| CommandError::Internal(error.to_string()))?;

    let vault = {
        let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
        // A picture from the page goes into the derived store (П22а).
        space.may_write()?;
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        vault_state
            .as_ref()
            .ok_or(CommandError::NoVault)?
            .vault
            .clone()
    };
    let thumbs_dir = vault.thumbs_dir();
    let conn = db::open_or_create(&vault.index_db_path())
        .map_err(|error| CommandError::Internal(format!("open preview metadata db: {error:#}")))?;
    validate_tile_destination(&conn, &slug, &poster_name)?;

    let dest = thumbs_dir.join(&poster_name);
    // The destination mirrors the element's own folder, so the parent is not
    // necessarily the thumbs root.
    let dest_dir = dest.parent().unwrap_or(&thumbs_dir);
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| CommandError::Internal(format!("create thumbs dir: {e}")))?;

    thumbnails::write_preview_bytes(&dest, &bytes)
        .map_err(|e| CommandError::Internal(format!("write decoded tile poster: {e:#}")))?;
    schedule_preview_reconcile(&app, vault.clone(), [slug.clone()], false)?;

    // The tile lives inside the element's element; refresh it.
    let _ = crate::commands::space_events::emit_to_vault(&app, &vault, 
        "thumb:updated",
        ThumbUpdatedPayload {
            path: vault.root().to_string_lossy().into_owned(),
            slug,
            is_text: false,
        },
    );
    Ok(())
}

fn validate_tile_destination(
    conn: &rusqlite::Connection,
    slug: &str,
    poster_name: &str,
) -> Result<(), CommandError> {
    let element = index::get_element(conn, slug)
        .map_err(|error| CommandError::Internal(format!("load preview owner: {error:#}")))?
        .ok_or_else(|| CommandError::Internal(format!("preview owner not found: {slug}")))?;
    let manifest = element
        .preview_manifest
        .as_deref()
        .and_then(|raw| serde_json::from_str::<index::FeedPreviewManifest>(raw).ok())
        .ok_or_else(|| CommandError::Internal(format!("preview manifest missing for {slug}")))?;
    if !manifest
        .tiles
        .iter()
        .any(|tile| tile.preview_path.as_deref() == Some(poster_name))
    {
        return Err(CommandError::Internal(format!(
            "preview destination {poster_name:?} does not belong to {slug:?}"
        )));
    }
    Ok(())
}

fn validate_tile_poster_request(poster_name: &str, bytes: &[u8]) -> Result<(), CommandError> {
    // poster_name is a preview destination derived from the element slug, so it
    // carries the element's folder: `Elements/Note.preview-1.jpg`. Forbidding the
    // separator outright — as this used to — rejected every element that lives in
    // a subfolder, which is every element in a vault laid out into Elements/ and
    // Media/. What must stay forbidden is escaping the thumbs directory:
    // traversal, absolute paths, backslashes and NUL. Ownership is a separate
    // gate: `validate_tile_destination` requires the name to be exactly what
    // the element's own manifest asks for.
    if poster_name.is_empty()
        || poster_name.starts_with('/')
        || poster_name.contains('\\')
        || poster_name.contains('\0')
        || poster_name.contains("..")
        || !poster_name.ends_with(".jpg")
    {
        return Err(CommandError::Internal(format!(
            "save_tile_poster: unsafe poster name {poster_name:?}"
        )));
    }
    validate_picture_bytes("save_tile_poster", bytes)
}

/// Enumerate every indexed element whose current on-disk thumb is missing or
/// is not a finished picture, and which references media the browser can
/// decode.
/// Returned list is what the frontend feeds into the worker queue at startup
/// — each entry is a pending Phase 2 upgrade.
///
/// Runs in `spawn_blocking` and re-opens SQLite from disk, so the startup
/// backlog scan never stalls the WebView/main thread.
///
/// Elements without embedded media (pure-text articles) are skipped —
/// the text placeholder IS the final thumb for them, there's nothing
/// better we could produce.
#[tauri::command]
pub async fn list_pending_thumb_upgrades(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<ThumbUpgradeRequest>, CommandError> {
    let vault = {
        let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        vault_state
            .as_ref()
            .ok_or(CommandError::NoVault)?
            .vault
            .clone()
    };

    let requests = tauri::async_runtime::spawn_blocking(
        move || -> Result<Vec<ThumbUpgradeRequest>, CommandError> {
            let elements =
                read_owned_projection(&app, &vault, index::list_pending_thumb_upgrade_elements)?;

            let epoch = thumbnails::GeneratorEpoch::read(&vault);
            let mut resolver = MediaResolver::new(&vault);
            let mut out: Vec<ThumbUpgradeRequest> = Vec::new();
            for element in &elements {
                // Element <slug>.jpg upgrade — only when the current thumb is not
                // already a finished picture.
                // The browser reads the media through the asset protocol; a
                // file whose contents are in iCloud is brought down by the
                // preview pass and offered once it is here. Offered before,
                // every refused read came back on the next call: some 190
                // elements a call, about 15 000 refused reads on 17.11.2026
                // (SPEC_CLOUD_STORAGE.md, «Отказ чтения»).
                let slug_upgrade = resolve_upgrade_media_with(&mut resolver, element.upgrade_input())
                    .filter(|media| !crate::storage::cloud_files::is_content_offloaded(&media.path))
                    .filter(|media| needs_browser_thumb_upgrade(&vault, element, epoch, media))
                    .map(|media| (media.path, media.kind.as_str()));
                // Per-video gallery tile posters that are still missing. These
                // are independent of the element thumb: an element can have a real
                // <slug>.jpg yet still be missing its tile posters.
                let tile_posters = resolve_tile_posters(&vault, element, epoch);

                if slug_upgrade.is_none() && tile_posters.is_empty() {
                    continue;
                }

                let revision = slug_upgrade
                    .as_ref()
                    .map(|(path, _)| media_revision(path))
                    .unwrap_or_default();
                let (media_path, kind) = slug_upgrade
                    .map(|(path, kind)| (path.to_string_lossy().into_owned(), kind.to_string()))
                    .unwrap_or_default();
                out.push(ThumbUpgradeRequest {
                    slug: element.slug.clone(),
                    media_path,
                    kind,
                    tile_posters,
                    revision,
                });
            }

            log::info!("list_pending_thumb_upgrades: {} element(s) queued", out.len());
            Ok(out)
        },
    )
    .await
    .map_err(|e| CommandError::Internal(format!("list_pending_thumb_upgrades join: {e}")))??;

    Ok(requests)
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/// Whether the element's thumbnail still waits for the browser: it is missing,
/// unreadable, or the text placeholder. A finished picture never goes back:
/// neither the format (a transparent picture is PNG, rule П6) nor whether Rust
/// decodes the source (the browser's own picture of an AVIF is finished) says
/// otherwise; the preview's recorded provenance does (rule П7).
///
/// A picture an earlier generator wrote waits for the browser only when the
/// browser, not Rust, rebuilds it from `media` (rule П8); Rust rebuilds the
/// rest in its own passes.
fn needs_browser_thumb_upgrade(
    vault: &crate::domain::vault::VaultLayout,
    element: &index::PendingThumbUpgradeElement,
    epoch: thumbnails::GeneratorEpoch,
    media: &ResolvedPreviewMedia,
) -> bool {
    thumbnails::waits_for_browser(&vault.thumb_path(&element.slug), epoch, &media.path, media.kind)
}

/// Resolve every derived tile still missing for `element`. Rust handles formats
/// supported by the `image` crate and common videos first; this queue is the
/// decoder-independent fallback for any image or video still absent. An
/// outdated tile waits here only when the browser rebuilds it (rule П8).
fn resolve_tile_posters(
    vault: &crate::domain::vault::VaultLayout,
    element: &index::PendingThumbUpgradeElement,
    epoch: thumbnails::GeneratorEpoch,
) -> Vec<TilePosterUpgrade> {
    let Some(ref manifest_json) = element.preview_manifest else {
        return Vec::new();
    };
    let Ok(manifest) = serde_json::from_str::<index::FeedPreviewManifest>(manifest_json) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for tile in &manifest.tiles {
        let Some(poster_name) = tile.preview_path.clone() else {
            continue;
        };
        let poster = vault.thumbs_dir().join(&poster_name);
        if thumbnails::is_finished_picture(&poster, epoch) {
            continue;
        }
        if let Some(media_path) = resolve_element_reference(vault, &element.slug, &tile.source_path)
            .filter(|path| !crate::storage::cloud_files::is_content_offloaded(path))
        {
            let kind = if tile.is_video {
                PreviewMediaKind::Video
            } else {
                PreviewMediaKind::Image
            };
            if !thumbnails::waits_for_browser(&poster, epoch, &media_path, kind) {
                continue;
            }
            out.push(TilePosterUpgrade {
                poster_name,
                media_path: media_path.to_string_lossy().into_owned(),
                kind: if tile.is_video { "video" } else { "image" }.into(),
            });
        }
    }
    out
}

fn resolve_element_reference(
    vault: &crate::domain::vault::VaultLayout,
    slug: &str,
    reference: &str,
) -> Option<PathBuf> {
    crate::storage::media_refs::resolve_indexed_media(vault, slug, reference)
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::{ElementFile, FrontmatterType, DateTime, Frontmatter};
    use crate::domain::vault::VaultLayout;

    /// Е2.20: a browser decode is written only while the element still takes
    /// its preview from the file it decoded, unchanged since the request.
    #[test]
    fn a_decode_of_media_that_changed_since_is_not_written() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first.heic");
        let second = dir.path().join("second.heic");
        std::fs::write(&first, b"first version").unwrap();
        std::fs::write(&second, b"another file").unwrap();
        let asked = media_revision(&first);
        let path = first.to_string_lossy().into_owned();

        assert!(decode_is_current(Some((&path, &asked)), Some(&first)));
        // The element takes its preview from another file now.
        assert!(!decode_is_current(Some((&path, &asked)), Some(&second)));
        assert!(!decode_is_current(Some((&path, &asked)), None));
        // The file was replaced in place.
        std::fs::write(&first, b"a newer and longer version").unwrap();
        assert!(!decode_is_current(Some((&path, &asked)), Some(&first)));
        // A request from before revisions is written as before.
        assert!(decode_is_current(None, Some(&first)));
    }
    use crate::storage::{db, files, index, thumbnails};

    /// The fewest bytes of a whole JPEG picture: how one starts and how one
    /// ends (SPEC_THUMBNAILS.md, П10).
    const JPEG: [u8; 6] = [0xFF, 0xD8, 0xFF, 0x00, 0xFF, 0xD9];
    /// The fewest bytes of a whole PNG picture: its signature and its `IEND`
    /// chunk.
    const PNG: [u8; 20] = [
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xAE,
        0x42, 0x60, 0x82,
    ];

    fn make_vault(path: &std::path::Path) -> VaultLayout {
        let vault = VaultLayout::new(path.to_path_buf());
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
        vault
    }

    fn create_test_image(path: &std::path::Path, width: u32, height: u32) {
        let img = image::RgbImage::from_pixel(width, height, image::Rgb([120, 180, 200]));
        img.save(path).unwrap();
    }

    fn write_element(vault: &VaultLayout, conn: &rusqlite::Connection, element: ElementFile) {
        files::write_element_file(vault, &element).unwrap();
        index::upsert_element(conn, &element, Some(vault.root())).unwrap();
    }

    fn make_article(slug: &str, body: &str) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: Some(slug.into()),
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

    fn resolve_target_upgrade(
        vault: &VaultLayout,
        target: &index::PendingThumbUpgradeElement,
    ) -> Option<crate::storage::preview_plan::ResolvedPreviewMedia> {
        crate::storage::preview_plan::resolve_upgrade_media(vault, target.upgrade_input())
    }

    /// The startup queue's question for one element whose upgrade media exists.
    fn needs_upgrade(vault: &VaultLayout, target: &index::PendingThumbUpgradeElement) -> bool {
        let media = resolve_target_upgrade(vault, target).expect("the element has upgrade media");
        needs_browser_thumb_upgrade(vault, target, thumbnails::GeneratorEpoch::read(vault), &media)
    }

    // ── resolve_upgrade_media ────────────────────────────────────────────

    #[test]
    fn resolve_upgrade_media_picks_body_image_for_article() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        // Write a WebP body-image next to the article
        let webp = dir.path().join("artx-img0.webp");
        std::fs::write(&webp, b"RIFF\x00\x00\x00\x00WEBPVP8X").unwrap();

        let target = index::PendingThumbUpgradeElement {
            slug: "artx".into(),
            media_file: None,
            thumbnail: None,
            first_image: Some("artx-img0.webp".into()),
            media_urls: Some(r#"["artx-img0.webp"]"#.into()),
            preview_manifest: None,
        };
        let media = resolve_target_upgrade(&vault, &target).expect("must resolve");
        assert_eq!(media.kind.as_str(), "image");
        assert_eq!(media.path, webp);
    }

    #[test]
    fn resolve_upgrade_media_none_for_pure_text() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let target = index::PendingThumbUpgradeElement {
            slug: "pure".into(),
            media_file: None,
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };

        assert!(resolve_target_upgrade(&vault, &target).is_none());
    }

    #[test]
    fn resolve_upgrade_media_skips_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let target = index::PendingThumbUpgradeElement {
            slug: "ghost".into(),
            media_file: None,
            thumbnail: None,
            first_image: Some("ghost-img0.heic".into()),
            media_urls: Some(r#"["ghost-img0.heic"]"#.into()),
            preview_manifest: None,
        };

        assert!(resolve_target_upgrade(&vault, &target).is_none());
    }

    // ── integration: full cascade + DB-backed pending detection ─────────

    #[test]
    fn full_pipeline_article_with_webp_lands_in_upgrade_queue() {
        // Simulate the real Phase A → Phase B boundary:
        //   1. Article with WebP body image gets indexed
        //   2. generate_for_element falls through to text placeholder (PNG)
        //   3. sync_thumb_metadata marks it as PNG in SQLite
        //   4. resolve_upgrade_media finds the WebP
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let conn = db::open_memory().unwrap();

        let webp = dir.path().join("art-img0.webp");
        std::fs::write(&webp, b"RIFF\x00\x00\x00\x00WEBPVP8X\x00\x00\x00\x00").unwrap();

        let element = make_article("art", "![](art-img0.webp)");
        write_element(&vault, &conn, element.clone());

        // Phase 1 cascade — writes text placeholder (PNG) to thumb_path
        let src = thumbnails::generate_for_element(&element, &vault);
        assert_eq!(src, thumbnails::ThumbSource::Text);

        let thumb = vault.thumb_path("art");
        index::sync_thumb_metadata(&conn, "art", &thumb, Some(vault.root())).unwrap();

        // Phase B startup enumeration must pick it up
        let light = index::list_pending_thumb_upgrade_elements(&conn).unwrap();
        let target = light.iter().find(|b| b.slug == "art").unwrap();
        let media = resolve_target_upgrade(&vault, target).unwrap();
        assert_eq!(media.kind.as_str(), "image");
        assert_eq!(media.path, webp);
        assert!(needs_upgrade(&vault, target));
    }

    #[test]
    fn resolve_upgrade_media_picks_video_from_indexed_media_urls() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let conn = db::open_memory().unwrap();

        let video = dir.path().join("clip.mp4");
        std::fs::write(&video, b"fake mp4").unwrap();

        let element = make_article("clip", "text\n\n![](clip.mp4)\n\nmore");
        write_element(&vault, &conn, element.clone());
        let _ = thumbnails::generate_for_element(&element, &vault);
        index::sync_thumb_metadata(&conn, "clip", &vault.thumb_path("clip"), Some(vault.root()))
            .unwrap();

        let light = index::list_pending_thumb_upgrade_elements(&conn).unwrap();
        let target = light.iter().find(|b| b.slug == "clip").unwrap();

        let media = resolve_target_upgrade(&vault, target).unwrap();
        assert_eq!(media.kind.as_str(), "video");
        assert_eq!(media.path, video);
    }

    #[test]
    fn resolve_upgrade_media_preserves_media_urls_order_for_video_first_article() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());

        let video = dir.path().join("clip.mp4");
        let image = dir.path().join("later.jpg");
        std::fs::write(&video, b"fake mp4").unwrap();
        create_test_image(&image, 100, 100);

        let element = index::PendingThumbUpgradeElement {
            slug: "clip".into(),
            media_file: None,
            thumbnail: None,
            first_image: Some("later.jpg".into()),
            media_urls: Some(r#"["clip.mp4","later.jpg"]"#.into()),
            preview_manifest: None,
        };

        let media = resolve_target_upgrade(&vault, &element).unwrap();
        assert_eq!(media.kind.as_str(), "video");
        assert_eq!(media.path, video);
    }

    #[test]
    fn needs_browser_thumb_upgrade_rejects_real_jpeg_thumb() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let media = dir.path().join("poster.avif");
        std::fs::write(&media, b"fake avif").unwrap();
        let src_png = dir.path().join("src.png");
        create_test_image(&src_png, 100, 100);
        thumbnails::generate_thumbnail(&src_png, &vault.thumb_path("poster"), 240).unwrap();

        let element = index::PendingThumbUpgradeElement {
            slug: "poster".into(),
            media_file: Some("poster.avif".into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };

        assert!(!needs_upgrade(&vault, &element));
    }

    /// SPEC_THUMBNAILS.md, П10: a picture the browser wrote and a power loss
    /// cut short is no picture: the browser is asked for it again.
    #[test]
    fn a_browser_picture_cut_short_waits_for_the_browser_again() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(dir.path().join("poster.avif"), b"fake avif").unwrap();
        let decoded = dir.path().join("decoded.png");
        create_test_image(&decoded, 100, 100);
        let thumb = vault.thumb_path("poster");
        thumbnails::generate_thumbnail(&decoded, &thumb, 240).unwrap();
        let element = index::PendingThumbUpgradeElement {
            slug: "poster".into(),
            media_file: Some("poster.avif".into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };
        assert!(!needs_upgrade(&vault, &element));

        let whole = std::fs::read(&thumb).unwrap();
        for kept in [0, 20, whole.len() / 2, whole.len() - 1] {
            std::fs::write(&thumb, &whole[..kept]).unwrap();
            assert!(needs_upgrade(&vault, &element), "{kept} of {} bytes", whole.len());
        }
    }

    /// П10: bytes that do not end as a whole picture ends are not written.
    #[test]
    fn a_picture_cut_short_is_refused() {
        for (format, extension) in [(image::ImageFormat::Jpeg, "jpg"), (image::ImageFormat::Png, "png")] {
            let mut bytes = std::io::Cursor::new(Vec::new());
            image::RgbImage::from_pixel(32, 24, image::Rgb([120, 180, 200]))
                .write_to(&mut bytes, format)
                .unwrap();
            let bytes = bytes.into_inner();
            assert!(validate_thumb_write_request("slug", &bytes).is_ok(), "{extension}");
            assert!(validate_tile_poster_request("slug.preview-1.jpg", &bytes).is_ok(), "{extension}");
            for kept in [20, bytes.len() / 2, bytes.len() - 1] {
                assert!(validate_thumb_write_request("slug", &bytes[..kept]).is_err(), "{extension} {kept}");
                assert!(
                    validate_tile_poster_request("slug.preview-1.jpg", &bytes[..kept]).is_err(),
                    "{extension} {kept}"
                );
            }
        }
    }

    /// A screenshot with rounded, transparent corners legitimately produces a
    /// PNG thumbnail (rule П6). Queueing it for the browser upgrade sent that
    /// picture through a white canvas and put a white frame around it.
    #[test]
    fn needs_browser_thumb_upgrade_keeps_a_transparent_png_thumb() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let media = dir.path().join("shot.png");
        let transparent = image::RgbaImage::from_pixel(64, 64, image::Rgba([10, 20, 30, 0]));
        transparent.save(&media).unwrap();
        thumbnails::generate_thumbnail(&media, &vault.thumb_path("shot"), 240).unwrap();
        assert!(matches!(
            thumbnails::thumb_disk_state(&vault.thumb_path("shot")),
            thumbnails::ThumbDiskState::Png
        ));

        let element = index::PendingThumbUpgradeElement {
            slug: "shot".into(),
            media_file: Some("shot.png".into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };

        assert!(!needs_upgrade(&vault, &element));
    }

    /// The placeholder case still has to reach Phase 2: a PNG written for
    /// media Rust cannot decode is unfinished work, not a finished picture.
    #[test]
    fn needs_browser_thumb_upgrade_still_queues_a_placeholder_over_undecodable_media() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(dir.path().join("poster.avif"), b"fake avif").unwrap();
        thumbnails::generate_text_thumbnail(Some("poster"), "", &vault.thumb_path("poster"))
            .unwrap();

        let element = index::PendingThumbUpgradeElement {
            slug: "poster".into(),
            media_file: Some("poster.avif".into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };

        assert!(needs_upgrade(&vault, &element));
    }

    /// An AVIF with transparency under `.png` is decoded only by the browser,
    /// which keeps the alpha by encoding PNG (rule П6). `save_thumb` took only
    /// JPEG and refused it, and the upgrade queue read any PNG over media Rust
    /// cannot decode as a placeholder, so the element stayed empty and was queued
    /// again on every launch.
    #[test]
    fn a_transparent_picture_from_the_browser_is_saved_and_leaves_the_queue() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(
            dir.path().join("logo.png"),
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();
        thumbnails::generate_text_thumbnail(Some("logo"), "", &vault.thumb_path("logo")).unwrap();
        let element = index::PendingThumbUpgradeElement {
            slug: "logo".into(),
            media_file: Some("logo.png".into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };
        assert!(needs_upgrade(&vault, &element));

        let picture = image::RgbaImage::from_fn(32, 24, |x, _| {
            image::Rgba([200, 40, 90, if x < 16 { 0 } else { 255 }])
        });
        let mut png = std::io::Cursor::new(Vec::new());
        picture.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let png = png.into_inner();

        validate_thumb_write_request("logo", &png).expect("a PNG picture is accepted");
        files::write_atomically(&vault.thumb_path("logo"), &png).unwrap();

        assert!(!needs_upgrade(&vault, &element));
    }

    /// SPEC_THUMBNAILS.md, П8: after a generator version change the browser
    /// queue takes the outdated pictures only the browser rebuilds, and leaves
    /// those of media Rust decodes to Rust's own passes.
    #[test]
    fn an_outdated_picture_waits_for_the_browser_only_when_rust_cannot_rebuild_it() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(
            dir.path().join("logo.avif"),
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();
        create_test_image(&dir.path().join("photo.png"), 64, 48);
        let pending = |slug: &str, file: &str| index::PendingThumbUpgradeElement {
            slug: slug.into(),
            media_file: Some(file.into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };
        let logo = pending("logo", "logo.avif");
        let photo = pending("photo", "photo.png");
        for slug in ["logo", "photo"] {
            create_test_image(&vault.thumb_path(slug), 32, 24);
        }
        assert!(!needs_upgrade(&vault, &logo));
        assert!(!needs_upgrade(&vault, &photo));

        std::fs::write(vault.thumbs_dir().join(".format-version"), "7").unwrap();
        for slug in ["logo", "photo"] {
            std::fs::File::options()
                .write(true)
                .open(vault.thumb_path(slug))
                .unwrap()
                .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600))
                .unwrap();
        }
        assert!(thumbnails::adopt_generator_version(&vault).unwrap());

        assert!(needs_upgrade(&vault, &logo), "only the browser decodes the AVIF");
        assert!(!needs_upgrade(&vault, &photo), "Rust rebuilds the PNG's picture");

        // The browser's new picture finishes it.
        create_test_image(&vault.thumb_path("logo"), 32, 24);
        assert!(!needs_upgrade(&vault, &logo));
    }

    /// SPEC_THUMBNAILS.md, П11: a picture over the decode limit is never the
    /// browser's on macOS, which would decode it whole. Rust reduces it through
    /// ImageIO: its outdated preview and its placeholder wait for the preview
    /// pass, not for the browser queue. Until 29.11.2026 the queue took both.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_picture_over_the_decode_limit_never_waits_for_the_browser() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(
            dir.path().join("huge.png"),
            thumbnails::png_claiming(8192, 8193),
        )
        .unwrap();
        let huge = index::PendingThumbUpgradeElement {
            slug: "huge".into(),
            media_file: Some("huge.png".into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };
        thumbnails::generate_text_thumbnail(Some("huge"), "", &vault.thumb_path("huge")).unwrap();
        assert!(!needs_upgrade(&vault, &huge), "a placeholder over it waits for nobody");

        create_test_image(&vault.thumb_path("huge"), 32, 24);
        std::fs::write(vault.thumbs_dir().join(".format-version"), "7").unwrap();
        std::fs::File::options()
            .write(true)
            .open(vault.thumb_path("huge"))
            .unwrap()
            .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600))
            .unwrap();
        assert!(thumbnails::adopt_generator_version(&vault).unwrap());

        assert!(!needs_upgrade(&vault, &huge), "Rust rebuilds an outdated picture over the limit");
    }

    #[test]
    fn needs_browser_thumb_upgrade_accepts_missing_thumb() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let media = dir.path().join("poster.avif");
        std::fs::write(&media, b"fake avif").unwrap();

        let element = index::PendingThumbUpgradeElement {
            slug: "poster".into(),
            media_file: Some("poster.avif".into()),
            thumbnail: None,
            first_image: None,
            media_urls: None,
            preview_manifest: None,
        };

        assert!(needs_upgrade(&vault, &element));
    }

    #[test]
    fn list_pending_thumb_upgrades_queues_stale_png_for_image_element_even_if_db_was_jpeg() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        let conn = db::open_memory().unwrap();

        std::fs::write(dir.path().join("poster.avif"), b"fake avif").unwrap();
        let element = ElementFile {
            slug: "poster".into(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Image,
                title: Some("poster".into()),
                description: None,
                url: None,
                file: Some("poster.avif".into()),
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
        write_element(&vault, &conn, element);

        thumbnails::generate_text_thumbnail(
            Some("poster"),
            "fallback",
            &vault.thumb_path("poster"),
        )
        .unwrap();
        // Simulate stale DB metadata claiming the thumb is already JPEG.
        conn.execute(
            "UPDATE elements SET thumb_format = 'jpeg', thumb_mtime = 123 WHERE slug = 'poster'",
            [],
        )
        .unwrap();

        let candidates = index::list_pending_thumb_upgrade_elements(&conn).unwrap();
        let target = candidates
            .iter()
            .find(|candidate| candidate.slug == "poster")
            .unwrap();
        let media = resolve_target_upgrade(&vault, target).unwrap();

        assert_eq!(media.kind.as_str(), "image");
        assert_eq!(media.path, dir.path().join("poster.avif"));
        assert!(needs_upgrade(&vault, target));
    }

    #[test]
    fn validate_thumb_write_request_accepts_human_readable_slug() {
        let slug = "Announcing USVC AngelList exists to power the innovation economy. To date, we";
        assert!(validate_thumb_write_request(slug, &JPEG).is_ok());
    }

    #[test]
    fn validate_thumb_write_request_accepts_unicode_slug() {
        assert!(
            validate_thumb_write_request("続きを描いてます", &JPEG).is_ok()
        );
    }

    #[test]
    fn validate_thumb_write_request_rejects_path_traversal_and_separators() {
        assert!(validate_thumb_write_request("foo/bar", &JPEG).is_ok());
        for slug in ["foo//bar", "foo\\bar", "..", "../x", ""] {
            assert!(validate_thumb_write_request(slug, &JPEG).is_err());
        }
    }

    #[test]
    fn validate_thumb_write_request_rejects_nul_byte() {
        assert!(validate_thumb_write_request("foo\0bar", &JPEG).is_err());
    }

    /// JPEG and PNG are both pictures, each recognised by its own signature.
    /// A truncated signature, another format and the text placeholder are not.
    #[test]
    fn validate_thumb_write_request_takes_a_jpeg_or_png_picture_only() {
        let png = PNG;
        assert!(validate_thumb_write_request("valid slug", &JPEG).is_ok());
        assert!(validate_thumb_write_request("valid slug", &png).is_ok());
        assert!(validate_thumb_write_request("valid slug", &[0x89, 0x50, 0x4E]).is_err());
        assert!(validate_thumb_write_request("valid slug", b"GIF89a\x01\x00").is_err());
        assert!(validate_thumb_write_request(
            "valid slug",
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf"
        )
        .is_err());

        let dir = tempfile::tempdir().unwrap();
        let placeholder = dir.path().join("placeholder.jpg");
        thumbnails::generate_text_thumbnail(Some("Note"), "body", &placeholder).unwrap();
        let placeholder = std::fs::read(placeholder).unwrap();
        assert!(validate_thumb_write_request("valid slug", &placeholder).is_err());
    }

    // ── header percent-decode (binary IPC metadata) ──────────────────────

    #[test]
    fn percent_decode_header_roundtrips_cyrillic() {
        // encodeURIComponent("привет")
        assert_eq!(
            percent_decode_header("x-slug", "%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82").unwrap(),
            "привет"
        );
    }

    #[test]
    fn percent_decode_header_roundtrips_multibyte_symbol() {
        // encodeURIComponent("⊷") — U+22B7, a 3-byte UTF-8 sequence
        assert_eq!(percent_decode_header("x-slug", "%E2%8A%B7").unwrap(), "⊷");
    }

    #[test]
    fn percent_decode_header_roundtrips_spaces_and_bare_ascii() {
        assert_eq!(
            percent_decode_header("x-slug", "a%20b%20c").unwrap(),
            "a b c"
        );
        assert_eq!(
            percent_decode_header("x-slug", "plain-ascii_slug").unwrap(),
            "plain-ascii_slug"
        );
    }

    #[test]
    fn percent_decode_header_roundtrips_poster_filename_with_parens() {
        // encodeURIComponent("clip (video 1).jpg") — parens stay literal, space → %20
        assert_eq!(
            percent_decode_header("x-poster-name", "clip%20(video%201).jpg").unwrap(),
            "clip (video 1).jpg"
        );
    }

    #[test]
    fn percent_decode_header_rejects_invalid_utf8() {
        // %FF %FE is not a valid UTF-8 sequence
        assert!(percent_decode_header("x-slug", "%FF%FE").is_err());
    }

    // ── tile posters ─────────────────────────────────────────────────────

    #[test]
    fn validate_tile_poster_request_accepts_media_filename() {
        assert!(
            validate_tile_poster_request("clip (video 1).jpg", &JPEG).is_ok()
        );
    }

    #[test]
    fn validate_tile_poster_request_rejects_unsafe_names_and_non_jpeg() {
        // `a/b.jpg` is no longer here: a nested destination is the normal case
        // for an element in a subfolder. Escaping the thumbs directory is what
        // stays refused — see the test below.
        for name in ["../x.jpg", "a\\b.jpg", "x.png", "", "foo\0.jpg"] {
            assert!(
                validate_tile_poster_request(name, &JPEG).is_err(),
                "should reject {name:?}"
            );
        }
        // valid name, but neither a JPEG nor a PNG
        assert!(validate_tile_poster_request("x.jpg", &[0x89, 0x50, 0x4E]).is_err());
    }

    /// A transparent picture in a gallery is PNG, like any other (rule П6).
    #[test]
    fn validate_tile_poster_request_accepts_a_png_picture() {
        let png = PNG;
        assert!(validate_tile_poster_request("Elements/Note.preview-1.jpg", &png).is_ok());
    }

    #[test]
    fn accepts_a_poster_name_that_carries_the_element_folder() {
        // Every element in a laid-out vault has a slug like `Elements/Note`, so its
        // tile destination has a folder in it. Rejecting the separator here
        // meant a gallery element in a subfolder never got its tiles.
        let jpeg = JPEG;
        assert!(validate_tile_poster_request("Elements/Note.preview-1.jpg", &jpeg).is_ok());
        assert!(validate_tile_poster_request("Note.preview-1.jpg", &jpeg).is_ok());
    }

    #[test]
    fn still_refuses_a_poster_name_that_escapes_the_thumbs_directory() {
        let jpeg = JPEG;
        for unsafe_name in [
            "../outside.jpg",
            "Elements/../../outside.jpg",
            "/absolute/outside.jpg",
            "Elements\\Note.preview-1.jpg",
            "Elements/Note.preview-1.png",
            "",
        ] {
            assert!(
                validate_tile_poster_request(unsafe_name, &jpeg).is_err(),
                "{unsafe_name:?} should be refused"
            );
        }
    }

    #[test]
    fn validate_tile_destination_requires_manifest_ownership() {
        let conn = db::open_memory().unwrap();
        let element = make_article("Gallery", "![](photo.jpg)");
        index::upsert_element(&conn, &element, None).unwrap();

        assert!(validate_tile_destination(&conn, "Gallery", "Gallery.preview-1.jpg").is_ok());
        assert!(validate_tile_destination(&conn, "Gallery", "Other.preview-1.jpg").is_err());
        assert!(validate_tile_destination(&conn, "Missing", "Gallery.preview-1.jpg").is_err());
    }

    #[test]
    fn resolve_tile_posters_returns_every_missing_derived_tile() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(dir.path().join("clip-a.mp4"), b"fake").unwrap();
        std::fs::write(dir.path().join("clip-b.mp4"), b"fake").unwrap();
        std::fs::write(dir.path().join("still.jpg"), b"fake").unwrap();

        let manifest = serde_json::json!({
            "kind": "composite",
            "primary_preview_path": "g.jpg",
            "width": 1, "height": 1,
            "tiles": [
                {"source_path": "clip-a.mp4", "preview_path": "g.preview-1.jpg", "width": 800, "height": 600, "is_video": true, "is_video_poster": false},
                {"source_path": "still.jpg", "preview_path": "g.preview-2.jpg", "width": 800, "height": 600, "is_video": false, "is_video_poster": false},
                {"source_path": "clip-b.mp4", "preview_path": "g.preview-3.jpg", "width": 800, "height": 600, "is_video": true, "is_video_poster": false}
            ],
            "overflow_count": 0
        })
        .to_string();

        let element = index::PendingThumbUpgradeElement {
            slug: "g".into(),
            media_file: None,
            thumbnail: None,
            first_image: None,
            media_urls: Some(r#"["clip-a.mp4","still.jpg","clip-b.mp4"]"#.into()),
            preview_manifest: Some(manifest),
        };

        let posters = resolve_tile_posters(&vault, &element, thumbnails::GeneratorEpoch::read(&vault));
        assert_eq!(posters.len(), 3);
        assert_eq!(posters[0].poster_name, "g.preview-1.jpg");
        assert_eq!(posters[0].kind, "video");
        assert_eq!(posters[1].poster_name, "g.preview-2.jpg");
        assert_eq!(posters[1].kind, "image");
        assert_eq!(posters[2].poster_name, "g.preview-3.jpg");
        assert_eq!(posters[2].kind, "video");
    }

    #[test]
    fn resolve_tile_posters_skips_existing_jpeg_poster() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(dir.path().join("clip-a.mp4"), b"fake").unwrap();
        // Poster already on disk as a real JPEG.
        create_test_image(&vault.thumbs_dir().join("g.preview-1.jpg"), 80, 60);

        let manifest = serde_json::json!({
            "kind": "video_poster",
            "primary_preview_path": "g.jpg",
            "width": 1, "height": 1,
            "tiles": [
                {"source_path": "clip-a.mp4", "preview_path": "g.preview-1.jpg", "width": 800, "height": 600, "is_video": true, "is_video_poster": false}
            ],
            "overflow_count": 0
        })
        .to_string();

        let element = index::PendingThumbUpgradeElement {
            slug: "g".into(),
            media_file: None,
            thumbnail: None,
            first_image: None,
            media_urls: Some(r#"["clip-a.mp4"]"#.into()),
            preview_manifest: Some(manifest),
        };

        assert!(resolve_tile_posters(&vault, &element, thumbnails::GeneratorEpoch::read(&vault)).is_empty());
    }

    /// A gallery tile the browser wrote as PNG (a transparent picture, rule
    /// П6) is finished; asking for it again queued it on every launch.
    #[test]
    fn resolve_tile_posters_skips_a_png_picture_poster() {
        let dir = tempfile::tempdir().unwrap();
        let vault = make_vault(dir.path());
        std::fs::write(
            dir.path().join("logo.avif"),
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();
        image::RgbaImage::from_pixel(8, 8, image::Rgba([1, 2, 3, 0]))
            .save_with_format(vault.thumbs_dir().join("g.preview-1.jpg"), image::ImageFormat::Png)
            .unwrap();

        let manifest = serde_json::json!({
            "kind": "composite",
            "primary_preview_path": "g.jpg",
            "width": 1, "height": 1,
            "tiles": [
                {"source_path": "logo.avif", "preview_path": "g.preview-1.jpg", "width": 8, "height": 8, "is_video": false, "is_video_poster": false}
            ],
            "overflow_count": 0
        })
        .to_string();
        let element = index::PendingThumbUpgradeElement {
            slug: "g".into(),
            media_file: None,
            thumbnail: None,
            first_image: None,
            media_urls: Some(r#"["logo.avif"]"#.into()),
            preview_manifest: Some(manifest),
        };

        assert!(resolve_tile_posters(&vault, &element, thumbnails::GeneratorEpoch::read(&vault)).is_empty());
    }
}
