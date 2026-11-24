import type { TagCount } from "@/types";

/** One move of a collection as `move_collection` takes it
 *  (SPEC_COLLECTION_ORDER.md, КП9): `tag` goes right under `after`, or first
 *  when `after` is null. */
export interface CollectionMove {
  tag: string;
  after: string | null;
}

/** What a drag or a step of ⌘⇧↑↓ makes of `order`, the collections top to
 *  bottom: `tag` takes the place of `overTag`, the rows between move one
 *  place toward where it was. `move.after` is the row above `tag` in that new
 *  order, so the backend, applying the moves in turn, ends where the sidebar
 *  shows. Null when either name is not in `order` or they are the same: the
 *  gesture moves nothing. */
export function collectionMove(
  order: readonly string[],
  tag: string,
  overTag: string,
): { order: string[]; move: CollectionMove } | null {
  const from = order.indexOf(tag);
  const to = order.indexOf(overTag);
  if (from === -1 || to === -1 || from === to) return null;
  const next = order.filter((name) => name !== tag);
  next.splice(to, 0, tag);
  return { order: next, move: { tag, after: next[to - 1] ?? null } };
}

/** `queue` with `move` added at its end. A move of the same collection as the
 *  last one waiting takes its place: its `after` comes from the order that
 *  already shows the one before, so writing only the latter ends in the same
 *  order, and a held key writes once. A move of another collection is kept:
 *  each changes the order in its own way. */
export function enqueueCollectionMove(
  queue: readonly CollectionMove[],
  move: CollectionMove,
): CollectionMove[] {
  const last = queue[queue.length - 1];
  return last?.tag === move.tag ? [...queue.slice(0, -1), move] : [...queue, move];
}

/// The collection a row takes the place of on one step of ⌘⇧↑↓ (SPEC_KEYBOARD.md,
/// М11). Null when it does not move: Everything's row is not a collection, the ends of
/// the list do not wrap, and where the order is not the manual one (`manualOrder`
/// false) a step has no meaning.
export function keyboardMoveTarget(
  rowKey: string,
  direction: 1 | -1,
  order: readonly TagCount[],
  manualOrder: boolean,
): string | null {
  if (!manualOrder || !rowKey.startsWith("tag:")) return null;
  const tag = rowKey.slice(4);
  const index = order.findIndex((entry) => entry.tag === tag);
  if (index === -1) return null;
  return order[index + direction]?.tag ?? null;
}

/// Applies the collection order a drop just produced on top of the order the
/// vault currently reports.
///
/// The optimistic order exists only between the drop and the reload that
/// confirms it, so it may be missing tags that appeared in the meantime; those
/// keep their relative position at the end rather than being dropped or moved
/// to an arbitrary slot.
export function applyPendingTagOrder(
  tags: readonly TagCount[],
  pendingOrder: readonly string[] | null,
): TagCount[] {
  if (!pendingOrder || pendingOrder.length === 0) return [...tags];

  const rank = new Map(pendingOrder.map((tag, index) => [tag, index]));
  return [...tags].sort((a, b) => {
    const aRank = rank.get(a.tag);
    const bRank = rank.get(b.tag);
    if (aRank === undefined) return bRank === undefined ? 0 : 1;
    if (bRank === undefined) return -1;
    return aRank - bRank;
  });
}
