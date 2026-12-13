// The stand of the element opening check (`bun run test:element-open`,
// scripts/element-open-audit.mjs; SPEC_READING_MODE.md, Ч0.5): one element of the
// feed, a light element with the start of an article of 100 KB, and the open
// element as the app draws it, `DetailView` under a Suspense boundary, loaded
// ahead of the first opening the way the app loads it (`useDetailPreload`,
// once the stand's element is painted, as the feed's first elements are).
// A press of the element opens it over a made-up backend that answers with the
// whole note, as a file read from the disk through the IPC does: serialized
// and parsed, in a task of its own after the one that asked. Every frame
// from the press is recorded: when the element showed the start of the
// article down past the bottom of its view, when the whole article, in the
// reading surface or in the editor, and where the text that showed first
// stands (SPEC_READING_MODE.md, Ч0.7). `?surface=reading` opens the element
// in the reading surface, as a note that cannot be edited opens (the editor
// switched off, SPEC_EDITING.md, Л1.2); the page then scrolls the article in
// the frame after its start showed and records the scroll while the rest of
// the article comes. `?content=picture` opens a note of one picture instead
// (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ8): a light element as the feed's row holds a
// note that is not an article (its text not carried), a photo of 3000 × 4000
// with its preview, and the whole note, the picture's embed alone; every frame
// records where the picture's frame stands and whether a layer of the picture
// is drawn in it. The check builds this page for production; no dev route
// leads to it.

import { Suspense, useEffect, useState } from "react";
import { DndContext } from "@dnd-kit/core";
import { DetailView, useDetailPreload, whenDetailPreloaded } from "@/components/DetailView";
import { NoteEditingSwitch } from "@/components/editing/noteEditingSwitch";
import { reportElementsRendered, scheduleAfterNextPaint } from "@/lib/startup";
import type { IndexedElement, LightElement } from "@/types";
import { ELEMENT_OPEN_ARTICLE_END, ELEMENT_OPEN_ARTICLE_TITLE, elementOpenArticle } from "./elementOpenArticle";

/** The article's size: the limit of the check is given for an article of
 *  100 KB (AUDIT_PERFORMANCE.md, раздел 3, «Открытие элемента»). */
const ARTICLE_BYTES = 100 * 1024;
/** How much of its text the feed's light element carries: the index cuts it at
 *  `LIGHT_ELEMENT_BODY_PREVIEW_CHARS` (storage/index.rs). */
const LIGHT_BODY_CHARS = 220;
const SLUG = "Elements/A long article";
const BODY = elementOpenArticle(ARTICLE_BYTES);

const SHARED = {
  id: 1,
  slug: SLUG,
  element_kind: "article",
  title: null,
  content_heading: null,
  display_title: ELEMENT_OPEN_ARTICLE_TITLE,
  fallback_label: "A long article",
  url: "https://example.test/a-long-article",
  media_file: null,
  media_file_origin: null,
  video_covers: {},
  thumbnail: null,
  saved_at: "2026-11-15T10:00:00Z",
  width: null,
  height: null,
  author: null,
  preview_text: null,
  first_image: null,
  media_urls: null,
  media_dimensions: null,
  preview_manifest: null,
  feed_playback: null,
} as const;

/** The element as the feed holds it. */
const LIGHT_ELEMENT: LightElement = {
  ...SHARED,
  body: BODY.slice(0, LIGHT_BODY_CHARS),
  search_match: null,
  collections: [],
};

/** The element as its file gives it. */
const WHOLE_ELEMENT: IndexedElement = {
  ...SHARED,
  description: null,
  source: null,
  body: BODY,
  body_hash: "hash-1",
  thumb_format: null,
  thumb_mtime: 0,
  related_notes: [],
  origin: null,
  index_warning: null,
  tags: [],
};

/** The note of one picture (`?content=picture`): a photo of 3000 × 4000, its
 *  preview of 450 × 600, and a text that is the picture's embed alone. */
export const PICTURE_FILE = "Media/A photo.jpg";
export const PICTURE_PREVIEW = "Elements/A photo.jpg";
export const PICTURE_SIZE = { width: 3000, height: 4000 } as const;
export const PICTURE_PREVIEW_SIZE = { width: 450, height: 600 } as const;
const PICTURE_SLUG = "Elements/A photo";
const PICTURE_BODY = "![[A photo.jpg]]\n";
const PICTURE_SHARED = {
  ...SHARED,
  slug: PICTURE_SLUG,
  element_kind: "media",
  display_title: null,
  fallback_label: "A photo",
  url: null,
  media_file: PICTURE_FILE,
  media_file_origin: "body",
  width: PICTURE_SIZE.width,
  height: PICTURE_SIZE.height,
  preview_manifest: JSON.stringify({
    kind: "image",
    primary_preview_path: PICTURE_PREVIEW,
    width: PICTURE_SIZE.width,
    height: PICTURE_SIZE.height,
    preview_width: PICTURE_PREVIEW_SIZE.width,
    preview_height: PICTURE_PREVIEW_SIZE.height,
    tiles: [{
      source_path: PICTURE_FILE,
      preview_path: PICTURE_PREVIEW,
      width: PICTURE_SIZE.width,
      height: PICTURE_SIZE.height,
      preview_width: PICTURE_PREVIEW_SIZE.width,
      preview_height: PICTURE_PREVIEW_SIZE.height,
    }],
  }),
} as const;

