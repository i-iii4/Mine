// The folder of elements moved (SPEC_ELEMENT_NAMING.md, ЭН7.4, step 6):
// every path of the space that started with `from` starts with `to` now.
// A tab moves by it its open element, its scroll anchor and its selection;
// the rows of the feed keep their ids, so no tile is drawn again.

import type { ElementFolderMovedPayload } from "@/types";

/** The event the backend sends the tabs of the space. */
export const ELEMENT_FOLDER_MOVED_EVENT = "element-folder-moved";

/** `slug` after the move: the same slug when it was not in the folder. */
export function followElementFolder(slug: string, move: ElementFolderMovedPayload): string {
  return slug.startsWith(move.from) ? `${move.to}${slug.slice(move.from.length)}` : slug;
}

/** The slugs of `slugs` after the move; the same set when none moved. */
export function followElementFolderSet(
  slugs: ReadonlySet<string>,
  move: ElementFolderMovedPayload,
): ReadonlySet<string> {
  let changed = false;
  const next = new Set<string>();
  for (const slug of slugs) {
    const moved = followElementFolder(slug, move);
    changed ||= moved !== slug;
    next.add(moved);
  }
  return changed ? next : slugs;
}
