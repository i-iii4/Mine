import { describe, it, expect } from "vitest";
import {
  ELEMENT_HOVER_ACTION_MIN_HEIGHT,
  FEED_COLUMN_MIN_WIDTH_PX,
  elementTextMaxLines,
  computeElementHeight as computeHeight,
  computeFeedPlaybackSurfaceEnvelope,
} from "./elementHeight";
import { PROVISIONAL_MEDIA_ASPECT } from "./elementAspect";
import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";
import { lightElement } from "@/test/elements";
import { NAME_NOT_MEASURED } from "@/test/wordWidths";
import { WITHOUT_NAME } from "@/test/textParts";
import type { FeedShow } from "./feedDisplay";

// The rules of the heading, text and author lines, and of the media: the
// name's line stays out of them (SPEC_FEED_DISPLAY.md, Д32). The name's own
// line is tested in elementTextParts.test.ts.
function computeElementHeight(
  element: LightElement,
  columnWidth: number,
  wordWidths: WordWidths | null,
  show: FeedShow = "elements",
): number {
  return computeHeight(element, columnWidth, wordWidths, show, WITHOUT_NAME);
}

function makeElement(overrides: Partial<LightElement> & { element_kind: LightElement["element_kind"] }): LightElement {
  return lightElement({
    id: 1,
    slug: "test",
    title: null,
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: "",
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    ...overrides,
  });
}

/// A link whose page picture came from a source of one shape, with a preview
/// artifact of another shape, or not measured yet.
function pageLink(options: {
  source: [number, number];
  artifact: [number, number] | null;
}): LightElement {
  const [sourceWidth, sourceHeight] = options.source;
  const artifactWidth = options.artifact?.[0] ?? null;
  const artifactHeight = options.artifact?.[1] ?? null;
  return makeElement({
    element_kind: "link",
    title: "A page",
    url: "https://example.com/page",
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: "page.jpg",
      width: sourceWidth, height: sourceHeight,
      preview_width: artifactWidth, preview_height: artifactHeight,
      tiles: [{ source_path: "https://example.com/og.jpg", preview_path: "page.preview-1.jpg",
        width: sourceWidth, height: sourceHeight,
        preview_width: artifactWidth, preview_height: artifactHeight,
        is_video: false, is_video_poster: false }],
      overflow_count: 0,
    }),
  });
}

function artifactManifest(previewWidth: number, previewHeight: number): string {
  return JSON.stringify({
    kind: "image",
    primary_preview_path: "test.jpg",
    width: null,
    height: null,
    preview_width: previewWidth,
    preview_height: previewHeight,
    tiles: [
      {
        source_path: "photo.jpg",
        preview_path: "test.jpg",
        width: null,
        height: null,
        preview_width: previewWidth,
        preview_height: previewHeight,
        is_video: false,
        is_video_poster: false,
      },
    ],
    overflow_count: 0,
  });
}

function derivedPreviewManifest(
  sources: string[],
  dimensions: Record<string, [number, number]> = {},
): string {
  const first = sources[0] ?? null;
  const firstDimensions = first ? dimensions[first] : undefined;
  return JSON.stringify({
    kind: sources.length > 1 ? "composite" : "image",
    primary_preview_path: first ? "test.preview-0.jpg" : null,
    width: firstDimensions?.[0] ?? null,
    height: firstDimensions?.[1] ?? null,
    tiles: sources.map((source, index) => ({
      source_path: source,
      preview_path: `test.preview-${index}.jpg`,
      width: dimensions[source]?.[0] ?? null,
      height: dimensions[source]?.[1] ?? null,
      is_video: false,
      is_video_poster: false,
    })),
    overflow_count: 0,
  });
}

// The frame's line, 1px on each edge, is in every element's height.
const ELEMENT_BORDER = 2;
/// Box gaps that read as 14px from letter to letter (Д25): a 12px title or
/// author on a 16px line keeps 2px of air, a 20px text line 4px.
const TOP_TITLE = 12;
const BOTTOM_TITLE = 12;
const TITLE_TO_TEXT = 8;
const BOTTOM_TEXT = 10;
/// One word per line part, every one fitting a line.
const ONE_LINE: WordWidths = {
  ...NAME_NOT_MEASURED,
  title: [60],
  preview: [60],
  titleSpace: 4,
  previewSpace: 4,
  titleNoSpaceBefore: [false],
  previewNoSpaceBefore: [false],
};