/** The picture's note as the feed holds it: the feed's row carries the start
 *  of every note's text (storage/element_queries.rs, `grid_row_columns_sql`;
 *  SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ8), so the first frame draws the embed. */
const PICTURE_LIGHT_ELEMENT: LightElement = {
  ...PICTURE_SHARED,
  body: PICTURE_BODY,
  search_match: null,
  collections: [],
};

/** The picture's note as its file gives it. */
const PICTURE_WHOLE_ELEMENT: IndexedElement = {
  ...PICTURE_SHARED,
  description: null,
  source: null,
  body: PICTURE_BODY,
  body_hash: "hash-picture",
  thumb_format: null,
  thumb_mtime: 0,
  related_notes: [],
  origin: null,
  index_warning: null,
  tags: [],
};

/** What the stand opens (`?content=`). */
type OpenContent = "article" | "picture";

function openContent(): OpenContent {
  return new URLSearchParams(window.location.search).get("content") === "picture" ? "picture" : "article";
}

/** The elements of the content the stand opens. */
function contentElements(content: OpenContent): { light: LightElement; whole: IndexedElement } {
  return content === "picture"
    ? { light: PICTURE_LIGHT_ELEMENT, whole: PICTURE_WHOLE_ELEMENT }
    : { light: LIGHT_ELEMENT, whole: WHOLE_ELEMENT };
}

/** How far the reading surface scrolls in the frame after its start showed,
 *  px: less than a screen, so the start still shows. */
const READING_SCROLL_PX = 120;

/** One frame after the press. */
interface OpenFrame {
  /** When the frame began, when its layout was done (read in the frame's
   *  callback, which lays the page out) and when its drawing was done (a
   *  task queued from the callback, which runs after the frame and after the
   *  tasks queued before it), ms from the press. */
  at: number;
  laidOut: number;
  drawn: number;
  /** The element shows the article's start, from the whole note, down past
   *  the bottom of its view: in the reading surface or in the editor. */
  visible: boolean;
  /** The whole article stands in the reading surface. */
  article: boolean;
  /** The editor holds the note. */
  editor: boolean;
  /** Where the text that showed at the bottom of the view in the first
   *  frame with the start stands now, px from the top of the view, and
   *  how far the view is scrolled; `null` before that frame and once the
   *  text is gone (the editor took its place). */
  watchedTop: number | null;
  scrollTop: number | null;
  /** The picture's frame, px in the window, and whether a layer of the picture
   *  is drawn in it (`?content=picture`); `null` and false without one. */
  picture: { top: number; left: number; width: number; height: number } | null;
  pictureDrawn: boolean;
}

/** What the check reads from the page. */
interface ElementOpenRecord {
  /** The size of the article's body in bytes of UTF-8. */
  bytes: number;
  /** The commands asked of the backend, in order, and those it does not know. */
  calls: string[];
  unknown: string[];
  /** Whether the open element's parts of the build were loaded before the press. */
  loadedBeforePress: boolean | null;
  /** The surface the element opens in. */
  surface: "editor" | "reading";
  /** What the element is: the article or the note of one picture. */
  content: OpenContent;
  /** The frames from the press until the editor held the note, or, in the
   *  reading surface, until the whole article stood. */
  frames: OpenFrame[];
  /** How far the reading surface was scrolled, px. */
  scrolled: number | null;
  /** Whether the recording is over. */
  done: boolean;
}

interface ElementOpenWindow {
  __TAURI_INTERNALS__?: Record<string, unknown>;
  __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown;
  __elementOpen?: ElementOpenRecord;
}

/** What crosses Tauri's IPC is serialized there and parsed on the other
 *  side: the made-up backend does the same work in the page, so the opening
 *  pays for the note what the app pays. */
