//! What WebKit's own context menu may show inside Mine.
//!
//! Two rules, applied where AppKit asks the view before a context menu opens
//! (`willOpenMenu:withEvent:`):
//!
//! 1. Only text commands appear. Mine is an application, not a browser: of
//!    the native menu of every window only the commands on selected text or
//!    in a text field stay (Copy, Cut, Paste, Look Up, Translate, Search,
//!    Spelling and Grammar, Substitutions, Transformations, Speech, Writing
//!    Tools and their kin). Everything else goes: browser navigation, links,
//!    images, media, frames, Share, and what AppKit itself adds, such as
//!    AutoFill. A menu left with nothing but separators is not shown.
//!    Commands are known by WebKit's identifiers and WebCore's tags, never
//!    by their titles, which follow the system's language.
//! 2. A right click inside the source video's frame opens Mine's menu. The
//!    frame lives on another origin: its `contextmenu` event never reaches
//!    the interface. The tab page reports whether the pointer is over one of
//!    its video frames, as WebKit's own hit testing tells it by the
//!    `pointerover` and `pointerout` of the frame element and by any
//!    `contextmenu` the page itself receives ([`report_video_pointer`]).
//!    WebKit delivers those reports before it asks the view to open the menu
//!    (probe of 21.11.2026). While the pointer is over a frame, the menu is
//!    emptied and the click position goes to that tab as
//!    `source-video-context-menu`. WebKit's own mark of a frame menu, "Open
//!    Frame in New Window", still counts where WebKit adds it.
//!
//! The rules are applied where WebKit offers the UI delegate its proposed
//! menu (`_webView:getContextMenuFromProposedMenu:forElement:userInfo:
//! completionHandler:` of `WKUIDelegatePrivate`), before AppKit sees the
//! menu: a menu left with nothing, or a frame's menu, is answered with no
//! menu, and WebKit then pops nothing up (`WebContextMenuProxyMac::
//! showContextMenuWithItems` returns on a nil menu). An emptied menu handed
//! on to AppKit is still popped up: AppKit inserts its AutoFill item after
//! `willOpenMenu:withEvent:`, and that menu then tracks the mouse over Mine's
//! menu, eats its first click, and on closing gives the keyboard back to the
//! window under it, which closes Mine's menu in the menu panel (decision of
//! 25.11.2026). `willOpenMenu:withEvent:` still applies the rules to what
//! the delegate let through.
//!
//! Every native menu is written to the app's log by identifiers and tags
//! only, never by titles, which carry selected text in spelling guesses:
//! the line confirms on the user's machine which items macOS adds (PLAN
//! 51.44).
//!
//! Wry's WKWebView subclass does not implement `willOpenMenu:withEvent:`, and
//! wry's UI delegate does not answer the proposed menu, so both methods are
//! added to those classes. This relies on wry's classes and on WebKit's
//! private delegate method rather than on a supported Tauri API, and is
//! rechecked on every Tauri update. See SPEC_MEDIA_ASSET_ACTIONS.md «Меню
//! видео источника».

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Event carrying the click point to the interface.
pub const EVENT: &str = "source-video-context-menu";
/// WebKit's identifier for the item it adds to a frame's context menu.
#[cfg(any(target_os = "macos", test))]
const FRAME_MENU_ITEM: &str = "WKMenuItemIdentifierOpenFrameInNewWindow";
/// The action of every command item WebKit makes. An item WebKit names no
/// identifier for carries its WebCore tag, and AppKit reports the action as
/// its identifier.
#[cfg(any(target_os = "macos", test))]
const WEBKIT_ACTION: &str = "forwardContextMenuAction:";

/// Identifiers of the text commands that stay (WebKit's
/// `WKMenuItemIdentifiersPrivate.h`; Writing Tools as AppKit makes it).
#[cfg(any(target_os = "macos", test))]
const TEXT_IDENTIFIERS: [&str; 23] = [
    "WKMenuItemIdentifierCopy",
    "WKMenuItemIdentifierPaste",
    "WKMenuItemIdentifierLookUp",
    "WKMenuItemIdentifierTranslate",
    "WKMenuItemIdentifierSearchWeb",
    "WKMenuItemIdentifierSpellingMenu",
    "WKMenuItemIdentifierShowSpellingPanel",
    "WKMenuItemIdentifierCheckSpelling",
    "WKMenuItemIdentifierCheckSpellingWhileTyping",
    "WKMenuItemIdentifierCheckGrammarWithSpelling",
    "WKMenuItemIdentifierSubstitutionsMenu",
    "WKMenuItemIdentifierShowSubstitutions",
    "WKMenuItemIdentifierSmartCopyPaste",
    "WKMenuItemIdentifierSmartQuotes",
    "WKMenuItemIdentifierSmartDashes",
    "WKMenuItemIdentifierSmartLinks",
    "WKMenuItemIdentifierTextReplacement",
    "WKMenuItemIdentifierSpeechMenu",
    "WKMenuItemIdentifierWritingTools",
    "__NSTextViewContextSubmenuIdentifierWritingTools",
    "WKMenuItemIdentifierProofread",
    "WKMenuItemIdentifierRewrite",
    "WKMenuItemIdentifierSummarize",
];

