// Elements dragged in another window of Mine over this page
// (SPEC_OUTSIDE_WINDOW.md, ПК4, ПК8): the backend says where the pointer is on
// this page, and this page finds what of it is there. The events are the
// backend's (src-tauri/src/tabs/drag.rs).

import { NO_DRAG_TARGET, type DragTarget } from "./dragAction";
import { SIDEBAR_SEARCH_DROP_ID, sidebarDropAt, sidebarDropIdFromPoint, sidebarPanelCovers } from "./sidebarDndCollision";
import type { DragAction, ScreenPoint, ScreenRect } from "@/types";

/** Dragged elements are over this page, or left it (`ElementDragOver`). */
export const ELEMENT_DRAG_OVER_EVENT = "element-drag-over";
/** Dragged elements were let go over this page (`ElementDragDrop`). */
export const ELEMENT_DRAG_DROP_EVENT = "element-drag-drop";
/** This window's bar takes elements once `Open N tabs?` is answered (`ElementTabsConfirm`). */
export const ELEMENT_TABS_CONFIRM_EVENT = "element-tabs-confirm";

/** The open collection whose feed or graph is at (`x`, `y`) on this page,
 *  or `null`: the drop target of its right part (`data-open-collection-drop`,
 *  App.tsx), which stands only while a collection is open and no element covers
 *  it. The target lets the pointer through, so it is found by its box, not by
 *  `elementsFromPoint`; a narrow window's sidebar panel over it hides it. */
function openCollectionAt(x: number, y: number): string | null {
  const target = document.querySelector<HTMLElement>("[data-open-collection-drop]");
  if (!target || sidebarPanelCovers({ x, y })) return null;
  const box = target.getBoundingClientRect();
  const inside = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  return inside ? target.dataset.openCollectionDrop ?? null : null;
}

/** What of this page takes elements at (`x`, `y`): a row of collections or the
 *  sidebar's field, found as the drag of this page finds them
 *  (`sidebarDropIdFromPoint`), then, with `feed`, the open collection's feed or
 *  graph (SPEC_DRAG_ACTIONS.md, ДП12). One rule for this page's own drag and
 *  for elements dragged in another window. */
export function dropTargetAt(x: number, y: number, { feed }: { feed: boolean }): DragTarget {
  const id = sidebarDropIdFromPoint({ x, y });
  if (id === SIDEBAR_SEARCH_DROP_ID) return { kind: "new_collection" };
  if (id !== null) return { kind: "collection", tag: id.slice("tag:".length), at: "row" };
  const open = feed ? openCollectionAt(x, y) : null;
  return open === null ? NO_DRAG_TARGET : { kind: "collection", tag: open, at: "feed" };
}

/** What a drop on this page would do now, and the place of the page what is
 *  dropped then goes into, as the backend hears it (ДП12, ДП25). */
export interface DropWord {
  action: DragAction | null;
  into: ScreenRect | null;
}

export function sameDropWord(a: DropWord, b: DropWord): boolean {
  if (a.action !== b.action) return false;
  if (a.into === null || b.into === null) return a.into === b.into;
  return a.into.x === b.into.x && a.into.y === b.into.y && a.into.width === b.into.width && a.into.height === b.into.height;
}

/** The place on this page into which what does `action` at `point` goes once
 *  it is let go: the row or the sidebar's field under it. `null`: there is
 *  none, or the drop changes nothing (SPEC_DRAG_ACTIONS.md, ДП23, ДП25). */
export function dropPlaceAt(point: ScreenPoint, action: DragAction | null): ScreenRect | null {
  if (action === null || action === "connected") return null;
  const found = sidebarDropAt(point);
  // The field takes nothing but a new collection: elements of another space
  // are copied past it (ПК9).
  if (found === null || (found.id === SIDEBAR_SEARCH_DROP_ID) !== (action === "new_collection")) return null;
  const { x, y, width, height } = found.node.getBoundingClientRect();
  return { x, y, width, height };
}
