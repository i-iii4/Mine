// The render window's edge ahead of the scroll over a page that arrives
// (SPEC_FEED_SCROLL_PERFORMANCE.md, «Край окна отрисовки впереди»).
//
// A fast scroll pushes the edge far ahead; as the scroll slows down the window
// shrinks and the edge is held where it reached. A page added to the end of
// the feed moves no element, so the elements mounted up to the held edge stay
// mounted. Another collection or another order lays the feed out anew and
// starts without the hold. `FeedElement` is replaced by a plain node, as in
// Grid.feedGrowth.test.tsx.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import type { LightElement } from "@/types";

vi.mock("./FeedElement", async () => {
  const React = await import("react");
  const FeedElement = React.memo(function MockElement(props: { element: { slug: string } }) {
    return React.createElement("div", { "data-element-slug": props.element.slug });
  });
  const ElementSkeleton = function MockElementSkeleton(props: { element: { slug: string } }) {
    return React.createElement("div", { "data-element-slug": props.element.slug });
  };
  return { FeedElement, ElementSkeleton };
});

import { Grid } from "./Grid";
import { FEED_SCROLL_WINDOW_VELOCITY_QUANTUM_PX } from "@/lib/feedScrollReadiness";
import { lightElement } from "@/test/elements";

const FEED_WIDTH = 760;
const VIEWPORT_HEIGHT = 900;
const FRAME_MS = 16;
/** The window ahead of a slow scroll: three quarters of the viewport and one
 *  step for the velocity. */
const SLOW_RUNWAY_PX = VIEWPORT_HEIGHT * 0.75 + FEED_SCROLL_WINDOW_VELOCITY_QUANTUM_PX;

function picture(id: number): LightElement {
  return lightElement({
    id,
    slug: `element-${id}`,
    frontmatter_type: "image",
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
      preview_width: 640,
      preview_height: 480,
      tiles: [],
      overflow_count: 0,
    }),
  });
}

class MockResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element): void {
    const contentRect = {
      width: FEED_WIDTH, height: VIEWPORT_HEIGHT, top: 0, left: 0,
      right: FEED_WIDTH, bottom: VIEWPORT_HEIGHT, x: 0, y: 0, toJSON: () => ({}),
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
  });
  await act(async () => {
    vi.advanceTimersByTime(FRAME_MS);
    await Promise.resolve();
  });
}

const BASE_PROPS = {
  vaultPath: "/tmp/vault",
  tags: [],
  scrollToTop: 0,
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

function scroller(): HTMLElement {
  const node = document.querySelector<HTMLElement>("[data-grid-scroll]");
  if (!node) throw new Error("the feed has no scroll area");
  return node;
}

/** The feed scrolled to `scrollTop` in one frame. */
async function scrollTo(scrollTop: number): Promise<void> {
  await act(async () => {
    scroller().scrollTop = scrollTop;
    scroller().dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(FRAME_MS);
    await Promise.resolve();
  });
}

/** The furthest top of a mounted element, in the feed's content. */
function mountedEdge(): number {
  let edge = -Infinity;
  for (const node of document.querySelectorAll<HTMLElement>("[data-feed-grid-item]")) {
    edge = Math.max(edge, Number(node.dataset.feedGridItemTop));
  }
  return edge;
}

/** A fast scroll down to 6 000 px, then a slow one until the window ahead
 *  is that of a slow scroll. Returns where the scroll stands. */
async function flingThenSlow(): Promise<number> {
  let scrollTop = 0;
  for (let frame = 0; frame < 30; frame += 1) {
    scrollTop += 200;
    await scrollTo(scrollTop);
  }
  for (let frame = 0; frame < 30; frame += 1) {
    scrollTop += 1;
    await scrollTo(scrollTop);
    if (window.__MINE_FEED_SCROLL_DEBUG__?.renderWindowPx.forward === SLOW_RUNWAY_PX) break;
  }
  expect(window.__MINE_FEED_SCROLL_DEBUG__?.renderWindowPx.forward).toBe(SLOW_RUNWAY_PX);
  return scrollTop;
}

beforeEach(() => {
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  Element.prototype.scrollTo = vi.fn();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the render window's edge ahead over a changing feed", () => {
  const firstPage = Array.from({ length: 200 }, (_, index) => picture(index + 1));
  const nextPage = Array.from({ length: 200 }, (_, index) => picture(index + 201));

  async function heldFeed(currentTag: string) {
    const view = render(<Grid {...BASE_PROPS} currentTag={currentTag} elements={firstPage} />);
    await flushAsync();
    const scrollTop = await flingThenSlow();
    const heldEdge = mountedEdge();
    // The hold is what keeps these elements: the slow scroll's window ends sooner.
    expect(heldEdge).toBeGreaterThan(scrollTop + VIEWPORT_HEIGHT + SLOW_RUNWAY_PX + 200);
    return { view, scrollTop, heldEdge };
  }

  it("keeps the elements mounted up to the held edge when a page arrives", async () => {
    const { view, scrollTop, heldEdge } = await heldFeed("hold");
    await act(async () => {
      view.rerender(<Grid {...BASE_PROPS} currentTag="hold" elements={[...firstPage, ...nextPage]} />);
    });
    await flushAsync();
    await scrollTo(scrollTop + 1);
    expect(mountedEdge()).toBeGreaterThanOrEqual(heldEdge);
  });

  it("starts another collection without the hold", async () => {
    const { view, scrollTop, heldEdge } = await heldFeed("hold");
    await act(async () => {
      view.rerender(<Grid {...BASE_PROPS} currentTag="another" elements={firstPage} />);
    });
    await flushAsync();
    await scrollTo(scrollTop + 1);
    expect(mountedEdge()).toBeLessThan(heldEdge);
  });

  it("starts another order without the hold", async () => {
    const { view, scrollTop, heldEdge } = await heldFeed("hold");
    // The last two elements change places: the elements on the page keep theirs,
    // so the scroll stays where it was.
    const reordered = [...firstPage.slice(0, -2), firstPage[199]!, firstPage[198]!];
    await act(async () => {
      view.rerender(<Grid {...BASE_PROPS} currentTag="hold" elements={reordered} />);
    });
    await flushAsync();
    await scrollTo(scrollTop + 1);
    expect(mountedEdge()).toBeLessThan(heldEdge);
  });
});
