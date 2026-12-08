// The feed while its list grows and changes (SPEC_GRID.md, «Кэш при элементе
// и продолжение раскладки»).
//
// The feed keeps what it read of an element by the element's row and lays a changed
// list out from the first element that differs. These tests hold the feed on the
// page to that: a changed element stands at its new height, not at the height
// kept for the row it replaced; a page added to the end draws no element again
// and moves none; the layout key follows the elements. `FeedElement` is replaced by a
// counter of its renders, as in Grid.gridItemMemo.test.tsx.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { reloadFeedDisplay, setFeedTextPart } from "@/lib/feedDisplay";
import { WITHOUT_NAME } from "@/test/textParts";
import { render, act } from "@testing-library/react";
import type { LightElement } from "@/types";

const { elementRenderCounts } = vi.hoisted(() => ({
  elementRenderCounts: new Map<string, number>(),
}));

vi.mock("./FeedElement", async () => {
  const React = await import("react");
  const FeedElement = React.memo(function MockElement(props: { element: { slug: string } }) {
    elementRenderCounts.set(props.element.slug, (elementRenderCounts.get(props.element.slug) ?? 0) + 1);
    return React.createElement("div", { "data-element-slug": props.element.slug, "data-mock-element": "" });
  });
  const ElementSkeleton = function MockElementSkeleton(props: { element: { slug: string } }) {
    return React.createElement("div", { "data-element-slug": props.element.slug, "data-mock-skeleton": "" });
  };
  return { FeedElement, ElementSkeleton };
});

import { Grid } from "./Grid";
import { reconcileElements } from "@/lib/elementIdentity";
import { FEED_COLUMN_MIN_WIDTH_PX, computeElementHeight } from "@/lib/elementHeight";
import { computeMasonryLayout, getMasonryColumnWidth } from "@/lib/masonryLayout";
import { lightElement } from "@/test/elements";

const FEED_WIDTH = 760;
const GAP = 32;
const SHAPES = [[640, 360], [640, 480], [640, 640], [480, 640]] as const;

/** A picture element: its height is its preview's shape, no word widths needed. */
function picture(id: number, shape = id % SHAPES.length): LightElement {
  const [width, height] = SHAPES[shape]!;
  return lightElement({
    id,
    slug: `element-${id}`,
    element_kind: "media",
    media_file: `image-${id}.jpg`,
    saved_at: "2026-01-01T00:00:00Z",
    width: 1600,
    height: 1200,
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: `image-${id}.jpg`,
      width: 1600,
      height: 1200,
      preview_width: width,
      preview_height: height,
      tiles: [],
      overflow_count: 0,
    }),
  });
}

/** The height of a row no cache has seen. */
function freshHeight(element: LightElement): number {
  return computeElementHeight({ ...element }, getMasonryColumnWidth(FEED_WIDTH, FEED_COLUMN_MIN_WIDTH_PX, GAP), null, "elements", WITHOUT_NAME);
}

interface Shown {
  left: number;
  top: number;
  height: number;
}

/** Where the element stands on the page, read from its node. */
function shown(slug: string): Shown {
  const node = document.querySelector<HTMLElement>(`[data-feed-grid-item-slug="${slug}"]`);
  if (!node) throw new Error(`${slug} is not on the page`);
  const [, left, top] = /translate3d\(([-\d.]+)px, ([-\d.]+)px, 0(?:px)?\)/.exec(node.style.transform) ?? [];
  return { left: Number(left), top: Number(top), height: Number.parseFloat(node.style.height) };
}

// ─── Environment mocks (mirrors Grid.gridItemMemo.test.tsx) ─────────────────

const mockViewport = { width: FEED_WIDTH, height: 20_000 };

class MockResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element): void {
    const contentRect = {
      width: mockViewport.width, height: mockViewport.height, top: 0, left: 0,
      right: mockViewport.width, bottom: mockViewport.height, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRectReadOnly;
    this.cb([{ target: el, contentRect } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {}
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {
    vi.runAllTimers();
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const BASE_PROPS = {
  vaultPath: "/tmp/vault",
  tags: [],
  scrollToTop: 0,
  currentTag: "feed-growth",
  onElementClick: vi.fn(),
  onToggleTag: vi.fn(),
  onCreateAndAssign: vi.fn(),
  onLoadElementTags: vi.fn(async (slugs: string[]) => new Map(slugs.map((slug) => [slug, ["test"]]))),
  onBatchSetTag: vi.fn(),
  onCreateAndAssignBatch: vi.fn(),
  onPrepareDeleteSelectedElements: vi.fn(async (slugs: string[]) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })),
  onDeleteSelectedElements: vi.fn(async () => undefined),
  onMergeSelectedElements: vi.fn(),
  onRequestRename: vi.fn(),
  onRequestDelete: vi.fn(),
};

async function show(elements: LightElement[]) {
  const view = render(<Grid {...BASE_PROPS} elements={elements} />);
  await flushAsync();
  return {
    update: async (next: LightElement[]) => {
      await act(async () => {
        view.rerender(<Grid {...BASE_PROPS} elements={next} />);
      });
      await flushAsync();
    },
  };
}

// The layout's own rules on pictures without words: their names, a line to
// measure each, stay out (SPEC_FEED_DISPLAY.md, Д32).
beforeEach(() => {
  setFeedTextPart("name", false);
  elementRenderCounts.clear();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  Element.prototype.scrollTo = vi.fn();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  window.localStorage.removeItem("mine.feed.text");
  reloadFeedDisplay();
});

describe("the feed on a list that grows and changes", () => {
  it("shows a changed element at its new height and moves only the elements under it", async () => {
    const elements = Array.from({ length: 12 }, (_, index) => picture(index + 1));
    const feed = await show(elements);
    const before = new Map(elements.map((element) => [element.slug, shown(element.slug)]));
    const rendersBefore = new Map(elementRenderCounts);

    // The row of the second element arrives with a preview of another shape;
    // every other row is read again as it was.
    const changed = picture(2, 3);
    const arrived = elements.map((element) => (element.id === 2 ? changed : structuredClone(element)));
    const next = reconcileElements(elements, arrived);
    expect(next[1]).toBe(changed);
    await feed.update(next);

    const was = before.get("element-2")!;
    const now = shown("element-2");
    expect(freshHeight(changed)).not.toBe(was.height);
    // The new height, not the one kept for the row it replaced.
    expect(now.height).toBe(freshHeight(changed));
    expect(now.top).toBe(was.top);
    for (const element of elements) {
      if (element.id === 2) continue;
      const stood = before.get(element.slug)!;
      const stands = shown(element.slug);
      const under = stood.left === was.left && stood.top > was.top;
      expect(stands.left).toBe(stood.left);
      expect(stands.top).toBe(under ? stood.top + now.height - was.height : stood.top);
      expect(stands.height).toBe(stood.height);
      // An element that did not change is not drawn again.
      expect(elementRenderCounts.get(element.slug)).toBe(rendersBefore.get(element.slug));
    }
    expect(elementRenderCounts.get("element-2")).toBe((rendersBefore.get("element-2") ?? 0) + 1);
  });

  it("stands a page added to the end under the elements held, which neither move nor are drawn again", async () => {
    const elements = Array.from({ length: 12 }, (_, index) => picture(index + 1));
    const feed = await show(elements);
    const before = new Map(elements.map((element) => [element.slug, shown(element.slug)]));
    const rendersBefore = new Map(elementRenderCounts);

    const page = Array.from({ length: 6 }, (_, index) => picture(13 + index));
    const grown = [...elements, ...page];
    await feed.update(grown);

    for (const element of elements) {
      expect(shown(element.slug)).toEqual(before.get(element.slug));
      expect(elementRenderCounts.get(element.slug)).toBe(rendersBefore.get(element.slug));
    }
    // The whole feed stands as a feed laid out from its first element.
    const expected = computeMasonryLayout(grown.map(freshHeight), FEED_WIDTH, FEED_COLUMN_MIN_WIDTH_PX, GAP);
    grown.forEach((element, index) => {
      const position = expected.positions[index]!;
      expect(shown(element.slug)).toEqual({ left: position.left, top: position.top, height: position.height });
    });
  });

  // Several elements saved one after another arrive one by one at the head of a
  // feed seen from its top (SPEC_GRID_LAYOUT_READINESS.md, К6). The columns
  // the feed remembered stacked them in the first column, each new one over
  // the one before, while a reopened feed reads them left to right.
  it("stands elements that arrive one by one at the head of a feed seen from its top as a reopened feed does", async () => {
    let elements = Array.from({ length: 12 }, (_, index) => picture(index + 1));
    const feed = await show(elements);

    for (const id of [101, 102, 103, 104]) {
      elements = [picture(id), ...elements];
      await feed.update(elements);
    }

    const reopened = computeMasonryLayout(elements.map(freshHeight), FEED_WIDTH, FEED_COLUMN_MIN_WIDTH_PX, GAP);
    elements.forEach((element, index) => {
      const position = reopened.positions[index]!;
      expect(shown(element.slug)).toEqual({ left: position.left, top: position.top, height: position.height });
    });
    // The newest elements read left to right across the first row.
    expect(elements.slice(0, 3).map((element) => shown(element.slug).top)).toEqual([0, 0, 0]);
  });

  // What the user saw while saving and merging: elements slid in from below
  // (08.12.2026). The kept columns moved the first column down for each saved
  // element, and up from below the feed for the merged ones that left. At the
  // top the feed stands at once as a reopened feed does (К6, К3).
  it("slides no element when elements are saved and merged at the head of a feed seen from its top", async () => {
    const animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
    try {
      let elements = Array.from({ length: 12 }, (_, index) => picture(index + 1));
      const feed = await show(elements);

      for (const id of [101, 102, 103]) {
        elements = [picture(id), ...elements];
        await feed.update(elements);
      }
      // Merge: the merged element stands first, the elements it was made of leave.
      elements = [picture(104, 0), ...elements.slice(3)];
      await feed.update(elements);

      expect(animate).not.toHaveBeenCalled();
      const reopened = computeMasonryLayout(elements.map(freshHeight), FEED_WIDTH, FEED_COLUMN_MIN_WIDTH_PX, GAP);
      elements.forEach((element, index) => {
        const position = reopened.positions[index]!;
        expect(shown(element.slug)).toEqual({ left: position.left, top: position.top, height: position.height });
      });
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });

  it("moves the elements up when an element leaves, each in the column it stood in", async () => {
    const elements = Array.from({ length: 12 }, (_, index) => picture(index + 1));
    const feed = await show(elements);
    const before = new Map(elements.map((element) => [element.slug, shown(element.slug)]));

    const gone = elements[4]!;
    await feed.update(elements.filter((element) => element !== gone));

    const left = before.get(gone.slug)!;
    expect(document.querySelector(`[data-feed-grid-item-slug="${gone.slug}"]`)).toBeNull();
    for (const element of elements) {
      if (element === gone) continue;
      const stood = before.get(element.slug)!;
      const under = stood.left === left.left && stood.top > left.top;
      expect(shown(element.slug)).toEqual({
        left: stood.left,
        top: under ? stood.top - left.height - GAP : stood.top,
        height: stood.height,
      });
    }
  });

  it("keeps its layout key for rows read again unchanged, and changes it with an element", async () => {
    const elements = Array.from({ length: 6 }, (_, index) => picture(index + 1));
    const feed = await show(elements);
    const key = () => window.__MINE_FEED_SCROLL_DEBUG__?.layoutGenerationKey;
    const first = key();
    expect(first).toBeTruthy();

    await feed.update(reconcileElements(elements, structuredClone(elements)));
    expect(key()).toBe(first);

    const changed = reconcileElements(elements, elements.map((element) => (element.id === 3 ? picture(3, 0) : structuredClone(element))));
    await feed.update(changed);
    const second = key();
    expect(second).not.toBe(first);

    await feed.update([...changed, picture(7)]);
    expect(key()).not.toBe(second);
  });
});