/// WebCore `ContextMenuAction` tags of the text commands that stay, on a
/// WebKit command item. The commands without an identifier are known by
/// these alone: Cut 13, the spelling guesses 15 to 18 and 34, Start and Stop
/// Speaking 49 and 50, writing and text direction 52 to 54 and 59 to 61,
/// Correct Spelling Automatically 62, the transformations 71 to 74,
/// dictation alternatives 83, Smart Lists 107, the Chinese conversions 108
/// and 109. The rest carry an identifier as well.
#[cfg(any(target_os = "macos", test))]
const TEXT_TAGS: [isize; 41] = [
    8, 13, 14, 15, 16, 17, 18, 21, 22, 34, 36, 37, 38, 39, 49, 50, 52, 53, 54, 59, 60, 61, 62, 64, 65, 66,
    67, 68, 69, 71, 72, 73, 74, 83, 95, 103, 104, 105, 107, 108, 109,
];

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct MenuPoint {
    pub x: f64,
    pub y: f64,
}

/// One native menu item, as far as these rules need to know it.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, PartialEq, Default)]
struct NativeItem {
    identifier: Option<String>,
    tag: isize,
    separator: bool,
    action: Option<String>,
    submenu: Option<Vec<NativeItem>>,
}

/// What to do with a native menu before it opens.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, PartialEq)]
enum MenuPlan {
    /// A frame's menu: show nothing and let the interface open Mine's menu.
    ReplaceWithMineMenu,
    /// Remove these items (indices in descending order); an empty menu is not shown.
    Remove(Vec<usize>),
}

/// Whether `item` is a text command: by its identifier, by its WebCore tag
/// on a WebKit command, or, for a submenu WebKit names no identifier for
/// (Transformations, Writing Direction), by every command in it being one.
#[cfg(any(target_os = "macos", test))]
fn is_text_command(item: &NativeItem) -> bool {
    if item.separator {
        return false;
    }
    if item
        .identifier
        .as_deref()
        .is_some_and(|identifier| TEXT_IDENTIFIERS.contains(&identifier))
    {
        return true;
    }
    if item.action.as_deref() == Some(WEBKIT_ACTION) {
        return TEXT_TAGS.contains(&item.tag);
    }
    item.identifier.is_none()
        && item.submenu.as_ref().is_some_and(|children| {
            let mut commands = children.iter().filter(|child| !child.separator).peekable();
            commands.peek().is_some() && commands.all(is_text_command)
        })
}

/// `tab`: the menu is a tab page's. `in_video_frame`: that page reported the
/// pointer over one of its source video frames.
#[cfg(any(target_os = "macos", test))]
fn plan_menu(items: &[NativeItem], tab: bool, in_video_frame: bool) -> MenuPlan {
    let frame_menu = items
        .iter()
        .any(|item| item.identifier.as_deref() == Some(FRAME_MENU_ITEM));
    if tab && (in_video_frame || frame_menu) {
        return MenuPlan::ReplaceWithMineMenu;
    }
    let kept: Vec<usize> = (0..items.len())
        .filter(|&index| items[index].separator || is_text_command(&items[index]))
        .collect();
    // Separators survive only between two kept commands.
    let mut visible: Vec<usize> = Vec::new();
    for index in kept {
        let separator = items[index].separator;
        if separator && visible.last().is_none_or(|&last| items[last].separator) {
            continue;
        }
        visible.push(index);
    }
    while visible.last().is_some_and(|&last| items[last].separator) {
        visible.pop();
    }
    let mut remove: Vec<usize> = (0..items.len()).filter(|index| !visible.contains(index)).collect();
    remove.reverse();
    MenuPlan::Remove(remove)
}

