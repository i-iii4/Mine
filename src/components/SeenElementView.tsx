// The view the open element is seen in, read where it is drawn.
//
// The open element goes between its window and the full page as one element
// all the way (SPEC_ELEMENT_PEEK.md, О17). On the way to the full page it is
// seen in its window until the window lies on the full page's place and gives
// way; back to the window it is seen as the full page until the window stands
// on that place. The top rows, the element's frame and its header show the
// view it is seen in. The handover lives in a store the page keeps and does
// not read: the frame it ends in renders those parts alone, not the page
// (PLAN.md, 51.128).

import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode, type RefCallback } from "react";
import type { ElementView } from "@/lib/elementView";
import { useStoreValue, type ValueStore } from "@/lib/valueStore";

/** The way under way between the window and the full page, if any. */
export type ElementHandover = "toFull" | "toWindow" | null;

/** The view the element is seen in: the view it is in, held over its way. */
export function seenElementViewOf(handover: ElementHandover, view: ElementView): ElementView {
  return handover === "toFull" ? "peek" : handover === "toWindow" ? "full" : view;
}

/** Draws `children` with the view the element is seen in; a change of the
 *  handover alone draws them again and nothing around them. */
export function SeenElementView({
  handover,
  view,
  children,
}: {
  handover: ValueStore<ElementHandover>;
  view: ElementView;
  children: (seen: ElementView) => ReactNode;
}) {
  return children(seenElementViewOf(useStoreValue(handover), view));
}

/** Ends at once every fade the key's mark gave its near-zero time in `root`.
 *  A transition starts at the time of the frame its change is drawn in, so
 *  even 0.01 ms draws its first frame with the value it leaves: the rows a
 *  key changed would stand a frame in both states. Ended here, before that
 *  frame is drawn, they stand in the new state only, and their end events go
 *  out as ever (SPEC_MOTION_LEVELS.md, Р1). */
function landAtOnce(root: HTMLElement) {
  if (typeof root.getAnimations !== "function") return;
  for (const animation of root.getAnimations({ subtree: true })) {
    const timing = animation.effect?.getComputedTiming();
    if (timing && typeof timing.endTime === "number" && timing.endTime <= 1) animation.finish();
  }
}

/** The top rows: the view the element is seen in, and whether a key changed
 *  them, so that they land at once (SPEC_MOTION_LEVELS.md, УД4, В1): in the
 *  frame of the change, with nothing of their state before it. The key's mark
 *  leaves a frame after the rows stood in their new state: they changed with
 *  it on, and nothing moves as it goes. */
export function TopRowsSeen({
  handover,
  byKey,
  view,
  entered,
  element,
  paneRef,
  children,
}: {
  handover: ValueStore<ElementHandover>;
  byKey: ValueStore<boolean>;
  view: ElementView;
  /** The rows' state for the open element has been drawn. */
  entered: boolean;
  /** The element the rows stand for, open or closing. */
  element: unknown;
  /** The page's own ref to the row's pane. */
  paneRef: RefCallback<HTMLElement>;
  children: (seen: ElementView, byKey: boolean, paneRef: RefCallback<HTMLElement>) => ReactNode;
}) {
  const seen = seenElementViewOf(useStoreValue(handover), view);
  const rowsByKey = useStoreValue(byKey);
  const pane = useRef<HTMLElement | null>(null);
  const setPane = useCallback<RefCallback<HTMLElement>>((node) => {
    pane.current = node;
    // The page's ref answers with its own cleanup (React 19).
    const cleanup = paneRef(node);
    return () => {
      pane.current = null;
      if (typeof cleanup === "function") cleanup();
      else paneRef(null);
    };
  }, [paneRef]);
  // The element's window gives way to the full page and the row shows the
  // element in the same frame (SPEC_ELEMENT_PEEK.md, О17, п. 2): the place's
  // name and the view switch leave it in that frame, not a frame later.
  useLayoutEffect(() => {
    if (rowsByKey && pane.current) landAtOnce(pane.current);
  }, [element, entered, rowsByKey, seen]);
  useEffect(() => {
    if (!rowsByKey) return;
    let second: number | null = null;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => byKey.set(false));
    });
    return () => {
      window.cancelAnimationFrame(first);
      if (second !== null) window.cancelAnimationFrame(second);
    };
  }, [byKey, entered, element, rowsByKey]);
  return children(seen, rowsByKey, setPane);
}
