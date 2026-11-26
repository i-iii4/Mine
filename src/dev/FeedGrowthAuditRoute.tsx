import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Grid } from "@/components/Grid";
import { feedElementIds } from "@/components/grid/feedIndex";
import { reconcileElements } from "@/lib/elementIdentity";
import { prepareArrivingElements } from "@/lib/layoutGeneration";
import type { DeleteElementsPlan, LightElement, TagCount } from "@/types";

/// The feed of `bun run test:feed-growth` (scripts/feed-growth-audit.mjs;
/// SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты»): the real Grid
/// over a list the audit grows and changes the way the app does, and the time
/// the page works on each change without a break.
///
/// The list changes by the app's own two updates (src/App.tsx): a page that
/// arrives is appended past the elements already held, and a row that arrives
/// changed replaces its element through `reconcileElements`. Both are timed with
/// the feed's work on them. A page's rows are read when the page arrives,
/// in the task before the list changes (`prepareArrivingElements`, as in
/// `loadNextPage`): `arrivePage` times that reading apart.

/// What one change of the list cost the page, in milliseconds.
export interface FeedGrowthMeasure {
  /// The app's update of the list: the new array.
  listMs: number;
  /// The feed on the new list: its render and every effect of it.
  feedMs: number;
}

export interface FeedGrowthAuditHandle {
  /// Shows the first `count` elements as a feed just read: every element anew.
  load: (count: number) => void;
  /// Keeps the first `count` elements as they are and drops the rest.
  truncate: (count: number) => void;
  /// The next `count` elements arrive as a page of the feed: the app reads
  /// their rows (`prepareArrivingElements`). Resolves to the milliseconds of
  /// that reading; `appendPage` then adds this page.
  arrivePage: (count: number) => number;
  /// The next `count` elements, the page that arrived when there is one, are
  /// added to the list.
  appendPage: (count: number) => FeedGrowthMeasure;
  /// The row of the element at `index` arrives changed: its preview is built,
  /// or lost again when it was built.
  changeElement: (index: number) => FeedGrowthMeasure;
  loaded: () => number;
}

declare global {
  interface Window {
    __MINE_FEED_GROWTH_AUDIT__?: FeedGrowthAuditHandle;
  }
}

const AUDIT_VAULT_PATH = "/tmp/mine-feed-growth-audit";
const AUDIT_SAVED_AT = "2026-05-24T00:00:00.000Z";
const FIRST_ID = 500_000;
/// The pictures of the feed scroll audit (public/feed-scroll-audit): what a
/// element paints is not what this audit measures.
const PICTURES = Array.from({ length: 6 }, (_, index) => `/feed-scroll-audit/audit-${index}.svg`);
/// The shapes of a 640 px preview.
const PREVIEW_SHAPES = [
  [640, 360],
  [640, 480],
  [640, 640],
  [480, 640],
  [426, 640],
] as const;

const WORDS = [
  "archive", "notes", "on", "the", "quiet", "design", "of", "everyday", "tools", "and", "a", "study",
  "in", "contrast", "between", "paper", "screens", "light", "typography", "margins", "rhythm", "for",
  "reading", "longer", "texts", "collected", "references", "about", "architecture", "furniture",
  "photography", "printing", "заметки", "о", "форме", "и", "материале", "свет", "тень", "ритм",
  "страницы", "длинный", "текст", "короткая", "подпись", "коллекция", "ссылок", "по", "теме",
] as const;

/// The same words for the same element on every run.
function words(seed: number, count: number): string {
  let state = (seed * 2654435761) >>> 0;
  const picked: string[] = [];
  for (let index = 0; index < count; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    picked.push(WORDS[state % WORDS.length]!);
  }
  return picked.join(" ");
}

