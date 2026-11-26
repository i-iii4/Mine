// Geometry and timing of the tab bar (SPEC_TABS.md, «Константы»).
//
// The Rust side owns the values it needs itself: TAB_BAR_HEIGHT_PX,
// TAB_MIN_WIDTH_PX, TAB_MAX_WIDTH_PX and TAB_DETACH_THRESHOLD_PX live in
// src-tauri/src/domain/windows.rs, which lays out the bar's webview and
// follows a torn tab. They are not exported to TypeScript, so they are
// restated here once and constants.test.ts reads the Rust source to keep the
// two equal.

/** A tab's label and the element gap's title: one line of the chrome's mono
 *  text that dissolves at its right edge (В46; `FadeText`). */
export const TAB_LABEL_CLASS = "flex-1 font-mono text-sm leading-none";

/** What a tab's close button, shown on hover, takes from the label's end:
 *  `--fade-text-room` in tabbar.css (В46). A label that fits its tab but
 *  runs into this room dissolves there, as a label that does not fit. */
export const TAB_CLOSE_ROOM_PX = 30;

/** Height of the bar page: a chrome row and its 1 px bottom separator, the
 *  step of a sidebar table row (domain/windows.rs `TAB_BAR_HEIGHT_PX`, В44,
 *  В83). */
export const TAB_BAR_HEIGHT_PX = 40;

/** The traffic lights' room at the bar's left end (В83): AppKit centres them
 *  in the compact title bar, 40 pt tall, and the reserve covers them and the
 *  gap after them. */
export const TRAFFIC_LIGHT_RESERVE_PX = 84.5;

/** Narrowest a tab gets before the strip scrolls (domain/windows.rs `TAB_MIN_WIDTH_PX`, В48). */
export const TAB_MIN_WIDTH_PX = 72;

/** Widest a tab gets (domain/windows.rs `TAB_MAX_WIDTH_PX`, В48). */
export const TAB_MAX_WIDTH_PX = 200;

/** How far below the bar the pointer goes before a dragged tab tears off
 *  (domain/windows.rs `TAB_DETACH_THRESHOLD_PX`, В61). */
export const TAB_DETACH_THRESHOLD_PX = 24;

/** Width of the line that marks where a tab from another window would land (В63). */
export const DROP_MARKER_WIDTH_PX = 2;

/** Pointer travel that turns a press into a drag: the chrome's threshold
 *  gesture (`DEFAULT_CHROME_DRAG_THRESHOLD_PX` in usePressDragGesture.ts, В60). */
export const CHROME_DRAG_THRESHOLD_PX = 4;

/** Elements dropped on the bar that open this many tabs or more ask first
 *  (В86): Firefox asks at the same count before opening tabs together
 *  (`browser.tabs.maxOpenBeforeWarn`, 15), and a 1440 px window holds about
 *  16 tabs of `TAB_MIN_WIDTH_PX` before the strip scrolls. */
export const CONFIRM_ELEMENT_TABS_FROM = 15;
