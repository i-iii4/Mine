//! Where the outside window stands on the screen (SPEC_OUTSIDE_WINDOW.md,
//! ПН2, ПН8, ПК3). No Tauri, no AppKit.
//!
//! The hover preview window goes outside the app window only when it has no
//! room beside its panel inside it (ПН1). Outside it stands beside the same
//! panel, the same 8 px off it, on the preferred side first, within the bound
//! of the screen its trigger lies on: the bound of a menu (МО1), with no field
//! off its edges (МО2). The outside window then takes a column: the
//! window's width across and the whole bound down, with a clear field round
//! it for the shadow the page draws. The frame is set once a showing and
//! does not change while it lasts: the window moves on its page (ПН8).
//!
//! Every rectangle is in global points from the top left corner of the main
//! screen, y down, as the menu panel's (`menu_panel::geometry`).

use serde::{Deserialize, Serialize};

use crate::domain::windows::{WINDOW_MIN_HEIGHT, WINDOW_MIN_WIDTH};
use crate::menu_panel::geometry::{ScreenPoint, ScreenRect, EDGE_PX};

/// The hover preview window's width: the element's of the sidebar, the graph and
/// the related notes (SPEC_ELEMENT_STATES.md, С10.4); `HOVER_PREVIEW_WINDOW_WIDTH_PX`
/// on the page.
pub const PREVIEW_WIDTH_PX: f64 = 240.0;

/// Between the window and the panel it stands beside (С7.11);
/// `HOVER_PREVIEW_WINDOW_GAP_PX` on the page.
pub const PREVIEW_GAP_PX: f64 = 8.0;

/// The clear field round what the outside window draws, for its shadow: how
/// far `shadow-lg` (`0 10px 15px -3px`) reaches below a surface, 10 + 15 − 3,
/// its farthest side (ПН8). One field on every side, as the menu panel's
/// `SHADOW_FIELD_PX` for `shadow-md`.
pub const SHADOW_FIELD_PX: f64 = 22.0;

/// Which side of its panel the window would rather stand on: after the
/// sidebar, before the open element's panel (С7.11, «Место»).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PreviewSide {
    After,
    Before,
}

/// The left edge of the window beside `panel` within `bound`: on `side`,
/// else on the other, else `None`, when neither has room on the screen
/// (ПН2, ПН3).
pub fn preview_column_left(panel: ScreenRect, bound: ScreenRect, side: PreviewSide) -> Option<f64> {
    let after = panel.x + panel.width + PREVIEW_GAP_PX;
    let before = panel.x - PREVIEW_GAP_PX - PREVIEW_WIDTH_PX;
    let fits_after = after + PREVIEW_WIDTH_PX <= bound.x + bound.width - EDGE_PX;
    let fits_before = before >= bound.x + EDGE_PX;
    match side {
        PreviewSide::After if fits_after => Some(after),
        PreviewSide::Before if fits_before => Some(before),
        _ if fits_after => Some(after),
        _ if fits_before => Some(before),
        _ => None,
    }
}

/// The outside window's frame for a showing: the column at `left`, the
/// whole `bound` down, the shadow's field round both (ПН8).
pub fn preview_frame(left: f64, bound: ScreenRect) -> ScreenRect {
    ScreenRect {
        x: left - SHADOW_FIELD_PX,
        y: bound.y - SHADOW_FIELD_PX,
        width: PREVIEW_WIDTH_PX + 2.0 * SHADOW_FIELD_PX,
        height: bound.height + 2.0 * SHADOW_FIELD_PX,
    }
}

