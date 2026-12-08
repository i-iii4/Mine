import { describe, expect, it } from "vitest";
import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";
import { ALL_FEED_TEXT_PARTS, type FeedShow } from "@/lib/feedDisplay";
import { FEED_COLUMN_MIN_WIDTH_PX, computeElementHeight } from "@/lib/elementHeight";
import { generationHasExactDeterministicHeights } from "@/lib/gridLayoutReadiness";
import {
  computeMasonryLayout,
  getMasonryColumnWidth,
  type MasonryLayout,
} from "@/lib/masonryLayout";
import { reconcileElements } from "@/lib/elementIdentity";
import { lightElement } from "@/test/elements";
import {
  arrivedBeforeHeld,
  columnsKept,
  everyHeightIsExact,
  layFeedOut,
  rememberedColumns,
  rememberedPosition,
  rememberedPositionAt,
  type ColumnMemory,
  type RememberedColumns,
} from "./feedLayout";
import { NAME_NOT_MEASURED } from "@/test/wordWidths";

// The feed's layout keeps what it read of an element by the element's row and goes
// on from the layout it remembers (SPEC_GRID.md, «Кэш при элементе и
// продолжение раскладки»). Neither may change where an element stands: every
// layout here is held against the feed as it was laid out before, every
// height computed anew and every element placed from the first one.

const ROUTE = "__all__";

// ─── The feed as it was laid out before the cache ───────────────────────────

interface ReferenceMemory {
  routeKey: string;
  parentWidth: number;
  show: FeedShow;
  order: string[];
  column: Map<string, number>;
  exact: boolean;
}

function referenceColumns(
  memory: ReferenceMemory | null,
  elements: readonly LightElement[],
  parentWidth: number,
  show: FeedShow,
): ((index: number) => number | undefined) | null {
  if (
    memory === null
    || !memory.exact
    || memory.routeKey !== ROUTE
    || Math.abs(memory.parentWidth - parentWidth) > 0.5
    || memory.show !== show
  ) {
    return null;
  }
  const present = new Set(elements.map((element) => element.slug));
  const kept = memory.order.filter((slug) => present.has(slug));
  let next = 0;
  for (const element of elements) {
    if (!memory.column.has(element.slug)) continue;
    if (kept[next] !== element.slug) return null;
    next += 1;
  }
  return (index) => {
    const slug = elements[index]?.slug;
    return slug === undefined ? undefined : memory.column.get(slug);
  };
}

/** Every height from a copy of the row, which no cache has seen. */
function referenceLayout(
  elements: readonly LightElement[],
  parentWidth: number,
  wordWidths: ReadonlyMap<number, WordWidths>,
  gap: number,
  show: FeedShow,
  columnOf: ((index: number) => number | undefined) | null,
): MasonryLayout {
  const columnWidth = getMasonryColumnWidth(parentWidth, FEED_COLUMN_MIN_WIDTH_PX, gap);
  const heights = elements.map((element) => {
    const widths = wordWidths.get(element.id);
    return computeElementHeight({ ...element }, columnWidth, widths ? { ...widths } : null, show);
  });
  return computeMasonryLayout(heights, parentWidth, FEED_COLUMN_MIN_WIDTH_PX, gap, columnOf ?? undefined);
}

function referenceMemory(
  elements: readonly LightElement[],
  layout: MasonryLayout,
  parentWidth: number,
  show: FeedShow,
  exact: boolean,
): ReferenceMemory {
  const column = new Map<string, number>();
  for (const position of layout.positions) {
    const slug = elements[position.index]?.slug;
    if (slug !== undefined) column.set(slug, position.column);
  }
  return { routeKey: ROUTE, parentWidth, show, order: elements.map((element) => element.slug), column, exact };
}

// ─── Elements ──────────────────────────────────────────────────────────────────

