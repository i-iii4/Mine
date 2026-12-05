//! Reading the system clipboard for paste-into-feed (⌘V).
//!
//! One command answers "what is on the clipboard" with the highest-value
//! reading: file paths beat an image beats text, because copying a file in
//! Finder also leaves an icon bitmap and the file name as text on the board,
//! and a browser image copy leaves the source URL as text next to the bitmap.

use serde::Serialize;

use super::state::CommandError;

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ClipboardPayload {
    /// Files copied in Finder — their absolute paths.
    Files { paths: Vec<String> },
    /// A bitmap (screenshot, browser image copy), saved to a temporary PNG.
    Image { path: String },
    /// Plain text.
    Text { text: String },
    /// Nothing usable.
    Empty,
}

#[tauri::command(rename_all = "snake_case")]
pub fn read_clipboard_payload() -> Result<ClipboardPayload, CommandError> {
    read_payload()
}

#[cfg(target_os = "macos")]
fn read_payload() -> Result<ClipboardPayload, CommandError> {
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardTypePNG, NSPasteboardTypeString, NSPasteboardTypeTIFF,
    };

    unsafe {
        let pasteboard = NSPasteboard::generalPasteboard();

        let paths = file_paths(&pasteboard);
        if !paths.is_empty() {
            return Ok(ClipboardPayload::Files { paths });
        }

        if let Some(png) = pasteboard.dataForType(NSPasteboardTypePNG) {
            return Ok(ClipboardPayload::Image {
                path: write_temp_image(&png.to_vec(), false)?,
            });
        }
        if let Some(tiff) = pasteboard.dataForType(NSPasteboardTypeTIFF) {
            return Ok(ClipboardPayload::Image {
                path: write_temp_image(&tiff.to_vec(), true)?,
            });
        }

        if let Some(text) = pasteboard.stringForType(NSPasteboardTypeString) {
            let text = text.to_string();
            if !text.trim().is_empty() {
                return Ok(ClipboardPayload::Text { text });
            }
        }

        Ok(ClipboardPayload::Empty)
    }
}

/// Paths of the files on the pasteboard, in the order they were copied.
/// Finder writes one file URL per copied file; a file reference URL
/// (`file:///.file/id=…`) is resolved to its path.
#[cfg(target_os = "macos")]
fn file_paths(pasteboard: &objc2_app_kit::NSPasteboard) -> Vec<String> {
    use objc2::runtime::AnyObject;
    use objc2::ClassType;
    use objc2_app_kit::NSPasteboardURLReadingFileURLsOnlyKey;
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSURL};

    let classes = NSArray::from_slice(&[NSURL::class()]);
    let file_urls_only = NSNumber::new_bool(true);
    // SAFETY: the key is AppKit's own constant, read on the thread that asks.
    let key = unsafe { NSPasteboardURLReadingFileURLsOnlyKey };
    let value: &AnyObject = file_urls_only.as_ref();
    let options = NSDictionary::from_slices(&[key], &[value]);
    // SAFETY: the classes are NSURL, which adopts NSPasteboardReading, and the
    // option's value is the NSNumber its documentation asks for.
    let Some(objects) = (unsafe { pasteboard.readObjectsForClasses_options(&classes, Some(&options)) })
    else {
        return Vec::new();
    };
    objects
        .iter()
        .filter_map(|object| object.downcast::<NSURL>().ok())
        .filter_map(|url| url.filePathURL())
        .filter_map(|url| url.path())
        .map(|path| path.to_string())
        .filter(|path| !path.is_empty())
        .collect()
}

/// Put the files at `paths` on the system clipboard, one file URL each in
/// their order, as Finder copies files: a paste into Finder, a messenger or
/// a mail gives every file (SPEC_MEDIA_ASSET_ACTIONS.md, «Copy Media»).
/// NSPasteboard is not thread-safe: the write is done on the main thread,
/// where the clipboard is read for a paste, and this waits for it.
///
/// # Errors
///
/// The main thread could not be reached, or the pasteboard refused the files.
#[cfg(target_os = "macos")]
pub(crate) fn write_files(app: &tauri::AppHandle, paths: Vec<std::path::PathBuf>) -> Result<(), String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let pasteboard = objc2_app_kit::NSPasteboard::generalPasteboard();
        let _ = sender.send(write_file_urls(&pasteboard, &paths));
    })
    .map_err(|error| format!("the main thread is not reachable: {error}"))?;
    match receiver.recv() {
        Ok(true) => Ok(()),
        Ok(false) => Err("the clipboard refused the files".to_string()),
        Err(_) => Err("the clipboard was not written".to_string()),
    }
}

/// Write `paths` to `pasteboard` as its only items, one file URL each.
#[cfg(target_os = "macos")]
fn write_file_urls(pasteboard: &objc2_app_kit::NSPasteboard, paths: &[std::path::PathBuf]) -> bool {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::NSPasteboardWriting;
    use objc2_foundation::{NSArray, NSString, NSURL};

    let Some(urls) = paths
        .iter()
        .map(|path| path.to_str().map(|text| NSURL::fileURLWithPath(&NSString::from_str(text))))
        .collect::<Option<Vec<_>>>()
    else {
        return false;
    };
    let objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> =
        urls.into_iter().map(ProtocolObject::from_retained).collect();
    pasteboard.clearContents();
    pasteboard.writeObjects(&NSArray::from_retained_slice(&objects))
}

