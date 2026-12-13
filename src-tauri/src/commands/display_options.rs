//! The system's display options a page cannot read itself.
//!
//! «Reduce transparency» (System Settings, Accessibility, Display): the
//! system's own scroll edge effect follows it, and the page's glass row has
//! to follow it too (SPEC_GLASS_ROW.md, СР11). The system WebKit does not
//! answer the `prefers-reduced-transparency` media query, so the backend
//! reads the open property
//! `NSWorkspace.accessibilityDisplayShouldReduceTransparency` and hears the
//! open notification `NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification`.
//! A page asks for the value as it starts (`display_reduce_transparency`)
//! and hears `display-options-changed` when it changes, as it does for the
//! shortcut overrides (`commands::shortcuts`).

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// The event every page hears when a display option changes.
pub const DISPLAY_OPTIONS_CHANGED: &str = "display-options-changed";

/// What the pages are told.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct DisplayOptions {
    /// «Reduce transparency» is on.
    pub reduce_transparency: bool,
}

/// The options as the system has them now. Read on any thread.
pub fn current() -> DisplayOptions {
    DisplayOptions {
        reduce_transparency: native::reduce_transparency(),
    }
}

/// What the pages are told after the system reports a change of its display
/// options: the new options when they differ from the last told ones. The
/// notification also comes for options the pages do not read (contrast,
/// differentiate without colour).
pub fn to_tell(told: DisplayOptions, now: DisplayOptions) -> Option<DisplayOptions> {
    (told != now).then_some(now)
}

/// Whether «Reduce transparency» is on.
#[tauri::command(rename_all = "snake_case")]
pub fn display_reduce_transparency() -> bool {
    current().reduce_transparency
}

/// Tell every page when the display options change, for the app's run.
/// Called once, on the main thread, as the app is set up.
pub fn watch(app: &AppHandle) {
    let handle = app.clone();
    let told = std::cell::Cell::new(current());
    native::watch(move || {
        let Some(now) = to_tell(told.get(), current()) else {
            return;
        };
        told.set(now);
        if let Err(error) = handle.emit(DISPLAY_OPTIONS_CHANGED, now) {
            log::warn!("failed to emit {DISPLAY_OPTIONS_CHANGED}: {error}");
        }
    });
}

#[cfg(target_os = "macos")]
mod native {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::NSString;

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        static NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification: &'static NSString;
    }

    fn workspace() -> Option<&'static AnyObject> {
        // SAFETY: `+[NSWorkspace sharedWorkspace]` is the process's one
        // workspace, alive for its run and safe to ask from any thread.
        unsafe {
            let workspace: *mut AnyObject = msg_send![objc2::class!(NSWorkspace), sharedWorkspace];
            workspace.as_ref()
        }
    }

    pub fn reduce_transparency() -> bool {
        // SAFETY: a read-only property of the shared workspace.
        workspace().is_some_and(|workspace| unsafe {
            msg_send![workspace, accessibilityDisplayShouldReduceTransparency]
        })
    }

    pub fn watch(on_change: impl Fn() + 'static) {
        let Some(workspace) = workspace() else {
            return;
        };
        let callback = block2::RcBlock::new(move |_note: *mut AnyObject| on_change());
        let nothing: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: the workspace's notification centre, asked on the main
        // thread; the centre copies the closure and runs it on the posting
        // thread, the main one for this notification.
        let token: Option<Retained<AnyObject>> = unsafe {
            let center: *mut AnyObject = msg_send![workspace, notificationCenter];
            let Some(center) = center.as_ref() else {
                return;
            };
            msg_send![
                center,
                addObserverForName: NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
                object: nothing,
                queue: nothing,
                usingBlock: &*callback
            ]
        };
        // The observer stands for the app's run.
        std::mem::forget(token);
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    pub fn reduce_transparency() -> bool {
        false
    }

    pub fn watch(_on_change: impl Fn() + 'static) {}
}

#[cfg(test)]
mod tests {
    use super::{current, to_tell, DisplayOptions};

    const OFF: DisplayOptions = DisplayOptions { reduce_transparency: false };
    const ON: DisplayOptions = DisplayOptions { reduce_transparency: true };

    #[test]
    fn the_system_value_is_read_and_holds_between_reads() {
        // The setting itself is the person's: the test reads it and does
        // not change it. Two reads in a row give one value.
        assert_eq!(current(), current());
    }

    #[test]
    fn pages_are_told_only_a_changed_value() {
        assert_eq!(to_tell(OFF, ON), Some(ON));
        assert_eq!(to_tell(ON, OFF), Some(OFF));
        assert_eq!(to_tell(OFF, OFF), None);
        assert_eq!(to_tell(ON, ON), None);
    }

    #[test]
    fn the_payload_names_the_option_in_snake_case() {
        assert_eq!(
            serde_json::to_value(ON).unwrap(),
            serde_json::json!({ "reduce_transparency": true })
        );
    }
}
