import { readFileSync } from "node:fs";
// Grid integration test — reproduces the "elements collapse after save / on
// channel revisit" bug described in the debugging session of 2026-04-13.
//
// Methodology: drive the real <Grid> component in jsdom, mock only the
// layout-observation primitives (ResizeObserver, getBoundingClientRect),
// let the full state machine (heightsMap, heightsReady, allHeightsPresent,
// layoutCache) run as it does in production.
//
// Success criterion: after adding a new element to the elements prop, every
// rendered element's position must have height > 0, and no two elements in the
// same column may have top coordinates that overlap.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, fireEvent, screen, within } from "@testing-library/react";
import {
  Grid,
  selectActiveHeavyPlaybackSlugs,
  FEED_HEAVY_MAX_ACTIVE,
  FEED_HEAVY_HYSTERESIS_FRACTION,
  type HeavyPlaybackCandidate,
} from "./Grid";
import {
  computeMasonryLayout,
  getMasonryColumnWidth,
  type MasonryLayout,
} from "@/lib/masonryLayout";
import { computeElementHeight } from "@/lib/elementHeight";
import { reloadFeedDisplay, setFeedTextPart } from "@/lib/feedDisplay";
import { WITHOUT_NAME } from "@/test/textParts";
import { HOVER_INTENT } from "@/lib/hoverIntent";
import { menuBadgeNodeOf } from "./ElementHoverMenu";
import { commandById, setCommandOverrides } from "@/lib/commandRegistry";
import { EDIT_MENU_EVENT, hearEditMenu } from "@/lib/editMenu";
import { useOfferedBarCommands, type OfferedEntry } from "@/lib/barCommands";
import {
  getElementSelectionSummary,
  isRowConnectedToHoveredElement,
  resetCollectionHover,
  setCollectionMemberships,
  setHoveredCollectionRow,
} from "@/lib/collectionHover";
import type { ComponentProps } from "react";
import type { FeedKeyboardFocus } from "@/hooks/useSidebarKeyboardFocus";
import type { DeleteElementMedia, DeleteElementsPlan, LightElement } from "@/types";
import { lightElement } from "@/test/elements";
import { MOTION_MOVE_EASE, MOTION_MOVE_MS } from "@/lib/motion";
import { setMotionLevel } from "@/test/motionLevel";

// What the bottom bar is offered by the feed (src/lib/barCommands.ts).
const bar: { entries: ReadonlyMap<string, OfferedEntry> } = { entries: new Map() };
function BarProbe() {
  bar.entries = useOfferedBarCommands();
  return null;
}
const barEntries = () => [...bar.entries.keys()].sort();

// These constants must match the ones in Grid.tsx. If Grid.tsx changes
// them, this test must be updated in lockstep — but since the test's
// entire purpose is to verify Grid produces positions consistent with
// a fresh buildLayout, the values must match.
const TEST_COLUMN_MIN_WIDTH = 220;
const TEST_GAP = 32;
// The feed's top inset follows the same spacing token as the gap.
const TEST_TOP_INSET = TEST_GAP;
// Two columns as wide as a 280-px feed once had in its single column: the
// feed never has fewer than two (SPEC_GRID.md, «Число колонок»), so a row of
// two elements here stands where one element stood there.
const TWO_COLUMNS_OF_280 = 2 * 280 + TEST_GAP;

// ─── Test fixtures ──────────────────────────────────────────────────────────

function makeElement(id: number, overrides: Partial<LightElement> = {}): LightElement {
  return lightElement({
    id,
    slug: `element-${id}`,
    element_kind: "article",
    title: `Element ${id}`,
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: `Body text for element ${id}`,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    collections: [],
    feed_playback: null,
    ...overrides,
  });
}

/// A video as a capture saves it: its file, its poster, no words of its own.
function makeVideoElement(id: number, overrides: Partial<LightElement> = {}): LightElement {
  return makeElement(id, {
    element_kind: "media",
    title: null,
    body: "",
    media_file: `clip-${id}.mp4`,
    preview_manifest: JSON.stringify({
      kind: "video_poster",
      primary_preview_path: `element-${id}.jpg`,
      width: 1280,
      height: 720,
      preview_width: 640,
      preview_height: 360,
      tiles: [
        {
          source_path: `clip-${id}.mp4`,
          preview_path: `element-${id}.jpg`,
          width: 1280,
          height: 720,
          preview_width: 640,
          preview_height: 360,
          is_video: true,
          is_video_poster: true,
        },
      ],
      overflow_count: 0,
    }),
    collections: [],
    feed_playback: JSON.stringify({
      kind: "single_video",
      source_path: `clip-${id}.mp4`,
      poster_preview_path: `element-${id}.jpg`,
      width: 1280,
      height: 720,
      container: "mp4",
      profile: "standard",
    }),
    ...overrides,
  });
}

/// A picture as a capture saves it: its file, its preview, no words of its own.
function makeImageElement(id: number, overrides: Partial<LightElement> = {}): LightElement {
  return makeElement(id, {
    element_kind: "media",
    title: null,
    body: "",
    media_file: `image-${id}.jpg`,
    width: 1000,
    height: 1000,
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: `image-${id}.jpg`,
      width: 1000,
      height: 1000,
      // A ready manifest carries the artifact's own geometry — the source is
      // 1000x1000, the generated preview is the same shape at 640px.
      preview_width: 640,
      preview_height: 640,
      tiles: [
        {
          source_path: `image-${id}.jpg`,
          preview_path: `image-${id}.jpg`,
          width: 1000,
          height: 1000,
          preview_width: 640,
          preview_height: 640,
          is_video: false,
          is_video_poster: false,
        },
      ],
      overflow_count: 0,
    }),
    ...overrides,
  });
}

function makeHeavyVideoElement(
  id: number,
  overrides: Partial<LightElement> = {},
): LightElement {
  const element = makeVideoElement(id, overrides);
  const playback = JSON.parse(element.feed_playback ?? "{}") as Record<string, unknown>;
  element.feed_playback = JSON.stringify({
    ...playback,
    profile: "heavy",
  });
  return element;
}

function makeArticleVideoElement(
  id: number,
  overrides: Partial<LightElement> = {},
): LightElement {
  return makeElement(id, {
    title: `Article video ${id}`,
    body: "Video preview text that continues below the media surface.",
    first_image: `clip-${id}.mp4`,
    media_urls: JSON.stringify([`clip-${id}.mp4`]),
    preview_manifest: JSON.stringify({
      kind: "video_poster",
      primary_preview_path: `element-${id}.jpg`,
      width: 1144,
      height: 720,
      preview_width: 572,
      preview_height: 360,
      tiles: [
        {
          source_path: `clip-${id}.mp4`,
          preview_path: `clip-${id}.jpg`,
          width: 1144,
          height: 720,
          preview_width: 572,
          preview_height: 360,
          is_video: true,
          is_video_poster: false,
        },
      ],
      overflow_count: 0,
    }),
    collections: [],
    feed_playback: JSON.stringify({
      kind: "single_video",
      source_path: `clip-${id}.mp4`,
      poster_preview_path: `element-${id}.jpg`,
      width: 1144,
      height: 720,
      container: "mp4",
      profile: "standard",
    }),
    ...overrides,
  });
}

// Deterministic per-element heights. Keyed by element id so that add/remove
// operations stay stable across rerenders.
const ELEMENT_HEIGHTS = new Map<number, number>();
const ELEMENT_HEIGHTS_BY_COLUMN_WIDTH = new Map<string, number>();

function setElementHeight(id: number, height: number): void {
  ELEMENT_HEIGHTS.set(id, height);
}

function resolveElementHeight(id: number, columnWidth?: number): number {
  if (columnWidth !== undefined && Number.isFinite(columnWidth)) {
    const byWidth = ELEMENT_HEIGHTS_BY_COLUMN_WIDTH.get(
      `${id}:${Math.round(columnWidth)}`,
    );
    if (byWidth !== undefined) return byWidth;
  }
  return ELEMENT_HEIGHTS.get(id) ?? 200;
}

function testColumnWidth(parentWidth: number): number {
  return getMasonryColumnWidth(parentWidth, TEST_COLUMN_MIN_WIDTH, TEST_GAP);
}

/** The layout a fresh computation gives the elements at this feed width. */
function freshLayout(elements: LightElement[], parentWidth: number): MasonryLayout {
  const columnWidth = testColumnWidth(parentWidth);
  const heights = elements.map((element) => computeElementHeight(element, columnWidth, null, "elements", WITHOUT_NAME));
  return computeMasonryLayout(heights, parentWidth, TEST_COLUMN_MIN_WIDTH, TEST_GAP);
}

/** The slugs of the elements that carry the feed's keyboard focus. */
function focusedSlugs(): string[] {
  return Array.from(
    document.querySelectorAll("[data-feed-grid-item-focused='true']"),
  ).map((node) => node.getAttribute("data-feed-grid-item-slug") ?? "?");
}

// ─── Environment mocks ─────────────────────────────────────────────────────

// Mock ResizeObserver so Grid's useEffect reports a non-zero parentWidth.
// jsdom has no layout engine, so clientWidth is 0 — we fire the observer
// callback synchronously with a fake contentRect.
let mockViewport = { width: 1200, height: 800 };
const resizeObservers = new Set<MockResizeObserver>();

class MockResizeObserver {
  private cb: ResizeObserverCallback;
  private el: Element | null = null;

  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }

  emit(): void {
    if (!this.el) return;
    const entry = {
      target: this.el,
      contentRect: {
        width: mockViewport.width,
        height: mockViewport.height,
        top: 0,
        left: 0,
        right: mockViewport.width,
        bottom: mockViewport.height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRectReadOnly,
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    } as unknown as ResizeObserverEntry;
    this.cb([entry], this as unknown as ResizeObserver);
  }

  observe(el: Element): void {
    this.el = el;
    resizeObservers.add(this);
    this.emit();
  }
  unobserve(): void {
    resizeObservers.delete(this);
    this.el = null;
  }
  disconnect(): void {
    resizeObservers.delete(this);
    this.el = null;
  }
}

function triggerResize(width: number, height: number = 800): void {
  mockViewport = { width, height };
  for (const observer of resizeObservers) {
    observer.emit();
  }
}

