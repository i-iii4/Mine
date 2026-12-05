import { describe, expect, it } from "vitest";
import type { LightElement } from "@/types";
import type { MasonryPosition } from "@/lib/masonryLayout";
import {
  elementHasExactDeterministicHeight,
  collectViewportFirstMeasurementBatch,
  computeCommittedEndIndex,
  createGridLayoutReadinessDiagnostics,
  generationHasExactDeterministicHeights,
} from "./gridLayoutReadiness";
import { lightElement } from "@/test/elements";
import { WITHOUT_NAME } from "@/test/textParts";

function element(id: number): LightElement {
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
    body: `Body ${id}`,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    collections: [],
    feed_playback: null,
  });
}

function position(index: number, top: number): MasonryPosition {
  return {
    index,
    top,
    left: 0,
    width: 240,
    height: 200,
    bottom: top + 200,
    column: 0,
  };
}

describe("gridLayoutReadiness", () => {
  it("keeps contiguous committed prefix as diagnostics, not the only live-readiness model", () => {
    const elements = [element(1), element(2), element(3), element(4)];
    const measured = new Set([1, 4]);

    expect(computeCommittedEndIndex(elements, measured, true)).toBe(0);
    expect(measured.has(4)).toBe(true);
  });

  it("prioritizes the current viewport before missing prefix elements", () => {
    const elements = Array.from({ length: 12 }, (_, index) => element(index + 1));
    const positions = elements.map((_, index) => position(index, index * 240));
    const visibleItems = positions.filter((item) => item.index >= 7 && item.index <= 10);
    const measured = new Set([1, 2]);

    const batch = collectViewportFirstMeasurementBatch({
      elements,
      positions,
      visibleItems,
      measuredElementIds: measured,
      scrollTop: positions[8]!.top,
      viewportHeight: 260,
      targetEndIndex: 11,
      batchSize: 5,
    });

    expect(batch.map((item) => item.id)).toEqual([9, 10, 8, 11, 3]);
  });

  it("reports viewport unmeasured backlog separately from mounted overscan backlog", () => {
    const elements = Array.from({ length: 6 }, (_, index) => element(index + 1));
    const visibleItems = [
      position(1, 0),
      position(2, 240),
      position(3, 480),
      position(4, 720),
    ];
    const measured = new Set([2, 5]);

    const diagnostics = createGridLayoutReadinessDiagnostics({
      layoutGenerationKey: "route|width=240",
      elements,
      visibleItems,
      measuredElementIds: measured,
      committedEndIndex: 1,
      targetCommittedEndIndex: 5,
      maxVisibleIndex: 4,
      scrollTop: 240,
      viewportHeight: 420,
      measurementBatchSize: 3,
    });

    expect(diagnostics.layoutGenerationKey).toBe("route|width=240");
    expect(diagnostics.visibleUnmeasuredCount).toBe(2);
    expect(diagnostics.viewportUnmeasuredCount).toBe(2);
    expect(diagnostics.measuredElementCount).toBe(2);
    expect(diagnostics.totalElementCount).toBe(6);
  });
});

describe("exact deterministic heights", () => {
  const widths = { title: [], preview: [], titleSpace: 4, previewSpace: 4 };

  /// A picture without words of its own.
  const picture = (id: number) => ({
    ...element(id), element_kind: "media" as const, media_file: "a.jpg", body: "",
  });

  it("an element with no title or text to wrap is exact without word metrics, its name not shown", () => {
    expect(elementHasExactDeterministicHeight(picture(1), new Map(), "elements", WITHOUT_NAME)).toBe(true);
    // Its name shown, the name wraps like a title (Д32).
    expect(elementHasExactDeterministicHeight(picture(1), new Map())).toBe(false);
  });

  it("an element waits for its text's metrics only where its text part is drawn", () => {
    // SPEC_FEED_DISPLAY.md, Д15, Д31: the text a presentation draws decides
    // it; in `media` an element with media keeps its text for the lift's caption,
    // in `media-only` it shows it nowhere.
    const described = { ...picture(1), body: "Evening over the bay" };
    expect(elementHasExactDeterministicHeight(described, new Map(), "media")).toBe(true);
    expect(elementHasExactDeterministicHeight(described, new Map(), "media-only")).toBe(true);
    expect(elementHasExactDeterministicHeight(described, new Map(), "elements")).toBe(false);
    expect(elementHasExactDeterministicHeight(described, new Map([[1, widths]]), "elements")).toBe(true);
  });

  it("text elements are exact only once their word widths are computed", () => {
    const article = { ...element(2), element_kind: "article" as const };
    expect(elementHasExactDeterministicHeight(article, new Map())).toBe(false);
    expect(
      elementHasExactDeterministicHeight(article, new Map([[2, widths]])),
    ).toBe(true);
  });

  it("a generation is cacheable only when every text element has exact metrics", () => {
    const elements = [picture(1), { ...element(2), element_kind: "article" as const }];

    // The text element still on the worst-clamped fallback must not be cached,
    // otherwise its oversized height survives the arrival of word metrics.
    expect(generationHasExactDeterministicHeights(elements, new Map(), "elements", WITHOUT_NAME)).toBe(false);
    expect(
      generationHasExactDeterministicHeights(elements, new Map([[2, widths]]), "elements", WITHOUT_NAME),
    ).toBe(true);
    expect(generationHasExactDeterministicHeights(elements, new Map([[2, widths]]))).toBe(false);
    expect(generationHasExactDeterministicHeights([], new Map())).toBe(true);
  });
});
