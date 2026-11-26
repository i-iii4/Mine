// What the two-finger swipe asks the page (SPEC_NARROW_WINDOW.md, У17). The
// swipe is recognised natively (src-tauri/src/swipe_gesture.rs), where nothing is
// known of the page's nodes: when the fingers land, the native side evaluates
// the global below at the pointer. A gesture that begins over a node that
// scrolls sideways belongs to that node, and the sidebar does not move.

import { hiddenEdges } from "@/lib/edgeFade";

declare global {
  interface Window {
    /** The name is repeated in `SCROLLER_QUESTION` in swipe_gesture.rs;
     *  horizontalScroller.test.ts compares the two. */
    __MINE_HORIZONTAL_SCROLLER_AT__?: (x: number, y: number) => boolean;
  }
}

/** Whether the person can scroll `node` sideways: its content is wider than
 *  it, on either side of where it stands now, and `overflow-x` lets them. */
export function scrollsHorizontally(node: Element): boolean {
  const edges = hiddenEdges(node.scrollLeft, node.clientWidth, node.scrollWidth);
  if (!edges.left && !edges.right) return false;
  const { overflowX } = getComputedStyle(node);
  return overflowX === "auto" || overflowX === "scroll";
}

/** Whether the node at this point of the viewport, in CSS pixels, scrolls
 *  sideways or stands inside a node that does: WebKit hands the movement up
 *  to it. */
export function overHorizontalScroller(x: number, y: number): boolean {
  for (let node = document.elementFromPoint(x, y); node; node = node.parentElement) {
    if (scrollsHorizontally(node)) return true;
  }
  return false;
}

/** Let the native side ask this page. Once per page, before its first frame. */
export function answerSwipeQuestion(): void {
  window.__MINE_HORIZONTAL_SCROLLER_AT__ = overHorizontalScroller;
}