/// Where the window may stand on the outside window's page, from the page's
/// top left: the column across, the bound down (`HoverPreviewArea`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, specta::Type)]
pub struct PageArea {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// The area on the page of the outside window framed by `frame` for
/// `bound`: the field's width in from the frame's edges.
pub fn preview_page_area(frame: ScreenRect, bound: ScreenRect) -> PageArea {
    let top = bound.y - frame.y;
    PageArea {
        left: SHADOW_FIELD_PX,
        top,
        right: frame.width - SHADOW_FIELD_PX,
        bottom: top + bound.height,
    }
}

/// A rectangle of the screen on the page of the window framed by `frame`.
pub fn on_page(rect: ScreenRect, frame: ScreenRect) -> ScreenRect {
    ScreenRect { x: rect.x - frame.x, y: rect.y - frame.y, width: rect.width, height: rect.height }
}

/// How far the cursor's tip stands inside the dragged element's top left corner
/// once an action is named (`CURSOR_TIP_INSET_PX` on the page): the element's
/// corner is 4 points up and left of the tip, at any size (ПК1).
pub const DRAG_CURSOR_INSET_PX: f64 = 4.0;

/// Past the front element of the dragged stack: room for the stack's back layers
/// (`DRAG_STACK_LAYERS` in FeedElement.tsx: up to 6 points across and 16 up) turned
/// by up to 0.9° about their centre, which moves a corner of an element 600
/// points tall by 600 / 2 × sin 0.9° ≈ 4.7 points.
pub const DRAG_STACK_SIDE_PX: f64 = 12.0;
pub const DRAG_STACK_TOP_PX: f64 = 22.0;

/// How large the dragged element grows when letting it go opens a window
/// (SPEC_DRAG_ACTIONS.md, ДП1); `DRAG_GROWN_SCALE` on the page.
pub const DRAG_GROWN_SCALE: f64 = 1.25;

/// The room for the shadow of the window an element grows into,
/// `WINDOW_SHADOW` on the page: 18 points down and 40 of blur (ДП14).
const WINDOW_SHADOW_FIELD_PX: f64 = 18.0 + 40.0;

/// The room left of the pointer for the caption that stands there at the
/// screen's right edge, and right of it for one wider than a narrow element
/// (ДП9): the caption is no wider than this, `DRAG_CAPTION_MAX_WIDTH_PX` on the
/// page.
pub const DRAG_CAPTION_ROOM_PX: f64 = 240.0;

/// How far from the element's left edge a caption on the element begins, a
/// plate's gap past the pointer's arrow, which lies over that corner:
/// `captionInset` in src/lib/dragCaption.ts, its three terms (ДП9).
pub const DRAG_CAPTION_ON_INSET_PX: f64 = DRAG_CURSOR_INSET_PX + 10.0 + DRAG_CAPTION_GAP_PX;

/// The outside window for one drag: its size, and where the cursor's tip stands
/// on its page. Neither changes while the element is dragged (ПК3): the window
/// moves with the pointer, the element moves on the page.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DragFrame {
    pub width: f64,
    pub height: f64,
    pub tip: ScreenPoint,
}

impl DragFrame {
    /// Room for an element `width` wide held by its point `grab`: `slack`
    /// behind the hand as it was lifted, in the hand, and at its largest with
    /// its corner at the pointer, on its way between them, with the stack's room, its caption and its shadow
    /// (SPEC_DRAG_ACTIONS.md, ДП14); the tallest screen down, so no element of
    /// any height is cut; and on every side of the pointer for the window the
    /// element grows into, wherever the edges of the screen put it.
    pub fn new(width: f64, grab: ScreenPoint, slack: ScreenPoint, tallest_screen: f64) -> DragFrame {
        let field = WINDOW_SHADOW_FIELD_PX.max(SHADOW_FIELD_PX * DRAG_GROWN_SCALE);
        let left = (grab.x + slack.x.max(0.0) + DRAG_STACK_SIDE_PX).max(DRAG_CAPTION_ROOM_PX).max(WINDOW_MIN_WIDTH);
        let up = (grab.y + slack.y.max(0.0) + DRAG_STACK_TOP_PX)
            .max(DRAG_CURSOR_INSET_PX + DRAG_STACK_TOP_PX * DRAG_GROWN_SCALE)
            .max(WINDOW_MIN_HEIGHT);
        let lifted = width - grab.x - slack.x.min(0.0) + DRAG_STACK_SIDE_PX;
        let grown = (width + DRAG_STACK_SIDE_PX) * DRAG_GROWN_SCALE - DRAG_CURSOR_INSET_PX;
        let caption = DRAG_CAPTION_ROOM_PX + DRAG_CAPTION_ON_INSET_PX - DRAG_CURSOR_INSET_PX;
        let right = lifted.max(grown).max(caption).max(WINDOW_MIN_WIDTH);
        let tip = ScreenPoint { x: (left + field).ceil(), y: (up + field).ceil() };
        DragFrame { width: tip.x + (right + field).ceil(), height: tip.y + (tallest_screen + field).ceil(), tip }
    }

