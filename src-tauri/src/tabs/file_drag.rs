//! A medium of the open element dragged out of Mine as its file
//! (SPEC_MEDIA_ASSET_ACTIONS.md, «Медиа наружу»; decision of the user
//! 02.12.2026).
//!
//! A press on a picture or a video of the open element tells the backend which
//! file of the space it shows (`arm_media_file_drag`). While the button is
//! down the monitor of `drag.rs` watches the pointer. Inside the window
//! nothing changes: the page's own drag of the picture finds the page's
//! targets, a video's controls take the press. The first move past the
//! window's edge begins AppKit's dragging session with that move
//! (`-[NSView beginDraggingSessionWithItems:event:source:]`). The session
//! carries the file's URL, as a file dragged from Finder, so a messenger, a
//! mail or Finder takes the file itself.
//!
//! Once the session runs AppKit tracks the mouse, and the page hears no move
//! and no release. WebCore expects balanced presses and releases, so as the
//! session ends the page gets the release the session took, as WebKit does
//! after its own drags (`WebHTMLView.mm`, `draggedImage:endedAt:operation:`).

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Webview};

use crate::commands::space_events::emit_to_labels;

/// Told to the page whose medium left its window as a file: its own drag of
/// the picture takes nothing now, and its picture under the pointer goes.
pub const MEDIA_FILE_DRAG_OUT_EVENT: &str = "media-file-drag-out";

/// The picture under the pointer fits in the box of the page's own
/// (`max-w-64 max-h-48` of the media's `DragOverlay`, App.tsx), in points.
const PICTURE_MAX_WIDTH_PT: f64 = 256.0;
const PICTURE_MAX_HEIGHT_PT: f64 = 192.0;
/// Pixels read for it: two per point, for a Retina screen.
const PICTURE_PIXELS_PER_POINT: f64 = 2.0;
/// The file's icon, for a medium of which no picture is read, in points.
const ICON_SIDE_PT: f64 = 64.0;
/// The pointer's tip stands this far inside the picture's top left corner,
/// as at the page's own (`CURSOR_TIP_INSET_PX`, SPEC_OUTSIDE_WINDOW.md, ПК1).
const CURSOR_TIP_INSET_PT: f64 = 4.0;

/// The picture under the pointer, as PNG bytes, and its size in points.
struct DragPicture {
    png: Vec<u8>,
    width: f64,
    height: f64,
}

/// A press on a medium, from the press until the button goes up.
struct Pressed {
    number: u64,
    /// The tab page the press is in.
    label: String,
    path: PathBuf,
    picture: Option<DragPicture>,
    /// AppKit's session carries the file: the pointer left the window.
    out: bool,
}

static PRESSED: Mutex<Option<Pressed>> = Mutex::new(None);
static PRESSES: AtomicU64 = AtomicU64::new(0);

fn pressed() -> std::sync::MutexGuard<'static, Option<Pressed>> {
    PRESSED.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A medium is pressed: the monitor's moves and release belong to it.
pub fn is_pressed() -> bool {
    pressed().is_some()
}

/// AppKit's session carries a file of Mine: a window of Mine does not take
/// it as a file dropped from outside.
pub fn carrying() -> bool {
    pressed().as_ref().is_some_and(|press| press.out)
}

/// The press is over, or another drag took the mouse.
pub fn forget() {
    *pressed() = None;
    native::let_go();
}

/// The tab page `page` was pressed on a medium whose file is `path`: watched
/// from now on while the button is down. The picture under the pointer is
/// read here, off the main thread, while the pointer is still inside.
pub fn arm(app: &AppHandle, page: &Webview, path: PathBuf) {
    let number = PRESSES.fetch_add(1, Ordering::Relaxed) + 1;
    *pressed() = Some(Pressed {
        number,
        label: page.label().to_string(),
        path: path.clone(),
        picture: None,
        out: false,
    });
    let handle = app.clone();
    let held = page.with_webview(move |view| native::hold(&handle, number, view.inner() as usize));
    if let Err(error) = held {
        log::warn!("media file drag: the page is gone: {error}");
        forget_press(number);
        return;
    }
    let picture = drag_picture(&path);
    if let Some(press) = pressed().as_mut().filter(|press| press.number == number) {
        press.picture = picture;
    }
}

/// Forget the press `number`, unless a newer one took its place.
fn forget_press(number: u64) {
    let mut guard = pressed();
    if guard.as_ref().is_some_and(|press| press.number == number) {
        *guard = None;
    }
}

