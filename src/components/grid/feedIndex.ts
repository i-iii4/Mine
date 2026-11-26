import type { LightElement } from "@/types";

// The feed's elements by id and by slug, made from the index of the list before
// when the list only grew (SPEC_GRID.md, «Кэш при элементе и продолжение
// раскладки»): a page added to the end adds its own rows to the rows the
// index before reads (`GrowingRows`), and a list read again with the same
// rows keeps the index as it is.

/** How a list grew out of another: rows replaced in place by rows of the same
 *  element, and rows added at the end. */
export interface ListGrowth {
  /** Places whose row is another object of the same element (the same id). */
  readonly replaced: readonly number[];
  /** The place of the first added row; the list's length when none is. */
  readonly from: number;
}

/** How each list grew out of the list it was last compared with: the feed
 *  asks it of a new list twice, for its index and for the plan of word
 *  widths, and each answer reads the whole list. */
const growths = new WeakMap<readonly LightElement[], { previous: readonly LightElement[]; growth: ListGrowth | null }>();

/** How `list` grew out of `previous`; null when elements left the list,
 *  changed places, or a place holds another element. */
export function listGrowth(
  previous: readonly LightElement[],
  list: readonly LightElement[],
): ListGrowth | null {
  const held = growths.get(list);
  if (held !== undefined && held.previous === previous) return held.growth;
  const growth = readGrowth(previous, list);
  growths.set(list, { previous, growth });
  return growth;
}

function readGrowth(previous: readonly LightElement[], list: readonly LightElement[]): ListGrowth | null {
  if (list.length < previous.length) return null;
  const replaced: number[] = [];
  for (let at = 0; at < previous.length; at += 1) {
    const was = previous[at]!;
    const now = list[at]!;
    if (was === now) continue;
    if (was.id !== now.id) return null;
    replaced.push(at);
  }
  return { replaced, from: previous.length };
}

export interface FeedIndex {
  /** The list the index is of. */
  elements: readonly LightElement[];
  /** The id of every element. */
  ids: ReadonlySet<number>;
  bySlug: ReadonlyMap<string, LightElement>;
}

/** The index made of each list, kept by the list: a list is a value, the
 *  feed's next list is another array. */
const indexes = new WeakMap<readonly LightElement[], FeedIndex>();

/** The index of `list`, the same whatever `previous` is. The set of ids and
 *  the map by slug are `previous`'s own objects when they hold the same. */
export function indexFeed(list: readonly LightElement[], previous?: FeedIndex | null): FeedIndex {
  let index = indexes.get(list);
  if (index === undefined) {
    index = indexFeedAnew(list, previous);
    indexes.set(list, index);
  }
  return index;
}

/** The ids of the elements of `list`: the feed's own set when the feed has
 *  indexed this list, as it has the list it shows. The app's append of a page
 *  asks it of the list held (src/App.tsx, `loadNextPage`), and a set of
 *  7 000 ids made anew cost that piece of work 1.0–1.5 ms in WebKit
 *  (SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты», 26.11.2026). */
export function feedElementIds(list: readonly LightElement[]): ReadonlySet<number> {
  return indexes.get(list)?.ids ?? new Set(list.map((row) => row.id));
}

/** The rows of lists that grew one out of another by pages added to their
 *  end, kept once: the index of each such list reads the first places of
 *  them, so a page adds its own rows and copies none. Copying the set of
 *  ids and the map by slug of 6 800 elements cost each page 0.7–1.1 ms in
 *  WebKit (SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты»,
 *  26.11.2026). Entries are added in the order of their places and are not
 *  changed after, so an index reading fewer places reads what it was made
 *  with. */
class GrowingRows {
  readonly placeById = new Map<number, number>();
  readonly placeBySlug = new Map<string, number>();
  readonly rows: LightElement[] = [];

  /** Adds the rows of `list` from `from` on. When one of them repeats an id
   *  or a slug the rows hold, takes back what it added and answers false. */
  add(list: readonly LightElement[], from: number): boolean {
    const start = this.rows.length;
    for (let at = from; at < list.length; at += 1) {
      const row = list[at]!;
      if (this.placeById.has(row.id) || this.placeBySlug.has(row.slug)) {
        this.takeBack(start);
        return false;
      }
      const place = this.rows.length;
      this.rows.push(row);
      this.placeById.set(row.id, place);
      this.placeBySlug.set(row.slug, place);
    }
    return true;
  }

  private takeBack(start: number): void {
    for (const row of this.rows.splice(start)) {
      this.placeById.delete(row.id);
      this.placeBySlug.delete(row.slug);
    }
  }
}