/// Whether anything of WebKit's menu of `count` items is left to show once
/// `plan` is applied to it.
#[cfg(any(target_os = "macos", test))]
fn leaves_items(plan: &MenuPlan, count: usize) -> bool {
    match plan {
        MenuPlan::ReplaceWithMineMenu => false,
        MenuPlan::Remove(indices) => indices.len() < count,
    }
}

/// Whether an event of `NSEventType` `kind` is a press that opens a context
/// menu: the right button, the left with Control, or another button.
#[cfg(any(target_os = "macos", test))]
fn opens_menu(kind: usize) -> bool {
    matches!(kind, 1 | 3 | 25)
}

/// The items of a menu for the log: identifier and tag, a separator as `|`,
/// a submenu's items in braces. No titles.
#[cfg(any(target_os = "macos", test))]
fn describe(items: &[NativeItem]) -> String {
    items
        .iter()
        .map(|item| {
            if item.separator {
                return "|".to_owned();
            }
            let mut text = format!("{}#{}", item.identifier.as_deref().unwrap_or("-"), item.tag);
            if let Some(children) = &item.submenu {
                text.push('{');
                text.push_str(&describe(children));
                text.push('}');
            }
            text
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The web views of tab pages, by address, with their page labels
/// (SPEC_TABS.md, В77). A label has one view: a page made again for its tab
/// (after a failed move between windows, В67) replaces the old view, whose
/// address may be reused by the next view the system makes
/// (SPEC_DEEP_AUDIT.md, Е2.16).
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Default)]
struct PageViews(BTreeMap<usize, String>);

#[cfg(any(target_os = "macos", test))]
impl PageViews {
    fn register(&mut self, view: usize, label: &str) {
        self.0.retain(|_, known| known != label);
        self.0.insert(view, label.to_owned());
    }

    fn unregister(&mut self, label: &str) {
        self.0.retain(|_, known| known != label);
    }

    fn label_at(&self, view: usize) -> Option<&str> {
        self.0.get(&view).map(String::as_str)
    }
}

/// The tab pages that reported the pointer over one of their source video
/// frames, by page label.
static VIDEO_POINTER: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn video_pointer() -> MutexGuard<'static, BTreeSet<String>> {
    VIDEO_POINTER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The tab page `label` has the pointer over one of its source video frames
/// now (`over`), or not.
pub fn report_video_pointer(label: &str, over: bool) {
    let mut pages = video_pointer();
    if over {
        pages.insert(label.to_owned());
    } else {
        pages.remove(label);
    }
}

#[cfg(any(target_os = "macos", test))]
fn video_pointer_over(label: &str) -> bool {
    video_pointer().contains(label)
}

/// View coordinates in points to CSS pixels from the top left of the page.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn css_point(x: f64, y: f64, view_height: f64, flipped: bool, page_zoom: f64) -> MenuPoint {
    let top = if flipped { y } else { view_height - y };
    let zoom = if page_zoom > 0.0 { page_zoom } else { 1.0 };
    MenuPoint { x: x / zoom, y: top / zoom }
}