function throughIpc<T>(value: T): T {
  if (value === undefined) return value;
  // The value is the command's own answer, parsed back into its own shape.
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Resolves in a task of its own, as an answer of the IPC arrives: the page
 *  finishes the task that asked, and draws what it has, before it hears the
 *  answer. A timer would add its own delay of milliseconds. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** Install the made-up backend, once, before the stand draws: after the
 *  page's entry has set the address of files up, which it keeps. What it
 *  records. */
function installBackend(): ElementOpenRecord {
  // The page's window carries the made-up internals of Tauri and the handle
  // of the browser check; nothing else of the app reads these names.
  const target = window as unknown as ElementOpenWindow;
  if (target.__elementOpen) return target.__elementOpen;
  const content = openContent();
  const { whole } = contentElements(content);
  const record: ElementOpenRecord = {
    bytes: new TextEncoder().encode(whole.body).length,
    calls: [],
    unknown: [],
    loadedBeforePress: null,
    surface: openSurface(),
    content,
    frames: [],
    scrolled: null,
    done: false,
  };
  let nextId = 1;
  const answer = (command: string, args: Record<string, unknown>): unknown => {
    switch (command) {
      case "get_element":
        return args.slug === whole.slug ? whole : null;
      case "begin_note_edit":
        return whole;
      case "note_body_state":
        return { body_hash: whole.body_hash, body: whole.body };
      case "list_element_associations":
        return { generation: 0, slug: String(args.slug), groups: [] };
      case "plugin:event|listen": {
        const id = nextId;
        nextId += 1;
        return id;
      }
      // `report_source_video_pointer`: the source video's module tells the
      // shell at its load that no frame is under the pointer
      // (sourceVideoPointer.ts).
      case "resolve_note_link":
      case "report_note_edits":
      case "end_note_edit":
      case "report_edits_flushed":
      case "report_focused_editor":
      case "report_source_video_pointer":
      case "plugin:event|unlisten":
      case "plugin:log|log":
        return null;
      default:
        record.unknown.push(command);
        throw new Error(`The element opening stand has no ${command}`);
    }
  };
  target.__TAURI_INTERNALS__ = {
    ...target.__TAURI_INTERNALS__,
    invoke: async (command: string, raw: Record<string, unknown> = {}): Promise<unknown> => {
      record.calls.push(command);
      const args = throughIpc(raw);
      await nextTask();
      return throughIpc(answer(command, args));
    },
    transformCallback: () => {
      const id = nextId;
      nextId += 1;
      return id;
    },
    unregisterCallback: () => undefined,
    metadata: { currentWindow: { label: "element-open" }, currentWebview: { label: "element-open" } },
  };
  target.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
  target.__elementOpen = record;
  return record;
}

/** The surface the page opens the element in (`?surface=reading`). */
function openSurface(): "editor" | "reading" {
  return new URLSearchParams(window.location.search).get("surface") === "reading" ? "reading" : "editor";
}

/** Whether the reading surface under `root` shows the article to its end. */
function showsWholeArticle(root: ParentNode): boolean {
  const last = root.querySelector("[data-article-body] > :last-child");
  return last?.textContent?.includes(ELEMENT_OPEN_ARTICLE_END) === true;
}

/** The box that scrolls the open element. */
function viewNode(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-detail-scroll]");
}

/** The bottom of what the open element shows, px from the top of the window. */
function viewBottom(view: HTMLElement): number {
  return Math.min(window.innerHeight, view.getBoundingClientRect().bottom);
}

/** Whether the element shows the article's start down past the bottom of its
 *  view, from the whole note: the feed's start of it is shorter than a screen. */
function showsStart(view: HTMLElement | null): boolean {
  if (!view) return false;
  const editor = document.querySelector<HTMLElement>(".cm-content");
  const article = document.querySelector<HTMLElement>("[data-article-body]");
  const surface = editor ?? article;
  if (!surface || surface.getBoundingClientRect().bottom < viewBottom(view)) return false;
  if (editor) return true;
  const markdownBlocks = article?.querySelectorAll(":scope > [data-mine-md-end]");
  const end = Number(markdownBlocks?.[markdownBlocks.length - 1]?.getAttribute("data-mine-md-end"));
  return Number.isFinite(end) && end > LIGHT_BODY_CHARS;
}

/** The picture's frame and whether a layer of the picture is drawn in it: a
 *  loaded picture that is not hidden under the other. */
function pictureState(): Pick<OpenFrame, "picture" | "pictureDrawn"> {
  const frame = document.querySelector<HTMLElement>("[data-detail-image]");
  if (!frame) return { picture: null, pictureDrawn: false };
  const box = frame.getBoundingClientRect();
  const drawn = [...frame.querySelectorAll("img")].some((image) => (
    image.complete && image.naturalWidth > 0 && getComputedStyle(image).opacity !== "0" && image.style.display !== "none"
  ));
  return { picture: { top: box.top, left: box.left, width: box.width, height: box.height }, pictureDrawn: drawn };
}

/** How long the frames of the picture's note are recorded when no editor
 *  comes, ms from the press: the note of one picture opened without one
 *  before 13.12.2026. */
const PICTURE_RECORD_MS = 1_500;

