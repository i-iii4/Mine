#[cfg(feature = "desktop")]
use std::borrow::Cow;
#[cfg(feature = "desktop")]
use std::io::{Read, Seek, SeekFrom};
#[cfg(feature = "desktop")]
use std::path::{Path, PathBuf};

#[cfg(feature = "desktop")]
use http_range::HttpRange;
#[cfg(feature = "desktop")]
use percent_encoding::percent_decode_str;
#[cfg(feature = "desktop")]
use tauri::http::{header::*, Method, Request, Response, StatusCode};
#[cfg(feature = "desktop")]
use tauri::{Manager, Runtime};
#[cfg(feature = "desktop")]
use unicode_normalization::UnicodeNormalization;

#[cfg(feature = "desktop")]
const MAX_RANGE_LEN: u64 = 1000 * 1024;

#[cfg(feature = "desktop")]
pub fn register<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol("asset", |ctx, request, responder| {
        let app = ctx.app_handle().clone();
        let app_for_respond = app.clone();
        tauri::async_runtime::spawn(async move {
            let response =
                tauri::async_runtime::spawn_blocking(move || build_asset_response(&app, request))
                    .await
                    .unwrap_or_else(|err| {
                        log::error!("asset protocol task join failed: {}", err);
                        Response::builder()
                            .status(StatusCode::INTERNAL_SERVER_ERROR)
                            .body(Vec::<u8>::new().into())
                            .expect("failed to build asset protocol join-error response")
                    });
            // The respond MUST run on the main thread. WKURLSchemeTask is
            // main-thread state: wry validates the task and then walks
            // didReceiveResponse/didReceiveData/didFinish as one straight-line
            // element, while WebKit delivers task cancellation (a scrolled-away
            // <img>, a navigation) on the main thread. Responding from a tokio
            // worker lets a cancellation land between wry's validity check and
            // the ObjC calls; the resulting NSException surfaces as a Rust
            // panic inside an extern "C" frame, which cannot unwind — an
            // instant SIGABRT of the whole app (tauri#12338; four crashes on
            // 10.08.2026, identical stacks). On the main thread the respond
            // element and the cancellation serialize, so the race cannot exist.
            if let Err(err) =
                app_for_respond.run_on_main_thread(move || responder.respond(response))
            {
                log::error!("asset protocol respond dispatch failed: {}", err);
            }
        });
    })
}

#[cfg(feature = "desktop")]
fn build_asset_response<R: Runtime>(
    app: &tauri::AppHandle<R>,
    request: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let mut resp = Response::builder().header("Access-Control-Allow-Origin", "*");

    let Some(path) = decode_request_path(&request) else {
        return empty_response(resp.status(StatusCode::BAD_REQUEST));
    };

    if !app.asset_protocol_scope().is_allowed(&path) {
        log::error!(
            "asset protocol not configured to allow path: {}",
            path.display()
        );
        return empty_response(resp.status(StatusCode::FORBIDDEN));
    }

    let path = match std::fs::metadata(&path) {
        Ok(_) => path,
        // The frontend builds `<vault>/<name>` from the index, where a medium
        // is stored the way the note writes it — an Obsidian wikilink, a bare
        // name with no folder. Once a vault is sorted into Elements/ and Media/,
        // that URL points at a file which is not there, and every full-size
        // image in Detail broke. Resolving the name inside the vault mirrors
        // both Obsidian's own wikilink rule and `resolve_indexed_media`, which
        // already rescued the thumbnail pipeline the same way. Doing it here,
        // at the single door every asset URL passes through, fixes Detail,
        // the media actions, the full-size preview and inline article media
        // at once.
        Err(_) => match resolve_asset_by_name(app, &path) {
            Some(resolved) => resolved,
            None => {
                log::error!("asset path missing: {}", path.display());
                return empty_response(resp.status(StatusCode::NOT_FOUND));
            }
        },
    };

    let Ok(meta) = std::fs::metadata(&path) else {
        log::error!("asset path missing: {}", path.display());
        return empty_response(resp.status(StatusCode::NOT_FOUND));
    };

    let len = meta.len();
    let mime_type = mime_type_for_file(&path);
    resp = resp.header(CONTENT_TYPE, mime_type);

    if request.method() == Method::HEAD {
        return empty_response(resp.header(CONTENT_LENGTH, len));
    }

    if let Some(range_header) = request.headers().get(RANGE).and_then(|r| r.to_str().ok()) {
        return build_range_response(resp, &path, len, mime_type, range_header);
    }

    match crate::storage::cloud_files::read(&path) {
        Ok(buf) => response_with_body(resp.header(CONTENT_LENGTH, buf.len()), buf),
        Err(err) if crate::storage::cloud_files::is_refusal(&err) => in_cloud_response(resp, &path),
        Err(err) => {
            log::error!("asset read failed path={} err={}", path.display(), err);
            empty_response(resp.status(StatusCode::INTERNAL_SERVER_ERROR))
        }
    }
}

