// Element identity reconciliation for grid snapshots.
//
// A vault refresh (vault-changed, thumb:updated, element:added, …) re-fetches the
// feed and produces a brand-new array of brand-new element objects, even when the
// underlying content did not change. Feeding that straight into React state
// invalidates every downstream memo (generation key, word metrics, masonry
// layout) and forces a full recompute for a no-op refresh.
//
// `reconcileElements` diffs the incoming snapshot against the current state by
// element id and content: unchanged elements keep their previous object identity,
// and when nothing changed at all the previous array is returned unchanged so
// even the array identity is preserved. This turns a no-op refresh into a
// no-op render.

import type { LightElement, SearchMatch } from "@/types";

function searchMatchEqual(
  a: SearchMatch | null | undefined,
  b: SearchMatch | null | undefined,
): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.field === right.field &&
    left.kind === right.kind &&
    left.excerpt === right.excerpt &&
    left.score === right.score &&
    left.explanation === right.explanation &&
    left.ranges.length === right.ranges.length &&
    left.ranges.every((range, index) => {
      const other = right.ranges[index];
      return other !== undefined && range.start === other.start && range.end === other.end;
    })
  );
}

/**
 * Structural equality over every field the grid and element renderers read from a
 * `LightElement`. Two elements that compare equal are interchangeable for
 * rendering, so the previous object can be reused to preserve identity.
 */
export function lightElementContentEqual(a: LightElement, b: LightElement): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.slug === b.slug &&
    a.element_kind === b.element_kind &&
    a.title === b.title &&
    a.content_heading === b.content_heading &&
    a.display_title === b.display_title &&
    a.fallback_label === b.fallback_label &&
    a.url === b.url &&
    a.media_file === b.media_file &&
    (a.media_file_origin ?? null) === (b.media_file_origin ?? null) &&
    videoCoversEqual(a.video_covers, b.video_covers) &&
    a.thumbnail === b.thumbnail &&
    a.saved_at === b.saved_at &&
    a.width === b.width &&
    a.height === b.height &&
    a.author === b.author &&
    a.body === b.body &&
    a.preview_text === b.preview_text &&
    a.first_image === b.first_image &&
    a.media_urls === b.media_urls &&
    a.media_dimensions === b.media_dimensions &&
    a.preview_manifest === b.preview_manifest &&
    a.feed_playback === b.feed_playback &&
    (a.content_in_cloud ?? false) === (b.content_in_cloud ?? false) &&
    (a.preview_unreadable ?? false) === (b.preview_unreadable ?? false) &&
    stringListEqual(a.collections, b.collections) &&
    searchMatchEqual(a.search_match, b.search_match) &&
    pendingPartsEqual(a.pending_parts, b.pending_parts)
  );
}

/// The parts of the earlier form the open element draws (SPEC_OPEN_ELEMENT_UNIFIED.md,
/// ОЭ5): the conversion that writes them changes the element. A row without
/// the field has none.
function pendingPartsEqual(a: LightElement["pending_parts"], b: LightElement["pending_parts"]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((part, index) => {
    const other = right[index];
    return other !== undefined && part.at === other.at && part.kind === other.kind && part.value === other.value;
  });
}

/// The covers of the videos of an element's text: a cover saved, removed or
/// renamed changes the element. A row without the field has no covers.
function videoCoversEqual(a: LightElement["video_covers"], b: LightElement["video_covers"]): boolean {
  const left = Object.entries(a ?? {});
  const right = b ?? {};
  return left.length === Object.keys(right).length && left.every(([video, path]) => right[video] === path);
}

/// An element's collections, in order: connecting it to one changes the element.
function stringListEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * Reconcile a freshly fetched element list against the current one.
 *
 * - An element present in `prev` with the same id and equal content keeps its
 *   previous object identity.
 * - Elements that are new, edited, reordered, or removed produce a new array.
 * - When the reconciled result is element-for-element identical to `prev`
 *   (same references in the same order), `prev` is returned so the array
 *   identity is preserved and no re-render is triggered.
 */
export function reconcileElements(
  prev: LightElement[],
  next: LightElement[],
  heldSlugs?: ReadonlySet<string>,
): LightElement[] {
  if (prev.length === 0) return next;

  // An element is looked up by id only once one is not at the place it had: a
  // list read again in the same order, or with one row replaced, is matched
  // place by place.
  let prevById: Map<number, LightElement> | null = null;
  const previousOf = (element: LightElement, index: number): LightElement | undefined => {
    const samePlace = prev[index];
    if (samePlace !== undefined && samePlace.id === element.id) return samePlace;
    prevById ??= new Map(prev.map((held) => [held.id, held]));
    return prevById.get(element.id);
  };

  let changed = next.length !== prev.length;
  const result = next.map((element, index) => {
    const previous = previousOf(element, index);
    if (previous && lightElementContentEqual(previous, element)) {
      if (previous !== prev[index]) changed = true;
      return previous;
    }
    changed = true;
    return element;
  });

  const withHeld = heldSlugs?.size ? restoreHeldElements(prev, result, heldSlugs) : result;
  if (withHeld !== result) return withHeld;

  return changed ? result : prev;
}

/// Put back elements that dropped out of the snapshot while their menu is open.
///
/// Removing an element from the collection you are browsing makes it fail the
/// filter at once, and the list would close over the element the menu belongs to —
/// the menu would follow the element out from under the pointer mid-gesture. The
/// removal has already happened; only the reflow waits. Each held element returns
/// to the index it occupied before, so nothing shifts around it either.
function restoreHeldElements(
  prev: LightElement[],
  next: LightElement[],
  heldSlugs: ReadonlySet<string>,
): LightElement[] {
  const presentSlugs = new Set(next.map((element) => element.slug));
  const missing = prev
    .map((element, index) => ({ element, index }))
    .filter(({ element }) => heldSlugs.has(element.slug) && !presentSlugs.has(element.slug));
  if (missing.length === 0) return next;

  const restored = [...next];
  for (const { element, index } of missing) {
    restored.splice(Math.min(index, restored.length), 0, element);
  }
  return restored;
}
