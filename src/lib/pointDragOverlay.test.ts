import type { ClientRect } from "@dnd-kit/core";
import { describe, expect, it } from "vitest";
import { snapToCursor } from "./pointDragOverlay";

// An element, media or text drag pins its overlay to the cursor tip (PLAN
// 9.4.4): the point is read from a pointer's event and from nothing else.

type ModifierArgs = Parameters<typeof snapToCursor>[0];

const RECT: ClientRect = { top: 100, left: 200, width: 120, height: 80, right: 320, bottom: 180 };
const TRANSFORM = { x: 10, y: 20, scaleX: 1, scaleY: 1 };

function args(activatorEvent: Event | null, draggingNodeRect: ClientRect | null = RECT): ModifierArgs {
  return {
    activatorEvent,
    draggingNodeRect,
    transform: TRANSFORM,
    active: null,
    activeNodeRect: null,
    containerNodeRect: null,
    over: null,
    overlayNodeRect: null,
    scrollableAncestors: [],
    scrollableAncestorRects: [],
    windowRect: null,
  };
}

describe("snapToCursor", () => {
  it("puts the overlay's corner 4 px up and left of the pointer that began the drag", () => {
    const pointer = new PointerEvent("pointerdown", { clientX: 230, clientY: 140 });
    expect(snapToCursor(args(pointer))).toEqual({ ...TRANSFORM, x: 10 + 30 - 4, y: 20 + 40 - 4 });
  });

  it("leaves the overlay where it is for a drag begun by a key, or with no rectangle yet", () => {
    expect(snapToCursor(args(new KeyboardEvent("keydown", { key: " " })))).toBe(TRANSFORM);
    expect(snapToCursor(args(null))).toBe(TRANSFORM);
    expect(snapToCursor(args(new PointerEvent("pointerdown", { clientX: 1, clientY: 1 }), null))).toBe(TRANSFORM);
  });
});