/// The hook on WebKit's view class. Public for
/// `tests/frame_context_menu_window.rs`, which runs it on a real view.
#[cfg(target_os = "macos")]
pub mod native {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSString};
    use tauri::{AppHandle, Webview, Wry};

    use super::{
        css_point, describe, leaves_items, opens_menu, plan_menu, video_pointer_over, MenuPlan, NativeItem, PageViews, EVENT,
    };
    pub use super::report_video_pointer;

    static APP: OnceLock<AppHandle<Wry>> = OnceLock::new();
    /// The web views of tab pages (В77). Any other web view is a window
    /// that is not a tab.
    static TAB_VIEWS: Mutex<PageViews> = Mutex::new(PageViews(std::collections::BTreeMap::new()));
    static HOOKED: AtomicBool = AtomicBool::new(false);
    /// The class the hook was added to, by address. Its parent's
    /// `willOpenMenu:withEvent:` runs after the hook: the parent of the class
    /// that has the hook, never of the view's own class, which may be a
    /// subclass of it (key-value observing makes one at run time), and whose
    /// parent would be the hooked class itself, running the hook again
    /// (SPEC_DEEP_AUDIT.md, Е2.16).
    static HOOKED_CLASS: OnceLock<usize> = OnceLock::new();
    /// The UI delegate classes that answer the proposed menu, by address:
    /// wry's, which every page's delegate is an instance of.
    static DELEGATE_CLASSES: Mutex<std::collections::BTreeSet<usize>> = Mutex::new(std::collections::BTreeSet::new());

    fn tab_views() -> std::sync::MutexGuard<'static, PageViews> {
        TAB_VIEWS.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn delegate_classes() -> std::sync::MutexGuard<'static, std::collections::BTreeSet<usize>> {
        DELEGATE_CLASSES.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// `WKUIDelegatePrivate`'s question on a context menu, before WebKit
    /// pops it up.
    fn proposed_menu_selector() -> Sel {
        sel!(_webView:getContextMenuFromProposedMenu:forElement:userInfo:completionHandler:)
    }

    /// Keep the app for the menu's events. Runs once, on setup.
    pub fn install(app: &AppHandle<Wry>) {
        let _ = APP.set(app.clone());
    }

    /// The tab page `page` exists: its right clicks open Mine's menu, sent to
    /// it alone. The first page also attaches the handler to the web view
    /// class, which every window's web view shares.
    pub fn register_page(page: &Webview<Wry>) {
        let label = page.label().to_string();
        let result = page.with_webview(move |webview| {
            // SAFETY: `inner()` is a live WKWebView and this closure runs on
            // the main thread where AppKit objects live.
            if let Some(view) = unsafe { webview.inner().cast::<AnyObject>().as_ref() } {
                unsafe { attach(view, &label) };
            }
        });
        if let Err(error) = result {
            log::warn!("native context menu: {error}");
        }
    }

    /// The tab page `label` is gone, or made again: its view and the pointer
    /// over its video are forgotten.
    pub fn unregister_page(label: &str) {
        tab_views().unregister(label);
        report_video_pointer(label, false);
    }

    /// The web view `view` is the tab page `label`. The first view also gets
    /// the hook on its class, and its UI delegate's class the answer to the
    /// proposed menu.
    ///
    /// # Safety
    ///
    /// `view` is a live `WKWebView` (or an instance of a subclass of it), and
    /// this runs on the main thread.
    pub unsafe fn attach(view: &AnyObject, label: &str) {
        tab_views().register(std::ptr::from_ref(view) as usize, label);
        report_video_pointer(label, false);
        if !HOOKED.swap(true, Ordering::SeqCst) {
            add_menu_hook(view);
        }
        answer_proposed_menus(view);
    }

    /// The UI delegate of `view` answers WebKit's proposed menu. WebKit
    /// reads which methods a delegate answers when the delegate is set, so
    /// the page's own delegate is set again once its class answers.
    unsafe fn answer_proposed_menus(view: &AnyObject) {
        let delegate: *mut AnyObject = msg_send![view, UIDelegate];
        let Some(delegate) = delegate.as_ref() else {
            log::warn!("native context menu: a tab page has no UI delegate; its menus are judged only as AppKit opens them");
            return;
        };
        let class: *const AnyClass = delegate.class();
        let selector = proposed_menu_selector();
        {
            let mut classes = delegate_classes();
            if !classes.contains(&(class as usize)) {
                let answers: Bool = msg_send![delegate, respondsToSelector: selector];
                if answers.as_bool() {
                    log::warn!("native context menu: the UI delegate already answers the proposed menu; its menus are judged only as AppKit opens them");
                    return;
                }
                // SAFETY: the signature matches `-(void)_webView:(WKWebView*)
                // getContextMenuFromProposedMenu:(NSMenu*)forElement:(id)
                // userInfo:(id)completionHandler:(void(^)(NSMenu*))`, encoded
                // as "v@:@@@@@?".
                let imp: Imp = std::mem::transmute::<
                    unsafe extern "C-unwind" fn(
                        &AnyObject,
                        Sel,
                        &AnyObject,
                        *mut AnyObject,
                        *mut AnyObject,
                        *mut AnyObject,
                        &block2::Block<dyn Fn(*mut AnyObject)>,
                    ),
                    Imp,
                >(proposed_menu);
                let added = objc2::ffi::class_addMethod(class.cast_mut(), selector, imp, c"v@:@@@@@?".as_ptr());
                if !added.as_bool() {
                    log::warn!("native context menu: the UI delegate's class took no answer to the proposed menu");
                    return;
                }
                classes.insert(class as usize);
            }
        }
        let _: () = msg_send![view, setUIDelegate: delegate];
    }

    /// WebKit's proposed menu for a right click on `web_view`: the menu the
    /// rules leave, or none, and then WebKit pops nothing up.
    unsafe extern "C-unwind" fn proposed_menu(
        _this: &AnyObject,
        _cmd: Sel,
        web_view: &AnyObject,
        menu: *mut AnyObject,
        _element: *mut AnyObject,
        _user_info: *mut AnyObject,
        completion: &block2::Block<dyn Fn(*mut AnyObject)>,
    ) {
        let left = menu
            .as_ref()
            .filter(|menu| judge(web_view, menu, click_location(web_view), "proposed"))
            .map_or(std::ptr::null_mut(), |menu| std::ptr::from_ref(menu).cast_mut());
        completion.call((left,));
    }

    /// Where in `view`'s window the right click was: the press AppKit is
    /// handling when it is one in that window, else the pointer now, a few
    /// milliseconds after it, while WebKit asks for the menu.
    unsafe fn click_location(view: &AnyObject) -> NSPoint {
        let window: *mut AnyObject = msg_send![view, window];
        let application: *mut AnyObject = msg_send![objc2::class!(NSApplication), sharedApplication];
        if let Some(application) = application.as_ref() {
            let event: *mut AnyObject = msg_send![application, currentEvent];
            if let Some(event) = event.as_ref() {
                let kind: usize = msg_send![event, type];
                let of: *mut AnyObject = msg_send![event, window];
                if opens_menu(kind) && !window.is_null() && std::ptr::eq(of, window) {
                    return msg_send![event, locationInWindow];
                }
            }
        }
        window
            .as_ref()
            .map_or(NSPoint::new(0.0, 0.0), |window| msg_send![window, mouseLocationOutsideOfEventStream])
    }

    /// Apply the rules to `menu` of `view` for a right click at `location`
    /// in its window, at `stage`; whether anything of WebKit's is left to
    /// show.
    unsafe fn judge(view: &AnyObject, menu: &AnyObject, location: NSPoint, stage: &str) -> bool {
        let tab = tab_views()
            .label_at(std::ptr::from_ref(view) as usize)
            .map(str::to_owned);
        let point: NSPoint = msg_send![view, convertPoint: location, fromView: std::ptr::null::<AnyObject>()];
        let bounds: NSRect = msg_send![view, bounds];
        let flipped: Bool = msg_send![view, isFlipped];
        let zoom: f64 = msg_send![view, pageZoom];
        let payload = css_point(point.x, point.y, bounds.size.height, flipped.as_bool(), zoom);
        let in_video_frame = tab.as_deref().is_some_and(video_pointer_over);
        let items = native_items(menu);
        let plan = plan_menu(&items, tab.is_some(), in_video_frame);
        log::info!(
            "native context menu ({stage}): tab {} pointer over video {in_video_frame} {} items [{}]",
            tab.as_deref().unwrap_or("-"),
            match &plan {
                MenuPlan::ReplaceWithMineMenu => "Mine's menu,".to_owned(),
                MenuPlan::Remove(indices) => format!("keeps {} of", items.len() - indices.len()),
            },
            describe(&items),
        );
        let shows = leaves_items(&plan, items.len());
        match plan {
            MenuPlan::ReplaceWithMineMenu => {
                let _: () = msg_send![menu, removeAllItems];
                if let (Some(app), Some(label)) = (APP.get(), tab) {
                    crate::commands::space_events::emit_to_labels(app, [label], EVENT, payload);
                }
            }
            MenuPlan::Remove(indices) => {
                for index in indices {
                    let index = isize::try_from(index).unwrap_or(isize::MAX);
                    let _: () = msg_send![menu, removeItemAtIndex: index];
                }
            }
        }
        shows
    }

    unsafe fn add_menu_hook(view: &AnyObject) {
        let class: *const AnyClass = view.class();
        let _ = HOOKED_CLASS.set(class as usize);
        // SAFETY: the signature matches `-(void)willOpenMenu:(NSMenu*)withEvent:(NSEvent*)`,
        // encoded as "v@:@@".
        let imp: Imp = std::mem::transmute::<
            unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, &AnyObject),
            Imp,
        >(will_open_menu);
        let added = objc2::ffi::class_addMethod(
            class.cast_mut(),
            sel!(willOpenMenu:withEvent:),
            imp,
            c"v@:@@".as_ptr(),
        );
        if !added.as_bool() {
            log::warn!("native context menu: web view class already handles willOpenMenu");
        }
    }

    unsafe extern "C-unwind" fn will_open_menu(this: &AnyObject, _cmd: Sel, menu: &AnyObject, event: &AnyObject) {
        let location: NSPoint = msg_send![event, locationInWindow];
        judge(this, menu, location, "opening");
        // WKWebView's own implementation still runs, as it did before the
        // hook: the parent of the hooked class, whatever class `this` is.
        let hooked = HOOKED_CLASS
            .get()
            .and_then(|class| (*class as *const AnyClass).as_ref());
        if let Some(superclass) = hooked.and_then(AnyClass::superclass) {
            let _: () = msg_send![super(this, superclass), willOpenMenu: menu, withEvent: event];
        }
    }

    unsafe fn native_items(menu: &AnyObject) -> Vec<NativeItem> {
        let count: isize = msg_send![menu, numberOfItems];
        (0..count)
            .filter_map(|index| {
                let item: *mut AnyObject = msg_send![menu, itemAtIndex: index];
                let item = item.as_ref()?;
                let identifier: Option<Retained<NSString>> = msg_send![item, identifier];
                let tag: isize = msg_send![item, tag];
                let separator: Bool = msg_send![item, isSeparatorItem];
                let action: Option<Sel> = msg_send![item, action];
                let submenu: *mut AnyObject = msg_send![item, submenu];
                Some(NativeItem {
                    identifier: identifier.map(|identifier| identifier.to_string()),
                    tag,
                    separator: separator.as_bool(),
                    action: action.map(|action| action.name().to_string_lossy().into_owned()),
                    submenu: submenu.as_ref().map(|submenu| native_items(submenu)),
                })
            })
            .collect()
    }
}

