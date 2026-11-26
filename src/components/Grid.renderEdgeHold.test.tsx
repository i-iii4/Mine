// The render window's edge ahead of the scroll over a page that arrives
// (SPEC_FEED_SCROLL_PERFORMANCE.md, «Край окна отрисовки впереди»).
//
// A fast scroll pushes the edge far ahead; as the scroll slows down the window
// shrinks and the edge is held where it reached. A page added to the end of
// the feed moves no card, so the cards mounted up to the held edge stay
// mounted. Another collection or another order lays the feed out anew and
// starts without the hold. Card is replaced by a plain element, as in
// Grid.feedGrowth.test.tsx.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import type { LightElement } from "@/types";

vi.mock("./Card", async () => {
  const React = await import("react");
  const Card = React.memo(function MockCard(props: { block: { slug: string } }) {
    return React.createElement("div", { "data-block-slug": props.block.slug });
  });
  const CardSkeleton = function MockCardSkeleton(props: { block: { slug: string } }) {
    return React.createElement("div", { "data-block-slug": props.block.slug });
  };
  return { Card, CardSkeleton };
});

import { Grid } from "./Grid";
import { FEED_SCROLL_WINDOW_VELOCITY_QUANTUM_PX } from "@/lib/feedScrollReadiness";
import { lightBlock } from "@/test/blocks";

const FEED_WIDTH = 760;
const VIEWPORT_HEIGHT = 900;
const FRAME_MS = 16;
/** The window ahead of a slow scroll: three quarters of the viewport and one
 *  step for the velocity. */
const SLOW_RUNWAY_PX = VIEWPORT_HEIGHT * 0.75 + FEED_SCROLL_WINDOW_VELOCITY_QUANTUM_PX;

function picture(id: number): LightElement {
  return lightBlock({
    id,
    slug: `block-${id}`,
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
  onBlockClick: vi.fn(),
  onToggleTag: vi.fn(),
  onCreateAndAssign: vi.fn(),
  onLoadBlockTags: vi.fn(async (slugs: string[]) => new Map(slugs.map((slug) => [slug, ["test"]]))),
  onBatchSetTag: vi.fn(),
  onCreateAndAssignBatch: vi.fn(),
  onPrepareDeleteSelectedBlocks: vi.fn(async (slugs: string[]) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })),
  onDeleteSelectedBlocks: vi.fn(async () => undefined),
  onMergeSelectedBlocks: vi.fn(),
  onRequestRename: vi.fn(),
  onRequestDelete: vi.fn(),
};

function scroller(): HTMLElement {
  const element = document.querySelector<HTMLElement>("[data-grid-scroll]");
  if (!element) throw new Error("the feed has no scroll area");
  return element;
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

/** The furthest top of a mounted card, in the feed's content. */
function mountedEdge(): number {
  let edge = -Infinity;
  for (const element of document.querySelectorAll<HTMLElement>("[data-feed-grid-item]")) {
    edge = Math.max(edge, Number(element.dataset.feedGridItemTop));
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
    const view = render(<Grid {...BASE_PROPS} currentTag={currentTag} blocks={firstPage} />);
    await flushAsync();
    const scrollTop = await flingThenSlow();
    const heldEdge = mountedEdge();
    // The hold is what keeps these cards: the slow scroll's window ends sooner.
    expect(heldEdge).toBeGreaterThan(scrollTop + VIEWPORT_HEIGHT + SLOW_RUNWAY_PX + 200);
    return { view, scrollTop, heldEdge };
  }

  it("keeps the cards mounted up to the held edge when a page arrives", async () => {
    const { view, scrollTop, heldEdge } = await heldFeed("hold");
    await act(async () => {
      view.rerender(<Grid {...BASE_PROPS} currentTag="hold" blocks={[...firstPage, ...nextPage]} />);
    });
    await flushAsync();
    await scrollTo(scrollTop + 1);
    expect(mountedEdge()).toBeGreaterThanOrEqual(heldEdge);
  });

  it("starts another collection without the hold", async () => {
    const { view, scrollTop, heldEdge } = await heldFeed("hold");
    await act(async () => {
      view.rerender(<Grid {...BASE_PROPS} currentTag="another" blocks={firstPage} />);
    });
    await flushAsync();
    await scrollTo(scrollTop + 1);
    expect(mountedEdge()).toBeLessThan(heldEdge);
  });

  it("starts another order without the hold", async () => {
    const { view, scrollTop, heldEdge } = await heldFeed("hold");
    // The last two cards change places: the cards on the page keep theirs,
    // so the scroll stays where it was.
    const reordered = [...firstPage.slice(0, -2), firstPage[199]!, firstPage[198]!];
    await act(async () => {
      view.rerender(<Grid {...BASE_PROPS} currentTag="hold" blocks={reordered} />);
    });
    await flushAsync();
    await scrollTo(scrollTop + 1);
    expect(mountedEdge()).toBeLessThan(heldEdge);
  });
});
