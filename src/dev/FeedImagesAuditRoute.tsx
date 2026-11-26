import { useCallback, useEffect, useMemo, useState } from "react";
import { Grid } from "@/components/Grid";
import type { LightElement } from "@/types";

/// The feed of `bun run test:feed-images` (scripts/feed-images-audit.mjs;
/// SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка картинок при прокрутке»): the
/// real Grid over elements whose every picture has an address of its own, as in
/// a space. The engine keeps a picture by its address, so a feed of six
/// shared pictures (the route of test:feed-scroll) prepares each of them once
/// and can never show a picture that is late.
///
/// The audit's server answers every `/thumbs/c<element>_<shape>.jpg` with the one
/// bright JPEG of that shape (scripts/fixtures/feed-images), so a slot without
/// its picture is told from a slot with one by its brightness in the dark
/// theme.

const AUDIT_ELEMENT_COUNT = 800;
/// The feed arrives by pages as in the app (`GRID_PAGE_SIZE` in App.tsx): the
/// first page, then the next one each time the feed asks for it. A page
/// added to the end must leave the elements on the page as they were.
const AUDIT_PAGE_SIZE = 200;

/// The audit holds a page the feed asked for and gives it when it chooses
/// (scenario "page" of scripts/feed-images-audit.mjs): the page then arrives
/// while the scroll has slowed down after a fling.
interface FeedImagesAuditPages {
  hold: boolean;
  /** Gives the page held. False when the feed has asked for none. */
  release: () => boolean;
}

declare global {
  interface Window {
    __feedImagesAuditPages?: FeedImagesAuditPages;
  }
}
const AUDIT_VAULT_PATH = "/tmp/mine-feed-images-audit";
/// Not empty, so the feed works as it does in the app: an empty root turns
/// off whatever the feed does with the previews' folder.
const AUDIT_THUMBS_ROOT = "/thumbs";
const AUDIT_SAVED_AT = "2026-05-24T00:00:00.000Z";

/// The shapes of a 640 px preview: the name of the fixture, its size.
const PREVIEW_SHAPES = [
  ["wide", 640, 360],
  ["land", 640, 480],
  ["square", 640, 640],
  ["port", 480, 640],
  ["tall", 426, 640],
] as const;

const AUDIT_BODIES = [
  "A compact article element with enough text to exercise normal feed wrapping.",
  "A taller research note. It uses repeated prose, different word lengths and predictable text so the route produces real masonry height variation.",
  "Short reference.",
] as const;

/// The address of a source. Nothing serves it: the feed paints previews only.
function forbiddenSource(index: number): string {
  return `/__mine_forbidden_source__/original-${index}.png`;
}

function baseElement(index: number): LightElement {
  return {
    id: 100_000 + index,
    slug: `feed-images-audit-${index}`,
    element_kind: "article",
    frontmatter_type: "article",
    title: `Element ${index + 1}`,
    content_heading: null,
    display_title: null,
    fallback_label: `Element ${index + 1}`,
    url: `https://example.test/feed-images-audit/${index}`,
    media_file: null,
    thumbnail: null,
    saved_at: AUDIT_SAVED_AT,
    width: null,
    height: null,
    author: null,
    body: "",
    preview_text: null,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    feed_playback: null,
    search_match: null,
    collections: [],
  };
}

function pictureElement(index: number): LightElement {
  const [shape, width, height] = PREVIEW_SHAPES[index % PREVIEW_SHAPES.length]!;
  return {
    ...baseElement(index),
    element_kind: "media",
    frontmatter_type: "image",
    title: null,
    fallback_label: `Picture ${index + 1}`,
    url: null,
    media_file: forbiddenSource(index),
    width: width * 2,
    height: height * 2,
    preview_manifest: JSON.stringify({
      kind: "media",
      primary_preview_path: `c${index}_${shape}.jpg`,
      width: width * 2,
      height: height * 2,
      preview_width: width,
      preview_height: height,
      tiles: [],
      overflow_count: 0,
    }),
  };
}

function articleWithPicture(index: number): LightElement {
  const [shape, width, height] = PREVIEW_SHAPES[index % 2]!;
  const previewPath = `c${index}_${shape}.jpg`;
  const source = forbiddenSource(index);
  const body = AUDIT_BODIES[index % AUDIT_BODIES.length]!;
  return {
    ...baseElement(index),
    body,
    preview_text: body,
    first_image: source,
    media_urls: JSON.stringify([source]),
    media_dimensions: JSON.stringify({ [source]: [width * 2, height * 2] }),
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: previewPath,
      width: width * 2,
      height: height * 2,
      preview_width: width,
      preview_height: height,
      tiles: [{
        source_path: source,
        preview_path: previewPath,
        width: width * 2,
        height: height * 2,
        preview_width: width,
        preview_height: height,
        is_video: false,
        is_video_poster: false,
      }],
      overflow_count: 0,
    }),
  };
}

