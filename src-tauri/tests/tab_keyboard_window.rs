//! The keyboard of a tab window on real `AppKit` and WebKit objects
//! (SPEC_TABS.md, В84): a page that is hidden and calls `focus()` does not
//! take the keyboard from the visible page or the tab bar. The first round
//! runs without Mine's rule and shows that WebKit does hand it over.
//!
//! The window's class is made here at run time, a subclass of `NSWindow`
//! without `makeFirstResponder:` of its own, as tao's `TaoWindow` is.
//!
//! No standard harness (`harness = false` in Cargo.toml): AppKit makes a
//! window on the process's main thread only. Nothing comes to the screen and
//! nothing takes the focus: the window is never ordered in, and the process
//! may not be activated. The window's frame is on the check screen
//! (`mine_lib::check_screen`; SPEC_SYSTEM_RELIABILITY.md, INV-05). With no
//! window server the test is skipped and says why.

#[cfg(target_os = "macos")]
#[path = "../src/tabs/keyboard.rs"]
mod keyboard;

#[cfg(target_os = "macos")]
mod appkit {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::panic::AssertUnwindSafe;
    use std::rc::Rc;
    use std::time::Duration;

    use block2::RcBlock;
    use mine_lib::check_screen::{check_screen, CheckScreen};
    use objc2::rc::{autoreleasepool, Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSDate, NSPoint, NSRect, NSRunLoop, NSSize, NSString};

    use super::keyboard::{keep_from_hidden_pages, visible_page_is_due};

    const ACTIVATION_PROHIBITED: isize = 2;
    const STYLE_BORDERLESS: usize = 0;
    const BACKING_BUFFERED: usize = 2;
    const SIZE: (f64, f64) = (400.0, 300.0);
    const DEADLINE: Duration = Duration::from_secs(60);
    const PAGE: &str = "<input id=field value=written><button id=button>b</button>";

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