#[cfg(feature = "desktop")]
fn resolve_asset_by_name<R: Runtime>(
    app: &tauri::AppHandle<R>,
    requested: &Path,
) -> Option<PathBuf> {
    // The directory the URL pointed into is the vault root for frontend-built
    // media URLs; searching under it keeps the lookup inside the tree the
    // request already named.
    let root = requested.parent()?;
    let file_name = requested.file_name()?.to_str()?;
    let resolved = crate::storage::media_refs::resolve_basename_under(root, file_name)?;
    // The resolved path is a different file from the one the scope approved,
    // so it has to clear the same gate — a fallback must not widen what the
    // protocol may serve.
    if !app.asset_protocol_scope().is_allowed(&resolved) {
        log::error!(
            "asset protocol not configured to allow resolved path: {}",
            resolved.display()
        );
        return None;
    }
    Some(resolved)
}

#[cfg(feature = "desktop")]
fn decode_request_path(request: &Request<Vec<u8>>) -> Option<PathBuf> {
    let path = request.uri().path().strip_prefix('/')?;
    let decoded: String = percent_decode_str(path).decode_utf8_lossy().into_owned();
    let normalized: String = decoded.nfc().collect();
    Some(PathBuf::from(normalized))
}

#[cfg(feature = "desktop")]
fn build_range_response(
    mut resp: tauri::http::response::Builder,
    path: &Path,
    len: u64,
    mime_type: &'static str,
    range_header: &str,
) -> Response<Cow<'static, [u8]>> {
    resp = resp
        .header(ACCEPT_RANGES, "bytes")
        .header(ACCESS_CONTROL_EXPOSE_HEADERS, "content-range");

    let Ok(ranges) = HttpRange::parse(range_header, len) else {
        return response_with_body(
            Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{len}")),
            Vec::<u8>::new(),
        );
    };

    let ranges = ranges
        .iter()
        .filter_map(|r| {
            let start = r.start;
            let mut end = r.start + r.length - 1;
            if start >= len || end >= len || end < start {
                None
            } else {
                end = start + (end - start).min(len - start).min(MAX_RANGE_LEN - 1);
                Some((start, end))
            }
        })
        .collect::<Vec<_>>();

    if ranges.is_empty() {
        return response_with_body(
            Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{len}")),
            Vec::<u8>::new(),
        );
    }

    if ranges.len() == 1 {
        let (start, end) = ranges[0];
        let nbytes = end + 1 - start;
        match read_file_range(path, start, nbytes) {
            Ok(buf) => response_with_body(
                resp.status(StatusCode::PARTIAL_CONTENT)
                    .header(CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                    .header(CONTENT_LENGTH, nbytes),
                buf,
            ),
            Err(err) if crate::storage::cloud_files::is_refusal(&err) => {
                in_cloud_response(resp, path)
            }
            Err(err) => {
                log::error!(
                    "asset range read failed path={} err={}",
                    path.display(),
                    err
                );
                empty_response(resp.status(StatusCode::INTERNAL_SERVER_ERROR))
            }
        }
    } else {
        let boundary = multipart_boundary();
        let boundary_sep = format!("\r\n--{boundary}\r\n");
        let boundary_closer = format!("\r\n--{boundary}--\r\n");
        let mut multipart = Vec::new();

        for (start, end) in ranges {
            let nbytes = end + 1 - start;
            let buf = match read_file_range(path, start, nbytes) {
                Ok(buf) => buf,
                Err(err) if crate::storage::cloud_files::is_refusal(&err) => {
                    return in_cloud_response(resp, path);
                }
                Err(_) => return empty_response(resp.status(StatusCode::INTERNAL_SERVER_ERROR)),
            };
            multipart.extend_from_slice(boundary_sep.as_bytes());
            multipart.extend_from_slice(format!("{CONTENT_TYPE}: {mime_type}\r\n").as_bytes());
            multipart.extend_from_slice(
                format!("{CONTENT_RANGE}: bytes {start}-{end}/{len}\r\n\r\n").as_bytes(),
            );
            multipart.extend_from_slice(&buf);
        }
        multipart.extend_from_slice(boundary_closer.as_bytes());

        response_with_body(
            resp.status(StatusCode::PARTIAL_CONTENT)
                .header(
                    CONTENT_TYPE,
                    format!("multipart/byteranges; boundary={boundary}"),
                )
                .header(CONTENT_LENGTH, multipart.len()),
            multipart,
        )
    }
}

