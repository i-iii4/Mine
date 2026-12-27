import { CLOUD_BADGE_DELAY_MS, CLOUD_STATE_LABEL } from "@/lib/cloudContent";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { render as renderUi, screen, fireEvent, waitFor, act, within, cleanup } from "@testing-library/react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeedElement, DragElementStackPreview, ReadOnlyElementPreview } from "./FeedElement";
import {
  ElementColumnWidthContext,
  FeedShowContext,
  FeedTextPartsContext,
  reloadFeedDisplay,
  setFeedShow,
  setFeedTextPart,
  type FeedShow,
  type FeedTextParts,
} from "@/lib/feedDisplay";
import { publishCollectionOrder } from "@/lib/elementCollections";
import { ELEMENT_HOVER_ACTION_MIN_HEIGHT, FEED_COLUMN_MIN_WIDTH_PX, computeElementHeight as computeHeight } from "@/lib/elementHeight";
import { PROVISIONAL_MEDIA_ASPECT, clampElementAspect } from "@/lib/elementAspect";
import { PreviewsPendingContext } from "@/lib/elementPreviewState";
import {
  CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX,
  EDGE_TEXT_SIDE_PX,
  EDGE_VISUAL_GAP_PX,
  elementTextGap,
  edgeTextBottom,
  edgeTextTop,
} from "@/lib/elementTypography";
import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";
import { lightElement } from "@/test/elements";
import { MOTION_ENTER_MS, MOTION_EXIT_MS, MOTION_LEVELS, type MotionLevel } from "@/lib/motion";
import { setMotionLevel } from "@/test/motionLevel";
import { installPictureDecode } from "@/test/pictureDecode";
import { MAX_PREVIEW_MISSES } from "@/lib/previewMisses";
import { NAME_NOT_MEASURED } from "@/test/wordWidths";
import { WITHOUT_NAME } from "@/test/textParts";
import { COUNTED_FONT, EVERY_TEXT_PARTS, NAMED_ELEMENTS, countedWordWidths } from "@/test/namedElements";

// These tests hold the rules of the heading, text and author lines and of the
// media: the element shows them without its name, as the feed did before
// 05.12.2026 (SPEC_FEED_DISPLAY.md, Д32). The name's line has its own tests at
// the end of the file.
function WithoutName({ children }: { children: ReactNode }) {
  return <FeedTextPartsContext.Provider value={WITHOUT_NAME}>{children}</FeedTextPartsContext.Provider>;
}

function render(ui: ReactElement) {
  return renderUi(ui, { wrapper: WithoutName });
}

function computeElementHeight(
  element: LightElement,
  columnWidth: number,
  wordWidths: WordWidths | null,
  show: FeedShow = "elements",
  parts: FeedTextParts = WITHOUT_NAME,
): number {
  return computeHeight(element, columnWidth, wordWidths, show, parts);
}

// An element drawn outside the feed reads the feed's parts from storage.
beforeEach(() => {
  setFeedTextPart("name", false);
});

afterEach(() => {
  window.localStorage.removeItem("mine.feed.text");
  reloadFeedDisplay();
});