/** The same numbers for the same seed on every run. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const SHAPES = [[640, 360], [640, 480], [640, 640], [480, 640], [426, 640]] as const;

/** An element of one of four kinds; `variant` changes what its height reads. */
function element(id: number, variant = 0): LightElement {
  const kind = id % 4;
  const [width, height] = SHAPES[(id + variant) % SHAPES.length]!;
  const manifest = JSON.stringify({
    kind: "image",
    primary_preview_path: `preview-${id}.jpg`,
    width: 1600,
    height: 1200,
    preview_width: width,
    preview_height: height,
    tiles: [],
    overflow_count: 0,
  });
  const text = Array.from({ length: 4 + ((id * 7 + variant * 5) % 40) }, (_, word) => `word${(id + word) % 13}`).join(" ");
  const base = { id, slug: `element-${id}`, saved_at: "2026-01-01T00:00:00Z" };
  if (kind === 0) {
    return lightElement({ ...base, element_kind: "media", media_file: `file-${id}.jpg`, width: 1600, height: 1200, preview_manifest: variant % 3 === 2 ? null : manifest });
  }
  if (kind === 1) {
    return lightElement({ ...base, element_kind: "link", title: `Title ${id} ${"more ".repeat(variant % 4)}`, url: `https://example.test/${id}`, preview_text: text, preview_manifest: manifest });
  }
  if (kind === 2) {
    return lightElement({ ...base, title: `Article ${id}`, author: variant % 2 === 0 ? "Author" : null, body: text, preview_text: text });
  }
  return lightElement({ ...base, title: `Post ${id}`, url: `https://x.com/mine/status/${id}`, author: "Author", body: text, preview_text: text });
}

/** Widths of an element's words: as many as its text has, by the element and `variant`. */
function widthsOf(element: LightElement, variant = 0): WordWidths {
  const words = (text: string | null) => (text ?? "").split(/\s+/).filter(Boolean).map((word, index) => 12 + ((word.length * 5 + index + variant) % 37));
  const title = words(element.title);
  const preview = words(element.preview_text);
  return {
    ...NAME_NOT_MEASURED,
    title,
    preview,
    titleSpace: 3,
    previewSpace: 3,
    titleNoSpaceBefore: title.map(() => false),
    previewNoSpaceBefore: preview.map(() => false),
  };
}

// ─── A feed that changes the way the Grid drives it ─────────────────────────

interface Feed {
  elements: LightElement[];
  wordWidths: Map<number, WordWidths>;
  parentWidth: number;
  gap: number;
  show: FeedShow;
}

/**
 * The Grid's wiring of the layout: the remembered columns are read when the
 * list, the width or the presentation changes, the layout is made on every
 * change, and the layout made is remembered after it.
 */
function feedDriver(initial: Feed) {
  let feed = initial;
  let memory: ColumnMemory | null = null;
  let reference: ReferenceMemory | null = null;
  let columns: RememberedColumns | null = null;
  let referenceColumnOf: ((index: number) => number | undefined) | null = null;
  let last: MasonryLayout | null = null;
  let viewOf: Feed | null = null;

  const lay = () => {
    if (
      viewOf === null
      || viewOf.elements !== feed.elements
      || viewOf.parentWidth !== feed.parentWidth
      || viewOf.show !== feed.show
    ) {
      columns = rememberedColumns(memory, feed.elements, ROUTE, feed.parentWidth, feed.show);
      referenceColumnOf = referenceColumns(reference, feed.elements, feed.parentWidth, feed.show);
      viewOf = feed;
    }
    const layout = layFeedOut({
      elements: feed.elements,
      parentWidth: feed.parentWidth,
      layoutGap: feed.gap,
      show: feed.show,
      wordWidths: feed.wordWidths,
      columns,
      last,
    });
    const expected = referenceLayout(feed.elements, feed.parentWidth, feed.wordWidths, feed.gap, feed.show, referenceColumnOf);
    const previous = last;
    const exact = feed.elements.length > 0 && generationHasExactDeterministicHeights(feed.elements, feed.wordWidths, feed.show);
    memory = { routeKey: ROUTE, parentWidth: feed.parentWidth, layoutGap: feed.gap, show: feed.show, parts: ALL_FEED_TEXT_PARTS, elements: feed.elements, layout, wordWidths: feed.wordWidths, exact };
    reference = referenceMemory(feed.elements, expected, feed.parentWidth, feed.show, exact);
    last = layout;
    return { layout, expected, previous, columns: columns !== null };
  };

  return {
    feed: () => feed,
    change: (next: Partial<Feed>) => {
      feed = { ...feed, ...next };
      return lay();
    },
    lay,
  };
}