describe("computeElementHeight — image", () => {
  it("reserves height from the artifact ratio", () => {
    const element = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      // Stale source metadata that disagrees with the artifact.
      width: 1000,
      height: 1000,
      preview_manifest: artifactManifest(640, 360),
    });
    const h = computeElementHeight(element, 280, null);
    // inner width = 278; artifact ratio 640/360 is inside the clamp range
    expect(h).toBe(Math.round(278 * (360 / 640)) + ELEMENT_BORDER);
  });

  it("keeps a tall portrait whole up to the clamp", () => {
    const element = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      preview_manifest: artifactManifest(506, 640),
    });
    // 506/640 is inside the range: full height, no crop.
    expect(computeElementHeight(element, 280, null)).toBe(
      Math.round(278 * (640 / 506)) + ELEMENT_BORDER,
    );
  });

  it("clamps a panorama to twice its width instead of collapsing it", () => {
    const element = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      preview_manifest: artifactManifest(2000, 100),
    });
    // Raw ratio 20 would leave a 14px strip; the clamp holds it at 2:1.
    expect(computeElementHeight(element, 280, null)).toBe(Math.round(278 / 2) + ELEMENT_BORDER);
  });

  it("clamps a scroll-shaped screenshot to twice its height", () => {
    const element = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      preview_manifest: artifactManifest(100, 2000),
    });
    // Raw ratio 0.05 would hand one element several screens.
    expect(computeElementHeight(element, 280, null)).toBe(Math.round(278 / 0.5) + ELEMENT_BORDER);
  });

  it("still honours the interactive floor on very narrow columns", () => {
    const element = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      preview_manifest: artifactManifest(2000, 100),
    });
    // Clamped height would be 74px here, below the hover-control floor.
    expect(computeElementHeight(element, 150, null)).toBe(ELEMENT_HOVER_ACTION_MIN_HEIGHT);
  });

  it("reserves the provisional envelope while the artifact is not measured", () => {
    const element = makeElement({ element_kind: "media", width: null, height: null, thumbnail: "thumb.jpg" });
    expect(computeElementHeight(element, 280, null)).toBe(Math.round(278 / PROVISIONAL_MEDIA_ASPECT) + ELEMENT_BORDER);
  });

  // SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Пропорция конверта из заметки» (08.10.2026):
  // until the artifact is measured, the envelope takes the shape the row
  // declares, clamped like any media; the measured artifact then wins.
  it("reserves the envelope at the shape the row declares while the artifact is not measured", () => {
    const portrait = makeElement({ element_kind: "media", width: 600, height: 900, thumbnail: "thumb.jpg" });
    expect(computeElementHeight(portrait, 280, null)).toBe(Math.round(278 / (600 / 900)) + ELEMENT_BORDER);

    const strip = makeElement({ element_kind: "media", width: 100, height: 1000, thumbnail: "thumb.jpg" });
    expect(computeElementHeight(strip, 280, null)).toBe(Math.round(278 / (1 / 2)) + ELEMENT_BORDER);

    const measured = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      width: 600,
      height: 900,
      preview_manifest: artifactManifest(1000, 500),
    });
    expect(computeElementHeight(measured, 280, null)).toBe(Math.round(278 / 2) + ELEMENT_BORDER);
  });

  it("uses element_kind media with image metadata even when legacy type says article", () => {
    const element = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      width: 1600,
      height: 900,
      preview_manifest: artifactManifest(640, 360),
    });
    expect(computeElementHeight(element, 280, null)).toBe(
      Math.round(278 * (360 / 640)) + ELEMENT_BORDER,
    );
  });
});

/** A video element's poster manifest: source size and the poster's own size. */
function videoPosterManifest(width: number, height: number, previewWidth: number, previewHeight: number): string {
  return JSON.stringify({
    kind: "video_poster",
    primary_preview_path: "clip.jpg",
    width,
    height,
    preview_width: previewWidth,
    preview_height: previewHeight,
    tiles: [{
      source_path: "clip.mp4",
      preview_path: "clip.preview-1.jpg",
      width,
      height,
      preview_width: previewWidth,
      preview_height: previewHeight,
      is_video: true,
      is_video_poster: true,
    }],
    overflow_count: 0,
  });
}

