//! WebKit's own context menu on real AppKit objects
//! (SPEC_MEDIA_ASSET_ACTIONS.md, «Системное меню WebKit»): the hook goes on
//! the class of a real web view, as on wry's view class in the app, and
//! AppKit itself sends it `willOpenMenu:withEvent:` with a real menu that
//! holds AppKit's own AutoFill item, as `+[NSMenuItem
//! _standardAutoFillMenuItem]` makes it for every context menu of a text
//! input view on macOS 27 (21.11.2026). What is left in the menu is what
//! AppKit would show. Before that, the page's UI delegate answers WebKit's
//! proposed menu: no menu for a frame's menu and for one with no command
//! left, so WebKit pops nothing up (25.11.2026).
//!
//! The view's class is made here at run time, a subclass of `WKWebView`
//! without `willOpenMenu:withEvent:` of its own, as wry's `WryWebView` is;
//! so is its UI delegate's, a class that answers nothing of the context
//! menu, as wry's `WryWebViewUIDelegate`.
//!
//! No standard harness (`harness = false` in Cargo.toml): AppKit makes a
//! window on the process's main thread only. Nothing comes to the screen
//! and nothing takes the focus: the window is never ordered in, no menu is
//! popped up, and the process may not be activated. The window's frame is on
//! the check screen (`mine_lib::check_screen`: the built-in display while it
//! is on, else the main one; SPEC_SYSTEM_RELIABILITY.md, INV-05). With no
//! window server the test is skipped and says why.

#[cfg(target_os = "macos")]
mod appkit {
    use std::cell::Cell;
    use std::ffi::c_void;
    use std::panic::AssertUnwindSafe;
    use std::rc::Rc;
    use std::time::Duration;

    use block2::RcBlock;
    use mine_lib::check_screen::{check_screen, CheckScreen};
    use mine_lib::frame_context_menu_native::{attach, report_video_pointer};
    use objc2::rc::{autoreleasepool, Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Sel};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

    const ACTIVATION_PROHIBITED: isize = 2;
    const STYLE_BORDERLESS: usize = 0;
    const BACKING_BUFFERED: usize = 2;
    /// `NSEventTypeRightMouseDown`.
    const RIGHT_MOUSE_DOWN: usize = 3;
    /// The window and its page, in points.
    const SIZE: (f64, f64) = (400.0, 300.0);
    const LABEL: &str = "tab-test";
    /// Window points (from the bottom left) of two right clicks.
    const INSIDE: (f64, f64) = (50.0, SIZE.1 - 20.0);
    const OUTSIDE: (f64, f64) = (300.0, 50.0);
    const DEADLINE: Duration = Duration::from_secs(60);

