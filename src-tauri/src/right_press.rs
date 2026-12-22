//! A right click gives its window the focus (SPEC_TABS.md, В85). `AppKit`
//! brings a window forward on a left press only: a right press in a window
//! of an app in the background reaches the page and leaves the app where it
//! was. Finder and the other apps come forward on it, and so does Mine:
//! the pressed window goes to the front with the keyboard, and the app
//! becomes the active one.
//!
//! The press is seen before its window gets it, by a monitor of the app's
//! own events, so it holds for every window and for every place in one,
//! whether a menu opens there or not. The press then goes on as it was. The
//! app becomes active later, in its own time: a menu the press opens waits
//! for that in the backend (SPEC_MENU_WINDOW.md, МО61).

/// `NSEventTypeLeftMouseDown`.
#[cfg(any(target_os = "macos", test))]
const LEFT_MOUSE_DOWN: usize = 1;
/// `NSEventTypeRightMouseDown`.
#[cfg(any(target_os = "macos", test))]
const RIGHT_MOUSE_DOWN: usize = 3;
/// `NSEventModifierFlagControl`.
#[cfg(any(target_os = "macos", test))]
const CONTROL: usize = 1 << 18;

/// Whether a mouse event of this type with these modifier flags is a press
/// that asks for a menu: the right button, or the left one with Control.
#[cfg(any(target_os = "macos", test))]
pub fn asks_for_menu(event_type: usize, modifiers: usize) -> bool {
    event_type == RIGHT_MOUSE_DOWN || event_type == LEFT_MOUSE_DOWN && modifiers & CONTROL != 0
}

/// What stands when a press that asks for a menu comes.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RightPress {
    /// A menu is up in the menu's window: the press only closes it (МО43).
    pub menu_up: bool,
    /// The window may hold the keyboard. One that may not (a window of the
    /// menu bar, the outside window) comes forward on no press.
    pub takes_keyboard: bool,
    /// The window holds it already.
    pub has_keyboard: bool,
    /// Mine is the active app.
    pub app_active: bool,
}

/// What the press brings forward.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Forward {
    Nothing,
    /// The window, among the windows of the active app.
    Window,
    /// The window and the app.
    App,
}

