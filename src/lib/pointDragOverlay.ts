import type { Modifier } from "@dnd-kit/core";
import type { ScreenPoint } from "@/types";

/// DragOverlay dressing for an element, media or text drag: an element of the
/// feed is lifted off its place there, anything else snaps to the cursor tip.
/// The collection-row dressing is the opposite and lives in
/// `tagRowDragOverlay.ts`.

/** How far the cursor tip peeks past the overlay's top-left corner, past its
 *  rounded corner. */
export const CURSOR_TIP_INSET_PX = 4;

/** The pointer's last move on the page: dnd-kit begins a drag inside one and
 *  does not say where that was. */
let lastMove: PointerEvent | null = null;

/** The page's entry: hears every move before the drag library does. Returns the
 *  removal. */
export function followDragPointer(target: Window = window): () => void {
  const note = (event: PointerEvent) => {
    lastMove = event;
  };
  target.addEventListener("pointermove", note, true);
  return () => {
    target.removeEventListener("pointermove", note, true);
    lastMove = null;
  };
}

/** How far the pointer is from `press` now, whole px as dnd-kit moves the
 *  overlay: a drag begins that far from it. */
function pulledFrom(press: MouseEvent): ScreenPoint {
  if (lastMove === null || lastMove.timeStamp < press.timeStamp) return { x: 0, y: 0 };
  return { x: Math.round(lastMove.clientX - press.clientX), y: Math.round(lastMove.clientY - press.clientY) };
}

/** The drags dnd-kit has moved the overlay in, by the event that began them. */
const moved = new WeakSet<Event>();

/**
 * Keeps the overlay at the pointer from its first frame. dnd-kit tells the
 * overlay nothing of the pull that began the drag until the pointer's next
 * move, and then all of it at once: the drag began with a jerk as long as
 * the sensor's distance.
 */
export const fromFirstFrame: Modifier = ({ activatorEvent, transform }) => {
  if (!(activatorEvent instanceof PointerEvent)) return transform;
  if (transform.x !== 0 || transform.y !== 0) moved.add(activatorEvent);
  return moved.has(activatorEvent) ? transform : { ...transform, ...pulledFrom(activatorEvent) };
};

/** Where dnd-kit laid each drag's overlay, by the event that began the drag:
 *  the first rectangle of the dragged node, which the overlay keeps too. */
const overlayOrigins = new WeakMap<Event, { left: number; top: number }>();

/**
 * Pins the overlay so the cursor tip sits just outside its top-left corner.
 * The point comes from the event that began the drag: a pointer's has it, any
 * other leaves the overlay where dnd-kit put it. The overlay's own rectangle
 * (`draggingNodeRect`) is no origin: dnd-kit measures it once, in the overlay's
 * first frame, moved already when the pointer went on before that frame, and
 * the overlay would stand that far behind the pointer to the end of the drag.
 */
export const snapToCursor: Modifier = ({ activatorEvent, activeNodeRect, draggingNodeRect, transform }) => {
  if (!(activatorEvent instanceof PointerEvent) || !activeNodeRect) return transform;
  let origin = overlayOrigins.get(activatorEvent);
  if (origin === undefined) {
    origin = { left: activeNodeRect.left, top: activeNodeRect.top };
    overlayOrigins.set(activatorEvent, origin);
  }
  if (!draggingNodeRect) return transform;
  return {
    ...transform,
    x: transform.x + (activatorEvent.clientX - origin.left) - CURSOR_TIP_INSET_PX,
    y: transform.y + (activatorEvent.clientY - origin.top) - CURSOR_TIP_INSET_PX,
  };
};

/// An element/media/text drag snaps the overlay to the cursor tip and drops with
/// no return flight — the payload lands in a collection, not back in the feed.
export const POINT_OVERLAY_MODIFIERS: Modifier[] = [fromFirstFrame, snapToCursor];

/// An element of the feed is dragged as it stands there: dnd-kit lays the
/// overlay over it and moves it with the pointer, so it stays held by the point
/// it was taken by (SPEC_DRAG_ACTIONS.md, ДП1).
export const LIFTED_OVERLAY_MODIFIERS: Modifier[] = [fromFirstFrame];

/** How what is dragged was taken. */
export interface DragLift {
  width: number;
  /** The point of it the button went down on, from its top left corner. */
  grab: ScreenPoint;
  /** How far the pointer had gone from there as the drag began: it is drawn
   *  first where it stands in the feed, that far behind the hand. */
  slack: ScreenPoint;
  /** How far the feed had raised it under the pointer, 0 to 1
   *  (SPEC_ELEMENT_STATES.md, С8, С10.5). */
  raised: number;
}

/** Taken by its corner, for what is not drawn where the pointer took it: a
 *  sidebar thumbnail, a graph's node, a related note, a picture, a text. */
export const DRAG_LIFT_BY_CORNER: DragLift = {
  width: 240,
  grab: { x: CURSOR_TIP_INSET_PX, y: CURSOR_TIP_INSET_PX },
  slack: { x: 0, y: 0 },
  raised: 0,
};

/** How far the feed's element `node` is raised now: its row of collections and
 *  its buttons come up by one clock with all it moves (global.css, «The element
 *  lift»), so the opacity of either is the share of the way. */
function raisedNow(node: Element): number {
  const part = node.querySelector('[data-element-lift="tray"]') ?? node.querySelector("[data-element-hover-more-action]");
  return part === null ? 0 : Number(getComputedStyle(part).opacity);
}

/** How the press `event` took what it drags. */
export function dragLiftOf(event: Event | null): DragLift {
  const node = event instanceof MouseEvent && event.target instanceof Element
    ? event.target.closest("[data-element-slug]")
    : null;
  if (node === null) return DRAG_LIFT_BY_CORNER;
  const { left, top, width } = node.getBoundingClientRect();
  const { clientX, clientY } = event as MouseEvent;
  return {
    width,
    grab: { x: clientX - left, y: clientY - top },
    slack: pulledFrom(event as MouseEvent),
    raised: raisedNow(node),
  };
}
