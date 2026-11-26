import { describe, expect, it } from "vitest";
import type { LightElement } from "@/types";
import type { MasonryPosition } from "@/lib/masonryLayout";
import {
  blockHasExactDeterministicHeight,
  collectViewportFirstMeasurementBatch,
  computeCommittedEndIndex,
  createGridLayoutReadinessDiagnostics,
  generationHasExactDeterministicHeights,
} from "./gridLayoutReadiness";
import { lightBlock } from "@/test/blocks";

function block(id: number): LightElement {
  return lightBlock({
    id,
    slug: `block-${id}`,
    frontmatter_type: "article",
    title: `Block ${id}`,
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
    const blocks = [block(1), block(2), block(3), block(4)];
    const measured = new Set([1, 4]);

    expect(computeCommittedEndIndex(blocks, measured, true)).toBe(0);
    expect(measured.has(4)).toBe(true);
  });

  it("prioritizes the current viewport before missing prefix blocks", () => {
    const blocks = Array.from({ length: 12 }, (_, index) => block(index + 1));
    const positions = blocks.map((_, index) => position(index, index * 240));
    const visibleItems = positions.filter((item) => item.index >= 7 && item.index <= 10);
    const measured = new Set([1, 2]);

    const batch = collectViewportFirstMeasurementBatch({
      blocks,
      positions,
      visibleItems,
      measuredBlockIds: measured,
      scrollTop: positions[8]!.top,
      viewportHeight: 260,
      targetEndIndex: 11,
      batchSize: 5,
    });

    expect(batch.map((item) => item.id)).toEqual([9, 10, 8, 11, 3]);
  });

  it("reports viewport unmeasured backlog separately from mounted overscan backlog", () => {
    const blocks = Array.from({ length: 6 }, (_, index) => block(index + 1));
    const visibleItems = [
      position(1, 0),
      position(2, 240),
      position(3, 480),
      position(4, 720),
    ];
    const measured = new Set([2, 5]);

    const diagnostics = createGridLayoutReadinessDiagnostics({
      layoutGenerationKey: "route|width=240",
      blocks,
      visibleItems,
      measuredBlockIds: measured,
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
    expect(diagnostics.measuredBlockCount).toBe(2);
    expect(diagnostics.totalBlockCount).toBe(6);
  });
});

describe("exact deterministic heights", () => {
  const widths = { title: [], preview: [], titleSpace: 4, previewSpace: 4 };

  /// A picture without words of its own.
  const picture = (id: number) => ({
    ...block(id), element_kind: "media" as const, frontmatter_type: "image" as const, media_file: "a.jpg", body: "",
  });

  it("a card with no title or text to wrap is exact without word metrics", () => {
    expect(blockHasExactDeterministicHeight(picture(1), new Map())).toBe(true);
  });

  it("a card waits for its text's metrics only where its text part is drawn", () => {
    // SPEC_FEED_DISPLAY.md, Д15, Д31: the text a presentation draws decides
    // it; in `media` a card with media keeps its text for the lift's caption,
    // in `media-only` it shows it nowhere.
    const described = { ...picture(1), body: "Evening over the bay" };
    expect(blockHasExactDeterministicHeight(described, new Map(), "media")).toBe(true);
    expect(blockHasExactDeterministicHeight(described, new Map(), "media-only")).toBe(true);
    expect(blockHasExactDeterministicHeight(described, new Map(), "cards")).toBe(false);
    expect(blockHasExactDeterministicHeight(described, new Map([[1, widths]]), "cards")).toBe(true);
  });

  it("text cards are exact only once their word widths are computed", () => {
    const article = { ...block(2), element_kind: "article" as const };
    expect(blockHasExactDeterministicHeight(article, new Map())).toBe(false);
    expect(
      blockHasExactDeterministicHeight(article, new Map([[2, widths]])),
    ).toBe(true);
  });

  it("a generation is cacheable only when every text card has exact metrics", () => {
    const blocks = [picture(1), { ...block(2), element_kind: "article" as const }];

    // The text card still on the worst-clamped fallback must not be cached,
    // otherwise its oversized height survives the arrival of word metrics.
    expect(generationHasExactDeterministicHeights(blocks, new Map())).toBe(false);
    expect(
      generationHasExactDeterministicHeights(blocks, new Map([[2, widths]])),
    ).toBe(true);
    expect(generationHasExactDeterministicHeights([], new Map())).toBe(true);
  });
});
