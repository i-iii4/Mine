// The partial path of the feed's update (SPEC_FRONTEND.md, «Обновление
// ленты»): the page read only the elements it knows changed, and puts the answer
// into its list. The backend owns order and membership; the page places each
// answered row after the element the answer names and computes neither.

import type { FeedPatchRow, LightElement } from "@/types";

/** Where the page's list ends, for a partial read of the elements `named`:
 *  `null` when the list holds the whole feed, otherwise the last element of the
 *  list that is not named. `undefined` when the feed has more and every element
 *  of the list is named: the range cannot be told, and the page reads the
 *  feed in full. */
export function feedPatchEnd(
  list: readonly LightElement[],
  named: ReadonlySet<number>,
  hasMore: boolean,
): number | null | undefined {
  if (!hasMore) return null;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const element = list[index]!;
    if (!named.has(element.id)) return element.id;
  }
  return undefined;
}

/** The list after a partial read: the elements `named` leave it, and each
 *  answered row stands after the element its `after` names (before every kept
 *  element when it names none). Rows come in feed order, so rows that share an
 *  element keep their order.
 *
 *  `null` when a row names an element the list does not hold: the list was not
 *  the feed's beginning the answer was read for, and the page reads the feed
 *  in full. */
export function applyFeedPatch(
  list: readonly LightElement[],
  named: ReadonlySet<number>,
  rows: readonly FeedPatchRow[],
): LightElement[] | null {
  const rowsAfter = new Map<number | null, LightElement[]>();
  for (const row of rows) {
    const standing = rowsAfter.get(row.after);
    if (standing) standing.push(row.element);
    else rowsAfter.set(row.after, [row.element]);
  }
  const first = rowsAfter.get(null) ?? [];
  const next: LightElement[] = [...first];
  let placed = first.length;
  for (const element of list) {
    if (named.has(element.id)) continue;
    next.push(element);
    const standing = rowsAfter.get(element.id);
    if (standing === undefined) continue;
    for (const element of standing) next.push(element);
    placed += standing.length;
  }
  return placed === rows.length ? next : null;
}