/** The ids of the first `length` rows. */
class GrownIds implements ReadonlySet<number> {
  constructor(
    private readonly grown: GrowingRows,
    private readonly length: number,
    readonly size: number,
  ) {}

  has(id: number): boolean {
    const place = this.grown.placeById.get(id);
    return place !== undefined && place < this.length;
  }

  *keys(): IterableIterator<number> {
    for (const [id, place] of this.grown.placeById) {
      if (place >= this.length) return;
      yield id;
    }
  }

  values(): IterableIterator<number> {
    return this.keys();
  }

  *entries(): IterableIterator<[number, number]> {
    for (const id of this.keys()) yield [id, id];
  }

  [Symbol.iterator](): IterableIterator<number> {
    return this.keys();
  }

  forEach(callback: (value: number, key: number, set: ReadonlySet<number>) => void): void {
    for (const id of this.keys()) callback(id, id, this);
  }
}

/** The first `length` rows by slug. */
class GrownSlugs implements ReadonlyMap<string, LightElement> {
  constructor(
    private readonly grown: GrowingRows,
    private readonly length: number,
    readonly size: number,
  ) {}

  get(slug: string): LightElement | undefined {
    const place = this.grown.placeBySlug.get(slug);
    return place !== undefined && place < this.length ? this.grown.rows[place] : undefined;
  }

  has(slug: string): boolean {
    return this.get(slug) !== undefined;
  }

  *entries(): IterableIterator<[string, LightElement]> {
    for (const [slug, place] of this.grown.placeBySlug) {
      if (place >= this.length) return;
      yield [slug, this.grown.rows[place]!];
    }
  }

  *keys(): IterableIterator<string> {
    for (const [slug] of this.entries()) yield slug;
  }

  *values(): IterableIterator<LightElement> {
    for (const [, row] of this.entries()) yield row;
  }

  [Symbol.iterator](): IterableIterator<[string, LightElement]> {
    return this.entries();
  }

  forEach(callback: (value: LightElement, key: string, map: ReadonlyMap<string, LightElement>) => void): void {
    for (const [slug, row] of this.entries()) callback(row, slug, this);
  }
}

/** The rows each index made of them reads. */
const grownRowsOf = new WeakMap<FeedIndex, GrowingRows>();

function grownIndex(list: readonly LightElement[], grown: GrowingRows): FeedIndex {
  const index: FeedIndex = {
    elements: list,
    ids: new GrownIds(grown, grown.rows.length, grown.placeById.size),
    bySlug: new GrownSlugs(grown, grown.rows.length, grown.placeBySlug.size),
  };
  grownRowsOf.set(index, grown);
  return index;
}

/** The index of `list` read whole. A list that repeats an id or a slug is
 *  indexed by a set and a map of its own, the later row of a slug standing
 *  for it. */
function indexWhole(list: readonly LightElement[]): FeedIndex {
  const grown = new GrowingRows();
  if (grown.add(list, 0)) return grownIndex(list, grown);
  const ids = new Set<number>();
  const bySlug = new Map<string, LightElement>();
  for (const row of list) {
    ids.add(row.id);
    bySlug.set(row.slug, row);
  }
  return { elements: list, ids, bySlug };
}

function indexFeedAnew(list: readonly LightElement[], previous?: FeedIndex | null): FeedIndex {
  const growth = previous ? listGrowth(previous.elements, list) : null;
  if (!previous || growth === null) return indexWhole(list);

  const added = growth.from < list.length;
  if (!added && growth.replaced.length === 0) return { elements: list, ids: previous.ids, bySlug: previous.bySlug };
  // A page added to the end of the list whose rows the previous index reads
  // up to the last: the page joins those rows.
  const grown = grownRowsOf.get(previous);
  if (
    growth.replaced.length === 0
    && grown !== undefined
    && grown.rows.length === previous.elements.length
    && grown.add(list, growth.from)
  ) {
    return grownIndex(list, grown);
  }
  // A replaced row is the same element: the ids change only with added rows.
  let ids = previous.ids;
  if (added) {
    const more = new Set(previous.ids);
    for (let index = growth.from; index < list.length; index += 1) more.add(list[index]!.id);
    ids = more;
  }
  const bySlug = new Map(previous.bySlug);
  for (const index of growth.replaced) {
    // A renamed element arrives under another slug.
    const was = previous.elements[index]!.slug;
    if (was !== list[index]!.slug && bySlug.get(was) === previous.elements[index]) bySlug.delete(was);
  }
  for (const index of growth.replaced) bySlug.set(list[index]!.slug, list[index]!);
  for (let index = growth.from; index < list.length; index += 1) bySlug.set(list[index]!.slug, list[index]!);
  return { elements: list, ids, bySlug };
}
