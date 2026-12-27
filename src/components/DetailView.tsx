// The open element, its own part of the bundle, loaded ahead of the first element
// (SPEC_READING_MODE.md, Ч0.6): once the feed has painted its first elements the
// page loads this part and the editor's, whatever view the element opens in, so
// the first element of a session opens without waiting for either. A lazy
// component waits a render for a module it has not met, even a loaded one,
// and React holds a revealed Suspense boundary back for a moment, so the
// first window of a session would grow round an empty element and find its
// picture late (SPEC_ELEMENT_PEEK.md, О12). Once the module is loaded the element
// renders at once.

import { lazy, useEffect, type ComponentProps } from "react";
import { scheduleAfterNextPaint, whenElementsRendered } from "@/lib/startup";

type DetailModule = typeof import("./Detail");

let loadedDetail: DetailModule["Detail"] | null = null;
let detailModule: Promise<DetailModule> | null = null;

/** Loads the open element's module: a page that starts with its element open
 *  asks for it at once. */
export function loadDetail(): Promise<DetailModule> {
  detailModule ??= import("./Detail").then((module) => {
    loadedDetail = module.Detail;
    return module;
  });
  return detailModule;
}

const LazyDetail = lazy(async () => ({ default: (await loadDetail()).Detail }));

let markPreloaded: () => void = () => {};
const preloaded = new Promise<void>((resolve) => {
  markPreloaded = resolve;
});

/** Loads the open element's module and its editor's ahead of the first
 *  element, and reads a text once with the module's reading (Ч0.6). */
export function preloadDetail(): Promise<unknown> {
  return loadDetail()
    .then((module) => {
      module.warmReading();
      return module.preloadNoteEditor();
    })
    .then(markPreloaded);
}

/** Resolves once both parts have been loaded ahead of an element; asks for
 *  neither itself. */
export function whenDetailPreloaded(): Promise<void> {
  return preloaded;
}

/** The latest the parts start loading after the page asks for them, ms: the
 *  budget of the first elements of a cold launch, its 95th percentile
 *  (SPEC_STARTUP_PERFORMANCE.md, «Performance budgets»). A page that has
 *  painted no elements by then (the graph, a screen of an error) shows what it
 *  shows, and loads them. */
export const DETAIL_PRELOAD_LATEST_MS = 1000;

/** The log line of a preload that failed; the first element then loads the
 *  parts itself. */
export const DETAIL_PRELOAD_FAILED_TITLE = "Could not load the open element ahead of the first element:";

/**
 * Loads the open element's parts after the page's first elements (Ч0.6): once the
 * feed has painted them, or `DETAIL_PRELOAD_LATEST_MS` after the call if it
 * paints none, and a frame later, so the load does not start inside the
 * frame that shows the elements. WebKit has no idle callback to ask for; the
 * first elements are the end of what the page must do first
 * (SPEC_STARTUP_PERFORMANCE.md). Returns what calls the load off.
 */
export function preloadDetailAfterFirstElements(): () => void {
  let cancelPaint: (() => void) | null = null;
  let latest: number | null = null;
  let started = false;
  const stopWaiting = () => {
    started = true;
    if (latest !== null) window.clearTimeout(latest);
  };
  const start = () => {
    if (started) return;
    stopWaiting();
    cancelPaint = scheduleAfterNextPaint(() => {
      preloadDetail().catch((error: unknown) => console.error(DETAIL_PRELOAD_FAILED_TITLE, error));
    });
  };
  latest = window.setTimeout(start, DETAIL_PRELOAD_LATEST_MS);
  void whenElementsRendered().then(start);
  return () => {
    stopWaiting();
    cancelPaint?.();
  };
}

/** The page's preload of the open element (`preloadDetailAfterFirstElements`),
 *  for the life of the page. */
export function useDetailPreload(): void {
  useEffect(() => preloadDetailAfterFirstElements(), []);
}

/** The open element: at once when its module is loaded, through a Suspense
 *  boundary above it otherwise. */
export function DetailView(props: ComponentProps<DetailModule["Detail"]>) {
  const Loaded = loadedDetail;
  return Loaded ? <Loaded {...props} /> : <LazyDetail {...props} />;
}