    /// The window's top left on the screen for the cursor's tip at `cursor`.
    pub fn origin(&self, cursor: ScreenPoint) -> ScreenPoint {
        ScreenPoint { x: cursor.x - self.tip.x, y: cursor.y - self.tip.y }
    }

    pub fn at(&self, cursor: ScreenPoint) -> ScreenRect {
        let origin = self.origin(cursor);
        ScreenRect { x: origin.x, y: origin.y, width: self.width, height: self.height }
    }
}

/// Between the dragged element and its caption, `MENU_PLATE_GAP_PX` on the
/// page: a tooltip's distance off its button (ДП8).
pub const DRAG_CAPTION_GAP_PX: f64 = 4.0;

/// The room a caption waits for before it goes back to the place it left,
/// `FLOATING_LAYER_EDGE_PX` on the page: at the threshold it does not flicker
/// (ДП9).
pub const DRAG_CAPTION_RETURN_PX: f64 = 8.0;

/// What is dragged and its caption as the page drew them, in points: the front
/// element at its own size, the widest of the captions.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct DragViewSize {
    pub height: f64,
    pub caption_width: f64,
    pub caption_height: f64,
}

/// Where the caption stands down the dragged element (ДП8, ДП9).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum CaptionRow {
    /// Under it, as a tooltip under its button.
    #[default]
    Below,
    /// On it, at its top edge: no room under it.
    On,
    /// Over it: the pointer is at the very bottom of the screen.
    Above,
}

/// The caption's place by the dragged element.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
pub struct CaptionPlace {
    pub row: CaptionRow,
    /// Its right edge at the pointer instead of its left edge at the element's:
    /// no room on the right.
    pub beside: bool,
}

