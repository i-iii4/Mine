import type { IndexedElement, LightElement } from "@/types";

export interface ElementDragData {
  type: "element";
  slug: string;
  /** The element itself. A source that shows only a thumbnail (a sidebar row's
   *  strip) leaves it out; the drag then takes the element from the feed or reads
   *  it by its slug (SPEC_FRONTEND.md, «Перетаскивание миниатюры»). */
  element?: LightElement;
  dragSlugs?: string[];
  dragElements?: LightElement[];
  clearSelectionOnDragStart?: () => void;
  /** The collection whose sidebar row the element was taken from. */
  sourceTag?: string;
}

/** Drag ids of sidebar strip thumbnails start with this: one element stands in
 *  the feed and in several strips, and each place drags under its own id. */
export const SIDEBAR_THUMBNAIL_DRAG_ID_PREFIX = "sidebar-thumbnail:";

export function isSidebarThumbnailDragId(activeId: string | number): boolean {
  return String(activeId).startsWith(SIDEBAR_THUMBNAIL_DRAG_ID_PREFIX);
}

/** Drop id of the open collection's feed or graph, the right part of the
 *  window (SPEC_FRONTEND.md, «Бросок миниатюры в открытую коллекцию»). */
const OPEN_COLLECTION_DROP_ID_PREFIX = "open-collection:";

export function openCollectionDropId(tag: string): string {
  return `${OPEN_COLLECTION_DROP_ID_PREFIX}${tag}`;
}

/** The collection a drop on the right part of the window names, or `null`
 *  when the drop went elsewhere. */
export function openCollectionDropTag(overId: string): string | null {
  return overId.startsWith(OPEN_COLLECTION_DROP_ID_PREFIX)
    ? overId.slice(OPEN_COLLECTION_DROP_ID_PREFIX.length)
    : null;
}

/**
 * Whether an element is dropped back on the collection whose row it was taken
 * from. It is already there, so the drop changes nothing.
 */
export function isDropOnSourceCollection(
  data: Partial<ElementDragData> | undefined,
  overId: string,
): boolean {
  return data?.type === "element"
    && data.sourceTag !== undefined
    && overId === `tag:${data.sourceTag}`;
}

/**
 * An element read in full, in the shape the feed draws: the full element names its
 * collections `tags` and carries no search match.
 */
export function lightElementFromIndexed(element: IndexedElement): LightElement {
  return { ...element, search_match: null, collections: element.tags };
}

export function uniqueDragSlugs(slugs: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const slug of slugs) {
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    result.push(slug);
  }
  return result;
}

export function uniqueDragElements(elements: readonly LightElement[]): LightElement[] {
  const seen = new Set<string>();
  const result: LightElement[] = [];
  for (const element of elements) {
    if (seen.has(element.slug)) continue;
    seen.add(element.slug);
    result.push(element);
  }
  return result;
}

export function resolveElementDragSlugs(
  activeId: string,
  data: Partial<ElementDragData> | undefined,
): string[] {
  if (data?.type === "element") {
    const dragSlugs = uniqueDragSlugs(data.dragSlugs ?? []);
    if (dragSlugs.length > 0) return dragSlugs;
    if (data.slug) return [data.slug];
  }
  return [activeId];
}

export function resolveElementDragElements(
  activeId: string,
  data: Partial<ElementDragData> | undefined,
  fallbackElements: readonly LightElement[],
): LightElement[] {
  const dragElements = uniqueDragElements(data?.type === "element" ? data.dragElements ?? [] : []);
  if (dragElements.length > 0) return dragElements;

  const dragSlugs = resolveElementDragSlugs(activeId, data);
  const elementsBySlug = new Map(fallbackElements.map((element) => [element.slug, element]));
  return dragSlugs
    .map((slug) => elementsBySlug.get(slug))
    .filter((element): element is LightElement => Boolean(element));
}