function baseElement(index: number): LightElement {
  return {
    id: FIRST_ID + index,
    slug: `feed-growth-audit-${index}`,
    element_kind: "article",
    frontmatter_type: "article",
    title: null,
    content_heading: null,
    display_title: null,
    fallback_label: `Element ${index + 1}`,
    url: null,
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

/// A picture with a file of its own. `built` is whether its preview exists:
/// without it the element stands on the envelope of the size its row declares.
function pictureElement(index: number, built: boolean): LightElement {
  const [width, height] = PREVIEW_SHAPES[index % PREVIEW_SHAPES.length]!;
  const picture = PICTURES[index % PICTURES.length]!;
  return {
    ...baseElement(index),
    element_kind: "media",
    frontmatter_type: "image",
    media_file: `/__mine_forbidden_source__/original-${index}.png`,
    // The row declares the source's size, which is not the preview's shape.
    width: 1600,
    height: 1200,
    preview_manifest: built
      ? JSON.stringify({
          kind: "image",
          primary_preview_path: picture,
          width: 1600,
          height: 1200,
          preview_width: width,
          preview_height: height,
          tiles: [],
          overflow_count: 0,
        })
      : null,
  };
}

/// A saved page: its picture, title and description.
function linkElement(index: number): LightElement {
  const [width, height] = PREVIEW_SHAPES[index % 2]!;
  const picture = PICTURES[index % PICTURES.length]!;
  return {
    ...baseElement(index),
    element_kind: "link",
    frontmatter_type: "link",
    title: words(index, 3 + (index % 9)),
    url: `https://example.test/feed-growth-audit/${index}`,
    preview_text: words(index + 1, 12 + (index % 30)),
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: picture,
      width: width * 2,
      height: height * 2,
      preview_width: width,
      preview_height: height,
      tiles: [],
      overflow_count: 0,
    }),
  };
}

/// An article: its title and text, every third one with a picture.
function articleElement(index: number): LightElement {
  const text = words(index + 2, 30 + (index % 35));
  const source = `/__mine_forbidden_source__/original-${index}.png`;
  const picture = PICTURES[index % PICTURES.length]!;
  const withPicture = index % 3 === 0;
  return {
    ...baseElement(index),
    title: words(index, 4 + (index % 8)),
    author: index % 2 === 0 ? "Mine audit" : null,
    body: text,
    preview_text: text,
    first_image: withPicture ? source : null,
    preview_manifest: withPicture
      ? JSON.stringify({
          kind: "image",
          primary_preview_path: picture,
          width: 1200,
          height: 800,
          preview_width: 640,
          preview_height: 426,
          tiles: [{
            source_path: source,
            preview_path: picture,
            width: 1200,
            height: 800,
            preview_width: 640,
            preview_height: 426,
            is_video: false,
            is_video_poster: false,
          }],
          overflow_count: 0,
        })
      : null,
  };
}

/// A post: its author, its text and, in every second one, four pictures.
function postElement(index: number): LightElement {
  const text = words(index + 3, 10 + (index % 40));
  const tiles = Array.from({ length: 4 }, (_, tile) => ({
    source_path: `/__mine_forbidden_source__/original-${index}-${tile}.png`,
    preview_path: PICTURES[(index + tile) % PICTURES.length]!,
    width: 960,
    height: 960,
    preview_width: 320,
    preview_height: 320,
    is_video: false,
    is_video_poster: false,
  }));
  return {
    ...baseElement(index),
    title: `Post ${index + 1}`,
    url: `https://x.com/mine/status/${1_000_000 + index}`,
    author: "Mine audit",
    body: text,
    preview_text: text,
    preview_manifest: index % 2 === 0
      ? JSON.stringify({
          kind: "composite",
          primary_preview_path: tiles[0]!.preview_path,
          width: 960,
          height: 960,
          preview_width: 640,
          preview_height: 640,
          tiles,
          overflow_count: 0,
        })
      : null,
  };
}

/// Whether the element at `index` is a picture: the elements `changeElement` changes.
function isPictureIndex(index: number): boolean {
  return index % 20 < 10;
}

/// Ten pictures, five saved pages, three articles and two posts in every
/// twenty: the mix of the spaces AUDIT_PERFORMANCE.md measured (раздел 2).
function makeAuditElement(index: number, built = true): LightElement {
  const kind = index % 20;
  if (kind < 10) return pictureElement(index, built);
  if (kind < 15) return linkElement(index);
  if (kind < 18) return articleElement(index);
  return postElement(index);
}

// What the feed is given besides its list stays the same from render to
// render, as in the app: a list or a function made anew on every render
// reaches every element on the page and draws each of them again, which is the
// route's work, not the feed's (AUDIT_PERFORMANCE.md, З2).
const NO_TAGS: TagCount[] = [];

