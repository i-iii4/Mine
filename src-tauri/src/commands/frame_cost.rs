//! The frame cost run's hold of the app's activity (SPEC_GLASS_ROW.md, СР19,
//! «Прогон по команде»). The run starts from a terminal, so Mine is not the
//! active app, and the menu window takes no menu then (SPEC_MENU_WINDOW.md,
//! МО61): the person's menus would go unmeasured. For the run's length the
//! debug copy makes itself the active app with its own window's focus, and
//! afterwards gives the activity back to the app that had it. The module and
//! its command exist only in the debug build (`commands/mod.rs`, `lib.rs`);
//! a check's launch that may not become active refuses
//! (SPEC_SYSTEM_RELIABILITY.md, INV-05).

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicI32, Ordering};
use tauri::Webview;

use super::state::CommandError;

/// What the run asks.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FrameCostFocusRequest {
    /// Make the asking page's window the key window of the active app,
    /// keeping the app that was active to give it back.
    Take,
    /// Only tell the state: the activity comes a moment after `Take`.
    State,
    /// Give the activity back to the app that had it.
    GiveBack,
}

/// The state after the request.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct FrameCostFocus {
    /// Mine is the active app.
    pub active: bool,
    /// An app the activity is to go back to is kept.
    pub held: bool,
    /// The activity went back to that app.
    pub given_back: bool,
}

/// The process of the app that was active when the run took the activity;
/// 0 for none.
static PREVIOUS: AtomicI32 = AtomicI32::new(0);

/// The run's hold of the activity. On the main thread: AppKit's activity is
/// the main thread's.
#[tauri::command(rename_all = "snake_case")]
pub fn frame_cost_focus(webview: Webview, request: FrameCostFocusRequest) -> Result<FrameCostFocus, CommandError> {
    if super::native_shell_smoke::inactive() {
        return Err(CommandError::Internal("a check's launch stays inactive".into()));
    }
    let mut given_back = false;
    match request {
        FrameCostFocusRequest::Take => {
            if !native::app_is_active() {
                if let Some(pid) = native::frontmost_other() {
                    PREVIOUS.store(pid, Ordering::Relaxed);
                }
            }
            // The window's focus brings the app forward (tao: the window
            // made key and the app activated); the page then takes the
            // window's keyboard.
            webview
                .window()
                .set_focus()
                .map_err(|error| CommandError::Internal(format!("focus the window: {error}")))?;
            webview
                .set_focus()
                .map_err(|error| CommandError::Internal(format!("focus the page: {error}")))?;
        }
        FrameCostFocusRequest::State => {}
        FrameCostFocusRequest::GiveBack => {
            let pid = PREVIOUS.swap(0, Ordering::Relaxed);
            // Only while Mine is still the active app: a person who went to
            // another app since has chosen where the activity is.
            given_back = pid != 0 && native::app_is_active() && native::give_back(pid);
        }
    }
    Ok(FrameCostFocus {
        active: native::app_is_active(),
        held: PREVIOUS.load(Ordering::Relaxed) != 0,
        given_back,
    })
}

#[cfg(target_os = "macos")]
mod native {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send, sel};

    pub fn app_is_active() -> bool {
        // SAFETY: the shared application, on the main thread.
        unsafe {
            let application: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            application.as_ref().is_some_and(|application| msg_send![application, isActive])
        }
    }

    /// The process of the active app, unless it is this one.
    pub fn frontmost_other() -> Option<i32> {
        // SAFETY: the shared workspace and its running application, read on
        // the main thread.
        unsafe {
            let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
            let workspace = workspace.as_ref()?;
            let front: *mut AnyObject = msg_send![workspace, frontmostApplication];
            let front = front.as_ref()?;
            let pid: i32 = msg_send![front, processIdentifier];
            (pid > 0 && u32::try_from(pid).ok() != Some(std::process::id())).then_some(pid)
        }
    }

    /// Make the app of `pid` the active one, yielding Mine's activity to it
    /// first where the system asks for that (macOS 14).
    pub fn give_back(pid: i32) -> bool {
        // SAFETY: a running application looked up by its process, and the
        // shared application, on the main thread.
        unsafe {
            let running: *mut AnyObject =
                msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid];
            let Some(running) = running.as_ref() else { return false };
            let application: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            if let Some(application) = application.as_ref() {
                let yields: bool = msg_send![application, respondsToSelector: sel!(yieldActivationToApplication:)];
                if yields {
                    let () = msg_send![application, yieldActivationToApplication: running];
                }
            }
            msg_send![running, activateWithOptions: 0usize]
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    pub fn app_is_active() -> bool {
        true
    }

    pub fn frontmost_other() -> Option<i32> {
        None
    }

    pub fn give_back(_pid: i32) -> bool {
        false
    }
}
