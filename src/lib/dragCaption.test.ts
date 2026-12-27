import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CaptionPlace, DragViewSize, ScreenPoint, ScreenRect } from "@/types";
import { DRAG_CAPTION_MAX_WIDTH_PX, captionInset, dragCaptionPlace } from "./dragCaption";
import { captionAnchor, dragPose } from "./dragPose";
import { MENU_PLATE_GAP_PX } from "./floatingLayer";
import { CURSOR_TIP_INSET_PX } from "./pointDragOverlay";

interface Case {
  name: string;
  cursor: ScreenPoint;
  size: DragViewSize;
  bound: ScreenRect;
  was: CaptionPlace;
  place: CaptionPlace;
}
const CASES = JSON.parse(readFileSync("src/lib/dragCaptionPlaces.json", "utf8")) as Case[];

describe("where the caption stands (SPEC_DRAG_ACTIONS.md, ДП8, ДП9)", () => {
  it.each(CASES.map((one) => [one.name, one] as const))("%s", (_name, { cursor, size, bound, was, place }) => {
    expect(dragCaptionPlace(cursor, size, bound, was)).toEqual(place);
    // Drawn there by what is dragged at its largest, it is not cut.
    const grab = { x: 40, y: 30 };
    const { x, y } = captionAnchor(dragPose("open_in_new_window", grab), size.height, grab, place);
    const right = cursor.x - grab.x + x + (place.beside ? 0 : size.caption_width);
    const bottom = cursor.y - grab.y + y + (place.row === "above" ? 0 : size.caption_height);
    expect([right <= bound.x + bound.width, bottom <= bound.y + bound.height]).toEqual([true, true]);
  });

  it("is counted by the backend from the same table, in a frame with room for the widest caption", () => {
    const geometry = readFileSync("src-tauri/src/outside_window/geometry.rs", "utf8");
    expect(geometry).toContain("dragCaptionPlaces.json");
    const arrow = Number(/DRAG_CAPTION_ON_INSET_PX: f64 = DRAG_CURSOR_INSET_PX \+ ([\d.]+) \+ DRAG_CAPTION_GAP_PX;/.exec(geometry)?.[1]);
    expect(captionInset("on")).toBe(CURSOR_TIP_INSET_PX + arrow + MENU_PLATE_GAP_PX);
    expect(Number(/DRAG_CAPTION_ROOM_PX: f64 = ([\d.]+);/.exec(geometry)?.[1])).toBe(DRAG_CAPTION_MAX_WIDTH_PX);
  });
});