#[cfg(feature = "desktop")]
fn read_file_range(path: &Path, start: u64, len: u64) -> std::io::Result<Vec<u8>> {
    let mut file = crate::storage::cloud_files::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut take = file.take(len);
    let mut buf = Vec::with_capacity(len as usize);
    take.read_to_end(&mut buf)?;
    Ok(buf)
}

/// The answer to a read iCloud refused (`EDEADLK`): the file's contents are
/// not on this Mac and this read may not bring them. Not an error of the file
/// or of Mine, so it is not logged as one: about 15 000 such reads filled the
/// log on 17.11.2026. iCloud is asked for the file, since whoever asked for
/// the original (the open element, the picture viewer, the article) wants it,
/// and the same request a moment later finds it here (SPEC_CLOUD_STORAGE.md,
/// Х11, «Отказ чтения»). The status says what happened to whoever reads it:
/// `503 Service Unavailable` with `Retry-After`, the contents being
/// unavailable for now rather than missing.
#[cfg(feature = "desktop")]
fn in_cloud_response(
    resp: tauri::http::response::Builder,
    path: &Path,
) -> Response<Cow<'static, [u8]>> {
    log::debug!("asset in iCloud, asked to bring it down: {}", path.display());
    crate::storage::icloud_downloads::request_downloads([path]);
    empty_response(
        resp.status(StatusCode::SERVICE_UNAVAILABLE)
            .header(RETRY_AFTER, IN_CLOUD_RETRY_AFTER_SECONDS),
    )
}

/// `Retry-After` of [`in_cloud_response`], in seconds: the poll interval of
/// the open element's download indicator (SPEC_CLOUD_STORAGE.md, Х9), the
/// soonest anything in Mine asks again.
#[cfg(feature = "desktop")]
const IN_CLOUD_RETRY_AFTER_SECONDS: u64 = 1;

#[cfg(feature = "desktop")]
fn response_with_body<T: Into<Cow<'static, [u8]>>>(
    builder: tauri::http::response::Builder,
    body: T,
) -> Response<Cow<'static, [u8]>> {
    builder.body(body.into()).unwrap_or_else(|_| {
        Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::<u8>::new().into())
            .expect("failed to build fallback response")
    })
}

#[cfg(feature = "desktop")]
fn empty_response(builder: tauri::http::response::Builder) -> Response<Cow<'static, [u8]>> {
    response_with_body(builder, Vec::<u8>::new())
}

#[cfg(feature = "desktop")]
fn multipart_boundary() -> String {
    format!(
        "mine-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    )
}

#[cfg(feature = "desktop")]
fn mime_type_for_file(path: &Path) -> &'static str {
    // The bytes are read by the one image reader of Mine
    // (`mine_core::domain::media_type`); the name is only the fallback.
    if should_sniff_image_content(path) {
        if let Some(image) = crate::storage::files::image_type(path) {
            return image.mime();
        }
    }
    mime_type_for_path(path)
}

