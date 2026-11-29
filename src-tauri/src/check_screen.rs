//! The screen a check shows its windows on (SPEC_SYSTEM_RELIABILITY.md,
//! «INV-05. Окна проверок»): the Mac's built-in display while it is on (the
//! lid is open), the main display, the one with the menu bar, when it is not.
//! The person works on the main display, and a check's window there stood in
//! their way (decision of the person, 29.11.2026). A machine with one display,
//! a build machine among them, gets that display.
//!
//! Every check that makes a window takes its screen here: the window tests
//! of `src-tauri/tests` and the launch of the native shell check
//! (`tabs::restore`). The rule itself is [`chosen`], over what is known of
//! each display; [`check_screen`] reads the displays from AppKit.

/// What the rule reads of a display.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Display {
    /// The Mac's own panel (`CGDisplayIsBuiltin`).
    pub built_in: bool,
    /// The display with the menu bar (`CGDisplayIsMain`).
    pub main: bool,
}

/// Which of `displays` a check shows its windows on: the first built-in
/// display, else the main one, else the first; none when there is none.
pub fn chosen(displays: &[Display]) -> Option<usize> {
    displays
        .iter()
        .position(|display| display.built_in)
        .or_else(|| displays.iter().position(|display| display.main))
        .or(if displays.is_empty() { None } else { Some(0) })
}

/// An area of the screens, in points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The display [`chosen`] gave, as a window is placed on it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CheckScreen {
    pub built_in: bool,
    /// The area a window may take (no menu bar, no Dock), from the main
    /// display's bottom left, as AppKit places a window; in whole points.
    pub visible: Area,
    /// The main display's height: what turns AppKit's places into places
    /// from its top left.
    pub main_height: f64,
}

impl CheckScreen {
    /// The visible area from the main display's top left, as Tauri and the
    /// outside window place a window.
    pub fn visible_from_top(&self) -> Area {
        Area {
            x: self.visible.x,
            y: self.main_height - (self.visible.y + self.visible.height),
            width: self.visible.width,
            height: self.visible.height,
        }
    }

    /// An AppKit frame of `width` by `height` in the visible area's top
    /// left corner.
    pub fn frame(&self, width: f64, height: f64) -> Area {
        Area {
            x: self.visible.x,
            y: self.visible.y + self.visible.height - height,
            width,
            height,
        }
    }

    /// Which display it is, for a check's output.
    pub fn name(&self) -> &'static str {
        if self.built_in {
            "the built-in display"
        } else {
            "the main display"
        }
    }
}

/// The display a check shows its windows on, read from AppKit; none with no
/// display. Main thread only, as AppKit's screens are.
#[cfg(target_os = "macos")]
pub fn check_screen() -> Option<CheckScreen> {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::{NSRect, NSString};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGDisplayIsBuiltin(display: u32) -> u32;
        fn CGDisplayIsMain(display: u32) -> u32;
    }

    // SAFETY: AppKit's screens and their descriptions, read on the main
    // thread and not kept; the two CoreGraphics calls take any display ID.
    unsafe {
        let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
        let screens = screens.as_ref()?;
        let count: usize = msg_send![screens, count];
        let number_key = NSString::from_str("NSScreenNumber");
        let mut seen: Vec<(Display, NSRect, NSRect)> = Vec::with_capacity(count);
        for index in 0..count {
            let screen: *mut AnyObject = msg_send![screens, objectAtIndex: index];
            let Some(screen) = screen.as_ref() else { continue };
            let description: *mut AnyObject = msg_send![screen, deviceDescription];
            let number: *mut AnyObject = match description.as_ref() {
                Some(description) => msg_send![description, objectForKey: &*number_key],
                None => std::ptr::null_mut(),
            };
            let id = number.as_ref().map(|number| -> u32 { msg_send![number, unsignedIntValue] });
            let display = Display {
                built_in: id.is_some_and(|id| CGDisplayIsBuiltin(id) != 0),
                // AppKit puts the display with the menu bar first.
                main: id.map_or(index == 0, |id| CGDisplayIsMain(id) != 0),
            };
            let frame: NSRect = msg_send![screen, frame];
            let visible: NSRect = msg_send![screen, visibleFrame];
            seen.push((display, frame, visible));
        }
        let displays: Vec<Display> = seen.iter().map(|(display, _, _)| *display).collect();
        let main = displays.iter().position(|display| display.main).unwrap_or(0);
        let main_height = seen.get(main)?.1.size.height;
        let (display, _, visible) = seen.get(chosen(&displays)?)?;
        // Whole points inside the area: a frame placed from them comes back
        // the same.
        let x = visible.origin.x.ceil();
        let y = visible.origin.y.ceil();
        Some(CheckScreen {
            built_in: display.built_in,
            visible: Area {
                x,
                y,
                width: (visible.origin.x + visible.size.width).floor() - x,
                height: (visible.origin.y + visible.size.height).floor() - y,
            },
            main_height,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUILT_IN: Display = Display { built_in: true, main: false };
    const MAIN: Display = Display { built_in: false, main: true };
    const OTHER: Display = Display { built_in: false, main: false };

    #[test]
    fn the_built_in_display_is_chosen_when_it_is_on() {
        assert_eq!(chosen(&[MAIN, BUILT_IN]), Some(1));
        assert_eq!(chosen(&[MAIN, OTHER, BUILT_IN]), Some(2));
        let built_in_and_main = Display { built_in: true, main: true };
        assert_eq!(chosen(&[built_in_and_main, OTHER]), Some(0));
    }

    #[test]
    fn the_main_display_is_chosen_with_no_built_in_one() {
        assert_eq!(chosen(&[MAIN, OTHER]), Some(0));
        assert_eq!(chosen(&[OTHER, MAIN]), Some(1));
    }

    #[test]
    fn one_display_is_chosen_whatever_it_is() {
        assert_eq!(chosen(&[MAIN]), Some(0));
        assert_eq!(chosen(&[BUILT_IN]), Some(0));
        assert_eq!(chosen(&[OTHER]), Some(0));
        assert_eq!(chosen(&[]), None);
    }

    #[test]
    fn places_on_the_check_screen_are_measured_from_its_corners() {
        // A built-in display to the left of and below a 2560 by 1440 main
        // one, with the menu bar on top of it.
        let screen = CheckScreen {
            built_in: true,
            visible: Area { x: -1512.0, y: -982.0, width: 1512.0, height: 944.0 },
            main_height: 1440.0,
        };
        assert_eq!(
            screen.visible_from_top(),
            Area { x: -1512.0, y: 1478.0, width: 1512.0, height: 944.0 }
        );
        assert_eq!(
            screen.frame(400.0, 300.0),
            Area { x: -1512.0, y: -338.0, width: 400.0, height: 300.0 }
        );
        assert_eq!(screen.name(), "the built-in display");
    }
}