describe("computeElementHeight — video / link / file", () => {
  it("video without a poster yet keeps the provisional 16:9 envelope", () => {
    const element = makeElement({ element_kind: "media", media_file: "clip.mp4" });
    // inner width 320 - 2 = 318; height = round(318 * 9/16) + border
    expect(computeElementHeight(element, 320, null)).toBe(
      Math.round(318 * 9 / 16) + ELEMENT_BORDER,
    );
  });

  it("a video element takes its poster's shape, not a fixed 16:9 slot (30.09.2026)", () => {
    // The square video restored from Orphans: 1080×1080, poster 640×640.
    const square = makeElement({
      element_kind: "media",
      media_file: "clip.mp4",
      preview_manifest: videoPosterManifest(1080, 1080, 640, 640),
    });
    expect(computeElementHeight(square, 320, null)).toBe(318 + ELEMENT_BORDER);
    expect(computeFeedPlaybackSurfaceEnvelope(square, 320)).toEqual({ topOffsetPx: 1, heightPx: 318 });

    // A vertical 4:5 video stands taller than wide.
    const vertical = makeElement({
      element_kind: "media",
      media_file: "clip.mp4",
      preview_manifest: videoPosterManifest(2160, 2700, 512, 640),
    });
    expect(computeElementHeight(vertical, 320, null)).toBe(Math.round(318 / 0.8) + ELEMENT_BORDER);

    // A 9:16 phone video fits inside the element limits whole.
    const phone = makeElement({
      element_kind: "media",
      media_file: "clip.mp4",
      preview_manifest: videoPosterManifest(1080, 1920, 360, 640),
    });
    expect(computeElementHeight(phone, 320, null)).toBe(Math.round(318 / (360 / 640)) + ELEMENT_BORDER);

    // Narrower than 1:2 stops at the element limit.
    const strip = makeElement({
      element_kind: "media",
      media_file: "clip.mp4",
      preview_manifest: videoPosterManifest(360, 1080, 214, 640),
    });
    expect(computeElementHeight(strip, 320, null)).toBe(318 * 2 + ELEMENT_BORDER);
  });

  it("lays a link out like any element: its page picture at its own shape, its title under it (SPEC_ELEMENT_UNIFIED.md, Е6)", () => {
    const link = pageLink({ source: [1200, 630], artifact: [600, 900] });
    expect(computeElementHeight(link, 320, ONE_LINE)).toBe(
      ELEMENT_BORDER + Math.round(318 / (600 / 900)) + TOP_TITLE + 16 + BOTTOM_TITLE,
    );
    // Its description is its text, as a post's is.
    expect(computeElementHeight({ ...link, preview_text: "About the page" }, 320, ONE_LINE)).toBe(
      ELEMENT_BORDER + Math.round(318 / (600 / 900)) + TOP_TITLE + 16 + TITLE_TO_TEXT + 20 + BOTTOM_TEXT,
    );
  });

  it("metadata-only link uses text-card geometry", () => {
    const link = makeElement({
      element_kind: "link",
      title: "AI 2027",
      url: "https://ai-2027.com/race",
    });
    const article = makeElement({
      element_kind: "article",
      title: "AI 2027",
    });
    expect(computeElementHeight(link, 320, null)).toBe(computeElementHeight(article, 320, null));
  });

  it.each([
    ["a file without a preview", () => makeElement({ element_kind: "media", media_file: "archive.zip" })],
    ["a link without a picture, title or description", () => makeElement({ element_kind: "link", url: "https://example.com/bare" })],
    ["a note with an empty body", () => makeElement({ element_kind: "article", body: "" })],
  ])("gives %s, an element without content, the minimum height alone (Е8, Е9)", (_element, make) => {
    for (const column of [280, 500]) {
      for (const show of ["elements", "media"] as const) {
        expect(computeElementHeight(make(), column, null, show)).toBe(ELEMENT_HOVER_ACTION_MIN_HEIGHT);
      }
    }
  });
});

describe("computeFeedPlaybackSurfaceEnvelope", () => {
  it("returns the dedicated video surface inside the bordered element frame", () => {
    const element = makeElement({ element_kind: "media", media_file: "clip.mp4" });
    expect(computeFeedPlaybackSurfaceEnvelope(element, 320)).toEqual({
      topOffsetPx: 1,
      heightPx: Math.round(318 * 9 / 16),
    });
  });

  it("returns the media-first surface for single-video article elements", () => {
    const element = makeElement({
      element_kind: "article",
      title: "Glass browser",
      body: "hello\n![](clip.mp4)",
      media_urls: "[\"clip.mp4\"]",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "test.jpg",
        width: 1144,
        height: 720,
        preview_width: 572,
        preview_height: 360,
        tiles: [
          {
            source_path: "clip.mp4",
            preview_path: "clip.jpg",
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
        source_path: "clip.mp4",
        poster_preview_path: "test.jpg",
        width: 1144,
        height: 720,
        container: "mp4",
      }),
    });

    // Right under the border, across the frame's inner width (Д20).
    expect(computeFeedPlaybackSurfaceEnvelope(element, 280)).toEqual({
      topOffsetPx: 1,
      heightPx: Math.round(278 / (1144 / 720)),
    });
  });

  it("returns null for multi-media galleries", () => {
    const element = makeElement({
      element_kind: "article",
      url: "https://x.com/a/status/1",
      body: "hello\n![](clip.mp4)\n![](still.jpg)",
      media_urls: "[\"clip.mp4\",\"still.jpg\"]",
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "test.jpg",
        width: 1,
        height: 1,
        tiles: [
          {
            source_path: "clip.mp4",
            preview_path: "clip.jpg",
            width: 1144,
            height: 720,
            is_video: true,
            is_video_poster: false,
          },
          {
            source_path: "still.jpg",
            preview_path: "still.jpg",
            width: 1144,
            height: 720,
            is_video: false,
            is_video_poster: false,
          },
        ],
        overflow_count: 0,
      }),
      collections: [],
      feed_playback: null,
    });

    expect(computeFeedPlaybackSurfaceEnvelope(element, 280)).toBeNull();
  });

  it("does not use legacy video type when element_kind is article", () => {
    const element = makeElement({
      element_kind: "article",
      body: "Plain article",
      media_file: "clip.mp4",
    });

    expect(computeFeedPlaybackSurfaceEnvelope(element, 320)).toBeNull();
  });
});