// Mock `Element.prototype.getBoundingClientRect`: when called on a MeasureFeedElement
// wrapper (identified by data-measure-id), return the fake height for that
// element. Other calls fall back to a zero rect (jsdom default).
const originalGetBCR = Element.prototype.getBoundingClientRect;
function mockGetBoundingClientRect(): void {
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const idAttr = this.getAttribute("data-measure-id");
    if (idAttr !== null) {
      const id = Number(idAttr);
      const width = parseFloat((this as HTMLElement).style.width || "0");
      const height = resolveElementHeight(id, width);
      return {
        width: 240,
        height,
        top: 0,
        left: 0,
        right: 240,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return {
      width: 0,
      height: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  };
}

// ─── Setup / teardown ──────────────────────────────────────────────────────

// The layout's own rules: the elements' names, a line to measure each, stay
// out (SPEC_FEED_DISPLAY.md, Д32).
beforeEach(() => {
  setFeedTextPart("name", false);
  ELEMENT_HEIGHTS.clear();
  ELEMENT_HEIGHTS_BY_COLUMN_WIDTH.clear();
  mockViewport = { width: 1200, height: 800 };
  resizeObservers.clear();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  mockGetBoundingClientRect();
  // jsdom does not implement `Element.scrollTo` — stub it out.
  Element.prototype.scrollTo = vi.fn();
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalGetBCR;
  vi.useRealTimers();
  window.localStorage.removeItem("mine.feed.text");
  reloadFeedDisplay();
});

// ─── Helpers ───────────────────────────────────────────────────────────────

interface RenderedPosition {
  slug: string;
  left: number;
  top: number;
  height: number;
}

/**
 * Read the currently-rendered visible elements and their absolute positions
 * from the DOM. Grid uses inline `transform: translate3d(left, top, 0)`
 * and inline `width` on the GridItem wrapper around each visible element.
 */
function readRenderedPositions(): RenderedPosition[] {
  const elements = Array.from(
    document.querySelectorAll("[data-element-slug]"),
  ) as HTMLElement[];
  return elements.map((node) => {
    const wrapper = node.closest("[data-feed-grid-item]") as HTMLElement;
    const transform = wrapper.style.transform || "";
    const match = transform.match(
      /translate3d\(\s*([^,]+)px\s*,\s*([^,]+)px\s*,/,
    );
    const slug = node.getAttribute("data-element-slug") ?? "?";
    // We do not have a reliable way to read the computed height back from
    // the DOM because Grid intentionally does not set a height on the
    // wrapper. Instead, we look up by slug via ELEMENT_HEIGHTS so the test
    // can reason about collision-free packing.
    const idMatch = slug.match(/^element-(\d+)$/);
    const id = idMatch ? Number(idMatch[1]) : -1;
    const height = parseFloat(wrapper.style.height || "0") || resolveElementHeight(id);
    return {
      slug,
      left: match ? parseFloat(match[1]!) : NaN,
      top: match ? parseFloat(match[2]!) : NaN,
      height,
    };
  });
}

function gridItemForSlug(slug: string): HTMLElement | null {
  const node = document.querySelector(`[data-element-slug="${slug}"]`);
  if (!node) return null;
  return node.closest("[data-feed-grid-item]") as HTMLElement | null;
}

/** Where a rendered element sits in the feed, from its wrapper's transform. */
function renderedTopOf(slug: string): number {
  const position = readRenderedPositions().find((item) => item.slug === slug);
  if (!position || !Number.isFinite(position.top)) throw new Error(`${slug} is not rendered`);
  return position.top;
}

/**
 * Wait for all pending microtasks, timers, and RAF callbacks to drain.
 * Drives the measurement pass (which awaits fonts) and any follow-up React
 * rerenders to completion.
 */
/** Settles the promises a press started: a plan read, a deletion. */
async function flushPromises(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  });
}

async function flushAsync(): Promise<void> {
  // Run any microtasks scheduled by React effects.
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
  // Let any follow-up effects (scroll-tick, visibility index) settle.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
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
  onLoadElementTags: vi.fn(async (slugs: string[]) => (
    new Map(slugs.map((slug) => [slug, ["test"]]))
  )),
  onBatchSetTag: vi.fn(),
  onCreateAndAssignBatch: vi.fn(),
  onPrepareDeleteSelectedElements: vi.fn(async (slugs: string[]) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })),
  onDeleteSelectedElements: vi.fn(async () => undefined),
  onMergeSelectedElements: vi.fn(),
  onRequestRename: vi.fn(),
  onRequestDelete: vi.fn(),
};

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("Grid — no collapse after add / revisit", () => {
  it("renders a centered italic placeholder for an empty channel", async () => {
    vi.useFakeTimers();
    const placeholderText = "Elements connected to this collection will appear here.";

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={[]} currentTag="empty-channel" />,
    );
    await flushAsync();

    const placeholder = screen.getByText(placeholderText);
    expect(placeholder.tagName).toBe("P");
    expect(placeholder).toHaveClass("italic");
    expect(placeholder).toHaveClass("text-center");
    expect(placeholder).not.toHaveClass("border-l");
    const placeholderContainer = placeholder.closest(
      "[data-grid-empty-channel-placeholder]",
    ) as HTMLElement | null;
    expect(placeholderContainer).toBeTruthy();
    expect(placeholderContainer).toHaveClass("grid");
    expect(placeholderContainer).toHaveClass("place-items-center");

    await act(async () => {
      rerender(<Grid {...BASE_PROPS} elements={[]} />);
    });
    await flushAsync();
    expect(screen.queryByText(placeholderText)).not.toBeInTheDocument();

    await act(async () => {
      rerender(
        <Grid
          {...BASE_PROPS}
          elements={[]}
          currentTag="empty-channel"
          routeSnapshotReady={false}
        />,
      );
    });
    await flushAsync();
    expect(screen.queryByText(placeholderText)).not.toBeInTheDocument();
  });

  it("renders initial elements with non-colliding positions", async () => {
    vi.useFakeTimers();

    const initialElements = [
      makeElement(1),
      makeElement(2),
      makeElement(3),
      makeElement(4),
    ];
    setElementHeight(1, 200);
    setElementHeight(2, 300);
    setElementHeight(3, 250);
    setElementHeight(4, 180);

    render(<Grid {...BASE_PROPS} elements={initialElements} />);
    await flushAsync();

    const positions = readRenderedPositions();
    expect(positions.length).toBe(4);

    // Sanity: every element has a parsed left/top.
    for (const p of positions) {
      expect(Number.isFinite(p.left)).toBe(true);
      expect(Number.isFinite(p.top)).toBe(true);
    }

    assertPositionsMatchFreshLayout(initialElements, positions, 1200);
  });

  // SPEC_GRID.md, «Число колонок» (user decision 16.10.2026): a feed too
  // narrow for two columns of 220 px keeps two narrower ones, and counts two
  // before its first measure as well.
  it("keeps two narrower columns in a narrow feed and never reports fewer", async () => {
    vi.useFakeTimers();
    const reported: number[] = [];
    const elements = [makeImageElement(9501), makeImageElement(9502), makeImageElement(9503)];
    mockViewport = { width: 0, height: 400 };

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        currentTag="two-columns"
        onColumnCountChange={(count) => reported.push(count)}
      />,
    );
    await flushAsync();
    expect(readRenderedPositions()).toEqual([]);
    expect(reported).toEqual([2]);

    act(() => {
      triggerResize(280, 400);
    });
    await flushAsync();

    const columnWidth = testColumnWidth(280);
    expect(columnWidth).toBeLessThan(TEST_COLUMN_MIN_WIDTH);
    const at = new Map(readRenderedPositions().map((position) => [position.slug, position]));
    expect(at.get("element-9501")).toMatchObject({ left: 0, top: 0 });
    expect(at.get("element-9502")).toMatchObject({ left: columnWidth + TEST_GAP, top: 0 });
    expect(at.get("element-9503")!.left).toBe(0);
    expect(at.get("element-9503")!.top).toBeGreaterThan(0);
    for (const element of elements) {
      expect(gridItemForSlug(element.slug)?.style.width).toBe(`${columnWidth}px`);
    }
    expect(reported).toEqual([2]);
  });

  it("publishes the scroll diagnostics and mounts only the render window", async () => {
    vi.useFakeTimers();

    const elements = Array.from({ length: 20 }, (_, index) => {
      const id = 9800 + index;
      setElementHeight(id, 260);
      return makeElement(id, {
        element_kind: "media",
        media_file: `source-${id}.png`,
        width: 1200,
        height: 800,
        preview_manifest: JSON.stringify({
          kind: "image",
          primary_preview_path: `preview-${id}.jpg`,
          width: 1200,
          height: 800,
          tiles: [
            {
              source_path: `source-${id}.png`,
              preview_path: `preview-${id}.jpg`,
              width: 1200,
              height: 800,
              is_video: false,
              is_video_poster: false,
            },
          ],
          overflow_count: 0,
        }),
      });
    });

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="scroll-readiness" />);

    act(() => {
      triggerResize(280, 400);
    });
    await flushAsync();

    const mountedItems = document.querySelectorAll("[data-feed-grid-item]").length;
    const debug = window.__MINE_FEED_SCROLL_DEBUG__;

    expect(debug).toBeTruthy();
    expect(debug?.mountedGridItems).toBe(mountedItems);
    expect(debug?.viewport?.mountedDomItemCount).toBe(mountedItems);
    expect(debug?.viewport?.blankViewportRisk).toBe(false);
    expect(debug?.priorityWindowPx.forward).toBeGreaterThan(
      debug?.renderWindowPx.forward ?? 0,
    );
    expect(mountedItems).toBeLessThan(elements.length);
  });

  it("renders a deterministic-ready deep-viewport element through the layout-readiness live gate", async () => {
    vi.useFakeTimers();
    const imageCompleteSpy = vi
      .spyOn(HTMLImageElement.prototype, "complete", "get")
      .mockReturnValue(false);

    try {
      const parentWidth = 280;
      const routeKey = "layout-readiness";
      const targetIndex = 80;
      const elements = Array.from({ length: 120 }, (_, index) => {
        const id = 9900 + index;
        setElementHeight(id, 280);
        return makeImageElement(id);
      });
      const target = elements[targetIndex]!;
      // Where the target stands, whatever the column count at this width:
      // many viewports down the feed.
      const targetTop = freshLayout(elements, parentWidth).positions[targetIndex]!.top;
      expect(targetTop).toBeGreaterThan(10 * 400);

      render(<Grid {...BASE_PROPS} elements={elements} currentTag={routeKey} />);

      act(() => {
        triggerResize(parentWidth, 400);
      });
      await flushMicrotasks();

      const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
      expect(scrollEl).toBeTruthy();

      act(() => {
        if (!scrollEl) return;
        scrollEl.scrollTop = targetTop;
        scrollEl.dispatchEvent(new Event("scroll"));
        vi.advanceTimersByTime(20);
      });
      await flushMicrotasks();

      const liveNode = document.querySelector(`[data-element-slug="${target.slug}"]`);
      const debug = window.__MINE_FEED_SCROLL_DEBUG__;

      expect(debug?.layout?.totalElementCount).toBe(elements.length);
      expect(debug?.layout?.maxVisibleIndex ?? -1).toBeGreaterThan(0);
      expect(debug?.viewport?.blankViewportRisk).toBe(false);
      expect(debug?.viewport?.domViewportItemCount ?? 0).toBeGreaterThan(0);
      expect(liveNode).toBeTruthy();
      expect(gridItemForSlug(target.slug)).toHaveAttribute(
        "data-feed-grid-item-slug",
        target.slug,
      );
    } finally {
      imageCompleteSpy.mockRestore();
    }
  });

  it("keeps the top feed inset inside the scroll content, not on the scrollport", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(8001), makeElement(8002)];
    setElementHeight(8001, 200);
    setElementHeight(8002, 220);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="top-inset" />);
    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    const layoutEl = document.querySelector("[data-grid-layout]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();
    expect(layoutEl).toBeTruthy();
    expect(scrollEl).not.toHaveClass("pt-16");
    expect(layoutEl?.style.marginTop).toBe("32px");
  });

  it("keeps the scrolled feed's top edge hard, with no band over the content", async () => {
    // SPEC_MOTION_LEVELS.md, user decision 9 of 12.11.2026.
    vi.useFakeTimers();

    const elements = Array.from({ length: 12 }, (_, index) => makeElement(8200 + index));
    elements.forEach((_element, index) => setElementHeight(8200 + index, 200 + index));

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="hard-edge" />);
    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement;
    const paddingBeforeScroll = scrollEl.style.paddingLeft;

    scrollEl.scrollTop = 600;
    fireEvent.scroll(scrollEl);
    await flushAsync();

    expect(scrollEl.style.paddingLeft).toBe(paddingBeforeScroll);
    expect(scrollEl.style.scrollbarGutter).toBe("stable");
    expect(scrollEl.style.maskImage).toBe("");
  });

  it("restores feed focus by slug and marks the GridItem without FeedElement focus props", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9101), makeElement(9102), makeElement(9103)];
    setElementHeight(9101, 200);
    setElementHeight(9102, 220);
    setElementHeight(9103, 240);

    const view = render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();
    // The element returns to the keyboard's focus only while the feed is worked
    // with the keyboard.
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await flushAsync();
    view.rerender(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        restoreFocusSlug="element-9102"
        restoreFocusSequence={1}
      />,
    );
    await flushAsync();

    const focused = document.querySelector(
      '[data-element-slug="element-9102"]',
    ) as HTMLElement | null;
    const focusedWrapper = gridItemForSlug("element-9102");
    const scroll = document.querySelector("[data-grid-scroll]");

    expect(focused).toBeTruthy();
    expect(focused).not.toHaveAttribute("data-feed-element-focused");
    expect(focused).not.toHaveClass("ring-2");
    expect(focusedWrapper?.style.height).toBe(
      `${computeElementHeight(elements[1]!, testColumnWidth(1200), null, "elements", WITHOUT_NAME)}px`,
    );
    expect(scroll).toHaveAttribute("data-feed-grid-focus-mode", "true");
    expect(focusedWrapper).toHaveAttribute("data-feed-grid-item-focused", "true");
    expect(focusedWrapper?.querySelector("[data-feed-grid-focus-frame]")).toBeNull();
  });

  it("lands an element closed with the pointer unlit", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9111), makeElement(9112)];
    setElementHeight(9111, 200);
    setElementHeight(9112, 220);

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        restoreFocusSlug="element-9112"
        restoreFocusSequence={1}
      />,
    );
    await flushAsync();

    expect(gridItemForSlug("element-9112")).not.toHaveAttribute("data-feed-grid-item-focused", "true");
    expect(document.querySelector("[data-grid-scroll]")).not.toHaveAttribute("data-feed-grid-focus-mode", "true");
  });

  it("uses the same content-box width source on mount and ResizeObserver updates", async () => {
    vi.useFakeTimers();

    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    const clientHeightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );

    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return (this as HTMLElement).hasAttribute("data-grid-scroll") ? 1064 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).hasAttribute("data-grid-scroll") ? 800 : 0;
      },
    });

    try {
      const elements = [
        makeImageElement(9701),
        makeImageElement(9702),
        makeImageElement(9703),
      ];

      render(<Grid {...BASE_PROPS} elements={elements} currentTag="content-width" />);
      await flushAsync();

      const firstWrapper = gridItemForSlug("element-9701");
      expect(firstWrapper?.style.width).toBe(`${testColumnWidth(1000)}px`);

      act(() => {
        triggerResize(1000, 800);
      });
      await flushAsync();

      expect(firstWrapper?.style.width).toBe(`${testColumnWidth(1000)}px`);
    } finally {
      if (clientWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidthDescriptor);
      } else {
        delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
      }
      if (clientHeightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeightDescriptor);
      } else {
        delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
      }
    }
  });

  it("owns arrow-key navigation in Grid and uses layout positions instead of DOM rectangles", async () => {
    vi.useFakeTimers();

    const elements = [
      makeElement(9201),
      makeElement(9202),
      makeElement(9203),
      makeElement(9204),
      makeElement(9205),
    ];
    setElementHeight(9201, 200);
    setElementHeight(9202, 220);
    setElementHeight(9203, 240);
    setElementHeight(9204, 260);
    setElementHeight(9205, 200);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    const firstFocusedWrapper = gridItemForSlug("element-9201");
    expect(firstFocusedWrapper).toHaveAttribute("data-feed-grid-item-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    const nextFocusedWrapper = gridItemForSlug("element-9205");
    expect(nextFocusedWrapper).toHaveAttribute("data-feed-grid-item-focused", "true");
  });

  it("shows the Command-K badge on feed keyboard focus and opens the focused element overflow menu", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9251), makeElement(9252)];
    setElementHeight(9251, 200);
    setElementHeight(9252, 220);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    const focusedWrapper = gridItemForSlug("element-9251");
    expect(focusedWrapper).toHaveAttribute("data-feed-grid-item-focused", "true");
    const actionBadge = focusedWrapper?.querySelector<HTMLElement>("[data-feed-grid-action-badge]");
    expect(actionBadge).toHaveTextContent("⌘K");
    // The last of the element's top right row, on the buttons' own inset and gap,
    // after them, so they stand to its left (SPEC_ELEMENT_STATES.md, С8.8).
    const topRow = actionBadge?.parentElement;
    expect(topRow).toHaveAttribute("data-element-top-row");
    expect(topRow).toHaveClass("absolute", "right-2", "top-2", "flex", "gap-1");
    expect(topRow?.lastElementChild).toBe(actionBadge);
    expect(topRow?.firstElementChild).toHaveAttribute("data-element-hover-more-action");

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await flushAsync();

    expect(screen.getByText("Rename…")).toBeInTheDocument();
    // The menu comes out of the badge: the trigger finds it from inside the element.
    const trigger = focusedWrapper?.querySelector<HTMLElement>('[aria-label="Element actions"]');
    expect(menuBadgeNodeOf(trigger!)).toBe(actionBadge);
    // Keyboard use shows the chord alone, with its menu open too (С8.8), and the
    // element stays lifted (С8.5).
    expect(
      focusedWrapper?.querySelector("[data-element-hover-more-action]"),
    ).toHaveClass("opacity-0", "pointer-events-none");
    expect(
      focusedWrapper?.querySelector("[data-feed-element-frame]"),
    ).toHaveAttribute("data-element-lift-pinned");

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await flushAsync();

    expect(screen.queryByText("Rename…")).not.toBeInTheDocument();
  });

  it("leaves Command-K to a dialog or a text field above the focused element (Г4.2)", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9253), makeElement(9254)];
    setElementHeight(9253, 200);
    setElementHeight(9254, 220);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9253")).toHaveAttribute("data-feed-grid-item-focused", "true");

    // A modal above the feed — the search overlay — holds the keyboard.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogInput = document.createElement("input");
    const dialogButton = document.createElement("button");
    dialog.append(dialogInput, dialogButton);
    // A text field outside any dialog.
    const looseInput = document.createElement("input");
    document.body.append(dialog, looseInput);
    try {
      for (const target of [dialogInput, dialogButton, looseInput]) {
        target.focus();
        fireEvent.keyDown(target, { key: "k", metaKey: true });
        await flushAsync();
        expect(screen.queryByText("Rename…")).not.toBeInTheDocument();
      }
    } finally {
      dialog.remove();
      looseInput.remove();
    }

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await flushAsync();
    expect(screen.getByText("Rename…")).toBeInTheDocument();
  });

  it("keeps the keyboard-opened menu anchor visually pinned while pointer hover moves elsewhere", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9256), makeElement(9257), makeElement(9258)];
    setElementHeight(9256, 200);
    setElementHeight(9257, 220);
    setElementHeight(9258, 240);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    const gridScroll = document.querySelector("[data-grid-scroll]") as HTMLElement;
    const anchorWrapper = gridItemForSlug("element-9256");
    const pointerWrapper = gridItemForSlug("element-9257");
    expect(anchorWrapper).toBeTruthy();
    expect(pointerWrapper).toBeTruthy();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await flushAsync();

    expect(screen.getByText("Rename…")).toBeInTheDocument();
    expect(anchorWrapper).toHaveAttribute("data-feed-grid-item-focused", "true");

    fireEvent.pointerMove(pointerWrapper!, {
      clientX: 260,
      clientY: 180,
      movementX: 1,
      movementY: 0,
      pointerId: 1,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "pointer");
    expect(gridScroll).toHaveAttribute("data-feed-grid-focus-mode", "true");
    expect(anchorWrapper).toHaveAttribute("data-feed-grid-item-focused", "true");
    expect(anchorWrapper?.querySelector("[data-feed-grid-action-badge]")).toHaveTextContent("⌘K");
    expect(
      anchorWrapper?.querySelector("[data-element-hover-more-action]"),
    ).toHaveClass("opacity-0");
    expect(
      anchorWrapper?.querySelector("[data-element-hover-bottom-actions]"),
    ).not.toHaveClass("group-hover:opacity-100");
    expect(
      pointerWrapper?.querySelector("[data-element-hover-more-action]"),
    ).toHaveClass("group-hover:opacity-100");
    expect(screen.getByText("Rename…")).toBeInTheDocument();
  });

  it("does not let stationary pointer hover compete with feed keyboard focus", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9261), makeElement(9262), makeElement(9263)];
    setElementHeight(9261, 200);
    setElementHeight(9262, 220);
    setElementHeight(9263, 240);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    const gridScroll = document.querySelector("[data-grid-scroll]") as HTMLElement;
    const firstWrapper = gridItemForSlug("element-9261");
    const secondWrapper = gridItemForSlug("element-9262");
    expect(firstWrapper).toBeTruthy();
    expect(secondWrapper).toBeTruthy();

    fireEvent.pointerMove(firstWrapper!, { clientX: 120, clientY: 160, pointerId: 1 });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "pointer");
    expect(firstWrapper?.querySelector("[data-element-hover-more-action]")).toHaveClass("group-hover:opacity-100");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "keyboard");
    expect(
      document.querySelector("[data-feed-grid-item-focused='true']"),
    ).toBeTruthy();
    expect(
      document.querySelector("[data-element-hover-more-action]"),
    ).not.toHaveClass("group-hover:opacity-100");

    fireEvent.pointerMove(secondWrapper!, { clientX: 120, clientY: 160, pointerId: 1 });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "keyboard");
    expect(
      document.querySelector("[data-element-hover-more-action]"),
    ).not.toHaveClass("group-hover:opacity-100");

    fireEvent.pointerMove(secondWrapper!, { clientX: 121, clientY: 160, pointerId: 1 });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "pointer");
    expect(secondWrapper?.querySelector("[data-element-hover-more-action]")).toHaveClass("group-hover:opacity-100");
    expect(document.querySelector("[data-feed-grid-item-focused='true']")).toBeNull();
  });

  it("does not let a first stationary pointermove claim the feed after keyboard focus", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9271), makeElement(9272), makeElement(9273)];
    setElementHeight(9271, 200);
    setElementHeight(9272, 220);
    setElementHeight(9273, 240);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    const gridScroll = document.querySelector("[data-grid-scroll]") as HTMLElement;
    const secondWrapper = gridItemForSlug("element-9272");
    expect(secondWrapper).toBeTruthy();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "keyboard");

    fireEvent.pointerMove(secondWrapper!, {
      clientX: 220,
      clientY: 180,
      movementX: 0,
      movementY: 0,
      pointerId: 1,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "keyboard");
    expect(
      secondWrapper?.querySelector("[data-element-hover-more-action]"),
    ).not.toHaveClass("group-hover:opacity-100");

    fireEvent.pointerMove(secondWrapper!, {
      clientX: 221,
      clientY: 180,
      movementX: 1,
      movementY: 0,
      pointerId: 1,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridScroll).toHaveAttribute("data-feed-grid-interaction-mode", "pointer");
    expect(secondWrapper?.querySelector("[data-element-hover-more-action]")).toHaveClass("group-hover:opacity-100");
  });

  it("resynchronizes arrow-key navigation to the current viewport after manual scroll", async () => {
    vi.useFakeTimers();

    // Elements of one height stand in rows of `columnCount`.
    const elements = Array.from({ length: 8 }, (_, index) => makeElement(9401 + index));
    for (const element of elements) {
      setElementHeight(element.id, 200);
    }

    render(<Grid {...BASE_PROPS} elements={elements} />);

    act(() => {
      triggerResize(280, 300);
    });
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(focusedSlugs()).toEqual(["element-9401"]);

    // The first element of the third row: two rows below the focused element, past
    // the element under it, where the next arrow would go from a focus on screen.
    const layout = freshLayout(elements, 280);
    const thirdRow = layout.positions[2 * layout.columnCount]!;
    const target = elements[thirdRow.index]!;
    expect(thirdRow.column).toBe(0);

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();

    // The third row at the top: the focused element and the one under it are
    // out of the viewport.
    act(() => {
      if (scrollEl) {
        scrollEl.scrollTop = TEST_TOP_INSET + thirdRow.top;
        scrollEl.dispatchEvent(new Event("scroll"));
      }
    });
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(focusedSlugs()).toEqual([target.slug]);
  });

  // SPEC_GRID_LAYOUT_READINESS.md, К1, К3: an element that grows within the same
  // view keeps every element in its column, moves only the elements under it, and
  // the move is marked smooth; a new width lays the feed out anew, at once.
  // The pictures have no preview yet: their envelopes take the shape their
  // rows declare (SPEC_ELEMENT_MEDIA_GEOMETRY.md), and the first one's grows.
  it("keeps the columns when an element grows, and moves only its own column smoothly", async () => {
    vi.useFakeTimers();
    // jsdom has no Web Animations: record which elements are moved.
    const moved: string[] = [];
    const animate = vi.fn(function (this: HTMLElement) {
      moved.push(this.getAttribute("data-feed-grid-item-slug") ?? "?");
      return {} as Animation;
    });
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
    const sizes: Array<[number, number]> = [
      [1000, 500], [800, 600], [900, 900], [600, 800], [1000, 700],
      [700, 700], [800, 500], [600, 900], [900, 600],
    ];
    const picture = (id: number, [width, height]: [number, number]) => makeElement(id, {
      element_kind: "media",
      title: null,
      body: "",
      media_file: `p${id}.jpg`,
      width,
      height,
    });
    const elements = sizes.map((size, index) => picture(9800 + index, size));

    const { rerender } = render(<Grid {...BASE_PROPS} elements={elements} currentTag="grow" />);
    act(() => {
      triggerResize(900, 4000);
    });
    await flushAsync();
    const before = new Map(readRenderedPositions().map((position) => [position.slug, position]));
    expect(before.size).toBe(9);

    // The first picture turns out portrait: its envelope grows.
    rerender(
      <Grid
        {...BASE_PROPS}
        elements={elements.map((element, index) => (index === 0 ? picture(9800, [500, 1000]) : element))}
        currentTag="grow"
      />,
    );
    await flushAsync();
    const after = new Map(readRenderedPositions().map((position) => [position.slug, position]));
    const grown = after.get("element-9800")!.height - before.get("element-9800")!.height;
    expect(grown).toBeGreaterThan(0);
    const grownLeft = before.get("element-9800")!.left;
    let movedCount = 0;
    for (const [slug, was] of before) {
      const now = after.get(slug)!;
      expect(now.left).toBe(was.left);
      if (slug !== "element-9800" && was.left === grownLeft) {
        expect(now.top).toBe(was.top + grown);
        movedCount += 1;
      } else {
        expect(now.top).toBe(was.top);
      }
    }
    expect(movedCount).toBeGreaterThan(0);
    // Exactly the elements that shifted travel there; nothing else is touched.
    expect([...moved].sort()).toEqual(
      [...before.keys()]
        .filter((slug) => slug !== "element-9800" && before.get(slug)!.left === grownLeft)
        .sort(),
    );

    // A new width is a new view: laid out anew, nothing travels.
    moved.length = 0;
    act(() => {
      triggerResize(1200, 4000);
    });
    await flushAsync();
    expect(moved).toEqual([]);
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
  });

  // SPEC_MOTION_LEVELS.md, Л4, Л5: the elements' move and the insets' change
  // are Перемещение (РД1), by the level whoever changed the data (УД4,
  // п. 6): the elements through WAAPI by `roleMs`, the insets by the role's
  // tokens, which the level's rule of global.css sets.
  const INSETS = "padding-left var(--motion-move) var(--motion-move-ease), padding-right var(--motion-move) var(--motion-move-ease)";
  it.each([
    ["full", { duration: MOTION_MOVE_MS, easing: MOTION_MOVE_EASE }, INSETS],
    // Minimal changes no role's time: the elements move as in Full («Режимы»).
    ["minimal", { duration: MOTION_MOVE_MS, easing: MOTION_MOVE_EASE }, INSETS],
    ["off", null, INSETS],
  ] as const)("moves the shifted elements and the insets at the level %s by its time", async (level, move, inset) => {
    setMotionLevel(level);
    vi.useFakeTimers();
    const options: unknown[] = [];
    const animate = vi.fn((_keyframes: Keyframe[], timing: KeyframeAnimationOptions) => {
      options.push(timing);
      return {} as Animation;
    });
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
    const picture = (id: number, [width, height]: [number, number]) => makeElement(id, {
      element_kind: "media",
      title: null,
      body: "",
      media_file: `p${id}.jpg`,
      width,
      height,
    });
    const sizes: Array<[number, number]> = [[1000, 500], [800, 600], [900, 900], [600, 800], [1000, 700], [700, 700]];
    const elements = sizes.map((size, index) => picture(9850 + index, size));
    const { container, rerender } = render(<Grid {...BASE_PROPS} elements={elements} currentTag="level" />);
    act(() => {
      triggerResize(900, 4000);
    });
    await flushAsync();
    rerender(
      <Grid
        {...BASE_PROPS}
        elements={elements.map((element, index) => (index === 0 ? picture(9850, [500, 1000]) : element))}
        currentTag="level"
      />,
    );
    await flushAsync();
    if (move === null) {
      expect(animate).not.toHaveBeenCalled();
    } else {
      expect(options.length).toBeGreaterThan(0);
      for (const timing of options) expect(timing).toEqual(move);
    }
    const scroll = container.querySelector<HTMLElement>("[data-grid-scroll]")!;
    expect(scroll.style.transition).toBe(inset);
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
  });

  it("preserves the viewport anchor when elements are removed from different feed positions", async () => {
    vi.useFakeTimers();

    const elements = [
      makeElement(9601),
      makeElement(9602),
      makeElement(9603),
      makeElement(9604),
      makeElement(9605),
      makeElement(9606),
      makeElement(9607),
      makeElement(9608),
    ];
    for (const element of elements) {
      setElementHeight(element.id, 200);
    }

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={elements} currentTag="delete-anchor" />,
    );

    act(() => {
      triggerResize(280, 300);
    });
    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();

    act(() => {
      if (scrollEl) {
        scrollEl.scrollTop = 528;
        scrollEl.dispatchEvent(new Event("scroll"));
      }
    });
    await flushAsync();

    expect(gridItemForSlug("element-9603")).toBeTruthy();
    const anchorTopBefore = renderedTopOf("element-9603");

    rerender(
      <Grid
        {...BASE_PROPS}
        elements={elements.filter((element) => element.id !== 9601 && element.id !== 9605)}
        currentTag="delete-anchor"
      />,
    );
    await flushAsync();

    // The element above it left: the anchor moved up by that element and its gap,
    // and the viewport moved with it. The element below it changed nothing.
    const anchorShift = anchorTopBefore - renderedTopOf("element-9603");
    expect(anchorShift).toBeGreaterThan(0);
    expect(scrollEl?.scrollTop).toBe(528 - anchorShift);
    expect(gridItemForSlug("element-9603")).toBeTruthy();
  });

  it("keeps the viewport at the top when a batch of elements is inserted at the head", async () => {
    vi.useFakeTimers();

    // Two columns at 280px, a deep feed so there is room to scroll. The
    // viewport starts at the very top (scrollTop 0).
    const elements = Array.from({ length: 10 }, (_, index) => makeElement(9700 + index));
    for (const element of elements) {
      setElementHeight(element.id, 200);
    }

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={elements} currentTag="head-insert-anchor" />,
    );

    act(() => {
      triggerResize(280, 300);
    });
    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();
    expect(scrollEl?.scrollTop).toBe(0);

    // Prepend a full batch (>= columnCount) of new elements at the head, as a
    // clipper/import save does (feed is saved_at DESC). The viewport must stay at
    // the top to reveal them, not anchor the old first element and push the new rows
    // above the fold.
    const prepended = [
      makeElement(9690),
      makeElement(9691),
      makeElement(9692),
      ...elements,
    ];
    for (const element of prepended) {
      setElementHeight(element.id, 200);
    }
    rerender(
      <Grid {...BASE_PROPS} elements={prepended} currentTag="head-insert-anchor" />,
    );
    await flushAsync();

    expect(scrollEl?.scrollTop).toBe(0);
    expect(gridItemForSlug("element-9690")).toBeTruthy();
  });

  it("does not let stale keyboard focus override delete scroll anchoring", async () => {
    vi.useFakeTimers();

    // Elements of one height stand in rows of `columnCount`.
    const elements = Array.from({ length: 12 }, (_, index) => makeElement(9611 + index));
    for (const element of elements) {
      setElementHeight(element.id, 200);
    }
    // The first element of the third row is the one in view; the first element of
    // the second row, above the viewport and not the focused one, is deleted,
    // so the element in view moves up a row.
    const layout = freshLayout(elements, 280);
    const thirdRow = layout.positions[2 * layout.columnCount]!;
    const inView = elements[thirdRow.index]!;
    const deleted = elements[layout.columnCount]!;
    expect(thirdRow.column).toBe(0);
    const scrollTopBefore = TEST_TOP_INSET + thirdRow.top;

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={elements} currentTag="delete-keyboard-anchor" />,
    );

    act(() => {
      triggerResize(280, 300);
    });
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9611")).toHaveAttribute(
      "data-feed-grid-item-focused",
      "true",
    );

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();
    act(() => {
      if (scrollEl) {
        scrollEl.scrollTop = scrollTopBefore;
        scrollEl.dispatchEvent(new Event("scroll"));
      }
    });
    await flushAsync();

    const scrollToMock = vi.mocked(Element.prototype.scrollTo);
    scrollToMock.mockClear();
    const anchorTopBefore = renderedTopOf(inView.slug);

    rerender(
      <Grid
        {...BASE_PROPS}
        elements={elements.filter((element) => element.slug !== deleted.slug)}
        currentTag="delete-keyboard-anchor"
      />,
    );
    await flushAsync();

    // The viewport follows the element in view, not the stale focus above it.
    const anchorShift = anchorTopBefore - renderedTopOf(inView.slug);
    expect(anchorShift).toBeGreaterThan(0);
    expect(scrollEl?.scrollTop).toBe(scrollTopBefore - anchorShift);
    expect(scrollToMock).not.toHaveBeenCalled();
  });

  it("does not handle feed keyboard navigation while disabled by App", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9301), makeElement(9302)];
    setElementHeight(9301, 200);
    setElementHeight(9302, 220);

    render(<Grid {...BASE_PROPS} elements={elements} keyboardNavigationDisabled />);
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.querySelector("[data-feed-grid-item-focused]")).toBeNull();
  });

  it("lights the chosen collection's elements; Everything lights none", async () => {
    vi.useFakeTimers();
    resetCollectionHover();
    setCollectionMemberships([{ element_id: 9401, tag: "alpha" }]);
    const elements = [makeElement(9401), makeElement(9402)];
    setElementHeight(9401, 200);
    setElementHeight(9402, 220);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    act(() => setHoveredCollectionRow("tag:alpha"));
    expect(gridItemForSlug("element-9401")).toHaveAttribute("data-feed-grid-item-collection-lit", "true");
    expect(gridItemForSlug("element-9402")).not.toHaveAttribute("data-feed-grid-item-collection-lit");
    act(() => setHoveredCollectionRow("all"));
    expect(gridItemForSlug("element-9401")).not.toHaveAttribute("data-feed-grid-item-collection-lit");
    expect(gridItemForSlug("element-9402")).not.toHaveAttribute("data-feed-grid-item-collection-lit");
    act(() => setHoveredCollectionRow(null));
    resetCollectionHover();
  });

  describe("the element the pointer attends to (SPEC_ELEMENT_STATES.md, С7, С8.6)", () => {
    const at = { x: 0 };
    /** One pointer step over `node`, `dx` pixels on, `ms` after the last. */
    const step = (node: Element, dx: number, ms: number) => {
      act(() => { vi.advanceTimersByTime(ms); });
      at.x += dx;
      fireEvent.pointerMove(node, { clientX: at.x, clientY: 50 });
    };
    /** Whether the element answers the pointer's hover: it lifts and shows its buttons. */
    const raised = (slug: string) =>
      gridItemForSlug(slug)?.querySelector("[data-feed-element-frame]")?.hasAttribute("data-element-lift-hover") ?? false;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date", "requestAnimationFrame", "cancelAnimationFrame"] });
      resetCollectionHover();
      at.x = 0;
      setCollectionMemberships([
        { element_id: 9451, tag: "alpha" },
        { element_id: 9452, tag: "beta" },
      ]);
      setElementHeight(9451, 200);
      setElementHeight(9452, 220);
    });
    afterEach(() => resetCollectionHover());

    it("lifts the element the pointer arrives on, and marks no collections for it", async () => {
      render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
      await flushAsync();
      expect(raised("element-9452")).toBe(false);
      const node = gridItemForSlug("element-9452")!;
      step(node, 0, 10);
      step(node, 1, 100);
      expect(raised("element-9452")).toBe(true);
      expect(raised("element-9451")).toBe(false);
      // Resting on it never reaches the sidebar: only the arrow keys' focused
      // element and a selection mark collections (02.10.2026).
      act(() => { vi.advanceTimersByTime(HOVER_INTENT.velocityWindowMs + HOVER_INTENT.dwellMs + 20); });
      expect(isRowConnectedToHoveredElement("all")).toBe(false);
      // Leaving the feed lowers it.
      fireEvent.pointerLeave(document.querySelector("[data-grid-scroll]")!);
      act(() => { vi.advanceTimersByTime(HOVER_INTENT.leaveGraceMs + 10); });
      expect(raised("element-9452")).toBe(false);
    });

    describe("С7.8: a closed menu gives the hover back to the still pointer", () => {
      const frameOf = (slug: string) => gridItemForSlug(slug)!.querySelector("[data-feed-element-frame]")!;
      const surface = () => document.querySelector("[data-radix-menu-content]")!;

      it("after the element's own menu lay under the pointer", async () => {
        render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
        await flushAsync();
        const node = gridItemForSlug("element-9452")!;
        step(node, 0, 10);
        step(node, 1, 100);
        expect(raised("element-9452")).toBe(true);
        // The real order in WebKit: the press opens the menu, the pointer goes onto
        // it, the menu closes, and only `pointerover` tells the element at that point.
        fireEvent.pointerDown(node.querySelector('[aria-label="Element actions"]')!, { button: 0, ctrlKey: false });
        await flushAsync();
        step(surface(), 1, 40);
        fireEvent.keyDown(surface(), { key: "Escape" });
        await flushAsync();
        expect(document.querySelector("[data-radix-menu-content]")).toBeNull();
        expect(raised("element-9452")).toBe(false);
        fireEvent.pointerOver(frameOf("element-9452"), { clientX: at.x, clientY: 50 });
        expect(raised("element-9452")).toBe(true);
      });

      /** The element keeps its hover look, held by a right click's menu. */
      const held = (slug: string) =>
        frameOf(slug).hasAttribute("data-element-lift-pinned")
        && (gridItemForSlug(slug)!.querySelector("[data-element-hover-more-action]")?.classList.contains("opacity-100") ?? false);

      it("after a right click's menu opened under the pointer, the element held in its hover look all along", async () => {
        render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
        await flushAsync();
        const node = gridItemForSlug("element-9452")!;
        step(node, 0, 10);
        step(node, 1, 100);
        expect(raised("element-9452")).toBe(true);
        fireEvent.contextMenu(node.querySelector("[data-element-slug]")!);
        await flushAsync();
        // The context menu holds every hover answer, and the element it opened
        // on keeps its look (user's decision of 16.11.2026).
        expect(raised("element-9452")).toBe(false);
        expect(held("element-9452")).toBe(true);
        expect(held("element-9451")).toBe(false);
        // The surface under the pointer takes it off the feed.
        fireEvent.pointerLeave(document.querySelector("[data-grid-scroll]")!);
        expect(held("element-9452")).toBe(true);
        fireEvent.keyDown(surface(), { key: "Escape" });
        await flushAsync();
        // Closed, the pointer not yet seen: the look holds, no drop and rise.
        expect(held("element-9452")).toBe(true);
        fireEvent.pointerOver(frameOf("element-9452"), { clientX: at.x, clientY: 50 });
        expect(raised("element-9452")).toBe(true);
        expect(held("element-9452")).toBe(true);
        // The pointer on another element lets it go.
        fireEvent.pointerOver(frameOf("element-9451"), { clientX: at.x, clientY: 50 });
        expect(held("element-9452")).toBe(false);
      });

      it("lets a right click's element go once its closed menu's pointer shows itself off the element", async () => {
        render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
        await flushAsync();
        fireEvent.contextMenu(gridItemForSlug("element-9452")!.querySelector("[data-element-slug]")!);
        await flushAsync();
        expect(held("element-9452")).toBe(true);
        // A pointer event over the open menu says nothing of the element.
        fireEvent.pointerOver(surface(), { clientX: at.x, clientY: 50 });
        expect(held("element-9452")).toBe(true);
        fireEvent.keyDown(surface(), { key: "Escape" });
        await flushAsync();
        fireEvent.pointerOver(frameOf("element-9451"), { clientX: at.x, clientY: 50 });
        expect(held("element-9452")).toBe(false);
        expect(held("element-9451")).toBe(false);
      });

      it("С7.5: the same event at the same point lifts nothing on an element that slid under the pointer", async () => {
        render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
        await flushAsync();
        step(gridItemForSlug("element-9451")!, 0, 10);
        step(gridItemForSlug("element-9451")!, 1, 100);
        fireEvent.scroll(document.querySelector("[data-grid-scroll]")!);
        fireEvent.pointerOver(frameOf("element-9452"), { clientX: at.x, clientY: 50 });
        act(() => { vi.advanceTimersByTime(2000); });
        expect(raised("element-9452")).toBe(false);
        step(frameOf("element-9452"), 1, 8);
        act(() => { vi.advanceTimersByTime(HOVER_INTENT.velocityWindowMs + 10); });
        expect(raised("element-9452")).toBe(true);
      });
    });

    it("lifts nothing for a pointer sweeping across the elements", async () => {
      render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
      await flushAsync();
      const first = gridItemForSlug("element-9451")!;
      const second = gridItemForSlug("element-9452")!;
      step(first, 0, 10);
      // 5 px/ms, above the lift mode's exit.
      for (let index = 0; index < 20; index += 1) step(index % 2 ? second : first, 40, 8);
      expect(raised("element-9451")).toBe(false);
      expect(raised("element-9452")).toBe(false);
      expect(isRowConnectedToHoveredElement("all")).toBe(false);
    });

    describe("the keyboard's element (SPEC_ELEMENT_STATES.md, С8.5, С8.9)", () => {
      const frameOf = (slug: string) => gridItemForSlug(slug)?.querySelector("[data-feed-element-frame]");
      const rowOf = (slug: string) => gridItemForSlug(slug)?.querySelector<HTMLElement>("[data-element-hover-bottom-actions]");

      async function focusOn(slug: string) {
        for (let press = 0; press < 3 && !gridItemForSlug(slug)?.hasAttribute("data-feed-grid-item-focused"); press += 1) {
          fireEvent.keyDown(window, { key: "ArrowRight" });
          await flushAsync();
        }
        expect(gridItemForSlug(slug)).toHaveAttribute("data-feed-grid-item-focused", "true");
      }

      async function feed() {
        render(<Grid {...BASE_PROPS} elements={[{ ...makeElement(9451), collections: ["alpha"] }, { ...makeElement(9452), collections: ["alpha"] }]} />);
        await flushAsync();
      }

      it("lifts through the same path as a pinned hover, and the old element goes down when the arrows move on", async () => {
        await feed();
        await focusOn("element-9451");
        expect(frameOf("element-9451")).toHaveAttribute("data-element-lift-pinned");
        expect(frameOf("element-9451")).not.toHaveAttribute("data-element-lift-hover");
        await focusOn("element-9452");
        expect(frameOf("element-9451")).not.toHaveAttribute("data-element-lift-pinned");
        expect(frameOf("element-9452")).toHaveAttribute("data-element-lift-pinned");
      });

      it("shows the row as names alone, not interactive, to the element's right edge, and no buttons", async () => {
        await feed();
        await focusOn("element-9451");
        const row = rowOf("element-9451")!;
        expect(row).toHaveClass("opacity-100", "pointer-events-none");
        expect(row).toHaveAttribute("data-element-keyboard-row");
        expect(row.querySelector("button")).toBeNull();
        expect(row.querySelector('[data-element-collection-name="alpha"]')).toHaveTextContent("alpha");
        expect(row.querySelector("[data-element-hover-connect]")).toBeNull();
        // No mask of its own on the row's box: the letters stay clean.
        expect(row.getAttribute("style") ?? "").not.toContain("mask");
        // No plus to stop at: the row runs to the edge, in its usual place otherwise.
        expect(row).toHaveClass("right-0", "left-2", "bottom-2", "h-6");
        expect(row).not.toHaveClass("right-2");
        // The row's own right fade ends there; JSDOM drops this gradient from the
        // style attribute, so the source holds the rule.
        expect(row.querySelector("[data-element-collections-row]")).not.toBeNull();
        expect(readFileSync("src/components/ElementHoverMenu.tsx", "utf8")).toContain("COLLECTIONS_ROW_FADE_STYLE = createRightFadeMaskStyle(EDGE_FADE_WIDTH, 0)");
        expect(gridItemForSlug("element-9451")?.querySelector("[data-element-hover-more-action]")).toHaveClass("opacity-0");
        expect(gridItemForSlug("element-9451")?.querySelector("[data-feed-grid-action-badge]")).toHaveTextContent("⌘K");
      });

      it("gives the row back when its fade ends, so the pointer's hover is as ever", async () => {
        await feed();
        await focusOn("element-9451");
        await focusOn("element-9452");
        const row = rowOf("element-9451")!;
        // Fading out behind the element going down: still names alone.
        expect(row).toHaveClass("opacity-0");
        expect(row.querySelector("[data-element-hover-connect]")).toBeNull();
        const end = new Event("transitionend", { bubbles: true });
        Object.defineProperty(end, "propertyName", { value: "opacity" });
        act(() => { row.dispatchEvent(end); });
        expect(row).not.toHaveAttribute("data-element-keyboard-row");
        expect(row.getAttribute("style") ?? "").not.toContain("mask");
        expect(row).toHaveClass("right-2");
        expect(row.querySelector('[data-element-collection-pill="alpha"]')).not.toBeNull();
      });

      it("gives the row to the pointer at once when it arrives on the keyboard's element", async () => {
        await feed();
        await focusOn("element-9451");
        const node = gridItemForSlug("element-9451")!;
        step(node, 40, 20);
        step(node, 1, 100);
        const row = rowOf("element-9451")!;
        expect(raised("element-9451")).toBe(true);
        expect(row).not.toHaveAttribute("data-element-keyboard-row");
        expect(row).toHaveClass("right-2");
        expect(row.querySelector("[data-element-hover-connect]")).not.toBeNull();
      });

      it("does not lift a selected element", async () => {
        await feed();
        await focusOn("element-9451");
        expect(frameOf("element-9451")).toHaveAttribute("data-element-lift-pinned");
        fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
        await flushAsync();
        expect(gridItemForSlug("element-9451")).toHaveAttribute("data-feed-grid-item-selected", "true");
        expect(frameOf("element-9451")).not.toHaveAttribute("data-element-lift-pinned");
        expect(rowOf("element-9451")).toHaveClass("opacity-0");
      });

      it("leaves the pointer's row as ever, with its names and plus, stopping before the edge", async () => {
        await feed();
        const node = gridItemForSlug("element-9451")!;
        step(node, 0, 10);
        step(node, 1, 100);
        expect(raised("element-9451")).toBe(true);
        const row = rowOf("element-9451")!;
        expect(row).not.toHaveAttribute("data-element-keyboard-row");
        expect(row.getAttribute("style") ?? "").not.toContain("mask");
        expect(row).toHaveClass("right-2");
        expect(row).not.toHaveClass("right-0");
        expect(row.querySelector('[data-element-collection-pill="alpha"]')).not.toBeNull();
        expect(row.querySelector("[data-element-hover-connect]")).not.toBeNull();
        expect(frameOf("element-9451")).not.toHaveAttribute("data-element-lift-pinned");
      });
    });

    it("lowers the element while the feed scrolls under a still pointer", async () => {
      render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
      await flushAsync();
      const node = gridItemForSlug("element-9451")!;
      step(node, 0, 10);
      step(node, 1, 100);
      expect(raised("element-9451")).toBe(true);
      const scroller = document.querySelector("[data-grid-scroll]")!;
      fireEvent.scroll(scroller);
      expect(raised("element-9451")).toBe(false);
      // WebKit repeats the still pointer's point over the element now under it.
      fireEvent.pointerMove(gridItemForSlug("element-9452")!, { clientX: at.x, clientY: 50 });
      act(() => { vi.advanceTimersByTime(2000); });
      expect(raised("element-9451")).toBe(false);
      expect(raised("element-9452")).toBe(false);
      expect(isRowConnectedToHoveredElement("all")).toBe(false);
    });

    it("marks the focused element's collections under the arrow keys at once, not the element under the hidden pointer", async () => {
      render(<Grid {...BASE_PROPS} elements={[makeElement(9451), makeElement(9452)]} />);
      await flushAsync();
      const second = gridItemForSlug("element-9452")!;
      step(second, 0, 10);
      step(second, 1, 100);
      act(() => { vi.advanceTimersByTime(500); });
      expect(isRowConnectedToHoveredElement("all")).toBe(false);

      // The pointer rests on the second element; the arrows move to the first.
      fireEvent.keyDown(window, { key: "ArrowLeft" });
      await flushAsync();
      if (!gridItemForSlug("element-9451")?.hasAttribute("data-feed-grid-item-focused")) {
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        await flushAsync();
      }
      expect(gridItemForSlug("element-9451")).toHaveAttribute("data-feed-grid-item-focused", "true");
      expect(isRowConnectedToHoveredElement("tag:alpha")).toBe(true);
      expect(isRowConnectedToHoveredElement("tag:beta")).toBe(false);

      // Elements sliding under the still pointer never reach the sidebar.
      fireEvent.pointerMove(second, { clientX: at.x, clientY: 50 });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(isRowConnectedToHoveredElement("tag:alpha")).toBe(true);
      expect(isRowConnectedToHoveredElement("tag:beta")).toBe(false);
    });
  });

  it("tells the sidebar which elements are selected", async () => {
    vi.useFakeTimers();
    resetCollectionHover();
    setCollectionMemberships([{ element_id: 9461, tag: "alpha" }]);
    const elements = [makeElement(9461), makeElement(9462)];
    setElementHeight(9461, 200);
    setElementHeight(9462, 220);

    const { unmount } = render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();
    expect(getElementSelectionSummary()).toBeNull();

    fireEvent.click(document.querySelector('[data-element-slug="element-9461"]') as HTMLElement, { metaKey: true });
    fireEvent.click(document.querySelector('[data-element-slug="element-9462"]') as HTMLElement, { metaKey: true });
    await flushAsync();
    expect(getElementSelectionSummary()?.slugs).toEqual(["element-9461", "element-9462"]);
    expect(getElementSelectionSummary()?.connectedByTag.get("alpha")).toBe(1);

    fireEvent.keyDown(window, { key: "Escape" });
    await flushAsync();
    expect(getElementSelectionSummary()).toBeNull();

    fireEvent.click(document.querySelector('[data-element-slug="element-9461"]') as HTMLElement, { metaKey: true });
    await flushAsync();
    unmount();
    expect(getElementSelectionSummary()).toBeNull();
    resetCollectionHover();
  });

  // ⌘ opens a new tab and ⇧⌘ a new window, as a browser's tabs do; ⇧ selects
  // (SPEC_TABS.md, В82, user's decision of 02.12.2026). With a selection
  // made, ⌘ still opens a tab and leaves the selection as it is.
  it("opens a new tab with Command-click in a tab and a new window with Shift-Command-click", async () => {
    vi.useFakeTimers();

    const onElementClick = vi.fn();
    const onOpenElementElsewhere = vi.fn();
    const elements = [makeElement(9511), makeElement(9512), makeElement(9513)];
    setElementHeight(9511, 200);
    setElementHeight(9512, 220);
    setElementHeight(9513, 240);

    render(
      <Grid
        {...BASE_PROPS}
        onElementClick={onElementClick}
        onOpenElementElsewhere={onOpenElementElsewhere}
        elements={elements}
      />,
    );
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9511"]') as HTMLElement, { metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onOpenElementElsewhere).toHaveBeenCalledWith(expect.objectContaining({ slug: "element-9511" }), false);
    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9511")).not.toHaveAttribute("data-feed-grid-item-selected", "true");

    fireEvent.click(document.querySelector('[data-element-slug="element-9512"]') as HTMLElement, { metaKey: true, shiftKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onOpenElementElsewhere).toHaveBeenCalledTimes(2);
    expect(onOpenElementElsewhere).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "element-9512" }), true);
    expect(gridItemForSlug("element-9512")).not.toHaveAttribute("data-feed-grid-item-selected", "true");

    // ⇧ selects; ⌘ then opens a tab and leaves the selection alone.
    fireEvent.click(document.querySelector('[data-element-slug="element-9513"]') as HTMLElement, { shiftKey: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9513")).toHaveAttribute("data-feed-grid-item-selected", "true");
    fireEvent.click(document.querySelector('[data-element-slug="element-9511"]') as HTMLElement, { metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(onOpenElementElsewhere).toHaveBeenCalledTimes(3);
    expect(gridItemForSlug("element-9511")).not.toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9513")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(onElementClick).not.toHaveBeenCalled();
  });

  it("toggles group selection with Command-click without opening Detail", async () => {
    vi.useFakeTimers();

    const onElementClick = vi.fn();
    const onGroupSelectionStart = vi.fn();
    const elements = [makeElement(9501), makeElement(9502)];
    setElementHeight(9501, 200);
    setElementHeight(9502, 220);

    render(
      <Grid
        {...BASE_PROPS}
        onElementClick={onElementClick}
        onGroupSelectionStart={onGroupSelectionStart}
        elements={elements}
      />,
    );
    await flushAsync();

    const node = document.querySelector('[data-element-slug="element-9501"]') as HTMLElement;
    fireEvent.click(node, { metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    const selectedWrapper = gridItemForSlug("element-9501");
    expect(onElementClick).not.toHaveBeenCalled();
    expect(onGroupSelectionStart).toHaveBeenCalledTimes(1);
    expect(selectedWrapper).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(selectedWrapper?.style.overflow).toBe("visible");
    expect(selectedWrapper?.querySelector("[data-feed-grid-element-clip]")).toHaveClass(
      "overflow-hidden",
    );
    // Selection is the element's own border, brighter; nothing is drawn outside it.
    expect(
      selectedWrapper?.querySelector("[data-feed-grid-selection-frame]"),
    ).toBeNull();
    expect(
      selectedWrapper?.querySelector("[data-element-hover-more-action]"),
    ).not.toHaveClass("group-hover:opacity-100");
    expect(
      selectedWrapper?.querySelector("[data-element-hover-more-action]"),
    ).toHaveClass("pointer-events-none");
    expect(
      selectedWrapper?.querySelector("[data-element-hover-more-action]"),
    ).not.toHaveAttribute("data-element-hover-enabled");
    const unselectedWrapper = gridItemForSlug("element-9502");
    expect(
      unselectedWrapper?.querySelector("[data-element-hover-more-action]"),
    ).not.toHaveClass("group-hover:opacity-100");
    expect(
      unselectedWrapper?.querySelector("[data-element-hover-bottom-actions]"),
    ).not.toHaveClass("group-hover:opacity-100");
    const actionBar = document.querySelector("[data-feed-selection-action-bar]");
    // The commands are a chrome-row layer now, not a floating pill: they fill
    // the row they are portalled into and bring no surface of their own.
    expect(actionBar).toHaveClass("relative", "h-full", "w-full");
    expect(actionBar).not.toHaveClass("fixed", "absolute", "shadow-md");
    expect(actionBar?.firstElementChild).toHaveClass(
      "h-full",
      "overflow-x-auto",
    );
    expect(actionBar?.firstElementChild).not.toHaveClass(
      "bg-accent/90",
      "bg-foreground",
      "text-background",
      "backdrop-blur-sm",
      "backdrop-saturate-150",
    );
    expect(actionBar?.querySelector(".w-px")).toBeNull();
    expect(screen.getByText("1 element selected")).toHaveClass(
      "font-mono",
      "text-sm",
      "text-muted-foreground",
    );
    expect(screen.getByText("1 element selected")).not.toHaveClass("font-semibold");
    expect(screen.getByRole("button", { name: "Clear selection" })).toBeInTheDocument();
    const actionBarQueries = within(actionBar as HTMLElement);
    expect(
      actionBarQueries.getAllByRole("button").at(-1),
    ).toHaveAccessibleName("Clear selection");
    // Count on the left, every command and the close control on the right in
    // ChromeActions, which owns the right edge inset and the 4px gaps like the
    // open element's menu and close control. The row keeps only its left inset;
    // the count takes the room between and truncates first when it narrows.
    const selectionRow = actionBar?.firstElementChild?.firstElementChild;
    expect(selectionRow).toHaveClass(
      "w-full",
      "min-w-min",
      "pl-[var(--main-secondary-pad-x,0.5rem)]",
    );
    expect(selectionRow).not.toHaveClass(
      "min-w-max",
      "px-[var(--main-secondary-pad-x,0.5rem)]",
    );
    const selectionCount = actionBar?.querySelector("[data-feed-selection-count]");
    expect(selectionCount).toHaveClass("w-0", "min-w-0", "flex-1", "truncate");
    expect(selectionRow?.firstElementChild).toBe(selectionCount);
    const selectionActions = actionBar?.querySelector<HTMLElement>(
      "[data-feed-selection-actions]",
    );
    expect(selectionActions).toHaveAttribute("data-chrome-actions");
    expect(selectionActions).toHaveClass(
      "shrink-0",
      "gap-1",
      "mr-[var(--chrome-edge-pad)]",
    );
    expect(selectionCount?.nextElementSibling).toBe(selectionActions);
    expect(selectionRow?.lastElementChild).toBe(selectionActions);
    expect(within(selectionActions!).getAllByRole("button")).toEqual(
      actionBarQueries.getAllByRole("button"),
    );
    // The close control is the chrome one: 24px plate, raised as the row's
    // buttons are by default (DESIGN_SYSTEM.md, «Иконочные кнопки хрома»).
    const clearSelection = actionBarQueries.getByRole("button", {
      name: "Clear selection",
    });
    expect(clearSelection).toHaveAttribute("data-variant", "chrome");
    expect(clearSelection).toHaveAttribute("data-size", "chrome-icon");
    expect(clearSelection).toHaveAttribute("data-chrome-control");
    expect(clearSelection.querySelector("[data-chrome-plate]")).toHaveClass(
      "w-6",
      "button-depth",
    );
    expect(actionBarQueries.getByRole("button", { name: /Connect/i })).toHaveAttribute(
      "data-variant",
      "default",
    );
    expect(actionBarQueries.getByRole("button", { name: /Connect/i })).toHaveClass(
      "bg-depth-fill",
    );
    expect(actionBarQueries.getByRole("button", { name: /Connect/i })).not.toHaveClass(
      "bg-background/15",
      "text-background",
    );
    expect(actionBarQueries.queryByRole("button", { name: /Disconnect/i })).toBeNull();
    expect(actionBarQueries.getByRole("button", { name: /Delete/i })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
    // A flat destructive fill under destructive text, no depth
    // (SPEC_COLOR_RULES.md, 3.8).
    expect(actionBarQueries.getByRole("button", { name: /Delete/i })).toHaveClass(
      "bg-destructive-fill",
      "text-destructive-foreground",
    );
    expect(actionBarQueries.getByRole("button", { name: /Delete/i })).not.toHaveClass("button-depth");
    expect(actionBarQueries.getByRole("button", { name: /Delete/i }).querySelector("svg")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove from Collection/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Source/i })).not.toBeInTheDocument();

    fireEvent.click(node, { metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(selectedWrapper).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(screen.queryByText("1 element")).not.toBeInTheDocument();
  });

  /// SPEC_GROUP_SELECTION.md, «Select All»: decision of the user 28.12.2026.
  it("selects every element of the feed with Select All, the part not read yet too, until another choice", async () => {
    vi.useFakeTimers();
    const release = hearEditMenu();
    const selectAll = () => act(async () => {
      window.dispatchEvent(new CustomEvent(EDIT_MENU_EVENT, { detail: { event: EDIT_MENU_EVENT, payload: "select_all" } }));
    });
    const onLoadMoreElements = vi.fn();
    const all = [9521, 9522, 9523, 9524].map((id) => makeElement(id));
    for (const { id } of all) setElementHeight(id, 200);
    const view = (count: number, more: boolean, loading = false, props = {}) => (
      <Grid {...BASE_PROPS} elements={all.slice(0, count)} hasMoreElements={more} loadingMoreElements={loading} onLoadMoreElements={onLoadMoreElements} {...props} />
    );
    const { rerender } = render(view(2, true));
    await flushAsync();
    onLoadMoreElements.mockClear();
    // Under a dialog, an open element or a sidebar row the feed takes nothing.
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    rerender(view(2, true, false, { keyboardNavigationDisabled: true }));
    await selectAll();
    expect([execCommand.mock.calls, screen.queryByText(/selected/)]).toEqual([[["selectAll"]], null]);
    Reflect.deleteProperty(document, "execCommand");
    rerender(view(2, true));

    await selectAll();
    expect(screen.getByText("2 elements selected")).toBeInTheDocument();
    expect(onLoadMoreElements).toHaveBeenCalledWith({ rest: true });
    rerender(view(2, true, true));
    rerender(view(3, false));
    await flushAsync();
    expect(screen.getByText("3 elements selected")).toBeInTheDocument();
    // The feed is read whole: an element saved later is not of that choice.
    rerender(view(4, false));
    await flushAsync();
    expect(screen.getByText("3 elements selected")).toBeInTheDocument();
    // Another choice while the rest is on its way: what comes is not selected.
    rerender(view(2, true));
    await flushAsync();
    await selectAll();
    fireEvent.click(document.querySelector('[data-element-slug="element-9521"]')!);
    rerender(view(4, false));
    await flushAsync();
    expect(screen.getByText("1 element selected")).toBeInTheDocument();
    release();
  });

  it("turns plain element clicks into selection toggles while group selection is active", async () => {
    vi.useFakeTimers();

    const onElementClick = vi.fn();
    const elements = [makeElement(9511), makeElement(9512)];
    setElementHeight(9511, 200);
    setElementHeight(9512, 220);

    render(<Grid {...BASE_PROPS} onElementClick={onElementClick} elements={elements} />);
    await flushAsync();

    const firstNode = document.querySelector('[data-element-slug="element-9511"]') as HTMLElement;
    const secondNode = document.querySelector('[data-element-slug="element-9512"]') as HTMLElement;

    fireEvent.click(firstNode, { metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(secondNode);
    await act(async () => {
      await Promise.resolve();
    });

    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9511")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9512")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(screen.getByText("2 elements selected")).toBeInTheDocument();

    fireEvent.click(firstNode);
    await act(async () => {
      await Promise.resolve();
    });

    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9511")).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(gridItemForSlug("element-9512")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(screen.getByText("1 element selected")).toBeInTheDocument();
  });

  it("opens the merge dialog from the selection island and submits selected slugs", async () => {
    vi.useFakeTimers();

    const onMergeSelectedElements = vi.fn(async () => undefined);
    const elements = [makeElement(9518), makeElement(9519)];
    setElementHeight(9518, 200);
    setElementHeight(9519, 220);

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        onMergeSelectedElements={onMergeSelectedElements}
      />,
    );
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9518"]')!, {
      metaKey: true,
    });
    fireEvent.click(document.querySelector('[data-element-slug="element-9519"]')!, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Merge 2 elements")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Merge" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(onMergeSelectedElements).toHaveBeenCalledWith(["element-9518", "element-9519"]);
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeNull();
  });

  // SPEC_GROUP_SELECTION.md, SPEC_ELEMENT_MERGE.md «State Flow»: the selection
  // names elements, never places. After a merge it is empty, the next one
  // names the elements it was made on, and a selection whose elements left the
  // feed (merged in another tab) is gone with them.
  it("keeps its selection on elements, not places, over a merge", async () => {
    vi.useFakeTimers();
    const before = [makeElement(9601), makeElement(9602), makeElement(9603), makeElement(9604), makeElement(9605)];
    for (const id of [9601, 9602, 9603, 9604, 9605, 9700]) setElementHeight(id, 200);
    const merged = makeElement(9700, { slug: "merged", title: "Merged" });
    const after = [merged, before[1]!, before[3]!, before[4]!];
    let showElements: (elements: LightElement[]) => void = () => {};
    const onMergeSelectedElements = vi.fn(async () => { showElements(after); });
    const { rerender } = render(<Grid {...BASE_PROPS} elements={before} onMergeSelectedElements={onMergeSelectedElements} />);
    showElements = (elements) => rerender(<Grid {...BASE_PROPS} elements={elements} onMergeSelectedElements={onMergeSelectedElements} />);
    await flushAsync();
    const shownSlugs = () => Array.from(document.querySelectorAll("[data-feed-grid-item]"))
      .map((item) => item.getAttribute("data-feed-grid-item-slug"));
    const selectedSlugs = () => Array.from(document.querySelectorAll('[data-feed-grid-item-selected="true"]'))
      .map((item) => item.getAttribute("data-feed-grid-item-slug"));

    fireEvent.click(document.querySelector('[data-element-slug="element-9601"]')!, { metaKey: true });
    fireEvent.click(document.querySelector('[data-element-slug="element-9603"]')!, { metaKey: true });
    await flushMicrotasks();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Merge" }));
    await flushAsync();
    await flushAsync();

    expect(onMergeSelectedElements).toHaveBeenCalledWith(["element-9601", "element-9603"]);
    expect(shownSlugs()).toEqual(["merged", "element-9602", "element-9604", "element-9605"]);
    expect(selectedSlugs()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(document.querySelector('[data-element-slug="merged"]')!, { metaKey: true });
    fireEvent.click(document.querySelector('[data-element-slug="element-9604"]')!, { metaKey: true });
    await flushMicrotasks();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    const rows = within(screen.getByRole("dialog"))
      .getAllByRole("button", { name: /^Reorder / })
      .map((handle) => handle.getAttribute("aria-label"));
    expect(rows).toEqual(["Reorder Merged", "Reorder Element 9604"]);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await flushAsync();

    // Another tab merged them: the feed's next list has neither.
    await act(async () => {
      showElements([before[1]!, before[4]!]);
    });
    await flushAsync();
    expect(selectedSlugs()).toEqual([]);
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it("toggles the pointer-hovered element with Enter while group selection is active", async () => {
    vi.useFakeTimers();

    const onElementClick = vi.fn();
    const elements = [makeElement(9515), makeElement(9516), makeElement(9517)];
    setElementHeight(9515, 200);
    setElementHeight(9516, 220);
    setElementHeight(9517, 240);

    render(<Grid {...BASE_PROPS} onElementClick={onElementClick} elements={elements} />);
    await flushAsync();

    const firstNode = document.querySelector('[data-element-slug="element-9515"]') as HTMLElement;
    const thirdNode = document.querySelector('[data-element-slug="element-9517"]') as HTMLElement;
    const secondWrapper = gridItemForSlug("element-9516");
    expect(secondWrapper).toBeTruthy();

    fireEvent.click(firstNode, { metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.pointerMove(secondWrapper!, {
      clientX: 240,
      clientY: 160,
      movementX: 1,
      movementY: 0,
      pointerId: 1,
    });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.keyDown(document.body, { key: "Enter" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9515")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9516")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(screen.getByText("2 elements selected")).toBeInTheDocument();

    fireEvent.keyDown(thirdNode, { key: "Enter" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9517")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(screen.getByText("3 elements selected")).toBeInTheDocument();
  });

  it("supports keyboard-only group selection with Shift-Enter and Enter", async () => {
    vi.useFakeTimers();

    const onElementClick = vi.fn();
    const elements = [makeElement(9521), makeElement(9522), makeElement(9523)];
    setElementHeight(9521, 200);
    setElementHeight(9522, 220);
    setElementHeight(9523, 240);

    render(<Grid {...BASE_PROPS} onElementClick={onElementClick} elements={elements} />);
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9521")).toHaveAttribute("data-feed-grid-item-focused", "true");

    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9521")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(screen.getByText("1 element selected")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9522")).toHaveAttribute("data-feed-grid-item-focused", "true");

    fireEvent.keyDown(window, { key: "Enter" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9521")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9522")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(screen.getByText("2 elements selected")).toBeInTheDocument();
  });

  describe("the keyboard's way into the sidebar (SPEC_KEYBOARD.md, «Sidebar»)", () => {
    const focused = (slug: string) => gridItemForSlug(slug)?.hasAttribute("data-feed-grid-item-focused") ?? false;
    const anyElementFocused = () => document.querySelector("[data-feed-grid-item-focused]") !== null;

    async function press(init: KeyboardEventInit) {
      fireEvent.keyDown(window, init);
      await flushAsync();
    }

    async function feed(overrides: Partial<ComponentProps<typeof Grid>> = {}) {
      vi.useFakeTimers();
      const returning: { current: FeedKeyboardFocus | null } = { current: null };
      const onKeyboardFocusLeave = vi.fn(() => true);
      const props: ComponentProps<typeof Grid> = {
        ...BASE_PROPS,
        elements: [makeElement(9561), makeElement(9562)],
        onKeyboardFocusLeave,
        onKeyboardFocusReturnChange: (report) => { returning.current = report; },
        ...overrides,
      };
      const view = render(<><Grid {...props} /><BarProbe /></>);
      await flushAsync();
      return {
        ...view,
        returning,
        onKeyboardFocusLeave,
        update: (next: Partial<ComponentProps<typeof Grid>>) => view.rerender(<><Grid {...props} {...next} /><BarProbe /></>),
      };
    }

    async function take(returning: { current: FeedKeyboardFocus | null }) {
      let taken = false;
      await act(async () => { taken = returning.current!.take(); });
      await flushAsync();
      return taken;
    }

    it("hands the focus over from the left column, and the element loses its lift and its commands", async () => {
      const { onKeyboardFocusLeave } = await feed();
      await press({ key: "ArrowRight" });
      expect(focused("element-9561")).toBe(true);
      expect(barEntries()).toContain("open-focused");

      await press({ key: "ArrowLeft" });
      expect(onKeyboardFocusLeave).toHaveBeenCalledTimes(1);
      expect(anyElementFocused()).toBe(false);
      expect(barEntries()).not.toContain("open-focused");
      expect(barEntries()).not.toContain("element-menu");
    });

    it("keeps moving in the feed while the element has a neighbour on the left", async () => {
      const { onKeyboardFocusLeave } = await feed();
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowRight" });
      expect(focused("element-9562")).toBe(true);

      await press({ key: "ArrowLeft" });
      expect(focused("element-9561")).toBe(true);
      expect(onKeyboardFocusLeave).not.toHaveBeenCalled();
    });

    it("keeps the element when the sidebar does not take the focus", async () => {
      await feed({ onKeyboardFocusLeave: vi.fn(() => false) });
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowLeft" });
      expect(focused("element-9561")).toBe(true);
    });

    it("is not offered by the first arrow, with no element focused yet", async () => {
      const { onKeyboardFocusLeave } = await feed();
      await press({ key: "ArrowLeft" });
      expect(onKeyboardFocusLeave).not.toHaveBeenCalled();
      expect(focused("element-9561")).toBe(true);
    });

    it("stays in the feed during a selection", async () => {
      const { onKeyboardFocusLeave } = await feed();
      await press({ key: "ArrowRight" });
      await press({ key: "Enter", shiftKey: true });
      expect(gridItemForSlug("element-9561")).toHaveAttribute("data-feed-grid-item-selected", "true");
      await press({ key: "ArrowLeft" });
      expect(onKeyboardFocusLeave).not.toHaveBeenCalled();
    });

    it("returns to the same element, with its lift, when the collection did not change", async () => {
      const { returning, update } = await feed();
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowLeft" });
      await press({ key: "ArrowLeft" });
      expect(anyElementFocused()).toBe(false);

      // The page holds the arrows away from the feed while a row has the focus.
      update({ keyboardNavigationDisabled: true });
      await press({ key: "ArrowRight" });
      expect(anyElementFocused()).toBe(false);

      update({ keyboardNavigationDisabled: false });
      expect(await take(returning)).toBe(true);
      expect(focused("element-9561")).toBe(true);
      expect(document.querySelector("[data-feed-grid-interaction-mode]"))
        .toHaveAttribute("data-feed-grid-interaction-mode", "keyboard");
    });

    it("returns to the first visible element of a feed it has not been on", async () => {
      const { returning, update } = await feed({ elements: [makeElement(9561), makeElement(9562)] });
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowLeft" });
      await press({ key: "ArrowLeft" });

      update({ currentTag: "other", elements: [makeElement(9571), makeElement(9572)] });
      await flushAsync();
      expect(await take(returning)).toBe(true);
      expect(focused("element-9571")).toBe(true);
    });

    it("answers that a feed still on its way cannot take the focus, and takes it when it comes", async () => {
      const { returning, update } = await feed();
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowLeft" });

      // The new route with the old feed's elements still in hand.
      update({ currentTag: "other", routeSnapshotReady: false });
      await flushAsync();
      expect(await take(returning)).toBe(false);
      expect(anyElementFocused()).toBe(false);

      update({ currentTag: "other", routeSnapshotReady: true, elements: [makeElement(9571), makeElement(9572)] });
      await flushAsync();
      expect(await take(returning)).toBe(true);
      expect(focused("element-9571")).toBe(true);
    });

    it("answers that a feed with no element cannot take the focus", async () => {
      const { returning, update } = await feed();
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowLeft" });

      update({ currentTag: "other", elements: [] });
      await flushAsync();
      expect(await take(returning)).toBe(false);
    });

    it("leaves nothing focused when the focus ended in the sidebar", async () => {
      const { returning } = await feed();
      await press({ key: "ArrowRight" });
      await press({ key: "ArrowLeft" });
      await act(async () => { returning.current!.release(); });
      await flushAsync();
      expect(anyElementFocused()).toBe(false);
      expect(document.querySelector("[data-feed-grid-interaction-mode]"))
        .toHaveAttribute("data-feed-grid-interaction-mode", "pointer");
    });

    it("takes its report with it when the feed goes away", async () => {
      const { returning, unmount } = await feed();
      expect(returning.current).not.toBeNull();
      unmount();
      expect(returning.current).toBeNull();
    });
  });

  // SPEC_GRID.md, «Форма ленты», user decision 06.11.2026: the first element of a
  // feed stands in the first column, and no column stays empty with an element to
  // its right. The pictures' shapes come from their rows.
  describe("the columns of a feed", () => {
    const picture = (id: number, [width, height]: [number, number]) => makeElement(id, {
      element_kind: "media",
      title: null,
      body: "",
      media_file: `p${id}.jpg`,
      width,
      height,
    });
    const SIZES: Array<[number, number]> = [
      [1000, 500], [800, 600], [900, 900], [600, 800], [1000, 700],
      [700, 700], [800, 500], [600, 900], [900, 600],
    ];
    const positionOf = (slug: string) => {
      const position = readRenderedPositions().find((item) => item.slug === slug);
      if (!position) throw new Error(`${slug} is not rendered`);
      return position;
    };

    it("does not carry an element's column over from the feed it came from", async () => {
      vi.useFakeTimers();
      const everything = SIZES.map((size, index) => picture(9900 + index, size));
      const { rerender } = render(<Grid {...BASE_PROPS} elements={everything} currentTag="carry-all" />);
      act(() => { triggerResize(900, 4000); });
      await flushAsync();
      const rightmost = readRenderedPositions().reduce((best, item) => (item.left > best.left ? item : best));
      expect(rightmost.left).toBeGreaterThan(0);
      const element = everything.find((element) => element.slug === rightmost.slug)!;

      // The route changes first: the feed still holds the old elements while the
      // new route's list is on its way (App.tsx, applyGridSnapshot).
      rerender(<Grid {...BASE_PROPS} elements={everything} currentTag="carry-one" routeSnapshotReady={false} />);
      await flushAsync();
      rerender(<Grid {...BASE_PROPS} elements={[element]} currentTag="carry-one" routeSnapshotReady />);
      await flushAsync();

      expect(readRenderedPositions().map((item) => item.slug)).toEqual([element.slug]);
      expect(positionOf(element.slug).left).toBe(0);
    });

    // The shape alone would not show this one: two elements share a column they
    // had in the other feed, and the column to their right stays free.
    it("lays out a collection on its own, not on the columns of the feed before it", async () => {
      vi.useFakeTimers();
      const everything = SIZES.map((size, index) => picture(9910 + index, size));
      const { rerender } = render(<Grid {...BASE_PROPS} elements={everything} currentTag="carry-many" />);
      act(() => { triggerResize(900, 4000); });
      await flushAsync();
      const lefts = new Map(readRenderedPositions().map((item) => [item.slug, item.left]));
      const leftOf = (element: LightElement) => lefts.get(element.slug)!;
      const second = everything.findIndex((element) => leftOf(element) > 0);
      const third = everything.findIndex((element, index) => index > second && leftOf(element) === 0);
      const collection = [everything[0]!, everything[second]!, everything[third]!];
      expect(new Set(collection.map(leftOf)).size).toBe(2);

      rerender(<Grid {...BASE_PROPS} elements={everything} currentTag="carry-few" routeSnapshotReady={false} />);
      await flushAsync();
      rerender(<Grid {...BASE_PROPS} elements={collection} currentTag="carry-few" routeSnapshotReady />);
      await flushAsync();

      expect(new Set(readRenderedPositions().map((item) => item.left)).size).toBe(3);
    });

    it("moves the last element left in a collection to the first column", async () => {
      vi.useFakeTimers();
      const elements = SIZES.slice(0, 3).map((size, index) => picture(9920 + index, size));
      const { rerender } = render(<Grid {...BASE_PROPS} elements={elements} currentTag="shrink" />);
      act(() => { triggerResize(900, 4000); });
      await flushAsync();
      expect(positionOf(elements[2]!.slug).left).toBeGreaterThan(0);

      rerender(<Grid {...BASE_PROPS} elements={[elements[2]!]} currentTag="shrink" />);
      await flushAsync();
      expect(positionOf(elements[2]!.slug).left).toBe(0);
    });

    it("lays the feed out anew, at once, when the first element leaves", async () => {
      vi.useFakeTimers();
      const moved: string[] = [];
      const animate = vi.fn(function (this: HTMLElement) {
        moved.push(this.getAttribute("data-feed-grid-item-slug") ?? "?");
        return {} as Animation;
      });
      Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
      const elements = SIZES.map((size, index) => picture(9930 + index, size));
      const { rerender } = render(<Grid {...BASE_PROPS} elements={elements} currentTag="first-leaves" />);
      act(() => { triggerResize(900, 4000); });
      await flushAsync();
      expect(positionOf(elements[1]!.slug).left).toBeGreaterThan(0);
      moved.length = 0;

      rerender(<Grid {...BASE_PROPS} elements={elements.slice(1)} currentTag="first-leaves" />);
      await flushAsync();
      expect(positionOf(elements[1]!.slug).left).toBe(0);
      expect(moved).toEqual([]);
    });

    it("still keeps the columns when an element that leaves does not break the shape", async () => {
      vi.useFakeTimers();
      const elements = SIZES.map((size, index) => picture(9950 + index, size));
      const { rerender } = render(<Grid {...BASE_PROPS} elements={elements} currentTag="last-leaves" />);
      act(() => { triggerResize(900, 4000); });
      await flushAsync();
      const before = new Map(readRenderedPositions().map((item) => [item.slug, item.left]));

      rerender(<Grid {...BASE_PROPS} elements={elements.slice(0, -1)} currentTag="last-leaves" />);
      await flushAsync();
      const after = readRenderedPositions();
      expect(after).toHaveLength(elements.length - 1);
      for (const item of after) expect(item.left).toBe(before.get(item.slug));
    });
  });

  // SPEC_KEYBOARD.md, «Feed»: ← and → are a pair. Three columns: the tall first
  // element stands beside the short elements of the second column, so a step right
  // from it by the rule always lands on the top one.
  describe("the pair of horizontal arrows", () => {
    const picture = (id: number, [width, height]: [number, number]) => makeElement(id, {
      element_kind: "media",
      title: null,
      body: "",
      media_file: `p${id}.jpg`,
      width,
      height,
    });
    const TALL: [number, number] = [500, 1000];
    const SHORT: [number, number] = [1000, 500];
    const focused = (slug: string) => gridItemForSlug(slug)?.getAttribute("data-feed-grid-item-focused") === "true";
    const press = async (key: string) => {
      fireEvent.keyDown(window, { key });
      await flushAsync();
    };

    /** Tall element 9970; column 2 is 9971, 9973, 9975; focus ends on 9973. */
    async function onMiddleElement(tag: string) {
      vi.useFakeTimers();
      const elements = [
        picture(9970, TALL),
        ...[9971, 9972, 9973, 9974, 9975, 9976].map((id) => picture(id, SHORT)),
      ];
      const view = render(<Grid {...BASE_PROPS} elements={elements} currentTag={tag} />);
      act(() => { triggerResize(900, 4000); });
      await flushAsync();
      await press("ArrowRight");
      expect(focused("element-9970")).toBe(true);
      await press("ArrowRight");
      expect(focused("element-9971")).toBe(true);
      await press("ArrowDown");
      expect(focused("element-9973")).toBe(true);
      return { elements, ...view };
    }

    it("returns to the element it came from on the opposite key", async () => {
      await onMiddleElement("pair-return");
      await press("ArrowLeft");
      expect(focused("element-9970")).toBe(true);
      await press("ArrowRight");
      expect(focused("element-9973")).toBe(true);
    });

    it("takes the rule again once the arrow has come back", async () => {
      await onMiddleElement("pair-again");
      await press("ArrowLeft");
      await press("ArrowRight");
      // A second step left is one more pair.
      await press("ArrowLeft");
      expect(focused("element-9970")).toBe(true);
      await press("ArrowRight");
      expect(focused("element-9973")).toBe(true);
    });

    it("forgets the step after any other arrow, even one that moved nothing", async () => {
      await onMiddleElement("pair-other-key");
      await press("ArrowLeft");
      expect(focused("element-9970")).toBe(true);
      // The tall element is alone in its column.
      await press("ArrowDown");
      expect(focused("element-9970")).toBe(true);
      await press("ArrowRight");
      expect(focused("element-9971")).toBe(true);
    });

    it("forgets the step when the pointer moved the focus", async () => {
      await onMiddleElement("pair-pointer");
      await press("ArrowLeft");
      expect(focused("element-9970")).toBe(true);
      // The pointer goes over another element and comes back to the same one. Its
      // first report counts as a still pointer, so it takes two to move.
      fireEvent.pointerMove(gridItemForSlug("element-9974")!, { clientX: 700, clientY: 50 });
      fireEvent.pointerMove(gridItemForSlug("element-9974")!, { clientX: 705, clientY: 50 });
      await flushAsync();
      fireEvent.pointerMove(gridItemForSlug("element-9970")!, { clientX: 100, clientY: 50 });
      await flushAsync();
      await press("ArrowRight");
      expect(focused("element-9971")).toBe(true);
    });

    it("forgets the step when the layout changes", async () => {
      const { elements, rerender } = await onMiddleElement("pair-layout");
      await press("ArrowLeft");
      expect(focused("element-9970")).toBe(true);
      rerender(<Grid {...BASE_PROPS} elements={[...elements, picture(9977, SHORT)]} currentTag="pair-layout" />);
      await flushAsync();
      expect(focused("element-9970")).toBe(true);
      await press("ArrowRight");
      expect(focused("element-9971")).toBe(true);
    });
  });

  it("opens the batch delete confirmation with the macOS Delete key", async () => {
    vi.useFakeTimers();

    const onDeleteSelectedElements = vi.fn(async () => undefined);
    const elements = [makeElement(9527), makeElement(9528)];
    setElementHeight(9527, 200);
    setElementHeight(9528, 220);

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        onDeleteSelectedElements={onDeleteSelectedElements}
      />,
    );
    await flushAsync();

    for (const slug of ["element-9527", "element-9528"]) {
      fireEvent.click(document.querySelector(`[data-element-slug="${slug}"]`)!, {
        metaKey: true,
      });
    }
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.keyDown(window, { key: "Backspace" });
    await flushPromises();

    const dialog = screen.getByRole("alertdialog", {
      name: "Delete selected elements?",
    });
    expect(onDeleteSelectedElements).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await flushPromises();

    // No media offered: no media analysis, as for one element.
    expect(onDeleteSelectedElements).toHaveBeenCalledWith(["element-9527", "element-9528"], false, []);
  });

  it("uses Grid keyboard focus, not stale DOM focus, for Enter in group selection", async () => {
    vi.useFakeTimers();

    const onElementClick = vi.fn();
    const elements = [makeElement(9524), makeElement(9525), makeElement(9526)];
    setElementHeight(9524, 200);
    setElementHeight(9525, 220);
    setElementHeight(9526, 240);

    render(<Grid {...BASE_PROPS} onElementClick={onElementClick} elements={elements} />);
    await flushAsync();

    const firstNode = document.querySelector('[data-element-slug="element-9524"]') as HTMLElement;

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9524")).toHaveAttribute("data-feed-grid-item-selected", "true");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9525")).toHaveAttribute("data-feed-grid-item-focused", "true");

    fireEvent.keyDown(firstNode, { key: "Enter" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9524")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9525")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(screen.getByText("2 elements selected")).toBeInTheDocument();
  });

  it("opens a focused-element batch menu with Command-K while group selection is active", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9531), makeElement(9532)];
    setElementHeight(9531, 200);
    setElementHeight(9532, 220);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    const focusedWrapper = gridItemForSlug("element-9531");
    const batchMenu = document.querySelector("[data-feed-grid-batch-menu]") as HTMLElement;
    expect(focusedWrapper?.querySelector("[data-feed-grid-batch-menu-trigger]")).toHaveAttribute("data-state", "open");
    expect(batchMenu).toBeInTheDocument();
    expect(within(batchMenu).getByText("1 element")).toBeInTheDocument();
    const connectItem = within(batchMenu).getByText("Connect").closest("[role='menuitem']");
    const deleteItem = within(batchMenu).getByText("Delete").closest("[role='menuitem']");
    expect(connectItem?.querySelector("svg")).toBeTruthy();
    expect(deleteItem?.querySelector("[data-menu-icon-slot]")).toBeTruthy();
    expect(deleteItem?.querySelector("svg")).toBeTruthy();
    expect(within(batchMenu).queryByText("Disconnect")).toBeNull();
    expect(within(batchMenu).queryByText("Source")).toBeNull();
    expect(within(batchMenu).queryByText("Rename…")).toBeNull();

    fireEvent.keyDown(batchMenu, { key: "Escape" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.querySelector("[data-feed-grid-batch-menu]")).not.toBeInTheDocument();
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeInTheDocument();
    expect(gridItemForSlug("element-9531")).toHaveAttribute("data-feed-grid-item-selected", "true");
  });

  it("opens the batch menu with its own chord rebound after the feed rendered (Б5.3, Ф11)", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9541), makeElement(9542)];
    setElementHeight(9541, 200);
    setElementHeight(9542, 220);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Settings rebinds the menu's chord while the feed is on screen; nothing in
    // the feed re-renders for it.
    act(() => setCommandOverrides({ "open-menu": { key: "j", meta: true } }));
    try {
      // The focused element's badge shows the chord the press will answer.
      const badge = document.querySelector("[data-feed-grid-action-badge]");
      expect(badge).toHaveTextContent(commandById("open-menu").combo);
      expect(badge).not.toHaveTextContent("⌘K");

      const old = fireEvent.keyDown(window, { key: "k", metaKey: true });
      await act(async () => {
        await Promise.resolve();
      });
      expect(old).toBe(true);
      expect(document.querySelector("[data-feed-grid-batch-menu]")).not.toBeInTheDocument();

      const rebound = fireEvent.keyDown(window, { key: "j", metaKey: true });
      await act(async () => {
        await Promise.resolve();
      });
      expect(rebound).toBe(false);
      expect(document.querySelector("[data-feed-grid-batch-menu]")).toBeInTheDocument();
    } finally {
      setCommandOverrides({});
    }
  });

  it("right-clicks a selected element into a selection menu without single-element commands", async () => {
    vi.useFakeTimers();

    const onDeleteSelectedElements = vi.fn();
    const elements = [makeElement(9541), makeElement(9542)];
    setElementHeight(9541, 200);
    setElementHeight(9542, 220);

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        onDeleteSelectedElements={onDeleteSelectedElements}
      />,
    );
    await flushAsync();

    for (const slug of ["element-9541", "element-9542"]) {
      fireEvent.click(document.querySelector(`[data-element-slug="${slug}"]`) as HTMLElement, {
        metaKey: true,
      });
      await act(async () => {
        await Promise.resolve();
      });
    }

    fireEvent.contextMenu(document.querySelector('[data-element-slug="element-9541"]') as HTMLElement);
    await act(async () => {
      await Promise.resolve();
    });

    const menu = document.querySelector(
      "[data-feed-grid-selection-context-menu]",
    ) as HTMLElement;
    expect(menu).toBeInTheDocument();
    expect(within(menu).getByText("2 elements")).toBeInTheDocument();

    // Commands that address a single file or URL have no group meaning, so the
    // selection menu does not offer them at all.
    for (const label of ["Reveal in Finder", "Copy Path", "Rename…", "Source", "Copy Link"]) {
      expect(within(menu).queryByText(label)).toBeNull();
    }
    expect(within(menu).getByText("Connect")).toBeInTheDocument();
    expect(within(menu).getByText("Delete")).toBeInTheDocument();

    fireEvent.click(within(menu).getByText("Delete"));
    await flushPromises();

    const dialog = document.querySelector("[role='alertdialog']") as HTMLElement;
    expect(dialog).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await flushPromises();

    // The whole point: the click landed on one element, the delete covers both.
    expect(onDeleteSelectedElements).toHaveBeenCalledWith(["element-9541", "element-9542"], false, []);
  });

  it("keeps the single-element menu when the right-clicked element is outside the selection", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9543), makeElement(9544)];
    setElementHeight(9543, 200);
    setElementHeight(9544, 220);

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9543"]') as HTMLElement, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.contextMenu(document.querySelector('[data-element-slug="element-9544"]') as HTMLElement);
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.querySelector("[data-feed-grid-selection-context-menu]")).toBeNull();
    // The element's menu, off an anchor of no size on the point of the click
    // (SPEC_MENU_WINDOW.md, МО10, МО68).
    expect(document.querySelector("[data-element-point-menu-anchor]")).not.toBeNull();
    const menu = document.querySelector("[role='menu']") as HTMLElement;
    expect([menu.getAttribute("data-side"), menu.getAttribute("data-align")]).toEqual(["right", "start"]);
    expect(within(menu).getByText("Reveal in Finder")).toBeInTheDocument();
  });

  it("shows collection-scoped Disconnect in the focused-element batch menu outside Everything", async () => {
    vi.useFakeTimers();

    const onBatchSetTag = vi.fn();
    const elements = [makeElement(9533), makeElement(9534)];
    setElementHeight(9533, 200);
    setElementHeight(9534, 220);

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        currentTag="test"
        onBatchSetTag={onBatchSetTag}
      />,
    );
    await flushAsync();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    const batchMenu = document.querySelector("[data-feed-grid-batch-menu]") as HTMLElement;
    const disconnectItem = within(batchMenu).getByText("Disconnect").closest("[role='menuitem']");
    expect(disconnectItem?.querySelector("[data-menu-icon-slot]")).toBeTruthy();
    expect(disconnectItem?.querySelector("svg")).toBeTruthy();

    fireEvent.click(within(batchMenu).getByText("Disconnect"));
    await act(async () => {
      await Promise.resolve();
    });

    // The menu closes; the selection waits for the answer (SPEC_DEEP_AUDIT.md,
    // Е6.1).
    expect(document.querySelector("[data-feed-grid-batch-menu]")).not.toBeInTheDocument();
    expect(document.querySelector("[data-feed-selection-action-bar]")).not.toBeNull();
    expect(onBatchSetTag).not.toHaveBeenCalled();

    await act(async () => {
      vi.runOnlyPendingTimers();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onBatchSetTag).toHaveBeenCalledWith(["element-9533"], "test", false);
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeNull();
  });

  it("exports selected elements as the drag group and hides the action island while dragging", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9571), makeElement(9572), makeElement(9573)];
    setElementHeight(9571, 200);
    setElementHeight(9572, 220);
    setElementHeight(9573, 240);

    const { rerender } = render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9571"]')!, { metaKey: true });
    fireEvent.click(document.querySelector('[data-element-slug="element-9572"]')!, { metaKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.querySelector('[data-element-slug="element-9571"]')).toHaveAttribute(
      "data-feed-element-drag-count",
      "2",
    );
    expect(document.querySelector('[data-element-slug="element-9571"]')).toHaveAttribute(
      "data-feed-element-drag-slugs",
      "element-9571 element-9572",
    );
    expect(document.querySelector('[data-element-slug="element-9572"]')).toHaveAttribute(
      "data-feed-element-drag-slugs",
      "element-9572 element-9571",
    );
    expect(document.querySelector('[data-element-slug="element-9573"]')).not.toHaveAttribute(
      "data-feed-element-drag-count",
    );
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeInTheDocument();

    rerender(<Grid {...BASE_PROPS} elements={elements} elementDragActive />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeNull();
    expect(gridItemForSlug("element-9571")).toHaveAttribute(
      "data-feed-grid-item-selected",
      "true",
    );
  });

  it("clears group selection on empty-grid click and route change", async () => {
    vi.useFakeTimers();

    const onElementClick = vi.fn();
    const elements = [makeElement(9551), makeElement(9552)];
    setElementHeight(9551, 200);
    setElementHeight(9552, 220);

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={elements} onElementClick={onElementClick} />,
    );
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9551"]')!, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9551")).toHaveAttribute("data-feed-grid-item-selected", "true");

    fireEvent.pointerDown(document.querySelector("[data-grid-scroll]")!, {
      pointerId: 1,
      button: 0,
      clientX: 120,
      clientY: 120,
    });
    fireEvent.pointerUp(document.querySelector("[data-grid-scroll]")!, {
      pointerId: 1,
      clientX: 120,
      clientY: 120,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9551")).not.toHaveAttribute("data-feed-grid-item-selected");

    fireEvent.click(document.querySelector('[data-element-slug="element-9551"]')!, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(document.querySelector('[data-element-slug="element-9552"]')!);
    await act(async () => {
      await Promise.resolve();
    });
    expect(onElementClick).not.toHaveBeenCalled();
    expect(gridItemForSlug("element-9551")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9552")).toHaveAttribute("data-feed-grid-item-selected", "true");

    fireEvent.click(document.querySelector('[data-element-slug="element-9551"]')!, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(gridItemForSlug("element-9551")).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(gridItemForSlug("element-9552")).toHaveAttribute("data-feed-grid-item-selected", "true");

    rerender(<Grid {...BASE_PROPS} elements={elements} currentTag="next-channel" onElementClick={onElementClick} />);
    await flushAsync();
    expect(gridItemForSlug("element-9551")).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(gridItemForSlug("element-9552")).not.toHaveAttribute("data-feed-grid-item-selected");
  });

  it("clears group selection when Detail opens outside Grid", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(9561), makeElement(9562)];
    setElementHeight(9561, 200);
    setElementHeight(9562, 220);

    const { rerender } = render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9561"]')!, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridItemForSlug("element-9561")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeInTheDocument();

    rerender(<Grid {...BASE_PROPS} elements={elements} detailOpen />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridItemForSlug("element-9561")).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeNull();
  });

  it("toggles individual elements with Shift-click instead of selecting a range", async () => {
    vi.useFakeTimers();

    const elements = [
      makeElement(9511),
      makeElement(9512),
      makeElement(9513),
      makeElement(9514),
    ];
    for (const element of elements) {
      setElementHeight(element.id, 200);
    }

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9511"]')!, {
      shiftKey: true,
    });
    fireEvent.click(document.querySelector('[data-element-slug="element-9513"]')!, {
      shiftKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(gridItemForSlug("element-9511")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9512")).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(gridItemForSlug("element-9513")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9514")).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(screen.getByText("2 elements selected")).toBeInTheDocument();
  });

  it("selects every element intersecting an empty-area marquee drag", async () => {
    vi.useFakeTimers();

    const elements = [
      makeElement(9541),
      makeElement(9542),
      makeElement(9543),
      makeElement(9544),
    ];
    for (const element of elements) {
      setElementHeight(element.id, 200);
    }

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement;
    const layoutEl = document.querySelector("[data-grid-layout]") as HTMLElement;
    layoutEl.getBoundingClientRect = vi.fn(() => ({
      width: 1200,
      height: 300,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect);

    fireEvent.pointerDown(scrollEl, {
      pointerId: 1,
      button: 0,
      clientX: 300,
      clientY: 10,
    });
    fireEvent.pointerMove(scrollEl, {
      pointerId: 1,
      clientX: 700,
      clientY: 220,
    });
    await act(async () => {
      await Promise.resolve();
    });

    const marquee = document.querySelector("[data-feed-grid-marquee-selection]") as HTMLElement;
    expect(marquee).toBeTruthy();
    expect(marquee).toHaveStyle({
      left: "300px",
      top: "10px",
      width: "400px",
      height: "210px",
    });
    expect(gridItemForSlug("element-9541")).not.toHaveAttribute("data-feed-grid-item-selected");
    expect(gridItemForSlug("element-9542")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9543")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9544")).not.toHaveAttribute("data-feed-grid-item-selected");

    fireEvent.pointerUp(scrollEl, {
      pointerId: 1,
      clientX: 700,
      clientY: 220,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.querySelector("[data-feed-grid-marquee-selection]")).toBeNull();
    expect(screen.getByText("2 elements selected")).toBeInTheDocument();
  });

  /// SPEC_GROUP_SELECTION.md, «Marquee With Shift»: decision of the user 29.12.2026.
  it("draws the marquee from an element with Shift held, adds to the selection and opens nothing on release", async () => {
    vi.useFakeTimers();
    const elements = [9551, 9552, 9553, 9554].map((id) => makeElement(id));
    for (const { id } of elements) setElementHeight(id, 200);
    const onElementClick = vi.fn();
    render(<Grid {...BASE_PROPS} elements={elements} onElementClick={onElementClick} />);
    await flushAsync();
    const layoutEl = document.querySelector("[data-grid-layout]") as HTMLElement;
    layoutEl.getBoundingClientRect = vi.fn(() => new DOMRect(0, 0, 1200, 300));
    const nodeOf = (id: number) => document.querySelector(`[data-element-slug="element-${id}"]`) as HTMLElement;
    const selected = () => elements.map(({ slug }) => slug).filter((slug) => gridItemForSlug(slug)?.hasAttribute("data-feed-grid-item-selected"));
    const at = (x: number, y: number, more = {}) => ({ pointerId: 1, button: 0, buttons: 1, shiftKey: true, detail: 1, clientX: x, clientY: y, ...more });
    const from = nodeOf(9552);

    // A press without a drag is Shift+click still.
    fireEvent.click(nodeOf(9551), at(20, 20));
    expect(selected()).toEqual(["element-9551"]);
    fireEvent.pointerDown(from, at(500, 100));
    fireEvent.pointerMove(from, at(502, 101));
    expect(document.querySelector("[data-feed-grid-marquee-selection]")).toBeNull();
    fireEvent.pointerUp(from, at(502, 101, { buttons: 0 }));
    expect(selected()).toEqual(["element-9551"]);

    // Let go off the feed, the press is over by the next move.
    fireEvent.pointerDown(from, at(500, 100));
    fireEvent.pointerMove(from, at(700, 150, { buttons: 0 }));
    expect(selected()).toEqual(["element-9551"]);

    // The rectangle adds what it covers and gives back what it leaves.
    fireEvent.pointerDown(from, at(500, 100));
    fireEvent.pointerMove(from, at(700, 150));
    expect(document.querySelector("[data-feed-grid-marquee-selection]")).not.toBeNull();
    expect(selected()).toEqual(["element-9551", "element-9552", "element-9553"]);
    fireEvent.pointerMove(from, at(510, 150));
    expect(selected()).toEqual(["element-9551", "element-9552"]);
    fireEvent.pointerUp(from, at(510, 150, { buttons: 0 }));
    fireEvent.click(from, at(510, 150));
    expect(document.querySelector("[data-feed-grid-marquee-selection]")).toBeNull();
    expect(selected()).toEqual(["element-9551", "element-9552"]);

    // The next click is an element's own again; with ⌘ there is no marquee.
    fireEvent.pointerDown(from, at(500, 100));
    fireEvent.pointerUp(from, at(500, 100));
    fireEvent.click(from, at(500, 100));
    expect(selected()).toEqual(["element-9551"]);
    fireEvent.pointerDown(from, at(500, 100, { metaKey: true }));
    fireEvent.pointerMove(from, at(700, 150, { metaKey: true }));
    expect(document.querySelector("[data-feed-grid-marquee-selection]")).toBeNull();
    expect(onElementClick).not.toHaveBeenCalled();
  });

  /// SPEC_FEED_SCROLL_PERFORMANCE.md, «Переход в начало и в конец ленты»:
  /// decisions of the user 28.12.2026.
  it("takes ⌘↓ and End to the end of the whole feed, ⌘↑ and Home to its start, and leaves the keys where the feed hears none", async () => {
    vi.useFakeTimers();
    const all = Array.from({ length: 80 }, (_, index) => makeElement(9801 + index));
    for (const { id } of all) setElementHeight(id, 300);
    const onLoadMoreElements = vi.fn(async () => {});
    const view = (count: number, more: boolean, loading = false, props = {}) => (
      <Grid {...BASE_PROPS} elements={all.slice(0, count)} hasMoreElements={more} loadingMoreElements={loading} onLoadMoreElements={onLoadMoreElements} {...props} />
    );
    const { rerender } = render(view(40, true));
    await flushAsync();
    const feed = document.querySelector("[data-grid-scroll]") as HTMLElement;
    const layout = document.querySelector("[data-grid-layout]") as HTMLElement;
    const mounted = () => [...document.querySelectorAll<HTMLElement>("[data-feed-grid-item]")].map((node) => Number(node.dataset.feedGridItemIndex));
    const chord = async (key: string, target: Window | Element = window) => {
      const taken = !fireEvent.keyDown(target, { key, metaKey: true });
      await flushAsync();
      return taken;
    };
    onLoadMoreElements.mockClear();

    // The rest is read first, and the feed waits for it where it stands.
    onLoadMoreElements.mockImplementation(() => new Promise(() => {}));
    expect(await chord("ArrowDown")).toBe(true);
    expect(onLoadMoreElements).toHaveBeenCalledWith({ rest: true });
    rerender(view(40, true, true));
    await flushAsync();
    expect(feed.scrollTop).toBe(0);
    rerender(view(80, false));
    await flushAsync();
    const end = feed.scrollTop;
    expect(end).toBeGreaterThan(Number.parseFloat(layout.style.height) / 2);
    expect(mounted()).toContain(79);
    expect(mounted()).not.toContain(0);

    expect(await chord("ArrowUp")).toBe(true);
    expect(feed.scrollTop).toBe(0);
    expect(mounted()).toContain(0);
    expect(mounted()).not.toContain(79);

    const plain = async (key: string, target: Window | Element = window) => {
      const taken = !fireEvent.keyDown(target, { key });
      await flushAsync();
      return taken;
    };
    expect(await plain("End")).toBe(true);
    expect(feed.scrollTop).toBe(end);
    expect(await plain("Home")).toBe(true);
    expect(feed.scrollTop).toBe(0);

    // A field and an open element keep the keys.
    const field = document.body.appendChild(document.createElement("input"));
    expect([await chord("ArrowDown", field), await plain("End", field)]).toEqual([false, false]);
    field.remove();
    rerender(view(80, false, false, { keyboardNavigationDisabled: true }));
    expect([await chord("ArrowDown"), await plain("End")]).toEqual([false, false]);
    expect(feed.scrollTop).toBe(0);

    // The rest cannot be read: the end of what is loaded.
    rerender(view(40, true));
    await flushAsync();
    onLoadMoreElements.mockImplementation(async () => {});
    await chord("ArrowDown");
    expect(feed.scrollTop).toBeGreaterThan(0);
    expect(feed.scrollTop).toBeLessThan(end);
    await chord("ArrowUp");

    // An arrow or a press while the rest is on its way drops the jump.
    onLoadMoreElements.mockImplementation(() => new Promise(() => {}));
    for (const leave of [() => fireEvent.keyDown(window, { key: "ArrowRight" }), () => fireEvent.pointerDown(feed, { button: 2 })]) {
      rerender(view(40, true));
      await flushAsync();
      await chord("ArrowDown");
      leave();
      rerender(view(80, false));
      await flushAsync();
      expect(feed.scrollTop).toBe(0);
    }
  });

  it("scrolls the feed and keeps selecting while a marquee drag is held at the edge", async () => {
    vi.useFakeTimers();

    const elements = [
      makeElement(9741),
      makeElement(9742),
      makeElement(9743),
      makeElement(9744),
    ];
    for (const element of elements) {
      setElementHeight(element.id, 200);
    }

    render(<Grid {...BASE_PROPS} elements={elements} />);
    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement;
    const layoutEl = document.querySelector("[data-grid-layout]") as HTMLElement;

    Object.defineProperty(scrollEl, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(scrollEl, "scrollHeight", { value: 2000, configurable: true });
    scrollEl.getBoundingClientRect = vi.fn(() => ({
      width: 1200,
      height: 400,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect);
    // The layout scrolls under a still pointer: its top follows scrollTop, so a
    // fixed client position maps to a growing layout coordinate.
    layoutEl.getBoundingClientRect = vi.fn(() => ({
      width: 1200,
      height: 2000,
      top: -scrollEl.scrollTop,
      left: 0,
      right: 1200,
      bottom: 2000 - scrollEl.scrollTop,
      x: 0,
      y: -scrollEl.scrollTop,
      toJSON: () => ({}),
    }) as DOMRect);

    fireEvent.pointerDown(scrollEl, {
      pointerId: 7,
      button: 0,
      clientX: 300,
      clientY: 10,
    });
    // Held inside the bottom edge band, and never moved again.
    fireEvent.pointerMove(scrollEl, {
      pointerId: 7,
      clientX: 700,
      clientY: 390,
    });
    await flushMicrotasks();

    expect(scrollEl.scrollTop).toBe(0);

    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });

    expect(scrollEl.scrollTop).toBeGreaterThan(0);

    const marquee = document.querySelector("[data-feed-grid-marquee-selection]") as HTMLElement;
    // The rectangle grew past the original pointer position by exactly the
    // distance the feed scrolled underneath it.
    expect(Number.parseFloat(marquee.style.height)).toBeCloseTo(380 + scrollEl.scrollTop, 1);

    fireEvent.pointerUp(scrollEl, {
      pointerId: 7,
      clientX: 700,
      clientY: 390,
    });
    await flushMicrotasks();

    expect(document.querySelector("[data-feed-grid-marquee-selection]")).toBeNull();
  });

  it("runs the collection-scoped Disconnect action against the selected slugs", async () => {
    vi.useFakeTimers();

    const onBatchSetTag = vi.fn();
    const elements = [makeElement(9521), makeElement(9522)];
    setElementHeight(9521, 200);
    setElementHeight(9522, 220);

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        currentTag="test"
        onBatchSetTag={onBatchSetTag}
      />,
    );
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9521"]')!, {
      metaKey: true,
    });
    fireEvent.click(document.querySelector('[data-element-slug="element-9522"]')!, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });

    const disconnectButton = screen.getByRole("button", { name: /Disconnect/i });
    expect(disconnectButton.querySelector("svg")).toBeNull();
    fireEvent.click(disconnectButton);
    await act(async () => {
      await Promise.resolve();
    });

    // The selection waits for the answer (SPEC_DEEP_AUDIT.md, Е6.1).
    expect(document.querySelector("[data-feed-selection-action-bar]")).not.toBeNull();
    expect(onBatchSetTag).not.toHaveBeenCalled();

    await act(async () => {
      vi.runOnlyPendingTimers();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onBatchSetTag).toHaveBeenCalledWith(
      ["element-9521", "element-9522"],
      "test",
      false,
    );
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeNull();
  });

  it("connects or disconnects every selected slug from the batch picker without mixed counts", async () => {
    vi.useFakeTimers();

    const onBatchSetTag = vi.fn();
    const elements = [makeElement(9531), makeElement(9532)];
    setElementHeight(9531, 200);
    setElementHeight(9532, 220);

    render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        tags={[
          { tag: "test", count: 1 },
          { tag: "all-connected", count: 2 },
        ]}
        onLoadElementTags={vi.fn(async () => (
          new Map([
            ["element-9531", ["test", "all-connected"]],
            ["element-9532", ["all-connected"]],
          ])
        ))}
        onBatchSetTag={onBatchSetTag}
      />,
    );
    await flushAsync();

    fireEvent.click(document.querySelector('[data-element-slug="element-9531"]')!, {
      metaKey: true,
    });
    fireEvent.click(document.querySelector('[data-element-slug="element-9532"]')!, {
      metaKey: true,
    });
    await act(async () => {
      await Promise.resolve();
    });

    const connectTrigger = within(
      document.querySelector("[data-feed-selection-action-bar]") as HTMLElement,
    ).getByRole("button", { name: /Connect/i });
    // The picker opens on the click (SPEC_TABS.md, В88).
    fireEvent.pointerDown(connectTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(connectTrigger);
    await act(async () => {
      await Promise.resolve();
    });

    const testRow = screen.getByText("test").closest("[data-batch-collection-row]") as HTMLElement;
    expect(testRow).toHaveAttribute("data-batch-collection-row-state", "not-all");
    expect(within(testRow).getByRole("button", { name: "Connect test" })).toBeInTheDocument();
    expect(within(testRow).queryByText("1/2")).not.toBeInTheDocument();
    expect(testRow).toHaveAttribute("data-collection-picker-row-active", "true");

    fireEvent.click(within(testRow).getByRole("button", { name: "Connect test" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(testRow).toHaveAttribute("data-batch-collection-row-state", "all");
    expect(within(testRow).getByRole("button", { name: "Disconnect test" })).toHaveTextContent("Disconnect");
    expect(onBatchSetTag).not.toHaveBeenCalled();

    await act(async () => {
      vi.runOnlyPendingTimers();
      await Promise.resolve();
    });
    expect(onBatchSetTag).toHaveBeenLastCalledWith(
      ["element-9531", "element-9532"],
      "test",
      true,
    );

    const allConnectedRow = screen.getByText("all-connected").closest("[data-batch-collection-row]") as HTMLElement;
    expect(allConnectedRow).toHaveAttribute("data-batch-collection-row-state", "all");
    expect(within(allConnectedRow).getByRole("button", { name: "Disconnect all-connected" })).toHaveTextContent("Connected");
    fireEvent.pointerMove(allConnectedRow);
    expect(within(allConnectedRow).getByRole("button", { name: "Disconnect all-connected" })).toHaveTextContent("Disconnect");
    fireEvent.click(within(allConnectedRow).getByRole("button", { name: "Disconnect all-connected" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(allConnectedRow).toHaveAttribute("data-batch-collection-row-state", "not-all");
    expect(within(allConnectedRow).getByRole("button", { name: "Connect all-connected" })).toHaveTextContent("Connect");
    expect(onBatchSetTag).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.runOnlyPendingTimers();
      await Promise.resolve();
    });
    expect(onBatchSetTag).toHaveBeenLastCalledWith(
      ["element-9531", "element-9532"],
      "all-connected",
      false,
    );
  });

  it("keeps the first paint skeleton-only until the current generation is measured", async () => {
    vi.useFakeTimers();

    const elements = [makeElement(901), makeElement(902), makeElement(903), makeElement(904)];
    setElementHeight(901, 200);
    setElementHeight(902, 300);
    setElementHeight(903, 250);
    setElementHeight(904, 180);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="fresh-skeleton" />);

    expect(readRenderedPositions()).toHaveLength(0);

    await flushAsync();

    const positions = readRenderedPositions();
    expect(positions).toHaveLength(4);
    assertPositionsMatchFreshLayout(elements, positions, 1200);
  });

  it("after adding a new element, no elements collapse (the save-new-element bug)", async () => {
    vi.useFakeTimers();

    const initialElements = [
      makeElement(1),
      makeElement(2),
      makeElement(3),
      makeElement(4),
    ];
    setElementHeight(1, 200);
    setElementHeight(2, 300);
    setElementHeight(3, 250);
    setElementHeight(4, 180);

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={initialElements} />,
    );
    await flushAsync();

    // Simulate a clipper save: new element id=5 added to the channel at
    // the FRONT of the array (newest-first sort, as the feed read returns).
    // Placing it at the front means its (possibly stale/fallback) height
    // affects every subsequent element's column placement — which is what
    // makes the stale-layout bug visible.
    setElementHeight(5, 220);
    const afterSave = [makeElement(5), ...initialElements];
    rerender(<Grid {...BASE_PROPS} elements={afterSave} />);
    await flushAsync();

    const positions = readRenderedPositions();

    expect(positions.map((p) => p.slug).sort()).toEqual([
      "element-1",
      "element-2",
      "element-3",
      "element-4",
      "element-5",
    ]);

    assertPositionsMatchFreshLayout(afterSave, positions, 1200);
  });

  it("unmount before measurement completes → remount reuses clean state", async () => {
    vi.useFakeTimers();

    const elements = [
      makeElement(200),
      makeElement(201),
      makeElement(202),
      makeElement(203),
      makeElement(204),
      makeElement(205),
    ];
    setElementHeight(200, 150);
    setElementHeight(201, 280);
    setElementHeight(202, 210);
    setElementHeight(203, 370);
    setElementHeight(204, 190);
    setElementHeight(205, 240);

    // Mount and IMMEDIATELY unmount, without flushing — measurement pass
    // is in flight at unmount time. Handler may fire onto an unmounted
    // component; its side-effects on module-level memoryCache persist.
    const first = render(
      <Grid {...BASE_PROPS} elements={elements} currentTag="alpha" />,
    );
    // Minimal flush: microtasks only, no timers. Gives React a chance to
    // run effects but NOT to complete the measurement pass.
    await act(async () => {
      await Promise.resolve();
    });
    first.unmount();

    // Now remount. Depending on what in-flight state leaked into the
    // module-level cache, this mount may or may not build a correct
    // layout.
    render(<Grid {...BASE_PROPS} elements={elements} currentTag="alpha" />);
    await flushAsync();

    const positions = readRenderedPositions();
    expect(positions.length).toBe(6);
    assertPositionsMatchFreshLayout(elements, positions, 1200);
  });

  it("rapid elements prop thrashing does not corrupt layout", async () => {
    vi.useFakeTimers();

    const elementsA = [makeElement(300), makeElement(301), makeElement(302)];
    const elementsB = [makeElement(310), makeElement(311), makeElement(312), makeElement(313)];
    setElementHeight(300, 200);
    setElementHeight(301, 300);
    setElementHeight(302, 150);
    setElementHeight(310, 180);
    setElementHeight(311, 220);
    setElementHeight(312, 400);
    setElementHeight(313, 170);

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={elementsA} currentTag="alpha" />,
    );
    // Barely any flush — measurement is in flight.
    await act(async () => {
      await Promise.resolve();
    });

    // Thrash: flip back and forth while measurement is still pending.
    rerender(<Grid {...BASE_PROPS} elements={elementsB} currentTag="beta" />);
    await act(async () => {
      await Promise.resolve();
    });
    rerender(<Grid {...BASE_PROPS} elements={elementsA} currentTag="alpha" />);
    await act(async () => {
      await Promise.resolve();
    });
    rerender(<Grid {...BASE_PROPS} elements={elementsB} currentTag="beta" />);
    await flushAsync();

    const positions = readRenderedPositions();
    expect(positions.length).toBe(4);
    assertPositionsMatchFreshLayout(elementsB, positions, 1200);
  });

  it("after unmount+remount (simulates leave+revisit), layout from layoutCache stays valid", async () => {
    vi.useFakeTimers();

    const elementsA = [
      makeElement(100),
      makeElement(101),
      makeElement(102),
      makeElement(103),
      makeElement(104),
      makeElement(105),
      makeElement(106),
      makeElement(107),
    ];
    setElementHeight(100, 210);
    setElementHeight(101, 340);
    setElementHeight(102, 180);
    setElementHeight(103, 260);
    setElementHeight(104, 290);
    setElementHeight(105, 150);
    setElementHeight(106, 400);
    setElementHeight(107, 230);

    // ── First visit ────────────────────────────────────────────────────
    const first = render(
      <Grid {...BASE_PROPS} elements={elementsA} currentTag="alpha" />,
    );
    await flushAsync();

    const positionsFirst = readRenderedPositions();
    expect(positionsFirst.length).toBe(8);
    assertPositionsMatchFreshLayout(elementsA, positionsFirst, 1200);

    // ── Leave ──────────────────────────────────────────────────────────
    first.unmount();

    // ── Revisit ────────────────────────────────────────────────────────
    // Fresh mount with the SAME elements content. Module-level layoutCache
    // and memoryCache still hold entries from the first visit. This is
    // exactly the state after navigating away and back (Grid unmounts on
    // "/" ↔ "/channel/X" transitions because AllElementsPage and ChannelPage
    // are different `<Route>`s).
    render(<Grid {...BASE_PROPS} elements={elementsA} currentTag="alpha" />);
    await flushAsync();

    const positionsSecond = readRenderedPositions();
    expect(positionsSecond.length).toBe(8);
    assertPositionsMatchFreshLayout(elementsA, positionsSecond, 1200);

    // Extra invariant: positions must be BIT-EQUAL between visits, since
    // the same elements + same heights must produce the same layout.
    const byIdFirst = new Map(
      positionsFirst.map((p) => [p.slug, { left: p.left, top: p.top }]),
    );
    for (const p of positionsSecond) {
      const prev = byIdFirst.get(p.slug);
      if (!prev) continue;
      if (Math.abs(p.left - prev.left) > 0.5 || Math.abs(p.top - prev.top) > 0.5) {
        throw new Error(
          `Revisit position drift for ${p.slug}: first (${prev.left}, ${prev.top}), ` +
            `second (${p.left}, ${p.top})`,
        );
      }
    }
  });

  it("after channel revisit (elements identity changes, content same), layout stays valid", async () => {
    vi.useFakeTimers();

    const visitA = [
      makeElement(1),
      makeElement(2),
      makeElement(3),
      makeElement(4),
    ];
    setElementHeight(1, 200);
    setElementHeight(2, 300);
    setElementHeight(3, 250);
    setElementHeight(4, 180);

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={visitA} currentTag="alpha" />,
    );
    await flushAsync();

    // Go to channel B with different elements.
    const visitB = [makeElement(10), makeElement(11)];
    setElementHeight(10, 150);
    setElementHeight(11, 220);
    rerender(<Grid {...BASE_PROPS} elements={visitB} currentTag="beta" />);
    await flushAsync();

    // Return to channel A — new array identity, same ids, same content.
    const visitAAgain = [
      makeElement(1),
      makeElement(2),
      makeElement(3),
      makeElement(4),
    ];
    rerender(
      <Grid {...BASE_PROPS} elements={visitAAgain} currentTag="alpha" />,
    );
    await flushAsync();

    const positions = readRenderedPositions();
    expect(positions.length).toBe(4);
    assertPositionsMatchFreshLayout(visitAAgain, positions, 1200);
  });

  it("keeps the masonry layout DOM node mounted when elements grow", async () => {
    vi.useFakeTimers();

    const initial = Array.from({ length: 8 }, (_, i) => makeElement(3000 + i));
    for (const element of initial) {
      setElementHeight(element.id, 200);
    }

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={initial} currentTag="no-remount" />,
    );
    await flushAsync();

    const layoutNodeBefore = document.querySelector("[data-grid-layout]");
    expect(layoutNodeBefore).toBeTruthy();

    // Simulate a pagination page arriving: the element list grows, which changes
    // the generation key. The virtualized layout must reconcile in place, not
    // remount — remounting would tear down every mounted <img> and reset any
    // playing video.
    const grown = [
      ...initial,
      ...Array.from({ length: 4 }, (_, i) => makeElement(3100 + i)),
    ];
    for (const element of grown) {
      setElementHeight(element.id, 200);
    }
    rerender(<Grid {...BASE_PROPS} elements={grown} currentTag="no-remount" />);
    await flushAsync();

    const layoutNodeAfter = document.querySelector("[data-grid-layout]");
    expect(layoutNodeAfter).toBe(layoutNodeBefore);
  });

  it("re-measures when layout-relevant text changes at the same element ids", async () => {
    vi.useFakeTimers();

    const initial = [
      makeElement(911, { title: "One", body: "Body one" }),
      makeElement(912, { title: "Two", body: "Body two" }),
      makeElement(913, { title: "Three", body: "Body three" }),
    ];
    setElementHeight(911, 180);
    setElementHeight(912, 220);
    setElementHeight(913, 260);

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={initial} currentTag="layout-text-change" />,
    );
    await flushAsync();

    setElementHeight(911, 320);
    setElementHeight(912, 180);
    setElementHeight(913, 290);
    const updated = [
      makeElement(911, { title: "One updated", body: "Body one updated" }),
      makeElement(912, { title: "Two updated", body: "Body two updated" }),
      makeElement(913, { title: "Three updated", body: "Body three updated" }),
    ];
    rerender(<Grid {...BASE_PROPS} elements={updated} currentTag="layout-text-change" />);
    await flushAsync();

    const positions = readRenderedPositions();
    expect(positions.length).toBe(3);
    assertPositionsMatchFreshLayout(updated, positions, 1200);
  });

  it("re-measures when preview manifest changes at the same element ids", async () => {
    vi.useFakeTimers();

    const initial = [
      makeElement(921, {
        preview_manifest: JSON.stringify({
          kind: "image",
          primary_preview_path: "element-1.jpg",
          width: 480,
          height: 320,
          tiles: [],
          overflow_count: 0,
        }),
      }),
      makeElement(922),
      makeElement(923),
    ];
    setElementHeight(921, 200);
    setElementHeight(922, 220);
    setElementHeight(923, 260);

    const { rerender } = render(
      <Grid {...BASE_PROPS} elements={initial} currentTag="layout-preview-change" />,
    );
    await flushAsync();

    setElementHeight(921, 360);
    const updated = [
      makeElement(921, {
        preview_manifest: JSON.stringify({
          kind: "composite",
          primary_preview_path: "element-1.jpg",
          width: 480,
          height: 480,
          tiles: [
            { source_path: "a.jpg", preview_path: "a.jpg", width: 480, height: 480, is_video: false, is_video_poster: false },
            { source_path: "b.jpg", preview_path: "b.jpg", width: 480, height: 480, is_video: false, is_video_poster: false },
          ],
          overflow_count: 0,
        }),
      }),
      makeElement(922),
      makeElement(923),
    ];
    rerender(<Grid {...BASE_PROPS} elements={updated} currentTag="layout-preview-change" />);
    await flushAsync();

    const positions = readRenderedPositions();
    expect(positions.length).toBe(3);
    assertPositionsMatchFreshLayout(updated, positions, 1200);
  });

  it("uses the new resize generation without reusing stale wide positions", async () => {
    vi.useFakeTimers();

    const elements = [
      makeElement(400),
      makeElement(401),
      makeElement(402),
      makeElement(403),
    ];
    const wideParentWidth = 1200;
    const narrowParentWidth = 720;

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="alpha" />);
    await flushAsync();

    const widePositions = readRenderedPositions();
    assertPositionsMatchFreshLayout(elements, widePositions, wideParentWidth);

    act(() => {
      triggerResize(narrowParentWidth);
    });

    await flushAsync();

    const narrowPositions = readRenderedPositions();
    expect(narrowPositions).not.toEqual(widePositions);
    assertPositionsMatchFreshLayout(elements, narrowPositions, narrowParentWidth);
  });

  it("autoplays all sufficiently visible standard feed videos", async () => {
    vi.useFakeTimers();

    // Three rows of two videos, each row where one video of the former
    // single 280-px column stood.
    const ids = [1001, 1002, 1003, 1004, 1005, 1006];
    const elements = ids.map((id) => makeVideoElement(id));
    for (const id of ids) {
      setElementHeight(id, 300);
    }
    const surfaceOf = (id: number) => document.querySelector(
      `[data-element-slug='element-${id}'] [data-feed-video-surface='true']`,
    );

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="video-feed" />);

    act(() => {
      triggerResize(TWO_COLUMNS_OF_280, 800);
    });

    await flushAsync();

    expect(document.querySelectorAll("[data-feed-video-surface='true']")).toHaveLength(6);
    for (const id of ids) {
      expect(surfaceOf(id)).toBeTruthy();
    }

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();

    act(() => {
      if (scrollEl) {
        scrollEl.scrollTop = 500;
        scrollEl.dispatchEvent(new Event("scroll"));
      }
    });

    await flushAsync();

    // The first row left the autoplay window; the rows below keep playing.
    expect(document.querySelectorAll("[data-feed-video-surface='true']")).toHaveLength(4);
    expect(surfaceOf(1001)).toBeFalsy();
    expect(surfaceOf(1002)).toBeFalsy();
    for (const id of ids.slice(2)) {
      expect(surfaceOf(id)).toBeTruthy();
    }
  });

  it("prewarms standard feed video before the element enters the visible viewport", async () => {
    vi.useFakeTimers();

    // One tall spacer per column pushes the video element past the viewport.
    const spacer = (id: number) => makeElement(id, {
      element_kind: "media",
      body: "",
      media_file: "tall-prewarm-spacer.jpg",
      width: 100,
      height: 136,
      // Its artifact sits at the tall end of the allowed range, so the
      // height is reserved without relying on an out-of-range shape.
      preview_manifest: JSON.stringify({
        kind: "image",
        primary_preview_path: "tall-prewarm-spacer.jpg",
        width: 100,
        height: 155,
        preview_width: 100,
        preview_height: 155,
        tiles: [
          {
            source_path: "tall-prewarm-spacer.jpg",
            preview_path: "tall-prewarm-spacer.jpg",
            width: 100,
            height: 155,
            preview_width: 100,
            preview_height: 155,
            is_video: false,
            is_video_poster: false,
          },
        ],
        overflow_count: 0,
      }),
    });
    const elements = [spacer(1400), spacer(1402), makeVideoElement(1401)];
    setElementHeight(1401, 300);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="video-prewarm" />);

    act(() => {
      triggerResize(TWO_COLUMNS_OF_280, 400);
    });

    await flushAsync();

    const positions = readRenderedPositions();
    const videoElement = positions.find((pos) => pos.slug === "element-1401");
    expect(videoElement).toBeTruthy();
    expect(videoElement!.top).toBeGreaterThan(400);
    expect(
      document.querySelector(
        "[data-element-slug='element-1401'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
  });

  it("keeps standard feed video playing until it leaves the expanded autoplay window", async () => {
    vi.useFakeTimers();

    const elements = [makeVideoElement(1501)];
    setElementHeight(1501, 300);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="video-linger" />);

    act(() => {
      triggerResize(280, 400);
    });

    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();
    expect(
      document.querySelector(
        "[data-element-slug='element-1501'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();

    act(() => {
      if (scrollEl) {
        scrollEl.scrollTop = 170;
        scrollEl.dispatchEvent(new Event("scroll"));
      }
    });

    await flushAsync();

    expect(
      document.querySelector(
        "[data-element-slug='element-1501'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();

    act(() => {
      if (scrollEl) {
        scrollEl.scrollTop = 340;
        scrollEl.dispatchEvent(new Event("scroll"));
      }
    });

    await flushAsync();

    expect(
      document.querySelector(
        "[data-element-slug='element-1501'] [data-feed-video-surface='true']",
      ),
    ).toBeFalsy();
  });

  it("plays both visible heavy clips up to the heavy pool limit", async () => {
    vi.useFakeTimers();

    const elements = [
      makeHeavyVideoElement(1601),
      makeHeavyVideoElement(1602),
    ];
    setElementHeight(1601, 300);
    setElementHeight(1602, 300);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="video-heavy-priority" />);

    act(() => {
      triggerResize(280, 400);
    });

    await flushAsync();

    const scrollEl = document.querySelector("[data-grid-scroll]") as HTMLElement | null;
    expect(scrollEl).toBeTruthy();

    act(() => {
      if (scrollEl) {
        scrollEl.scrollTop = 180;
        scrollEl.dispatchEvent(new Event("scroll"));
      }
    });

    await flushAsync();

    // Two heavy clips both inside the autoplay window fit the pool of 2.
    expect(
      document.querySelector(
        "[data-element-slug='element-1601'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
    expect(
      document.querySelector(
        "[data-element-slug='element-1602'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
  });

  it("keeps only the two most visible heavy videos active when more heavy elements compete", async () => {
    vi.useFakeTimers();

    const elements = [
      makeHeavyVideoElement(1201),
      makeHeavyVideoElement(1202),
      makeHeavyVideoElement(1203),
    ];
    setElementHeight(1201, 300);
    setElementHeight(1202, 300);
    setElementHeight(1203, 300);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="video-tie-break" />);

    act(() => {
      triggerResize(280, 800);
    });

    await flushAsync();

    // Pool of 2: the two top-most fully-visible heavy clips play, the third
    // (only partially visible) does not.
    expect(document.querySelectorAll("[data-feed-video-surface='true']")).toHaveLength(2);
    expect(
      document.querySelector(
        "[data-element-slug='element-1201'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
    expect(
      document.querySelector(
        "[data-element-slug='element-1202'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
    expect(
      document.querySelector(
        "[data-element-slug='element-1203'] [data-feed-video-surface='true']",
      ),
    ).toBeFalsy();
  });

  it("allows two heavy videos alongside visible standard videos", async () => {
    vi.useFakeTimers();

    const elements = [
      makeVideoElement(1301),
      makeHeavyVideoElement(1302),
      makeHeavyVideoElement(1303),
    ];
    setElementHeight(1301, 300);
    setElementHeight(1302, 300);
    setElementHeight(1303, 300);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="mixed-video-policy" />);

    act(() => {
      triggerResize(280, 800);
    });

    await flushAsync();

    // Standard clips are unbounded; both heavy clips fit the pool of 2.
    expect(document.querySelectorAll("[data-feed-video-surface='true']")).toHaveLength(3);
    expect(
      document.querySelector(
        "[data-element-slug='element-1301'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
    expect(
      document.querySelector(
        "[data-element-slug='element-1302'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
    expect(
      document.querySelector(
        "[data-element-slug='element-1303'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
  });

  it("uses visible playback surface, not full element height, for tall article-video elements", async () => {
    vi.useFakeTimers();

    const elements = [makeArticleVideoElement(1101)];
    setElementHeight(1101, 450);

    render(<Grid {...BASE_PROPS} elements={elements} currentTag="video-surface" />);

    act(() => {
      triggerResize(280, 180);
    });

    expect(document.querySelectorAll("[data-feed-video-surface='true']")).toHaveLength(0);

    await flushAsync();

    expect(document.querySelectorAll("[data-feed-video-surface='true']")).toHaveLength(1);
    expect(
      document.querySelector(
        "[data-element-slug='element-1101'] [data-feed-video-surface='true']",
      ),
    ).toBeTruthy();
  });
});

// SPEC_GROUP_SELECTION.md, «Batch Delete» (decision of 11.10.2026): every
// `Delete` of the selection goes through `requestDeleteSelection()` to one
// window of the feed.
describe("Grid — group delete window", () => {
  const PHOTO: DeleteElementMedia = {
    path: "Media/photo.jpg",
    file_name: "photo.jpg",
    kind: "image",
    referenced_by: ["element-9601"],
  };
  const COVER: DeleteElementMedia = {
    path: "Media/cover.jpg",
    file_name: "cover.jpg",
    kind: "image",
    referenced_by: ["Notes/Reader"],
  };

  function planWith(
    slugs: string[],
    unused: DeleteElementMedia[] = [],
    shared: DeleteElementMedia[] = [],
  ): DeleteElementsPlan {
    return {
      slugs,
      markdown_files: slugs.map((slug) => `${slug}.md`),
      unused_media: unused,
      shared_media: shared,
    };
  }

  type DeleteEntry = "bar" | "command-k" | "right-click" | "backspace";

  async function renderSelected(
    ids: number[],
    props: Partial<ComponentProps<typeof Grid>> = {},
  ): Promise<void> {
    vi.useFakeTimers();
    const elements = ids.map((id) => makeElement(id));
    ids.forEach((id, index) => setElementHeight(id, 200 + index * 20));
    render(<Grid {...BASE_PROPS} elements={elements} {...props} />);
    await flushAsync();
    // Select the elements from the keyboard, so the last one also holds the
    // focus the ⌘K menu opens on.
    fireEvent.keyDown(window, { key: "ArrowDown" });
    for (let index = 0; index < ids.length; index += 1) {
      if (index > 0) fireEvent.keyDown(window, { key: "ArrowRight" });
      fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
      await act(async () => {
        await Promise.resolve();
      });
    }
  }

  async function pressDelete(entry: DeleteEntry, slug: string): Promise<void> {
    if (entry === "bar") {
      const bar = document.querySelector("[data-feed-selection-action-bar]") as HTMLElement;
      fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    } else if (entry === "command-k") {
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      await act(async () => {
        await Promise.resolve();
      });
      const menu = document.querySelector("[data-feed-grid-batch-menu]") as HTMLElement;
      fireEvent.click(within(menu).getByText("Delete"));
    } else if (entry === "right-click") {
      fireEvent.contextMenu(document.querySelector(`[data-element-slug="${slug}"]`) as HTMLElement);
      await act(async () => {
        await Promise.resolve();
      });
      const menu = document.querySelector("[data-feed-grid-selection-context-menu]") as HTMLElement;
      fireEvent.click(within(menu).getByText("Delete"));
    } else {
      fireEvent.keyDown(window, { key: "Backspace" });
    }
    await flushPromises();
  }

  for (const entry of ["bar", "command-k", "right-click", "backspace"] as const) {
    it(`opens the one group window from ${entry}`, async () => {
      const onPrepareDeleteSelectedElements = vi.fn(async (slugs: string[]) => planWith(slugs));
      await renderSelected([9601, 9602], { onPrepareDeleteSelectedElements });

      await pressDelete(entry, "element-9601");

      expect(onPrepareDeleteSelectedElements).toHaveBeenCalledWith(["element-9601", "element-9602"]);
      expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
      expect(screen.getByRole("alertdialog", { name: "Delete selected elements?" })).toBeInTheDocument();
    });

    it(`opens Delete element? of the one selected element from ${entry}`, async () => {
      const onRequestDelete = vi.fn();
      const onPrepareDeleteSelectedElements = vi.fn(async (slugs: string[]) => planWith(slugs));
      await renderSelected([9611], { onRequestDelete, onPrepareDeleteSelectedElements });

      await pressDelete(entry, "element-9611");

      expect(onRequestDelete).toHaveBeenCalledWith("element-9611");
      expect(onPrepareDeleteSelectedElements).not.toHaveBeenCalled();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  }

  it("opens as a question without media to delete and never offers shared media", async () => {
    await renderSelected([9621, 9622], {
      onPrepareDeleteSelectedElements: async (slugs) => planWith(slugs, [], [COVER]),
    });
    await pressDelete("backspace", "element-9621");

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveAttribute("data-modal-width", "question");
    expect(within(dialog).queryByRole("button", { name: "Keep media" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(dialog.querySelector("[data-delete-media-previews]")).toBeNull();
  });

  it("shows the media to delete at content width; Delete takes them, Keep media keeps them", async () => {
    const onDeleteSelectedElements = vi.fn(async () => undefined);
    await renderSelected([9601, 9602], {
      onPrepareDeleteSelectedElements: async (slugs) => planWith(slugs, [PHOTO], [COVER]),
      onDeleteSelectedElements,
    });
    await pressDelete("backspace", "element-9601");

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveAttribute("data-modal-width", "content");
    const previews = dialog.querySelector("[data-delete-media-previews]") as HTMLElement;
    expect(within(previews).getByText("photo.jpg")).toBeInTheDocument();
    expect(within(previews).queryByText("cover.jpg")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await flushPromises();
    expect(onDeleteSelectedElements).toHaveBeenLastCalledWith(["element-9601", "element-9602"], true, [PHOTO]);

    // Success closes the window and clears the selection.
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.querySelector("[data-feed-selection-action-bar]")).toBeNull();
  });

  it("deletes only the elements with Keep media", async () => {
    const onDeleteSelectedElements = vi.fn(async () => undefined);
    await renderSelected([9603, 9604], {
      onPrepareDeleteSelectedElements: async (slugs) => planWith(slugs, [PHOTO]),
      onDeleteSelectedElements,
    });
    await pressDelete("backspace", "element-9603");

    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep media" }));
    await flushPromises();

    expect(onDeleteSelectedElements).toHaveBeenCalledWith(["element-9603", "element-9604"], false, []);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("stays open with Deleting… while the batch runs, and keeps the selection on failure", async () => {
    let fail: (error: Error) => void = () => {};
    const onDeleteSelectedElements = vi.fn(
      () => new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
    );
    await renderSelected([9631, 9632], {
      onPrepareDeleteSelectedElements: async (slugs) => planWith(slugs, [PHOTO]),
      onDeleteSelectedElements,
    });
    await pressDelete("bar", "element-9631");

    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await flushPromises();

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Deleting…" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Keep media" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();

    await act(async () => {
      fail(new Error("Permission denied (os error 13)"));
      await Promise.resolve();
    });
    await flushPromises();

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(dialog.querySelector("[data-delete-selected-error]")).toHaveTextContent(
      "Permission denied (os error 13)",
    );
    expect(within(dialog).getByRole("button", { name: "Delete" })).toBeEnabled();
    expect(gridItemForSlug("element-9631")).toHaveAttribute("data-feed-grid-item-selected", "true");
    expect(gridItemForSlug("element-9632")).toHaveAttribute("data-feed-grid-item-selected", "true");
  });

  it("shows the plan error and keeps Delete unavailable", async () => {
    await renderSelected([9641, 9642], {
      onPrepareDeleteSelectedElements: async () => {
        throw new Error("index is busy");
      },
    });
    await pressDelete("backspace", "element-9641");

    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("Could not prepare delete plan: index is busy")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Delete" })).toBeDisabled();
  });
});

// ─── Assertion helpers ─────────────────────────────────────────────────────

/**
 * Assert that the rendered positions match what a fresh masonry layout
 * computation with the CURRENT element heights would produce. Any divergence
 * means Grid is serving a stale layout — which is exactly the "glued elements"
 * bug when fallback heights were used to build the cached layout and the
 * real heights (larger) cause visual overlap on screen.
 */
function assertPositionsMatchFreshLayout(
  elements: LightElement[],
  rendered: RenderedPosition[],
  parentWidth: number,
): void {
  const columnWidth = testColumnWidth(parentWidth);
  const heights = elements.map((element) => computeElementHeight(element, columnWidth, null, "elements", WITHOUT_NAME));
  assertPositionsMatchExplicitLayout(elements, rendered, parentWidth, heights);
}

function assertPositionsMatchExplicitLayout(
  elements: LightElement[],
  rendered: RenderedPosition[],
  parentWidth: number,
  heights: number[],
): void {
  const expectedLayout = computeMasonryLayout(
    heights,
    parentWidth,
    TEST_COLUMN_MIN_WIDTH,
    TEST_GAP,
  );

  // Index expected positions by element slug for order-independent comparison.
  const expectedBySlug = new Map<string, { left: number; top: number }>();
  elements.forEach((b, i) => {
    const pos = expectedLayout.positions[i]!;
    expectedBySlug.set(b.slug, { left: pos.left, top: pos.top });
  });

  for (const r of rendered) {
    const exp = expectedBySlug.get(r.slug);
    if (!exp) {
      throw new Error(`Unexpected rendered slug: ${r.slug}`);
    }
    if (Math.abs(r.left - exp.left) > 0.5 || Math.abs(r.top - exp.top) > 0.5) {
      throw new Error(
        `Stale layout for ${r.slug}: rendered at (${r.left}, ${r.top}) ` +
          `but a fresh computation with current heights gives (${exp.left}, ${exp.top}). ` +
          `This is the "collapsed elements" bug — the cached layout was built ` +
          `with wrong heights. Rendered: ${JSON.stringify(rendered)}`,
      );
    }
  }
}

// ─── Heavy autoplay pool arbitration (pure) ─────────────────────────────────

function heavyCandidate(
  slug: string,
  overrides: Partial<HeavyPlaybackCandidate> = {},
): HeavyPlaybackCandidate {
  return {
    slug,
    inViewport: true,
    viewportVisibleFraction: 1,
    windowVisibleFraction: 1,
    centerDistance: 0,
    top: 0,
    ...overrides,
  };
}

describe("selectActiveHeavyPlaybackSlugs", () => {
  it("caps the pool at FEED_HEAVY_MAX_ACTIVE, keeping the most visible clips", () => {
    expect(FEED_HEAVY_MAX_ACTIVE).toBe(2);

    const active = selectActiveHeavyPlaybackSlugs(
      [
        heavyCandidate("a", { viewportVisibleFraction: 0.9, top: 0 }),
        heavyCandidate("b", { viewportVisibleFraction: 0.6, top: 400 }),
        heavyCandidate("c", { viewportVisibleFraction: 0.3, top: 800 }),
      ],
      new Set(),
    );

    expect(active).toEqual(new Set(["a", "b"]));
  });

  it("prefers in-viewport clips over an off-screen clip lingering in the window", () => {
    const active = selectActiveHeavyPlaybackSlugs(
      [
        heavyCandidate("visible-a", {
          inViewport: true,
          viewportVisibleFraction: 0.5,
          top: 0,
        }),
        heavyCandidate("visible-b", {
          inViewport: true,
          viewportVisibleFraction: 0.5,
          top: 400,
        }),
        heavyCandidate("lingering", {
          inViewport: false,
          viewportVisibleFraction: 0,
          windowVisibleFraction: 0.6,
          top: 800,
        }),
      ],
      new Set(),
    );

    expect(active).toEqual(new Set(["visible-a", "visible-b"]));
  });

  it("breaks ties deterministically by layout position regardless of input order", () => {
    const build = (order: string[]): Set<string> =>
      selectActiveHeavyPlaybackSlugs(
        order.map((slug, index) =>
          heavyCandidate(slug, { top: { top32: 32, top364: 364, top696: 696 }[slug] ?? index }),
        ),
        new Set(),
      );

    // Three equally-visible clips: the two top-most win, independent of order.
    const forward = build(["top32", "top364", "top696"]);
    const shuffled = build(["top696", "top32", "top364"]);

    expect(forward).toEqual(new Set(["top32", "top364"]));
    expect(shuffled).toEqual(forward);
  });

  it("applies hysteresis so a marginal challenger cannot evict an incumbent", () => {
    expect(FEED_HEAVY_HYSTERESIS_FRACTION).toBe(0.1);

    // The pool holds "strong" and incumbent "held"; challenger "rising" competes
    // for the marginal (second) slot occupied by "held".
    const candidates = (risingFraction: number): HeavyPlaybackCandidate[] => [
      heavyCandidate("strong", { viewportVisibleFraction: 0.9, top: 0 }),
      heavyCandidate("held", { viewportVisibleFraction: 0.5, top: 400 }),
      heavyCandidate("rising", { viewportVisibleFraction: risingFraction, top: 800 }),
    ];
    const previous = new Set(["strong", "held"]);

    // +0.05 over the incumbent: within the 0.1 margin, incumbent keeps the slot.
    expect(selectActiveHeavyPlaybackSlugs(candidates(0.55), previous)).toEqual(
      new Set(["strong", "held"]),
    );

    // +0.15 over the incumbent: beyond the margin, the challenger takes the slot.
    expect(selectActiveHeavyPlaybackSlugs(candidates(0.65), previous)).toEqual(
      new Set(["strong", "rising"]),
    );
  });

  it("does not let an off-screen incumbent hold its slot against an in-viewport challenger", () => {
    // "lingering" was active but has scrolled out of the strict viewport
    // (inViewport false, fraction 0); it lingers only in the expanded window.
    // "rising" is inside the viewport but only marginally visible. Hysteresis
    // must not carry across the inViewport boundary, so the in-viewport
    // challenger takes the slot even though its fraction is within the margin.
    const active = selectActiveHeavyPlaybackSlugs(
      [
        heavyCandidate("strong", { inViewport: true, viewportVisibleFraction: 0.9, top: 0 }),
        heavyCandidate("rising", { inViewport: true, viewportVisibleFraction: 0.05, top: 400 }),
        heavyCandidate("lingering", {
          inViewport: false,
          viewportVisibleFraction: 0,
          windowVisibleFraction: 0.6,
          top: 800,
        }),
      ],
      new Set(["strong", "lingering"]),
    );

    expect(active).toEqual(new Set(["strong", "rising"]));
  });

  it("returns an empty pool when there are no heavy candidates", () => {
    expect(selectActiveHeavyPlaybackSlugs([], new Set(["stale"]))).toEqual(new Set());
  });
});

describe("bottom-bar command availability", () => {
  // The feed offers an entry exactly while the entry's key acts, by the same
  // function the key's handler runs (src/lib/barCommands.ts).
  async function feedOf(ids: number[], props: Partial<ComponentProps<typeof Grid>> = {}) {
    vi.useFakeTimers();
    const elements = ids.map((id) => makeElement(id));
    ids.forEach((id, index) => setElementHeight(id, 200 + index * 20));
    const view = render(<><Grid {...BASE_PROPS} elements={elements} {...props} /><BarProbe /></>);
    await flushAsync();
    return {
      ...view,
      update: (next: Partial<ComponentProps<typeof Grid>>) => view.rerender(
        <><Grid {...BASE_PROPS} elements={elements} {...props} {...next} /><BarProbe /></>,
      ),
    };
  }

  it("withdraws its entries when the feed goes away", async () => {
    const view = await feedOf([9701, 9702]);
    expect(barEntries()).toEqual(["navigate"]);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await flushAsync();
    expect(barEntries()).toEqual(["element-menu", "navigate", "open-focused"]);

    view.unmount();
    render(<BarProbe />);
    expect(barEntries()).toEqual([]);
  });

  it("offers no Focus while the pointer merely passes over an element", async () => {
    // Hover sets focusedSlug — that is how the feed tracks the pointer — but an
    // element under the cursor is not a keyboard focus: ↵ does not open it.
    await feedOf([9721, 9722]);
    const wrapper = gridItemForSlug("element-9721");
    fireEvent.pointerMove(wrapper!, { clientX: 120, clientY: 160, pointerId: 1 });
    await flushAsync();
    expect(barEntries()).not.toContain("open-focused");

    // The same element, reached with the keyboard, is offered.
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await flushAsync();
    expect(barEntries()).toContain("open-focused");
  });

  it("withdraws every entry while the page turns the feed's keys off: an open element, a dialog, the search window", async () => {
    const view = await feedOf([9711, 9712]);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await flushAsync();
    expect(barEntries()).toEqual(["element-menu", "navigate", "open-focused"]);

    view.update({ detailOpen: true, keyboardNavigationDisabled: true });
    await flushAsync();
    expect(barEntries()).toEqual([]);
  });

  it("withdraws ⌘K when the focused element has left the screen, and ⌘K then does nothing", async () => {
    const view = await feedOf([9731, 9732, 9733]);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await flushAsync();
    expect(barEntries()).toContain("element-menu");
    const scroller = view.container.querySelector<HTMLElement>("[data-grid-scroll]");
    expect(scroller).not.toBeNull();
    act(() => {
      scroller!.scrollTop = 5000;
      fireEvent.scroll(scroller!);
    });
    await flushAsync();
    expect(barEntries()).not.toContain("element-menu");
    const commandK = new KeyboardEvent("keydown", { key: "k", code: "KeyK", metaKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(commandK); });
    expect(commandK.defaultPrevented).toBe(false);
    // Focus stays offered: ↵ opens the focused element wherever it is.
    expect(barEntries()).toContain("open-focused");
  });

  it("names its menu entry by the selection's command while there is a selection, and offers esc to clear it", async () => {
    await feedOf([9741, 9742]);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await flushAsync();
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    await flushAsync();
    expect(barEntries()).toEqual(["clear-selection", "element-menu", "navigate"]);
    expect(bar.entries.get("element-menu")?.command).toBe("open-menu");
    act(() => bar.entries.get("clear-selection")!.run("pointer"));
    await flushAsync();
    expect(barEntries()).toEqual(["element-menu", "navigate", "open-focused"]);
    expect(bar.entries.get("element-menu")?.command).toBe("open-menu");
  });
});
