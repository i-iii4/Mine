import type { ClientRect } from "@dnd-kit/core";
import { describe, expect, it } from "vitest";
import { snapToCursor } from "./pointDragOverlay";

// An element, media or text drag pins its overlay to the cursor tip (PLAN
// 9.4.4): the point is read from a pointer's event and from nothing else.

type ModifierArgs = Parameters<typeof snapToCursor>[0];

const RECT: ClientRect = { top: 100, left: 200, width: 120, height: 80, right: 320, bottom: 180 };
const TRANSFORM = { x: 10, y: 20, scaleX: 1, scaleY: 1 };

function args(
  activatorEvent: Event | null,
  draggingNodeRect: ClientRect | null = RECT,
  activeNodeRect: ClientRect | null = RECT,
): ModifierArgs {
  return {
    activatorEvent,
    draggingNodeRect,
    transform: TRANSFORM,
    active: null,
    activeNodeRect,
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

  it("keeps it there when the pointer went on before the overlay was measured, or the dragged node moved since", () => {
    const pointer = new PointerEvent("pointerdown", { clientX: 230, clientY: 140 });
    const there = { ...TRANSFORM, x: 10 + 30 - 4, y: 20 + 40 - 4 };
    const measuredLate = { ...RECT, left: 212, right: 332 };
    expect(snapToCursor(args(pointer, measuredLate))).toEqual(there);
    const scrolled = { ...RECT, top: 40, bottom: 120 };
    expect(snapToCursor(args(pointer, measuredLate, scrolled))).toEqual(there);
  });

  it("leaves the overlay where it is for a drag begun by a key, or with no rectangle yet", () => {
    expect(snapToCursor(args(new KeyboardEvent("keydown", { key: " " })))).toBe(TRANSFORM);
    expect(snapToCursor(args(null))).toBe(TRANSFORM);
    expect(snapToCursor(args(new PointerEvent("pointerdown", { clientX: 1, clientY: 1 }), null))).toBe(TRANSFORM);
  });
});