#[cfg(not(target_os = "macos"))]
fn read_payload() -> Result<ClipboardPayload, CommandError> {
    Ok(ClipboardPayload::Empty)
}

/// Save clipboard bitmap bytes as a temporary PNG the element importer can copy
/// from. TIFF (the common interchange type) is transcoded; PNG is written as
/// is. The OS owns the temp directory's lifetime.
#[cfg(target_os = "macos")]
fn write_temp_image(bytes: &[u8], is_tiff: bool) -> Result<String, CommandError> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = std::env::temp_dir().join(format!("mine-pasted-{stamp}.png"));
    if is_tiff {
        let decoded = image::load_from_memory(bytes)
            .map_err(|e| CommandError::Internal(format!("clipboard image decode failed: {e}")))?;
        decoded
            .save_with_format(&path, image::ImageFormat::Png)
            .map_err(|e| CommandError::Internal(format!("clipboard image save failed: {e}")))?;
    } else {
        std::fs::write(&path, bytes)
            .map_err(|e| CommandError::Internal(format!("clipboard image save failed: {e}")))?;
    }
    Ok(path.to_string_lossy().to_string())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{NSPasteboard, NSPasteboardWriting};
    use objc2_foundation::{NSArray, NSString, NSURL};
    use unicode_normalization::UnicodeNormalization;

    use super::file_paths;

    /// NSPasteboard is not thread-safe: two tests writing and reading their
    /// own unique pasteboards on parallel test threads read each other's
    /// items (seen 29.11.2026: a web address read back as a file, a second
    /// file missing). The tests take turns.
    static PASTEBOARD_TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn pasteboard_turn() -> std::sync::MutexGuard<'static, ()> {
        PASTEBOARD_TURN.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A private pasteboard with a unique name: the clipboard the person uses
    /// is never touched.
    fn pasteboard_with(urls: Vec<Retained<NSURL>>) -> Retained<NSPasteboard> {
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        pasteboard.clearContents();
        let objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> =
            urls.into_iter().map(ProtocolObject::from_retained).collect();
        assert!(pasteboard.writeObjects(&NSArray::from_retained_slice(&objects)));
        pasteboard
    }

    /// Frees the pasteboard in the pasteboard server, which otherwise keeps a
    /// uniquely named one until logout. The binding does not wrap the method.
    fn release(pasteboard: &NSPasteboard) {
        // SAFETY: `releaseGlobally` takes no arguments and returns nothing.
        let () = unsafe { objc2::msg_send![pasteboard, releaseGlobally] };
    }

    #[test]
    fn reads_copied_files_in_order_including_a_file_reference() {
        let _turn = pasteboard_turn();
        let dir = tempfile::tempdir().expect("temp dir");
        let dir = dir.path().canonicalize().expect("canonical temp dir");
        let first = dir.join("Моё фото #1.jpg");
        let second = dir.join("note.md");
        std::fs::write(&first, b"a").expect("write first");
        std::fs::write(&second, b"b").expect("write second");
        let first_url = NSURL::fileURLWithPath(&NSString::from_str(first.to_str().unwrap()));
        let second_reference = NSURL::fileURLWithPath(&NSString::from_str(second.to_str().unwrap()))
            .fileReferenceURL()
            .expect("file reference URL");
        assert!(second_reference.absoluteString().unwrap().to_string().contains("/.file/id="));

        let pasteboard = pasteboard_with(vec![first_url, second_reference]);
        let paths = file_paths(&pasteboard);
        release(&pasteboard);

        // A file URL carries the name decomposed (NFD); the names are
        // compared in one form.
        let nfc = |path: &str| path.nfc().collect::<String>();
        let paths: Vec<String> = paths.iter().map(|path| nfc(path)).collect();
        assert_eq!(paths, [nfc(first.to_str().unwrap()), nfc(second.to_str().unwrap())]);
    }

    /// Copy Media puts every file on the clipboard as Finder does, in its
    /// order: the paste of Mine reads them back as the files they are.
    #[test]
    fn copied_media_files_are_on_the_clipboard_as_files_in_their_order() {
        let _turn = pasteboard_turn();
        let dir = tempfile::tempdir().expect("temp dir");
        let dir = dir.path().canonicalize().expect("canonical temp dir");
        let picture = dir.join("photo.jpg");
        let video = dir.join("clip.mp4");
        std::fs::write(&picture, b"a").expect("write picture");
        std::fs::write(&video, b"b").expect("write video");
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        let written = super::write_file_urls(&pasteboard, &[picture.clone(), video.clone()]);
        let paths = file_paths(&pasteboard);
        release(&pasteboard);

        assert!(written);
        assert_eq!(paths, [picture.to_str().unwrap(), video.to_str().unwrap()]);
    }

    #[test]
    fn a_web_address_is_not_a_file() {
        let _turn = pasteboard_turn();
        let web = NSURL::URLWithString(&NSString::from_str("https://example.com/a.jpg")).unwrap();
        let pasteboard = pasteboard_with(vec![web]);
        let paths = file_paths(&pasteboard);
        release(&pasteboard);

        assert!(paths.is_empty());
    }
}