describe("computeElementHeight — article", () => {
  const wordWidths: WordWidths = {
    ...NAME_NOT_MEASURED,
    title: [40, 30, 50, 25, 35],
    preview: [20, 30, 25, 40, 35, 20, 45, 30, 25, 35, 50, 20, 30],
    titleSpace: 4,
    previewSpace: 4,
    titleNoSpaceBefore: [false, false, false, false, false],
    previewNoSpaceBefore: [false, false, false, false, false, false, false, false, false, false, false, false, false],
  };

  it("returns positive height with word widths", () => {
    const element = makeElement({ element_kind: "article", title: "T", body: "b" });
    const h = computeElementHeight(element, 280, wordWidths);
    expect(h).toBeGreaterThan(0);
  });

  it("returns positive height without word widths (fallback)", () => {
    const element = makeElement({ element_kind: "article", title: "T", body: "b" });
    const h = computeElementHeight(element, 280, null);
    expect(h).toBeGreaterThan(0);
  });

  it("fallback height reserves at least as much space as measured height", () => {
    const element = makeElement({ element_kind: "article", title: "Long title", body: "Long body" });
    const fallback = computeElementHeight(element, 280, null);
    const measured = computeElementHeight(element, 280, wordWidths);
    expect(fallback).toBeGreaterThanOrEqual(measured);
  });

  it("article with a ready derived preview is taller than without", () => {
    const withImage = makeElement({
      element_kind: "article",
      title: "T",
      body: "b",
      first_image: "some.jpg",
      preview_manifest: derivedPreviewManifest(["some.jpg"], {
        "some.jpg": [1200, 800],
      }),
    });
    const without = makeElement({ element_kind: "article", title: "T", body: "b" });
    const a = computeElementHeight(withImage, 280, wordWidths);
    const b = computeElementHeight(without, 280, wordWidths);
    expect(a).toBeGreaterThan(b);
  });

  it("article with author is slightly taller", () => {
    const withAuthor = makeElement({
      element_kind: "article",
      title: "T",
      body: "b",
      author: "Somebody",
    });
    const without = makeElement({ element_kind: "article", title: "T", body: "b" });
    expect(
      computeElementHeight(withAuthor, 280, wordWidths),
    ).toBeGreaterThan(computeElementHeight(without, 280, wordWidths));
  });
});

describe("computeElementHeight — social", () => {
  const wordWidths: WordWidths = {
    ...NAME_NOT_MEASURED,
    title: [],
    preview: [30, 28, 35, 20, 40, 18, 30],
    titleSpace: 4,
    previewSpace: 4,
    titleNoSpaceBefore: [],
    previewNoSpaceBefore: [false, false, false, false, false, false, false],
  };

  it("single-media social element uses exact media aspect ratio", () => {
    const element = makeElement({
      element_kind: "article",
      url: "https://x.com/a/status/1",
      body: "hello\n![](photo.jpg)",
      media_dimensions: "{\"photo.jpg\":[1200,800]}",
      media_urls: "[\"photo.jpg\"]",
      preview_manifest: derivedPreviewManifest(["photo.jpg"], {
        "photo.jpg": [1200, 800],
      }),
    });
    const h = computeElementHeight(element, 280, wordWidths);
    expect(h).toBeGreaterThan(150);
  });

  it("grid social element with 4 items is taller than with 2 items", () => {
    const two = makeElement({
      element_kind: "article",
      url: "https://instagram.com/p/1",
      body: "hello\n![](a.jpg)\n![](b.jpg)",
      media_urls: "[\"a.jpg\",\"b.jpg\"]",
      preview_manifest: derivedPreviewManifest(["a.jpg", "b.jpg"]),
    });
    const four = makeElement({
      element_kind: "article",
      url: "https://instagram.com/p/1",
      body: "hello\n![](a.jpg)\n![](b.jpg)\n![](c.jpg)\n![](d.jpg)",
      media_urls: "[\"a.jpg\",\"b.jpg\",\"c.jpg\",\"d.jpg\"]",
      preview_manifest: derivedPreviewManifest(["a.jpg", "b.jpg", "c.jpg", "d.jpg"]),
    });
    expect(computeElementHeight(four, 280, wordWidths)).toBeGreaterThan(computeElementHeight(two, 280, wordWidths));
  });

  it("keeps the text-stack gap under social media even when byline is the first line of the text stack", () => {
    const element = makeElement({
      element_kind: "article",
      url: "https://instagram.com/p/1",
      author: "@artist",
      body: "![](a.jpg)\n![](b.jpg)",
      media_urls: "[\"a.jpg\",\"b.jpg\"]",
      preview_manifest: derivedPreviewManifest(["a.jpg", "b.jpg"]),
    });
    const h = computeElementHeight(element, 280, wordWidths);
    // border 2 + the two-tile gallery at 2:1 across the inner width (278 / 2
    // = 139, the height its surface paints) + 14px to the author's letters
    // (box 12) + author 16 + 14px under them (box 12)
    expect(h).toBe(181);
  });

  it("wraps an X post's text without media up to eight lines, as any text part (Е5)", () => {
    const widths: WordWidths = {
      ...NAME_NOT_MEASURED,
      title: [],
      preview: Array.from({ length: 10 }, () => 300),
      titleSpace: 4,
      previewSpace: 4,
      titleNoSpaceBefore: [],
      previewNoSpaceBefore: Array.from({ length: 10 }, () => false),
    };
    const post = makeElement({
      element_kind: "article",
      url: "https://x.com/a/status/2",
      body: "Ten long words",
      preview_text: "Ten long words",
    });
    // 14 to the letters (box 10), eight 20px lines, 14 under them (box 10).
    expect(computeElementHeight(post, 320, widths)).toBe(ELEMENT_BORDER + 10 + 8 * 20 + BOTTOM_TEXT);
  });

  it("enforces the interactive minimum for empty social elements", () => {
    const element = makeElement({
      element_kind: "article",
      url: "https://x.com/a/status/1",
      body: "",
    });

    expect(computeElementHeight(element, 280, wordWidths)).toBe(ELEMENT_HOVER_ACTION_MIN_HEIGHT);
  });
});