/** The last Markdown block of the reading surface whose top shows in the view. */
function lastShownMarkdownBlock(view: HTMLElement): HTMLElement | null {
  const bottom = viewBottom(view);
  let found: HTMLElement | null = null;
  for (const markdownBlock of document.querySelectorAll<HTMLElement>("[data-article-body] > [data-mine-md-start]")) {
    if (markdownBlock.getBoundingClientRect().top >= bottom) break;
    found = markdownBlock;
  }
  return found;
}

/**
 * Records every frame from `pressedAt` until the editor holds the note, or
 * the reading surface the whole article: what the element shows as the frame
 * begins, when its layout was done, read right then, and when its drawing
 * was done, which a task queued from the frame's callback runs after. In the
 * reading surface the text at the bottom of the view in the first frame with
 * the start is watched, and the article is scrolled in the frame after it.
 */
function recordFrames(record: ElementOpenRecord, pressedAt: number) {
  const done = new MessageChannel();
  let frame: OpenFrame | null = null;
  let watched: { start: string; top: number } | null = null;
  done.port1.onmessage = () => {
    if (!frame) return;
    frame.drawn = performance.now() - pressedAt;
    record.frames.push(frame);
    const finished = record.content === "picture"
      ? (record.surface === "editor" && frame.editor && frame.pictureDrawn) || frame.at >= PICTURE_RECORD_MS
      : record.surface === "editor" ? frame.editor : frame.article;
    if (finished) {
      record.done = true;
      done.port1.close();
      return;
    }
    requestAnimationFrame(step);
  };
  const step = () => {
    const at = performance.now() - pressedAt;
    const view = viewNode();
    const visible = record.content === "article" && showsStart(view);
    if (view && visible && record.surface === "reading") {
      if (!watched) {
        const markdownBlock = lastShownMarkdownBlock(view);
        const start = markdownBlock?.getAttribute("data-mine-md-start");
        if (markdownBlock && start) watched = { start, top: markdownBlock.getBoundingClientRect().top };
      } else if (record.scrolled === null) {
        record.scrolled = Math.min(READING_SCROLL_PX, view.scrollHeight - view.clientHeight);
        view.scrollTop = record.scrolled;
      }
    }
    const watchedMarkdownBlock = watched && view
      ? document.querySelector<HTMLElement>(`[data-article-body] > [data-mine-md-start="${watched.start}"]`)
      : null;
    frame = {
      at,
      laidOut: performance.now() - pressedAt,
      drawn: 0,
      visible,
      article: showsWholeArticle(document),
      editor: document.querySelector(".cm-content") !== null,
      watchedTop: watched && watchedMarkdownBlock ? watchedMarkdownBlock.getBoundingClientRect().top - watched.top : null,
      scrollTop: view && watched ? view.scrollTop : null,
      ...pictureState(),
    };
    done.port2.postMessage(null);
  };
  requestAnimationFrame(step);
}

const noop = () => undefined;

/** The stand: the feed's element, and the open element over it once pressed. */
export function ElementOpenAuditRoute() {
  const [record] = useState(installBackend);
  useDetailPreload();
  // The stand's element is the feed's first elements: painted, it tells the page
  // so, as the feed does (Grid.tsx).
  useEffect(() => scheduleAfterNextPaint(reportElementsRendered), []);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void whenDetailPreloaded().then(() => setLoaded(true));
  }, []);
  const [open, setOpen] = useState(false);
  const detail = (
    <DetailView
      element={contentElements(record.content).light}
      vaultPath="/vault"
      thumbsRootPath="/thumbs"
      tags={[]}
      onClose={noop}
      onNavigate={noop}
      onToggleTag={noop}
      onCreateAndAssign={noop}
      onTagsChanged={noop}
      onRequestRename={noop}
      onRequestDelete={noop}
      onOpenRelatedNote={noop}
    />
  );
  return (
    <DndContext>
      <div style={{ display: "flex", height: "100vh" }}>
        <main style={{ position: "relative", flex: "1", minWidth: 0 }}>
          <button
            type="button"
            data-element-open-target=""
            data-element-open-loaded={loaded ? "" : undefined}
            style={{ margin: 40, width: 240, height: 160 }}
            onClick={() => {
              // The press as the page hears it: WebKit stamps an event on
              // another clock than the page's.
              record.loadedBeforePress = loaded;
              recordFrames(record, performance.now());
              setOpen(true);
            }}
          >
            {record.content === "picture" ? "A photo" : ELEMENT_OPEN_ARTICLE_TITLE}
          </button>
          {open && (
            <Suspense fallback={null}>
              {record.surface === "reading"
                ? <NoteEditingSwitch.Provider value={false}>{detail}</NoteEditingSwitch.Provider>
                : detail}
            </Suspense>
          )}
        </main>
      </div>
    </DndContext>
  );
}
