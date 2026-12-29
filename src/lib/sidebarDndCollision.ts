import {
  closestCenter,
  pointerWithin,
  type CollisionDetection,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { isOpenCollectionDropId } from "./elementDrag";

function findDroppableContainer(
  args: Parameters<CollisionDetection>[0],
  id: UniqueIdentifier,
) {
  return args.droppableContainers.find((container) => (
    !container.disabled && String(container.id) === String(id)
  )) ?? null;
}

/** The sidebar's filter as a drop target: what is dropped on it founds an
 *  untitled collection (decision of 16.11.2026; SidebarSearchDropTarget.tsx). */
export const SIDEBAR_SEARCH_DROP_ID = "sidebar-search";

/** What of the sidebar takes a drop at a point: the target's id, and the row
 *  or the field itself. */
export function sidebarDropAt(
  pointerCoordinates: { x: number; y: number } | null,
): { id: string; node: HTMLElement } | null {
  if (!pointerCoordinates || typeof document.elementsFromPoint !== "function") {
    return null;
  }

  for (const node of document.elementsFromPoint(pointerCoordinates.x, pointerCoordinates.y)) {
    const field = node.closest<HTMLElement>("[data-sidebar-search-drop]");
    if (field) return { id: SIDEBAR_SEARCH_DROP_ID, node: field };
    const row = node.closest<HTMLElement>("[data-sidebar-row]");
    if (!row) continue;

    const rowKey = row.dataset.sidebarRowKey ?? null;
    if (rowKey?.startsWith("tag:")) {
      return { id: rowKey, node: row };
    }

    const dropTag = row.dataset.sidebarTextDropTag;
    if (dropTag) {
      return { id: `tag:${dropTag}`, node: row };
    }
  }

  return null;
}

export function sidebarDropIdFromPoint(pointerCoordinates: { x: number; y: number } | null): string | null {
  return sidebarDropAt(pointerCoordinates)?.id ?? null;
}

/** The key of the sidebar's row at (`x`, `y`), whether it takes a drop or not. */
export function sidebarRowKeyFromPoint({ x, y }: { x: number; y: number }): string | null {
  if (typeof document.elementsFromPoint !== "function") return null;
  for (const node of document.elementsFromPoint(x, y)) {
    const row = node.closest<HTMLElement>("[data-sidebar-row]");
    if (row) return row.dataset.sidebarRowKey ?? null;
  }
  return null;
}

/** Whether the sidebar's panel stands over the feed at (`x`, `y`): in a narrow
 *  window it hides the open collection, which then takes nothing there. The
 *  strip beside the panel shows the feed. */
export function sidebarPanelCovers({ x, y }: { x: number; y: number }): boolean {
  if (typeof document.elementsFromPoint !== "function") return false;
  const [top] = document.elementsFromPoint(x, y);
  return Boolean(top?.closest("[data-sidebar-overlay-panel]"));
}

export function isCollectionSortDrag(activeId: UniqueIdentifier): boolean {
  return String(activeId).startsWith("tag:");
}

/// Collision detection for the sidebar, split by what is being dragged.
///
/// Dropping something *onto* a collection and sorting collections are different
/// questions and cannot share an answer.
///
/// A drop asks "which row is under the cursor". The rows stand still, so the
/// live DOM is the honest source and `elementsFromPoint` reads it directly —
/// including rows the sortable list never registered.
///
/// A sort asks "between which rows am I". Answering that from the live DOM is a
/// feedback loop: the sortable strategy shifts the rows by transform in
/// response to the answer, the shifted rows change what sits under the cursor,
/// and the target oscillates every pointermove — the shaking this split fixes.
/// Sorting therefore runs on the rects dnd-kit measured at gesture start, and
/// only among the sortable rows, so a stray drop target outside the list cannot
/// blank the target and snap every row back.
///
/// Within that frozen grid the target is the slot under the *pointer*, not the
/// slot nearest the grabbed row's centre: the row hangs off the pointer by
/// wherever the user grabbed it, and `closestCenter` against that rectangle
/// puts the hole up to half a row away from the cursor. `closestCenter` remains
/// only as the fallback for when the pointer leaves the list — above, below or
/// beside it — where "nearest slot" is the honest answer.
export const sidebarPointerWithin: CollisionDetection = (args) => {
  if (isCollectionSortDrag(args.active.id)) {
    const sortableContainers = args.droppableContainers.filter((container) => (
      !container.disabled && isCollectionSortDrag(container.id)
    ));
    if (sortableContainers.length === 0) return [];
    const scoped = { ...args, droppableContainers: sortableContainers };
    const underPointer = pointerWithin(scoped);
    if (underPointer.length > 0) return underPointer;
    return closestCenter(scoped);
  }

  const sidebarDropId = sidebarDropIdFromPoint(args.pointerCoordinates);
  if (sidebarDropId) {
    const droppableContainer = findDroppableContainer(args, sidebarDropId);
    if (droppableContainer) {
      return [{
        id: droppableContainer.id,
        data: {
          droppableContainer,
          value: 0,
          source: "sidebar-pointer",
        },
      }];
    }
  }

  // The point above found no row and no field. Their boxes measured at the
  // press may still hold it: a row scrolled away, or one behind the panel's
  // bars. A drop there would not do what the row's highlight says
  // (SPEC_DRAG_ACTIONS.md, ДП11), so only other targets are left.
  if (typeof document.elementsFromPoint !== "function") return pointerWithin(args);
  const covered = args.pointerCoordinates !== null && sidebarPanelCovers(args.pointerCoordinates);
  return pointerWithin({
    ...args,
    droppableContainers: args.droppableContainers.filter(({ id }) => (
      !isCollectionSortDrag(id) && id !== SIDEBAR_SEARCH_DROP_ID && !(covered && isOpenCollectionDropId(id))
    )),
  });
};