describe("computeElementHeight — determinism", () => {
  it("same inputs always produce same output", () => {
    const element = makeElement({ element_kind: "media", width: 1000, height: 600 });
    const h1 = computeElementHeight(element, 280, null);
    const h2 = computeElementHeight(element, 280, null);
    const h3 = computeElementHeight(element, 280, null);
    expect(h1).toBe(h2);
    expect(h2).toBe(h3);
  });
});

describe("element presentation heights (SPEC_FEED_DISPLAY.md, Д15)", () => {
  const titleWidths: WordWidths = {
    ...NAME_NOT_MEASURED,
    title: [60],
    preview: [],
    titleSpace: 4,
    previewSpace: 4,
    titleNoSpaceBefore: [false],
    previewNoSpaceBefore: [],
  };
  const picture = () => makeElement({
    element_kind: "media",
    media_file: "photo.jpg",
    fallback_label: "Sunset",
    preview_manifest: artifactManifest(640, 480),
  });

  it("Elements lays a picture out exactly as the post element it looks like", () => {
    const post = makeElement({
      element_kind: "article",
      title: "Sunset",
      body: "![](photo.jpg)",
      media_urls: "[\"photo.jpg\"]",
      preview_manifest: artifactManifest(640, 480),
    });
    const titled = { ...picture(), content_heading: "Sunset" };
    const asElement = computeElementHeight(titled, 320, titleWidths, "elements");
    expect(asElement).toBe(computeElementHeight(post, 320, titleWidths, "elements"));
    // Its own title makes it taller than the bare picture.
    expect(asElement).toBeGreaterThan(computeElementHeight(picture(), 320, null, "elements"));
    // A file name is no title: without a heading the element is its media alone.
    expect(computeElementHeight(picture(), 320, titleWidths, "elements"))
      .toBe(computeElementHeight(picture(), 320, null, "elements"));
  });

  it("Elements lays out a picture's text and author like the post element it looks like (В5.3)", () => {
    const widths: WordWidths = {
      ...NAME_NOT_MEASURED,
      title: [60],
      preview: [70, 30, 40],
      titleSpace: 4,
      previewSpace: 4,
      titleNoSpaceBefore: [false],
      previewNoSpaceBefore: [false, false, false],
    };
    const described = makeElement({
      element_kind: "media",
      media_file: "photo.jpg",
      fallback_label: "Sunset",
      content_heading: "Sunset",
      author: "@someone",
      preview_text: "Evening over the bay",
      preview_manifest: artifactManifest(640, 480),
    });
    const post = makeElement({
      element_kind: "article",
      title: "Sunset",
      body: "Evening over the bay\n\n![](photo.jpg)",
      media_urls: "[\"photo.jpg\"]",
      author: "@someone",
      preview_text: "Evening over the bay",
      preview_manifest: artifactManifest(640, 480),
    });
    expect(computeElementHeight(described, 320, widths, "elements"))
      .toBe(computeElementHeight(post, 320, widths, "elements"));
  });

  it("Media holds a link's tall page picture at twice the width (В5.2)", () => {
    const tallPage = pageLink({ source: [100, 1000], artifact: [100, 1000] });
    const innerWidth = 320 - ELEMENT_BORDER;
    expect(computeElementHeight(tallPage, 320, null, "media")).toBe(innerWidth * 2 + ELEMENT_BORDER);
  });

  it("Media lays a link's page picture out at its artifact's shape, not its source's (В5.7)", () => {
    const link = pageLink({ source: [1200, 630], artifact: [600, 900] });
    const innerWidth = 320 - ELEMENT_BORDER;
    expect(computeElementHeight(link, 320, null, "media"))
      .toBe(Math.round(innerWidth / (600 / 900)) + ELEMENT_BORDER);
  });

  it("Media reserves the provisional envelope for an unmeasured page picture (В5.7)", () => {
    const link = pageLink({ source: [1200, 630], artifact: null });
    const innerWidth = 320 - ELEMENT_BORDER;
    expect(computeElementHeight(link, 320, null, "media"))
      .toBe(Math.round(innerWidth / PROVISIONAL_MEDIA_ASPECT) + ELEMENT_BORDER);
  });

  it("Elements lays a link's page picture out at its artifact's own shape too (Е6, В5.7)", () => {
    const innerWidth = 320 - ELEMENT_BORDER;
    const link = pageLink({ source: [1200, 630], artifact: [600, 900] });
    expect(computeElementHeight(link, 320, ONE_LINE, "elements"))
      .toBe(ELEMENT_BORDER + Math.round(innerWidth / (600 / 900)) + TOP_TITLE + 16 + BOTTOM_TITLE);
  });

  it("Media gives a post exactly the height of its picture alone", () => {
    const post = makeElement({
      element_kind: "article",
      title: "A post with words",
      body: "Some words\n\n![](photo.jpg)",
      media_urls: "[\"photo.jpg\"]",
      author: "@someone",
      preview_manifest: artifactManifest(640, 480),
    });
    expect(computeElementHeight(post, 320, null, "media")).toBe(
      computeElementHeight(picture(), 320, null, "elements"),
    );
  });

  it("Media plays a post's single video over the whole element", () => {
    const post = makeElement({
      element_kind: "article",
      title: "Clip",
      body: "words\n\n![](clip.mp4)",
      media_urls: "[\"clip.mp4\"]",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "test.jpg",
        width: 1080,
        height: 1080,
        preview_width: 640,
        preview_height: 640,
        tiles: [{
          source_path: "clip.mp4", preview_path: "test.preview-1.jpg",
          width: 1080, height: 1080, preview_width: 640, preview_height: 640,
          is_video: true, is_video_poster: true,
        }],
        overflow_count: 0,
      }),
    });
    expect(computeFeedPlaybackSurfaceEnvelope(post, 320, "media")).toEqual({ topOffsetPx: 1, heightPx: 318 });
    expect(computeElementHeight(post, 320, null, "media")).toBe(318 + ELEMENT_BORDER);
  });
});