function expectSameLayout(layout: MasonryLayout, expected: MasonryLayout): void {
  expect(layout.columnCount).toBe(expected.columnCount);
  expect(layout.columnWidth).toBe(expected.columnWidth);
  expect(layout.totalHeight).toBe(expected.totalHeight);
  expect(layout.positions).toEqual(expected.positions);
}

function measured(elements: readonly LightElement[], variant = 0): Map<number, WordWidths> {
  return new Map(elements.map((element) => [element.id, widthsOf(element, variant)]));
}

describe("the feed's layout against the feed laid out from the first element", () => {
  it("stands the same after a page is added, an element changes, widths arrive, an element leaves and the width changes", () => {
    const first = Array.from({ length: 60 }, (_, index) => element(index + 1));
    const driver = feedDriver({ elements: first, wordWidths: measured(first), parentWidth: 1180, gap: 32, show: "elements" });
    const start = driver.lay();
    expectSameLayout(start.layout, start.expected);

    // A page arrives: its elements have no widths yet.
    const page = Array.from({ length: 20 }, (_, index) => element(61 + index));
    const grown = [...first, ...page];
    const arrived = driver.change({ elements: grown });
    expect(arrived.columns).toBe(true);
    expectSameLayout(arrived.layout, arrived.expected);
    // The elements held before stand where they stood, as the objects they were.
    first.forEach((_, index) => expect(arrived.layout.positions[index]).toBe(start.layout.positions[index]));

    // The widths of the page's words arrive in two parts.
    const withFirstPart = new Map([...driver.feed().wordWidths, ...measured(page.slice(0, 8))]);
    const firstPart = driver.change({ wordWidths: withFirstPart });
    expectSameLayout(firstPart.layout, firstPart.expected);
    const withAll = new Map([...withFirstPart, ...measured(page.slice(8))]);
    const settled = driver.change({ wordWidths: withAll });
    expectSameLayout(settled.layout, settled.expected);
    first.forEach((_, index) => expect(settled.layout.positions[index]).toBe(start.layout.positions[index]));

    // An element in the middle arrives changed: another picture, another text.
    const changed = element(10, 1);
    const afterChange = driver.change({
      elements: reconcileElements(grown, grown.map((element) => (element.id === 10 ? changed : structuredClone(element)))),
    });
    expect(afterChange.columns).toBe(true);
    expectSameLayout(afterChange.layout, afterChange.expected);

    // An element leaves the feed.
    const without = driver.feed().elements.filter((element) => element.id !== 25);
    const afterLeave = driver.change({ elements: without });
    expectSameLayout(afterLeave.layout, afterLeave.expected);

    // The feed gets narrower, then the presentation changes.
    const narrower = driver.change({ parentWidth: 1172 });
    expect(narrower.columns).toBe(false);
    expectSameLayout(narrower.layout, narrower.expected);
    const media = driver.change({ show: "media" });
    expectSameLayout(media.layout, media.expected);
  });

  it("shows a changed element at its new height, not at the height kept for the element it replaced", () => {
    const elements = Array.from({ length: 24 }, (_, index) => element(index + 1));
    const driver = feedDriver({ elements, wordWidths: measured(elements), parentWidth: 1180, gap: 32, show: "elements" });
    const before = driver.lay().layout;

    // The fourth element is a picture; its preview arrives in another shape.
    const index = 3;
    const changed = element(elements[index]!.id, 1);
    const next = reconcileElements(elements, elements.map((element, at) => (at === index ? changed : structuredClone(element))));
    expect(next[index]).toBe(changed);
    const after = driver.change({ elements: next });

    const columnWidth = getMasonryColumnWidth(1180, FEED_COLUMN_MIN_WIDTH_PX, 32);
    // The picture's name is a line of its text, measured as the feed's (Д32).
    const newHeight = computeElementHeight({ ...changed }, columnWidth, driver.feed().wordWidths.get(changed.id) ?? null, "elements");
    expect(newHeight).not.toBe(before.positions[index]!.height);
    expect(after.layout.positions[index]!.height).toBe(newHeight);
    expectSameLayout(after.layout, after.expected);
    // Only the elements under it in its column moved.
    const column = before.positions[index]!.column;
    after.layout.positions.forEach((position, at) => {
      if (position.column === column && at > index) {
        expect(position.top - before.positions[at]!.top).toBe(newHeight - before.positions[index]!.height);
      } else if (at !== index) {
        expect(position).toBe(before.positions[at]);
      }
    });
  });

  it("stands the same through random changes of the list, the widths, the width, the gap and the presentation", () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const next = random(seed * 7919);
      const pick = (count: number) => Math.floor(next() * count);
      let nextId = 1;
      const fresh = (count: number) => Array.from({ length: count }, () => element(nextId++, pick(3)));
      const first = fresh(30 + pick(30));
      const driver = feedDriver({
        elements: first,
        wordWidths: measured(first),
        parentWidth: 700 + pick(700),
        gap: 32,
        show: "elements",
      });
      const start = driver.lay();
      expectSameLayout(start.layout, start.expected);

      for (let step = 0; step < 60; step += 1) {
        const { elements, wordWidths } = driver.feed();
        const kind = pick(12);
        let result;
        if (kind <= 2) {
          // A page arrives, with or without its widths.
          const page = fresh(1 + pick(12));
          const all = [...elements, ...page];
          result = driver.change(next() < 0.5
            ? { elements: all }
            : { elements: all, wordWidths: new Map([...wordWidths, ...measured(page)]) });
        } else if (kind <= 5 && elements.length > 0) {
          // The row of one element arrives changed; every other row is read again unchanged.
          const at = pick(elements.length);
          const changed = element(elements[at]!.id, 1 + pick(5));
          result = driver.change({
            elements: reconcileElements(elements, elements.map((element, index) => (index === at ? changed : structuredClone(element)))),
          });
        } else if (kind === 6 && elements.length > 1) {
          // Elements leave the feed.
          const from = pick(elements.length);
          const gone = 1 + pick(3);
          result = driver.change({ elements: elements.filter((_, index) => index < from || index >= from + gone) });
        } else if (kind === 7 && elements.length > 2) {
          // An element changes places.
          const moved = [...elements];
          const [taken] = moved.splice(pick(moved.length), 1);
          moved.splice(pick(moved.length), 0, taken!);
          result = driver.change({ elements: moved });
        } else if (kind === 8) {
          // The widths of the words still waited for arrive, measured anew for some.
          const all = new Map(wordWidths);
          for (const element of elements) {
            if (!all.has(element.id) || next() < 0.05) all.set(element.id, widthsOf(element, pick(3)));
          }
          result = driver.change({ wordWidths: all });
        } else if (kind === 9) {
          result = driver.change({ parentWidth: 500 + pick(1000) + (next() < 0.3 ? 0.4 : 0) });
        } else if (kind === 10) {
          result = driver.change(next() < 0.5 ? { gap: [8, 16, 24, 32][pick(4)]! } : { show: (["elements", "media", "media-only"] as const)[pick(3)]! });
        } else {
          // Nothing changed: the layout is made again as it is.
          result = driver.lay();
          expect(result.layout.positions).toBe(result.previous!.positions);
          expect(result.layout).not.toBe(result.previous);
        }
        expectSameLayout(result.layout, result.expected);
        // An element that came out where it stood keeps its position object.
        if (result.previous !== null) {
          const previous = result.previous;
          result.layout.positions.forEach((position, index) => {
            const was = previous.positions[index];
            if (was !== undefined && was.top === position.top && was.left === position.left
              && was.width === position.width && was.height === position.height && was.column === position.column) {
              expect(position).toBe(was);
            }
          });
        }
      }
    }
  });
});

