// GridItem memo-boundary test.
//
// The visible GridItem wraps a memoized <FeedElement>. If GridItem hands FeedElement a fresh
// dragElements array or a fresh inline callback on every render, FeedElement's memo is
// defeated and unrelated FeedElements re-render whenever gridContext identity changes
// (for example when keyboard focus moves between two other elements). This test
// mocks FeedElement with a per-slug render counter and asserts that moving focus does
// not re-render a FeedElement that was neither focused before nor after.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import type { LightElement } from "@/types";

const { elementRenderCounts } = vi.hoisted(() => ({
  elementRenderCounts: new Map<string, number>(),
}));

vi.mock("./FeedElement", async () => {
  const React = await import("react");
  const FeedElement = React.memo(function MockElement(props: { element: { slug: string } }) {
    elementRenderCounts.set(
      props.element.slug,
      (elementRenderCounts.get(props.element.slug) ?? 0) + 1,
    );
    return React.createElement("div", {
      "data-element-slug": props.element.slug,
      "data-mock-element": "",
    });
  });
  const ElementSkeleton = function MockElementSkeleton(props: { element: { slug: string } }) {
    return React.createElement("div", {
      "data-element-slug": props.element.slug,
      "data-mock-skeleton": "",
    });
  };
  return { FeedElement, ElementSkeleton };
});

import { Grid } from "./Grid";
import { lightElement } from "@/test/elements";

function makeImageElement(id: number): LightElement {
  return lightElement({
    id,
    slug: `element-${id}`,
    frontmatter_type: "image",
    element_kind: "media",
    title: `Element ${id}`,
    url: null,
    media_file: `image-${id}.jpg`,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: 1000,
    height: 1000,
    author: null,
    body: `Body ${id}`,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: `image-${id}.jpg`,
      width: 1000,
      height: 1000,
      tiles: [
        {
          source_path: `image-${id}.jpg`,
          preview_path: `image-${id}.jpg`,
          width: 1000,
          height: 1000,
          is_video: false,
          is_video_poster: false,
        },
      ],
      overflow_count: 0,
    }),
    collections: [],
    feed_playback: null,
  });
}

// ─── Environment mocks (mirrors Grid.test.tsx) ──────────────────────────────

let mockViewport = { width: 280, height: 2000 };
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
  onElementClick: vi.fn(),
  onToggleTag: vi.fn(),
  onCreateAndAssign: vi.fn(),
  onLoadElementTags: vi.fn(async (slugs: string[]) => new Map(slugs.map((s) => [s, ["test"]]))),
  onBatchSetTag: vi.fn(),
  onCreateAndAssignBatch: vi.fn(),
  onPrepareDeleteSelectedElements: vi.fn(async (slugs: string[]) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })),
  onDeleteSelectedElements: vi.fn(async () => undefined),
  onMergeSelectedElements: vi.fn(),
  onRequestRename: vi.fn(),
  onRequestDelete: vi.fn(),
};

beforeEach(() => {
  elementRenderCounts.clear();
  mockViewport = { width: 280, height: 2000 };
  resizeObservers.clear();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  Element.prototype.scrollTo = vi.fn();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("GridItem — FeedElement memo boundary", () => {
  it("does not re-render an unrelated FeedElement when keyboard focus moves between other elements", async () => {
    const elements = [
      makeImageElement(1),
      makeImageElement(2),
      makeImageElement(3),
      makeImageElement(4),
    ];

    // Focus element-1 via restoreFocus; this also enters keyboard interaction
    // mode, flipping hoverEnabled for every element. Establish the baseline AFTER
    // that so the later focus move is the only variable.
    const { rerender } = render(
      <Grid
        {...BASE_PROPS}
        elements={elements}
        currentTag="memo-test"
        restoreFocusSlug="element-1"
        restoreFocusSequence={1}
      />,
    );
    await flushAsync();

    const baseline = elementRenderCounts.get("element-4") ?? 0;
    expect(baseline).toBeGreaterThan(0);

    // Move keyboard focus from element-1 to element-2. gridContext identity changes
    // (focusedSlug), so every GridItem re-renders — but element-4's FeedElement props are
    // all referentially stable, so its memoized FeedElement must be skipped.
    await act(async () => {
      rerender(
        <Grid
          {...BASE_PROPS}
          elements={elements}
          currentTag="memo-test"
          restoreFocusSlug="element-2"
          restoreFocusSequence={2}
        />,
      );
    });
    await flushAsync();

    expect(elementRenderCounts.get("element-4")).toBe(baseline);
  });
});
