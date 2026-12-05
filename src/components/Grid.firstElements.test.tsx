// The first-elements startup milestone (SPEC_AUDIT_FIXES.md, А8.2).
//
// The milestone waits for elements with their content, not for the skeletons
// painted while word widths are measured. Isolated in its own file: the
// "elements rendered" signal is once per app session, so each test file gets a
// fresh one.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";

const { fetchWordWidthsMock } = vi.hoisted(() => ({
  fetchWordWidthsMock: vi.fn<(elements: LightElement[]) => Promise<Map<number, WordWidths>>>(),
}));

vi.mock("@/lib/fontMetrics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/fontMetrics")>();
  return { ...actual, fetchWordWidths: fetchWordWidthsMock };
});

const { elementsRenderedReports } = vi.hoisted(() => ({ elementsRenderedReports: vi.fn() }));

// Counts every report while keeping the real once-per-session signal.
vi.mock("@/lib/startup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/startup")>();
  return {
    ...actual,
    reportElementsRendered: () => {
      elementsRenderedReports();
      actual.reportElementsRendered();
    },
  };
});

import { Grid } from "./Grid";
import { whenElementsRendered } from "@/lib/startup";
import { lightElement } from "@/test/elements";
import { NAME_NOT_MEASURED } from "@/test/wordWidths";

function makeElement(id: number): LightElement {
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
  });
}

const EMPTY_WIDTHS: WordWidths = {
  ...NAME_NOT_MEASURED,
  title: [],
  preview: [],
  titleSpace: 0,
  previewSpace: 0,
  titleNoSpaceBefore: [],
  previewNoSpaceBefore: [],
};

class FiringResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element): void {
    const contentRect = { width: 400, height: 800, top: 0, left: 0, right: 400, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRectReadOnly;
    this.cb([{ target: el, contentRect } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {}
}

const BASE_PROPS = {
  vaultPath: "/tmp/vault",
  tags: [],
  scrollToTop: 0,
  onElementClick: vi.fn(),
  onToggleTag: vi.fn(),
  onCreateAndAssign: vi.fn(),
  onLoadElementTags: vi.fn(async () => new Map<string, string[]>()),
  onBatchSetTag: vi.fn(),
  onCreateAndAssignBatch: vi.fn(),
  onPrepareDeleteSelectedElements: vi.fn(async (slugs: string[]) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })),
  onDeleteSelectedElements: vi.fn(async () => undefined),
  onMergeSelectedElements: vi.fn(),
  onRequestRename: vi.fn(),
  onRequestDelete: vi.fn(),
};

let previousObserver: typeof ResizeObserver;

beforeEach(() => {
  previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = FiringResizeObserver as unknown as typeof ResizeObserver;
  Element.prototype.scrollTo = vi.fn();
});

afterEach(() => {
  globalThis.ResizeObserver = previousObserver;
  vi.restoreAllMocks();
});

async function frames(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
  });
}

describe("first elements painted (А8.2)", () => {
  it("waits for elements with their content, not for skeletons", async () => {
    let finish: (widths: Map<number, WordWidths>) => void = () => undefined;
    fetchWordWidthsMock.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    let rendered = false;
    void whenElementsRendered().then(() => { rendered = true; });

    render(<Grid {...BASE_PROPS} elements={[makeElement(1), makeElement(2)]} currentTag="first" />);
    await frames();
    expect(rendered).toBe(false);

    await act(async () => { finish(new Map([[1, EMPTY_WIDTHS], [2, EMPTY_WIDTHS]])); });
    await frames();
    expect(rendered).toBe(true);
  });

  it("does not count an empty feed as painted while the first index runs (Б5.4)", async () => {
    elementsRenderedReports.mockClear();
    const props = { ...BASE_PROPS, elements: [], routeSnapshotReady: true };

    // A new space: the snapshot is empty and the first index has begun, its
    // progress not yet reported.
    const { rerender } = render(<Grid {...props} vaultIndexing firstIndexProgress={null} />);
    await frames();
    expect(elementsRenderedReports).not.toHaveBeenCalled();

    rerender(<Grid {...props} vaultIndexing firstIndexProgress={{ processed: 3, total: 10 }} />);
    await frames();
    expect(elementsRenderedReports).not.toHaveBeenCalled();

    // The index finished and found nothing: the empty feed is the picture.
    rerender(<Grid {...props} vaultIndexing={false} firstIndexProgress={null} />);
    await frames();
    expect(elementsRenderedReports).toHaveBeenCalledTimes(1);

    rerender(<Grid {...props} vaultIndexing={false} firstIndexProgress={null} spaceOnboardingOwed={false} />);
    await frames();
    expect(elementsRenderedReports).toHaveBeenCalledTimes(1);
  });

  it("introduces the clipper only once an empty feed is final, not while the index may fill it (В5.6)", async () => {
    elementsRenderedReports.mockClear();
    fetchWordWidthsMock.mockResolvedValue(new Map([[7, EMPTY_WIDTHS]]));
    const props = {
      ...BASE_PROPS,
      routeSnapshotReady: true,
      spaceOnboardingOwed: true,
      onInstallClipper: vi.fn(),
      firstIndexProgress: null,
    };
    const onboarding = () => document.querySelector("[data-empty-space-onboarding]");

    // The index is over but the feed on screen was read before it: still
    // counted as indexing, so the old empty snapshot introduces nothing.
    const { rerender } = render(<Grid {...props} elements={[]} vaultIndexing />);
    await frames();
    expect(onboarding()).toBeNull();
    expect(elementsRenderedReports).not.toHaveBeenCalled();

    // Read again, it holds the index's elements: they are the first picture.
    rerender(<Grid {...props} elements={[makeElement(7)]} vaultIndexing={false} />);
    await frames();
    expect(onboarding()).toBeNull();
    // The widths land within those frames; the mark follows two frames later.
    await frames();
    expect(elementsRenderedReports).toHaveBeenCalledTimes(1);
  });

  it("introduces the clipper and marks once when the re-read after the index is empty (В5.6)", async () => {
    elementsRenderedReports.mockClear();
    const props = {
      ...BASE_PROPS,
      elements: [],
      routeSnapshotReady: true,
      spaceOnboardingOwed: true,
      onInstallClipper: vi.fn(),
      firstIndexProgress: null,
    };
    const onboarding = () => document.querySelector("[data-empty-space-onboarding]");

    const { rerender } = render(<Grid {...props} vaultIndexing />);
    await frames();
    expect(onboarding()).toBeNull();
    expect(elementsRenderedReports).not.toHaveBeenCalled();

    rerender(<Grid {...props} vaultIndexing={false} />);
    await frames();
    expect(onboarding()).not.toBeNull();
    expect(elementsRenderedReports).toHaveBeenCalledTimes(1);
  });
});
