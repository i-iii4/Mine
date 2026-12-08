import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";
import { ALL_FEED_TEXT_PARTS, type FeedShow, type FeedTextParts } from "@/lib/feedDisplay";
import { FEED_COLUMN_MIN_WIDTH_PX, computeElementHeight } from "@/lib/elementHeight";
import { elementHasExactDeterministicHeight } from "@/lib/gridLayoutReadiness";
import {
  computeMasonryLayout,
  getMasonryColumnWidth,
  type MasonryContinuation,
  type MasonryLayout,
  type MasonryPosition,
} from "@/lib/masonryLayout";

// The feed's layout from its elements, and the columns it remembers
// (SPEC_GRID_LAYOUT_READINESS.md, «Колонка элемента»; SPEC_GRID.md, «Кэш при
// элементе и продолжение раскладки»).

/** The last layout shown, and the view it belongs to. */
export interface ColumnMemory {
  /** The route these elements are from. Null while a new route's list is on its
   *  way and the feed still holds the previous route's elements: their columns
   *  are no memory of the new route (SPEC_GRID.md, «Форма ленты»). */
  routeKey: string | null;
  parentWidth: number;
  layoutGap: number;
  show: FeedShow;
  /** The parts of the text the heights were computed with (Д32). */
  parts: FeedTextParts;
  /** The elements in the order they were laid out, and where each stood. */
  elements: readonly LightElement[];
  layout: MasonryLayout;
  /** The word widths the layout's heights were computed with. */
  wordWidths: ReadonlyMap<number, WordWidths>;
  /** Every height was exact. Columns of a layout made on the worst-case
   *  text heights that stand in while fonts load are not kept: the first
   *  exact layout balances the columns anew. */
  exact: boolean;
}

/** The columns a remembered layout gives the elements of a list. */
export interface RememberedColumns {
  /** Where the element at `index` of the list stood; undefined for an element the
   *  layout did not hold. */
  positionOf: (index: number) => MasonryPosition | undefined;
  /** The column the element at `index` of the list stood in; undefined for a
   *  element the layout did not hold. */
  columnOf: (index: number) => number | undefined;
  memory: ColumnMemory;
  /** How many leading elements of the list are the elements at the same places of
   *  the remembered list. */
  aligned: number;
}

/** Where each element of a memory stood, by slug; made when first asked for. */
const placesBySlug = new WeakMap<ColumnMemory, Map<string, number>>();

function placesOf(memory: ColumnMemory): Map<string, number> {
  let places = placesBySlug.get(memory);
  if (places === undefined) {
    places = new Map();
    const count = Math.min(memory.elements.length, memory.layout.positions.length);
    for (let index = 0; index < count; index += 1) {
      places.set(memory.elements[index]!.slug, index);
    }
    placesBySlug.set(memory, places);
  }
  return places;
}

/**
 * Where the element `slug` stood in the remembered layout; undefined when the
 * layout did not hold it. `index` is where the element stands in the list now:
 * an element that kept its place is found there without the search by slug.
 */
export function rememberedPosition(
  memory: ColumnMemory,
  slug: string,
  index: number,
): MasonryPosition | undefined {
  const positions = memory.layout.positions;
  if (memory.elements[index]?.slug === slug) return positions[index];
  const place = placesOf(memory).get(slug);
  return place === undefined ? undefined : positions[place];
}

/**
 * Where each element stood on the last layout, when the view is the same one:
 * the same route, width and presentation, and the elements that remain in the
 * order they had (SPEC_GRID_LAYOUT_READINESS.md, К1, К2). Null when the view
 * changed: the feed is then laid out anew.
 */
export function rememberedColumns(
  memory: ColumnMemory | null,
  elements: readonly LightElement[],
  routeKey: string,
  parentWidth: number,
  show: FeedShow,
  parts: FeedTextParts = ALL_FEED_TEXT_PARTS,
): RememberedColumns | null {
  if (
    memory === null
    || !memory.exact
    || memory.routeKey !== routeKey
    || Math.abs(memory.parentWidth - parentWidth) > 0.5
    || memory.show !== show
    || memory.parts !== parts
  ) {
    return null;
  }
  const held = memory.elements;
  const positions = memory.layout.positions;
  const shared = Math.min(held.length, elements.length);
  let aligned = 0;
  while (
    aligned < shared
    && (held[aligned] === elements[aligned] || held[aligned]!.slug === elements[aligned]!.slug)
  ) {
    aligned += 1;
  }
  if (aligned === held.length) {
    // Every remembered element stands where it stood: the list grew at its end
    // or changed elements in place.
    const positionOf = (index: number) => (index < aligned ? positions[index] : undefined);
    return { positionOf, columnOf: (index) => positionOf(index)?.column, memory, aligned };
  }

  const places = placesOf(memory);
  const present = new Set(elements.map((element) => element.slug));
  const kept = held.filter((element) => present.has(element.slug));
  let next = 0;
  for (const element of elements) {
    if (!places.has(element.slug)) continue;
    if (kept[next]?.slug !== element.slug) return null;
    next += 1;
  }
  const positionOf = (index: number) => {
    const slug = elements[index]?.slug;
    const place = slug === undefined ? undefined : places.get(slug);
    return place === undefined ? undefined : positions[place];
  };
  return { positionOf, columnOf: (index) => positionOf(index)?.column, memory, aligned };
}