function articleWithTiles(index: number): LightElement {
  const body = AUDIT_BODIES[index % AUDIT_BODIES.length]!;
  const tiles = Array.from({ length: 4 }, (_, tile) => ({
    source_path: forbiddenSource(index * 10 + tile),
    preview_path: `c${index}_tile.preview-${tile}.jpg`,
    width: 960,
    height: 960,
    preview_width: 320,
    preview_height: 320,
    is_video: false,
    is_video_poster: false,
  }));
  return {
    ...baseElement(index),
    body,
    preview_text: body,
    first_image: tiles[0]!.source_path,
    media_urls: JSON.stringify(tiles.map((tile) => tile.source_path)),
    media_dimensions: JSON.stringify(
      Object.fromEntries(tiles.map((tile) => [tile.source_path, [960, 960]])),
    ),
    preview_manifest: JSON.stringify({
      kind: "composite",
      primary_preview_path: tiles[0]!.preview_path,
      width: 960,
      height: 960,
      preview_width: 640,
      preview_height: 640,
      tiles,
      overflow_count: 0,
    }),
  };
}

function textElement(index: number): LightElement {
  const body = Array.from(
    { length: 1 + (index % 4) },
    () => AUDIT_BODIES[index % AUDIT_BODIES.length]!,
  ).join(" ");
  return { ...baseElement(index), body, preview_text: body };
}

/// Six picture elements, two articles with a picture, one with four tiles and
/// one of text in every ten.
function makeAuditElement(index: number): LightElement {
  const kind = index % 10;
  if (kind <= 5) return pictureElement(index);
  if (kind <= 7) return articleWithPicture(index);
  if (kind === 8) return articleWithTiles(index);
  return textElement(index);
}

function noop() {
  return undefined;
}

export function FeedImagesAuditRoute() {
  const allElements = useMemo(
    () => Array.from({ length: AUDIT_ELEMENT_COUNT }, (_, index) => makeAuditElement(index)),
    [],
  );
  const [loadedCount, setLoadedCount] = useState(AUDIT_PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);
  const elements = useMemo(() => allElements.slice(0, loadedCount), [allElements, loadedCount]);
  const [pages] = useState(() => {
    let held: (() => void) | null = null;
    const give = () => {
      setLoadedCount((count) => Math.min(AUDIT_ELEMENT_COUNT, count + AUDIT_PAGE_SIZE));
      setLoadingMore(false);
    };
    return {
      control: {
        hold: false,
        release: () => {
          const page = held;
          held = null;
          page?.();
          return page !== null;
        },
      } satisfies FeedImagesAuditPages,
      // The page comes in a task of its own, as the answer of a command does.
      request: (control: FeedImagesAuditPages) => {
        if (control.hold) held = give;
        else setTimeout(give, 0);
      },
    };
  });
  useEffect(() => {
    window.__feedImagesAuditPages = pages.control;
    return () => {
      delete window.__feedImagesAuditPages;
    };
  }, [pages]);
  const loadMore = useCallback(() => {
    setLoadingMore(true);
    pages.request(pages.control);
  }, [pages]);

  return (
    <main
      className="h-screen w-screen overflow-hidden bg-background text-foreground"
      data-feed-images-audit-route=""
      data-feed-images-audit-element-count={elements.length}
    >
      <Grid
        elements={elements}
        hasMoreElements={loadedCount < AUDIT_ELEMENT_COUNT}
        loadingMoreElements={loadingMore}
        onLoadMoreElements={loadMore}
        vaultPath={AUDIT_VAULT_PATH}
        thumbsRootPath={AUDIT_THUMBS_ROOT}
        tags={[]}
        currentTag={undefined}
        scrollToTop={0}
        keyboardNavigationDisabled
        onElementClick={noop}
        onToggleTag={noop}
        onCreateAndAssign={noop}
        onLoadElementTags={async () => new Map()}
        onBatchSetTag={noop}
        onCreateAndAssignBatch={noop}
        onPrepareDeleteSelectedElements={async (slugs) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })}
        onDeleteSelectedElements={async () => undefined}
        onMergeSelectedElements={noop}
        onRequestRename={noop}
        onRequestDelete={noop}
      />
    </main>
  );
}