describe("Media Only heights (SPEC_FEED_DISPLAY.md, Д15, Д31)", () => {
  const videoPost = () => makeElement({
    element_kind: "article", title: "Clip", body: "words\n\n![](clip.mp4)", media_urls: "[\"clip.mp4\"]",
    preview_manifest: JSON.stringify({
      kind: "video_poster", primary_preview_path: "test.jpg", width: 1080, height: 1080,
      preview_width: 640, preview_height: 640,
      tiles: [{
        source_path: "clip.mp4", preview_path: "test.preview-1.jpg", width: 1080, height: 1080,
        preview_width: 640, preview_height: 640, is_video: true, is_video_poster: true,
      }],
      overflow_count: 0,
    }),
  });
  const elements = [
    makeElement({ element_kind: "media", media_file: "photo.jpg", content_heading: "Sunset", preview_text: "Evening", preview_manifest: artifactManifest(640, 480) }),
    makeElement({ element_kind: "article", title: "A post", body: "Words\n\n![](photo.jpg)", media_urls: "[\"photo.jpg\"]", author: "@someone", preview_manifest: artifactManifest(640, 480) }),
    pageLink({ source: [1200, 630], artifact: [600, 900] }),
    pageLink({ source: [1200, 630], artifact: null }),
    videoPost(),
    makeElement({ element_kind: "article", title: "Only words", body: "Just text", preview_text: "Just text" }),
    makeElement({ element_kind: "link", url: "https://example.com/bare" }),
  ];

  it("reserves every element exactly the height Text on Hover reserves, with or without word metrics", () => {
    for (const element of elements) {
      for (const column of [200, 320, 500]) {
        for (const widths of [null, ONE_LINE]) {
          expect(computeElementHeight(element, column, widths, "media-only"))
            .toBe(computeElementHeight(element, column, widths, "media"));
        }
      }
    }
  });

  it("plays a post's single video over the whole element, as Text on Hover does", () => {
    expect(computeFeedPlaybackSurfaceEnvelope(videoPost(), 320, "media-only"))
      .toEqual(computeFeedPlaybackSurfaceEnvelope(videoPost(), 320, "media"));
  });
});