#[cfg(target_os = "macos")]
pub use native::{install, register_page, unregister_page};

#[cfg(not(target_os = "macos"))]
pub fn install(_app: &tauri::AppHandle<tauri::Wry>) {}
#[cfg(not(target_os = "macos"))]
pub fn register_page(_page: &tauri::Webview<tauri::Wry>) {}
#[cfg(not(target_os = "macos"))]
pub fn unregister_page(label: &str) {
    report_video_pointer(label, false);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(identifier: &str, tag: isize) -> NativeItem {
        NativeItem { identifier: Some(identifier.to_owned()), tag, action: Some(WEBKIT_ACTION.to_owned()), ..NativeItem::default() }
    }

    /// A WebKit command it names no identifier for: AppKit reports the
    /// action as the identifier.
    fn tagged(tag: isize) -> NativeItem {
        item(WEBKIT_ACTION, tag)
    }

    fn separator() -> NativeItem {
        NativeItem { separator: true, ..NativeItem::default() }
    }

    fn submenu(identifier: Option<&str>, children: Vec<NativeItem>) -> NativeItem {
        NativeItem { identifier: identifier.map(str::to_owned), submenu: Some(children), ..NativeItem::default() }
    }

    /// AppKit's AutoFill item as `+[NSMenuItem _standardAutoFillMenuItem]`
    /// makes it on macOS 27 (21.11.2026): no identifier, no tag, no action;
    /// its submenu holds AppKit's insert commands.
    fn autofill() -> NativeItem {
        let insert = |action: &str| NativeItem {
            identifier: Some(action.to_owned()),
            action: Some(action.to_owned()),
            ..NativeItem::default()
        };
        submenu(
            None,
            vec![
                insert("_handleInsertFromContactsCommand:"),
                insert("_handleInsertFromPasswordsCommand:"),
                insert("_handleInsertFromCreditCardsCommand:"),
            ],
        )
    }

    // Menus as WebKit built them in a WKWebView probe on 27.09.2026.
    fn page_menu() -> Vec<NativeItem> {
        vec![item("WKMenuItemIdentifierReload", 12), separator()]
    }
    fn loading_menu() -> Vec<NativeItem> {
        vec![tagged(11), separator()]
    }
    fn frame_menu() -> Vec<NativeItem> {
        vec![item(FRAME_MENU_ITEM, 7), separator()]
    }
    fn selection_menu() -> Vec<NativeItem> {
        vec![
            item("WKMenuItemIdentifierLookUp", 22),
            item("WKMenuItemIdentifierTranslate", 95),
            separator(),
            item("WKMenuItemIdentifierSearchWeb", 21),
            separator(),
            item("WKMenuItemIdentifierCopy", 8),
        ]
    }

    #[test]
    fn autofill_is_removed() {
        let mut items = selection_menu();
        items.push(separator());
        items.push(autofill());
        assert_eq!(plan_menu(&items, true, false), MenuPlan::Remove(vec![7, 6]));
        assert_eq!(plan_menu(&items, false, false), MenuPlan::Remove(vec![7, 6]));
    }

    #[test]
    fn a_menu_of_autofill_and_navigation_is_not_shown() {
        let items = vec![item("WKMenuItemIdentifierReload", 12), separator(), autofill()];
        assert_eq!(plan_menu(&items, true, false), MenuPlan::Remove(vec![2, 1, 0]));
        let items = vec![
            item("WKMenuItemIdentifierGoBack", 9),
            item("WKMenuItemIdentifierGoForward", 10),
            tagged(11),
            separator(),
            autofill(),
        ];
        assert_eq!(plan_menu(&items, false, false), MenuPlan::Remove(vec![4, 3, 2, 1, 0]));
        assert_eq!(plan_menu(&[autofill()], true, false), MenuPlan::Remove(vec![0]));
    }

    #[test]
    fn text_commands_on_a_selection_stay() {
        assert_eq!(plan_menu(&selection_menu(), true, false), MenuPlan::Remove(vec![]));
        let items = vec![item("WKMenuItemIdentifierCopy", 8), item("WKMenuItemIdentifierLookUp", 22), autofill()];
        assert_eq!(plan_menu(&items, true, false), MenuPlan::Remove(vec![2]));
    }

    /// The menu of a text field: Cut has no identifier, the spelling guesses
    /// and the Transformations submenu neither; Writing Tools is AppKit's.
    #[test]
    fn text_field_commands_stay_by_identifier_or_tag() {
        let items = vec![
            tagged(15),
            tagged(18),
            separator(),
            tagged(13),
            item("WKMenuItemIdentifierCopy", 8),
            item("WKMenuItemIdentifierPaste", 14),
            separator(),
            submenu(Some("WKMenuItemIdentifierSpellingMenu"), vec![item("WKMenuItemIdentifierShowSpellingPanel", 36)]),
            submenu(Some("WKMenuItemIdentifierSubstitutionsMenu"), vec![item("WKMenuItemIdentifierSmartQuotes", 66)]),
            submenu(None, vec![tagged(71), tagged(72), tagged(73)]),
            submenu(Some("WKMenuItemIdentifierSpeechMenu"), vec![tagged(49), tagged(50)]),
            submenu(Some("__NSTextViewContextSubmenuIdentifierWritingTools"), vec![]),
        ];
        assert_eq!(plan_menu(&items, true, false), MenuPlan::Remove(vec![]));
    }

    #[test]
    fn links_images_media_and_share_are_removed() {
        let items = vec![
            item("WKMenuItemIdentifierOpenLink", 33),
            item("WKMenuItemIdentifierOpenLinkInNewWindow", 1),
            item("WKMenuItemIdentifierDownloadLinkedFile", 2),
            item("WKMenuItemIdentifierCopyLink", 3),
            separator(),
            item("WKMenuItemIdentifierCopyImage", 6),
            item("WKMenuItemIdentifierDownloadMedia", 76),
            item("WKMenuItemIdentifierShowHideMediaControls", 78),
            tagged(79),
            item("WKMenuItemIdentifierInspectElement", 57),
            submenu(Some("WKMenuItemIdentifierShareMenu"), vec![]),
            // A submenu of formatting, which Mine's editor does not take.
            submenu(None, vec![tagged(41), tagged(42)]),
        ];
        let all: Vec<usize> = (0..items.len()).rev().collect();
        assert_eq!(plan_menu(&items, true, false), MenuPlan::Remove(all));
    }

    #[test]
    fn a_tag_counts_only_on_a_webkit_command() {
        let appkit = NativeItem { identifier: Some("_someAppKitCommand:".to_owned()), tag: 8, action: Some("_someAppKitCommand:".to_owned()), ..NativeItem::default() };
        assert_eq!(plan_menu(&[appkit], true, false), MenuPlan::Remove(vec![0]));
    }

    #[test]
    fn reload_and_stop_never_reach_the_screen() {
        assert_eq!(plan_menu(&page_menu(), true, false), MenuPlan::Remove(vec![1, 0]));
        assert_eq!(plan_menu(&loading_menu(), false, false), MenuPlan::Remove(vec![1, 0]));
    }

    #[test]
    fn a_click_inside_a_video_frame_opens_mine_menu() {
        let items = vec![item("WKMenuItemIdentifierCopy", 8), separator(), autofill()];
        assert_eq!(plan_menu(&items, true, true), MenuPlan::ReplaceWithMineMenu);
        assert_eq!(plan_menu(&[autofill()], true, true), MenuPlan::ReplaceWithMineMenu);
    }

    #[test]
    fn a_click_outside_a_video_frame_follows_the_text_rule() {
        let items = vec![item("WKMenuItemIdentifierCopy", 8), separator(), autofill()];
        assert_eq!(plan_menu(&items, true, false), MenuPlan::Remove(vec![2, 1]));
    }

    #[test]
    fn only_a_tab_turns_a_frame_menu_into_mine() {
        assert_eq!(plan_menu(&frame_menu(), true, false), MenuPlan::ReplaceWithMineMenu);
        assert_eq!(plan_menu(&frame_menu(), false, false), MenuPlan::Remove(vec![1, 0]));
        assert_eq!(plan_menu(&[autofill()], false, true), MenuPlan::Remove(vec![0]));
    }

    /// What WebKit gets back for its proposed menu: nothing for a frame's
    /// menu and for a menu with no command left, so AppKit has no menu to
    /// add AutoFill to and pop up (decision of 25.11.2026).
    #[test]
    fn only_a_menu_with_commands_left_goes_on_to_appkit() {
        let frame = frame_menu();
        assert!(!leaves_items(&plan_menu(&frame, true, false), frame.len()));
        let page = page_menu();
        assert!(!leaves_items(&plan_menu(&page, true, true), page.len()));
        assert!(!leaves_items(&plan_menu(&page, true, false), page.len()));
        assert!(!leaves_items(&plan_menu(&page, false, false), page.len()));
        let selection = selection_menu();
        assert!(leaves_items(&plan_menu(&selection, true, false), selection.len()));
        assert!(!leaves_items(&plan_menu(&[], true, false), 0));
    }

    #[test]
    fn a_press_of_any_button_places_the_menu() {
        // Left (with Control), right, other.
        assert!(opens_menu(1) && opens_menu(3) && opens_menu(25));
        // Releases, moves, the wheel.
        assert!(!opens_menu(2) && !opens_menu(4) && !opens_menu(5) && !opens_menu(22));
    }

    #[test]
    fn separators_survive_only_between_commands() {
        let items = vec![
            item("WKMenuItemIdentifierCopy", 8),
            separator(),
            item("WKMenuItemIdentifierReload", 12),
            separator(),
            item("WKMenuItemIdentifierLookUp", 22),
        ];
        assert_eq!(plan_menu(&items, true, false), MenuPlan::Remove(vec![3, 2]));
    }

    #[test]
    fn the_log_names_items_without_titles() {
        let items = vec![item("WKMenuItemIdentifierCopy", 8), separator(), autofill()];
        assert_eq!(
            describe(&items),
            "WKMenuItemIdentifierCopy#8 | -#0{_handleInsertFromContactsCommand:#0 _handleInsertFromPasswordsCommand:#0 _handleInsertFromCreditCardsCommand:#0}"
        );
    }

    #[test]
    fn the_pointer_over_a_video_is_known_per_page() {
        report_video_pointer("tab-pointer-a", true);
        assert!(video_pointer_over("tab-pointer-a"));
        assert!(!video_pointer_over("tab-pointer-b"));
        report_video_pointer("tab-pointer-a", false);
        assert!(!video_pointer_over("tab-pointer-a"));
    }

    /// Е2.16: a tab page made again replaces its old view, so an address the
    /// system gives the next view never names the tab.
    #[test]
    fn a_page_made_again_replaces_its_old_view() {
        let mut views = PageViews::default();
        views.register(1, "tab-a");
        views.register(2, "tab-a");
        assert_eq!(views.label_at(1), None);
        assert_eq!(views.label_at(2), Some("tab-a"));
        views.register(3, "tab-b");
        views.unregister("tab-a");
        assert_eq!(views.label_at(2), None);
        assert_eq!(views.label_at(3), Some("tab-b"));
    }

    #[test]
    fn click_point_is_measured_from_the_top_left_in_css_pixels() {
        assert_eq!(css_point(120.0, 80.0, 600.0, true, 1.0), MenuPoint { x: 120.0, y: 80.0 });
        assert_eq!(css_point(120.0, 520.0, 600.0, false, 1.0), MenuPoint { x: 120.0, y: 80.0 });
        assert_eq!(css_point(240.0, 160.0, 600.0, true, 2.0), MenuPoint { x: 120.0, y: 80.0 });
        assert_eq!(css_point(120.0, 80.0, 600.0, true, 0.0), MenuPoint { x: 120.0, y: 80.0 });
    }
}