    #[link(name = "WebKit", kind = "framework")]
    extern "C" {}

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGSessionCopyCurrentDictionary() -> *const c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(object: *const c_void);
    }

    pub enum Outcome {
        Passed(&'static str),
        Skipped(&'static str),
    }

    fn ensure(holds: bool, what: &str) -> Result<(), String> {
        if holds {
            Ok(())
        } else {
            Err(what.to_string())
        }
    }

    /// A view's frame in its parent.
    fn rect(size: (f64, f64)) -> NSRect {
        NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(size.0, size.1))
    }

    /// A window's frame of `size` in the top left corner of `screen`.
    fn on_screen(screen: &CheckScreen, size: (f64, f64)) -> NSRect {
        let frame = screen.frame(size.0, size.1);
        NSRect::new(NSPoint::new(frame.x, frame.y), NSSize::new(frame.width, frame.height))
    }

    /// A subclass of `WKWebView` with no menu method of its own, as wry's.
    unsafe fn wry_like_class() -> Result<&'static AnyClass, String> {
        let web_view = AnyClass::get(c"WKWebView").ok_or("WebKit is not loaded")?;
        let made = objc2::ffi::objc_allocateClassPair(web_view, c"MineTestWebView".as_ptr(), 0);
        let made = made.as_ref().ok_or("the runtime made no class")?;
        objc2::ffi::objc_registerClassPair(std::ptr::from_ref(made).cast_mut());
        Ok(made)
    }

    /// A UI delegate class that answers nothing of the context menu, as
    /// wry's `WryWebViewUIDelegate`.
    unsafe fn wry_like_delegate_class() -> Result<&'static AnyClass, String> {
        let made = objc2::ffi::objc_allocateClassPair(class!(NSObject), c"MineTestUIDelegate".as_ptr(), 0);
        let made = made.as_ref().ok_or("the runtime made no delegate class")?;
        objc2::ffi::objc_registerClassPair(std::ptr::from_ref(made).cast_mut());
        Ok(made)
    }

    /// What WebKit gets back when it offers the delegate `menu`: the number
    /// of items of the menu it is to pop up, or none for no menu.
    unsafe fn proposed(delegate: &AnyObject, page: &AnyObject, menu: &AnyObject) -> Result<Option<isize>, String> {
        let answer: Rc<Cell<Option<Option<isize>>>> = Rc::new(Cell::new(None));
        let heard = Rc::clone(&answer);
        let completion = RcBlock::new(move |menu: *mut AnyObject| {
            // SAFETY: the menu the delegate hands back, alive for the call.
            let count = unsafe { menu.as_ref().map(|menu| -> isize { msg_send![menu, numberOfItems] }) };
            heard.set(Some(count));
        });
        let nothing: *mut AnyObject = std::ptr::null_mut();
        let _: () = msg_send![
            delegate,
            _webView: page,
            getContextMenuFromProposedMenu: menu,
            forElement: nothing,
            userInfo: nothing,
            completionHandler: &*completion
        ];
        answer.get().ok_or_else(|| "the delegate never answered WebKit".to_string())
    }

    /// A window that is never shown, on `screen`, and in it a page of
    /// `class`.
    unsafe fn window_with_page(screen: &CheckScreen, class: &AnyClass) -> (Retained<AnyObject>, Retained<AnyObject>) {
        let made: Allocated<AnyObject> = msg_send![class!(NSWindow), alloc];
        let window: Retained<AnyObject> = msg_send![
            made,
            initWithContentRect: on_screen(screen, SIZE),
            styleMask: STYLE_BORDERLESS,
            backing: BACKING_BUFFERED,
            defer: false
        ];
        let _: () = msg_send![&*window, setReleasedWhenClosed: false];
        let configuration: Retained<AnyObject> = msg_send![class!(WKWebViewConfiguration), new];
        let store: Retained<AnyObject> = msg_send![class!(WKWebsiteDataStore), nonPersistentDataStore];
        let _: () = msg_send![&*configuration, setWebsiteDataStore: &*store];
        let made: Allocated<AnyObject> = msg_send![class, alloc];
        let page: Retained<AnyObject> = msg_send![made, initWithFrame: rect(SIZE), configuration: &*configuration];
        let _: () = msg_send![&*window, setContentView: &*page];
        (window, page)
    }

    /// A WebKit command item: its action, WebCore tag and identifier.
    unsafe fn webkit_item(identifier: &str, tag: isize) -> Retained<AnyObject> {
        let title = NSString::from_str("");
        let made: Allocated<AnyObject> = msg_send![class!(NSMenuItem), alloc];
        let item: Retained<AnyObject> = msg_send![
            made,
            initWithTitle: &*title,
            action: Some(sel!(forwardContextMenuAction:)),
            keyEquivalent: &*title
        ];
        let _: () = msg_send![&*item, setTag: tag];
        let identifier = NSString::from_str(identifier);
        let _: () = msg_send![&*item, setIdentifier: &*identifier];
        item
    }

    /// AppKit's own AutoFill item with its insert commands.
    unsafe fn autofill_item() -> Result<Retained<AnyObject>, String> {
        let maker = sel!(_standardAutoFillMenuItem);
        let answers: bool = msg_send![class!(NSMenuItem), respondsToSelector: maker];
        ensure(answers, "AppKit makes no AutoFill item on this system")?;
        let item: Option<Retained<AnyObject>> = msg_send![class!(NSMenuItem), _standardAutoFillMenuItem];
        let item = item.ok_or("AppKit made no AutoFill item")?;
        let submenu: Retained<AnyObject> = msg_send![class!(NSMenu), new];
        let application: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let append = sel!(_appendSystemAutoFillMenuItemsToMenu:);
        let can_append: bool = msg_send![application, respondsToSelector: append];
        if can_append {
            let _: () = msg_send![application, _appendSystemAutoFillMenuItemsToMenu: &*submenu];
        }
        let _: () = msg_send![&*item, setSubmenu: &*submenu];
        Ok(item)
    }

    unsafe fn menu_of(items: &[Retained<AnyObject>]) -> Retained<AnyObject> {
        let menu: Retained<AnyObject> = msg_send![class!(NSMenu), new];
        for item in items {
            let _: () = msg_send![&*menu, addItem: &**item];
        }
        menu
    }

    unsafe fn separator() -> Retained<AnyObject> {
        msg_send![class!(NSMenuItem), separatorItem]
    }

    /// AppKit asks the page before it opens `menu` for a right click at
    /// `at`; what the menu holds then, by identifier.
    unsafe fn open(window: &AnyObject, page: &AnyObject, menu: &AnyObject, at: (f64, f64)) -> Result<Vec<String>, String> {
        let number: isize = msg_send![window, windowNumber];
        let nothing: *mut AnyObject = std::ptr::null_mut();
        let event: Option<Retained<AnyObject>> = msg_send![
            class!(NSEvent),
            mouseEventWithType: RIGHT_MOUSE_DOWN,
            location: NSPoint::new(at.0, at.1),
            modifierFlags: 0_usize,
            timestamp: 0.0_f64,
            windowNumber: number,
            context: nothing,
            eventNumber: 0_isize,
            clickCount: 1_isize,
            pressure: 1.0_f32
        ];
        let event = event.ok_or("AppKit made no right click")?;
        let _: () = msg_send![page, willOpenMenu: menu, withEvent: &*event];
        let count: isize = msg_send![menu, numberOfItems];
        Ok((0..count)
            .map(|index| {
                let item: *mut AnyObject = msg_send![menu, itemAtIndex: index];
                let identifier: Option<Retained<NSString>> = item.as_ref().and_then(|item| msg_send![item, identifier]);
                identifier.map_or_else(|| "-".to_owned(), |identifier| identifier.to_string())
            })
            .collect())
    }

    unsafe fn rounds(screen: &CheckScreen) -> Result<(), String> {
        let class = wry_like_class()?;
        let own: Sel = sel!(willOpenMenu:withEvent:);
        ensure(
            class.instance_method(own).is_some_and(|method| {
                // Inherited from NSView, not the class's own.
                std::ptr::eq(method, class!(NSView).instance_method(own).unwrap_or(method))
            }),
            "the test class has a menu method of its own",
        )?;
        let (window, page) = window_with_page(screen, class);
        let delegate: Retained<AnyObject> = msg_send![wry_like_delegate_class()?, new];
        let _: () = msg_send![&*page, setUIDelegate: &*delegate];
        attach(&page, LABEL);

        // WebKit asks the page's UI delegate for the menu before AppKit sees
        // it, and pops up nothing when the delegate answers with none
        // (WebContextMenuProxyMac::showContextMenuWithItems). An emptied
        // menu handed on to AppKit still pops up with AutoFill, which AppKit
        // inserts after `willOpenMenu:withEvent:` (25.11.2026).
        let answers: bool = msg_send![&*delegate, respondsToSelector: sel!(_webView:getContextMenuFromProposedMenu:forElement:userInfo:completionHandler:)];
        ensure(answers, "the page's UI delegate does not answer WebKit's proposed menu")?;
        let now: *mut AnyObject = msg_send![&*page, UIDelegate];
        ensure(std::ptr::eq(now, &*delegate), "the page's UI delegate changed")?;
        let menu = menu_of(&[webkit_item("WKMenuItemIdentifierReload", 12), separator()]);
        ensure(proposed(&delegate, &page, &menu)?.is_none(), "a menu of Reload alone went on to AppKit")?;
        let menu = menu_of(&[webkit_item("WKMenuItemIdentifierOpenFrameInNewWindow", 7), separator()]);
        ensure(proposed(&delegate, &page, &menu)?.is_none(), "a frame's menu went on to AppKit")?;
        report_video_pointer(LABEL, true);
        let menu = menu_of(&[webkit_item("WKMenuItemIdentifierCopy", 8)]);
        ensure(proposed(&delegate, &page, &menu)?.is_none(), "a click inside the video frame went on to AppKit")?;
        report_video_pointer(LABEL, false);
        let menu = menu_of(&[
            webkit_item("WKMenuItemIdentifierLookUp", 22),
            webkit_item("WKMenuItemIdentifierReload", 12),
            webkit_item("WKMenuItemIdentifierCopy", 8),
        ]);
        let left = proposed(&delegate, &page, &menu)?;
        ensure(left == Some(2), &format!("a selection's menu went on to AppKit with {left:?} items"))?;

        // Navigation and AutoFill alone: nothing is left, so no menu opens.
        let menu = menu_of(&[webkit_item("WKMenuItemIdentifierReload", 12), separator(), autofill_item()?]);
        let left = open(&window, &page, &menu, OUTSIDE)?;
        ensure(left.is_empty(), &format!("a menu of Reload and AutoFill kept {left:?}"))?;

        // A selection: Look Up and Copy stay, AutoFill goes.
        let menu = menu_of(&[
            webkit_item("WKMenuItemIdentifierLookUp", 22),
            webkit_item("WKMenuItemIdentifierCopy", 8),
            separator(),
            autofill_item()?,
        ]);
        let left = open(&window, &page, &menu, OUTSIDE)?;
        ensure(
            left == ["WKMenuItemIdentifierLookUp", "WKMenuItemIdentifierCopy"],
            &format!("a selection's menu kept {left:?}"),
        )?;

        // The page reported the pointer over its video frame: the click
        // shows nothing of WebKit's (Mine's menu opens); once the pointer
        // left it, the same menu keeps Copy.
        report_video_pointer(LABEL, true);
        let menu = menu_of(&[webkit_item("WKMenuItemIdentifierCopy", 8), autofill_item()?]);
        let left = open(&window, &page, &menu, INSIDE)?;
        ensure(left.is_empty(), &format!("a click inside the video frame kept {left:?}"))?;
        report_video_pointer(LABEL, false);
        let menu = menu_of(&[webkit_item("WKMenuItemIdentifierCopy", 8), autofill_item()?]);
        let left = open(&window, &page, &menu, INSIDE)?;
        ensure(left == ["WKMenuItemIdentifierCopy"], &format!("a click off the video frame kept {left:?}"))?;

        // A page made again forgets the pointer over its video.
        report_video_pointer(LABEL, true);
        attach(&page, LABEL);
        let menu = menu_of(&[webkit_item("WKMenuItemIdentifierCopy", 8)]);
        let left = open(&window, &page, &menu, OUTSIDE)?;
        ensure(left == ["WKMenuItemIdentifierCopy"], &format!("a page made again kept the pointer over its old video: {left:?}"))?;

        let on_screen: bool = msg_send![&*window, isVisible];
        ensure(!on_screen, "the window came to the screen")?;
        let _: () = msg_send![&*window, close];
        Ok(())
    }

    pub fn run() -> Result<Outcome, String> {
        // SAFETY: a public function of CoreGraphics; what it returns is
        // released once.
        let session = unsafe { CGSessionCopyCurrentDictionary() };
        if session.is_null() {
            return Ok(Outcome::Skipped("no window server session: AppKit can make no window here"));
        }
        // SAFETY: the dictionary the call above returned, owned here.
        unsafe { CFRelease(session) };
        std::thread::spawn(|| {
            std::thread::sleep(DEADLINE);
            eprintln!("frame_context_menu_window: no end within {} s", DEADLINE.as_secs());
            std::process::exit(2);
        });
        // SAFETY: the process's main thread (`main` runs on it), the only
        // one AppKit is used from here.
        let outcome = objc2::exception::catch(AssertUnwindSafe(|| {
            autoreleasepool(|_| unsafe {
                let application: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let application = application.as_ref().ok_or("no shared application")?;
                let _: bool = msg_send![application, setActivationPolicy: ACTIVATION_PROHIBITED];
                let policy: isize = msg_send![application, activationPolicy];
                ensure(policy == ACTIVATION_PROHIBITED, "the process could not be kept out of the Dock and from activation")?;
                let Some(screen) = check_screen() else {
                    return Ok(None);
                };
                rounds(&screen).map(|()| Some(screen.name()))
            })
        }));
        match outcome {
            Ok(Ok(Some(screen))) => Ok(Outcome::Passed(screen)),
            Ok(Ok(None)) => Ok(Outcome::Skipped("AppKit knows no display")),
            Ok(Err(why)) => Err(why),
            Err(Some(thrown)) => Err(format!("AppKit threw {thrown}")),
            Err(None) => Err("AppKit threw an exception with no object".to_string()),
        }
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    match appkit::run() {
        Ok(appkit::Outcome::Passed(screen)) => println!("frame_context_menu_window: ok, the window on {screen}"),
        Ok(appkit::Outcome::Skipped(why)) => println!("frame_context_menu_window: skipped, {why}"),
        Err(why) => {
            eprintln!("frame_context_menu_window: FAILED, {why}");
            std::process::exit(1);
        }
    }
    #[cfg(not(target_os = "macos"))]
    println!("frame_context_menu_window: skipped, WebKit's context menu hook is macOS only");
}
