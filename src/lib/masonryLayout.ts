export interface MasonryPosition {
  index: number;
  top: number;
  left: number;
  width: number;
  height: number;
  bottom: number;
  column: number;
}

export interface MasonryLayout {
  columnCount: number;
  columnWidth: number;
  totalHeight: number;
  positions: MasonryPosition[];
}

/**
 * The feed never has fewer columns than this (SPEC_GRID.md, «Число колонок»,
 * user decision 16.10.2026). A feed too narrow for two columns of
 * `minColumnWidth` keeps two narrower ones instead of one wide column.
 */
export const MASONRY_MIN_COLUMN_COUNT = 2;

function clampPositive(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * As many columns of at least `minColumnWidth` as the width holds, and never
 * fewer than `MASONRY_MIN_COLUMN_COUNT`: `minColumnWidth` decides when a
 * column is added, not how narrow a column may get. Any width, 0 or not
 * finite included, gives a count.
 */
export function getMasonryColumnCount(
  containerWidth: number,
  minColumnWidth: number,
  gap: number,
): number {
  const width = clampPositive(containerWidth);
  const minWidth = Math.max(1, minColumnWidth);
  const safeGap = clampPositive(gap);
  return Math.max(
    MASONRY_MIN_COLUMN_COUNT,
    Math.floor((width + safeGap) / (minWidth + safeGap)),
  );
}

/**
 * The whole-pixel width of each column, never below 1 px. Columns narrow
 * below `minColumnWidth` only at the two-column minimum. Under `gap + 2` px
 * two columns of 1 px and their gap do not fit: they stay 1 px wide and the
 * second one starts past the right edge. The app's feed is never that narrow
 * (SPEC_GRID.md, «Число колонок»).
 */
export function getMasonryColumnWidth(
  containerWidth: number,
  minColumnWidth: number,
  gap: number,
): number {
  const columnCount = getMasonryColumnCount(containerWidth, minColumnWidth, gap);
  const safeGap = clampPositive(gap);
  const innerWidth = Math.max(
    0,
    clampPositive(containerWidth) - safeGap * (columnCount - 1),
  );
  return Math.max(1, Math.floor(innerWidth / columnCount));
}

/**
 * What every feed looks like: the first item stands in the first column, and
 * no column is empty with an item to its right (SPEC_GRID.md, «Форма ленты»).
 * Placing each item into the shortest column always gives this; only the
 * columns remembered for items whose neighbours left can break it. A column
 * holds an item exactly when its running height is above 0: every item is at
 * least 1 px tall.
 */
function holdsFeedShape(
  positions: readonly MasonryPosition[],
  columnHeights: readonly number[],
): boolean {
  if (positions.length === 0) return true;
  if (positions[0]!.column !== 0) return false;
  let used = 0;
  let rightmost = 0;
  columnHeights.forEach((height, column) => {
    if (height <= 0) return;
    used += 1;
    rightmost = column;
  });
  return rightmost === used - 1;
}

/**
 * A layout to go on from (SPEC_GRID.md, «Кэш при элементе и продолжение
 * раскладки»).
 */
export interface MasonryContinuation {
  /**
   * A layout `computeMasonryLayout` made for the same container width,
   * minimum column width and gap.
   */
  layout: MasonryLayout;
  /**
   * How many leading items stand in `layout` exactly where this call would
   * put them: each has the height it has there, and `columnOf` names for each
   * the column it takes there. They are not placed again: the columns go on
   * from the heights they have in `layout` after these items.
   */
  keep: number;
  /**
   * The layout whose position objects are taken over for the items that come
   * out where they stand in it; `layout` when absent.
   */
  reuse?: MasonryLayout;
}

/**
 * Lay the items out in columns, each into the shortest one. `columnOf`, when
 * given, names the column an item stood in on the last layout of the same
 * view: it stays there, so an element whose height changed moves only the elements
 * under it in its own column (SPEC_GRID_LAYOUT_READINESS.md, К1). An item it
 * does not name, or names past the column count, takes the shortest column.
 * When the remembered columns would break the feed's shape, they are dropped
 * and the items are laid out anew.
 *
 * `continued` gives the same result with less work: the items it vouches for
 * are taken from its layout as they are. An item that comes out where it
 * stands in the layout to reuse keeps that position object, and when every
 * item does, the positions are that layout's own array: a caller tells a feed
 * that did not move by the array, and an element that did not move by its
 * position. The layout object itself is always a new one.
 */
export function computeMasonryLayout(
  itemHeights: readonly number[],
  containerWidth: number,
  minColumnWidth: number,
  gap: number,
  columnOf?: (index: number) => number | undefined,
  continued?: MasonryContinuation,
): MasonryLayout {
  const columnCount = getMasonryColumnCount(containerWidth, minColumnWidth, gap);
  const safeGap = clampPositive(gap);
  const columnWidth = getMasonryColumnWidth(containerWidth, minColumnWidth, gap);
  // Column widths are floored, so up to columnCount-1 leftover pixels exist.
  // They go to the columns, one pixel each from the left, never to the edges:
  // the space around every element, the outer edges included, is exactly the
  // spacing token. Placing the remainder at the edges made the outer insets
  // wider than the gaps, and the right one wider still (28.09.2026).
  const usedWidth = columnCount * columnWidth + safeGap * (columnCount - 1);
  const widenedColumns = Math.min(
    columnCount - 1,
    Math.max(0, Math.floor(clampPositive(containerWidth) - usedWidth)),
  );
  const columnLeft = (column: number) => column * (columnWidth + safeGap) + Math.min(column, widenedColumns);
  const widthOf = (column: number) => columnWidth + (column < widenedColumns ? 1 : 0);

  const count = itemHeights.length;
  const base = continued
    && continued.layout.columnCount === columnCount
    && continued.layout.columnWidth === columnWidth
    ? continued.layout
    : null;
  const kept = base === null
    ? 0
    : Math.max(0, Math.min(continued?.keep ?? 0, base.positions.length, count));
  const reused = (continued?.reuse ?? continued?.layout)?.positions ?? [];

  const place = (memory: ((index: number) => number | undefined) | undefined, from: number) => {
    const columnHeights = new Array<number>(columnCount).fill(0);
    const positions: MasonryPosition[] = from > 0 && base !== null ? base.positions.slice(0, from) : [];
    // The columns after the kept items: each ends under the last kept item
    // that stands in it.
    let unseen = columnCount;
    for (let index = positions.length - 1; index >= 0 && unseen > 0; index -= 1) {
      const position = positions[index]!;
      if (columnHeights[position.column] !== 0) continue;
      columnHeights[position.column] = position.bottom + safeGap;
      unseen -= 1;
    }

    for (let index = positions.length; index < count; index += 1) {
      const height = Math.max(1, itemHeights[index]!);
      let targetColumn = 0;

      const remembered = memory?.(index);
      if (remembered !== undefined && remembered >= 0 && remembered < columnCount) {
        targetColumn = remembered;
      } else {
        for (let i = 1; i < columnCount; i += 1) {
          if (columnHeights[i]! < columnHeights[targetColumn]!) {
            targetColumn = i;
          }
        }
      }

      const top = columnHeights[targetColumn]!;
      const left = columnLeft(targetColumn);
      const width = widthOf(targetColumn);
      const bottom = top + height;
      const held = reused[index];

      positions.push(
        held !== undefined
          && held.index === index
          && held.top === top
          && held.left === left
          && held.width === width
          && held.height === height
          && held.column === targetColumn
          ? held
          : { index, top, left, width, height, bottom, column: targetColumn },
      );

      columnHeights[targetColumn] = bottom + safeGap;
    }

    return { columnHeights, positions };
  };

  const remembered = place(columnOf, kept);
  const { columnHeights, positions } = columnOf === undefined
    || holdsFeedShape(remembered.positions, remembered.columnHeights)
    ? remembered
    : place(undefined, 0);

  const totalHeight = Math.max(0, ...columnHeights.map((height) => (height > 0 ? height - safeGap : 0)));
  const unmoved = reused.length === count && positions.every((position, index) => position === reused[index]);

  return {
    columnCount,
    columnWidth,
    totalHeight,
    positions: unmoved ? reused : positions,
  };
}

export function getVisibleMasonryItems(
  positions: MasonryPosition[],
  scrollTop: number,
  viewportHeight: number,
  overscanBefore: number,
  overscanAfter: number,
): MasonryPosition[] {
  const start = Math.max(0, scrollTop - overscanBefore);
  const end = Math.max(start, scrollTop + viewportHeight + overscanAfter);

  return positions.filter((position) => position.bottom >= start && position.top <= end);
}

// ─── Bucket-based visibility index ──────────────────────────────────────────
//
// For large collections (1000+ elements) the O(N) filter above becomes a per-
// scroll-frame cost worth optimizing. The bucket index divides the vertical
// span of the layout into fixed-height slots; each slot holds the list of
// positions that overlap it. Visibility lookup scans only the slots that
// intersect the scroll window — O(k + B) where k is the visible count and
// B is the slot count in range. For 10000 items with 600-pixel buckets and
// a ~3000-pixel viewport the cost is ~5 slot scans regardless of N.
//
// The index is rebuilt from a MasonryLayout whenever the layout changes
// (resize, channel switch). Construction is O(N) — the same asymptotic cost
// as the layout itself, so it does not worsen any existing budget.

const DEFAULT_BUCKET_HEIGHT = 600;

export interface VisibilityIndex {
  /** Height in pixels of each bucket slot. */
  bucketHeight: number;
  /** Buckets array. bucket[i] holds positions overlapping [i*h, (i+1)*h). */
  buckets: MasonryPosition[][];
  /** Total layout height (cached from layout.totalHeight). */
  totalHeight: number;
}

/**
 * Build a bucket-based visibility index for fast scroll window queries.
 *
 * @param layout        A computed MasonryLayout.
 * @param bucketHeight  Pixel height of each bucket slot. Defaults to 600.
 *                      Smaller buckets = fewer items per slot (faster lookup)
 *                      but more slots scanned per viewport. 600 is a good
 *                      balance for 240-wide elements at typical screen heights.
 */
export function createVisibilityIndex(
  layout: Pick<MasonryLayout, "positions" | "totalHeight">,
  bucketHeight: number = DEFAULT_BUCKET_HEIGHT,
): VisibilityIndex {
  const safeBucket = Math.max(1, bucketHeight);
  const bucketCount = layout.totalHeight > 0
    ? Math.ceil(layout.totalHeight / safeBucket) + 1
    : 1;

  const buckets: MasonryPosition[][] = new Array(bucketCount);
  for (let i = 0; i < bucketCount; i += 1) {
    buckets[i] = [];
  }

  for (const position of layout.positions) {
    const startBucket = Math.max(0, Math.floor(position.top / safeBucket));
    const endBucket = Math.min(bucketCount - 1, Math.floor(position.bottom / safeBucket));
    for (let i = startBucket; i <= endBucket; i += 1) {
      buckets[i]!.push(position);
    }
  }

  return {
    bucketHeight: safeBucket,
    buckets,
    totalHeight: layout.totalHeight,
  };
}

/**
 * Query visible items overlapping the given scroll window, using a
 * pre-built visibility index. Deduplicates positions that span multiple
 * buckets. Result is sorted by `top` for stable iteration order.
 */
export function getVisibleItemsFromIndex(
  index: VisibilityIndex,
  scrollTop: number,
  viewportHeight: number,
  overscanBefore: number,
  overscanAfter: number,
): MasonryPosition[] {
  if (index.buckets.length === 0) return [];

  const start = Math.max(0, scrollTop - overscanBefore);
  const end = Math.max(start, scrollTop + viewportHeight + overscanAfter);

  const startBucket = Math.max(0, Math.floor(start / index.bucketHeight));
  const endBucket = Math.min(
    index.buckets.length - 1,
    Math.floor(end / index.bucketHeight),
  );

  if (startBucket > endBucket) return [];

  // Collect via Set to dedupe positions appearing in multiple buckets.
  const seen = new Set<MasonryPosition>();
  const result: MasonryPosition[] = [];

  for (let i = startBucket; i <= endBucket; i += 1) {
    const bucket = index.buckets[i];
    if (!bucket) continue;
    for (const position of bucket) {
      if (seen.has(position)) continue;
      // Re-check exact overlap: a position may be in a bucket whose range
      // overlaps the query but the position itself falls just outside.
      if (position.bottom >= start && position.top <= end) {
        seen.add(position);
        result.push(position);
      }
    }
  }

  // Sort by top for stable iteration order (buckets collect positions in
  // packing order, which may not be top-sorted).
  result.sort((a, b) => a.top - b.top);
  return result;
}
