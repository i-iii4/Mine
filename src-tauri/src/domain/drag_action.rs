//! What letting dragged elements go now would do (SPEC_DRAG_ACTIONS.md,
//! ДП1, ДП3, ДП11): the caption under what is dragged names it, its size
//! tells its kind, and the drop does it. The page under the pointer names the
//! action of its own places; the backend names it over a bar and where no page
//! of Mine takes elements.

use serde::{Deserialize, Serialize};

/// What the drop would do. None: the elements stay as they were.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum DragAction {
    /// The elements join the collection under the pointer.
    Connect,
    /// Every one of them is in that collection already: nothing changes.
    Connected,
    /// The sidebar's field: an untitled collection with what is dragged.
    NewCollection,
    /// A picture or a text of the open element becomes an element of the
    /// collection under the pointer.
    CreateElement,
    /// A tab bar: a tab for the element.
    OpenInNewTab,
    /// A tab bar: a tab for each element.
    OpenInNewTabs,
    /// Nothing under the pointer takes the elements: a new window does.
    OpenInNewWindow,
    /// A window of another space: copies of the elements there.
    CopyToSpace,
}

/// How far from the press an element still stands at its own place (ДП2): the
/// pull that tears a tab off its bar, `TAB_DETACH_THRESHOLD_PX` in
/// tabbar/constants.ts (SPEC_TABS.md, В61). `DRAG_HOME_RADIUS_PX` on the page.
pub const DRAG_HOME_RADIUS_PX: f64 = 24.0;

/// Whether a pointer `dx`, `dy` off the press is still at the element's own
/// place.
pub fn near_press(dx: f64, dy: f64) -> bool {
    dx.hypot(dy) <= DRAG_HOME_RADIUS_PX
}

/// The action over a tab bar for `count` elements.
pub fn over_bar(count: usize) -> DragAction {
    if count > 1 {
        DragAction::OpenInNewTabs
    } else {
        DragAction::OpenInNewTab
    }
}

/// `action` at a pointer that may still be `near` the press: a new window
/// alone waits for the pull, a target takes the elements at once (ДП2).
pub fn at_pointer(action: Option<DragAction>, near: bool) -> Option<DragAction> {
    action.filter(|action| !(near && *action == DragAction::OpenInNewWindow))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_own_place_is_the_pull_of_a_tab_round_the_press() {
        assert!(near_press(0.0, 24.0));
        assert!(near_press(-16.0, 16.0));
        assert!(!near_press(0.0, 24.5));
        assert!(!near_press(20.0, 20.0));
    }
}
