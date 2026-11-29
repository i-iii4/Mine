import type { Modifier } from "@dnd-kit/core";

/// DragOverlay dressing for an element, media or text drag: the overlay snaps
/// to the cursor tip. The collection-row dressing is the opposite and lives in
/// `tagRowDragOverlay.ts`.

/** How far the cursor tip peeks past the overlay's top-left corner, past its
 *  rounded corner. */
const CURSOR_TIP_INSET_PX = 4;

/**
 * Pins the overlay so the cursor tip sits just outside its top-left corner.
 * The point comes from the event that began the drag: a pointer's has it, any
 * other leaves the overlay where dnd-kit put it.
 */
export const snapToCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!(activatorEvent instanceof PointerEvent) || !draggingNodeRect) return transform;
  return {
    ...transform,
    x: transform.x + (activatorEvent.clientX - draggingNodeRect.left) - CURSOR_TIP_INSET_PX,
    y: transform.y + (activatorEvent.clientY - draggingNodeRect.top) - CURSOR_TIP_INSET_PX,
  };
};

/// An element/media/text drag snaps the overlay to the cursor tip and drops with
/// no return flight — the payload lands in a collection, not back in the feed.
export const POINT_OVERLAY_MODIFIERS: Modifier[] = [snapToCursor];
