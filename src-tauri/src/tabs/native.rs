//! What Tauri does not offer for tab pages on macOS (SPEC_TABS.md, В5, В25,
//! В26, В83): the layer order of two pages, a page without its own
//! background, the window's background colour, the title bar's height, the
//! pointer in a window that is not active (В85) and that window's move by a
//! place it is dragged by (В88); and the system's action of a stock Edit
//! menu item (SPEC_EDITING.md, Л12).

use tauri::{AppHandle, Webview, Window};

use crate::domain::edit_menu::EditMenuCommand;
use crate::outside_window::RevealMotion;

/// A colour `#rrggbb` as three channels from 0 to 1.
pub fn parse_hex_color(hex: &str) -> Option<(f64, f64, f64)> {
    let digits = hex.strip_prefix('#')?;
    if digits.len() != 6 || !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |at: usize| u8::from_str_radix(&digits[at..at + 2], 16).ok().map(|v| f64::from(v) / 255.0);
    Some((channel(0)?, channel(2)?, channel(4)?))
}

/// `NSApplicationPresentationFullScreen`.
const PRESENTATION_FULL_SCREEN: usize = 1 << 10;
/// `NSApplicationPresentationAutoHideToolbar`.
const PRESENTATION_AUTO_HIDE_TOOLBAR: usize = 1 << 11;

/// The presentation a window takes in full screen (В83): the proposed one,
/// with the toolbar hidden until the pointer reaches the top of the screen,
/// together with the title bar. Otherwise AppKit keeps a toolbar on screen
/// in full screen, in its own window over the top of the content, and the
/// compact title bar's empty toolbar covers the tab bar's row (measured
/// 05.10.2026). The option is valid only with full screen, so any other
/// presentation passes unchanged.
pub fn full_screen_presentation(proposed: usize) -> usize {
    if proposed & PRESENTATION_FULL_SCREEN == 0 {
        proposed
    } else {
        proposed | PRESENTATION_AUTO_HIDE_TOOLBAR
    }
}

/// `NSTrackingMouseMoved`.
const TRACKING_MOUSE_MOVED: usize = 0x02;
/// `NSTrackingActiveWhenFirstResponder`.
const TRACKING_ACTIVE_WHEN_FIRST_RESPONDER: usize = 0x10;
/// `NSTrackingActiveInKeyWindow`.
const TRACKING_ACTIVE_IN_KEY_WINDOW: usize = 0x20;
/// `NSTrackingActiveInActiveApp`.
const TRACKING_ACTIVE_IN_ACTIVE_APP: usize = 0x40;
/// `NSTrackingActiveAlways`.
const TRACKING_ACTIVE_ALWAYS: usize = 0x80;
/// The four options of which exactly one says when an area is active.
const TRACKING_ACTIVE_ANY: usize = TRACKING_ACTIVE_WHEN_FIRST_RESPONDER
    | TRACKING_ACTIVE_IN_KEY_WINDOW
    | TRACKING_ACTIVE_IN_ACTIVE_APP
    | TRACKING_ACTIVE_ALWAYS;

/// The options a page's pointer tracking area takes instead of `options`
/// (SPEC_TABS.md, В85), or `None` to keep them. WebKit tracks the pointer
/// over a page with an area active only in the key window
/// (`trackingAreaOptions()` in WebViewImpl.mm) unless the system shows
/// scroll bars always, when it makes the same area active always itself
/// (`PageClientImpl::recommendedScrollbarStyleDidChange`). Without the
/// pointer's moves a window that is not key shows no hover. The same
/// options with "always" give the pages of every window the hover that
/// setting gives them. An area WebKit already made "always" keeps its
/// options and is still replaced, for the owner of the substitute, which
/// lets every exit reach the page. Any other area passes unchanged.
pub fn background_tracking_options(options: usize) -> Option<usize> {
    let followed = options & (TRACKING_ACTIVE_IN_KEY_WINDOW | TRACKING_ACTIVE_ALWAYS) != 0;
    if options & TRACKING_MOUSE_MOVED == 0 || !followed {
        return None;
    }
    Some((options & !TRACKING_ACTIVE_ANY) | TRACKING_ACTIVE_ALWAYS)
}

/// What a double click on a window's title bar does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TitleDoubleClick {
    /// Zoom the window, or return it from the zoom.
    Zoom,
    /// Put the window into the Dock.
    Minimize,
    /// Nothing.
    Nothing,
}

/// The action of a double click on the chrome (SPEC_TABS.md, В88) by the
/// system's setting «Double-click a window's title bar to», the global
/// default `AppleActionOnDoubleClick`: `Minimize` minimizes, `None` does
/// nothing. Every other value zooms, and so does a setting never touched:
/// the system's own choice then is to fill or zoom the window.
pub fn title_double_click(setting: Option<&str>) -> TitleDoubleClick {
    match setting {
        Some("Minimize") => TitleDoubleClick::Minimize,
        Some("None") => TitleDoubleClick::Nothing,
        _ => TitleDoubleClick::Zoom,
    }
}

/// What the page answers a first press with (`src/lib/windowDragPlaces.ts`).
#[cfg(any(target_os = "macos", test))]
const WINDOW_DRAG_QUESTION: &str = "__MINE_WINDOW_DRAG_PLACE_AT__";

/// The script that asks a page whether a place the window is dragged by
/// stands at this point, in CSS pixels (SPEC_TABS.md, В88). A page without
/// the function answers no.
#[cfg(any(target_os = "macos", test))]
pub fn window_drag_question(x: f64, y: f64) -> String {
    format!("window.{WINDOW_DRAG_QUESTION}?.({x}, {y}) === true")
}

/// A press `AppKit` asked a page to accept as the first one: a press on a
/// window that is not key, or on any window while Mine is not the active app.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FirstPress {
    /// The page takes the press itself (the menu's window does).
    pub accepted: bool,
    /// The left button went down.
    pub left_button: bool,
    /// The window is full screen.
    pub full_screen: bool,
    /// The press, in points down from the window's top edge.
    pub from_top: f64,
    /// The height of the window's title bar zone, in points.
    pub title_bar: f64,
}

/// Whether the page under a first press is asked if the press lies on a
/// place the window is dragged by (SPEC_TABS.md, В88, «Окно без фокуса»).
/// A press the page accepts is the page's own. A full-screen window does
/// not move. In the title bar zone `AppKit` moves the window itself when
/// the page refuses the press (measured 13.12.2026, macOS 27.3): the tab
/// bar lies there, and a second drag beside the system's would fight it.
/// Everywhere else nothing moves the window unless Mine does.
#[cfg(any(target_os = "macos", test))]
pub fn first_press_asks_page(press: FirstPress) -> bool {
    !press.accepted && press.left_button && !press.full_screen && press.from_top >= press.title_bar
}

/// What stands when the page's answer to a first press arrives.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FirstPressAnswer {
    /// The page found a place the window is dragged by at the press.
    pub on_place: bool,
    /// No press came after the one the answer is for.
    pub latest: bool,
    /// The left button is still down.
    pub held: bool,
    /// The window is full screen now.
    pub full_screen: bool,
}

/// Whether the answer starts the window's move. A button already let go
/// was a press that only made the window active, as on the tab bar; an
/// answer to an earlier press moves nothing.
#[cfg(any(target_os = "macos", test))]
pub fn first_press_moves_window(answer: FirstPressAnswer) -> bool {
    answer.on_place && answer.latest && answer.held && !answer.full_screen
}

/// `NSEventTypeLeftMouseUp`.
#[cfg(any(target_os = "macos", test))]
const LEFT_MOUSE_UP: usize = 2;

/// Whether the page that began a move of its window is owed the release
/// of its press (SPEC_TABS.md, В88, «Отпускание после перетаскивания»).
/// `-[NSWindow performWindowDragWithEvent:]` hands the move to the window
/// server and returns at once, and the release that ends the move may not
/// be sent to the app (Apple's documentation of the method). With the
/// button already up when the move begins, the page heard its release.
#[cfg(any(target_os = "macos", test))]
pub fn window_drag_owes_release(left_held: bool) -> bool {
    left_held
}

/// What stands when a pointer event reaches a page.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OwedRelease {
    /// The page began a move of its window and has heard no release since.
    pub owed: bool,
    /// The left button is down now.
    pub left_held: bool,
}

/// Whether the page is given the release it is owed before the pointer
/// event it is about to hear. While the button is down the move still
/// runs; the first move, entry or exit with the button up is the first
/// thing the page hears after it.
#[cfg(any(target_os = "macos", test))]
pub fn owed_release_is_due(state: OwedRelease) -> bool {
    state.owed && !state.left_held
}

/// Whether an event the page hears on `mouseUp:` is the release it was
/// owed: the left button's own. wry passes the releases of the mouse's side
/// buttons through the same method.
#[cfg(any(target_os = "macos", test))]
pub fn release_settles_window_drag(event_type: usize) -> bool {
    event_type == LEFT_MOUSE_UP
}

