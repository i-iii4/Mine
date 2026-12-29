//! Which page of a tab window holds the keyboard (SPEC_TABS.md, В84): the
//! visible one or the tab bar, never a hidden one.
//!
//! `AppKit` sends the keys of a window to its first responder, and WebKit
//! makes a page the first responder by itself: `Element.focus()` in a page,
//! with no gesture of the person, ends in `WebPageProxy::makeFirstResponder`
//! and `-[NSWindow makeFirstResponder:]` with the page's view, hidden or not
//! (measured 29.12.2026, macOS 27.3). A page that moves its focus after its
//! tab was hidden, as a closed menu giving the focus back does, took the
//! window's keyboard that way and kept it until a click in the visible page.
//!
//! The rule stands where the keyboard is handed over: the window refuses a
//! page that is hidden, and whoever held the keyboard keeps it, with the
//! caret and the selection.
//!
//! `tests/tab_keyboard_window.rs` takes this file in by its path: it stands
//! on `AppKit` alone.

use std::sync::OnceLock;

use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{class, msg_send, sel};

/// `-[NSWindow makeFirstResponder:]`.
type MakeFirstResponder = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> Bool;

/// The method Mine's stands in front of, taken from the class before the
/// hook went in: the one tao's window inherits from `NSWindow`.
struct Original {
    class: usize,
    make: Imp,
}

static ORIGINAL: OnceLock<Option<Original>> = OnceLock::new();

/// What a first responder is to the pages of its window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Holder {
    /// A page that is not hidden or a view inside one, the tab bar's page too.
    Shown,
    /// A page that is hidden or a view inside one.
    Hidden,
    /// No page: the window itself, its own view, nothing.
    None,
}

/// # Safety
/// `responder` is null or a live object, on the main thread.
unsafe fn holder(responder: *const AnyObject) -> Holder {
    let Some(responder) = responder.as_ref() else {
        return Holder::None;
    };
    let is_view: bool = msg_send![responder, isKindOfClass: class!(NSView)];
    if !is_view {
        return Holder::None;
    }
    let mut view: *const AnyObject = responder;
    while let Some(current) = view.as_ref() {
        let page: bool = msg_send![current, isKindOfClass: class!(WKWebView)];
        if page {
            let hidden: bool = msg_send![current, isHiddenOrHasHiddenAncestor];
            return if hidden { Holder::Hidden } else { Holder::Shown };
        }
        let parent: *mut AnyObject = msg_send![current, superview];
        view = parent;
    }
    Holder::None
}

/// Mine's `makeFirstResponder:`: the window's own, but for a hidden page,
/// which is refused before the holder is asked to give the keyboard up.
unsafe extern "C-unwind" fn make_first_responder(this: &AnyObject, cmd: Sel, responder: *mut AnyObject) -> Bool {
    let Some(original) = ORIGINAL.get().and_then(Option::as_ref) else {
        return Bool::NO;
    };
    if holder(responder) == Holder::Hidden {
        return Bool::NO;
    }
    // SAFETY: the implementation this one replaced, with the same
    // signature, on the thread AppKit calls it on.
    std::mem::transmute::<Imp, MakeFirstResponder>(original.make)(this, cmd, responder)
}

/// Keep the keyboard of `window` from its hidden pages. The hook goes on the
/// window's class, tao's, once per process, so it holds for every window.
/// False when another class has it.
///
/// # Safety
/// `window` is a live `NSWindow`, on the main thread.
pub unsafe fn keep_from_hidden_pages(window: &AnyObject) -> bool {
    // `-class` names the window's own class, where the runtime's class of an
    // observed object is a private subclass of it.
    let class: *const AnyClass = msg_send![window, class];
    let Some(class) = class.as_ref() else {
        return false;
    };
    let target = std::ptr::from_ref(class).cast_mut();
    let mut first = false;
    // The original is saved before the hook goes in: the hook never runs
    // without the method it calls.
    let installed = ORIGINAL.get_or_init(|| {
        first = true;
        Some(Original {
            class: target as usize,
            make: class.instance_method(sel!(makeFirstResponder:))?.implementation(),
        })
    });
    if first && installed.is_some() {
        // The replacement has the selector's signature and the encoding of
        // the method it stands in front of.
        if let Some(method) = class.instance_method(sel!(makeFirstResponder:)) {
            let types = objc2::ffi::method_getTypeEncoding(method);
            let hook = std::mem::transmute::<MakeFirstResponder, Imp>(make_first_responder);
            objc2::ffi::class_replaceMethod(target, sel!(makeFirstResponder:), hook, types);
        }
    }
    installed
        .as_ref()
        .is_some_and(|original| original.class == target as usize)
}

/// Whether `window` is to hand the keyboard to its visible page: no page
/// holds it, or a hidden one does. The tab bar walked by keys and a field or
/// the editor of the visible page keep it, with the caret and the selection.
///
/// # Safety
/// `window` is a live `NSWindow`, on the main thread.
pub unsafe fn visible_page_is_due(window: &AnyObject) -> bool {
    let responder: *mut AnyObject = msg_send![window, firstResponder];
    holder(responder) != Holder::Shown
}
