// Where the caption of what is dragged stands (SPEC_DRAG_ACTIONS.md, ДП8,
// ДП9), for what the page draws itself: the backend counts the same way what
// the outside window draws (`caption_place` in
// src-tauri/src/outside_window/geometry.rs), and one table of cases holds both
// (dragCaptionPlaces.json).

import type { CaptionPlace, DragViewSize, ScreenPoint, ScreenRect } from "@/types";
import { DRAG_GROWN_SCALE } from "./dragAction";
import { FLOATING_LAYER_EDGE_PX, MENU_PLATE_GAP_PX } from "./floatingLayer";
import { CURSOR_TIP_INSET_PX } from "./pointDragOverlay";

/** Under what is dragged, from its left edge. */
export const DRAG_CAPTION_REST: CaptionPlace = { row: "below", beside: false };

/** The widest a caption gets: the room the outside window keeps left of the
 *  pointer (`DRAG_CAPTION_ROOM_PX` in geometry.rs). */
export const DRAG_CAPTION_MAX_WIDTH_PX = 240;

/** How far the system's arrow reaches right of its tip: `NSCursor.arrow` of
 *  macOS 27, 9.5 px across and 16 px down with its white line. */
const CURSOR_ARROW_WIDTH_PX = 10;

/** How far from the element's left edge a caption on its `row` begins: from the
 *  edge itself, but on the element, where the pointer's arrow lies over that
 *  corner, a plate's gap past the arrow (`DRAG_CAPTION_ON_INSET_PX` in
 *  geometry.rs). */
export function captionInset(row: CaptionPlace["row"]): number {
  return row === "on" ? CURSOR_TIP_INSET_PX + CURSOR_ARROW_WIDTH_PX + MENU_PLATE_GAP_PX : 0;
}

/**
 * The caption's place for the cursor's tip at `cursor` inside `bound`, from
 * the place it stands in, `was`. Counted for the view at its largest and the
 * widest caption, so neither another size nor another caption moves it.
 */
export function dragCaptionPlace(cursor: ScreenPoint, size: DragViewSize, bound: ScreenRect, was: CaptionPlace): CaptionPlace {
  const bottom = bound.y + bound.height;
  const right = bound.x + bound.width;
  const room = (returning: boolean) => (returning ? FLOATING_LAYER_EDGE_PX : 0);
  const below = cursor.y - CURSOR_TIP_INSET_PX + size.height * DRAG_GROWN_SCALE + MENU_PLATE_GAP_PX + size.caption_height;
  const on = cursor.y - CURSOR_TIP_INSET_PX + MENU_PLATE_GAP_PX + size.caption_height;
  let row: CaptionPlace["row"] = "above";
  if (below + room(was.row !== "below") <= bottom) row = "below";
  else if (on + room(was.row === "above") <= bottom) row = "on";
  const reach = cursor.x - CURSOR_TIP_INSET_PX + captionInset(row) + size.caption_width;
  return { row, beside: reach + room(was.beside) > right };
}