#[cfg(target_os = "macos")]
mod first_press {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSString};

    use super::{first_press_asks_page, first_press_moves_window, window_drag_question, FirstPress, FirstPressAnswer};
    use crate::frame_context_menu::css_point;
    use crate::right_press::asks_for_menu;

    /// `-[NSView acceptsFirstMouse:]`.
    type AcceptsFirstMouse = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> Bool;

    /// The answer Mine's stands in front of, taken from the class before
    /// the hook went in: wry's own (`WryWebView`).
    struct Original {
        class: usize,
        accepts: Imp,
    }

    static ORIGINAL: OnceLock<Option<Original>> = OnceLock::new();

    /// The number of the last first press a page was asked about: the
    /// page's answer names its press, so a late one cannot move the window
    /// for the next.
    static LAST_PRESS: AtomicU64 = AtomicU64::new(0);

    /// `NSEventTypeLeftMouseDown`.
    const LEFT_MOUSE_DOWN: usize = 1;
    /// `NSWindowStyleMaskFullScreen`.
    const STYLE_FULL_SCREEN: usize = 1 << 14;
    /// The left button in `+[NSEvent pressedMouseButtons]`.
    const LEFT_BUTTON: usize = 1 << 0;

    /// Mine's answer: the page's own, but for a press that asks for a menu
    /// (Control with the left button), which the page always hears: the
    /// right button's press is asked of no one, and the two are one gesture
    /// (SPEC_TABS.md, В85). Another press the page refuses is one it will
    /// never hear (SPEC_TABS.md, В85), so the page is asked
    /// here whether the press lies on a place the window is dragged by.
    unsafe extern "C-unwind" fn accepts_first_mouse(this: &AnyObject, cmd: Sel, event: *mut AnyObject) -> Bool {
        let Some(original) = ORIGINAL.get().and_then(Option::as_ref) else {
            return Bool::NO;
        };
        // SAFETY: the implementation this one replaced, with the same
        // signature, on the thread AppKit asks on.
        let accepted = std::mem::transmute::<Imp, AcceptsFirstMouse>(original.accepts)(this, cmd, event);
        if let Some(event) = event.as_ref() {
            if asks_for_menu(msg_send![event, type], msg_send![event, modifierFlags]) {
                return Bool::YES;
            }
            ask_page(this, event, accepted.as_bool());
        }
        accepted
    }

    /// Ask `page` whether the press of `event` lies on a place its window
    /// is dragged by, and move the window when it says yes while the button
    /// is still down. The move is the one `AppKit` starts itself for a
    /// refused press in the title bar zone: `performWindowDragWithEvent:`
    /// with the press. No window, a script error and a page without places
    /// all leave the press what it was: the one that made the window active.
    ///
    /// # Safety
    /// `page` is a live `WKWebView` and `event` a live mouse event, on the
    /// main thread.
    unsafe fn ask_page(page: &AnyObject, event: &AnyObject, accepted: bool) {
        let window: *mut AnyObject = msg_send![page, window];
        let Some(window) = Retained::retain(window) else {
            return;
        };
        let kind: usize = msg_send![event, type];
        let style: usize = msg_send![&*window, styleMask];
        let frame: NSRect = msg_send![&*window, frame];
        let layout: NSRect = msg_send![&*window, contentLayoutRect];
        let at: NSPoint = msg_send![event, locationInWindow];
        let press = FirstPress {
            accepted,
            left_button: kind == LEFT_MOUSE_DOWN,
            full_screen: style & STYLE_FULL_SCREEN != 0,
            from_top: frame.size.height - at.y,
            title_bar: frame.size.height - layout.size.height,
        };
        if !first_press_asks_page(press) {
            return;
        }
        let Some(event) = Retained::retain(std::ptr::from_ref(event).cast_mut()) else {
            return;
        };
        let nothing: *const AnyObject = std::ptr::null();
        let point: NSPoint = msg_send![page, convertPoint: at, fromView: nothing];
        let bounds: NSRect = msg_send![page, bounds];
        let flipped: bool = msg_send![page, isFlipped];
        let zoom: f64 = msg_send![page, pageZoom];
        let point = css_point(point.x, point.y, bounds.size.height, flipped, zoom);
        let script = NSString::from_str(&window_drag_question(point.x, point.y));
        let number = LAST_PRESS.fetch_add(1, Ordering::Relaxed) + 1;
        let answered = RcBlock::new(move |result: *mut AnyObject, _error: *mut AnyObject| {
            // SAFETY: WebKit hands a live object or nil. The script's value
            // is always a boolean, an `NSNumber` here; an error leaves nil.
            // The window and the press are kept alive by this closure.
            unsafe {
                let held: usize = msg_send![class!(NSEvent), pressedMouseButtons];
                let style: usize = msg_send![&*window, styleMask];
                let answer = FirstPressAnswer {
                    on_place: result.as_ref().is_some_and(|result| msg_send![result, boolValue]),
                    latest: LAST_PRESS.load(Ordering::Relaxed) == number,
                    held: held & LEFT_BUTTON != 0,
                    full_screen: style & STYLE_FULL_SCREEN != 0,
                };
                if first_press_moves_window(answer) {
                    let () = msg_send![&*window, performWindowDragWithEvent: &*event];
                }
            }
        });
        // WebKit copies the closure and calls it once on the main thread, so
        // it needs no `Send`.
        let () = msg_send![page, evaluateJavaScript: &*script, completionHandler: &*answered];
    }

    /// Put Mine's answer in front of `class`'s `acceptsFirstMouse:`, once
    /// per process. True when `class` has it, now or from before.
    pub fn install(class: &AnyClass) -> bool {
        let target = std::ptr::from_ref(class).cast_mut();
        let mut first = false;
        // The original is saved before the hook goes in: the hook never
        // runs without the answer it passes on.
        let installed = ORIGINAL.get_or_init(|| {
            first = true;
            Some(Original {
                class: target as usize,
                accepts: class.instance_method(sel!(acceptsFirstMouse:))?.implementation(),
            })
        });
        if first && installed.is_some() {
            // SAFETY: the replacement has the selector's signature and the
            // encoding of the method it replaces, and calls the
            // implementation saved above.
            unsafe {
                let hook = std::mem::transmute::<AcceptsFirstMouse, Imp>(accepts_first_mouse);
                if let Some(method) = class.instance_method(sel!(acceptsFirstMouse:)) {
                    let types = objc2::ffi::method_getTypeEncoding(method);
                    objc2::ffi::class_replaceMethod(target, sel!(acceptsFirstMouse:), hook, types);
                }
            }
        }
        installed
            .as_ref()
            .is_some_and(|original| original.class == target as usize)
    }
}

#[cfg(target_os = "macos")]
mod drag_release {
    use std::sync::OnceLock;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSNumber, NSPoint};

    use super::{owed_release_is_due, release_settles_window_drag, window_drag_owes_release, OwedRelease, LEFT_MOUSE_UP};

    /// `-[NSResponder mouseUp:]`.
    type MouseUp = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject);

    /// The `mouseUp:` Mine's stands in front of, taken from the class
    /// before the hook went in: the one wry's page inherits from WebKit.
    struct Original {
        class: usize,
        mouse_up: Imp,
    }

    static ORIGINAL: OnceLock<Option<Original>> = OnceLock::new();

    /// The key of the mark a page carries while it is owed a release. The
    /// mark lives on the page, so it goes with the page.
    static OWED_KEY: u8 = 0;

    /// The left button in `+[NSEvent pressedMouseButtons]`.
    const LEFT_BUTTON: usize = 1 << 0;

    /// Whether the left button is down now.
    pub fn left_button_held() -> bool {
        // SAFETY: a class method that reads the state of the mouse.
        let held: usize = unsafe { msg_send![class!(NSEvent), pressedMouseButtons] };
        held & LEFT_BUTTON != 0
    }

    /// # Safety
    /// `page` is a live object, on the main thread.
    unsafe fn set_owed(page: &AnyObject, owed: bool) {
        let mark = owed.then(|| NSNumber::new_bool(true));
        let value = mark
            .as_ref()
            .map_or(std::ptr::null_mut(), |mark| Retained::as_ptr(mark).cast::<AnyObject>().cast_mut());
        objc2::ffi::objc_setAssociatedObject(
            std::ptr::from_ref(page).cast_mut(),
            std::ptr::addr_of!(OWED_KEY).cast(),
            value,
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
    }

    /// # Safety
    /// `page` is a live object, on the main thread.
    unsafe fn owed(page: &AnyObject) -> bool {
        !objc2::ffi::objc_getAssociatedObject(std::ptr::from_ref(page), std::ptr::addr_of!(OWED_KEY).cast()).is_null()
    }

    /// `page` asked for a move of its window with a press it heard: the
    /// move's end will not reach it, so it is owed the release.
    ///
    /// # Safety
    /// `page` is a live `WKWebView`, on the main thread.
    pub unsafe fn window_drag_began(page: &AnyObject, left_held: bool) {
        if window_drag_owes_release(left_held) {
            set_owed(page, true);
        }
    }

    /// A move, an entry or an exit of the pointer is about to reach `page`:
    /// a page still owed its release hears the release first, at the point
    /// and the time of `event`. The click count is 0, as `AppKit` gives a
    /// release that came too late after its press to be a click
    /// (`-[NSEvent clickCount]`).
    ///
    /// # Safety
    /// `page` is a live `WKWebView` and `event` a live pointer event or
    /// null, on the main thread.
    pub unsafe fn before_pointer_event(page: &AnyObject, event: *mut AnyObject, left_held: bool) {
        let state = OwedRelease {
            owed: owed(page),
            left_held,
        };
        if !owed_release_is_due(state) {
            return;
        }
        // Settled here too: the hook below may stand on another class.
        set_owed(page, false);
        let Some(event) = event.as_ref() else {
            return;
        };
        let at: NSPoint = msg_send![event, locationInWindow];
        let flags: usize = msg_send![event, modifierFlags];
        let time: f64 = msg_send![event, timestamp];
        let window: isize = msg_send![event, windowNumber];
        let nothing: *const AnyObject = std::ptr::null();
        let release: Option<Retained<AnyObject>> = msg_send![
            class!(NSEvent),
            mouseEventWithType: LEFT_MOUSE_UP,
            location: at,
            modifierFlags: flags,
            timestamp: time,
            windowNumber: window,
            context: nothing,
            eventNumber: 0isize,
            clickCount: 0isize,
            pressure: 0.0f32
        ];
        if let Some(release) = release {
            let () = msg_send![page, mouseUp: &*release];
        }
    }

    /// Mine's `mouseUp:`: the page's own, after noting that the left
    /// button's release reached the page, so it is owed none.
    unsafe extern "C-unwind" fn mouse_up(this: &AnyObject, cmd: Sel, event: *mut AnyObject) {
        if let Some(event) = event.as_ref() {
            let kind: usize = msg_send![event, type];
            if release_settles_window_drag(kind) {
                set_owed(this, false);
            }
        }
        let Some(original) = ORIGINAL.get().and_then(Option::as_ref) else {
            return;
        };
        // SAFETY: the implementation this one replaced, with the same
        // signature, on the thread AppKit calls it on.
        std::mem::transmute::<Imp, MouseUp>(original.mouse_up)(this, cmd, event);
    }

    /// Put Mine's `mouseUp:` in front of `class`'s, once per process. True
    /// when `class` has it, now or from before.
    pub fn install(class: &AnyClass) -> bool {
        let target = std::ptr::from_ref(class).cast_mut();
        let mut first = false;
        // The original is saved before the hook goes in: the hook never
        // runs without the implementation it calls.
        let installed = ORIGINAL.get_or_init(|| {
            first = true;
            Some(Original {
                class: target as usize,
                mouse_up: class.instance_method(sel!(mouseUp:))?.implementation(),
            })
        });
        if first && installed.is_some() {
            // SAFETY: the replacement has the selector's signature, encoded
            // "v@:@", and calls the implementation saved above.
            unsafe {
                let hook = std::mem::transmute::<MouseUp, Imp>(mouse_up);
                objc2::ffi::class_replaceMethod(target, sel!(mouseUp:), hook, c"v@:@".as_ptr());
            }
        }
        installed
            .as_ref()
            .is_some_and(|original| original.class == target as usize)
    }
}