    /// A subclass of `NSWindow` with no `makeFirstResponder:` of its own.
    unsafe fn tao_like_class() -> Result<&'static AnyClass, String> {
        let made = objc2::ffi::objc_allocateClassPair(class!(NSWindow), c"MineTestTabWindow".as_ptr(), 0);
        let made = made.as_ref().ok_or("the runtime made no class")?;
        objc2::ffi::objc_registerClassPair(std::ptr::from_ref(made).cast_mut());
        Ok(made)
    }

    /// A window that is never shown, on `screen`.
    unsafe fn window_on(screen: &CheckScreen) -> Result<Retained<AnyObject>, String> {
        let frame = screen.frame(SIZE.0, SIZE.1);
        let frame = NSRect::new(NSPoint::new(frame.x, frame.y), NSSize::new(frame.width, frame.height));
        let made: Allocated<AnyObject> = msg_send![tao_like_class()?, alloc];
        let window: Retained<AnyObject> = msg_send![
            made,
            initWithContentRect: frame,
            styleMask: STYLE_BORDERLESS,
            backing: BACKING_BUFFERED,
            defer: false
        ];
        let _: () = msg_send![&*window, setReleasedWhenClosed: false];
        Ok(window)
    }

    /// A page of `window`, over the ones before it, loaded.
    unsafe fn page_in(window: &AnyObject) -> Result<Retained<AnyObject>, String> {
        let configuration: Retained<AnyObject> = msg_send![class!(WKWebViewConfiguration), new];
        let store: Retained<AnyObject> = msg_send![class!(WKWebsiteDataStore), nonPersistentDataStore];
        let _: () = msg_send![&*configuration, setWebsiteDataStore: &*store];
        let made: Allocated<AnyObject> = msg_send![class!(WKWebView), alloc];
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(SIZE.0, SIZE.1));
        let page: Retained<AnyObject> = msg_send![made, initWithFrame: frame, configuration: &*configuration];
        let content: *mut AnyObject = msg_send![window, contentView];
        let _: () = msg_send![content, addSubview: &*page];
        let html = NSString::from_str(PAGE);
        let nothing: *const AnyObject = std::ptr::null();
        let _: *mut AnyObject = msg_send![&*page, loadHTMLString: &*html, baseURL: nothing];
        while run(&page, "String(document.getElementById('field') !== null)")? != "true" {}
        Ok(page)
    }

    /// What `script` comes to in `page`, a string. The page's messages to
    /// the app keep their order, so what the script did to the window is
    /// done once it answered. The process's deadline ends a wait for a page
    /// that never answers.
    unsafe fn run(page: &AnyObject, script: &str) -> Result<String, String> {
        let answer: Rc<RefCell<Option<Result<String, String>>>> = Rc::default();
        let heard = Rc::clone(&answer);
        let completion = RcBlock::new(move |value: *mut AnyObject, error: *mut AnyObject| {
            // SAFETY: WebKit hands live objects or nil, for the call.
            let text = |object: *mut AnyObject| unsafe {
                object.as_ref().map(|object| {
                    let text: Retained<NSString> = msg_send![object, description];
                    text.to_string()
                })
            };
            *heard.borrow_mut() = Some(text(value).ok_or_else(|| text(error).unwrap_or_default()));
        });
        let source = NSString::from_str(script);
        let _: () = msg_send![page, evaluateJavaScript: &*source, completionHandler: &*completion];
        loop {
            if let Some(answer) = answer.borrow_mut().take() {
                return answer.map_err(|error| format!("`{script}` failed: {error}"));
            }
            NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.005));
        }
    }

    /// The page moves its focus to the element `id` by itself, in a task of
    /// its own, as a closing menu gives the focus back.
    unsafe fn focus_from_page(page: &AnyObject, id: &str) -> Result<(), String> {
        run(page, &format!("window.moved = false; setTimeout(() => {{ document.getElementById('{id}').focus(); window.moved = true; }}); ''"))?;
        while run(page, "String(window.moved)")? != "true" {}
        let focused = run(page, "document.activeElement.id")?;
        ensure(focused == id, &format!("the page's focus is on `{focused}`, not on `{id}`"))
    }

    unsafe fn holds(window: &AnyObject, page: &AnyObject) -> bool {
        let responder: *mut AnyObject = msg_send![window, firstResponder];
        std::ptr::eq(responder, page)
    }

    unsafe fn hand_to(window: &AnyObject, page: &AnyObject) -> bool {
        msg_send![window, makeFirstResponder: page]
    }

    unsafe fn set_hidden(page: &AnyObject, hidden: bool) {
        let _: () = msg_send![page, setHidden: hidden];
    }

    unsafe fn rounds(screen: &CheckScreen) -> Result<(), String> {
        let window = window_on(screen)?;
        let bar = page_in(&window)?;
        let previous = page_in(&window)?;
        let shown = page_in(&window)?;
        let caret = "const f = document.getElementById('field'); f.focus(); f.setSelectionRange(2, 5); ''";
        let selection = "const g = document.getElementById('field'); [document.activeElement.id, g.selectionStart, g.selectionEnd].join()";

        // Without Mine's rule WebKit gives the keyboard to the hidden page
        // of the previous tab.
        ensure(hand_to(&window, &shown), "the visible page did not take the keyboard")?;
        ensure(!visible_page_is_due(&window), "the visible page has the keyboard and is given it again")?;
        set_hidden(&previous, true);
        focus_from_page(&previous, "button")?;
        ensure(holds(&window, &previous), "WebKit left the keyboard with the visible page: this test proves nothing here")?;
        ensure(visible_page_is_due(&window), "a hidden page has the keyboard and the window calls it held")?;

        ensure(keep_from_hidden_pages(&window), "the rule is on another class")?;
        ensure(keep_from_hidden_pages(&window), "the rule went in twice")?;

        // With it the visible page keeps the keyboard, its caret and its
        // selection.
        ensure(hand_to(&window, &shown), "the visible page did not take the keyboard back")?;
        run(&shown, caret)?;
        focus_from_page(&previous, "field")?;
        ensure(holds(&window, &shown), "a hidden page took the keyboard from the visible one")?;
        let left = run(&shown, selection)?;
        ensure(left == "field,2,5", &format!("the visible page's selection became `{left}`"))?;
        ensure(!hand_to(&window, &previous), "the window handed the keyboard to a hidden page")?;
        ensure(holds(&window, &shown), "a refused page took the keyboard from its holder")?;

        // The tab bar walked by keys keeps it too.
        ensure(hand_to(&window, &bar), "the tab bar did not take the keyboard")?;
        focus_from_page(&previous, "button")?;
        ensure(holds(&window, &bar), "a hidden page took the keyboard from the tab bar")?;
        ensure(!visible_page_is_due(&window), "the window takes the keyboard from the tab bar")?;

        // No page has it: the visible one is due.
        let nothing: *const AnyObject = std::ptr::null();
        let given_up: bool = msg_send![&*window, makeFirstResponder: nothing];
        ensure(given_up, "the tab bar did not give the keyboard up")?;
        ensure(visible_page_is_due(&window), "no page has the keyboard and none is due")?;

        // The holder is hidden: it has the keyboard no more.
        ensure(hand_to(&window, &shown), "the visible page did not take the keyboard")?;
        set_hidden(&shown, true);
        ensure(!holds(&window, &shown), "a page kept the keyboard as it was hidden")?;

        // Shown again, the previous tab takes it as any page does.
        set_hidden(&previous, false);
        focus_from_page(&previous, "field")?;
        ensure(holds(&window, &previous), "a page shown again does not take the keyboard")?;

        let on_screen: bool = msg_send![&*window, isVisible];
        ensure(!on_screen, "the window came to the screen")?;
        let method = sel!(makeFirstResponder:);
        ensure(
            window.class().instance_method(method) != class!(NSWindow).instance_method(method),
            "the rule went on every window of AppKit",
        )?;
        let _: () = msg_send![&*window, close];
        Ok(())
    }

    pub fn run_all() -> Result<Outcome, String> {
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
            eprintln!("tab_keyboard_window: no end within {} s", DEADLINE.as_secs());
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
    match appkit::run_all() {
        Ok(appkit::Outcome::Passed(screen)) => println!("tab_keyboard_window: ok, the window on {screen}"),
        Ok(appkit::Outcome::Skipped(why)) => println!("tab_keyboard_window: skipped, {why}"),
        Err(why) => {
            eprintln!("tab_keyboard_window: FAILED, {why}");
            std::process::exit(1);
        }
    }
    #[cfg(not(target_os = "macos"))]
    println!("tab_keyboard_window: skipped, the keyboard's rule is macOS only");
}