describe("post element geometry (SPEC_FEED_DISPLAY.md, Д20, Д25)", () => {
  const COLUMN = 320;
  const INNER = COLUMN - ELEMENT_BORDER;
  /// Every vertical gap reads as 14px from letter to letter (Д25): the box gap
  /// is 14 less the half-leading of the lines that meet. A 12px title or author
  /// on a 16px line has 2px of it, a 20px text line 4px.
  const TOP_TITLE = 12;
  const TOP_TEXT = 10;
  const BOTTOM_TEXT = 10;
  const TITLE_TO_TEXT = 8;
  const singleVideoManifest = JSON.stringify({
    kind: "video_poster",
    primary_preview_path: "test.jpg",
    width: 1280,
    height: 720,
    preview_width: 640,
    preview_height: 360,
    tiles: [{
      source_path: "clip.mp4", preview_path: "test.preview-1.jpg",
      width: 1280, height: 720, preview_width: 640, preview_height: 360,
      is_video: true, is_video_poster: true,
    }],
    overflow_count: 0,
  });
  const playback = JSON.stringify({
    kind: "single_video",
    source_path: "clip.mp4",
    poster_preview_path: "test.jpg",
    width: 1280,
    height: 720,
    container: "mp4",
  });

  it("plays a post's single video over its media, right under the border (Д24)", () => {
    for (const post of [
      makeElement({
        element_kind: "article",
        title: "Clip",
        body: "words\n\n![](clip.mp4)",
        media_urls: "[\"clip.mp4\"]",
        preview_manifest: singleVideoManifest,
        collections: [],
        feed_playback: playback,
      }),
      makeElement({
        element_kind: "article",
        url: "https://x.com/someone/status/1",
        body: "![](clip.mp4)",
        media_urls: "[\"clip.mp4\"]",
        preview_manifest: singleVideoManifest,
        collections: [],
        feed_playback: playback,
      }),
    ]) {
      expect(computeFeedPlaybackSurfaceEnvelope(post, COLUMN, "elements")).toEqual({
        topOffsetPx: 1,
        heightPx: Math.round(INNER / (640 / 360)),
      });
    }
  });

  it("gives a post's media the frame's full width and its text an 8px side padding (Д20)", () => {
    const widths: WordWidths = {
      ...NAME_NOT_MEASURED,
      title: [60],
      preview: [70, 30, 40],
      titleSpace: 4,
      previewSpace: 4,
      titleNoSpaceBefore: [false],
      previewNoSpaceBefore: [false, false, false],
    };
    const post = makeElement({
      element_kind: "article",
      title: "Sunset",
      body: "Evening over the bay\n\n![](photo.jpg)",
      media_urls: "[\"photo.jpg\"]",
      preview_text: "Evening over the bay",
      preview_manifest: artifactManifest(640, 480),
    });
    expect(computeElementHeight(post, COLUMN, widths, "elements")).toBe(
      ELEMENT_BORDER + Math.round(INNER / (640 / 480)) + TOP_TITLE + 16 + TITLE_TO_TEXT + 20 + BOTTOM_TEXT,
    );
  });

  it("wraps a post's text at its 302px column (Д20)", () => {
    // 150 + 4 + 140 = 294px: one line in the 318 − 16 = 302px column.
    const widths: WordWidths = {
      ...NAME_NOT_MEASURED,
      title: [150, 140],
      preview: [150, 140],
      titleSpace: 4,
      previewSpace: 4,
      titleNoSpaceBefore: [false, false],
      previewNoSpaceBefore: [false, false],
    };
    const article = makeElement({
      element_kind: "article",
      title: "Sunset",
      body: "Evening over the bay\n\n![](photo.jpg)",
      media_urls: "[\"photo.jpg\"]",
      preview_text: "Evening over the bay",
      preview_manifest: artifactManifest(640, 480),
    });
    expect(computeElementHeight(article, COLUMN, widths, "elements")).toBe(
      ELEMENT_BORDER + Math.round(INNER / (640 / 480)) + TOP_TITLE + 16 + TITLE_TO_TEXT + 20 + BOTTOM_TEXT,
    );

    const xPost = makeElement({
      element_kind: "article",
      url: "https://x.com/someone/status/1",
      body: "Evening over the bay\n\n![](photo.jpg)",
      media_urls: "[\"photo.jpg\"]",
      preview_text: "Evening over the bay",
      preview_manifest: artifactManifest(640, 480),
    });
    expect(computeElementHeight(xPost, COLUMN, widths, "elements")).toBe(
      ELEMENT_BORDER + Math.round(INNER / (640 / 480)) + TOP_TEXT + 20 + BOTTOM_TEXT,
    );
  });

  it("keeps a text post's letters 14px from the frame's top and bottom (Д25)", () => {
    // Three 300px words wrap to three lines: tall enough to clear the element's
    // 90px interactive minimum.
    const widths: WordWidths = {
      ...NAME_NOT_MEASURED,
      title: [60],
      preview: [300, 300, 300],
      titleSpace: 4,
      previewSpace: 4,
      titleNoSpaceBefore: [false],
      previewNoSpaceBefore: [false, false, false],
    };
    const text = makeElement({
      element_kind: "article",
      title: "Only words",
      body: "Evening over the bay",
      preview_text: "Evening over the bay",
    });
    expect(computeElementHeight(text, COLUMN, widths, "elements")).toBe(
      ELEMENT_BORDER + TOP_TITLE + 16 + TITLE_TO_TEXT + 20 * 3 + BOTTOM_TEXT,
    );
  });
});