#[cfg(target_os = "macos")]
mod tracking {
    use std::sync::OnceLock;

    use objc2::rc::{Allocated, Retained, Weak};
    use objc2::runtime::{AnyClass, AnyObject, Imp, NSObject, Sel};
    use objc2::{define_class, msg_send, sel, AnyThread, DefinedClass};
    use objc2_foundation::NSRect;

    /// `-[NSView addTrackingArea:]` and `-[NSView removeTrackingArea:]`.
    type TrackingAreaMethod = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject);

    /// The implementations Mine's stand in front of, taken from the class
    /// before the hook went in: the class's own or the ones it inherits.
    struct Originals {
        class: usize,
        add: Imp,
        remove: Imp,
    }

    static ORIGINALS: OnceLock<Option<Originals>> = OnceLock::new();

    /// The key of the area a view holds in place of the one it was given.
    static SUBSTITUTE_KEY: u8 = 0;
    /// The key of the owner a substitute area answers to: an area does not
    /// retain its owner, so the substitute keeps it.
    static OWNER_KEY: u8 = 0;

    /// What the owner of a substitute area reaches: WebKit's own owner of
    /// the area (`WKMouseTrackingObserver`) and the page the area is on.
    pub struct OwnerIvars {
        webkit_owner: Weak<AnyObject>,
        page: Weak<AnyObject>,
    }

    define_class!(
        // SAFETY: NSObject has no subclassing requirements; the methods only
        // pass the event on, and `Drop` is not implemented.
        #[unsafe(super(NSObject))]
        #[name = "MinePageTrackingOwner"]
        #[ivars = OwnerIvars]
        pub struct PageTrackingOwner;

        impl PageTrackingOwner {
            #[unsafe(method(mouseMoved:))]
            fn mouse_moved(&self, event: *mut AnyObject) {
                self.release_first(event);
                if let Some(owner) = self.ivars().webkit_owner.load() {
                    // SAFETY: WebKit's owner answers mouseMoved:.
                    unsafe { msg_send![&*owner, mouseMoved: event] }
                }
            }

            #[unsafe(method(mouseEntered:))]
            fn mouse_entered(&self, event: *mut AnyObject) {
                self.release_first(event);
                if let Some(owner) = self.ivars().webkit_owner.load() {
                    // SAFETY: WebKit's owner answers mouseEntered:.
                    unsafe { msg_send![&*owner, mouseEntered: event] }
                }
            }

            /// The pointer left the page: the page hears it, whatever the
            /// last move WebKit's owner saw (SPEC_TABS.md, В85). WebKit's
            /// owner passes an exit on only when its last move or entry
            /// found the page topmost under the pointer
            /// (`_viewIsTopmostAtLastMouseLocation`, WebKit 67fc22ee): a
            /// move it receives at a point where another page of the window
            /// is topmost makes it drop the next exit, and the page keeps
            /// its hover. `_simulateMouseExit:` (WKWebViewPrivate.h, macOS 14)
            /// is the same `WebViewImpl::mouseExited` without that check.
            #[unsafe(method(mouseExited:))]
            fn mouse_exited(&self, event: *mut AnyObject) {
                self.release_first(event);
                if let Some(page) = self.ivars().page.load() {
                    // SAFETY: asking a live view about a selector.
                    let direct: bool = unsafe { msg_send![&*page, respondsToSelector: sel!(_simulateMouseExit:)] };
                    if direct {
                        // SAFETY: the page answers it, checked above.
                        unsafe { msg_send![&*page, _simulateMouseExit: event] }
                        return;
                    }
                }
                if let Some(owner) = self.ivars().webkit_owner.load() {
                    // SAFETY: WebKit's owner answers mouseExited:.
                    unsafe { msg_send![&*owner, mouseExited: event] }
                }
            }
        }
    );

    impl PageTrackingOwner {
        /// A page owed the release of a press that moved its window hears
        /// the release before this pointer event (SPEC_TABS.md, В88,
        /// «Отпускание после перетаскивания»): the first one it gets with
        /// the button up is the first thing it hears after the move.
        fn release_first(&self, event: *mut AnyObject) {
            if let Some(page) = self.ivars().page.load() {
                // SAFETY: a live page and the event AppKit handed this
                // owner, on the main thread.
                unsafe {
                    super::drag_release::before_pointer_event(&page, event, super::drag_release::left_button_held());
                }
            }
        }

        fn new(webkit_owner: &AnyObject, page: &AnyObject) -> Retained<Self> {
            let this = Self::alloc().set_ivars(OwnerIvars {
                webkit_owner: Weak::new(webkit_owner),
                page: Weak::new(page),
            });
            // SAFETY: NSObject's designated initialiser.
            unsafe { msg_send![super(this), init] }
        }
    }

    fn originals() -> Option<&'static Originals> {
        ORIGINALS.get().and_then(Option::as_ref)
    }

    /// An area like `area` on `page`, with the options of
    /// [`super::background_tracking_options`] and an owner that passes its
    /// events to `area`'s owner and its exits to `page`, or `None` to keep
    /// `area`.
    unsafe fn substitute_for(page: &AnyObject, area: *mut AnyObject) -> Option<Retained<AnyObject>> {
        let area = area.as_ref()?;
        let options: usize = msg_send![area, options];
        let options = super::background_tracking_options(options)?;
        let rect: NSRect = msg_send![area, rect];
        let webkit_owner: *mut AnyObject = msg_send![area, owner];
        let owner = PageTrackingOwner::new(webkit_owner.as_ref()?, page);
        let user_info: *mut AnyObject = msg_send![area, userInfo];
        let allocated: Allocated<AnyObject> = msg_send![objc2::class!(NSTrackingArea), alloc];
        let substitute: Retained<AnyObject> = msg_send![
            allocated,
            initWithRect: rect,
            options: options,
            owner: &*owner,
            userInfo: user_info
        ];
        // SAFETY: a live area; the association retains the owner for as long
        // as the substitute lives.
        objc2::ffi::objc_setAssociatedObject(
            Retained::as_ptr(&substitute).cast_mut(),
            std::ptr::addr_of!(OWNER_KEY).cast(),
            Retained::as_ptr(&owner).cast::<AnyObject>().cast_mut(),
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        Some(substitute)
    }

    /// Mine's `addTrackingArea:`: the area or its substitute, which the
    /// given area keeps for its removal.
    unsafe extern "C-unwind" fn add_tracking_area(this: &AnyObject, cmd: Sel, area: *mut AnyObject) {
        let Some(originals) = originals() else { return };
        // SAFETY: the implementation this one stands in front of, with the
        // same signature, on the thread AppKit calls it on.
        let add = std::mem::transmute::<Imp, TrackingAreaMethod>(originals.add);
        match substitute_for(this, area) {
            Some(substitute) => {
                // SAFETY: `area` is a live tracking area; the association
                // retains the substitute for as long as the area lives.
                objc2::ffi::objc_setAssociatedObject(
                    area,
                    std::ptr::addr_of!(SUBSTITUTE_KEY).cast(),
                    Retained::as_ptr(&substitute).cast_mut(),
                    objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
                );
                add(this, cmd, Retained::as_ptr(&substitute).cast_mut());
            }
            None => add(this, cmd, area),
        }
    }

    /// Mine's `removeTrackingArea:`: the substitute of the area when it has
    /// one, since the view holds that and not the area.
    unsafe extern "C-unwind" fn remove_tracking_area(this: &AnyObject, cmd: Sel, area: *mut AnyObject) {
        let Some(originals) = originals() else { return };
        // SAFETY: as in `add_tracking_area`.
        let remove = std::mem::transmute::<Imp, TrackingAreaMethod>(originals.remove);
        let substitute = if area.is_null() {
            std::ptr::null()
        } else {
            objc2::ffi::objc_getAssociatedObject(area, std::ptr::addr_of!(SUBSTITUTE_KEY).cast())
        };
        if substitute.is_null() {
            remove(this, cmd, area);
        } else {
            remove(this, cmd, substitute.cast_mut());
        }
    }

    /// Put Mine's tracking area methods in front of `class`'s, once per
    /// process. True when `class` has them, now or from before.
    pub fn install(class: &AnyClass) -> bool {
        let target = std::ptr::from_ref(class).cast_mut();
        let mut first = false;
        // The originals are saved before the hooks go in: a hook never runs
        // without the implementation it calls.
        let installed = ORIGINALS.get_or_init(|| {
            first = true;
            Some(Originals {
                class: target as usize,
                add: class.instance_method(sel!(addTrackingArea:))?.implementation(),
                remove: class.instance_method(sel!(removeTrackingArea:))?.implementation(),
            })
        });
        if first && installed.is_some() {
            // SAFETY: the replacements have the selectors' signature,
            // encoded "v@:@", and call the implementations saved above.
            unsafe {
                let add_hook = std::mem::transmute::<TrackingAreaMethod, Imp>(add_tracking_area);
                let remove_hook = std::mem::transmute::<TrackingAreaMethod, Imp>(remove_tracking_area);
                objc2::ffi::class_replaceMethod(target, sel!(addTrackingArea:), add_hook, c"v@:@".as_ptr());
                objc2::ffi::class_replaceMethod(target, sel!(removeTrackingArea:), remove_hook, c"v@:@".as_ptr());
            }
        }
        installed
            .as_ref()
            .is_some_and(|originals| originals.class == target as usize)
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::OnceLock;

    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Imp, MessageReceiver, Sel};
    use objc2_app_kit::{NSColor, NSView, NSWindow, NSWindowOrderingMode};
    use objc2_foundation::{NSNumber, NSString, NSUserDefaults};
    use tauri::{AppHandle, Webview, Window};

    use crate::domain::edit_menu::EditMenuCommand;
    use crate::outside_window::RevealMotion;
    use crate::tabs::keyboard::{keep_from_hidden_pages, visible_page_is_due};

    /// The system's setting of a double click on a title bar, as the user
    /// left it: `None` when it was never touched.
    pub fn title_double_click_setting() -> Option<String> {
        let key = NSString::from_str("AppleActionOnDoubleClick");
        NSUserDefaults::standardUserDefaults()
            .stringForKey(&key)
            .map(|value| value.to_string())
    }

    /// Send the system's action of `command` to the first responder of the
    /// key window, as the stock item of the Edit menu did: `undo:`, `redo:`
    /// and `selectAll:` with no target (SPEC_EDITING.md, Л12).
    pub fn send_edit_action(app: &AppHandle, command: EditMenuCommand) {
        let action = match command {
            EditMenuCommand::Undo => objc2::sel!(undo:),
            EditMenuCommand::Redo => objc2::sel!(redo:),
            EditMenuCommand::SelectAll => objc2::sel!(selectAll:),
        };
        let sent = app.run_on_main_thread(move || {
            // SAFETY: the shared application, on the main thread. A nil
            // target walks the responder chain from the key window's first
            // responder, as AppKit does for a menu item without a target.
            unsafe {
                let application: *mut AnyObject = objc2::msg_send![objc2::class!(NSApplication), sharedApplication];
                let Some(application) = application.as_ref() else {
                    return;
                };
                let nothing: *mut AnyObject = std::ptr::null_mut();
                let _: bool = objc2::msg_send![application, sendAction: action, to: nothing, from: nothing];
            }
        });
        if let Err(error) = sent {
            log::warn!("cannot send the Edit menu's action: {error}");
        }
    }

    /// Let every page show hover while its window is not key or Mine is
    /// not the active app (В85). The hook goes on `WKWebView` before any
    /// page exists, so it holds for the area WebKit makes with each page,
    /// for the tab bars and the pages of every window, for a page moved
    /// to another window, and for the area WebKit makes again when the
    /// scroll bar setting changes.
    pub fn hover_in_background() {
        let Some(class) = AnyClass::get(c"WKWebView") else {
            log::warn!("WKWebView is not loaded; pages show hover only in the key window");
            return;
        };
        if !super::tracking::install(class) {
            log::warn!("pointer tracking hook is on another class; pages show hover only in the key window");
        }
    }

    /// Let a first press on a place the window is dragged by move the
    /// window (SPEC_TABS.md, В88, «Окно без фокуса»). The hook goes on the
    /// class of `page`, wry's `WryWebView`, which exists only once wry made
    /// its first page; it is every page's class, so one call covers the
    /// pages of every window, and a call for each new window changes nothing.
    pub fn drag_from_first_press(page: &Webview) {
        let _ = page.with_webview(|view| {
            let ptr = view.inner() as usize;
            // SAFETY: a live WKWebView on the main thread. `-class` names
            // the view's own class, where the runtime's class of an observed
            // object is a private subclass of it.
            let class: *const AnyClass = unsafe {
                let object: &AnyObject = &*(ptr as *const AnyObject);
                objc2::msg_send![object, class]
            };
            // SAFETY: a registered class lives as long as the process.
            let class = unsafe { class.as_ref() };
            if !class.is_some_and(super::first_press::install) {
                log::warn!("first press hook is on another class; a window that is not active moves by its tab bar only");
            }
            // The same class hears the releases of every page (В88,
            // «Отпускание после перетаскивания»).
            if !class.is_some_and(super::drag_release::install) {
                log::warn!("release hook is on another class; a page may be given a second release after a window drag");
            }
        });
    }

    /// `page` is about to move its window with a press it heard: it is
    /// owed the release the system's move will not send it (В88,
    /// «Отпускание после перетаскивания»). Called before the move starts,
    /// so the mark stands before the first pointer event after it.
    pub fn owe_release_after_window_drag(page: &Webview) {
        let _ = page.with_webview(|view| {
            let ptr = view.inner() as usize;
            // SAFETY: a live WKWebView on the main thread.
            unsafe {
                let page: &AnyObject = &*(ptr as *const AnyObject);
                super::drag_release::window_drag_began(page, super::drag_release::left_button_held());
            }
        });
    }

    /// Put `lower` right under `upper` in their window: the page being shown
    /// draws its first frame under the one still visible (В5). Tauri has no
    /// API for the layer order (tauri #11124).
    pub fn order_below(upper: &Webview, lower: &Webview) {
        let lower = lower.clone();
        let _ = upper.with_webview(move |up| {
            let up_ptr = up.inner() as usize;
            let _ = lower.with_webview(move |low| {
                let low_ptr = low.inner() as usize;
                // SAFETY: both pointers are live WKWebViews: each closure runs
                // on the main thread while its webview exists.
                let up_view: &NSView = unsafe { &*(up_ptr as *const NSView) };
                let low_view: &NSView = unsafe { &*(low_ptr as *const NSView) };
                // SAFETY: reading the superview of a live view on the main thread.
                if let Some(superview) = unsafe { up_view.superview() } {
                    superview.addSubview_positioned_relativeTo(
                        low_view,
                        NSWindowOrderingMode::Below,
                        Some(up_view),
                    );
                }
            });
        });
    }

    /// Let the window's background show through `page`, the tab bar's page,
    /// until its own content paints: a child webview's `background_color`
    /// is not applied on macOS.
    pub fn clear_page_background(page: &Webview) {
        let _ = page.with_webview(|view| {
            let ptr = view.inner() as usize;
            // SAFETY: a live WKWebView on the main thread; `drawsBackground`
            // is the key wry sets for transparent webviews.
            let object: &AnyObject = unsafe { &*(ptr as *const AnyObject) };
            let no = NSNumber::new_bool(false);
            let key = NSString::from_str("drawsBackground");
            unsafe {
                let _: () = objc2::msg_send![object, setValue: &*no, forKey: &*key];
            }
        });
    }

    /// Let `page` draw unseen (`alphaValue` 0) or be seen (1). Unseen it
    /// still draws its frames: WebKit counts a view as visible by its
    /// window and `isHidden`, not by its alpha, while a hidden page draws
    /// nothing (В26).
    pub fn set_page_seen(page: &Webview, seen: bool) {
        let _ = page.with_webview(move |view| {
            let ptr = view.inner() as usize;
            // SAFETY: a live WKWebView on the main thread.
            let view: &NSView = unsafe { &*(ptr as *const NSView) };
            view.setAlphaValue(if seen { 1.0 } else { 0.0 });
        });
    }

    /// Keep the keyboard of `window` from its hidden pages (В84).
    pub fn keep_keyboard_from_hidden_pages(window: &Window) {
        let window = window.clone();
        let _ = window.clone().run_on_main_thread(move || {
            let Ok(ptr) = window.ns_window() else {
                return;
            };
            // SAFETY: the live NSWindow of this window, on the main thread.
            let kept = unsafe { keep_from_hidden_pages(&*(ptr as *const AnyObject)) };
            if !kept {
                log::warn!("keyboard hook is on another class; a hidden page may take the keyboard of its window");
            }
        });
    }

    /// Give the keyboard to `page` unless a page on the screen has it. A new
    /// window hands it to no page, and tao hands it back to the window's own
    /// view whenever the window's style changes (`set_style_mask`, tao
    /// 0.34.8 `util/mod.rs`); a shortcut the page listens for then goes
    /// nowhere until a click (measured 03.10.2026: `TaoView` held it in a
    /// window opened with ⌘N).
    pub fn keyboard_to_page(window: &Window, page: &Webview) {
        let window = window.clone();
        let page = page.clone();
        let _ = window.clone().run_on_main_thread(move || {
            let Ok(ptr) = window.ns_window() else {
                return;
            };
            // SAFETY: the live NSWindow of this window, on the main thread.
            let due = unsafe { visible_page_is_due(&*(ptr as *const AnyObject)) };
            if due {
                let _ = page.set_focus();
            }
        });
    }

    /// `-[NSWindowDelegate window:willUseFullScreenPresentationOptions:]`.
    type PresentationOptions = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject, usize) -> usize;

    /// tao's own answer to the presentation question, once Mine's answer
    /// stands in its place; `None` when tao gave none.
    static TAO_PRESENTATION: OnceLock<Option<Imp>> = OnceLock::new();

    /// Mine's answer: tao's, then the toolbar hidden in full screen.
    unsafe extern "C-unwind" fn presentation_options(
        this: &AnyObject,
        cmd: Sel,
        window: *mut AnyObject,
        proposed: usize,
    ) -> usize {
        let options = match TAO_PRESENTATION.get().copied().flatten() {
            // SAFETY: the implementation this one replaced, with the same
            // signature; it runs on the main thread as AppKit calls it there.
            Some(tao) => std::mem::transmute::<Imp, PresentationOptions>(tao)(this, cmd, window, proposed),
            None => proposed,
        };
        super::full_screen_presentation(options)
    }

    /// Let `window`'s toolbar hide in full screen (В83). AppKit asks the
    /// window's delegate for the presentation, and the delegate is tao's
    /// (`TaoWindowDelegate`), which returns the proposal for a window gone
    /// full screen by `toggleFullScreen:`; tao has no setting for it. Mine's
    /// answer takes the place of tao's in the delegate's class, once, and
    /// calls tao's first. The class is every Tauri window's, the settings
    /// window included.
    pub fn hide_toolbar_in_full_screen(window: &Window) {
        let window = window.clone();
        let _ = window.clone().run_on_main_thread(move || {
            let Ok(ptr) = window.ns_window() else {
                return;
            };
            // SAFETY: the live NSWindow of this window, on the main thread;
            // its delegate lives as long as the window. The replacement has
            // the selector's signature, encoded "Q@:@Q", and the OnceLock
            // keeps it from replacing itself.
            unsafe {
                let ns_window: &AnyObject = &*(ptr as *const AnyObject);
                let delegate: *mut AnyObject = objc2::msg_send![ns_window, delegate];
                let Some(delegate) = delegate.as_ref() else {
                    log::warn!("a tab window has no delegate; its toolbar stays in full screen");
                    return;
                };
                let class: *const AnyClass = objc2::msg_send![delegate, class];
                TAO_PRESENTATION.get_or_init(|| {
                    let imp = std::mem::transmute::<PresentationOptions, Imp>(presentation_options);
                    objc2::ffi::class_replaceMethod(
                        class.cast_mut(),
                        objc2::sel!(window:willUseFullScreenPresentationOptions:),
                        imp,
                        c"Q@:@Q".as_ptr(),
                    )
                });
            }
        });
    }

    /// NSWindowToolbarStyleUnifiedCompact.
    const TOOLBAR_STYLE_UNIFIED_COMPACT: isize = 4;

    /// Give `window` the compact title bar (В83): an empty toolbar that
    /// exists only because its style sets the title bar's height; AppKit
    /// places the traffic lights from that height itself, so nothing in the
    /// title bar is moved by hand and nothing fights AppKit's layout during a
    /// live resize.
    pub fn set_compact_title_bar(window: &Window) {
        let window = window.clone();
        let _ = window.clone().run_on_main_thread(move || {
            let Ok(ptr) = window.ns_window() else {
                return;
            };
            // SAFETY: the live NSWindow of this window, on the main thread.
            unsafe {
                let ns_window: &AnyObject = &*(ptr as *const AnyObject);
                let current: *mut AnyObject = objc2::msg_send![ns_window, toolbar];
                if current.is_null() {
                    let identifier = NSString::from_str("mine.title-bar");
                    let allocated: Allocated<AnyObject> = objc2::msg_send![objc2::class!(NSToolbar), alloc];
                    let toolbar: Retained<AnyObject> = objc2::msg_send![allocated, initWithIdentifier: &*identifier];
                    let _: () = objc2::msg_send![&*toolbar, setAllowsUserCustomization: false];
                    let _: () = objc2::msg_send![ns_window, setToolbar: &*toolbar];
                }
                let _: () = objc2::msg_send![ns_window, setToolbarStyle: TOOLBAR_STYLE_UNIFIED_COMPACT];
            }
        });
    }

    /// Paint the window's background `rgb`: what shows before a page draws.
    pub fn set_window_background(window: &Window, rgb: (f64, f64, f64)) {
        let window = window.clone();
        let _ = window.clone().run_on_main_thread(move || {
            let Ok(ptr) = window.ns_window() else {
                return;
            };
            // SAFETY: Tauri hands out the live NSWindow of this window, used
            // on the main thread.
            let ns_window: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
            let color = NSColor::colorWithSRGBRed_green_blue_alpha(rgb.0, rgb.1, rgb.2, 1.0);
            ns_window.setBackgroundColor(Some(&color));
        });
    }

    pub fn set_window_alpha(window: &Window, alpha: f64) {
        let Ok(ptr) = window.ns_window() else { return };
        // SAFETY: the live NSWindow of this window, on the main thread.
        unsafe {
            let ns_window: &AnyObject = &*(ptr as *const AnyObject);
            let _: () = objc2::msg_send![ns_window, setAlphaValue: alpha];
        }
    }

    pub fn fade_in_window(window: &Window, motion: RevealMotion, done: impl Fn() + 'static) {
        let Ok(ptr) = window.ns_window() else {
            done();
            return;
        };
        // SAFETY: the live NSWindow of this window, on the main thread;
        // AppKit runs the changes at once and `done` on the main thread, and
        // copies both closures.
        unsafe {
            let Some(ns_window) = Retained::retain(ptr.cast::<AnyObject>()) else {
                done();
                return;
            };
            #[allow(clippy::cast_possible_truncation)]
            let [x1, y1, x2, y2] = motion.curve.map(|number| number as f32);
            let changes = block2::RcBlock::new(move |context: *mut AnyObject| {
                // `msg_send!` takes no selector with nameless parts.
                let curve: *mut AnyObject = objc2::class!(CAMediaTimingFunction)
                    .send_message(objc2::sel!(functionWithControlPoints::::), (x1, y1, x2, y2));
                let _: () = objc2::msg_send![context, setDuration: motion.ms / 1000.0];
                let _: () = objc2::msg_send![context, setTimingFunction: curve];
                let window: *mut AnyObject = objc2::msg_send![&*ns_window, animator];
                let _: () = objc2::msg_send![window, setAlphaValue: 1.0_f64];
            });
            let done = block2::RcBlock::new(done);
            let _: () = objc2::msg_send![
                objc2::class!(NSAnimationContext),
                runAnimationGroup: &*changes,
                completionHandler: &*done
            ];
        }
    }
}