/// The caption's place for the cursor's tip at `cursor` on the screen `bound`,
/// from the place it stands in, `was` (ДП9). Counted for the element at its
/// largest and the widest caption, so neither another size nor another caption
/// moves it. The page counts the same way what it draws itself
/// (`dragCaptionPlace` in src/lib/dragCaption.ts), by the same table of cases.
pub fn caption_place(cursor: ScreenPoint, size: DragViewSize, bound: ScreenRect, was: CaptionPlace) -> CaptionPlace {
    let bottom = bound.y + bound.height;
    let right = bound.x + bound.width;
    let room = |returning: bool| if returning { DRAG_CAPTION_RETURN_PX } else { 0.0 };
    let below = cursor.y - DRAG_CURSOR_INSET_PX + size.height * DRAG_GROWN_SCALE + DRAG_CAPTION_GAP_PX + size.caption_height;
    let on = cursor.y - DRAG_CURSOR_INSET_PX + DRAG_CAPTION_GAP_PX + size.caption_height;
    let row = if below + room(was.row != CaptionRow::Below) <= bottom {
        CaptionRow::Below
    } else if on + room(was.row == CaptionRow::Above) <= bottom {
        CaptionRow::On
    } else {
        CaptionRow::Above
    };
    let inset = if row == CaptionRow::On { DRAG_CAPTION_ON_INSET_PX } else { 0.0 };
    let reach = cursor.x - DRAG_CURSOR_INSET_PX + inset + size.caption_width;
    CaptionPlace { row, beside: reach + room(was.beside) > right }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOUND: ScreenRect = ScreenRect { x: 0.0, y: 25.0, width: 1728.0, height: 1080.0 };

    fn panel(x: f64, width: f64) -> ScreenRect {
        ScreenRect { x, y: 80.0, width, height: 700.0 }
    }

    #[test]
    fn stands_beside_the_panel_on_its_side_eight_points_off() {
        // A narrow window at x 400: the sidebar over the feed, 350 wide.
        assert_eq!(preview_column_left(panel(400.0, 350.0), BOUND, PreviewSide::After), Some(758.0));
        // The open element's stacked panel: before it.
        assert_eq!(preview_column_left(panel(400.0, 350.0), BOUND, PreviewSide::Before), Some(152.0));
    }

    #[test]
    fn takes_the_other_side_at_the_screens_edge_and_none_when_neither_has_room() {
        // The window at the screen's right edge: no room after.
        let at_right = panel(1728.0 - 360.0, 350.0);
        assert_eq!(preview_column_left(at_right, BOUND, PreviewSide::After), Some(1368.0 - 8.0 - 240.0));
        // At the left edge: no room before.
        assert_eq!(preview_column_left(panel(10.0, 350.0), BOUND, PreviewSide::Before), Some(368.0));
        // Full screen: the panel spans the screen.
        assert_eq!(preview_column_left(panel(0.0, 1728.0), BOUND, PreviewSide::After), None);
    }

    #[test]
    fn touches_the_screens_edge_with_no_field_between() {
        // Exactly room for the window after the panel, up to the bound's edge.
        let exact = panel(1728.0 - 248.0 - 300.0, 300.0);
        assert_eq!(preview_column_left(exact, BOUND, PreviewSide::After), Some(1728.0 - 240.0));
        // Exactly room before, from the bound's left edge.
        assert_eq!(preview_column_left(panel(248.0, 300.0), BOUND, PreviewSide::Before), Some(0.0));
    }

    #[test]
    fn keeps_to_a_second_screen_left_of_the_main_one() {
        let second = ScreenRect { x: -1920.0, y: 0.0, width: 1920.0, height: 1055.0 };
        assert_eq!(preview_column_left(panel(-1900.0, 350.0), second, PreviewSide::Before), Some(-1900.0 + 358.0));
    }

    #[test]
    fn frames_a_column_down_the_whole_bound_with_the_shadows_field() {
        let frame = preview_frame(758.0, BOUND);
        assert_eq!(frame, ScreenRect { x: 736.0, y: 3.0, width: 284.0, height: 1124.0 });
        let area = preview_page_area(frame, BOUND);
        assert_eq!(area, PageArea { left: 22.0, top: 22.0, right: 262.0, bottom: 1102.0 });
        // The window fits the area across exactly: it does not move across.
        assert!((area.right - area.left - PREVIEW_WIDTH_PX).abs() < f64::EPSILON);
    }

    #[test]
    fn puts_a_screen_rectangle_on_the_page_of_its_frame() {
        let frame = preview_frame(758.0, BOUND);
        let trigger = ScreenRect { x: 420.0, y: 300.0, width: 300.0, height: 40.0 };
        assert_eq!(on_page(trigger, frame), ScreenRect { x: -316.0, y: 297.0, width: 300.0, height: 40.0 });
    }

    /// Both poses of an element, its stack, its shadow and its caption lie in the
    /// frame, whatever its size and wherever it is held; the frame hangs from
    /// the pointer the same way from the drag's first frame to its last.
    #[test]
    fn frames_the_dragged_element_as_it_was_lifted_and_at_its_largest() {
        // The stack's room holds its back layers turned about their centre.
        let turned: f64 = 300.0 * 0.9_f64.to_radians().sin();
        assert!(DRAG_STACK_SIDE_PX >= 6.0 + turned);
        assert!(DRAG_STACK_TOP_PX >= 16.0 + turned);
        let corner = ScreenPoint { x: DRAG_CURSOR_INSET_PX, y: DRAG_CURSOR_INSET_PX };
        for (width, grab, slack) in [
            (240.0, corner, (0.0, 0.0)),
            (147.0, ScreenPoint { x: 146.0, y: 207.0 }, (60.0, 80.0)),
            (147.0, ScreenPoint { x: 0.0, y: 0.0 }, (-300.0, -9.0)),
            (520.0, ScreenPoint { x: 519.0, y: 900.0 }, (8.0, 0.0)),
        ] {
            let frame = DragFrame::new(width, grab, ScreenPoint { x: slack.0, y: slack.1 }, 1117.0);
            let behind = ScreenPoint { x: grab.x + slack.0, y: grab.y + slack.1 };
            for (scale, held) in [(1.0, behind), (1.0, grab), (DRAG_GROWN_SCALE, corner)] {
                let [side, top, field] = [DRAG_STACK_SIDE_PX, DRAG_STACK_TOP_PX, SHADOW_FIELD_PX].map(|room| room * scale);
                assert!(frame.tip.x - held.x - side - field >= 0.0, "left of {width} at {scale}");
                assert!(frame.tip.y - held.y - top - field >= 0.0, "over {width} at {scale}");
                assert!(frame.tip.x - held.x + width * scale + side + field <= frame.width, "right of {width} at {scale}");
            }
            assert!(frame.tip.x >= DRAG_CAPTION_ROOM_PX + SHADOW_FIELD_PX);
            let on = DRAG_CAPTION_ON_INSET_PX - DRAG_CURSOR_INSET_PX;
            assert!(frame.width - frame.tip.x >= on + DRAG_CAPTION_ROOM_PX + SHADOW_FIELD_PX);
            assert!(frame.height - frame.tip.y >= 1117.0 + SHADOW_FIELD_PX);
            let cursor = ScreenPoint { x: 900.5, y: 500.0 };
            let placed = frame.at(cursor);
            assert_eq!((placed.x + frame.tip.x, placed.y + frame.tip.y), (cursor.x, cursor.y));
            assert_eq!((placed.width, placed.height), (frame.width, frame.height));
        }
    }

    /// The window an element grows into lies in the frame with its shadow,
    /// wherever on the screen the pointer let the element go (ДП14).
    #[test]
    fn frames_the_window_a_dropped_element_grows_into_at_every_edge_of_the_screen() {
        use crate::domain::windows::{frame_under_pointer, ScreenArea};
        let screen = ScreenArea { x: 0.0, y: 0.0, width: 1728.0, height: 1117.0, main: true };
        let grab = ScreenPoint { x: 40.0, y: 30.0 };
        let frame = DragFrame::new(147.0, grab, ScreenPoint { x: 0.0, y: 0.0 }, screen.height);
        for x in [0.0, 700.0, 1727.0] {
            for y in [0.0, 400.0, 1116.0] {
                let window = frame_under_pointer(x, y, &[screen]);
                let to = on_page(
                    ScreenRect { x: window.x, y: window.y, width: window.width, height: window.height },
                    frame.at(ScreenPoint { x, y }),
                );
                assert!(to.x >= 58.0 && to.y >= 58.0, "left or top at {x}, {y}");
                assert!(to.x + to.width + 58.0 <= frame.width, "right at {x}, {y}");
                assert!(to.y + to.height + 58.0 <= frame.height, "bottom at {x}, {y}");
            }
        }
    }

    /// One table for this rule and the page's (ДП14): the page's test reads the
    /// same file (src/lib/dragCaption.test.ts).
    #[test]
    fn stands_where_the_table_of_cases_says() {
        #[derive(Deserialize)]
        struct Case {
            name: String,
            cursor: ScreenPoint,
            size: DragViewSize,
            bound: ScreenRect,
            was: CaptionPlace,
            place: CaptionPlace,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../../src/lib/dragCaptionPlaces.json")).unwrap();
        assert!(cases.len() >= 12);
        for case in cases {
            assert_eq!(caption_place(case.cursor, case.size, case.bound, case.was), case.place, "{}", case.name);
        }
    }

    #[test]
    fn its_field_holds_the_preview_shadow() {
        // `shadow-lg`: 0 10px 15px -3px reaches 22 px below, 12 at the sides.
        let below: f64 = 10.0 + 15.0 - 3.0;
        assert!(SHADOW_FIELD_PX >= below);
    }
}