/// The picture of the medium at `path` under the pointer: the picture
/// itself, or the frame that stands for a video, reduced to the page's box;
/// `None` leaves the file's icon.
fn drag_picture(path: &Path) -> Option<DragPicture> {
    #[cfg(target_os = "macos")]
    {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let pixels = (PICTURE_MAX_WIDTH_PT * PICTURE_PIXELS_PER_POINT) as u32;
        let image = crate::storage::system_picture::reduced_picture(path, pixels)
            .map(image::DynamicImage::ImageRgba8)
            .or_else(|_| crate::storage::system_video::poster_frame(path, pixels).map(image::DynamicImage::ImageRgb8))
            .ok()?;
        let mut png = Vec::new();
        image.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
        let (width, height) = fit_points(image.width(), image.height());
        Some(DragPicture { png, width, height })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
}

/// The size in points of a picture of `width` × `height` pixels under the
/// pointer: two pixels a point, no larger than the page's box, its proportion
/// kept.
fn fit_points(width: u32, height: u32) -> (f64, f64) {
    let width = f64::from(width.max(1)) / PICTURE_PIXELS_PER_POINT;
    let height = f64::from(height.max(1)) / PICTURE_PIXELS_PER_POINT;
    let scale = (PICTURE_MAX_WIDTH_PT / width).min(PICTURE_MAX_HEIGHT_PT / height).min(1.0);
    (width * scale, height * scale)
}

/// A move of the pointer with the medium pressed: past the window's edge the
/// file goes to AppKit's session, begun with this move. Whether the move is
/// the session's and no page's.
#[cfg(target_os = "macos")]
pub fn on_moved(app: &AppHandle, event: &objc2_app_kit::NSEvent) -> bool {
    let (label, path, picture) = {
        let guard = pressed();
        let Some(press) = guard.as_ref() else { return false };
        if press.out {
            // Moves AppKit queued before the session took the mouse.
            return true;
        }
        let picture = press.picture.as_ref().map(|picture| (picture.png.clone(), picture.width, picture.height));
        (press.label.clone(), press.path.clone(), picture)
    };
    if !native::left_the_window() {
        return false;
    }
    match native::begin_session(app, event, &path, picture) {
        Ok(()) => {
            if let Some(press) = pressed().as_mut() {
                press.out = true;
            }
            emit_to_labels(app, [label], MEDIA_FILE_DRAG_OUT_EVENT, ());
            true
        }
        Err(error) => {
            log::warn!("media file drag: no session for {}: {error}", path.display());
            forget();
            false
        }
    }
}

/// The button went up, or Escape cancelled the page's drag, before the
/// pointer left the window: the press is over. Once AppKit's session carries
/// the file, its end is the press's end.
pub fn press_ended() {
    if !carrying() {
        forget();
    }
}

/// AppKit's session ended, dropped or not: the press is over, and the
/// monitor goes.
fn session_ended(app: &AppHandle) {
    *pressed() = None;
    super::drag::stop_following(app);
}

#[cfg(target_os = "macos")]
mod native {
    use std::cell::RefCell;
    use std::path::Path;

    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2::{define_class, msg_send, AllocAnyThread, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
    use objc2_app_kit::{
        NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEvent,
        NSEventType, NSImage, NSView, NSWorkspace,
    };
    use objc2_foundation::{NSArray, NSData, NSObject, NSObjectProtocol, NSPoint, NSProcessInfo, NSRect, NSSize, NSString, NSURL};
    use tauri::AppHandle;

    use super::{CURSOR_TIP_INSET_PT, ICON_SIDE_PT};

    thread_local! {
        /// The page pressed on a medium, while the press lasts.
        static PAGE: RefCell<Option<Retained<NSView>>> = const { RefCell::new(None) };
        /// The source of the running session: AppKit does not keep it.
        static SOURCE: RefCell<Option<Retained<FileDragSource>>> = const { RefCell::new(None) };
    }

    define_class!(
        // SAFETY: NSObject has no subclassing requirements; the methods
        // answer AppKit's questions of a dragging source, and `Drop` is not
        // implemented.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "MineFileDragSource"]
        #[ivars = AppHandle]
        struct FileDragSource;

        unsafe impl NSObjectProtocol for FileDragSource {}

        unsafe impl NSDraggingSource for FileDragSource {
            /// Another app takes a copy of the file; a window of Mine takes
            /// nothing, the file is already in the space.
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn operation_mask(&self, _session: &NSDraggingSession, context: NSDraggingContext) -> NSDragOperation {
                if context == NSDraggingContext::OutsideApplication {
                    NSDragOperation::Copy
                } else {
                    NSDragOperation::None
                }
            }

            #[unsafe(method(draggingSession:endedAtPoint:operation:))]
            fn ended(&self, _session: &NSDraggingSession, point: NSPoint, _operation: NSDragOperation) {
                release_page(point);
                let app = self.ivars().clone();
                super::session_ended(&app);
                // The source is let go after AppKit is done calling it.
                let _ = app.run_on_main_thread(|| {
                    let _ = SOURCE.with(|slot| slot.borrow_mut().take());
                });
            }
        }
    );

    impl FileDragSource {
        fn new(mtm: MainThreadMarker, app: AppHandle) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(app);
            // SAFETY: NSObject's designated initialiser.
            unsafe { msg_send![super(this), init] }
        }
    }

    /// Whether the left button is down now.
    fn button_down() -> bool {
        NSEvent::pressedMouseButtons() & 1 == 1
    }

    /// On the main thread: the page at `view` was pressed on a medium, press
    /// `number`. Watched while the button is down; a press whose button
    /// already went up, or one made while another drag runs, is forgotten.
    pub fn hold(app: &AppHandle, number: u64, view: usize) {
        if !button_down() || super::super::drag::busy() {
            super::forget_press(number);
            return;
        }
        // SAFETY: the live WKWebView Tauri hands the closure, on the main
        // thread.
        let Some(page) = (unsafe { (view as *const NSView).as_ref() }) else {
            super::forget_press(number);
            return;
        };
        PAGE.with(|slot| *slot.borrow_mut() = Some(page.retain()));
        super::super::drag::follow_pointer(app);
    }

    /// The press is over: the page is let go.
    pub fn let_go() {
        if MainThreadMarker::new().is_some() {
            PAGE.with(|slot| slot.borrow_mut().take());
        }
    }

    /// Whether the pointer is past the edge of the pressed page's window.
    pub fn left_the_window() -> bool {
        PAGE.with(|slot| {
            let page = slot.borrow();
            let Some(window) = page.as_ref().and_then(|page| page.window()) else { return false };
            let at = NSEvent::mouseLocation();
            let frame = window.frame();
            !(at.x >= frame.origin.x
                && at.x <= frame.origin.x + frame.size.width
                && at.y >= frame.origin.y
                && at.y <= frame.origin.y + frame.size.height)
        })
    }

    /// Begin AppKit's session with `event` carrying the file at `path`, its
    /// picture under the pointer (`picture`: PNG and size in points), else
    /// its icon.
    pub fn begin_session(
        app: &AppHandle,
        event: &NSEvent,
        path: &Path,
        picture: Option<(Vec<u8>, f64, f64)>,
    ) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
        let page = PAGE.with(|slot| slot.borrow().clone()).ok_or("no page")?;
        let path_text = path.to_str().ok_or("the path is not UTF-8")?;
        let file = NSURL::fileURLWithPath(&NSString::from_str(path_text));
        let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), ProtocolObject::from_ref(&*file));
        let image = picture
            .and_then(|(png, width, height)| {
                let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&png))?;
                image.setSize(NSSize::new(width, height));
                Some(image)
            })
            .unwrap_or_else(|| {
                let icon = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(path_text));
                icon.setSize(NSSize::new(ICON_SIDE_PT, ICON_SIDE_PT));
                icon
            });
        let size = image.size();
        let tip = page.convertPoint_fromView(event.locationInWindow(), None);
        // The picture's top left corner stands just above and left of the
        // pointer's tip, whichever way the page's coordinates run.
        let top = if page.isFlipped() {
            tip.y - CURSOR_TIP_INSET_PT
        } else {
            tip.y + CURSOR_TIP_INSET_PT - size.height
        };
        let frame = NSRect::new(NSPoint::new(tip.x - CURSOR_TIP_INSET_PT, top), size);
        // SAFETY: an NSImage is the documented contents of a dragging item.
        unsafe { item.setDraggingFrame_contents(frame, Some(&image)) };
        let source = FileDragSource::new(mtm, app.clone());
        let items = NSArray::from_retained_slice(&[item]);
        let session = objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
            page.beginDraggingSessionWithItems_event_source(&items, event, ProtocolObject::from_ref(&*source))
        }))
        .map_err(|thrown| format!("AppKit threw {thrown:?}"))?;
        // A file let go where nothing takes it vanishes, as Mine's own
        // dragged things do (SPEC_OUTSIDE_WINDOW.md, ПК5): no flight back.
        session.setAnimatesToStartingPositionsOnCancelOrFail(false);
        SOURCE.with(|slot| *slot.borrow_mut() = Some(source));
        Ok(())
    }

    /// The page gets the release AppKit's session took, at `point` on the
    /// screen: WebCore expects balanced presses and releases, and the page's
    /// own drag ends on it (WebKit's `WebHTMLView.mm` does the same after
    /// its drags).
    fn release_page(point: NSPoint) {
        let Some(page) = PAGE.with(|slot| slot.borrow_mut().take()) else { return };
        let Some(window) = page.window() else { return };
        let release = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            NSEventType::LeftMouseUp,
            window.convertPointFromScreen(point),
            // SAFETY: `+[NSEvent modifierFlags]`, the keys held now.
            unsafe { msg_send![NSEvent::class(), modifierFlags] },
            NSProcessInfo::processInfo().systemUptime(),
            window.windowNumber(),
            None,
            0,
            1,
            0.0,
        );
        if let Some(release) = release {
            page.mouseUp(&release);
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use tauri::AppHandle;

    pub fn hold(_app: &AppHandle, number: u64, _view: usize) {
        super::forget_press(number);
    }
    pub fn let_go() {}
}

#[cfg(test)]
mod tests {
    use super::fit_points;

    /// The picture under the pointer keeps its proportion inside the page's
    /// box of 256 × 192 points, two pixels a point, and is never enlarged.
    #[test]
    fn the_picture_fits_the_pages_box() {
        assert_eq!(fit_points(512, 256), (256.0, 128.0));
        assert_eq!(fit_points(512, 512), (192.0, 192.0));
        assert_eq!(fit_points(100, 50), (50.0, 25.0));
        assert_eq!(fit_points(0, 0), (0.5, 0.5));
    }
}