#[cfg(target_os = "macos")]
mod pressure {
    use std::ffi::c_void;

    /// `DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL`.
    const WARN_AND_CRITICAL: usize = 0x02 | 0x04;
    /// `QOS_CLASS_UTILITY`: the handler does little and can wait a moment.
    const UTILITY_QUEUE: isize = 0x11;

    extern "C" {
        static _dispatch_source_type_memorypressure: c_void;
        fn dispatch_get_global_queue(identifier: isize, flags: usize) -> *mut c_void;
        fn dispatch_source_create(
            kind: *const c_void,
            handle: usize,
            mask: usize,
            queue: *mut c_void,
        ) -> *mut c_void;
        fn dispatch_source_set_event_handler(source: *mut c_void, handler: &block2::DynBlock<dyn Fn()>);
        fn dispatch_resume(object: *mut c_void);
    }

    /// Call `handler` whenever the system reports memory pressure at the
    /// warning level or above (В39). The source lives for the process.
    pub fn on_memory_pressure(handler: impl Fn() + Send + 'static) {
        let callback = block2::RcBlock::new(handler);
        // SAFETY: the documented libdispatch calls; the source is never
        // released, so the handler it copied stays valid for the process.
        unsafe {
            let queue = dispatch_get_global_queue(UTILITY_QUEUE, 0);
            let source = dispatch_source_create(
                std::ptr::addr_of!(_dispatch_source_type_memorypressure),
                0,
                WARN_AND_CRITICAL,
                queue,
            );
            if source.is_null() {
                log::warn!("memory pressure source is unavailable");
                return;
            }
            dispatch_source_set_event_handler(source, &callback);
            dispatch_resume(source);
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod pressure {
    pub fn on_memory_pressure(_handler: impl Fn() + Send + 'static) {}
}

/// See the platform implementation.
pub fn on_memory_pressure(handler: impl Fn() + Send + 'static) {
    pressure::on_memory_pressure(handler);
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use tauri::{AppHandle, Webview, Window};

    use crate::domain::edit_menu::EditMenuCommand;
    use crate::outside_window::RevealMotion;

    pub fn send_edit_action(_app: &AppHandle, _command: EditMenuCommand) {}
    pub fn title_double_click_setting() -> Option<String> {
        None
    }

    pub fn order_below(_upper: &Webview, _lower: &Webview) {}
    pub fn clear_page_background(_page: &Webview) {}
    pub fn set_page_seen(_page: &Webview, _seen: bool) {}
    pub fn keyboard_to_page(_window: &Window, _page: &Webview) {}
    pub fn keep_keyboard_from_hidden_pages(_window: &Window) {}
    pub fn set_window_background(_window: &Window, _rgb: (f64, f64, f64)) {}
    pub fn set_window_alpha(_window: &Window, _alpha: f64) {}
    pub fn fade_in_window(_window: &Window, _motion: RevealMotion, done: impl Fn() + 'static) {
        done();
    }
    pub fn set_compact_title_bar(_window: &Window) {}
    pub fn hide_toolbar_in_full_screen(_window: &Window) {}
    pub fn hover_in_background() {}
    pub fn drag_from_first_press(_page: &Webview) {}
    pub fn owe_release_after_window_drag(_page: &Webview) {}
}

/// Let the pages of every window answer the pointer when their window is
/// not key or Mine is not the active app. Runs once, before any page.
pub fn hover_in_background() {
    imp::hover_in_background();
}

/// Let a press on a window that is not active move the window by every
/// place it is dragged by, as its tab bar does. `page` is any page of the
/// app: the rule goes on the class all of them share.
pub fn drag_from_first_press(page: &Webview) {
    imp::drag_from_first_press(page);
}

/// `page` is about to move its window by the system's drag, with a press
/// it heard: the system will not send it the release, so Mine gives it
/// before the first pointer event the page hears with the button up
/// (SPEC_TABS.md, В88, «Отпускание после перетаскивания»). Call it before
/// the move starts. A press the page never heard, the first one on a window
/// that is not active, owes nothing and does not come here.
pub fn owe_release_after_window_drag(page: &Webview) {
    imp::owe_release_after_window_drag(page);
}

/// See the platform implementation.
pub fn order_below(upper: &Webview, lower: &Webview) {
    imp::order_below(upper, lower);
}

/// See the platform implementation.
pub fn clear_page_background(page: &Webview) {
    imp::clear_page_background(page);
}

/// Give `window` the compact title bar, which places its traffic lights.
pub fn set_compact_title_bar(window: &Window) {
    imp::set_compact_title_bar(window);
}

/// Let `window`'s toolbar hide in full screen with the title bar, so the
/// tab bar keeps the top of the screen (`full_screen_presentation`).
pub fn hide_toolbar_in_full_screen(window: &Window) {
    imp::hide_toolbar_in_full_screen(window);
}

/// Keep the keyboard of `window` from its hidden pages: a page that calls
/// `focus()` with its tab hidden is refused (SPEC_TABS.md, В84).
pub fn keep_keyboard_from_hidden_pages(window: &Window) {
    imp::keep_keyboard_from_hidden_pages(window);
}

/// Give the keyboard to `page` unless a page of `window` on the screen has it.
pub fn keyboard_to_page(window: &Window, page: &Webview) {
    imp::keyboard_to_page(window, page);
}

/// Send the system's action of the Edit menu's `command`, as its stock item
/// did: where no note editor holds the focus, the menu keeps what it did
/// (SPEC_EDITING.md, Л12).
pub fn send_system_edit_action(app: &AppHandle, command: EditMenuCommand) {
    imp::send_edit_action(app, command);
}

/// What a double click on the chrome does now, by the system's setting.
pub fn title_double_click_now() -> TitleDoubleClick {
    title_double_click(imp::title_double_click_setting().as_deref())
}

/// See the platform implementation.
pub fn set_page_seen(page: &Webview, seen: bool) {
    imp::set_page_seen(page, seen);
}

/// Paint `window`'s background with `hex` (`#rrggbb`); an unreadable colour
/// leaves the system background.
pub fn set_window_background(window: &Window, hex: &str) {
    if let Some(rgb) = parse_hex_color(hex) {
        imp::set_window_background(window, rgb);
    }
}

/// How much of `window` is seen, from 0 to 1. A window at 0 is as live as any
/// other: it draws its page, holds the keyboard and takes the mouse. Main
/// thread only.
pub fn set_window_alpha(window: &Window, alpha: f64) {
    imp::set_window_alpha(window, alpha);
}

/// Bring `window` through to whole by `motion`, then run `done`. Main thread
/// only.
pub fn fade_in_window(window: &Window, motion: RevealMotion, done: impl Fn() + 'static) {
    if motion.ms > 0.0 {
        imp::fade_in_window(window, motion, done);
    } else {
        imp::set_window_alpha(window, 1.0);
        done();
    }
}

#[cfg(test)]
mod tests {
    use super::{
        background_tracking_options, first_press_asks_page, first_press_moves_window, full_screen_presentation,
        owed_release_is_due, parse_hex_color, release_settles_window_drag, title_double_click, window_drag_owes_release,
        window_drag_question, FirstPress, FirstPressAnswer, OwedRelease, TitleDoubleClick,
        PRESENTATION_AUTO_HIDE_TOOLBAR, PRESENTATION_FULL_SCREEN, TRACKING_ACTIVE_ALWAYS, TRACKING_ACTIVE_ANY, TRACKING_ACTIVE_IN_ACTIVE_APP,
        TRACKING_ACTIVE_IN_KEY_WINDOW, TRACKING_MOUSE_MOVED,
    };

    /// `NSApplicationPresentationAutoHideDock`.
    const AUTO_HIDE_DOCK: usize = 1 << 0;
    /// `NSApplicationPresentationAutoHideMenuBar`.
    const AUTO_HIDE_MENU_BAR: usize = 1 << 2;
    /// `NSApplicationPresentationHideMenuBar`.
    const HIDE_MENU_BAR: usize = 1 << 3;

    #[test]
    fn a_double_click_on_the_chrome_follows_the_system_setting() {
        assert_eq!(title_double_click(Some("Minimize")), TitleDoubleClick::Minimize);
        assert_eq!(title_double_click(Some("None")), TitleDoubleClick::Nothing);
        assert_eq!(title_double_click(Some("Maximize")), TitleDoubleClick::Zoom);
        assert_eq!(title_double_click(Some("Fill")), TitleDoubleClick::Zoom);
        // Never touched: the system's own choice zooms or fills.
        assert_eq!(title_double_click(None), TitleDoubleClick::Zoom);
    }

    #[test]
    fn full_screen_hides_the_toolbar_with_the_menu_bar() {
        let proposed = PRESENTATION_FULL_SCREEN | AUTO_HIDE_MENU_BAR | AUTO_HIDE_DOCK;
        assert_eq!(full_screen_presentation(proposed), proposed | PRESENTATION_AUTO_HIDE_TOOLBAR);
        // A menu bar that never shows keeps the proposal's other choices.
        let hidden = PRESENTATION_FULL_SCREEN | HIDE_MENU_BAR;
        assert_eq!(full_screen_presentation(hidden), hidden | PRESENTATION_AUTO_HIDE_TOOLBAR);
    }

    #[test]
    fn a_presentation_without_full_screen_passes_unchanged() {
        assert_eq!(full_screen_presentation(0), 0);
        let menu = AUTO_HIDE_MENU_BAR | AUTO_HIDE_DOCK;
        assert_eq!(full_screen_presentation(menu), menu);
    }

    #[test]
    fn asking_twice_changes_nothing() {
        let once = full_screen_presentation(PRESENTATION_FULL_SCREEN | AUTO_HIDE_MENU_BAR);
        assert_eq!(full_screen_presentation(once), once);
    }

    /// WebKit's area over a page with overlay scroll bars
    /// (`trackingAreaOptions()` in WebViewImpl.mm).
    const WEBKIT_PAGE_AREA: usize = TRACKING_MOUSE_MOVED
        | MOUSE_ENTERED_AND_EXITED
        | CURSOR_UPDATE
        | IN_VISIBLE_RECT
        | TRACKING_ACTIVE_IN_KEY_WINDOW;
    /// WebKit's area that watches the modifier keys.
    const WEBKIT_FLAGS_AREA: usize = IN_VISIBLE_RECT | TRACKING_ACTIVE_IN_ACTIVE_APP | MOUSE_ENTERED_AND_EXITED;
    /// `NSTrackingMouseEnteredAndExited`.
    const MOUSE_ENTERED_AND_EXITED: usize = 0x01;
    /// `NSTrackingCursorUpdate`.
    const CURSOR_UPDATE: usize = 0x04;
    /// `NSTrackingInVisibleRect`.
    const IN_VISIBLE_RECT: usize = 0x200;

    #[test]
    fn the_page_area_tracks_the_pointer_always() {
        let options = background_tracking_options(WEBKIT_PAGE_AREA).expect("the page area changes");
        assert_eq!(
            options,
            TRACKING_MOUSE_MOVED | MOUSE_ENTERED_AND_EXITED | CURSOR_UPDATE | IN_VISIBLE_RECT | TRACKING_ACTIVE_ALWAYS
        );
        // Exactly one "active" option, as AppKit requires.
        assert_eq!((options & TRACKING_ACTIVE_ANY).count_ones(), 1);
    }

    #[test]
    fn the_page_area_webkit_made_always_keeps_its_options() {
        // The page area as WebKit makes it when scroll bars always show: it
        // is replaced for its owner, with the same options.
        let always = (WEBKIT_PAGE_AREA & !TRACKING_ACTIVE_IN_KEY_WINDOW) | TRACKING_ACTIVE_ALWAYS;
        assert_eq!(background_tracking_options(always), Some(always));
    }

    #[test]
    fn other_areas_pass_unchanged() {
        // The modifier keys area, active in the active app.
        assert_eq!(background_tracking_options(WEBKIT_FLAGS_AREA), None);
        // A key window area that does not follow the pointer's moves.
        let entered = MOUSE_ENTERED_AND_EXITED | TRACKING_ACTIVE_IN_KEY_WINDOW;
        assert_eq!(background_tracking_options(entered), None);
    }

    #[cfg(target_os = "macos")]
    mod hook {
        use std::sync::Mutex;

        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, NSObject};
        use objc2::{define_class, msg_send, ClassType};
        use objc2_foundation::{NSPoint, NSRect, NSSize};

        use super::{
            TRACKING_ACTIVE_ALWAYS, TRACKING_ACTIVE_IN_KEY_WINDOW, WEBKIT_FLAGS_AREA, WEBKIT_PAGE_AREA,
        };

        /// What the base class received: added or not, the area, its options.
        static RECEIVED: Mutex<Vec<(bool, usize, usize)>> = Mutex::new(Vec::new());
        /// Which event reached whom: WebKit's owner or the page itself.
        static EVENTS: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

        fn record(added: bool, area: &AnyObject) {
            // SAFETY: a live NSTrackingArea.
            let options: usize = unsafe { msg_send![area, options] };
            RECEIVED
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push((added, std::ptr::from_ref(area) as usize, options));
        }

        fn heard(event: &'static str) {
            EVENTS.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(event);
        }

        fn take_events() -> Vec<&'static str> {
            std::mem::take(&mut *EVENTS.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
        }

        define_class!(
            // SAFETY: NSObject has no subclassing requirements; the methods
            // only record their argument.
            #[unsafe(super(NSObject))]
            #[name = "MineHoverTrackingBase"]
            struct TrackingBase;

            impl TrackingBase {
                #[unsafe(method(addTrackingArea:))]
                fn add_tracking_area(&self, area: &AnyObject) {
                    record(true, area);
                }

                #[unsafe(method(removeTrackingArea:))]
                fn remove_tracking_area(&self, area: &AnyObject) {
                    record(false, area);
                }
            }
        );

        define_class!(
            // SAFETY: as above; the view inherits both methods, as WKWebView
            // inherits NSView's.
            #[unsafe(super(TrackingBase, NSObject))]
            #[name = "MineHoverTrackingView"]
            struct TrackingView;
        );

        define_class!(
            // SAFETY: as above; a page that answers WebKit's direct exit.
            #[unsafe(super(TrackingView, TrackingBase, NSObject))]
            #[name = "MineHoverTrackingPage"]
            struct TrackingPage;

            impl TrackingPage {
                #[unsafe(method(_simulateMouseExit:))]
                fn simulate_mouse_exit(&self, _event: &AnyObject) {
                    heard("page exited");
                }
            }
        );

        define_class!(
            // SAFETY: as above; stands for `WKMouseTrackingObserver`.
            #[unsafe(super(NSObject))]
            #[name = "MineHoverTrackingWebKitOwner"]
            struct WebKitOwner;

            impl WebKitOwner {
                #[unsafe(method(mouseMoved:))]
                fn mouse_moved(&self, _event: &AnyObject) {
                    heard("owner moved");
                }

                #[unsafe(method(mouseEntered:))]
                fn mouse_entered(&self, _event: &AnyObject) {
                    heard("owner entered");
                }

                #[unsafe(method(mouseExited:))]
                fn mouse_exited(&self, _event: &AnyObject) {
                    heard("owner exited");
                }
            }
        );

        fn area(options: usize, owner: &AnyObject) -> Retained<AnyObject> {
            let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(10.0, 20.0));
            // SAFETY: the designated initialiser of NSTrackingArea; a null
            // userInfo is allowed.
            unsafe {
                let allocated: objc2::rc::Allocated<AnyObject> =
                    msg_send![objc2::class!(NSTrackingArea), alloc];
                msg_send![
                    allocated,
                    initWithRect: rect,
                    options: options,
                    owner: owner,
                    userInfo: std::ptr::null::<AnyObject>()
                ]
            }
        }

        /// The substitute `view` holds for `area`, from what the base class
        /// received.
        fn substitute_on(view: &AnyObject, area: &AnyObject) -> usize {
            RECEIVED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
            // SAFETY: the hooked method with a live area.
            unsafe {
                let _: () = msg_send![view, addTrackingArea: area];
            }
            let received = RECEIVED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
            assert_eq!(received.len(), 1);
            received[0].1
        }

        /// Send the three pointer events to the owner of `substitute`.
        fn pointer_events(substitute: usize) {
            // SAFETY: the substitute is alive (its area retains it), and so
            // is its owner (the substitute retains it).
            unsafe {
                let substitute: &AnyObject = &*(substitute as *const AnyObject);
                let owner: *const AnyObject = msg_send![substitute, owner];
                let owner: &AnyObject = &*owner;
                let event = NSObject::new();
                let _: () = msg_send![owner, mouseEntered: &*event];
                let _: () = msg_send![owner, mouseMoved: &*event];
                let _: () = msg_send![owner, mouseExited: &*event];
            }
        }

        #[test]
        fn the_view_holds_an_always_active_substitute_and_removes_it() {
            assert!(crate::tabs::native::tracking::install(TrackingView::class()));
            // A second install, on the same class or another, changes nothing.
            assert!(crate::tabs::native::tracking::install(TrackingView::class()));
            assert!(!crate::tabs::native::tracking::install(TrackingBase::class()));

            let view: Retained<TrackingView> = unsafe { msg_send![TrackingView::class(), new] };
            let owner: Retained<WebKitOwner> = unsafe { msg_send![WebKitOwner::class(), new] };
            let page = area(WEBKIT_PAGE_AREA, &owner);
            let flags = area(WEBKIT_FLAGS_AREA, &owner);
            let page_ptr = Retained::as_ptr(&page) as usize;
            let flags_ptr = Retained::as_ptr(&flags) as usize;
            RECEIVED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
            // SAFETY: the hooked methods with live areas.
            unsafe {
                let _: () = msg_send![&*view, addTrackingArea: &*page];
                let _: () = msg_send![&*view, addTrackingArea: &*flags];
                let _: () = msg_send![&*view, removeTrackingArea: &*page];
                let _: () = msg_send![&*view, removeTrackingArea: &*flags];
            }

            let received = RECEIVED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
            assert_eq!(received.len(), 4);
            let (added, substitute, options) = received[0];
            assert!(added);
            assert_ne!(substitute, page_ptr, "the page area is replaced");
            assert_eq!(
                options,
                (WEBKIT_PAGE_AREA & !TRACKING_ACTIVE_IN_KEY_WINDOW) | TRACKING_ACTIVE_ALWAYS
            );
            // SAFETY: the substitute is alive: the page area retains it.
            let substitute_area: &AnyObject = unsafe { &*(substitute as *const AnyObject) };
            let substitute_owner: *const AnyObject = unsafe { msg_send![substitute_area, owner] };
            assert_ne!(
                substitute_owner as usize,
                Retained::as_ptr(&owner) as usize,
                "the substitute answers to Mine's owner"
            );
            let substitute_rect: NSRect = unsafe { msg_send![substitute_area, rect] };
            assert_eq!(substitute_rect.size, NSSize::new(10.0, 20.0));
            assert_eq!(received[1], (true, flags_ptr, WEBKIT_FLAGS_AREA), "other areas pass unchanged");
            assert_eq!(received[2].1, substitute, "removing the page area removes its substitute");
            assert!(!received[2].0);
            assert_eq!(received[3], (false, flags_ptr, WEBKIT_FLAGS_AREA));
            let flags_owner: *const AnyObject = unsafe { msg_send![&*flags, owner] };
            assert_eq!(flags_owner as usize, Retained::as_ptr(&owner) as usize);

            // A page that answers the direct exit: moves and entries reach
            // WebKit's owner, the exit reaches the page whatever the owner
            // last saw.
            let web_page: Retained<TrackingPage> = unsafe { msg_send![TrackingPage::class(), new] };
            let on_page = area(WEBKIT_PAGE_AREA, &owner);
            take_events();
            pointer_events(substitute_on(&web_page, &on_page));
            assert_eq!(take_events(), ["owner entered", "owner moved", "page exited"]);

            // A view without it: the exit goes to WebKit's owner as before.
            let on_view = area(WEBKIT_PAGE_AREA, &owner);
            pointer_events(substitute_on(&view, &on_view));
            assert_eq!(take_events(), ["owner entered", "owner moved", "owner exited"]);
        }
    }

    /// A press on a page's place below the 40 point title bar of a window
    /// that is not active.
    const REFUSED_PRESS: FirstPress = FirstPress {
        accepted: false,
        left_button: true,
        full_screen: false,
        from_top: 60.0,
        title_bar: 40.0,
    };

    #[test]
    fn the_window_drag_question_names_the_point_and_tolerates_a_page_without_the_function() {
        assert_eq!(
            window_drag_question(120.5, 80.0),
            "window.__MINE_WINDOW_DRAG_PLACE_AT__?.(120.5, 80) === true",
        );
    }

    #[test]
    fn a_refused_first_press_below_the_title_bar_asks_the_page() {
        assert!(first_press_asks_page(REFUSED_PRESS));
        // The first point under the title bar zone is the page's.
        assert!(first_press_asks_page(FirstPress {
            from_top: 40.0,
            ..REFUSED_PRESS
        }));
    }

    #[test]
    fn the_title_bar_zone_is_left_to_the_system() {
        for from_top in [0.0, 20.0, 39.5] {
            assert!(!first_press_asks_page(FirstPress {
                from_top,
                ..REFUSED_PRESS
            }));
        }
    }

    #[test]
    fn an_accepted_press_another_button_and_full_screen_ask_nothing() {
        assert!(!first_press_asks_page(FirstPress {
            accepted: true,
            ..REFUSED_PRESS
        }));
        assert!(!first_press_asks_page(FirstPress {
            left_button: false,
            ..REFUSED_PRESS
        }));
        assert!(!first_press_asks_page(FirstPress {
            full_screen: true,
            ..REFUSED_PRESS
        }));
    }

    #[test]
    fn the_answer_moves_the_window_only_for_a_held_press_on_a_place() {
        let yes = FirstPressAnswer {
            on_place: true,
            latest: true,
            held: true,
            full_screen: false,
        };
        assert!(first_press_moves_window(yes));
        // Off a place: the press only made the window active (В85).
        assert!(!first_press_moves_window(FirstPressAnswer { on_place: false, ..yes }));
        // Let go before the answer: a press without a move, as on the tab bar.
        assert!(!first_press_moves_window(FirstPressAnswer { held: false, ..yes }));
        // An answer to an earlier press.
        assert!(!first_press_moves_window(FirstPressAnswer { latest: false, ..yes }));
        assert!(!first_press_moves_window(FirstPressAnswer {
            full_screen: true,
            ..yes
        }));
    }

    #[cfg(target_os = "macos")]
    mod first_press_hook {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, Bool, NSObject};
        use objc2::{class, define_class, msg_send, ClassType};
        use objc2_foundation::NSPoint;

        /// `NSEventModifierFlagControl`.
        const CONTROL: usize = 1 << 18;

        /// A press of the left button with `modifiers`, of no window.
        fn left_press(modifiers: usize) -> Retained<AnyObject> {
            let nothing: *const AnyObject = std::ptr::null();
            // SAFETY: the documented class method with a mouse event's type.
            let event: Option<Retained<AnyObject>> = unsafe {
                msg_send![
                    class!(NSEvent),
                    mouseEventWithType: 1usize,
                    location: NSPoint::new(10.0, 30.0),
                    modifierFlags: modifiers,
                    timestamp: 1.0f64,
                    windowNumber: 0isize,
                    context: nothing,
                    eventNumber: 0isize,
                    clickCount: 1isize,
                    pressure: 1.0f32
                ]
            };
            event.expect("AppKit makes a mouse event")
        }

        /// What the page's own `acceptsFirstMouse:` answers.
        static ACCEPTS: AtomicBool = AtomicBool::new(false);
        /// How many scripts the page was handed.
        static ASKED: AtomicUsize = AtomicUsize::new(0);

        define_class!(
            // SAFETY: NSObject has no subclassing requirements; the methods
            // read and write statics only. A page in no window, as a page
            // being moved between windows is.
            #[unsafe(super(NSObject))]
            #[name = "MineFirstPressPage"]
            struct Page;

            impl Page {
                #[unsafe(method(acceptsFirstMouse:))]
                fn accepts_first_mouse(&self, _event: *mut AnyObject) -> Bool {
                    Bool::new(ACCEPTS.load(Ordering::Relaxed))
                }

                #[unsafe(method(window))]
                fn window(&self) -> *mut AnyObject {
                    std::ptr::null_mut()
                }

                #[unsafe(method(evaluateJavaScript:completionHandler:))]
                fn evaluate(&self, _script: *mut AnyObject, _handler: *mut AnyObject) {
                    ASKED.fetch_add(1, Ordering::Relaxed);
                }
            }
        );

        define_class!(
            // SAFETY: as above.
            #[unsafe(super(NSObject))]
            #[name = "MineFirstPressOther"]
            struct Other;
        );

        #[test]
        fn the_hook_keeps_the_page_s_answer_and_asks_no_page_without_a_window() {
            assert!(crate::tabs::native::first_press::install(Page::class()));
            // A second install, on the same class or another, changes nothing.
            assert!(crate::tabs::native::first_press::install(Page::class()));
            assert!(!crate::tabs::native::first_press::install(Other::class()));

            let page: Retained<Page> = unsafe { msg_send![Page::class(), new] };
            let event = left_press(0);
            for accepts in [false, true] {
                ACCEPTS.store(accepts, Ordering::Relaxed);
                // SAFETY: the hooked method; the page has no window, so the
                // event is never read.
                let answer: bool = unsafe { msg_send![&*page, acceptsFirstMouse: &*event] };
                assert_eq!(answer, accepts);
                let nothing: *const AnyObject = std::ptr::null();
                let answer: bool = unsafe { msg_send![&*page, acceptsFirstMouse: nothing] };
                assert_eq!(answer, accepts);
            }
            // Control with the left button asks for a menu, as the right
            // button does: the page hears it in a window without the focus.
            ACCEPTS.store(false, Ordering::Relaxed);
            let menu = left_press(CONTROL);
            let answer: bool = unsafe { msg_send![&*page, acceptsFirstMouse: &*menu] };
            assert!(answer);
            assert_eq!(ASKED.load(Ordering::Relaxed), 0);
        }
    }

    #[test]
    fn a_window_drag_begun_with_the_button_down_owes_the_page_its_release() {
        assert!(window_drag_owes_release(true));
        // Let go before the move began: the page heard that release itself.
        assert!(!window_drag_owes_release(false));
    }

    #[test]
    fn the_owed_release_is_given_with_the_first_pointer_event_after_the_button_went_up() {
        assert!(owed_release_is_due(OwedRelease {
            owed: true,
            left_held: false,
        }));
        // The move still runs.
        assert!(!owed_release_is_due(OwedRelease {
            owed: true,
            left_held: true,
        }));
        // A page that moved no window, held or not: a press it never heard
        // (a window that is not active) and an element it drags are here.
        for left_held in [false, true] {
            assert!(!owed_release_is_due(OwedRelease {
                owed: false,
                left_held,
            }));
        }
    }

    #[test]
    fn only_the_left_button_s_release_settles_the_debt() {
        // NSEventTypeLeftMouseUp.
        assert!(release_settles_window_drag(2));
        // Right and other buttons up, and a move.
        for other in [4, 26, 5] {
            assert!(!release_settles_window_drag(other));
        }
    }

    #[cfg(target_os = "macos")]
    mod drag_release_hook {
        use std::sync::Mutex;

        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, NSObject};
        use objc2::{class, define_class, msg_send, ClassType};
        use objc2_foundation::NSPoint;

        use crate::tabs::native::drag_release::{before_pointer_event, install, window_drag_began};

        /// `NSEventTypeLeftMouseUp`, `NSEventTypeMouseMoved` and
        /// `NSEventTypeOtherMouseUp`.
        const LEFT_UP: usize = 2;
        const MOVED: usize = 5;
        const OTHER_UP: usize = 26;

        /// What the page's own `mouseUp:` heard: the event's type, its click
        /// count and where it was, from the window's left edge.
        static HEARD: Mutex<Vec<(usize, isize, f64)>> = Mutex::new(Vec::new());

        fn take_heard() -> Vec<(usize, isize, f64)> {
            std::mem::take(&mut *HEARD.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
        }

        define_class!(
            // SAFETY: NSObject has no subclassing requirements; the method
            // reads a live event and writes a static. Stands for WKWebView,
            // whose `mouseUp:` wry's page inherits.
            #[unsafe(super(NSObject))]
            #[name = "MineDragReleaseBase"]
            struct Base;

            impl Base {
                #[unsafe(method(mouseUp:))]
                fn mouse_up(&self, event: &AnyObject) {
                    // SAFETY: a live mouse event.
                    let (kind, clicks, at): (usize, isize, NSPoint) = unsafe {
                        (
                            msg_send![event, type],
                            msg_send![event, clickCount],
                            msg_send![event, locationInWindow],
                        )
                    };
                    HEARD
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .push((kind, clicks, at.x));
                }
            }
        );

        define_class!(
            // SAFETY: as above; the page inherits the method, as wry's does.
            #[unsafe(super(Base, NSObject))]
            #[name = "MineDragReleasePage"]
            struct Page;
        );

        define_class!(
            // SAFETY: as above.
            #[unsafe(super(NSObject))]
            #[name = "MineDragReleaseOther"]
            struct Other;
        );

        /// A mouse event of `kind` at `x` points from the window's left edge.
        fn mouse_event(kind: usize, x: f64) -> Retained<AnyObject> {
            let nothing: *const AnyObject = std::ptr::null();
            // SAFETY: the documented class method with a mouse event's type.
            let event: Option<Retained<AnyObject>> = unsafe {
                msg_send![
                    class!(NSEvent),
                    mouseEventWithType: kind,
                    location: NSPoint::new(x, 30.0),
                    modifierFlags: 0usize,
                    timestamp: 1.0f64,
                    windowNumber: 0isize,
                    context: nothing,
                    eventNumber: 0isize,
                    clickCount: 1isize,
                    pressure: 0.0f32
                ]
            };
            event.expect("AppKit makes a mouse event")
        }

        fn pointer(page: &AnyObject, x: f64, left_held: bool) {
            let moved = mouse_event(MOVED, x);
            // SAFETY: a live page and a live event.
            unsafe { before_pointer_event(page, Retained::as_ptr(&moved).cast_mut(), left_held) };
        }

        #[test]
        fn a_page_that_moved_its_window_hears_one_release_before_its_next_pointer_event() {
            assert!(install(Page::class()));
            // A second install, on the same class or another, changes nothing.
            assert!(install(Page::class()));
            assert!(!install(Other::class()));

            let page: Retained<Page> = unsafe { msg_send![Page::class(), new] };
            take_heard();

            // A page that moved no window is given nothing.
            pointer(&page, 10.0, false);
            assert_eq!(take_heard(), []);

            // The move runs while the button is down; the first event after
            // it brings the release, at that event's point, as no click.
            // SAFETY: a live page.
            unsafe { window_drag_began(&page, true) };
            pointer(&page, 20.0, true);
            assert_eq!(take_heard(), []);
            pointer(&page, 120.0, false);
            assert_eq!(take_heard(), [(LEFT_UP, 0, 120.0)]);
            pointer(&page, 130.0, false);
            assert_eq!(take_heard(), []);

            // The system did send the release: the page is given no second.
            // SAFETY: a live page; the hooked method with a live event.
            unsafe {
                window_drag_began(&page, true);
                let release = mouse_event(LEFT_UP, 40.0);
                let _: () = msg_send![&*page, mouseUp: &*release];
            }
            assert_eq!(take_heard(), [(LEFT_UP, 1, 40.0)]);
            pointer(&page, 50.0, false);
            assert_eq!(take_heard(), []);

            // A side button's release, which wry passes through `mouseUp:`,
            // settles nothing.
            // SAFETY: as above.
            unsafe {
                window_drag_began(&page, true);
                let side = mouse_event(OTHER_UP, 60.0);
                let _: () = msg_send![&*page, mouseUp: &*side];
            }
            assert_eq!(take_heard(), [(OTHER_UP, 1, 60.0)]);
            pointer(&page, 70.0, false);
            assert_eq!(take_heard(), [(LEFT_UP, 0, 70.0)]);

            // The button was up before the move began: nothing is owed.
            // SAFETY: a live page.
            unsafe { window_drag_began(&page, false) };
            pointer(&page, 80.0, false);
            assert_eq!(take_heard(), []);
        }
    }

    #[test]
    fn colours_parse_from_hex() {
        assert_eq!(parse_hex_color("#ff0000"), Some((1.0, 0.0, 0.0)));
        assert_eq!(parse_hex_color("#000000"), Some((0.0, 0.0, 0.0)));
        assert_eq!(parse_hex_color("ff0000"), None);
        assert_eq!(parse_hex_color("#ff00"), None);
        assert_eq!(parse_hex_color("#gg0000"), None);
    }
}