vi.mock("@/lib/commands", () => ({
  getElement: vi.fn(async () => ({ tags: [] })),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

it("sizes a dragged portrait from artifact geometry and loads it eagerly", () => {
  const row = element({ element_kind: "media", media_file: "photo.jpg",
    preview_manifest: JSON.stringify({ kind: "image", primary_preview_path: "preview.jpg",
      preview_width: 480, preview_height: 640, tiles: [], overflow_count: 0 }) });
  const { container } = render(<DragElementStackPreview elements={[row]} vaultPath="/vault"
    thumbsRootPath="/thumbs" thumbVersions={new Map([[row.slug, 3]])} width={240} />);
  expect(container.querySelector("[data-feed-element-frame]")).toHaveStyle({ height: "319px" });
  expect(container.querySelector("img")).toHaveAttribute("loading", "eager");
  expect(container.querySelector("img")?.getAttribute("src")).toContain("3");
});

it("retries a transient preview failure with a new URL and stops after two retries", async () => {
  vi.useFakeTimers();
  const row = element({ element_kind: "media", media_file: "photo.jpg",
    preview_manifest: JSON.stringify({ kind: "image", primary_preview_path: "preview.jpg",
      preview_width: 480, preview_height: 640, tiles: [], overflow_count: 0 }) });
  const { container, unmount } = render(<ReadOnlyElementPreview element={row} vaultPath="/vault" thumbsRootPath="/thumbs" />);
  try {
    fireEvent.error(container.querySelector("img")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(container.querySelector("img")?.getAttribute("src")).toContain("retry=1");
    fireEvent.error(container.querySelector("img")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(container.querySelector("img")?.getAttribute("src")).toContain("retry=2");
    fireEvent.error(container.querySelector("img")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(container.querySelector("img")).toBeNull();
  } finally { unmount(); vi.useRealTimers(); }
});

/// SPEC_THUMBNAILS.md, «Предел повторов отсутствующего файла» (26.11.2026):
/// every announcement of the element's preview gives the feed a new version
/// and its retries start again; an address whose file never comes is asked a
/// bounded number of times all the same. On 26.11.2026 the feed asked
/// addresses of a folder that had moved at every announcement, without end.
it("asks a missing preview file a bounded number of times, however many new versions come", async () => {
  vi.useFakeTimers();
  const row = element({ element_kind: "media", media_file: "photo.jpg",
    preview_manifest: JSON.stringify({ kind: "image", primary_preview_path: "Old/preview.jpg",
      preview_width: 480, preview_height: 640, tiles: [], overflow_count: 0 }) });
  const { container, rerender, unmount } = render(<ReadOnlyElementPreview element={row} vaultPath="/vault" thumbsRootPath="/thumbs" thumbVersion={1} />);
  try {
    let asked = 0;
    for (let version = 2; version < 30; version += 1) {
      const picture = container.querySelector("img");
      if (picture) {
        asked += 1;
        fireEvent.error(picture);
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      rerender(<ReadOnlyElementPreview element={row} vaultPath="/vault" thumbsRootPath="/thumbs" thumbVersion={version} />);
    }
    expect(asked).toBe(MAX_PREVIEW_MISSES);
    expect(container.querySelector("img")).toBeNull();
  } finally { unmount(); vi.useRealTimers(); }
});

/// SPEC_FEED_SCROLL_PERFORMANCE.md, «Подготовка картинки элемента».
describe("preparing an element's pictures", () => {
  const picture = () => element({ element_kind: "media", url: null, media_file: "photo.jpg",
    preview_manifest: JSON.stringify({ kind: "image", primary_preview_path: "preview.jpg",
      preview_width: 480, preview_height: 640, tiles: [], overflow_count: 0 }) });
  const gallery = () => element({ element_kind: "article", title: "Gallery", url: null, body: "Three pictures",
    preview_manifest: JSON.stringify({ kind: "composite", primary_preview_path: "gallery.jpg", width: 1, height: 1,
      tiles: ["a", "b", "c"].map((name) => ({ source_path: `Media/${name}.jpg`, preview_path: `${name}.jpg`,
        width: 800, height: 600, is_video: false, is_video_poster: false })),
      overflow_count: 0 }) });
  const video = () => element({ element_kind: "media", url: null, title: "Clip", media_file: "Media/clip.mp4",
    preview_manifest: JSON.stringify({ kind: "video_poster", primary_preview_path: "clip.jpg", width: 1280, height: 720,
      preview_width: 640, preview_height: 360,
      tiles: [{ source_path: "Media/clip.mp4", preview_path: "clip.preview-1.jpg", width: 1280, height: 720,
        preview_width: 640, preview_height: 360, is_video: true, is_video_poster: true }],
      overflow_count: 0 }) });
  const renderInFeed = (value: LightElement) =>
    render(<FeedElement element={value} vaultPath="/vault" thumbsRootPath="/thumbs" priority onClick={vi.fn()} />);
  /// Every decode() fails; the `<img>` says its bytes arrived. `asked` lists
  /// the sources decode() was called for.
  const undecodable = () => {
    const asked: Array<string | null> = [];
    const decode = installPictureDecode(function decode(this: HTMLImageElement) {
      asked.push(this.getAttribute("src"));
      return Promise.reject(new DOMException("The source image cannot be decoded.", "EncodingError"));
    });
    const complete = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    const naturalWidth = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(640);
    return { asked, restore: () => { decode.restore(); complete.mockRestore(); naturalWidth.mockRestore(); } };
  };

  it("asks the engine to decode the picture, every tile and the video poster as they mount", () => {
    const { decode, restore } = installPictureDecode();
    try {
      for (const [value, selector, count] of [
        [picture(), "[data-element-graphic-surface] img", 1],
        [gallery(), "[data-element-media-tile] img", 3],
        [video(), "[data-feed-video-poster]", 1],
      ] as const) {
        decode.mockClear();
        const { container, unmount } = renderInFeed(value);
        const images = Array.from(container.querySelectorAll(selector));
        expect(images).toHaveLength(count);
        expect(decode.mock.contexts).toEqual(images);
        unmount();
      }
    } finally { restore(); }
  });

  it("sends a picture that cannot be decoded through the retries of one that did not load", async () => {
    vi.useFakeTimers();
    const { asked, restore } = undecodable();
    const { container, unmount } = renderInFeed(picture());
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(asked).toHaveLength(3);
      expect(asked[0]).not.toContain("retry=");
      expect(asked[1]).toContain("retry=1");
      expect(asked[2]).toContain("retry=2");
      expect(container.querySelector("img")).toBeNull();
    } finally { unmount(); restore(); vi.useRealTimers(); }
  });

  it("drops a tile and a video poster that cannot be decoded, as ones that did not load", async () => {
    const { restore } = undecodable();
    try {
      const tiles = renderInFeed(gallery());
      await waitFor(() => expect(tiles.container.querySelector("[data-element-media-tile] img")).toBeNull());
      expect(tiles.container.querySelectorAll("[data-preview-unavailable]")).toHaveLength(3);
      tiles.unmount();
      const poster = renderInFeed(video());
      await waitFor(() => expect(poster.container.querySelector("[data-feed-video-poster]")).toBeNull());
      poster.unmount();
    } finally { restore(); }
  });
});

function element(overrides: Partial<LightElement> = {}): LightElement {
  const value: LightElement = lightElement({
    id: 1,
    slug: "test-element",
    element_kind: "link",
    title: "Test Element",
    url: "https://example.com",
    ...overrides,
  });
  if (overrides.preview_manifest !== undefined) {
    return value;
  }

  const indexedSources = (() => {
    if (value.media_urls) {
      try {
        const parsed = JSON.parse(value.media_urls) as unknown;
        if (Array.isArray(parsed)) {
          const sources = parsed.filter((item): item is string => typeof item === "string");
          if (sources.length > 0) return sources;
        }
      } catch {
        // Malformed metadata represents a text-only projection in tests too.
      }
    }
    return [value.media_file, value.thumbnail, value.first_image].filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
  })();
  const visualSources = indexedSources.filter((source) =>
    /\.(?:jpe?g|png|gif|webp|bmp|tiff?|heic|heif|avif|mp4|webm|m4v|mov)$/i.test(source),
  );
  if (visualSources.length === 0) {
    return value;
  }
  const dimensions = value.media_dimensions
    ? JSON.parse(value.media_dimensions) as Record<string, [number, number]>
    : {};
  const tiles = visualSources.slice(0, 4).map((source, index) => {
    const [width, height] = dimensions[source] ?? [value.width, value.height];
    const isVideo = /\.(?:mp4|webm|m4v|mov)$/i.test(source);
    return {
      source_path: source,
      preview_path: `${value.slug}.preview-${index + 1}.jpg`,
      width,
      height,
      is_video: isVideo,
      is_video_poster: isVideo,
    };
  });
  value.preview_manifest = JSON.stringify({
    kind: tiles.length > 1 ? "composite" : tiles[0]?.is_video ? "video_poster" : "image",
    primary_preview_path: `${value.slug}.jpg`,
    width: tiles.length > 1 ? 1 : tiles[0]?.width ?? value.width,
    height: tiles.length > 1 ? 1 : tiles[0]?.height ?? value.height,
    tiles,
    overflow_count: Math.max(0, visualSources.length - tiles.length),
  });
  return value;
}

const VAULT = "/tmp/test-vault";

describe("Element", () => {
  it("renders as a clickable button", () => {
    const onClick = vi.fn();
    render(<FeedElement element={element()} vaultPath={VAULT} onClick={onClick} />);
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("calls onClick when clicked", () => {
    const onClick = vi.fn();
    const b = element();
    render(<FeedElement element={b} vaultPath={VAULT} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledWith(b);
  });

  it("calls onClick on Enter key", () => {
    const onClick = vi.fn();
    const b = element();
    render(<FeedElement element={b} vaultPath={VAULT} onClick={onClick} />);
    fireEvent.keyDown(screen.getByRole("button"), { key: "Enter" });
    expect(onClick).toHaveBeenCalledWith(b);
  });

  it("calls onClick on Space key", () => {
    const onClick = vi.fn();
    const b = element();
    render(<FeedElement element={b} vaultPath={VAULT} onClick={onClick} />);
    fireEvent.keyDown(screen.getByRole("button"), { key: " " });
    expect(onClick).toHaveBeenCalledWith(b);
  });

  it("reports the Connect menu opening, not just the keyboard overflow menu", async () => {
    // The feed holds an element in place while its menu is open. The pre-existing
    // notification only fired for the overflow menu opened from the keyboard,
    // which misses the case this exists for: unchecking the current collection
    // in Connect, by pointer.
    const onMenuOpenChange = vi.fn();
    const { container } = render(
      <FeedElement
        element={element()}
        vaultPath={VAULT}
        onClick={vi.fn()}
        onMenuOpenChange={onMenuOpenChange}
        tags={[{ tag: "Красивый веб", count: 1 }]}
        currentTag="Красивый веб"
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );

    // Connect is the plus at the end of the element's bottom row of collections.
    const connect = container.querySelector<HTMLElement>("[data-element-hover-connect]");
    expect(connect).toHaveAttribute("aria-label", "Connect");
    fireEvent.pointerDown(connect!, { button: 0, ctrlKey: false });
    fireEvent.click(connect!);
    await waitFor(() => expect(onMenuOpenChange).toHaveBeenCalledWith(true));
  });

  it("renders a text post preview as the feed does: no picture, its text and author", () => {
    const { container } = render(
      <ReadOnlyElementPreview
        element={{
          ...element({
            element_kind: "article",
            title: null,
            author: "@fish_elysium",
            body: "Авторка задает хороший вопрос",
            preview_text: "Авторка задает хороший вопрос",
            preview_manifest: JSON.stringify({
              kind: "text",
              primary_preview_path: null,
              width: null,
              height: null,
              tiles: [],
              overflow_count: 0,
            }),
          }),
          thumb_format: "png" as const,
          thumb_mtime: 123,
        }}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Авторка задает хороший вопрос")).toBeInTheDocument();
    expect(screen.getByText("@fish_elysium")).toBeInTheDocument();
  });

  it("uses the feed element surface for read-only hover previews", () => {
    const { container } = render(
      <ReadOnlyElementPreview
        element={element()}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    expect(container.querySelector("[data-feed-element-frame] > [data-element-frame-clip]")).toHaveClass("bg-card");
  });

  it("uses the article feed fill for read-only article hover previews", () => {
    const { container } = render(
      <ReadOnlyElementPreview
        element={element({ element_kind: "article" })}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    // Every element stands on the element surface, in both themes (06.10.2026).
    expect(container.querySelector("[data-feed-element-frame] > [data-element-frame-clip]")).toHaveClass("bg-card");
  });

  it("a preview renders the search excerpt with the highlighter mark, as the feed element does", () => {
    render(
      <ReadOnlyElementPreview
        element={element({
          element_kind: "article",
          title: "Element title",
          preview_text: "Regular preview",
          search_match: {
            field: "body",
            kind: "exact",
            excerpt: "around the match here",
            ranges: [{ start: 11, end: 16 }],
            score: 100,
            explanation: null,
          },
        })}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    expect(screen.queryByText("Regular preview")).not.toBeInTheDocument();
    const mark = screen.getByText("match");
    expect(mark.tagName).toBe("MARK");
    expect(mark).toHaveClass("bg-search-mark");
  });

  it("a preview keeps the element's own title when search names the result by file name", () => {
    const titleMatch = (excerpt: string) => ({
      field: "title" as const,
      kind: "prefix" as const,
      excerpt,
      ranges: [{ start: 0, end: 5 }],
      score: 8,
      explanation: null,
    });
    const { rerender } = render(
      <ReadOnlyElementPreview
        element={element({
          element_kind: "article",
          slug: "Elements/Radio notes",
          title: null,
          content_heading: "Radio tower",
          display_title: "Radio tower",
          preview_text: "Regular preview",
          search_match: titleMatch("Radio notes"),
        })}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    // The file name matched, the element shows its heading: no mark over text
    // the ranges do not index, and the preview text stays.
    expect(screen.getByText("Radio tower")).toBeInTheDocument();
    expect(screen.queryByText("Radio notes")).not.toBeInTheDocument();
    expect(screen.getByText("Regular preview")).toBeInTheDocument();
    expect(document.querySelector("mark")).toBeNull();

    rerender(
      <ReadOnlyElementPreview
        element={element({
          element_kind: "article",
          slug: "Elements/Radio tower",
          title: null,
          content_heading: "Radio tower",
          display_title: "Radio tower",
          preview_text: "Regular preview",
          search_match: titleMatch("Radio tower"),
        })}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    // Without the name the ranges of the file name mark nothing: they do not
    // index the heading (SPEC_SEARCH.md, Match Metadata).
    expect(screen.getByText("Radio tower")).toBeInTheDocument();
    expect(document.querySelector("mark")).toBeNull();

    // The name shown, the match marks it, and the heading that repeats it is
    // not shown again (Д32, Е17).
    act(() => setFeedTextPart("name", true));
    expect(screen.getByText("Radio").tagName).toBe("MARK");
    expect(document.querySelector("[data-element-name]")?.textContent).toBe("Radio tower");
    expect(screen.getAllByText((_, node) => node?.textContent === "Radio tower" && node.tagName === "P")).toHaveLength(1);
  });

  it("uses search match excerpt and mark for article body matches", () => {
    render(
      <FeedElement
        element={element({
          element_kind: "article",
          title: "Greek philosophy",
          body: "Regular body",
          preview_text: "Regular preview",
          search_match: {
            field: "body",
            kind: "exact",
            excerpt: "Plato and Aristotle in one paragraph",
            ranges: [{ start: 10, end: 19 }],
            score: 1,
            explanation: null,
          },
        })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    expect(screen.queryByText("Regular preview")).not.toBeInTheDocument();
    const mark = screen.getByText("Aristotle");
    expect(mark.tagName).toBe("MARK");
    expect(mark).toHaveClass("bg-search-mark");
  });

  it("uses search match excerpt and mark for social elements with media", () => {
    render(
      <FeedElement
        element={element({
          element_kind: "article",
          url: "https://x.com/a/status/1",
          author: "@artist",
          body: "Social body text\n![](tweet-photo.jpg)",
          media_urls: "[\"tweet-photo.jpg\"]",
          preview_text: "Regular social preview",
          search_match: {
            field: "body",
            kind: "exact",
            excerpt: "Introducing Claude Managed Agents",
            ranges: [{ start: 12, end: 18 }],
            score: 1,
            explanation: null,
          },
        })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    expect(screen.queryByText("Regular social preview")).not.toBeInTheDocument();
    const mark = screen.getByText("Claude");
    expect(mark.tagName).toBe("MARK");
    expect(mark).toHaveClass("bg-search-mark");
  });

  it("highlights only the matched prefix in search excerpts", () => {
    render(
      <FeedElement
        element={element({
          element_kind: "article",
          title: "Postcards",
          body: "Regular body",
          preview_text: "Regular preview",
          search_match: {
            field: "body",
            kind: "prefix",
            excerpt: "someone called Zizako Mindo inked over blank postcards",
            ranges: [{ start: 22, end: 24 }],
            score: 1,
            explanation: null,
          },
        })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    const mark = screen.getByText("Mi");
    expect(mark.tagName).toBe("MARK");
    expect(mark).toHaveClass("bg-search-mark");
    expect(mark).toHaveClass("p-0");
    expect(mark.className).not.toContain("px-");
    expect(mark.className).not.toContain("rounded");
    expect(screen.queryByText("Mindo")).not.toBeInTheDocument();
  });

  it("uses semantic search excerpts without fake highlight ranges", () => {
    render(
      <FeedElement
        element={element({
          element_kind: "article",
          title: "Neural archive",
          body: "Regular body",
          preview_text: "Regular preview",
          search_match: {
            field: "semantic",
            kind: "semantic",
            excerpt: "A neural archive keeps experience available for later recall.",
            ranges: [],
            score: 0.72,
            explanation: "semantic: intfloat/multilingual-e5-small (0.720)",
          },
        })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    expect(screen.queryByText("Regular preview")).not.toBeInTheDocument();
    expect(screen.getByText("A neural archive keeps experience available for later recall.")).toBeInTheDocument();
    expect(document.querySelector("mark")).toBeNull();
  });

  it("keeps author-only search matches searchable but visually hidden", () => {
    render(
      <FeedElement
        element={element({
          element_kind: "article",
          title: "Visible title",
          body: "Regular body",
          preview_text: "Regular preview",
          author: "@poetengineer__",
          search_match: {
            field: "author",
            kind: "prefix",
            excerpt: "@poetengineer__",
            ranges: [],
            score: 1,
            explanation: null,
          },
        })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    expect(screen.getByText("Regular preview")).toBeInTheDocument();
    expect(screen.getByText("@poetengineer__")).toBeInTheDocument();
    expect(document.querySelector("mark")).toBeNull();
  });

  it("keeps url-only search matches searchable but visually hidden", () => {
    render(
      <FeedElement
        element={element({
          element_kind: "article",
          title: "Visible title",
          body: "Regular body",
          preview_text: "Regular preview",
          url: "https://example.com/memory-lab",
          search_match: {
            field: "url",
            kind: "exact",
            excerpt: "https://example.com/memory-lab",
            ranges: [],
            score: 1,
            explanation: null,
          },
        })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    expect(screen.getByText("Regular preview")).toBeInTheDocument();
    expect(screen.queryByText("https://example.com/memory-lab")).not.toBeInTheDocument();
    expect(document.querySelector("mark")).toBeNull();
  });

  it("does not open the element when a nested hover action receives keyboard input", () => {
    const onClick = vi.fn();
    render(
      <FeedElement
        element={element()}
        vaultPath={VAULT}
        onClick={onClick}
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );

    const sourceAction = screen
      .getAllByRole("button", { name: /Source/ })
      .find((button) => button.tagName === "BUTTON");
    expect(sourceAction).toBeDefined();

    fireEvent.keyDown(sourceAction!, { key: "Enter" });

    expect(onClick).not.toHaveBeenCalled();
  });

  it("enforces the hover-action height without changing the element frame", () => {
    render(<FeedElement element={element()} vaultPath={VAULT} onClick={vi.fn()} />);
    const node = screen.getByRole("button");
    expect(node).toHaveStyle({
      minHeight: `${ELEMENT_HOVER_ACTION_MIN_HEIGHT}px`,
    });
    // The frame's line is its own layer over the content (global.css), not a
    // border a hover could recolour.
    expect(node).not.toHaveClass("border", "border-border");
    expect(node).not.toHaveClass(
      "hover:border-component-fill-hover",
      "focus-visible:border-component-fill-hover",
      "transition-colors",
    );
  });

  it("publishes the selected drag group on the draggable element", () => {
    const alpha = element({ slug: "alpha" });
    const beta = element({ slug: "beta" });
    render(
      <FeedElement
        element={alpha}
        dragElements={[alpha, beta]}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    const node = screen.getByRole("button");
    expect(node).toHaveAttribute("data-feed-element-drag-count", "2");
    expect(node).toHaveAttribute("data-feed-element-drag-slugs", "alpha beta");
  });

  it("renders selected drags as a bounded macOS-style stack preview", () => {
    const elements = [
      element({ slug: "front", element_kind: "media", media_file: "front.jpg" }),
      element({ slug: "second", element_kind: "media", media_file: "second.jpg" }),
      element({ slug: "third", element_kind: "media", media_file: "third.jpg" }),
      element({ slug: "fourth", element_kind: "media", media_file: "fourth.jpg" }),
      element({ slug: "fifth", element_kind: "media", media_file: "fifth.jpg" }),
    ];

    const { container } = render(
      <DragElementStackPreview
        elements={elements}
        vaultPath={VAULT}
      />,
    );

    const stack = container.querySelector("[data-feed-drag-stack]");
    expect(stack).toHaveAttribute("data-feed-drag-stack-count", "5");
    expect(stack).toHaveAttribute("data-feed-drag-stack-visible-count", "4");
    expect(container.querySelectorAll("[data-feed-drag-stack-layer]")).toHaveLength(4);
    expect(
      Array.from(container.querySelectorAll("[data-feed-drag-stack-layer]"))
        .map((node) => node.getAttribute("data-feed-drag-stack-layer-index")),
    ).toEqual(["3", "2", "1", "0"]);

    const layers = Array.from(container.querySelectorAll<HTMLElement>("[data-feed-drag-stack-layer]"));
    const backLayers = layers.filter(
      (layer) => layer.getAttribute("data-feed-drag-stack-layer-index") !== "0",
    );
    expect(container.querySelector("[data-feed-drag-stack-plate]")).toBeNull();
    expect(container.querySelectorAll("[data-feed-drag-stack-element]")).toHaveLength(4);
    expect(container.querySelectorAll("[data-feed-drag-stack-element] img")).toHaveLength(4);
    expect(container.querySelectorAll("[data-feed-drag-stack-front] img")).toHaveLength(1);
    expect(container.querySelectorAll("[data-feed-drag-stack] img")).toHaveLength(4);
    expect(screen.getByText("5")).toHaveAttribute("data-feed-drag-stack-count-badge");

    for (const layer of backLayers) {
      expect(layer.style.transform).toMatch(
        /^translate3d\(-?\d+px, -?\d+px, 0\) rotate\(-?\d+(\.\d+)?deg\)$/,
      );
      expect(layer.style.transform).not.toContain("scale");
    }
    expect(
      layers.find((layer) => layer.getAttribute("data-feed-drag-stack-layer-index") === "0")
        ?.style.transform,
    ).toBe("");
  });

  it("marks real graphic surfaces without adding a focus prop to FeedElement", () => {
    const { container, rerender } = render(
      <FeedElement
        element={element({ element_kind: "media", media_file: "sunset.jpg" })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    const graphicSurface = container.querySelector("[data-element-graphic-surface]");
    expect(graphicSurface).toBeInTheDocument();
    // The fill belongs to the window that moves on a lift, never to the slot
    // that stays: a slot fill showed behind the risen text (С8.3).
    expect(graphicSurface).not.toHaveClass("bg-card");
    expect(graphicSurface?.querySelector("[data-element-lift='window']")).toHaveClass("bg-card");
    expect(graphicSurface?.querySelector("img")).toBeInTheDocument();
    expect(screen.getByRole("button")).not.toHaveAttribute("data-feed-element-focused");

    rerender(
      <FeedElement
        element={element({
          element_kind: "article",
          body: "Only text",
          first_image: null,
          media_urls: null,
          thumbnail: null,
        })}
        vaultPath={VAULT}
        onClick={vi.fn()}
      />,
    );

    expect(container.querySelector("[data-element-graphic-surface]")).toBeNull();
  });

  // ── Image element ────────────────────────────────────────────────────────

  it("prefers the generated thumbnail over the source media file", () => {
    // Feed elements should visually match the sidebar strip: the generated
    // thumbnail/poster is the first visual surface, while the original media is
    // only a fallback for missing derived previews.
    const b = element({
      element_kind: "media",
      media_file: "sunset.jpg",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const img = container.querySelector("img")!;
    expect(img).toHaveAttribute(
      "src",
      expect.stringContaining("/.mine/cache/thumbs/test-element.jpg"),
    );
    expect(img).toHaveAttribute("draggable", "false");
    expect(img).not.toHaveAttribute("src", expect.stringContaining("sunset.jpg"));
  });

  it("renders image elements as a single generated thumbnail surface", () => {
    const b = element({ element_kind: "media", title: "Sunset", media_file: "sunset.jpg" });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} />,
    );

    expect(container.querySelector("[data-element-image-base]")).not.toBeInTheDocument();

    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toContain("/tmp/thumbs/test-element.jpg");
    expect(img).toHaveClass("object-cover");
    expect(img.className).not.toContain("opacity-");
  });

  it("does not fall through to the original image when a derived preview fails", () => {
    const b = element({ element_kind: "media", title: "Sunset", media_file: "sunset.jpg" });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} />,
    );

    expect(container.querySelector("img")!).toHaveAttribute(
      "src",
      expect.stringContaining("/tmp/thumbs/test-element.jpg"),
    );

    fireEvent.error(container.querySelector("img")!);

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Sunset")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain(`${VAULT}/sunset.jpg`);
    expect(container.querySelector("[data-element-image-base]")).not.toBeInTheDocument();
  });

  it("renders a neutral surface when the ready derived preview becomes unavailable", () => {
    const b = element({
      element_kind: "media",
      media_file: "sunset.jpg",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const img = container.querySelector("img")!;
    fireEvent.error(img);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Test Element")).toBeInTheDocument();
  });

  it("names the element, not its picture: the picture is decorative (Г4.7)", () => {
    const b = element({ element_kind: "media", title: "Sunset", media_file: "sunset.jpg" });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(container.querySelector("img")!).toHaveAttribute("alt", "");
    expect(screen.getByRole("button", { name: "Sunset" })).toBeInTheDocument();
  });

  it("sizes image elements from media_dimensions without letterboxing", () => {
    const b = element({
      element_kind: "media",
      title: "Wide Screenshot",
      media_file: "wide-screenshot.jpg",
      width: 4036,
      height: 2578,
      media_dimensions: "{\"wide-screenshot.jpg\":[2880,980]}",
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(container.querySelector("img")!).toHaveClass("object-cover");
    expect(container.querySelector("[data-element-graphic-surface]")).toHaveClass("h-full");
  });

  it("renders the broken-image surface after the derived preview fails", () => {
    const b = element({
      element_kind: "media",
      media_file: "missing.jpg",
      title: "Missing Image",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    fireEvent.error(container.querySelector("img")!);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Missing Image")).toBeInTheDocument();
  });

  // ── Link element ─────────────────────────────────────────────────────────

  it("shows a link's title as any element's, with no domain line and no placeholder (Е6)", () => {
    const b = element({
      element_kind: "link",
      title: "Example Site",
      url: "https://www.example.com/page",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(screen.getByText("Example Site")).toBeInTheDocument();
    expect(screen.queryByText("example.com")).not.toBeInTheDocument();
    // No page picture: no media slot, no stand-in for one.
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[data-element-graphic-surface]")).toBeNull();
  });

  it("shows a link's description as its text, under its page picture (Е6)", () => {
    const b = element({
      element_kind: "link", title: "Linked page", url: "https://example.com/page", preview_text: "What the page says",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "page.jpg", width: 1200, height: 630,
        preview_width: 600, preview_height: 900, tiles: [], overflow_count: 0,
      }),
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} />);
    const surface = container.querySelector("[data-element-graphic-surface]")!;
    // The page picture in its own shape, as any picture (В5.7).
    expect(surface).toHaveStyle({ aspectRatio: `${600 / 900}` });
    expect(surface.querySelector("img")?.getAttribute("src")).toContain("/tmp/thumbs/page.jpg");
    const text = screen.getByText("What the page says");
    expect(surface.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts nothing in place of a link that has neither picture, title nor description (Е8)", () => {
    const b = element({ element_kind: "link", title: null });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(screen.queryByText("test-element")).not.toBeInTheDocument();
    expect(screen.queryByText("example.com")).not.toBeInTheDocument();
    expect(container.querySelector("[data-element-frame-content] p")).toBeNull();
  });

  // ── Article element ──────────────────────────────────────────────────────

  it("renders article element with title and body preview", () => {
    const b = element({
      element_kind: "article",
      title: "My Article",
      body: "This is a long article body text for testing.",
      author: "Author Name",
    });
    render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(screen.getByText("My Article")).toBeInTheDocument();
    expect(
      screen.getByText("This is a long article body text for testing."),
    ).toBeInTheDocument();
    expect(screen.getByText("Author Name")).toBeInTheDocument();
  });

  it("renders article media above the full text stack", () => {
    const b = element({
      element_kind: "article",
      title: "My Article",
      body: "This is a long article body text for testing.",
      author: "Author Name",
      first_image: "hero.jpg",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const media = container.querySelector("img");
    const title = screen.getByText("My Article");
    const preview = screen.getByText("This is a long article body text for testing.");
    const author = screen.getByText("Author Name");
    expect(media).toBeTruthy();
    expect(media!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(preview.compareDocumentPosition(author) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([1, 2, 3, 4])("rounds only the enclosing media surface for %i tiles in content elements", (count) => {
    for (const social of [false, true]) {
      const sources = Array.from({ length: count }, (_, index) => `photo-${index}.jpg`);
      const b = element({ element_kind: "article", body: sources.map(src => `![](${src})`).join("\n"),
        url: social ? "https://x.com/a/status/1" : null,
        media_urls: JSON.stringify(sources),
      });
      const { container, unmount } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
      const surface = container.querySelector('[data-element-graphic-surface]');
      // The slot's clip, half a pixel under the lines around it, rounds the
      // whole media at the line's middle; its tiles keep square seams.
      expect(surface?.querySelector(':scope > [data-element-media-clip]')).toHaveClass('absolute', '-inset-[0.5px]', 'overflow-hidden', 'rounded-[var(--element-frame-line-radius)]');
      expect(surface?.querySelectorAll('img')).toHaveLength(count);
      for (const tile of container.querySelectorAll('[data-element-media-tile]')) {
        expect(tile.className).not.toContain('rounded');
        expect(surface).toContainElement(tile as HTMLElement);
      }
      unmount();
    }
  });

  it.each([1, 2])("uses the same rounded outer surface for %i video posters", (count) => {
    const sources = Array.from({ length: count }, (_, index) => `clip-${index}.mp4`);
    const b = element({ element_kind: "article", url: "https://x.com/a/status/1",
      body: sources.map(src => `![](${src})`).join("\n"), media_urls: JSON.stringify(sources) });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(container.querySelector('[data-element-graphic-surface] > [data-element-media-clip]')).toHaveClass('absolute', '-inset-[0.5px]', 'overflow-hidden', 'rounded-[var(--element-frame-line-radius)]');
    for (const tile of container.querySelectorAll('[data-element-media-tile]')) expect(tile.className).not.toContain('rounded');
  });

  it("renders a single-image article from its derived tile", () => {
    const b = element({
      element_kind: "article",
      title: "Single Image Article",
      body: "![[hero.webp]]\n\nArticle body.",
      first_image: "hero.webp",
      media_urls: "[\"hero.webp\"]",
      media_dimensions: "{\"hero.webp\":[1200,800]}",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const img = container.querySelector("img");
    expect(img).toBeTruthy();
    expect(img!.getAttribute("src")).toContain("test-element.preview-1.jpg");
    expect(img!.getAttribute("src")).not.toContain(`${VAULT}/hero.webp`);
  });

  it("article element hides author when absent", () => {
    const b = element({
      element_kind: "article",
      title: "No Author Article",
      body: "Body text",
      author: null,
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(screen.getByText("No Author Article")).toBeInTheDocument();
    // The article element renders author in a separate <p> with specific class
    // When author is null, that <p> should not exist
    const paragraphs = container.querySelectorAll("p");
    // Should only have title and body, no author paragraph
    const authorP = Array.from(paragraphs).find(
      (p) => p.classList.contains("mt-2") && p.classList.contains("text-sm"),
    );
    expect(authorP).toBeUndefined();
  });

  it("renders article multi-image preview as a tiled gallery without a counter", () => {
    const b = element({
      element_kind: "article",
      title: "Gallery Article",
      body: "One",
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "test-element.jpg",
        width: 1,
        height: 1,
        tiles: [
          { source_path: "a.webp", preview_path: "a.jpg", width: 800, height: 600, is_video: false, is_video_poster: false },
          { source_path: "b.png", preview_path: "b.jpg", width: 600, height: 800, is_video: false, is_video_poster: false },
          { source_path: "c.heic", preview_path: "c.jpg", width: 900, height: 900, is_video: false, is_video_poster: false },
        ],
        overflow_count: 2,
      }),
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const images = Array.from(container.querySelectorAll("img"));
    expect(images).toHaveLength(3);
    expect(images[0]?.getAttribute("src")).toContain("/a.jpg");
    expect(images[1]?.getAttribute("src")).toContain("/b.jpg");
    expect(images[2]?.getAttribute("src")).toContain("/c.jpg");
    expect(screen.queryByText("+2")).not.toBeInTheDocument();
  });

  it("renders video gallery tiles from per-video posters, not one shared element thumbnail", () => {
    // Regression: each gallery video tile must show its OWN generated poster
    // (preview_path = <video-stem>.jpg). A video cannot be drawn into an <img>,
    // so without per-tile posters every tile falls back to the single
    // <slug>.jpg and repeats the same frame.
    const b = element({
      element_kind: "article",
      url: "https://www.instagram.com/p/X/",
      author: "@a",
      body: "![[clip (video 1).mp4]]\n![[clip (video 2).mp4]]",
      media_urls: "[\"clip (video 1).mp4\",\"clip (video 2).mp4\"]",
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "test-element.jpg",
        width: 1,
        height: 1,
        tiles: [
          { source_path: "clip (video 1).mp4", preview_path: "clip (video 1).jpg", width: 860, height: 720, is_video: true, is_video_poster: false },
          { source_path: "clip (video 2).mp4", preview_path: "clip (video 2).jpg", width: 860, height: 720, is_video: true, is_video_poster: false },
        ],
        overflow_count: 0,
      }),
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const srcs = Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src") ?? "");
    expect(srcs.length).toBeGreaterThanOrEqual(2);
    // Distinct posters, not the same image repeated, and not the shared thumb.
    expect(srcs[0]).not.toEqual(srcs[1]);
    expect(srcs.some((s) => s.includes("video"))).toBe(true);
    expect(srcs.every((s) => !s.includes("test-element"))).toBe(true);
  });

  it("rejects legacy gallery tiles that have no derived preview path", () => {
    const b = element({
      element_kind: "article",
      url: "https://www.instagram.com/p/Y/",
      author: "@a",
      body: "![[a (video 1).mp4]]\n![[b (video 2).mp4]]",
      media_urls: "[\"a (video 1).mp4\",\"b (video 2).mp4\"]",
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "test-element.jpg",
        width: 1,
        height: 1,
        tiles: [
          { source_path: "a (video 1).mp4", preview_path: null, width: 800, height: 600, is_video: true, is_video_poster: false },
          { source_path: "b (video 2).mp4", preview_path: null, width: 800, height: 600, is_video: true, is_video_poster: false },
        ],
        overflow_count: 0,
      }),
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const srcs = Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src") ?? "");
    expect(srcs).toEqual([]);
  });

  it("renders backfilled article galleries from unique derived tiles", () => {
    const b = element({
      element_kind: "article",
      title: "Legacy Gallery Article",
      body: "![](img0.webp)\n![](img1.webp)",
      first_image: "img0.webp",
      media_urls: "[\"img0.webp\",\"img1.webp\"]",
      media_dimensions: "{\"img0.webp\":[1960,1307],\"img1.webp\":[1960,1307]}",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const images = Array.from(container.querySelectorAll("img"));
    expect(images).toHaveLength(2);
    expect(images[0]?.getAttribute("src")).toContain("/test-element.preview-1.jpg");
    expect(images[1]?.getAttribute("src")).toContain("/test-element.preview-2.jpg");
  });

  it("renders social galleries from distinct derived tiles", () => {
    const b = element({
      element_kind: "article",
      url: "https://x.com/a/status/1",
      author: "@artist",
      body: "![](img0.jpg)\n![](img1.jpg)\n![](img2.jpg)\n![](img3.jpg)",
      media_urls: "[\"img0.jpg\",\"img1.jpg\",\"img2.jpg\",\"img3.jpg\"]",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const images = Array.from(container.querySelectorAll("img"));
    expect(images).toHaveLength(4);
    expect(images[0]?.getAttribute("src")).toContain("/test-element.preview-1.jpg");
    expect(images[1]?.getAttribute("src")).toContain("/test-element.preview-2.jpg");
    expect(images[2]?.getAttribute("src")).toContain("/test-element.preview-3.jpg");
    expect(images[3]?.getAttribute("src")).toContain("/test-element.preview-4.jpg");
  });

  // SPEC_THUMBNAILS.md, «Адрес картинки»: WebKit loads an image address once
  // per page and gives every later image with that address the bytes it
  // loaded first, whatever the response says. The tiles of an element are
  // rewritten in place, so after `thumb:updated` every tile of the element
  // takes a new address, also when the element was not in the loaded feed when
  // the event came (09.11.2026: two of four tiles kept the old pictures).
  it("gives every tile of an element a new address once its pictures were rebuilt", () => {
    const b = element({
      element_kind: "article",
      url: "https://x.com/a/status/1",
      author: "@artist",
      body: "![](img0.jpg)\n![](img1.jpg)\n![](img2.jpg)\n![](img3.jpg)",
      media_urls: "[\"img0.jpg\",\"img1.jpg\",\"img2.jpg\",\"img3.jpg\"]",
    });
    const tileSources = (container: HTMLElement) =>
      Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src") ?? "");
    const { container, unmount } = render(<FeedElement element={b} vaultPath={VAULT} thumbsRootPath="/thumbs" onClick={vi.fn()} />);
    const before = tileSources(container);
    expect(before).toHaveLength(4);
    unmount();

    fireEvent(window, new CustomEvent("thumb:updated", {
      detail: { payload: { slug: "test-element", is_text: false } },
    }));

    const again = render(<FeedElement element={b} vaultPath={VAULT} thumbsRootPath="/thumbs" onClick={vi.fn()} />);
    const after = tileSources(again.container);
    expect(after).toHaveLength(4);
    after.forEach((source, index) => {
      expect(source).toContain(`/test-element.preview-${index + 1}.jpg`);
      expect(source).not.toBe(before[index]);
    });
  });

  it("does not add a phantom top gap before social media when top content is absent", () => {
    const b = element({
      element_kind: "article",
      url: "https://instagram.com/p/1",
      author: "@sorochii_",
      body: "![](photo-a.jpg)\n![](photo-b.jpg)",
      media_urls: "[\"photo-a.jpg\",\"photo-b.jpg\"]",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const image = container.querySelector("img");
    const mediaWrapper = image?.parentElement?.parentElement ?? null;
    expect(mediaWrapper).toBeTruthy();
    expect(mediaWrapper?.className).not.toContain("mt-3");
    expect(screen.getByText("@sorochii_")).toBeInTheDocument();
  });

  it("renders social media above text and byline", () => {
    const b = element({
      element_kind: "article",
      url: "https://x.com/a/status/1",
      author: "@artist",
      body: "Social preview body text\n![](img0.jpg)",
      media_urls: "[\"img0.jpg\"]",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const media = container.querySelector("img");
    const preview = screen.getByText("Social preview body text");
    const author = screen.getByText("@artist");
    expect(media).toBeTruthy();
    expect(media!.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(preview.compareDocumentPosition(author) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders social single-image elements from the manifest-derived path", () => {
    const b = element({
      element_kind: "article",
      slug: "tweet-element",
      url: "https://x.com/a/status/1",
      author: "@artist",
      body: "Preview text",
      preview_manifest: JSON.stringify({
        kind: "image",
        primary_preview_path: "tweet-element.jpg",
        width: 1200,
        height: 628,
        tiles: [
          {
            source_path: "tweet-photo.jpg",
            preview_path: "tweet-photo.jpg",
            width: 1200,
            height: 628,
            is_video: false,
            is_video_poster: false,
          },
        ],
        overflow_count: 0,
      }),
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const img = container.querySelector("img");
    expect(img).toBeTruthy();
    expect(img).toHaveAttribute("draggable", "false");
    expect(img).toHaveAttribute(
      "src",
      expect.stringContaining(`${VAULT}/.mine/cache/thumbs/tweet-photo.jpg`),
    );
  });

  it("renders social preview text with the same article line-height contract", () => {
    const b = element({
      element_kind: "article",
      url: "https://x.com/a/status/1",
      body: "Social preview body text",
    });
    render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(screen.getByText("Social preview body text")).toHaveStyle({
      lineHeight: "20px",
    });
  });

  // ── Video element ────────────────────────────────────────────────────────

  it("renders video element with autoplay video in feed", () => {
    const b = element({
      element_kind: "media",
      title: "Demo Video",
      media_file: "demo.mp4",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "test-element.jpg",
        width: 1280,
        height: 720,
        tiles: [
          { src: "demo.mp4", width: 1280, height: 720, is_video: true, is_video_poster: true },
        ],
        overflow_count: 0,
      }),
      collections: [],
      feed_playback: JSON.stringify({
        kind: "single_video",
        source_path: "demo.mp4",
        poster_preview_path: "test-element.jpg",
        width: 1280,
        height: 720,
        container: "mp4",
        profile: "standard",
      }),
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(container.querySelector("video")).toBeInTheDocument();
    expect(container.querySelector("svg path[d]")).toBeNull();
  });

  it("draws a square video square, not in a 16:9 slot (30.09.2026)", () => {
    const b = element({
      element_kind: "media",
      media_file: "square.mp4",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "test-element.jpg",
        width: 1080,
        height: 1080,
        preview_width: 640,
        preview_height: 640,
        tiles: [{
          source_path: "square.mp4", preview_path: "test-element.preview-1.jpg",
          width: 1080, height: 1080, preview_width: 640, preview_height: 640,
          is_video: true, is_video_poster: true,
        }],
        overflow_count: 0,
      }),
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const surface = container.querySelector<HTMLElement>("[data-element-graphic-surface]")!;
    // jsdom drops a unitless aspect-ratio; the ratio itself is pinned in
    // elementLayout.test.ts, and the grid reads the same descriptor.
    expect(surface).not.toHaveClass("aspect-video");
    expect(surface).not.toHaveAttribute("data-element-preview-geometry");
  });

  it("keeps a video without a poster in the marked provisional envelope", () => {
    const b = element({ element_kind: "media", media_file: "fresh.mp4" });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    const surface = container.querySelector<HTMLElement>("[data-element-graphic-surface]")!;
    expect(surface).toHaveAttribute("data-element-preview-geometry", "pending");
  });

  it("marks a video element whose file is still in iCloud (SPEC_CLOUD_STORAGE.md, Х6)", () => {
    vi.useFakeTimers();
    try {
      const b = element({
        element_kind: "media",
        title: "Cloud Video",
        media_file: "cloud.mp4",
        content_in_cloud: true,
        preview_manifest: JSON.stringify({
          kind: "video_poster",
          primary_preview_path: "test-element.jpg",
          width: 1280,
          height: 720,
          tiles: [
            { src: "cloud.mp4", width: 1280, height: 720, is_video: true, is_video_poster: true },
          ],
          overflow_count: 0,
        }),
      });
      const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
      expect(container.querySelector("[data-element-cloud-badge]")).toBeNull();
      act(() => { vi.advanceTimersByTime(CLOUD_BADGE_DELAY_MS); });
      expect(container.querySelector("[data-element-cloud-badge]")).toHaveAttribute("title", CLOUD_STATE_LABEL);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders poster-only video elements from preview metadata with play affordance", () => {
    const b = element({
      element_kind: "media",
      title: "YouTube Video",
      media_file: "poster.jpg",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "test-element.jpg",
        width: 1280,
        height: 720,
        tiles: [
          { source_path: "poster.jpg", preview_path: "test-element.jpg", width: 1280, height: 720, is_video: false, is_video_poster: true },
        ],
        overflow_count: 0,
      }),
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector("img")).toBeInTheDocument();
    expect(container.querySelector("svg path[d]")).toBeInTheDocument();
  });

  it("keeps dedicated video elements poster-only when feed_playback is absent", () => {
    const b = element({
      element_kind: "media",
      title: "Poster Only Video",
      media_file: "demo.mp4",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "test-element.jpg",
        width: 1280,
        height: 720,
        tiles: [
          { src: "demo.mp4", width: 1280, height: 720, is_video: true, is_video_poster: true },
        ],
        overflow_count: 0,
      }),
      collections: [],
      feed_playback: null,
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector("img")).toBeInTheDocument();
    expect(container.querySelector("svg path[d]")).toBeInTheDocument();
  });

  it("uses the playback poster contract for dedicated video poster-only branches", () => {
    const b = element({
      element_kind: "media",
      title: "Poster Contract Video",
      media_file: "demo.mp4",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "video-poster.jpg",
        width: 1280,
        height: 720,
        tiles: [
          { src: "demo.mp4", preview_path: "clip-frame.jpg", width: 1280, height: 720, is_video: true, is_video_poster: true },
        ],
        overflow_count: 0,
      }),
      collections: [],
      feed_playback: JSON.stringify({
        kind: "single_video",
        source_path: "demo.mp4",
        poster_preview_path: "video-poster.jpg",
        width: 1280,
        height: 720,
        container: "mp4",
        profile: "standard",
      }),
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} allowPlayback={false} onClick={vi.fn()} />,
    );
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector("img")).toHaveAttribute(
      "src",
      expect.stringContaining("/video-poster.jpg"),
    );
  });

  it("does not fall back from a missing video preview to an unverified element thumb", () => {
    const b = element({
      element_kind: "media",
      title: "Poster Fallback Video",
      media_file: "demo.mp4",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "missing-video-poster.jpg",
        width: 1280,
        height: 720,
        tiles: [
          { src: "demo.mp4", preview_path: "missing-clip-frame.jpg", width: 1280, height: 720, is_video: true, is_video_poster: true },
        ],
        overflow_count: 0,
      }),
      collections: [],
      feed_playback: null,
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    const img = container.querySelector("img");
    expect(img).toBeInTheDocument();
    fireEvent.error(img!);
    expect(img).not.toHaveAttribute("src", expect.stringContaining("test-element.jpg"));
  });

  it("renders article single-video preview as autoplay video in feed", () => {
    const b = element({
      element_kind: "article",
      title: "Video Article",
      body: "Body text",
      preview_manifest: JSON.stringify({
        kind: "video_poster",
        primary_preview_path: "test-element.jpg",
        width: 1280,
        height: 720,
        tiles: [
          { src: "clip.mp4", preview_path: "test-element.preview-1.jpg", width: 1280, height: 720, is_video: true, is_video_poster: true },
        ],
        overflow_count: 0,
      }),
      collections: [],
      feed_playback: JSON.stringify({
        kind: "single_video",
        source_path: "clip.mp4",
        poster_preview_path: "test-element.jpg",
        width: 1280,
        height: 720,
        container: "mp4",
        profile: "standard",
      }),
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(container.querySelector("video")).toBeInTheDocument();
    expect(screen.getByText("Video Article")).toBeInTheDocument();
    expect(container.querySelector("svg path[d]")).toBeNull();
  });

  it("renders gallery tiles preview-only: video tile uses its own poster, image tile its source", () => {
    const b = element({
      element_kind: "article",
      title: "Mixed Gallery",
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "test-element.jpg",
        width: 1,
        height: 1,
        tiles: [
          { source_path: "clip.mp4", preview_path: "clip.jpg", width: 1280, height: 720, is_video: true, is_video_poster: true },
          { source_path: "still.jpg", preview_path: "still.jpg", width: 1280, height: 720, is_video: false, is_video_poster: false },
        ],
        overflow_count: 0,
      }),
    });
    const { container } = render(
      <FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(container.querySelector("video")).toBeNull();
    const images = Array.from(container.querySelectorAll("img"));
    expect(images).toHaveLength(2);
    // Video tile shows its own generated poster, not the shared element thumbnail.
    expect(images[0]?.getAttribute("src")).toContain("clip.jpg");
    expect(images[0]?.getAttribute("src")).not.toContain("test-element");
    // Image tile renders its real source directly.
    expect(images[1]?.getAttribute("src")).toContain("/still.jpg");
  });

  // ── File element ─────────────────────────────────────────────────────────

  it.each([
    ["with a file", { title: "Document", media_file: "document.pdf" }],
    ["without one", { title: "Unknown", url: null, media_file: null }],
  ])("puts nothing in place of a file element %s and no preview: no badge, no name (Е8)", (_case, overrides) => {
    const b = element({ element_kind: "media", ...overrides });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    for (const word of ["Document", "Unknown", "PDF", "FILE", "document.pdf"]) {
      expect(screen.queryByText(word)).not.toBeInTheDocument();
    }
    expect(container.querySelector("[data-element-frame-content] p")).toBeNull();
    expect(container.querySelector("[data-element-graphic-surface]")).toBeNull();
  });

  it("renders media by element_kind and image metadata when legacy type is article", () => {
    const b = element({
      element_kind: "media",
      title: "Photo",
      media_file: "photo.jpg",
    });
    const { container } = render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(container.querySelector("img")!).toHaveAttribute(
      "src",
      expect.stringContaining("/.mine/cache/thumbs/test-element.jpg"),
    );
    expect(screen.queryByText("Photo")).not.toBeInTheDocument();
  });

  it("keeps singleton media embeds on the article renderer", () => {
    const b = element({
      element_kind: "article",
      title: "Embedded note",
      body: "![[photo.jpg]]",
      media_file: "photo.jpg",
    });
    render(<FeedElement element={b} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(screen.getByText("Embedded note")).toBeInTheDocument();
  });
});

// The damaged-cache state is named on the element, not folded into "not ready".
describe("unreadable preview artifact", () => {
  it("names the state when the flag rides the wire", () => {
    const { container } = render(
      <FeedElement
        element={element({
          element_kind: "media",
          media_file: "photo.jpg",
          title: null,
          url: null,
          preview_manifest: JSON.stringify({
            kind: "image",
            primary_preview_path: null,
            width: null,
            height: null,
            tiles: [],
            overflow_count: 0,
          }),
          preview_unreadable: true,
        })}
        vaultPath="/tmp/vault"
        thumbsRootPath="/tmp/thumbs"
        onClick={() => {}}
        tags={[]}
        onToggleTag={() => {}}
        onCreateAndAssign={() => {}}
        onRequestRename={() => {}}
        onRequestDelete={() => {}}
      />,
    );

    expect(container.querySelector("[data-element-preview-unreadable]")).toHaveTextContent(
      "Preview file can’t be read",
    );
  });

  it("stays silent for an ordinary not-yet-ready preview", () => {
    const { container } = render(
      <FeedElement
        element={element({
          element_kind: "media",
          media_file: "photo.jpg",
          title: null,
          url: null,
          preview_manifest: JSON.stringify({
            kind: "image",
            primary_preview_path: null,
            width: null,
            height: null,
            tiles: [],
            overflow_count: 0,
          }),
        })}
        vaultPath="/tmp/vault"
        thumbsRootPath="/tmp/thumbs"
        onClick={() => {}}
        tags={[]}
        onToggleTag={() => {}}
        onCreateAndAssign={() => {}}
        onRequestRename={() => {}}
        onRequestDelete={() => {}}
      />,
    );

    expect(container.querySelector("[data-element-preview-unreadable]")).toBeNull();
  });
});

describe("Element presentation in the feed (SPEC_FEED_DISPLAY.md, Д11 to Д13)", () => {
  const imageManifest = JSON.stringify({
    kind: "image",
    primary_preview_path: "test-element.jpg",
    width: 1280,
    height: 960,
    preview_width: 640,
    preview_height: 480,
    tiles: [{
      source_path: "photo.jpg", preview_path: "test-element.preview-1.jpg",
      width: 1280, height: 960, preview_width: 640, preview_height: 480,
      is_video: false, is_video_poster: false,
    }],
    overflow_count: 0,
  });
  const inFeed = (show: FeedShow, value: LightElement) =>
    render(
      <FeedShowContext.Provider value={show}>
        <FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} />
      </FeedShowContext.Provider>,
    );

  it("Elements frames a picture as a post element with its name", () => {
    const picture = element({
      element_kind: "media", title: null, url: null, media_file: "Media/Sunset.jpg",
      content_heading: "Sunset", fallback_label: "Sunset", preview_manifest: imageManifest,
    });
    const { container } = inFeed("elements", picture);
    expect(screen.getByText("Sunset")).toBeInTheDocument();
    expect(container.querySelector("[data-element-graphic-surface]")).not.toBeNull();
  });

  it("Elements names a picture only by a heading of its own, never by its file", () => {
    const picture = element({
      element_kind: "media", title: "Sunset title", url: null, media_file: "Media/Sunset.jpg",
      content_heading: null, fallback_label: "Sunset", preview_manifest: imageManifest,
    });
    inFeed("elements", picture);
    expect(screen.queryByText("Sunset")).not.toBeInTheDocument();
    expect(screen.queryByText("Sunset title")).not.toBeInTheDocument();
    expect(screen.queryByText("Media/Sunset.jpg")).not.toBeInTheDocument();
  });

  it("Elements shows a picture's text and author under its name (Д12, В5.3)", () => {
    const picture = element({
      element_kind: "media", title: null, url: null, media_file: "Media/Sunset.jpg",
      content_heading: "Sunset", fallback_label: "Sunset", author: "@someone",
      preview_text: "Evening over the bay", preview_manifest: imageManifest,
    });
    inFeed("elements", picture);
    expect(screen.getByText("Sunset")).toBeInTheDocument();
    expect(screen.getByText("Evening over the bay")).toBeInTheDocument();
    expect(screen.getByText("@someone")).toBeInTheDocument();
  });

  /// A link whose page picture came from a source of one shape, with a
  /// preview artifact of another shape, or not measured yet.
  const pageLink = (source: [number, number], artifact: [number, number] | null) => element({
    element_kind: "link", title: "A page", url: "https://example.com/page",
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: "page.jpg",
      width: source[0], height: source[1],
      preview_width: artifact?.[0] ?? null, preview_height: artifact?.[1] ?? null,
      tiles: [{ source_path: "https://example.com/og.jpg", preview_path: "page.preview-1.jpg",
        width: source[0], height: source[1],
        preview_width: artifact?.[0] ?? null, preview_height: artifact?.[1] ?? null,
        is_video: false, is_video_poster: false }],
      overflow_count: 0,
    }),
  });
  /// The surface Media paints for an element. jsdom drops a unitless aspect-ratio
  /// from the style it keeps, so it is read from the markup React writes.
  const mediaSurface = (value: LightElement) => {
    const markup = renderToStaticMarkup(
      <FeedShowContext.Provider value="media">
        <FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} />
      </FeedShowContext.Provider>,
    );
    const surface = new DOMParser().parseFromString(markup, "text/html")
      .querySelector("[data-element-graphic-surface]");
    const aspect = Number(/aspect-ratio:([0-9.]+)/.exec(surface?.getAttribute("style") ?? "")?.[1]);
    return { surface, aspect };
  };
  /// Height of a full-width surface of that aspect in a 320px column, inside
  /// the element's 1px border: what the browser paints for it.
  const paintedHeight = (aspect: number) => Math.round((320 - 2) / aspect) + 2;

  it("Media paints a link's tall page picture at the clamped shape it is laid out at (В5.2)", () => {
    const tallPage = pageLink([100, 1000], [100, 1000]);
    const { aspect } = mediaSurface(tallPage);
    expect(aspect).toBe(0.5);
    expect(computeElementHeight(tallPage, 320, null, "media")).toBe(paintedHeight(aspect));
  });

  it("Media paints a link's page picture at its artifact's shape, not its source's (В5.7)", () => {
    const link = pageLink([1200, 630], [600, 900]);
    const { surface, aspect } = mediaSurface(link);
    expect(aspect).toBeCloseTo(600 / 900);
    expect(surface?.getAttribute("data-element-preview-geometry")).toBeNull();
    expect(computeElementHeight(link, 320, null, "media")).toBe(paintedHeight(aspect));
  });

  it("Media paints an unmeasured page picture in the marked provisional envelope (В5.7)", () => {
    const link = pageLink([1200, 630], null);
    const { surface, aspect } = mediaSurface(link);
    expect(aspect).toBe(PROVISIONAL_MEDIA_ASPECT);
    expect(surface?.getAttribute("data-element-preview-geometry")).toBe("pending");
    expect(computeElementHeight(link, 320, null, "media")).toBe(paintedHeight(aspect));
  });

  it("shows a picture without words of its own as its media alone, its file name nowhere (Е8)", () => {
    const picture = element({
      element_kind: "media", title: null, url: null, media_file: "Media/Sunset.jpg",
      fallback_label: "Sunset", preview_manifest: imageManifest,
    });
    const { container } = inFeed("elements", picture);
    expect(screen.queryByText("Sunset")).not.toBeInTheDocument();
    expect(container.querySelector("[data-element-graphic-surface]")).not.toBeNull();
  });

  it("Media shows a post's picture alone: no title, no text, no author", () => {
    const post = element({
      element_kind: "article", title: "A post", url: null,
      body: "Some words\n\n![](photo.jpg)", media_urls: "[\"photo.jpg\"]",
      author: "@someone", preview_manifest: imageManifest,
    });
    const { container } = inFeed("media", post);
    expect(screen.queryByText("A post")).not.toBeInTheDocument();
    expect(screen.queryByText("@someone")).not.toBeInTheDocument();
    expect(container.querySelector("[data-element-graphic-surface]")).not.toBeNull();
  });
});

describe("Element geometry, author and name (SPEC_AUDIT_FIXES.md, Г4.5 to Г4.7)", () => {
  const COLUMN = 320;
  const ELEMENT_BORDER = 2;
  const AUTHOR_LINE = 16;
  /// The frame's inner width: a post's media runs across it, from the
  /// frame's top edge (SPEC_FEED_DISPLAY.md, Д20).
  const INNER_WIDTH = COLUMN - ELEMENT_BORDER;

  /// A single-picture post from X or Instagram whose preview artifact is a
  /// 100×1000 strip: ten times taller than wide, far past the element's 1:2.
  const tallPost = (url: string, author: string | null = null) => element({
    element_kind: "article", title: null, url,
    body: "![](tall.jpg)", media_urls: "[\"tall.jpg\"]", author,
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: "tall.jpg", width: 100, height: 1000,
      preview_width: 100, preview_height: 1000,
      tiles: [{ source_path: "tall.jpg", preview_path: "tall.preview-1.jpg",
        width: 100, height: 1000, preview_width: 100, preview_height: 1000,
        is_video: false, is_video_poster: false }],
      overflow_count: 0,
    }),
  });

  /// The element as the feed renders it in a presentation. jsdom drops a unitless
  /// aspect-ratio from the style it keeps, so the element is read from the markup
  /// React writes.
  const renderedMarkup = (show: FeedShow, value: LightElement) => new DOMParser().parseFromString(
    renderToStaticMarkup(
      <FeedShowContext.Provider value={show}>
        <FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} />
      </FeedShowContext.Provider>,
    ),
    "text/html",
  );
  const paintedAspect = (doc: Document) => Number(
    /aspect-ratio:([0-9.]+)/.exec(
      doc.querySelector("[data-element-graphic-surface]")?.getAttribute("style") ?? "",
    )?.[1],
  );

  it.each([
    ["X", "https://x.com/someone/status/1"],
    ["Instagram", "https://instagram.com/p/1"],
  ])("paints a tall single %s picture at 1:2 and reserves the height it paints (Г4.5)", (_network, url) => {
    const post = tallPost(url);
    for (const show of ["elements", "elements", "media"] as const) {
      const aspect = paintedAspect(renderedMarkup(show, post));
      expect(aspect).toBe(0.5);
      // With no text under it, the picture across the frame's inner width is
      // the whole element inside its border, in every presentation.
      expect(computeElementHeight(post, COLUMN, null, show))
        .toBe(Math.round(INNER_WIDTH / aspect) + ELEMENT_BORDER);
    }
  });

  // Д1.2: the element's whole preview is built from `thumbnail`, here a 16:9
  // video poster the helper kept for a video too large to save, while the element
  // paints the body's own picture, an 800×1200 tile.
  it.each([
    ["X", "https://x.com/someone/status/1"],
    ["Instagram", "https://instagram.com/p/1"],
  ])("shapes a single %s picture by the tile it paints, not by the poster in its preview (Д1.2)", (_network, url) => {
    const post = element({
      element_kind: "article", title: null, url,
      thumbnail: "Media/post-poster.jpg",
      body: "![](Media/post-1.jpg)", media_urls: "[\"Media/post-1.jpg\"]",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "post.jpg", width: 1600, height: 900,
        preview_width: 1600, preview_height: 900,
        tiles: [{ source_path: "Media/post-1.jpg", preview_path: "post.preview-1.jpg",
          width: 800, height: 1200, preview_width: 800, preview_height: 1200,
          is_video: false, is_video_poster: false }],
        overflow_count: 0,
      }),
    });
    const tileAspect = clampElementAspect(800 / 1200);
    for (const show of ["elements", "elements", "media"] as const) {
      const doc = renderedMarkup(show, post);
      // The tile is what the surface paints, and its shape is the surface's.
      expect(doc.querySelector("[data-element-graphic-surface] img")?.getAttribute("src"))
        .toContain("post.preview-1.jpg");
      const aspect = paintedAspect(doc);
      expect(aspect).toBeCloseTo(tileAspect, 4);
      // The picture across the frame's inner width is the whole element.
      expect(computeElementHeight(post, COLUMN, null, show))
        .toBe(Math.round(INNER_WIDTH / aspect) + ELEMENT_BORDER);
    }
  });

  /// A post or an article with one media whose whole preview, `post.jpg`, is
  /// built from `thumbnail` at 1600×900, and whose one tile, from the body, is
  /// 800×1200.
  const oneMediaElement = (url: string, media: "picture" | "video") => element({
    element_kind: "article", title: null, url,
    thumbnail: "Media/page-picture.jpg",
    body: media === "picture" ? "![](Media/body-1.jpg)" : "![](Media/body-1.mp4)",
    media_urls: media === "picture" ? "[\"Media/body-1.jpg\"]" : "[\"Media/body-1.mp4\"]",
    collections: [],
    feed_playback: null,
    preview_manifest: JSON.stringify({
      kind: media === "picture" ? "image" : "video_poster",
      primary_preview_path: "post.jpg", width: 1600, height: 900,
      preview_width: 1600, preview_height: 900,
      tiles: [{ source_path: media === "picture" ? "Media/body-1.jpg" : "Media/body-1.mp4",
        preview_path: "post.preview-1.jpg",
        width: 800, height: 1200, preview_width: 800, preview_height: 1200,
        is_video: media === "video", is_video_poster: media === "video" }],
      overflow_count: 0,
    }),
  });
  /// Height of an element that paints one media at `aspect` and no text: the
  /// media across the frame's inner width is the whole element inside its
  /// border, in every presentation.
  const oneMediaHeight = (aspect: number) => Math.round(INNER_WIDTH / aspect) + ELEMENT_BORDER;

  it.each([
    ["an article", "https://example.com/piece"],
    ["an X post", "https://x.com/someone/status/1"],
  ])("shapes %s's one picture by the tile it paints, not by its page picture (Д1.6)", (_element, url) => {
    const element = oneMediaElement(url, "picture");
    for (const show of ["elements", "elements", "media"] as const) {
      const doc = renderedMarkup(show, element);
      expect(doc.querySelector("[data-element-graphic-surface] img")?.getAttribute("src"))
        .toContain("post.preview-1.jpg");
      const aspect = paintedAspect(doc);
      expect(aspect).toBeCloseTo(clampElementAspect(800 / 1200), 4);
      expect(computeElementHeight(element, COLUMN, null, show)).toBe(oneMediaHeight(aspect));
    }
  });

  it.each([
    ["an article", "https://example.com/piece"],
    ["an X post", "https://x.com/someone/status/1"],
  ])("shapes %s's one video by the poster it paints, the whole preview (Д1.6)", (_element, url) => {
    const element = oneMediaElement(url, "video");
    for (const show of ["elements", "elements", "media"] as const) {
      const doc = renderedMarkup(show, element);
      const poster = doc.querySelector("[data-element-graphic-surface] img")?.getAttribute("src") ?? "";
      expect(poster).toContain("post.jpg");
      expect(poster).not.toContain("preview-1");
      const aspect = paintedAspect(doc);
      expect(aspect).toBeCloseTo(clampElementAspect(1600 / 900), 4);
      expect(computeElementHeight(element, COLUMN, null, show)).toBe(oneMediaHeight(aspect));
    }
  });

  const longAuthor = "An author whose name runs on far past the width of any column in the feed, and then some more";
  /// The author line an element paints, found by its text.
  const authorLine = (value: LightElement, text: string) => {
    render(
      <FeedShowContext.Provider value="elements">
        <FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} />
      </FeedShowContext.Provider>,
    );
    return screen.getByText(text);
  };

  it("keeps a long post author on one truncated line inside the height it reserves (Г4.6)", () => {
    const post = tallPost("https://x.com/someone/status/1", longAuthor);
    const author = authorLine(post, longAuthor);
    // One line of 16px that ends in an ellipsis, never a second line.
    expect(author).toHaveClass("truncate");
    expect(author).toHaveStyle({ lineHeight: "16px" });
    // The picture, then the author's one line 14px from it and from the
    // bottom edge, letter to letter (Д25).
    expect(computeElementHeight(post, COLUMN, null, "elements")).toBe(
      ELEMENT_BORDER + Math.round(INNER_WIDTH / 0.5)
        + edgeTextTop("author") + AUTHOR_LINE + edgeTextBottom("author"),
    );
  });

  it("keeps a long article author on one truncated line inside the height it reserves (Г4.6)", () => {
    // The tall picture puts the element above the hover-action minimum, so the
    // author's share of the height is visible in the total.
    const article = { ...tallPost("https://example.com/piece", longAuthor), title: "A piece" };
    const author = authorLine(article, longAuthor);
    expect(author).toHaveClass("truncate");
    expect(author).toHaveStyle({ lineHeight: "16px" });
    // The author adds exactly one line and its gap under the title, however
    // long it is; the gap to the bottom edge reads the same under either.
    const withoutAuthor = computeElementHeight({ ...article, author: null }, COLUMN, null, "elements");
    expect(edgeTextBottom("author")).toBe(edgeTextBottom("title"));
    expect(computeElementHeight(article, COLUMN, null, "elements"))
      .toBe(withoutAuthor + elementTextGap("title", "author") + AUTHOR_LINE);
  });

  it("names a Media element after its element, not only its actions (Г4.7)", () => {
    const post = element({
      element_kind: "article", title: "Harbour at dusk", url: null,
      body: "Some words\n\n![](photo.jpg)", media_urls: "[\"photo.jpg\"]",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "test-element.jpg", width: 1280, height: 960,
        preview_width: 640, preview_height: 480,
        tiles: [{ source_path: "photo.jpg", preview_path: "test-element.preview-1.jpg",
          width: 1280, height: 960, preview_width: 640, preview_height: 480,
          is_video: false, is_video_poster: false }],
        overflow_count: 0,
      }),
    });
    render(
      <FeedShowContext.Provider value="media">
        <FeedElement element={post} vaultPath={VAULT} onClick={vi.fn()} />
      </FeedShowContext.Provider>,
    );
    expect(screen.queryByText("Harbour at dusk")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Harbour at dusk" }))
      .toHaveAttribute("data-feed-element-frame");
  });

  it("names a video element after its element, its media decorative (Г4.7)", () => {
    const video = element({
      element_kind: "media", title: null, url: null, media_file: "Media/Clip.mp4",
      fallback_label: "Clip", preview_manifest: JSON.stringify({
        kind: "video_poster", primary_preview_path: "clip.jpg", width: null, height: null,
        preview_width: 640, preview_height: 360,
        tiles: [{ source_path: "Media/Clip.mp4", preview_path: "clip.jpg", width: null, height: null,
          preview_width: 640, preview_height: 360, is_video: true, is_video_poster: true }],
        overflow_count: 0,
      }),
    });
    render(
      <FeedShowContext.Provider value="elements">
        <FeedElement element={video} vaultPath={VAULT} onClick={vi.fn()} />
      </FeedShowContext.Provider>,
    );
    expect(screen.getByRole("button", { name: "Clip" })).toHaveAttribute("data-feed-element-frame");
  });
});

// ─── Painted geometry ───────────────────────────────────────────────────────
//
// jsdom lays nothing out, so the tests below lay an element's markup out the way
// the browser lays out the element body's normal flow, from the classes and styles
// React writes: the frame's 1px border, Tailwind padding and top margins,
// surfaces as tall as their aspect-ratio makes them across the width they get,
// and text lines at their line height. By default every paragraph is one line:
// the fixtures' text fits on one line at the test column, and the word widths
// handed to `computeElementHeight` say the same. Given a `TextMeasure`, the
// painter breaks a paragraph's words into lines at the width its box gets, as
// the browser does, so a test can prove the height wraps text at that width.

/// How the painter sets text: the width of every word and of the space
/// between two words.
interface TextMeasure {
  wordWidth: (word: string) => number;
  spaceWidth: number;
}

/// Lines a paragraph takes at `width`: words fill a line while they fit, and
/// `truncate` or `line-clamp-N` caps the count. Without a measure, one line.
function paragraphLines(node: Element, width: number, measure: TextMeasure | undefined): number {
  const words = (node.textContent ?? "").split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return 0;
  let lines = 1;
  if (measure) {
    let lineWidth = measure.wordWidth(words[0]!);
    for (const word of words.slice(1)) {
      const next = lineWidth + measure.spaceWidth + measure.wordWidth(word);
      if (next <= width) {
        lineWidth = next;
      } else {
        lines += 1;
        lineWidth = measure.wordWidth(word);
      }
    }
  }
  if (node.classList.contains("truncate")) return 1;
  for (const name of Array.from(node.classList)) {
    const clamp = /^line-clamp-(\d+)$/.exec(name);
    if (clamp) return Math.min(lines, Number(clamp[1]));
  }
  return lines;
}

interface PaintedBox {
  node: Element;
  top: number;
  left: number;
  width: number;
  height: number;
}

/// Tailwind's spacing unit: `p-4` is 16px, `mt-1.5` is 6px.
const SPACING_UNIT_PX = 4;
/// The frame's `border`, 1px on every side.
const FRAME_BORDER_PX = 1;

function spacingPx(node: Element, utility: string): number {
  const prefix = `${utility}-`;
  for (const name of Array.from(node.classList)) {
    if (!name.startsWith(prefix)) continue;
    const value = Number(name.slice(prefix.length));
    if (Number.isFinite(value)) return value * SPACING_UNIT_PX;
  }
  return 0;
}

/// A length the element sets inline, in px, or null: the text stack's gaps come
/// from the typography module as numbers, not as utility classes.
function stylePx(node: Element, property: string): number | null {
  const match = new RegExp(`(?:^|;)\\s*${property}:\\s*([0-9.]+)px`).exec(node.getAttribute("style") ?? "");
  return match ? Number(match[1]) : null;
}

function marginTopPx(node: Element): number {
  return stylePx(node, "margin-top") ?? spacingPx(node, "mt");
}

function paddingPx(node: Element) {
  const all = spacingPx(node, "p");
  const x = stylePx(node, "padding-inline") ?? (spacingPx(node, "px") || all);
  const y = spacingPx(node, "py") || all;
  return {
    top: stylePx(node, "padding-top") ?? (spacingPx(node, "pt") || y),
    bottom: stylePx(node, "padding-bottom") ?? (spacingPx(node, "pb") || y),
    left: spacingPx(node, "pl") || x,
    right: spacingPx(node, "pr") || x,
  };
}

function aspectRatioOf(node: Element): number | null {
  if (node.classList.contains("aspect-video")) return 16 / 9;
  const match = /aspect-ratio:\s*([0-9.]+)/.exec(node.getAttribute("style") ?? "");
  return match ? Number(match[1]) : null;
}

function lineHeightPx(node: Element): number {
  const match = /line-height:\s*([0-9.]+)px/.exec(node.getAttribute("style") ?? "");
  if (!match) throw new Error(`Text without a line height: ${node.outerHTML}`);
  return Number(match[1]);
}

function layOutBox(
  node: Element,
  top: number,
  left: number,
  width: number,
  boxes: PaintedBox[],
  measure?: TextMeasure,
): number {
  const padding = paddingPx(node);
  const aspectRatio = aspectRatioOf(node);
  let height: number;
  if (aspectRatio !== null) {
    // The layout reserves whole pixels, as `computeElementHeight` does.
    height = Math.round(width / aspectRatio);
  } else if (node.tagName === "P") {
    const lines = paragraphLines(node, width - padding.left - padding.right, measure);
    height = padding.top + lines * lineHeightPx(node) + padding.bottom;
  } else {
    let cursor = padding.top;
    for (const child of Array.from(node.children)) {
      // Badges and overlays sit over the flow, not in it.
      if (child.classList.contains("absolute")) continue;
      cursor += marginTopPx(child);
      cursor += layOutBox(
        child,
        top + cursor,
        left + padding.left,
        width - padding.left - padding.right,
        boxes,
        measure,
      );
    }
    height = cursor + padding.bottom;
  }
  boxes.push({ node, top, left, width, height });
  return height;
}

/// A feed element in a presentation, laid out at a column, which the element reads
/// as the feed hands it (У14). With `measure`, its paragraphs wrap at the
/// width they get.
function paintElement(
  value: LightElement,
  show: FeedShow,
  column: number,
  measure?: TextMeasure,
  parts: FeedTextParts = WITHOUT_NAME,
) {
  const markup = renderToStaticMarkup(
    <FeedShowContext.Provider value={show}>
      <FeedTextPartsContext.Provider value={parts}>
        <ElementColumnWidthContext.Provider value={column}>
          <FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} />
        </ElementColumnWidthContext.Provider>
      </FeedTextPartsContext.Provider>
    </FeedShowContext.Provider>,
  );
  const frame = new DOMParser().parseFromString(markup, "text/html")
    .querySelector("[data-feed-element-frame]");
  if (!frame) throw new Error("The element painted no frame");
  // What the frame holds lies in its content box, one line width in from
  // every edge: half a pixel to the clip, half a pixel more to the content.
  const content = frame.querySelector(":scope > [data-element-frame-clip] > [data-element-frame-content]");
  if (!content) throw new Error("The frame painted no content box");
  const boxes: PaintedBox[] = [];
  let contentHeight = 0;
  for (const child of Array.from(content.children)) {
    if (child.classList.contains("absolute")) continue;
    contentHeight += layOutBox(
      child,
      FRAME_BORDER_PX + contentHeight,
      FRAME_BORDER_PX,
      column - FRAME_BORDER_PX * 2,
      boxes,
      measure,
    );
  }
  const height = Math.max(ELEMENT_HOVER_ACTION_MIN_HEIGHT, contentHeight + FRAME_BORDER_PX * 2);
  const boxOf = (node: Element | null) => boxes.find((box) => box.node === node);
  const surface = boxOf(frame.querySelector("[data-element-graphic-surface]"));
  const text = boxes
    .filter((box) => box.node.tagName === "P" && box.height > 0)
    .sort((a, b) => a.top - b.top);
  return { frame, height, surface, text };
}

describe("Media edge to edge (SPEC_FEED_DISPLAY.md, Д20 to Д25)", () => {
  const COLUMN = 320;
  const INNER = COLUMN - FRAME_BORDER_PX * 2;
  /// The text's inset at the frame's sides, and the gap every vertical seam
  /// of the text reads as, letter to letter (Д25).
  const EDGE_PADDING = EDGE_TEXT_SIDE_PX;
  const EDGE_VISUAL_GAP = EDGE_VISUAL_GAP_PX;
  /// Every fixture's title and text fit on one line at this column.
  const ONE_LINE: WordWidths = {
    ...NAME_NOT_MEASURED,
    title: [60],
    preview: [60],
    titleSpace: 4,
    previewSpace: 4,
    titleNoSpaceBefore: [false],
    previewNoSpaceBefore: [false],
  };
  /// The air a 12px line keeps above and below its letters inside its box.
  const air = (box: PaintedBox) => (lineHeightPx(box.node) - 12) / 2;

  const imageManifest = (width: number, height: number) => JSON.stringify({
    kind: "image", primary_preview_path: "test-element.jpg", width, height,
    preview_width: width, preview_height: height,
    tiles: [{ source_path: "photo.jpg", preview_path: "test-element.preview-1.jpg",
      width, height, preview_width: width, preview_height: height,
      is_video: false, is_video_poster: false }],
    overflow_count: 0,
  });
  const galleryManifest = (count: number) => JSON.stringify({
    kind: "composite", primary_preview_path: "test-element.jpg", width: 1, height: 1,
    preview_width: 640, preview_height: 640,
    tiles: Array.from({ length: count }, (_unused, index) => ({
      source_path: `photo-${index + 1}.jpg`, preview_path: `test-element.preview-${index + 1}.jpg`,
      width: 640, height: 480, preview_width: 640, preview_height: 480,
      is_video: false, is_video_poster: false,
    })),
    overflow_count: 0,
  });
  const videoManifest = JSON.stringify({
    kind: "video_poster", primary_preview_path: "clip.jpg", width: null, height: null,
    preview_width: 640, preview_height: 360,
    tiles: [{ source_path: "Media/Clip.mp4", preview_path: "clip.jpg", width: null, height: null,
      preview_width: 640, preview_height: 360, is_video: true, is_video_poster: true }],
    overflow_count: 0,
  });

  const article = (manifest: string) => element({
    element_kind: "article", title: "A piece", url: null,
    body: "Short words\n\n![](photo.jpg)", media_urls: "[\"photo.jpg\"]",
    preview_text: "Short words", author: "Ann", preview_manifest: manifest,
  });
  const xPost = (manifest: string) => element({
    element_kind: "article", title: null,
    url: "https://x.com/someone/status/1", body: "Hello there\n\n![](photo.jpg)",
    media_urls: "[\"photo.jpg\"]", preview_text: "Hello there", author: "@someone",
    preview_manifest: manifest,
  });
  /// A picture whose body opens with its own heading: the name `Elements` sets
  /// under it.
  const picture = () => element({
    element_kind: "media", title: null, url: null, media_file: "Media/Sunset.jpg",
    content_heading: "Sunset", fallback_label: "Sunset", preview_manifest: imageManifest(640, 480),
  });
  const video = () => element({
    element_kind: "media", title: null, url: null, media_file: "Media/Clip.mp4",
    fallback_label: "Clip", author: "@filmmaker", preview_manifest: videoManifest,
  });
  /// The same picture and video with no words of their own: media alone.
  const barePicture = () => ({ ...picture(), content_heading: null });
  const bareVideo = () => ({ ...video(), author: null });
  const pageLink = () => element({
    element_kind: "link", title: "A page", url: "https://example.com/page",
    preview_manifest: imageManifest(1200, 630),
  });

  const framedElements: Array<[string, () => LightElement, FeedShow]> = [
    ["an article with one picture", () => article(imageManifest(800, 600)), "elements"],
    ["an article with a gallery", () => article(galleryManifest(2)), "elements"],
    ["an X post with one picture", () => xPost(imageManifest(800, 1000)), "elements"],
    ["an X post with a two-tile gallery", () => xPost(galleryManifest(2)), "elements"],
    ["an X post with a four-tile gallery", () => xPost(galleryManifest(4)), "elements"],
    ["a picture with a heading of its own", picture, "elements"],
    ["a video with an author", video, "elements"],
  ];

  it.each(framedElements)("reserves exactly the height %s paints", (_element, make, show) => {
    expect(paintElement(make(), show, COLUMN).height)
      .toBe(computeElementHeight(make(), COLUMN, ONE_LINE, show));
  });

  it.each(framedElements)("runs the media of %s to the frame's top and sides (Д20)", (_element, make, show) => {
    const { surface } = paintElement(make(), show, COLUMN);
    // Right under the frame's top border, across its whole inner width.
    expect(surface).toMatchObject({ top: FRAME_BORDER_PX, left: FRAME_BORDER_PX, width: INNER });
    // The slot itself neither clips nor rounds: its clip reaches half a
    // pixel past it on every side, under the frame's line at the top and
    // sides and under the media's outline at the bottom, and rounds at the
    // line's middle, so the visible corners are the lines' inner ones, the
    // bottom a mirror of the top (06.10.2026).
    const classes = surface?.node.className.split(/\s+/) ?? [];
    expect(classes.some((name) => name.startsWith("rounded") || name === "overflow-hidden")).toBe(false);
    expect(surface?.node.querySelector(":scope > [data-element-media-clip]")?.className.split(/\s+/))
      .toEqual(expect.arrayContaining(["-inset-[0.5px]", "overflow-hidden", "rounded-[var(--element-frame-line-radius)]"]));
  });

  // The media's outline at its bottom edge (Д20, 06.10.2026): outside the
  // media, so at its sides it lies on the frame's own side lines; an overlay
  // that adds nothing to the element's height.
  const outlinesOf = (frame: Element) =>
    Array.from(frame.querySelectorAll("[data-element-media-outline]"));

  it.each([...framedElements, ["a link with its page picture", pageLink, "elements"] as [string, () => LightElement, FeedShow]])(
    "closes the media of %s with its outline, opening the text part under it, at no height",
    (_element, make, show) => {
      const { frame, height } = paintElement(make(), show, COLUMN);
      const outlines = outlinesOf(frame);
      expect(outlines).toHaveLength(1);
      expect(outlines[0]?.getAttribute("data-element-media-outline")).toBe("under-text");
      expect(outlines[0]?.getAttribute("aria-hidden")).toBe("true");
      const textPart = outlines[0]?.parentElement;
      expect(textPart?.getAttribute("data-element-lift")).toBe("text");
      expect(textPart?.previousElementSibling?.hasAttribute("data-element-graphic-surface")).toBe(true);
      expect(height).toBe(computeElementHeight(make(), COLUMN, ONE_LINE, show));
    },
  );

  it.each<[string, () => LightElement, FeedShow]>([
    ["a post whose media ends the element", () => ({
      ...article(imageManifest(800, 600)), title: null, preview_text: null, author: null, body: "![](photo.jpg)",
    }), "elements"],
    ["a picture without words", barePicture, "elements"],
    ["a picture in Media", picture, "media"],
  ])("shows the outline of %s only on a lift, where the media rises over the row under it", (_element, make, show) => {
    const { frame } = paintElement(make(), show, COLUMN);
    const outlines = outlinesOf(frame);
    expect(outlines).toHaveLength(1);
    expect(outlines[0]?.getAttribute("data-element-media-outline")).toBe("on-lift");
    // In the media's clip, over the window it rises with.
    const clip = outlines[0]?.parentElement;
    expect(clip?.hasAttribute("data-element-media-clip")).toBe(true);
    expect(clip?.parentElement?.hasAttribute("data-element-graphic-surface")).toBe(true);
    expect(outlines[0]?.previousElementSibling?.getAttribute("data-element-lift")).toBe("window");
  });

  it.each(framedElements)("spaces the text of %s 14px from letter to letter under the media (Д25)", (_element, make, show) => {
    const painted = paintElement(make(), show, COLUMN);
    expect(painted.text.length).toBeGreaterThan(0);
    // Every line starts 8px inside the frame's border and spans the inner
    // width less 8px on each side.
    for (const line of painted.text) {
      expect(line.left).toBe(FRAME_BORDER_PX + EDGE_PADDING);
      expect(line.width).toBe(INNER - EDGE_PADDING * 2);
    }
    const first = painted.text[0]!;
    const last = painted.text[painted.text.length - 1]!;
    const surface = painted.surface!;
    // 14px from the media to the first letters, between every two groups,
    // and from the last letters to the frame's bottom border.
    expect(first.top + air(first) - (surface.top + surface.height)).toBe(EDGE_VISUAL_GAP);
    painted.text.slice(1).forEach((line, index) => {
      const above = painted.text[index]!;
      expect(line.top + air(line) - (above.top + above.height - air(above))).toBe(EDGE_VISUAL_GAP);
    });
    expect(painted.height - FRAME_BORDER_PX - (last.top + last.height - air(last))).toBe(EDGE_VISUAL_GAP);
    expect(painted.height).toBe(computeElementHeight(make(), COLUMN, ONE_LINE, show));
  });

  it("reserves an article with one picture at its painted 333px", () => {
    // Border 2 + media 318 × 3/4 (239) + 12 + title 16 + 8 + text 20 + 8
    // + author 16 + 12: every gap 14px from letter to letter (Д25).
    const post = article(imageManifest(800, 600));
    expect(computeElementHeight(post, COLUMN, ONE_LINE, "elements")).toBe(333);
    expect(paintElement(post, "elements", COLUMN).height).toBe(333);
  });

  it.each([
    ["a link with a picture and a domain", () => element({
      element_kind: "link",
      url: "https://example.com/page",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "link.jpg", width: 1600, height: 900,
        preview_width: 1600, preview_height: 900, tiles: [], overflow_count: 0,
      }),
    })],
    ["a post with a picture and an author only", () => element({
      element_kind: "article",
      title: null,
     
      body: "![](photo.jpg)",
      preview_text: null,
      author: "@someone",
      media_urls: "[\"photo.jpg\"]",
      preview_manifest: imageManifest(800, 600),
    })],
    ["a text post without a title", () => element({
      element_kind: "article",
      title: null,
     
      body: "Just a few words",
      preview_text: "Just a few words",
      url: null,
    })],
  ] as const)("reserves exactly what %s paints, its bottom gap included (01.10.2026)", (_name, make) => {
    expect(paintElement(make(), "elements", COLUMN).height)
      .toBe(computeElementHeight(make(), COLUMN, ONE_LINE, "elements"));
  });

  describe("text that wraps at the text column, 8px inside each side", () => {
    /// Every character 6px wide, a space 3px.
    const MEASURE: TextMeasure = { wordWidth: (word) => word.length * 6, spaceWidth: 3 };
    /// The text column: 318 − 16 = 302px. 144 + 3 + 144 = 291px fits on one
    /// line; 156 + 3 + 150 = 309px takes two.
    const FITS = `${"W".repeat(24)} ${"M".repeat(24)}`;
    const WRAPS = `${"W".repeat(26)} ${"M".repeat(25)}`;
    const widthsOf = (title: string, preview: string): WordWidths => {
      const words = (text: string) => text.split(" ").filter((word) => word.length > 0);
      return {
        ...NAME_NOT_MEASURED,
        title: words(title).map(MEASURE.wordWidth),
        preview: words(preview).map(MEASURE.wordWidth),
        titleSpace: MEASURE.spaceWidth,
        previewSpace: MEASURE.spaceWidth,
        titleNoSpaceBefore: words(title).map(() => false),
        previewNoSpaceBefore: words(preview).map(() => false),
      };
    };

    const cases: Array<[string, (text: string) => LightElement, (text: string) => WordWidths, number]> = [
      [
        "an article's title",
        (text) => ({ ...article(imageManifest(800, 600)), title: text }),
        (text) => widthsOf(text, "Short words"),
        16,
      ],
      [
        "an X post's text",
        (text) => ({ ...xPost(galleryManifest(2)), preview_text: text, body: `${text}\n\n![](photo.jpg)` }),
        (text) => widthsOf("", text),
        20,
      ],
    ];

    it.each(cases)("counts %s at the width the column gives it", (_text, make, widths, lineHeight) => {
      for (const [text, lines] of [[FITS, 1], [WRAPS, 2]] as const) {
        const painted = paintElement(make(text), "elements", COLUMN, MEASURE);
        const paragraph = painted.text.find((box) => box.node.textContent === text)!;
        expect(paragraph.width).toBe(INNER - EDGE_PADDING * 2);
        expect(paragraph.height).toBe(lineHeight * lines);
        expect(computeElementHeight(make(text), COLUMN, widths(text), "elements")).toBe(painted.height);
      }
    });
  });

  describe("text under media on a column narrower than the feed's minimum (SPEC_NARROW_WINDOW.md, У14)", () => {
    /// Every character 6px wide, a space 3px: two 120px words never share a
    /// line of the text column at these widths, so ten words take ten lines.
    const MEASURE: TextMeasure = { wordWidth: (word) => word.length * 6, spaceWidth: 3 };
    const WORDS = Array.from({ length: 10 }, () => "W".repeat(20));
    const LONG = WORDS.join(" ");
    const LONG_WIDTHS: WordWidths = {
      ...NAME_NOT_MEASURED,
      title: [],
      preview: WORDS.map(MEASURE.wordWidth),
      titleSpace: MEASURE.spaceWidth,
      previewSpace: MEASURE.spaceWidth,
      titleNoSpaceBefore: [],
      previewNoSpaceBefore: WORDS.map(() => false),
    };
    const withMedia = () => ({
      ...xPost(imageManifest(800, 1000)),
      preview_text: LONG,
      body: `${LONG}\n\n![](photo.jpg)`,
    });
    const textAlone = () => ({
      ...xPost(imageManifest(800, 1000)),
      preview_text: LONG,
      body: LONG,
      media_urls: null,
      preview_manifest: null,
    });
    const NARROW = FEED_COLUMN_MIN_WIDTH_PX - 1;

    it.each([
      ["under media, narrower than the minimum", withMedia, NARROW, 2],
      ["under media, at the minimum", withMedia, FEED_COLUMN_MIN_WIDTH_PX, 3],
      ["under media, wider", withMedia, COLUMN, 3],
      ["without media, narrower than the minimum", textAlone, NARROW, 8],
    ] as const)("clamps the text %s and reserves exactly what it paints", (_name, make, column, lines) => {
      const painted = paintElement(make(), "elements", column, MEASURE);
      const paragraph = painted.text.find((box) => box.node.textContent === LONG)!;
      expect(paragraph.node.classList.contains(`line-clamp-${lines}`)).toBe(true);
      expect(paragraph.height).toBe(CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX * lines);
      expect(computeElementHeight(make(), column, LONG_WIDTHS, "elements")).toBe(painted.height);
    });
  });

  it("lays a gallery's tiles across the frame with 1px straight seams (Д21)", () => {
    const painted = paintElement(xPost(galleryManifest(4)), "elements", COLUMN);
    const tiles = painted.frame.querySelectorAll("[data-element-media-tile]");
    expect(tiles).toHaveLength(4);
    // No rounding of its own on any tile; the seams are the grid's 1px gap.
    for (const tile of Array.from(tiles)) {
      expect(tile.className).not.toMatch(/rounded/);
    }
    const grid = tiles[0]!.closest(".grid");
    expect(grid?.classList.contains("gap-px")).toBe(true);
    expect(painted.surface).toMatchObject({ width: INNER, height: INNER });
  });

  it("runs a link's page picture across the frame's top, as any media", () => {
    const painted = paintElement(pageLink(), "elements", COLUMN);
    expect(painted.surface).toMatchObject({ top: FRAME_BORDER_PX, left: FRAME_BORDER_PX, width: INNER });
    expect(painted.height).toBe(computeElementHeight(pageLink(), COLUMN, ONE_LINE, "elements"));
  });

  it("fills the element with frameless media and Media elements from the frame's top (Д22)", () => {
    const filling: Array<[LightElement, FeedShow]> = [
      [barePicture(), "elements"],
      [bareVideo(), "elements"],
      [picture(), "media"],
      [article(imageManifest(800, 600)), "media"],
      [xPost(galleryManifest(4)), "media"],
    ];
    for (const [value, show] of filling) {
      const painted = paintElement(value, show, COLUMN);
      expect(painted.surface).toMatchObject({ top: FRAME_BORDER_PX, left: FRAME_BORDER_PX, width: INNER });
      expect(painted.text).toHaveLength(0);
    }
  });

  it("sets a text post 8px from the sides and 14px from both edges, letter to letter (Д25)", () => {
    const textOnly: LightElement[] = [
      element({
        element_kind: "article", title: "A piece", url: null,
        body: "Short words", preview_text: "Short words", author: "Ann",
      }),
      element({
        element_kind: "article", title: null,
        url: "https://x.com/someone/status/2", body: "Hello there", preview_text: "Hello there",
        author: "@someone",
      }),
    ];
    for (const value of textOnly) {
      const painted = paintElement(value, "elements", COLUMN);
      expect(painted.surface).toBeUndefined();
      for (const line of painted.text) {
        expect(line.left).toBe(FRAME_BORDER_PX + EDGE_PADDING);
        expect(line.width).toBe(INNER - EDGE_PADDING * 2);
      }
      const first = painted.text[0]!;
      const last = painted.text[painted.text.length - 1]!;
      expect(first.top + air(first) - FRAME_BORDER_PX).toBe(EDGE_VISUAL_GAP);
      painted.text.slice(1).forEach((line, index) => {
        const above = painted.text[index]!;
        expect(line.top + air(line) - (above.top + above.height - air(above))).toBe(EDGE_VISUAL_GAP);
      });
      const bottomGap = painted.height - FRAME_BORDER_PX - (last.top + last.height - air(last));
      if (painted.height > ELEMENT_HOVER_ACTION_MIN_HEIGHT) {
        expect(bottomGap).toBe(EDGE_VISUAL_GAP);
      } else {
        // A short element is held at the hover actions' minimum height.
        expect(bottomGap).toBeGreaterThan(EDGE_VISUAL_GAP);
      }
      expect(computeElementHeight(value, COLUMN, ONE_LINE, "elements")).toBe(painted.height);
    }
  });

  it("keeps the hover controls over the element, out of its body's flow (Д24)", () => {
    const post = article(imageManifest(800, 600));
    const { container } = render(
      <FeedElement
        element={post}
        vaultPath={VAULT}
        onClick={vi.fn()}
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );
    const content = container.querySelector("[data-feed-element-frame] [data-element-frame-content]")!;
    const surface = content.querySelector("[data-element-graphic-surface]");
    // Everything but the body: the hover menu and what it positions.
    const overlay = Array.from(content.children).filter((child) => !child.contains(surface));
    expect(overlay.length).toBeGreaterThan(0);
    for (const child of overlay) {
      expect(child.classList.contains("absolute")).toBe(true);
    }
  });
});

describe("Element titles differ from their text by color alone (01.10.2026)", () => {
  /// Any utility that sets a weight; a title carries none and paints at the
  /// regular body weight its font metrics are measured with.
  const WEIGHT_UTILITY = /(?:^|\s)font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)(?:\s|$)/;

  const expectBodySizedTitle = (title: HTMLElement) => {
    expect(title).toHaveClass("text-sm", "text-foreground");
    expect(title.className).not.toMatch(WEIGHT_UTILITY);
    expect(title).not.toHaveClass("text-base");
    expect(title).not.toHaveClass("text-lg");
  };

  const article = element({
    element_kind: "article", title: "Article title",
    body: "Article text under the title.", preview_text: "Article text under the title.", url: null,
  });
  const pictureLink = element({
    element_kind: "link", title: "Linked page", url: "https://example.com/page",
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: "page.jpg", width: 1200, height: 630,
      preview_width: 600, preview_height: 315, tiles: [], overflow_count: 0,
    }),
  });
  const bareLink = element({ element_kind: "link", title: "Bare page", url: "https://bare.example.com" });
  const file = element({ element_kind: "media", title: null, content_heading: "Quarterly report", media_file: "report.pdf", url: null });

  it.each([
    ["an article element", article, "Article title", false],
    ["a link element with its page picture", pictureLink, "Linked page", true],
    ["a link element without a picture", bareLink, "Bare page", false],
    ["a file element with a heading of its own", file, "Quarterly report", false],
  ])("sets the title of %s in the element text size and weight", (_surface, value, title, hasPicture) => {
    const { container } = render(<FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} />);
    // One title for every element: with media over it or without.
    expect(container.querySelector("[data-element-graphic-surface]") !== null).toBe(hasPicture);
    expectBodySizedTitle(screen.getByText(title));
  });

  it("sets a picture's name in Elements like any other title", () => {
    const picture = element({
      element_kind: "media", title: null, url: null, media_file: "Media/Sunset.jpg",
      content_heading: "Sunset", fallback_label: "Sunset",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "test-element.jpg", width: 1280, height: 960,
        preview_width: 640, preview_height: 480, tiles: [], overflow_count: 0,
      }),
    });
    render(
      <FeedShowContext.Provider value="elements">
        <FeedElement element={picture} vaultPath={VAULT} onClick={vi.fn()} />
      </FeedShowContext.Provider>,
    );
    expectBodySizedTitle(screen.getByText("Sunset"));
  });

  it("sets the title in an element preview exactly as in the feed", () => {
    render(
      <ReadOnlyElementPreview
        element={article}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );
    expectBodySizedTitle(screen.getByText("Article title"));
    // The text under it has the same size; brightness alone tells them apart.
    const text = screen.getByText("Article text under the title.");
    expect(text).toHaveClass("text-sm", "text-muted-foreground");
    expect(text.className).not.toMatch(WEIGHT_UTILITY);
  });
});

describe("Element lift on hover (SPEC_ELEMENT_STATES.md, С8)", () => {
  const menuProps = {
    tags: [],
    onToggleTag: vi.fn(),
    onCreateAndAssign: vi.fn(),
    onRequestRename: vi.fn(),
    onRequestDelete: vi.fn(),
  };
  const frameOf = (container: HTMLElement) =>
    container.querySelector<HTMLElement>("[data-feed-element-frame]")!;

  it("lifts an element with hover actions, never one without them", () => {
    const withMenu = render(<FeedElement element={element()} vaultPath={VAULT} onClick={vi.fn()} {...menuProps} />);
    expect(frameOf(withMenu.container)).toHaveAttribute("data-element-lift-hover");
    withMenu.unmount();

    const bare = render(<FeedElement element={element()} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(frameOf(bare.container)).not.toHaveAttribute("data-element-lift-hover");
  });

  it("does not lift while hover is disabled, as in keyboard mode", () => {
    const { container } = render(
      <FeedElement element={element()} vaultPath={VAULT} onClick={vi.fn()} hoverEnabled={false} {...menuProps} />,
    );
    expect(frameOf(container)).not.toHaveAttribute("data-element-lift-hover");
  });

  it("answers hover only on an element the pointer has arrived on (С8.6)", () => {
    const unarmed = render(
      <FeedElement element={element()} vaultPath={VAULT} onClick={vi.fn()} hoverArmed={false} {...menuProps} />,
    );
    expect(frameOf(unarmed.container)).not.toHaveAttribute("data-element-lift-hover");
    expect(frameOf(unarmed.container)).not.toHaveClass("group");
    unarmed.unmount();

    const armed = render(<FeedElement element={element()} vaultPath={VAULT} onClick={vi.fn()} {...menuProps} />);
    expect(frameOf(armed.container)).toHaveAttribute("data-element-lift-hover");
    expect(frameOf(armed.container)).toHaveClass("group");
  });

  it("rises by the row of collections' reach less the element's own space under its last letters", () => {
    /// The --element-lift an element sets on its frame, as React writes it.
    const liftOf = (value: LightElement) => {
      const markup = renderToStaticMarkup(
        <WithoutName>
          <FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} {...menuProps} />
        </WithoutName>,
      );
      const frame = new DOMParser().parseFromString(markup, "text/html")
        .querySelector("[data-feed-element-frame]");
      const match = /--element-lift:\s*([0-9.]+)px/.exec(frame?.getAttribute("style") ?? "");
      return match ? Number(match[1]) : null;
    };
    // The row stands 8px above the bottom edge and is 24px tall, its 12px
    // letters centred: from the edge to 14px above them is 8 + 24 − 6 + 14.
    const reach = 8 + 24 - 6 + EDGE_VISUAL_GAP_PX;
    // Any element whose text part ends it: its last letters stand 14px above the
    // edge already, a post's and a link's alike.
    expect(liftOf(element({ element_kind: "article", body: "Some words" }))).toBe(reach - EDGE_VISUAL_GAP_PX);
    expect(liftOf(element())).toBe(reach - EDGE_VISUAL_GAP_PX);
    // Media with no text under it ends at the edge: the whole reach, and so
    // does an element without content.
    expect(liftOf(element({
      element_kind: "article", title: null, body: "![](photo.jpg)",
      media_urls: "[\"photo.jpg\"]",
    }))).toBe(reach);
    expect(liftOf(element({ element_kind: "media", media_file: "photo.jpg" }))).toBe(reach);
    expect(liftOf(element({ element_kind: "media", media_file: "report.pdf", url: null }))).toBe(reach);
    // A picture whose text `Media` keeps for the lift rises by its caption's
    // height, which the caption sets.
    const described = element({ element_kind: "media", media_file: "photo.jpg", content_heading: "Sunset" });
    const pictureMarkup = renderToStaticMarkup(
      <FeedShowContext.Provider value="media">
        <FeedElement element={described} vaultPath={VAULT} onClick={vi.fn()} {...menuProps} />
      </FeedShowContext.Provider>,
    );
    expect(pictureMarkup).toContain('data-element-lift="caption"');
    expect(/--element-lift:/.test(new DOMParser().parseFromString(pictureMarkup, "text/html")
      .querySelector("[data-feed-element-frame]")?.getAttribute("style") ?? "")).toBe(false);
  });

  it("fits a Media caption under its 60% cap in whole lines, never a line cut under the media (С8.7)", () => {
    const tile = {
      source_path: "Media/one.jpg", preview_path: "post.preview-1.jpg", width: 800, height: 400,
      preview_width: 800, preview_height: 400, is_video: false, is_video_poster: false,
    };
    const post = (overrides: Partial<LightElement>) => element({
      element_kind: "article", url: null, body: "Words\n\n![](Media/one.jpg)",
      preview_text: "Words of the post, long enough to run over two lines of a narrow element",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "post.jpg", width: 800, height: 400,
        preview_width: 800, preview_height: 400, tiles: [tile], overflow_count: 0,
      }),
      ...overrides,
    });
    const full = post({ title: "A post with media", author: "Mira Holt" });
    const textOnly = post({ title: null, content_heading: null, display_title: null, author: null });
    let elementHeight = 0;
    // jsdom lays nothing out: the element's content box reports the height the
    // feed would give the element.
    const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
      return this.hasAttribute("data-element-frame-content") ? elementHeight : 0;
    });
    /// What the lifted element's caption shows at this element height.
    const captionAt = (value: LightElement, frameContentHeight: number) => {
      elementHeight = frameContentHeight;
      const { container, unmount } = render(
        <FeedShowContext.Provider value="media">
          <FeedElement element={value} vaultPath={VAULT} onClick={vi.fn()} {...menuProps} />
        </FeedShowContext.Provider>,
      );
      const caption = container.querySelector("[data-element-caption]")!;
      const lines = Array.from(caption.querySelectorAll("p")).map((line) => line.textContent);
      const text = Array.from(caption.querySelectorAll("p")).find((line) => line.textContent === value.preview_text);
      const shown = {
        title: lines.includes("A post with media"),
        textLines: text?.classList.contains("line-clamp-2") ? 2 : text?.classList.contains("line-clamp-1") ? 1 : 0,
        author: lines.includes("Mira Holt"),
      };
      unmount();
      return shown;
    };
    try {
      // Edge gaps 12 or 10, title and author 16, text 20 a line, 8 between
      // groups, 26 for the row: everything stands 138px, under 60% of 240.
      expect(captionAt(full, 240)).toEqual({ title: true, textLines: 2, author: true });
      // 60% of 200 is 120: the author goes, two lines of text stay (112).
      expect(captionAt(full, 200)).toEqual({ title: true, textLines: 2, author: false });
      // 60% of 160 is 96: one line of text, ended by an ellipsis (92).
      expect(captionAt(full, 160)).toEqual({ title: true, textLines: 1, author: false });
      // 60% of 112 is 67.2: the title alone (66).
      expect(captionAt(full, 112)).toEqual({ title: true, textLines: 0, author: false });
      // Shorter still, the first line stays whole: never a cut one.
      expect(captionAt(full, 90)).toEqual({ title: true, textLines: 0, author: false });
      // A wide picture with text alone, as a 2:1 gallery 112px tall: one
      // whole line (66) where two (86) would pass the cap.
      expect(captionAt(textOnly, 112)).toEqual({ title: false, textLines: 1, author: false });
      expect(captionAt(textOnly, 150)).toEqual({ title: false, textLines: 2, author: false });
    } finally {
      height.mockRestore();
    }
  });

  it("moves the media window and its picture plane, and keeps the cloud badge outside them", () => {
    const { container } = render(
      <FeedElement element={element({ element_kind: "media", media_file: "photo.jpg" })} vaultPath={VAULT} onClick={vi.fn()} {...menuProps} />,
    );
    const surface = container.querySelector("[data-element-graphic-surface]")!;
    const windowLayer = surface.querySelector(":scope > [data-element-media-clip] > [data-element-lift='window']");
    expect(windowLayer).not.toBeNull();
    expect(windowLayer!.querySelector(":scope > [data-element-lift='plane']")).not.toBeNull();
    // The badge stays on the slot, outside the clip the window moves in.
    expect(surface.querySelector(":scope > [data-element-media-clip] [data-cloud-badge]")).toBeNull();
    expect(container.querySelector("[data-element-lift='tray']")).not.toBeNull();
  });

  it("styles the lift in global.css: text and window up, picture only hinting, row up from under the edge", () => {
    const css = readFileSync("src/styles/global.css", "utf8");
    const rules = css.split("}");
    const ruleFor = (selectorPart: string, declaration: string) =>
      rules.some((rule) => rule.includes(selectorPart) && rule.includes(declaration));
    expect(ruleFor('[data-element-lift-hover]:hover [data-element-lift="text"]', "translateY(calc(-1 * var(--element-lift)))")).toBe(true);
    expect(ruleFor('[data-element-lift-pinned] [data-element-lift="window"]', "translateY(calc(-1 * var(--element-lift)))")).toBe(true);
    expect(ruleFor('[data-element-lift-hover]:hover [data-element-lift="plane"]', "translateY(calc(var(--element-lift) - var(--element-lift-drift)))")).toBe(true);
    expect(ruleFor("[data-feed-element-frame]", "--element-lift-drift: 8px")).toBe(true);
    expect(ruleFor('[data-element-lift="tray"]', "transform: translateY(var(--element-lift))")).toBe(true);
    expect(ruleFor('[data-element-lift-hover]:hover [data-element-lift-fade]', "mask-position: 0 0")).toBe(true);
    // The lift is the element's own, never a depth class.
    expect(css).not.toContain("data-element-lift-depth");
  });
});

describe("an element with no picture", () => {
  it("has the frame clip and no picture layer", () => {
    const { container } = render(
      <FeedElement element={element({ element_kind: "article", title: "Note", body: "Words", preview_text: "Words", media_file: null, first_image: null })} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(container.querySelector("[data-feed-element-frame] > [data-element-frame-clip]")).not.toBeNull();
    expect(container.querySelector("[data-element-graphic-surface]")).toBeNull();
  });
});

describe("the element lift's motion in global.css (SPEC_ELEMENT_STATES.md, С8.4; SPEC_FEED_DISPLAY.md, Д29)", () => {
  const css = readFileSync("src/styles/global.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = css.split("}");
  /** The body of the rule whose selector list names exactly `selector`. */
  const bodyOf = (selector: string) => {
    const rule = rules.find((candidate) => {
      const opening = candidate.indexOf("{");
      return opening !== -1 && candidate.slice(0, opening).split(/,\s*\n/).map((part) => part.trim()).includes(selector);
    });
    return rule ? rule.slice(rule.indexOf("{") + 1) : "";
  };
  const TOP_BUTTONS = ":is([data-element-hover-more-action], [data-element-hover-connect-action], [data-element-hover-overlay])";
  const TRAVELLING = ["[data-element-lift]", '[data-element-media-outline="on-lift"]', "[data-element-lift-fade]", '[data-element-lift="tray"]', '[data-element-lift="caption"]', TOP_BUTTONS];
  const hovered = (part: string) => `[data-element-lift-hover]:hover ${part}`;
  const pinned = (part: string) => `[data-element-lift-pinned] ${part}`;
  const allStates = TRAVELLING.flatMap((part) => [part, hovered(part), pinned(part)]);
  // The outline's colour fades with the frame's line, not with the lift (С8).
  const withoutFrameFade = (body: string) => body.replace(/border-color var\(--element-frame-fade[^;]*;/g, "");

  it("holds the two lift curves in one place", () => {
    const curves = rules.find((rule) => rule.includes("--element-lift-curve-up:"))!;
    expect(curves).toContain("--element-lift-curve-up: cubic-bezier(0.45, 0, 0.2, 1)");
    expect(curves).toContain("--element-lift-curve-down: cubic-bezier(0.61, 0, 0.39, 1)");
    expect(css.split("cubic-bezier(0.45, 0, 0.2, 1)")).toHaveLength(2);
    expect(css.split("cubic-bezier(0.61, 0, 0.39, 1)")).toHaveLength(2);
  });

  it("runs moves and fades on one clock per direction, with the lift's times", () => {
    const clock = rules.find((rule) => rule.includes("--lift-up:"))!;
    expect(clock).toContain("--lift-up: 200ms var(--element-lift-curve-up)");
    expect(clock).toContain("--lift-down: 150ms var(--element-lift-curve-down)");
  });

  it("carries no flag on the root and no second clock", () => {
    expect(css).not.toMatch(/data-(slow|smooth)-element-lift|data-instant-element-tint|data-feed-grid-item-tinted|--element-tint-fade-out|--lift-fade/);
    expect(css).not.toContain("440ms");
  });

  it("names no time or curve of its own in the rules: everything reads the clock", () => {
    for (const selector of allStates) {
      const body = bodyOf(selector);
      expect(body, selector).toContain("transition");
      expect(withoutFrameFade(body), selector).not.toMatch(/\d+ms|cubic-bezier/);
    }
  });

  it("gives everything that travels with the lift one timing, so the row stays under the text in every frame", () => {
    for (const part of TRAVELLING) {
      expect(bodyOf(part), part).toContain("var(--lift-down)");
      expect(bodyOf(part), part).not.toContain("--lift-up");
      for (const lifted of [hovered(part), pinned(part)]) {
        expect(bodyOf(lifted), lifted).toContain("var(--lift-up)");
        expect(bodyOf(lifted), lifted).not.toContain("--lift-down");
      }
    }
  });

  it("fades the row, the caption and the top buttons, the buttons with no transition of their own", () => {
    for (const part of ['[data-element-lift="tray"]', '[data-element-lift="caption"]', TOP_BUTTONS]) {
      expect(bodyOf(part), part).toContain("opacity var(--lift-down)");
      expect(bodyOf(hovered(part)), part).toContain("opacity var(--lift-up)");
      expect(bodyOf(pinned(part)), part).toContain("opacity var(--lift-up)");
    }
    expect(readFileSync("src/components/ElementHoverMenu.tsx", "utf8")).not.toContain("transition-opacity");
  });

  it("lets the caption appear as it rises", () => {
    expect(bodyOf('[data-element-lift="caption"]')).toContain("opacity: 0");
    expect(bodyOf('[data-element-lift="caption"]')).toContain("transform: translateY(100%)");
    expect(bodyOf(hovered('[data-element-lift="caption"]'))).toContain("opacity: 1");
    expect(bodyOf(pinned('[data-element-lift="caption"]'))).toContain("transform: translateY(0)");
  });

  it("transitions by CSS only, on transform and opacity, so a reversal starts from the current position", () => {
    const bodies = allStates.map(bodyOf);
    const transitions = bodies.flatMap((body) => body.match(/transition:[^;]*;/g) ?? []).join(" ");
    expect(transitions).not.toMatch(/\b(top|left|bottom|right|height|width|margin|padding)\b/);
    expect(bodies.join("")).not.toContain("animation");
  });

  it("keeps a preview unfolded from its first frame", () => {
    for (const selector of ["[data-element-preview]:not([data-drag-raised]) [data-element-lift]", "[data-element-preview]:not([data-drag-raised]) [data-element-lift-fade]", "[data-element-preview]:not([data-drag-raised]) [data-element-media-outline]"]) {
      expect(bodyOf(selector), selector).toContain("transition: none");
    }
    // Later than the lift's own rules of the same weight, so it outranks them.
    expect(css.indexOf("[data-element-preview]:not([data-drag-raised]) [data-element-lift],")).toBeGreaterThan(css.lastIndexOf('[data-element-lift-pinned] [data-element-lift="caption"]'));
  });
});

/** global.css without its comments, as selector lists and bodies. jsdom
 *  applies no stylesheet, so the level's rules are read where they are
 *  written, as the lift's own tests above read theirs. */
const levelCss = readFileSync("src/styles/global.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const levelRules = levelCss.split("}").flatMap((chunk) => {
  const opening = chunk.indexOf("{");
  return opening === -1 ? [] : [{ selector: chunk.slice(0, opening).trim(), body: chunk.slice(opening + 1) }];
});
/** The milliseconds a token of `:root` holds. */
const tokenMs = (name: string) => Number(new RegExp(`${name}:\\s*(\\d+)ms`).exec(levelCss)?.[1]);
/** The rule that lands at once what a key's command opened, and the
 *  clipper under the system's flag (SPEC_MOTION_LEVELS.md, УД4, УД7). */
const atOnceRule = () => levelRules.find((rule) => rule.body.includes("transition-duration: 0.01ms !important"))!;
/** The lift's two times at a level, in ms: the last rule that sets them for
 *  it, the root's when the level has none of its own. */
const liftTimes = (level: MotionLevel): { up: number; down: number } => {
  const own = levelRules.find((rule) => rule.selector === `[data-motion="${level}"]` && rule.body.includes("--lift-up:"));
  const body = (own ?? levelRules.find((rule) => rule.selector === ":root" && rule.body.includes("--lift-up:"))!).body;
  const timeOf = (name: string) => {
    const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)![1]!;
    return Number(/^([\d.]+)ms/.exec(value)![1]);
  };
  return { up: timeOf("--lift-up"), down: timeOf("--lift-down") };
};

describe("the element lift in every mode (SPEC_MOTION_LEVELS.md, «Режимы», Л1–Л3)", () => {
  it("lifts on the same clock and curves in Full, Minimal and Off: it answers the pointer", () => {
    for (const level of MOTION_LEVELS) expect(liftTimes(level), level).toEqual({ up: 200, down: 150 });
    // No mode sets the lift's clock or its curves.
    for (const rule of levelRules) {
      if (!rule.selector.includes("[data-motion=")) continue;
      expect(rule.body, rule.selector).not.toMatch(/--lift-(up|down):|--element-lift-curve-(up|down):/);
    }
    expect(tokenMs("--motion-enter")).toBe(MOTION_ENTER_MS);
    expect(tokenMs("--motion-exit")).toBe(MOTION_EXIT_MS);
  });

  it("lifts the keyboard's element as the pointer's: walking the feed is no command", () => {
    // The rule «At once» names nothing of the feed's keyboard mode (user's
    // decision of 13.11.2026: an element that lands lifted jumps).
    for (const rule of levelRules) {
      if (!/0\.01ms/.test(rule.body)) continue;
      expect(rule.selector).not.toContain("data-feed-grid-interaction-mode");
      expect(rule.selector).not.toMatch(/data-element-lift|data-element-hover|data-feed-element-frame|data-element-media/);
    }
  });

  it("has no blanket rule over an app page at Off: only the clipper stands everything at once", () => {
    const { selector, body } = atOnceRule();
    const parts = selector.split(/,\s*\n/).map((part) => part.trim());
    expect(parts).toContain('[data-motion-clipper][data-motion="off"] *:not(.mine-progress-indeterminate, .animate-spin, [data-name-refused])');
    expect(parts.some((part) => part.startsWith('[data-motion="off"]'))).toBe(false);
    expect(body).toContain("animation-duration: 0.01ms !important");
    expect(body).not.toContain("transition-delay");
    expect(body).not.toMatch(/transition:\s*none|animation:\s*none/);
  });

  it("washes a picture on the wash's own time, both ways, in every mode (Л3)", () => {
    const wash = '[data-element-media-clip] > [data-element-lift="window"]::after';
    const bodyOf = (selector: string) => levelRules.find((rule) => rule.selector.split(/,\s*\n/).map((part) => part.trim()).includes(selector))?.body ?? "";
    expect(bodyOf(wash)).toContain("transition: opacity var(--element-wash-fade) var(--motion-ease)");
    expect(tokenMs("--element-wash-fade")).toBe(180);
    expect(bodyOf(`[data-grid-scroll] [data-feed-grid-item-selected="true"] ${wash}`)).not.toContain("transition-duration");
    for (const rule of levelRules) {
      if (rule.selector.includes("[data-motion=")) expect(rule.body).not.toContain("--element-wash-fade");
    }
  });
});

describe("a video slot keeps one compositing layer through the lift (SPEC_ELEMENT_STATES.md, С8.4)", () => {
  const VIDEO_MANIFEST = JSON.stringify({
    kind: "video_poster",
    primary_preview_path: "video-poster.jpg",
    width: 1280,
    height: 720,
    preview_width: 640,
    preview_height: 360,
    tiles: [{ src: "demo.mp4", width: 1280, height: 720, is_video: true, is_video_poster: true }],
    overflow_count: 0,
  });
  const PLAYBACK = JSON.stringify({
    kind: "single_video",
    source_path: "demo.mp4",
    poster_preview_path: "video-poster.jpg",
    width: 1280,
    height: 720,
    container: "mp4",
    profile: "standard",
  });
  const videoElement = (feedPlayback: string | null) => element({
    element_kind: "media",
    media_file: "demo.mp4",
    preview_manifest: VIDEO_MANIFEST,
    feed_playback: feedPlayback,
    collections: [],
  });
  const surfaceOf = (container: HTMLElement) =>
    container.querySelector<HTMLElement>("[data-element-graphic-surface]")!;

  it("marks the slot of a playing video and of a video shown as its poster", () => {
    const playing = render(<FeedElement element={videoElement(PLAYBACK)} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(playing.container.querySelector("video")).toBeInTheDocument();
    expect(surfaceOf(playing.container)).toHaveAttribute("data-element-video-layer");
    playing.unmount();

    const poster = render(<FeedElement element={videoElement(PLAYBACK)} vaultPath={VAULT} allowPlayback={false} onClick={vi.fn()} />);
    expect(poster.container.querySelector("video")).toBeNull();
    expect(surfaceOf(poster.container)).toHaveAttribute("data-element-video-layer");
    poster.unmount();

    const posterOnly = render(<FeedElement element={videoElement(null)} vaultPath={VAULT} onClick={vi.fn()} />);
    expect(surfaceOf(posterOnly.container)).toHaveAttribute("data-element-video-layer");
  });

  it("leaves a picture's slot without a layer of its own", () => {
    const { container } = render(
      <FeedElement element={element({ element_kind: "media", media_file: "photo.jpg", url: null })} vaultPath={VAULT} onClick={vi.fn()} />,
    );
    expect(surfaceOf(container)).not.toHaveAttribute("data-element-video-layer");
  });

  it("holds the window and the plane of a video slot on a layer at rest, not only while they move", () => {
    const css = readFileSync("src/styles/global.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = css.split("}").find((candidate) => (
      candidate.includes('[data-element-video-layer] [data-element-lift="window"]')
      && candidate.includes('[data-element-video-layer] [data-element-lift="plane"]')
    ));
    expect(rule).toBeDefined();
    const selector = rule!.slice(0, rule!.indexOf("{"));
    // At rest: no :hover and no pinned lift in the selector.
    expect(selector).not.toMatch(/:hover|data-element-lift-pinned/);
    expect(rule!.slice(rule!.indexOf("{") + 1)).toContain("will-change: transform");
    // Every other element keeps no layer at rest.
    const others = css.split("}").filter((candidate) => candidate.includes("will-change") && candidate.includes("data-element-lift"));
    expect(others).toEqual([rule]);
  });
});

describe("Element previews show the feed element in its final hover state (SPEC_ELEMENT_STATES.md, С10)", () => {
  const menuProps = {
    tags: [],
    onToggleTag: vi.fn(),
    onCreateAndAssign: vi.fn(),
    onRequestRename: vi.fn(),
    onRequestDelete: vi.fn(),
  };
  const imageManifest = (path: string) => JSON.stringify({
    kind: "image", primary_preview_path: path, width: 1280, height: 960,
    preview_width: 640, preview_height: 480, tiles: [], overflow_count: 0,
  });
  const picture = (overrides: Partial<LightElement> = {}) => element({
    element_kind: "media", url: null, title: null, media_file: "Media/Sunset.jpg",
    content_heading: "Sunset", display_title: "Sunset", fallback_label: "Sunset",
    preview_manifest: imageManifest("sunset.jpg"), collections: ["Art", "Web"], ...overrides,
  });
  const textPost = () => element({
    element_kind: "article", title: "A post", url: null,
    body: "Words of the post.", preview_text: "Words of the post.", author: "Author",
    collections: ["Art"],
  });
  const mediaPost = () => element({
    element_kind: "article", title: "A post with media", url: null,
    body: "Words\n\n![](Media/one.jpg)", preview_text: "Words", collections: ["Web"],
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: "post.jpg", width: 800, height: 600,
      preview_width: 800, preview_height: 600,
      tiles: [{ source_path: "Media/one.jpg", preview_path: "post.preview-1.jpg",
        width: 800, height: 600, preview_width: 800, preview_height: 600,
        is_video: false, is_video_poster: false }],
      overflow_count: 0,
    }),
  });
  const pictureLink = () => element({
    element_kind: "link", title: "Linked page", url: "https://example.com/page",
    preview_manifest: imageManifest("page.jpg"), collections: [],
  });
  const samples = [
    ["a picture", picture],
    ["a text post", textPost],
    ["a post with media", mediaPost],
    ["a link", pictureLink],
  ] as const;
  const shows: FeedShow[] = ["elements", "elements", "media"];

  afterEach(() => {
    setFeedShow("elements");
    publishCollectionOrder([]);
  });

  const parse = (markup: string) => new DOMParser().parseFromString(markup, "text/html");
  const frameIn = (document: Document) => document.querySelector<HTMLElement>("[data-feed-element-frame]")!;
  /// What the frame holds without its own pieces: the feed element's hover
  /// actions or the preview's row of collections, and the image loading
  /// hint (a preview loads at once, a feed element as it scrolls in).
  const contentOf = (frame: HTMLElement, own: string) => {
    frame.querySelectorAll(own).forEach((node) => node.remove());
    // An unfolded preview holds a bare media element's media in the box the
    // feed reserves for it; the content inside is the feed element's own.
    frame.querySelectorAll("[data-element-preview-media-box]").forEach((box) => box.replaceWith(...Array.from(box.childNodes)));
    frame.querySelectorAll("[loading]").forEach((node) => node.removeAttribute("loading"));
    return frame.innerHTML;
  };
  const feedMarkup = (value: LightElement, show: FeedShow) => renderToStaticMarkup(
    <FeedShowContext.Provider value={show}>
      <WithoutName>
        <FeedElement element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} {...menuProps} />
      </WithoutName>
    </FeedShowContext.Provider>,
  );
  const previewMarkup = (value: LightElement) => renderToStaticMarkup(
    <ReadOnlyElementPreview element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" width={288} />,
  );

  it.each(shows)("draws the feed's own element for every kind in %s", (show) => {
    setFeedShow(show);
    for (const [, make] of samples) {
      const value = make();
      // The caption is the feed element's lift caption over its media, and the
      // preview's caption under it: compared as the content around them.
      const feed = contentOf(
        frameIn(parse(feedMarkup(value, show))),
        "[data-element-hover-overlay], [data-element-top-row], [data-element-hover-bottom-actions], [data-element-caption]",
      );
      const preview = contentOf(
        frameIn(parse(previewMarkup(value))),
        "[data-element-preview-collections], [data-element-preview-row-room], [data-element-caption]",
      );
      expect(preview).toBe(feed);
    }
  });

  it.each(samples)("stands %s unfolded: no lift, its content whole from the top, the row's room the feed element's lift", (_kind, make) => {
    const value = make();
    const feedFrame = frameIn(parse(feedMarkup(value, "elements")));
    const previewFrame = frameIn(parse(previewMarkup(value)));
    expect(previewFrame.hasAttribute("data-element-preview")).toBe(true);
    expect(previewFrame.hasAttribute("data-element-preview-unfolded")).toBe(true);
    // Nothing rises or fades in a preview: there is no hover to reveal more.
    expect(previewFrame.hasAttribute("data-element-lift-pinned")).toBe(false);
    expect(previewFrame.hasAttribute("data-element-lift-hover")).toBe(false);
    expect(previewFrame.getAttribute("style") ?? "").not.toContain("--element-lift");
    const liftOf = (node: Element | null) => /--element-lift:\s*([0-9.]+)px/.exec(node?.getAttribute("style") ?? "")?.[1] ?? null;
    const room = previewFrame.querySelector("[data-element-preview-row-room]");
    expect(room).not.toBeNull();
    expect(liftOf(room)).toBe(liftOf(feedFrame));
  });

  it("has nothing to press: no buttons, collections as text in the sidebar's order", () => {
    publishCollectionOrder([{ tag: "Web", count: 1 }, { tag: "Art", count: 1 }]);
    const { container } = render(
      <ReadOnlyElementPreview element={picture()} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" />,
    );
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("[data-element-hover-more-action], [data-element-hover-connect]")).toBeNull();
    expect(frameIn(document)).toHaveClass("pointer-events-none");
    const row = container.querySelector("[data-element-preview-collections]")!;
    expect(Array.from(row.querySelectorAll("[data-element-collection-name]"), (name) => name.textContent))
      .toEqual(["Web", "Art"]);
    expect(row.querySelector("[data-element-collection-name]")).toHaveClass("font-mono", "text-sm", "text-muted-foreground");
  });

  it("says when an element is in no collection, as the feed element's row does", () => {
    const { container } = render(
      <ReadOnlyElementPreview element={pictureLink()} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" />,
    );
    expect(container.querySelector("[data-element-preview-collections] [data-element-no-collections]"))
      .toHaveTextContent("No collections");
  });

  it("shows a picture's caption under it in Media with the feed's title rule: its own H1, never a legacy title or the file", () => {
    setFeedShow("media");
    const { container, rerender } = render(
      <ReadOnlyElementPreview element={picture()} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" />,
    );
    expect(container.querySelector("[data-element-caption]")).toHaveTextContent("Sunset");

    rerender(
      <ReadOnlyElementPreview
        element={picture({ content_heading: null, display_title: "Legacy title", title: "Legacy title" })}
        vaultPath={VAULT}
        thumbsRootPath="/tmp/thumbs"
      />,
    );
    // Without a heading of its own the picture has no text: no caption, and
    // nothing put in its place (Е12).
    expect(container.querySelector("[data-element-caption]")).toBeNull();
    expect(container).not.toHaveTextContent("Legacy title");
  });

  it("shows a picture's own heading under it in Elements, where the text part holds it", () => {
    const { container } = render(
      <ReadOnlyElementPreview element={picture()} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" />,
    );
    expect(container.querySelector("[data-element-caption]")).toBeNull();
    expect(container.querySelector("[data-element-lift='text']")).toHaveTextContent("Sunset");
  });

  it("reserves a bare picture's height exactly as the feed does at the preview's width, its caption under it", () => {
    setFeedShow("media");
    const value = mediaPost();
    const { container } = render(
      <ReadOnlyElementPreview element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" width={288} />,
    );
    const box = container.querySelector<HTMLElement>("[data-element-preview-media-box]");
    expect(box).toHaveStyle({ height: `${computeElementHeight(value, 288, null, "media")}px` });
    // The frame grows by the caption instead of covering the media with it.
    expect(frameIn(document).style.height).toBe("");
    // `Media` shows the post's media alone; the preview puts its text under it,
    // in the element's flow, not as the lift's caption over the media.
    const caption = container.querySelector("[data-element-caption]");
    expect(caption).toHaveTextContent("A post with media");
    expect(caption).not.toHaveAttribute("data-element-lift");
    expect(caption?.previousElementSibling).toBe(box);
  });

  it("starts a text post's preview at its first line: no lift, no top fade", () => {
    const { container } = render(
      <ReadOnlyElementPreview element={textPost()} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" width={288} />,
    );
    const frame = frameIn(document);
    expect(frame).not.toHaveAttribute("data-element-lift-pinned");
    // The fade wrapper rests with its ramp above the edge (global.css): only a
    // pinned or hovered lift slides it in.
    expect(container.querySelector("[data-element-lift-fade]")).not.toBeNull();
    expect(container.querySelector("[data-element-preview-row-room]")).not.toBeNull();
    expect(container.querySelector("[data-element-preview-collections]")).not.toBeNull();
  });

  it("leaves a dragged element at rest, as the feed element under a drag (С8.5)", () => {
    const { container } = render(
      <DragElementStackPreview elements={[picture()]} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" />,
    );
    const frame = container.querySelector("[data-feed-element-frame]")!;
    expect(frame).toHaveAttribute("data-element-preview");
    expect(frame).not.toHaveAttribute("data-element-lift-pinned");
    expect(container.querySelector("[data-element-caption]")).toBeNull();
    expect(container.querySelector("[data-element-preview-collections]")).toBeNull();
  });

  it("stops every lift transition inside a preview in global.css", () => {
    const css = readFileSync("src/styles/global.css", "utf8");
    const rule = css.split("}").find((part) => part.includes("[data-element-preview]:not([data-drag-raised]) [data-element-lift],"));
    expect(rule).toContain("[data-element-preview]:not([data-drag-raised]) [data-element-lift-fade]");
    expect(rule).toContain("transition: none");
  });
});

describe("Media Only: no lift, the buttons alone answer the pointer (SPEC_FEED_DISPLAY.md, Д31)", () => {
  const menuProps = {
    tags: [],
    onToggleTag: vi.fn(),
    onCreateAndAssign: vi.fn(),
    onRequestRename: vi.fn(),
    onRequestDelete: vi.fn(),
  };
  const imageManifest = (path: string) => JSON.stringify({
    kind: "image", primary_preview_path: path, width: 1280, height: 960,
    preview_width: 640, preview_height: 480, tiles: [], overflow_count: 0,
  });
  const picture = () => element({
    element_kind: "media", url: "https://example.com/sunset", title: null, media_file: "Media/Sunset.jpg",
    content_heading: "Sunset", display_title: "Sunset", fallback_label: "Sunset",
    preview_text: "Evening over the bay", preview_manifest: imageManifest("sunset.jpg"), collections: ["Art"],
  });
  const textPost = () => element({
    element_kind: "article", title: "A post", url: null,
    body: "Words of the post.", preview_text: "Words of the post.", author: "Author", collections: ["Art"],
  });
  const mediaPost = () => element({
    element_kind: "article", title: "A post with media", url: null,
    body: "Words\n\n![](Media/one.jpg)", preview_text: "Words", collections: ["Web"],
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: "post.jpg", width: 800, height: 600,
      preview_width: 800, preview_height: 600,
      tiles: [{ source_path: "Media/one.jpg", preview_path: "post.preview-1.jpg",
        width: 800, height: 600, preview_width: 800, preview_height: 600,
        is_video: false, is_video_poster: false }],
      overflow_count: 0,
    }),
  });
  const pictureLink = () => element({
    element_kind: "link", title: "Linked page", url: "https://example.com/page",
    preview_manifest: imageManifest("page.jpg"), collections: [],
  });
  const samples = [
    ["a picture with words", picture],
    ["a text post", textPost],
    ["a post with media", mediaPost],
    ["a link with its page picture", pictureLink],
  ] as const;
  const parse = (markup: string) => new DOMParser().parseFromString(markup, "text/html");
  const frameIn = (root: ParentNode) => root.querySelector<HTMLElement>("[data-feed-element-frame]")!;
  const feedMarkup = (value: LightElement, show: FeedShow, withActions: boolean) => renderToStaticMarkup(
    <FeedShowContext.Provider value={show}>
      <FeedElement element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} {...(withActions ? menuProps : {})} />
    </FeedShowContext.Provider>,
  );
  const inMediaOnly = (value: LightElement, props: Partial<ComponentProps<typeof FeedElement>> = {}) => render(
    <FeedShowContext.Provider value="media-only">
      <FeedElement element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} {...menuProps} {...props} />
    </FeedShowContext.Provider>,
  );

  afterEach(() => {
    setFeedShow("elements");
    publishCollectionOrder([]);
  });

  it.each(samples)("draws %s at rest exactly as Text on Hover does", (_kind, make) => {
    // Without hover actions nothing lifts in either: the elements are the same.
    expect(feedMarkup(make(), "media-only", false)).toBe(feedMarkup(make(), "media", false));
    // With them, the same content under the parts hover brings.
    const content = (show: FeedShow) => {
      const frame = frameIn(parse(feedMarkup(make(), show, true)));
      frame.querySelectorAll("[data-element-hover-overlay], [data-element-top-row], [data-element-hover-bottom-actions], [data-element-hover-connect-action], [data-element-caption]")
        .forEach((node) => node.remove());
      return frame.innerHTML;
    };
    expect(content("media-only")).toBe(content("media"));
  });

  it.each(samples)("does not lift %s under the pointer: no lift, no caption, no row; the buttons answer", (_kind, make) => {
    const value = make();
    const { container } = inMediaOnly(value);
    const frame = frameIn(container);
    expect(frame).not.toHaveAttribute("data-element-lift-hover");
    expect(frame).not.toHaveAttribute("data-element-lift-pinned");
    expect(frame.style.getPropertyValue("--element-lift")).toBe("");
    expect(frame).toHaveAttribute("data-element-buttons-hover");
    expect(frame).toHaveClass("group");
    expect(container.querySelector("[data-element-caption]")).toBeNull();
    expect(container.querySelector("[data-element-lift='tray'], [data-element-hover-bottom-actions]")).toBeNull();
    const buttons = container.querySelector("[data-element-hover-more-action]")!;
    expect(buttons).toHaveClass("group-hover:opacity-100", "opacity-0");
    expect(within(buttons as HTMLElement).getByRole("button", { name: "Element actions", hidden: true })).toBeInTheDocument();
    expect(within(buttons as HTMLElement).queryByRole("button", { name: "Source", hidden: true }) !== null).toBe(value.url !== null);
    // Connect as a plus at the bottom right, on hover with the top buttons
    // (user's decision of 12.11.2026).
    const plus = container.querySelector("[data-element-hover-connect-action]")!;
    expect(plus).toHaveClass("absolute", "bottom-2", "right-2", "group-hover:opacity-100", "opacity-0");
    expect(within(plus as HTMLElement).getByRole("button", { name: "Connect", hidden: true })).toBeInTheDocument();
  });

  it("shows an element's text nowhere when it has media, and a text element's as ever", () => {
    inMediaOnly(picture());
    expect(screen.queryByText("Evening over the bay")).toBeNull();
    cleanup();
    inMediaOnly(textPost());
    expect(screen.getByText("Words of the post.")).toBeInTheDocument();
  });

  it("answers no hover while hover is off or the pointer has not arrived (С8.6)", () => {
    const off = inMediaOnly(picture(), { hoverEnabled: false });
    expect(frameIn(off.container)).not.toHaveAttribute("data-element-buttons-hover");
    off.unmount();
    const unarmed = inMediaOnly(picture(), { hoverArmed: false });
    expect(frameIn(unarmed.container)).not.toHaveAttribute("data-element-buttons-hover");
    expect(frameIn(unarmed.container)).not.toHaveClass("group");
  });

  // SPEC_MOTION_LEVELS.md, «Тесты» п. 8; Д31: nothing lifts at any level,
  // and the top buttons fade on the lift's times, which the level sets.
  it.each(MOTION_LEVELS)("lifts nothing at the level %s, under the pointer or the keyboard", (level) => {
    setMotionLevel(level);
    const pointer = inMediaOnly(picture());
    expect(frameIn(pointer.container)).not.toHaveAttribute("data-element-lift-hover");
    expect(frameIn(pointer.container)).not.toHaveAttribute("data-element-lift-pinned");
    expect(frameIn(pointer.container).style.getPropertyValue("--element-lift")).toBe("");
    pointer.unmount();
    const keyboard = inMediaOnly(picture(), { keyboardLift: true, hoverEnabled: false, menuBadge: "element-menu" });
    expect(frameIn(keyboard.container)).not.toHaveAttribute("data-element-lift-pinned");
    expect(keyboard.container.querySelector("[data-element-lift='tray'], [data-element-caption]")).toBeNull();
  });

  it("fades the top buttons in 200 and 150 ms in every mode: they answer the pointer", () => {
    for (const level of MOTION_LEVELS) expect(liftTimes(level), level).toEqual({ up: 200, down: 150 });
  });

  it("keeps the keyboard's element down: its chord in the top row, no row of collections", () => {
    const { container } = inMediaOnly(picture(), { keyboardLift: true, hoverEnabled: false, menuBadge: "element-menu" });
    const frame = frameIn(container);
    expect(frame).not.toHaveAttribute("data-element-lift-pinned");
    expect(frame).not.toHaveAttribute("data-element-buttons-pinned");
    expect(frame).not.toHaveAttribute("data-element-buttons-hover");
    expect(container.querySelector("[data-feed-grid-action-badge]")).toHaveTextContent("⌘K");
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("opacity-0");
    expect(container.querySelector("[data-element-hover-connect-action]")).toHaveClass("opacity-0");
    expect(container.querySelector("[data-element-hover-bottom-actions]")).toBeNull();
  });

  it("holds the top buttons while a menu the pointer opened is up, still without a lift", async () => {
    const { container } = inMediaOnly(picture());
    fireEvent.pointerDown(screen.getByRole("button", { name: "Element actions", hidden: true }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    await waitFor(() => expect(frameIn(container)).toHaveAttribute("data-element-buttons-pinned"));
    expect(frameIn(container)).not.toHaveAttribute("data-element-lift-pinned");
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("opacity-100");
    expect(container.querySelector("[data-element-hover-connect-action]")).toHaveClass("opacity-100");
    expect(await screen.findByText("Connect")).toBeInTheDocument();
  });

  it("opens the collection picker from the plus, holding the buttons, still without a lift", async () => {
    const { container } = inMediaOnly(picture());
    const plus = within(container.querySelector<HTMLElement>("[data-element-hover-connect-action]")!)
      .getByRole("button", { name: "Connect", hidden: true });
    fireEvent.pointerDown(plus, { button: 0, ctrlKey: false, pointerType: "mouse" });
    await waitFor(() => expect(frameIn(container)).toHaveAttribute("data-element-buttons-pinned"));
    expect(frameIn(container)).not.toHaveAttribute("data-element-lift-pinned");
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("opacity-100");
    expect(container.querySelector("[data-element-hover-connect-action]")).toHaveClass("opacity-100");
  });

  it("fades the top buttons on the lift's clock, and moves nothing else on hover", () => {
    const css = readFileSync("src/styles/global.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = css.split("}");
    const TOP_BUTTONS = ":is([data-element-hover-more-action], [data-element-hover-connect-action], [data-element-hover-overlay])";
    const bodyOf = (selector: string) => {
      const rule = rules.find((candidate) => {
        const opening = candidate.indexOf("{");
        return opening !== -1 && candidate.slice(0, opening).split(/,\s*\n/).map((part) => part.trim()).includes(selector);
      });
      return rule ? rule.slice(rule.indexOf("{") + 1) : "";
    };
    for (const selector of [`[data-element-buttons-hover]:hover ${TOP_BUTTONS}`, `[data-element-buttons-pinned] ${TOP_BUTTONS}`]) {
      expect(bodyOf(selector), selector).toContain("opacity var(--lift-up)");
    }
    expect(bodyOf(TOP_BUTTONS)).toContain("opacity var(--lift-down)");
    // The attributes of an element that does not lift name the top buttons alone:
    // no rule moves, washes or shows anything else for them.
    const named = rules.filter((rule) => rule.includes("data-element-buttons-"));
    expect(named).toHaveLength(1);
    const selectors = named[0]!.slice(0, named[0]!.indexOf("{")).split(/,\s*\n/).map((part) => part.trim())
      .filter((part) => part.includes("data-element-buttons-"));
    for (const selector of selectors) expect(selector.endsWith(TOP_BUTTONS), selector).toBe(true);
  });

  it.each(samples)("shows %s as a preview at rest: no caption, no row, the feed element's height", (kind, make) => {
    setFeedShow("media-only");
    const value = make();
    const { container } = render(
      <ReadOnlyElementPreview element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" width={288} />,
    );
    const frame = frameIn(container);
    expect(frame).toHaveAttribute("data-element-preview");
    expect(frame).not.toHaveAttribute("data-element-preview-unfolded");
    expect(container.querySelector("[data-element-caption], [data-element-preview-collections], [data-element-preview-row-room], [data-element-preview-media-box]")).toBeNull();
    // The preview is the feed element at this width, as at rest in the feed: both
    // drawn as markup, so their styles read alike.
    const loaded = (markup: string) => {
      const drawn = frameIn(parse(markup));
      drawn.querySelectorAll("[loading]").forEach((node) => node.removeAttribute("loading"));
      return drawn;
    };
    const preview = loaded(renderToStaticMarkup(
      <ReadOnlyElementPreview element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" width={288} />,
    ));
    const feed = loaded(renderToStaticMarkup(
      <FeedShowContext.Provider value="media-only">
        <WithoutName>
          <ElementColumnWidthContext.Provider value={288}>
            <FeedElement element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} />
          </ElementColumnWidthContext.Provider>
        </WithoutName>
      </FeedShowContext.Provider>,
    ));
    expect(preview.innerHTML).toBe(feed.innerHTML);
    // Media that fills the element takes the box the feed reserves for it; a text
    // element takes its content's own height, as in the feed.
    expect(preview.style.height).toBe(kind === "a text post" ? "" : `${computeElementHeight(value, 288, null, "media-only")}px`);
  });
});

describe("Element without a preview: pending, missing, unreadable (SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Элемент без превью»)", () => {
  const COLUMN = 320;
  const ELEMENT_BORDER = 2;

  /// The element as the feed paints it, inside or outside a running preview pass.
  const tree = (value: LightElement, previewsPending: boolean, show: FeedShow = "elements") => (
    <PreviewsPendingContext.Provider value={previewsPending}>
      <FeedShowContext.Provider value={show}>
        <FeedElement element={value} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" onClick={vi.fn()} />
      </FeedShowContext.Provider>
    </PreviewsPendingContext.Provider>
  );
  const renderElement = (value: LightElement, previewsPending: boolean, show: FeedShow = "elements") =>
    render(tree(value, previewsPending, show));
  const markupOf = (value: LightElement, previewsPending: boolean) =>
    new DOMParser().parseFromString(renderToStaticMarkup(tree(value, previewsPending)), "text/html");

  /// A picture the index knows, before any preview of it exists: the row
  /// carries no manifest and no flag, exactly like one whose file is gone.
  const freshPicture = (overrides: Partial<LightElement> = {}) => element({
    element_kind: "media", url: null, title: "Strategist Index Elements",
    media_file: "Media/Strategist Index Elements.jpg", preview_manifest: null, ...overrides,
  });
  /// A picture whose preview is measured but whose file is not there to paint.
  const measuredPicture = () => element({
    element_kind: "media", url: null, title: "Tall", media_file: "Media/Tall.jpg",
    preview_manifest: JSON.stringify({
      kind: "image", primary_preview_path: null, width: 1200, height: 1600,
      preview_width: 480, preview_height: 640, tiles: [], overflow_count: 0,
    }),
  });
  const pendingFill = (container: ParentNode) =>
    container.querySelector("[data-element-graphic-surface] [data-element-preview-pending]");

  describe("image element", () => {
    it("names the picture and its file when no preview is coming", () => {
      const { container } = renderElement(freshPicture(), false);
      expect(screen.getByText("Strategist Index Elements")).toBeInTheDocument();
      expect(container.querySelector("[data-element-missing-media]"))
        .toHaveTextContent("Media/Strategist Index Elements.jpg");
      expect(pendingFill(container)).toBeNull();
    });

    it("draws a picture whose preview is being built as the skeleton fill, with no name and no file", () => {
      const { container } = renderElement(freshPicture(), true);
      const fill = pendingFill(container);
      expect(fill).not.toBeNull();
      expect(fill).toHaveClass("absolute", "inset-0", "bg-accent");
      const surface = container.querySelector("[data-element-graphic-surface]")!;
      expect(surface).toHaveTextContent("");
      expect(surface).toHaveAttribute("data-element-preview-geometry", "pending");
      expect(screen.queryByText("Strategist Index Elements")).not.toBeInTheDocument();
      expect(container.querySelector("[data-element-missing-media]")).toBeNull();
      expect(container.querySelector("[data-element-preview-unreadable]")).toBeNull();
    });

    it("keeps the unreadable wording while the pass runs: a broken file is a recorded fact", () => {
      const { container } = renderElement(freshPicture({ preview_unreadable: true }), true);
      expect(container.querySelector("[data-element-preview-unreadable]"))
        .toHaveTextContent("Preview file can’t be read");
      expect(screen.getByText("Strategist Index Elements")).toBeInTheDocument();
      expect(pendingFill(container)).toBeNull();
    });

    it("treats content held by iCloud as pending with no pass, and marks it with the cloud (Х6)", () => {
      vi.useFakeTimers();
      try {
        const { container } = renderElement(freshPicture({ content_in_cloud: true }), false);
        expect(pendingFill(container)).not.toBeNull();
        expect(container.querySelector("[data-element-missing-media]")).toBeNull();
        expect(screen.queryByText("Strategist Index Elements")).not.toBeInTheDocument();
        act(() => { vi.advanceTimersByTime(CLOUD_BADGE_DELAY_MS); });
        expect(container.querySelector("[data-element-cloud-badge]")).toHaveAttribute("title", CLOUD_STATE_LABEL);
      } finally {
        vi.useRealTimers();
      }
    });

    it("marks iCloud content and an unreadable preview in the search overlay's preview as in the feed (SPEC_SEARCH.md, «Строка результата»)", () => {
      vi.useFakeTimers();
      try {
        const cloud = render(
          <ReadOnlyElementPreview element={freshPicture({ content_in_cloud: true })} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" width={288} shadow="none" />,
        );
        expect(pendingFill(cloud.container)).not.toBeNull();
        act(() => { vi.advanceTimersByTime(CLOUD_BADGE_DELAY_MS); });
        expect(cloud.container.querySelector("[data-element-cloud-badge]")).toHaveAttribute("title", CLOUD_STATE_LABEL);
        cloud.unmount();

        const broken = render(
          <ReadOnlyElementPreview element={freshPicture({ preview_unreadable: true })} vaultPath={VAULT} thumbsRootPath="/tmp/thumbs" width={288} shadow="none" />,
        );
        expect(broken.container.querySelector("[data-element-preview-unreadable]"))
          .toHaveTextContent("Preview file can’t be read");
      } finally {
        vi.useRealTimers();
      }
    });

    it("paints the fill in exactly the box the named surface takes, the height the layout reserved", () => {
      const picture = measuredPicture();
      const pending = markupOf(picture, true).querySelector("[data-element-graphic-surface]");
      const missing = markupOf(picture, false).querySelector("[data-element-graphic-surface]");
      expect(pending?.querySelector("[data-element-preview-pending]")).not.toBeNull();
      expect(missing?.querySelector("[data-element-missing-media]")).not.toBeNull();
      expect(pending?.getAttribute("class")).toBe(missing?.getAttribute("class"));
      expect(pending?.getAttribute("style")).toBe(missing?.getAttribute("style"));
      const aspect = Number(/aspect-ratio:([0-9.]+)/.exec(pending?.getAttribute("style") ?? "")?.[1]);
      expect(aspect).toBe(0.75);
      expect(computeElementHeight(picture, COLUMN, null))
        .toBe(Math.round((COLUMN - ELEMENT_BORDER) / aspect) + ELEMENT_BORDER);
    });

    it("turns a preview file that fails to load into the fill while the pass runs, and back into the name after it", () => {
      const picture = element({ element_kind: "media", url: null, title: "Sunset", media_file: "Media/Sunset.jpg" });
      const { container, rerender } = renderElement(picture, true);
      fireEvent.error(container.querySelector("img")!);
      expect(pendingFill(container)).not.toBeNull();
      expect(screen.queryByText("Sunset")).not.toBeInTheDocument();

      rerender(tree(picture, false));
      expect(pendingFill(container)).toBeNull();
      expect(screen.getByText("Sunset")).toBeInTheDocument();
      expect(container.querySelector("[data-element-missing-media]")).toHaveTextContent("Media/Sunset.jpg");
    });
  });

  describe("post media", () => {
    const oneImagePost = () => element({
      element_kind: "article", title: "A post", url: null, body: "Words\n\n![](Media/one.jpg)",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "post.jpg", width: 800, height: 600,
        preview_width: 800, preview_height: 600,
        tiles: [{ source_path: "Media/one.jpg", preview_path: "post.preview-1.jpg",
          width: 800, height: 600, preview_width: 800, preview_height: 600,
          is_video: false, is_video_poster: false }],
        overflow_count: 0,
      }),
    });

    it("fills a post's picture slot while its preview is on the way, keeps the neutral surface otherwise", () => {
      const pending = renderElement(oneImagePost(), true);
      fireEvent.error(pending.container.querySelector("[data-element-graphic-surface] img")!);
      expect(pendingFill(pending.container)).not.toBeNull();
      expect(pending.container.querySelector("[data-preview-unavailable]")).toBeNull();
      expect(screen.getByText("A post")).toBeInTheDocument();
      pending.unmount();

      const missing = renderElement(oneImagePost(), false);
      fireEvent.error(missing.container.querySelector("[data-element-graphic-surface] img")!);
      expect(pendingFill(missing.container)).toBeNull();
      expect(missing.container.querySelector("[data-preview-unavailable]")).toHaveClass("bg-card");
    });

    it("treats a picture alike in both presentations before its preview exists (Е7)", () => {
      for (const show of ["elements", "media"] as const) {
        const pending = renderElement(freshPicture(), true, show);
        expect(pendingFill(pending.container)).not.toBeNull();
        expect(pending.container.querySelector("[data-element-missing-media]")).toBeNull();
        pending.unmount();

        const missing = renderElement(freshPicture(), false, show);
        expect(pendingFill(missing.container)).toBeNull();
        expect(missing.container.querySelector("[data-element-missing-media]"))
          .toHaveTextContent("Media/Strategist Index Elements.jpg");
        missing.unmount();
      }
    });
  });

  describe("gallery tiles", () => {
    const gallery = () => element({
      element_kind: "article", title: "Gallery", url: null, body: "Three pictures",
      preview_manifest: JSON.stringify({
        kind: "composite", primary_preview_path: "gallery.jpg", width: 1, height: 1,
        tiles: ["a", "b", "c"].map((name) => ({
          source_path: `Media/${name}.jpg`, preview_path: `${name}.jpg`, width: 800, height: 600,
          is_video: false, is_video_poster: false,
        })),
        overflow_count: 0,
      }),
    });
    const failEveryTile = (container: HTMLElement) => {
      for (const image of Array.from(container.querySelectorAll("[data-element-media-tile] img"))) {
        fireEvent.error(image);
      }
    };

    it("fills every tile whose preview is on the way, and only those", () => {
      const { container } = renderElement(gallery(), true);
      const tiles = Array.from(container.querySelectorAll("[data-element-media-tile]"));
      expect(tiles).toHaveLength(3);
      fireEvent.error(tiles[0]!.querySelector("img")!);
      expect(tiles[0]!.querySelector("[data-element-preview-pending]")).not.toBeNull();
      expect(tiles[1]!.querySelector("img")).not.toBeNull();
      failEveryTile(container);
      for (const tile of tiles) {
        expect(tile.querySelector("[data-element-preview-pending]")).toHaveClass("bg-accent");
        expect(tile.querySelector("[data-preview-unavailable]")).toBeNull();
      }
    });

    it("keeps the neutral tile surface when no preview is coming", () => {
      const { container } = renderElement(gallery(), false);
      failEveryTile(container);
      const tiles = Array.from(container.querySelectorAll("[data-element-media-tile]"));
      for (const tile of tiles) {
        expect(tile.querySelector("[data-element-preview-pending]")).toBeNull();
        expect(tile.querySelector("[data-preview-unavailable]")).toHaveClass("bg-card");
      }
    });
  });

  describe("video poster", () => {
    const freshVideo = () => element({
      element_kind: "media", url: null, title: "Clip", media_file: "Media/clip.mp4", preview_manifest: null,
    });

    it("fills a video whose poster is being built, keeping its play badge and its envelope", () => {
      const { container } = renderElement(freshVideo(), true);
      const surface = container.querySelector("[data-element-graphic-surface]")!;
      expect(pendingFill(container)).not.toBeNull();
      expect(surface).toHaveAttribute("data-element-preview-geometry", "pending");
      expect(surface.querySelector("svg")).not.toBeNull();
      expect(screen.queryByText("Clip")).not.toBeInTheDocument();
    });

    it("leaves a video without a poster on its own surface when no poster is coming", () => {
      const { container } = renderElement(freshVideo(), false);
      expect(pendingFill(container)).toBeNull();
      expect(container.querySelector("[data-element-graphic-surface] svg")).not.toBeNull();
    });

    it("fills the slot once every poster candidate has failed during the pass", () => {
      const video = element({
        element_kind: "media", url: null, title: "Clip", media_file: "Media/clip.mp4",
        preview_manifest: JSON.stringify({
          kind: "video_poster", primary_preview_path: "clip.jpg", width: 1280, height: 720,
          preview_width: 640, preview_height: 360,
          tiles: [{ source_path: "Media/clip.mp4", preview_path: "clip.preview-1.jpg", width: 1280,
            height: 720, preview_width: 640, preview_height: 360, is_video: true, is_video_poster: true }],
          overflow_count: 0,
        }),
      });
      const { container } = renderElement(video, true);
      expect(pendingFill(container)).toBeNull();
      let poster = container.querySelector("[data-feed-video-poster]");
      while (poster) {
        fireEvent.error(poster);
        poster = container.querySelector("[data-feed-video-poster]");
      }
      expect(pendingFill(container)).not.toBeNull();
    });
  });

  describe("link thumbnail", () => {
    const pageLink = () => element({
      element_kind: "link", title: "A page", url: "https://example.com/page",
      preview_manifest: JSON.stringify({
        kind: "image", primary_preview_path: "page.jpg", width: 1200, height: 630,
        preview_width: 600, preview_height: 315,
        tiles: [{ source_path: "https://example.com/og.jpg", preview_path: "page.preview-1.jpg",
          width: 1200, height: 630, preview_width: 600, preview_height: 315,
          is_video: false, is_video_poster: false }],
        overflow_count: 0,
      }),
    });

    it("holds the picture's slot with the fill above the text while the picture is on the way", () => {
      const { container } = renderElement(pageLink(), true);
      fireEvent.error(container.querySelector("img")!);
      const surface = container.querySelector("[data-element-graphic-surface]");
      // The page picture's own shape, as any picture's.
      expect(surface).toHaveStyle({ aspectRatio: `${600 / 315}` });
      expect(surface?.querySelector("[data-element-preview-pending]")).not.toBeNull();
      expect(surface).toHaveTextContent("");
      expect(screen.getByText("A page")).toBeInTheDocument();
    });

    it("keeps the slot the layout reserved when no picture is coming, and says so in it", () => {
      const { container } = renderElement(pageLink(), false);
      fireEvent.error(container.querySelector("img")!);
      const surface = container.querySelector("[data-element-graphic-surface]");
      expect(surface).not.toBeNull();
      expect(surface?.querySelector("[data-element-preview-pending]")).toBeNull();
      expect(screen.getAllByText("A page").length).toBeGreaterThan(0);
    });

    it("stays compact without a manifest even during the pass: the layout reserved no slot", () => {
      const link = element({ element_kind: "link", title: "Bare page", url: "https://example.com/bare" });
      const { container } = renderElement(link, true);
      expect(container.querySelector("[data-element-graphic-surface]")).toBeNull();
      expect(computeElementHeight(link, COLUMN, null)).toBe(ELEMENT_HOVER_ACTION_MIN_HEIGHT);
    });
  });
});

describe("the name's line and the switches of the text parts (SPEC_FEED_DISPLAY.md, Д32; SPEC_ELEMENT_UNIFIED.md, Е17)", () => {
  const COLUMN = 320;
  const ALL_PARTS = EVERY_TEXT_PARTS.find((parts) => parts.name && parts.headingAndText && parts.author)!;
  const menuProps = {
    tags: [],
    onToggleTag: vi.fn(),
    onCreateAndAssign: vi.fn(),
    onRequestRename: vi.fn(),
    onRequestDelete: vi.fn(),
  };

  it.each(NAMED_ELEMENTS)("reserves exactly what %s paints in every choice of parts", (_kind, make) => {
    for (const parts of EVERY_TEXT_PARTS) {
      expect(paintElement(make(), "elements", COLUMN, COUNTED_FONT, parts).height)
        .toBe(computeElementHeight(make(), COLUMN, countedWordWidths(make()), "elements", parts));
    }
  });

  it.each(NAMED_ELEMENTS)("paints of %s the name first, then the heading, the text and the author", (_kind, make) => {
    const name = make().slug.slice(make().slug.lastIndexOf("/") + 1);
    for (const parts of EVERY_TEXT_PARTS) {
      const first = paintElement(make(), "elements", COLUMN, COUNTED_FONT, parts).text[0];
      expect(first?.node.hasAttribute("data-element-name") ?? false).toBe(parts.name);
      if (parts.name) expect(first?.node.textContent).toBe(name);
    }
  });

  it("stands the name 10px over the heading under it, letter to letter 14 (Д25)", () => {
    const note = NAMED_ELEMENTS[3][1]();
    const { text } = paintElement(note, "elements", COLUMN, COUNTED_FONT, ALL_PARTS);
    expect(text.map((box) => box.node.textContent)).toEqual(["Notes 2026-12-05", "Sunset in Tokyo", "Evening light over the bay."]);
    const [name, heading] = text;
    expect(heading!.top - (name!.top + name!.height)).toBe(10);
    expect(name!.node.hasAttribute("data-element-name")).toBe(true);
  });

  it("says the name in the lift's caption of Text on Hover, first", () => {
    const picture = NAMED_ELEMENTS[2][1]();
    const markup = renderToStaticMarkup(
      <FeedShowContext.Provider value="media">
        <FeedTextPartsContext.Provider value={ALL_PARTS}>
          <FeedElement element={picture} vaultPath={VAULT} onClick={vi.fn()} {...menuProps} />
        </FeedTextPartsContext.Provider>
      </FeedShowContext.Provider>,
    );
    const caption = new DOMParser().parseFromString(markup, "text/html").querySelector("[data-element-caption]");
    expect(caption?.querySelector("[data-element-name]")?.textContent).toBe("IMG_0042");
  });
});