#[cfg(feature = "desktop")]
fn should_sniff_image_content(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_lowercase)
            .as_deref(),
        Some("jpg" | "jpeg" | "png" | "gif" | "webp" | "avif" | "heic" | "heif")
    )
}

#[cfg(feature = "desktop")]
fn mime_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_lowercase)
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("avif") => "image/avif",
        Some("heic" | "heif") => "image/heic",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("m4v") => "video/x-m4v",
        Some("md" | "txt") => "text/plain; charset=utf-8",
        Some("json") => "application/json",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[cfg(all(test, feature = "desktop"))]
mod tests {
    use super::*;

    /// A clipped tweet whose title was itself a markdown link produced a
    /// filename holding square brackets. Those are legal on disk but reserved
    /// in a URI path, so the round trip through the asset URL is the part that
    /// has to hold. `encodeURIComponent` escapes them; this proves the decoder
    /// puts the exact name back together.
    #[test]
    fn decodes_a_path_whose_filename_holds_square_brackets() {
        let name = "[https escobedosoliz.net casa-nogal-esp.html\u{2026}](https t.co z2hN1sQXGq) (image 1).jpg";
        let full = format!("/Users/i/Mine/{name}");
        let encoded: String = percent_encoding::utf8_percent_encode(
            &full,
            percent_encoding::NON_ALPHANUMERIC,
        )
        .to_string();
        let request = Request::builder()
            .uri(format!("asset://localhost/{encoded}"))
            .body(Vec::new())
            .unwrap();

        let decoded = decode_request_path(&request).expect("path decodes");
        assert_eq!(decoded, PathBuf::from(full));
    }

    #[test]
    fn mime_type_sniffs_png_saved_under_jpg_extension() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("text-thumb.jpg");
        std::fs::write(
            &path,
            [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0],
        )
        .unwrap();

        assert_eq!(mime_type_for_file(&path), "image/png");
    }

    #[test]
    fn mime_type_sniffs_jpeg_saved_under_png_extension() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.png");
        std::fs::write(&path, [0xFF, 0xD8, 0xFF, 0x00]).unwrap();

        assert_eq!(mime_type_for_file(&path), "image/jpeg");
    }

    /// A server that negotiates formats answered a `.png` URL with AVIF; the
    /// WebView needs the real type to draw it.
    #[test]
    fn mime_type_sniffs_avif_saved_under_png_extension() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("logo.png");
        std::fs::write(&path, b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf").unwrap();

        assert_eq!(mime_type_for_file(&path), "image/avif");
    }

    #[test]
    fn mime_type_falls_back_to_extension_when_magic_unknown() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("maybe.jpg");
        std::fs::write(&path, b"not enough image magic").unwrap();

        assert_eq!(mime_type_for_file(&path), "image/jpeg");
    }

    /// «Отказ чтения» (SPEC_CLOUD_STORAGE.md): an original whose read iCloud
    /// refuses (`EDEADLK`) is answered as contents unavailable for now, `503`
    /// with `Retry-After`, never as a server failure, for a whole read and a
    /// range read alike. Until 17.11.2026 each was a `500` and an ERROR line,
    /// some 15 000 of them in a morning.
    #[test]
    fn an_original_icloud_refuses_is_answered_as_unavailable_for_now() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        std::fs::write(&path, b"the video").unwrap();
        crate::storage::cloud_files::test_seam::refuse_reads_of(&path);

        let whole = crate::storage::cloud_files::read(&path).unwrap_err();
        let range = read_file_range(&path, 0, 4).unwrap_err();
        assert!(crate::storage::cloud_files::is_refusal(&whole));
        assert!(crate::storage::cloud_files::is_refusal(&range));

        let response = in_cloud_response(Response::builder(), &path);
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            response.headers().get(RETRY_AFTER).and_then(|value| value.to_str().ok()),
            Some("1")
        );
        assert!(response.body().is_empty());
    }
}
