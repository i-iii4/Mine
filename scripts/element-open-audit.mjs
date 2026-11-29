// The opening of an element in headless WebKit, the engine of Mine's window
// (SPEC_READING_MODE.md, Ч0.5, Ч0.6, Ч0.7; AUDIT_PERFORMANCE.md, О1, О2): the
// stand `src/dev/ElementOpenAuditRoute.tsx`, built for production and served
// by the check itself, holds one element of the feed with the start of an
// article of 100 KB and opens it as the app does, over a made-up backend that
// answers with the whole note. Measured from the press of the element, on a
// page loaded anew for every run, so that every opening is the first of its
// session, in both surfaces an element opens in: the editor, as the app
// opens a note, and the reading surface, as a note that cannot be edited
// opens.
//
// - The open element's parts of the build are loaded before the press (Ч0.6).
// - The start of the article is in a frame no later than 100 ms after the
//   press: the first frame in which the element shows the whole note's text
//   from its start down past the bottom of its view, counted to the end of
//   that frame's layout (Ч0.7).
// - The editor holds the note at last, and the reading surface the whole
//   article: drawn in parts after its start, with the text that showed first
//   where it stood and the scroll the page made kept in every frame.
//
// The stand opens the element's own part of the page: the feed, the top row
// and the page's other work at a press are not in it. The median of the runs
// is judged; every run is printed with the machine's load beside it, which
// stretches every time measured here.
import assert from "node:assert/strict";
import { loadavg } from "node:os";
import { PNG } from "pngjs";
import { webkit } from "playwright";
import { routeEntry, serveProductionPage } from "./audit-production-page.mjs";

const ROUTE = "/__element-open-audit";
const VIEWPORT = { width: 1440, height: 900 };
/** The size of the article the limit is given for (AUDIT_PERFORMANCE.md,
 *  раздел 3, «Открытие элемента»). */
const ARTICLE_BYTES = 100 * 1024;
/** From the press to the frame that shows the article's start, ms: an
 *  answer within it reads as immediate (the same source). */
const START_LIMIT_MS = 100;
/** Openings measured in each surface, each on a page of its own; the median
 *  is the third. */
const RUNS = 5;
/** How far the text that showed first may stand from its place, px: the
 *  rounding of a layout. */
const SHIFT_TOLERANCE_PX = 0.5;
/** How long a page may take to load the open element's parts ahead of the
 *  press: `DETAIL_PRELOAD_LATEST_MS` (DetailView.tsx) and as much again for
 *  the load itself. */
const PRELOAD_WAIT_MS = 2_000;
/** How long an opening may take before the run gives up. */
const OPEN_WAIT_MS = 10_000;