describe("text under media on a narrow column (SPEC_NARROW_WINDOW.md, У14)", () => {
  /// Ten words of 120px: never two on a line at these columns.
  const TEN_LINES: WordWidths = {
    ...NAME_NOT_MEASURED,
    title: [],
    preview: Array.from({ length: 10 }, () => 120),
    titleSpace: 4,
    previewSpace: 4,
    titleNoSpaceBefore: [],
    previewNoSpaceBefore: Array.from({ length: 10 }, () => false),
  };
  const post = (manifest: string | null) => makeElement({
    element_kind: "article",
    url: "https://x.com/a/status/3",
    body: "Ten long words",
    preview_text: "Ten long words",
    preview_manifest: manifest,
  });
  /// 14px to the letters of a text line (box 10).
  const TOP_TEXT = 10;

  it("keeps three lines under media from the feed's column minimum up, two below it", () => {
    expect(FEED_COLUMN_MIN_WIDTH_PX).toBe(220);
    expect(elementTextMaxLines(true, 219)).toBe(2);
    expect(elementTextMaxLines(true, 219.5)).toBe(2);
    expect(elementTextMaxLines(true, 220)).toBe(3);
    expect(elementTextMaxLines(true, 320)).toBe(3);
    expect(elementTextMaxLines(false, 120)).toBe(8);
    expect(elementTextMaxLines(false, 320)).toBe(8);
  });

  it("reserves two text lines under a square picture at 219px and three at 220px", () => {
    const square = post(artifactManifest(1000, 1000));
    expect(computeElementHeight(square, 219, TEN_LINES)).toBe(ELEMENT_BORDER + 217 + TOP_TEXT + 2 * 20 + BOTTOM_TEXT);
    expect(computeElementHeight(square, 220, TEN_LINES)).toBe(ELEMENT_BORDER + 218 + TOP_TEXT + 3 * 20 + BOTTOM_TEXT);
  });

  it("reserves the narrow clamp while metrics load, and leaves text without media at eight lines", () => {
    const square = post(artifactManifest(1000, 1000));
    expect(computeElementHeight(square, 219, null)).toBe(ELEMENT_BORDER + 217 + TOP_TEXT + 2 * 20 + BOTTOM_TEXT);
    expect(computeElementHeight(post(null), 219, TEN_LINES)).toBe(ELEMENT_BORDER + TOP_TEXT + 8 * 20 + BOTTOM_TEXT);
  });
});

// SPEC_GRID.md, «Кэш при элементе и продолжение раскладки»: the height last
// computed for a row is kept by the row, for one column width, one
// presentation and one set of word widths.
describe("the height kept by the element's row", () => {
  const widths = (scale: number): WordWidths => ({
    ...NAME_NOT_MEASURED,
    title: [40 * scale, 55 * scale, 30 * scale],
    preview: Array.from({ length: 30 }, (_, index) => (20 + (index % 7) * 6) * scale),
    titleSpace: 3,
    previewSpace: 3,
    titleNoSpaceBefore: [false, false, false],
    previewNoSpaceBefore: Array.from({ length: 30 }, () => false),
  });
  const row = () => lightElement({
    id: 1,
    slug: "row",
    title: "Three word title",
    body: "Body",
    preview_text: Array.from({ length: 30 }, (_, index) => `word${index}`).join(" "),
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: "preview.jpg", width: 1200, height: 800,
      preview_width: 640, preview_height: 480, tiles: [], overflow_count: 0,
    }),
  });

  it("is the height of a row no cache has seen, whatever was asked of the row before", () => {
    const element = row();
    const narrow = widths(1);
    const wide = widths(1.6);
    const asks: Array<[number, WordWidths | null, "elements" | "media" | "media-only"]> = [
      [240, narrow, "elements"], [240, narrow, "elements"], [320, narrow, "elements"], [240, narrow, "elements"],
      [240, wide, "elements"], [240, null, "elements"], [240, narrow, "media"], [240, narrow, "media-only"],
      [200, narrow, "elements"], [240, narrow, "elements"],
    ];
    const seen = new Set<number>();
    for (const [columnWidth, wordWidths, show] of asks) {
      const height = computeElementHeight(element, columnWidth, wordWidths, show);
      expect(height).toBe(computeElementHeight({ ...element }, columnWidth, wordWidths && { ...wordWidths }, show));
      seen.add(height);
    }
    // The asks differ: the cache answering one for another would show here.
    expect(seen.size).toBeGreaterThan(3);
  });

  it("is not the height of the row a changed row replaced", () => {
    const element = row();
    const before = computeElementHeight(element, 240, null, "elements");
    const changed = { ...element, preview_manifest: element.preview_manifest!.replace('"preview_height":480', '"preview_height":360') };
    const after = computeElementHeight(changed, 240, null, "elements");
    expect(after).toBe(before - Math.round(238 / (640 / 480)) + Math.round(238 / (640 / 360)));
    expect(computeElementHeight(element, 240, null, "elements")).toBe(before);
  });
});