#[cfg(any(target_os = "macos", test))]
pub fn brings_forward(press: RightPress) -> Forward {
    if press.menu_up || !press.takes_keyboard {
        Forward::Nothing
    } else if !press.app_active {
        Forward::App
    } else if press.has_keyboard {
        Forward::Nothing
    } else {
        Forward::Window
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use tauri::AppHandle;

    use super::{asks_for_menu, brings_forward, Forward, RightPress, LEFT_MOUSE_DOWN, RIGHT_MOUSE_DOWN};

    /// The window that has the say where `window` was pressed, as for a left
    /// press: the app's modal dialog while one runs, the window's sheet, or
    /// the window.
    ///
    /// # Safety
    /// `window` is a live `NSWindow` and `application` the shared
    /// application, on the main thread.
    unsafe fn window_with_the_say<'a>(window: &'a AnyObject, application: &'a AnyObject) -> &'a AnyObject {
        let modal: *mut AnyObject = msg_send![application, modalWindow];
        let sheet: *mut AnyObject = msg_send![window, attachedSheet];
        modal.as_ref().or(sheet.as_ref()).unwrap_or(window)
    }

    /// Bring forward what the press `event` asks for.
    ///
    /// # Safety
    /// `event` is a live mouse `NSEvent`, on the main thread.
    unsafe fn answer(app: &AppHandle, event: &AnyObject) {
        let kind: usize = msg_send![event, type];
        let modifiers: usize = msg_send![event, modifierFlags];
        if !asks_for_menu(kind, modifiers) {
            return;
        }
        let pressed: *mut AnyObject = msg_send![event, window];
        let application: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let (Some(pressed), Some(application)) = (pressed.as_ref(), application.as_ref()) else {
            return;
        };
        let window = window_with_the_say(pressed, application);
        let forward = brings_forward(RightPress {
            menu_up: crate::menu_panel::menu_is_up(),
            takes_keyboard: msg_send![window, canBecomeKeyWindow],
            has_keyboard: msg_send![window, isKeyWindow],
            app_active: msg_send![application, isActive],
        });
        if forward == Forward::Nothing {
            return;
        }
        if forward == Forward::App {
            // Said first: AppKit may tell of the change inside the calls
            // below.
            crate::menu_panel::app_is_coming(app);
        }
        let nothing: *const AnyObject = std::ptr::null();
        let () = msg_send![window, makeKeyAndOrderFront: nothing];
        if forward == Forward::App {
            // As tao brings a window forward everywhere in Mine
            // (`set_focus`). `-activate` asks the app in front to yield
            // first (NSApplication.h), and it knows nothing of this press.
            let () = msg_send![application, activateIgnoringOtherApps: true];
        }
    }

    /// Watch the presses, once for the app's run.
    pub fn install(app: &AppHandle) {
        // A check's launch stays in the background.
        if crate::commands::native_shell_smoke::inactive() {
            return;
        }
        let app = app.clone();
        let handler = block2::RcBlock::new(move |event: *mut AnyObject| -> *mut AnyObject {
            // SAFETY: the NSEvent AppKit is about to dispatch, or nil after
            // another monitor held it back, on the main thread.
            unsafe {
                if let Some(event) = event.as_ref() {
                    answer(&app, event);
                }
            }
            event
        });
        let mask: u64 = 1 << LEFT_MOUSE_DOWN | 1 << RIGHT_MOUSE_DOWN;
        // SAFETY: AppKit's class method on the main thread; the handler
        // returns the event it was given.
        let monitor: Option<Retained<AnyObject>> = unsafe {
            msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: mask, handler: &*handler]
        };
        if monitor.is_none() {
            log::warn!("AppKit gave no monitor of the right press; it leaves Mine in the background");
        }
        // The monitor stands for the app's run.
        std::mem::forget(monitor);
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use tauri::AppHandle;

    /// Other systems bring a window forward on any press themselves.
    pub fn install(_app: &AppHandle) {}
}

pub use imp::install;

#[cfg(test)]
mod tests {
    use super::{asks_for_menu, brings_forward, Forward, RightPress, CONTROL, LEFT_MOUSE_DOWN, RIGHT_MOUSE_DOWN};

    /// A right press in a window of Mine while another app is active.
    const AWAY: RightPress = RightPress {
        menu_up: false,
        takes_keyboard: true,
        has_keyboard: false,
        app_active: false,
    };

    #[test]
    fn a_menu_is_asked_for_by_the_right_button_and_by_control_with_the_left() {
        const SHIFT_COMMAND_OPTION: usize = 1 << 17 | 1 << 20 | 1 << 19;
        assert!(asks_for_menu(RIGHT_MOUSE_DOWN, 0));
        assert!(asks_for_menu(RIGHT_MOUSE_DOWN, SHIFT_COMMAND_OPTION));
        assert!(asks_for_menu(LEFT_MOUSE_DOWN, CONTROL));
        assert!(asks_for_menu(LEFT_MOUSE_DOWN, CONTROL | SHIFT_COMMAND_OPTION));
        assert!(!asks_for_menu(LEFT_MOUSE_DOWN, 0));
        assert!(!asks_for_menu(LEFT_MOUSE_DOWN, SHIFT_COMMAND_OPTION));
        // The releases, the moves and the side buttons, with Control too.
        for other in [2, 4, 5, 6, 7, 22, 25, 26, 27] {
            assert!(!asks_for_menu(other, CONTROL));
        }
    }

    #[test]
    fn a_right_press_brings_mine_forward_with_the_pressed_window() {
        assert_eq!(brings_forward(AWAY), Forward::App);
        // AppKit may keep a window key while its app is away: the app still
        // comes.
        assert_eq!(brings_forward(RightPress { has_keyboard: true, ..AWAY }), Forward::App);
    }

    #[test]
    fn in_the_active_app_only_a_window_without_the_keyboard_comes_forward() {
        let here = RightPress { app_active: true, ..AWAY };
        assert_eq!(brings_forward(here), Forward::Window);
        assert_eq!(brings_forward(RightPress { has_keyboard: true, ..here }), Forward::Nothing);
    }

    #[test]
    fn a_press_that_closes_a_menu_and_one_in_a_window_without_keys_bring_nothing() {
        for app_active in [false, true] {
            assert_eq!(brings_forward(RightPress { menu_up: true, app_active, ..AWAY }), Forward::Nothing);
            assert_eq!(brings_forward(RightPress { takes_keyboard: false, app_active, ..AWAY }), Forward::Nothing);
        }
    }
}