function noop() {
  return undefined;
}

async function noElementTags(): Promise<Map<string, string[]>> {
  return new Map();
}

async function wholeDeletePlan(slugs: string[]): Promise<DeleteElementsPlan> {
  return { slugs, markdown_files: [], unused_media: [], shared_media: [] };
}

async function deleteNothing() {
  return undefined;
}

export function FeedGrowthAuditRoute() {
  const [elements, setElements] = useState<LightElement[]>([]);
  const elementsRef = useRef(elements);
  elementsRef.current = elements;
  /// The page `arrivePage` read, until `appendPage` adds it.
  const arrivedRef = useRef<LightElement[] | null>(null);

  useEffect(() => {
    /// The `count` rows after the ones the feed holds.
    const nextPage = (count: number): LightElement[] => {
      const from = elementsRef.current.length;
      return Array.from({ length: count }, (_, index) => makeAuditElement(from + index));
    };
    /// The time of `update` on the list held now, then of the feed on its
    /// result: `flushSync` returns after the render and every effect of it.
    const measured = (update: (current: LightElement[]) => LightElement[]): FeedGrowthMeasure => {
      const started = performance.now();
      const next = update(elementsRef.current);
      const listed = performance.now();
      flushSync(() => setElements(next));
      return { listMs: listed - started, feedMs: performance.now() - listed };
    };
    window.__MINE_FEED_GROWTH_AUDIT__ = {
      load: (count) => {
        flushSync(() => setElements(Array.from({ length: count }, (_, index) => makeAuditElement(index))));
      },
      truncate: (count) => {
        flushSync(() => setElements((current) => current.slice(0, count)));
      },
      // The app's page as it arrives (src/App.tsx, `loadNextPage`): its rows
      // are read in the task of the answer, before the list changes.
      arrivePage: (count) => {
        const page = nextPage(count);
        const started = performance.now();
        prepareArrivingElements(page);
        arrivedRef.current = page;
        return performance.now() - started;
      },
      // The app's append of a page (src/App.tsx, `loadNextPage`): the rows
      // the feed does not hold yet, after the ones it holds.
      appendPage: (count) => {
        const arrived = arrivedRef.current;
        arrivedRef.current = null;
        const fresh = nextPage(count);
        const page = arrived !== null && arrived.length === count && arrived[0]?.id === fresh[0]?.id ? arrived : fresh;
        return measured((current) => {
          const seen = feedElementIds(current);
          const appended = page.filter((row) => !seen.has(row.id));
          return appended.length > 0 ? [...current, ...appended] : current;
        });
      },
      // The app's update by a changed row (src/App.tsx, the queue of preview
      // rows): the row replaces its element, every other element stays the object
      // it was.
      changeElement: (index) => {
        const element = elementsRef.current[index];
        if (!element || !isPictureIndex(index)) throw new Error(`No picture element at ${index}`);
        const row = makeAuditElement(index, element.preview_manifest === null);
        const replacements = new Map([[row.slug, row]]);
        return measured((current) => reconcileElements(
          current,
          current.map((element) => replacements.get(element.slug) ?? element),
        ));
      },
      loaded: () => elementsRef.current.length,
    };
    return () => {
      delete window.__MINE_FEED_GROWTH_AUDIT__;
    };
  }, []);

  return (
    <main
      className="h-screen w-screen overflow-hidden bg-background text-foreground"
      data-feed-growth-audit-route=""
      data-feed-growth-audit-element-count={elements.length}
    >
      <Grid
        elements={elements}
        vaultPath={AUDIT_VAULT_PATH}
        thumbsRootPath=""
        tags={NO_TAGS}
        currentTag={undefined}
        scrollToTop={0}
        keyboardNavigationDisabled
        onElementClick={noop}
        onToggleTag={noop}
        onCreateAndAssign={noop}
        onLoadElementTags={noElementTags}
        onBatchSetTag={noop}
        onCreateAndAssignBatch={noop}
        onPrepareDeleteSelectedElements={wholeDeletePlan}
        onDeleteSelectedElements={deleteNothing}
        onMergeSelectedElements={noop}
        onRequestRename={noop}
        onRequestDelete={noop}
      />
    </main>
  );
}