/** The rows a memory holds, by id; made when first asked for. */
const heldIds = new WeakMap<ColumnMemory, Set<number>>();

/**
 * Whether an element the remembered layout did not hold stands in the list
 * before one it held: elements arrived at the head of the feed or inside it,
 * not at its end (SPEC_GRID_LAYOUT_READINESS.md, К6). Rows are told by id, so
 * a renamed element is not a new one.
 */
export function arrivedBeforeHeld(memory: ColumnMemory, elements: readonly LightElement[]): boolean {
  let ids = heldIds.get(memory);
  if (ids === undefined) {
    ids = new Set(memory.elements.map((element) => element.id));
    heldIds.set(memory, ids);
  }
  let heldAfter = false;
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    if (ids.has(elements[index]!.id)) heldAfter = true;
    else if (heldAfter) return true;
  }
  return false;
}

/**
 * Where the element at `index` of `elements` stood in the layout `memory` holds;
 * undefined when the layout did not hold it. `columns` are the columns
 * remembered for `elements`: taken from this very memory, they already know
 * where each element of the list stood.
 */
export function rememberedPositionAt(
  memory: ColumnMemory,
  columns: RememberedColumns | null,
  elements: readonly LightElement[],
  index: number,
): MasonryPosition | undefined {
  if (columns !== null && columns.memory === memory) return columns.positionOf(index);
  const slug = elements[index]?.slug;
  return slug === undefined ? undefined : rememberedPosition(memory, slug, index);
}

/**
 * Whether every element the memory holds stands in the column it stood in: a
 * element that changed its column means the feed was laid out anew in spite of
 * the memory (SPEC_GRID.md, «Форма ленты»).
 */
export function columnsKept(
  memory: ColumnMemory,
  columns: RememberedColumns | null,
  elements: readonly LightElement[],
  layout: MasonryLayout,
): boolean {
  return layout.positions.every((position, index) => {
    const was = rememberedPositionAt(memory, columns, elements, index)?.column;
    return was === undefined || was === position.column;
  });
}

/**
 * Whether every element has an exact deterministic height
 * (`generationHasExactDeterministicHeights`), asked from the end of the list:
 * the elements without one are the newest, a page that has just arrived, so a
 * feed with one is told at once, without reading the elements before them.
 */
export function everyHeightIsExact(
  elements: readonly LightElement[],
  wordWidths: ReadonlyMap<number, unknown>,
  show: FeedShow,
  parts: FeedTextParts = ALL_FEED_TEXT_PARTS,
): boolean {
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    if (!elementHasExactDeterministicHeight(elements[index]!, wordWidths, show, parts)) return false;
  }
  return true;
}

/**
 * The feed's layout: every element's height, then its place. With remembered
 * columns of the same width and gap, the elements that stand at the head of the
 * remembered list with the heights they had are taken from that layout, and
 * the layout goes on from the first element that differs: the memory names for
 * each of them the column it stands in there, so it would come out where it
 * stands. `last` is the layout on screen: an element that comes out where it
 * stands in it keeps its position object.
 */
export function layFeedOut({
  elements,
  parentWidth,
  layoutGap,
  show,
  parts = ALL_FEED_TEXT_PARTS,
  wordWidths,
  columns,
  last,
}: {
  elements: readonly LightElement[];
  parentWidth: number;
  layoutGap: number;
  show: FeedShow;
  /** The parts of the text the feed shows (Д32); all of them by default. */
  parts?: FeedTextParts;
  wordWidths: ReadonlyMap<number, WordWidths>;
  columns: RememberedColumns | null;
  last: MasonryLayout | null;
}): MasonryLayout {
  const columnWidth = getMasonryColumnWidth(parentWidth, FEED_COLUMN_MIN_WIDTH_PX, layoutGap);
  // The remembered layout is of the same columns: the same width and gap
  // (the presentation is the same wherever columns are remembered).
  const sameColumns = columns !== null
    && columns.memory.parentWidth === parentWidth
    && columns.memory.layoutGap === layoutGap;
  // With the same word widths too, an element that is the same row at the same
  // place has the height it has in that layout: nothing is asked of it.
  const held = sameColumns && columns.memory.wordWidths === wordWidths ? columns.memory : null;
  const heldCount = held === null ? 0 : Math.min(held.elements.length, held.layout.positions.length);
  const heights = new Array<number>(elements.length);
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index]!;
    heights[index] = held !== null && index < heldCount && held.elements[index] === element
      ? held.layout.positions[index]!.height
      : computeElementHeight(element, columnWidth, wordWidths.get(element.id) ?? null, show, parts);
  }

  let continued: MasonryContinuation | undefined = last === null ? undefined : { layout: last, keep: 0 };
  if (columns !== null && sameColumns) {
    const remembered = columns.memory.layout;
    const limit = Math.min(columns.aligned, remembered.positions.length);
    let keep = 0;
    while (
      keep < limit
      && remembered.positions[keep]!.height === Math.max(1, heights[keep]!)
      && remembered.positions[keep]!.column === columns.columnOf(keep)
    ) {
      keep += 1;
    }
    continued = { layout: remembered, keep, reuse: last ?? remembered };
  }

  return computeMasonryLayout(
    heights,
    parentWidth,
    FEED_COLUMN_MIN_WIDTH_PX,
    layoutGap,
    columns?.columnOf,
    continued,
  );
}