/** The article's pictures, one small picture for all of them. */
function picture() {
  const png = new PNG({ width: 4, height: 3 });
  png.data.fill(128);
  return PNG.sync.write(png);
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

function load() {
  return loadavg().map((value) => value.toFixed(1)).join(" ");
}

const PICTURE = picture();
const served = await serveProductionPage({
  name: "element-open-audit",
  route: ROUTE,
  entry: routeEntry({
    module: "/src/dev/ElementOpenAuditRoute.tsx",
    name: "ElementOpenAuditRoute",
    // The pictures of the article and their previews come from the check's
    // own server.
    assetAddress: (path) => `/media/${encodeURIComponent(path)}`,
  }),
  respond(url, response) {
    if (!url.pathname.startsWith("/media/")) return false;
    response.writeHead(200, { "Content-Type": "image/png" });
    response.end(PICTURE);
    return true;
  },
});

/** One opening on a page of its own in `surface`. */
async function open(browser, surface) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${served.url}?surface=${surface}`, { waitUntil: "load" });
  const target = page.locator("[data-element-open-target]");
  await target.waitFor();
  const preloaded = await page
    .waitForSelector("[data-element-open-loaded]", { timeout: PRELOAD_WAIT_MS })
    .then(() => true, () => false);
  await target.click();
  await page.waitForFunction(() => window.__elementOpen.done, null, { timeout: OPEN_WAIT_MS });
  const record = await page.evaluate(() => window.__elementOpen);
  await context.close();

  assert.deepEqual(errors, [], "the page raised no error");
  assert.deepEqual(record.unknown, [], "the stand's backend knows every command the open element asks");
  assert(record.bytes >= ARTICLE_BYTES, `the article is of ${ARTICLE_BYTES} bytes, got ${record.bytes}`);
  assert.equal(record.surface, surface, `the element opens in the ${surface}`);
  const start = record.frames.findIndex((frame) => frame.visible);
  assert(start !== -1, `a frame shows the article's start in the ${surface}`);
  const first = record.frames[start];
  const last = record.frames[record.frames.length - 1];
  const gaps = record.frames.slice(start + 1).map((frame, index) => frame.at - record.frames[start + index].at);
  const run = {
    preloaded: preloaded && record.loadedBeforePress === true,
    startMs: first.laidOut,
    startDrawnMs: first.drawn,
    lastMs: last.laidOut,
    framesAfterStart: gaps.length,
    longestGapMs: Math.max(0, ...gaps),
  };
  if (surface === "editor") {
    assert(last.editor, "the editor holds the note at last");
  } else {
    assert(last.article, "the reading surface shows the whole article at last");
    assert(record.scrolled > 0, `the page scrolled the article, by ${record.scrolled} px`);
    // The first frame with the start holds the watched text where it is,
    // and the scroll the next frame made moves it by the scroll alone.
    for (const [index, frame] of record.frames.slice(start).entries()) {
      const expected = index === 0 ? { top: 0, scroll: 0 } : { top: -record.scrolled, scroll: record.scrolled };
      assert(
        frame.watchedTop !== null && Math.abs(frame.watchedTop - expected.top) <= SHIFT_TOLERANCE_PX,
        `the text that showed first stays in place while the article is drawn: ${frame.watchedTop} px against `
        + `${expected.top} px at ${frame.at.toFixed(1)} ms`,
      );
      assert.equal(frame.scrollTop, expected.scroll, `the scroll stays at ${expected.scroll} px at ${frame.at.toFixed(1)} ms`);
    }
  }
  return run;
}

let browser;
try {
  browser = await webkit.launch({ headless: true });
  const results = {};
  for (const surface of ["editor", "reading"]) {
    const runs = [];
    for (let index = 0; index < RUNS; index += 1) {
      const run = await open(browser, surface);
      runs.push(run);
      console.log(
        `${surface} run ${index + 1}: start in a frame ${run.startMs.toFixed(1)} ms after the press `
        + `(drawn ${run.startDrawnMs.toFixed(1)} ms), `
        + `${surface === "editor" ? "editor" : "whole article"} ${run.lastMs.toFixed(1)} ms, `
        + `${run.framesAfterStart} frames after the start, longest ${run.longestGapMs.toFixed(1)} ms, `
        + `parts loaded before the press: ${run.preloaded ? "yes" : "no"}; load ${load()}`,
      );
    }
    results[surface] = runs;
  }
  for (const [surface, runs] of Object.entries(results)) {
    const startMs = median(runs.map((run) => run.startMs));
    console.log(
      `element open, ${surface}: start of the article of ${ARTICLE_BYTES / 1024} KB in a frame, median `
      + `${startMs.toFixed(1)} ms of ${RUNS} runs (lowest ${Math.min(...runs.map((run) => run.startMs)).toFixed(1)} ms), `
      + `limit ${START_LIMIT_MS} ms; ${surface === "editor" ? "editor" : "whole article"} median `
      + `${median(runs.map((run) => run.lastMs)).toFixed(1)} ms, longest frame after the start median `
      + `${median(runs.map((run) => run.longestGapMs)).toFixed(1)} ms; load ${load()}`,
    );
    assert(runs.every((run) => run.preloaded), "the open element's parts of the build are loaded before the first press (Ч0.6)");
    assert(
      startMs <= START_LIMIT_MS,
      `the start of the article is in a frame within ${START_LIMIT_MS} ms of the press in the ${surface}, got ${startMs.toFixed(1)} ms`,
    );
  }
  console.log("element open audit passed");
} finally {
  await browser?.close();
  await served.close();
}