describe("the columns a layout remembers", () => {
  const elements = Array.from({ length: 12 }, (_, index) => element(index + 1));
  const wordWidths = measured(elements);
  const layout = layFeedOut({ elements, parentWidth: 1180, layoutGap: 32, show: "elements", wordWidths, columns: null, last: null });
  const memory: ColumnMemory = { routeKey: ROUTE, parentWidth: 1180, layoutGap: 32, show: "elements", parts: ALL_FEED_TEXT_PARTS, elements, layout, wordWidths, exact: true };

  it("are those of the layout for a list that grew at its end", () => {
    const grown = [...elements, element(13), element(14)];
    const columns = rememberedColumns(memory, grown, ROUTE, 1180, "elements")!;
    expect(columns.aligned).toBe(elements.length);
    elements.forEach((_, index) => {
      expect(columns.columnOf(index)).toBe(layout.positions[index]!.column);
      expect(columns.positionOf(index)).toBe(layout.positions[index]);
      expect(rememberedPositionAt(memory, columns, grown, index)).toBe(layout.positions[index]);
    });
    expect(columns.columnOf(12)).toBeUndefined();
    expect(rememberedPositionAt(memory, columns, grown, 13)).toBeUndefined();
  });

  it("follow an element by its slug once elements left the list", () => {
    const without = elements.filter((_, index) => index !== 2 && index !== 5);
    const columns = rememberedColumns(memory, without, ROUTE, 1180, "elements")!;
    expect(columns.aligned).toBe(2);
    without.forEach((element, index) => {
      const stood = layout.positions[elements.indexOf(element)]!;
      expect(columns.columnOf(index)).toBe(stood.column);
      expect(rememberedPosition(memory, element.slug, index)).toBe(stood);
      expect(rememberedPositionAt(memory, null, without, index)).toBe(stood);
    });
    expect(rememberedPosition(memory, "not-a-element", 0)).toBeUndefined();
  });

  it("are dropped when the elements that remain changed their order, the route, the width or the presentation", () => {
    const swapped = [elements[1]!, elements[0]!, ...elements.slice(2)];
    expect(rememberedColumns(memory, swapped, ROUTE, 1180, "elements")).toBeNull();
    expect(rememberedColumns(memory, elements, "another", 1180, "elements")).toBeNull();
    expect(rememberedColumns(memory, elements, ROUTE, 1181, "elements")).toBeNull();
    expect(rememberedColumns(memory, elements, ROUTE, 1180, "media")).toBeNull();
    expect(rememberedColumns({ ...memory, exact: false }, elements, ROUTE, 1180, "elements")).toBeNull();
    expect(rememberedColumns(null, elements, ROUTE, 1180, "elements")).toBeNull();
    // Within half a pixel the width is the same view.
    expect(rememberedColumns(memory, elements, ROUTE, 1180.4, "elements")).not.toBeNull();
  });

  it("tell elements that arrived before the held ones from a list grown at its end, renamed or shortened", () => {
    expect(arrivedBeforeHeld(memory, [element(13), ...elements])).toBe(true);
    expect(arrivedBeforeHeld(memory, [...elements.slice(0, 4), element(13), ...elements.slice(4)])).toBe(true);
    // A merge: the merged element stands first, the elements it was made of leave.
    expect(arrivedBeforeHeld(memory, [element(13), ...elements.slice(3)])).toBe(true);
    expect(arrivedBeforeHeld(memory, [...elements, element(13), element(14)])).toBe(false);
    expect(arrivedBeforeHeld(memory, elements.filter((_, index) => index !== 0 && index !== 5))).toBe(false);
    // A renamed element is the same row under another slug.
    expect(arrivedBeforeHeld(memory, [{ ...elements[0]!, slug: "renamed" }, ...elements.slice(1)])).toBe(false);
    expect(arrivedBeforeHeld(memory, [])).toBe(false);
  });

  it("tell a layout that kept every element's column from one that did not", () => {
    const columns = rememberedColumns(memory, elements, ROUTE, 1180, "elements");
    expect(columnsKept(memory, columns, elements, layout)).toBe(true);
    const moved = {
      ...layout,
      positions: layout.positions.map((position, index) => (index === 3 ? { ...position, column: (position.column + 1) % layout.columnCount } : position)),
    };
    expect(columnsKept(memory, columns, elements, moved)).toBe(false);
    expect(columnsKept(memory, null, elements, moved)).toBe(false);
  });
});

describe("everyHeightIsExact", () => {
  it("answers as generationHasExactDeterministicHeights does", () => {
    const elements = Array.from({ length: 16 }, (_, index) => element(index + 1));
    const all = measured(elements);
    for (const show of ["elements", "media", "media-only"] as const) {
      expect(everyHeightIsExact(elements, all, show)).toBe(true);
      expect(everyHeightIsExact(elements, new Map(), show)).toBe(generationHasExactDeterministicHeights(elements, new Map(), show));
      for (const element of elements) {
        const without = new Map(all);
        without.delete(element.id);
        expect(everyHeightIsExact(elements, without, show)).toBe(generationHasExactDeterministicHeights(elements, without, show));
      }
    }
    expect(everyHeightIsExact([], new Map(), "elements")).toBe(true);
  });
});
