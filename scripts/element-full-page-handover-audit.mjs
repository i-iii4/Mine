// The element's window going to the full page (SPEC_ELEMENT_PEEK.md, О17;
// SPEC_MOTION_LEVELS.md, «Реализация 13.11.2026»), on the app's tab page
// built for production (scripts/built-app-pages.mjs) in WebKit without a
// window, the engine of Mine's window, at the size of the debug copy the
// frame cost was measured in (1052 × 634 at scale 2).
//
// The page lays the full page out unseen while the window's edges go to the
// right part's, so that the full page stands whole in the frame the window
// hands the element over. Until 14.12.2026 the page threw that full page
// away in the handover frame and built it again: the unseen copy and the
// shown one were different elements of React's tree, so the editor with the
// whole note was made a second time in the very frame the movement ended,
// 80 ms in the debug copy (`bun run frame-cost:run`).
//
// Over a few ways to the full page with the real press of the window's
// button, every frame read, the audit holds:
// - the editor the page laid out unseen is the one shown after the
//   handover: the same node, still in the document;
// - one editor is made over the whole way, the unseen full page's: none in
//   the handover frame or after it;
// - the frame of the handover adds no more than a handful of nodes to the
//   page: the top row's own, not an element's.
// The frames' steps at the press and at the handover are printed beside, to
// read: in headless WebKit they swing with the machine's load and are not
// judged.
//
//   node scripts/element-full-page-handover-audit.mjs
import { webkit } from "playwright";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

/** The debug copy's window when the frame cost showed the jank. */
const VIEWPORT = { width: 1052, height: 634 };
const SCALE = 2;
/** Ways to the full page measured, each from a window opened anew. */
const RUNS = 3;
/** Nodes the handover frame may add: the full page's top row takes the
 *  element's name, its menu and its buttons, about thirty. A full page built
 *  again adds the element with the lines of its note on screen, near four
 *  hundred at this size. */
const HANDOVER_NODES_MOST = 150;
/** How long the way may take: the window's spring from rest to rest
 *  (ELEMENT_PEEK_SPRING_MS, 367 ms) and the frames around it. */
const WAY_MS = 2_000;
const LOAD_MS = 120_000;

/** A note long enough to fill the full page and scroll in it. */
const longNote = (title) => [
  `# ${title}`,
  ...Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\nA paragraph of the note, long enough to wrap over the reading column: part ${i + 1}.`),
].join("\n\n");
const elements = () => spaceElements({ count: 40 }).map((element) => (
  element.element_kind === "article" ? { ...element, body: longNote(element.title), preview_text: "A long note" } : element
));

const failures = [];
function check(ok, label, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}

/** In the page before its scripts: every frame's time, and every node the
 *  page adds, with the time it came and how many elements it holds. */
function installWatch() {
  window.__handover = { frames: [], added: [], editors: new Map(), before: new Set(), heldEditor: null, watching: false };
  const state = window.__handover;
  const frame = (now) => {
    if (state.watching) {
      state.frames.push({ at: now, held: document.querySelector("[data-detail-held]") !== null });
      const held = document.querySelector("[data-detail-held] .cm-editor");
      if (held) state.heldEditor = held;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  new MutationObserver((records) => {
    if (!state.watching) return;
    const at = performance.now();
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        state.added.push({ at, nodes: 1 + node.querySelectorAll("*").length });
        const editors = node.matches(".cm-editor") ? [node] : [...node.querySelectorAll(".cm-editor")];
        for (const editor of editors) {
          if (!state.before.has(editor) && !state.editors.has(editor)) state.editors.set(editor, at);
        }
      }
    }
  }).observe(document, { childList: true, subtree: true });
}

const app = await serveBuiltApp({ name: "element-full-page-handover-audit" });
let browser;
try {
  browser = await webkit.launch({ headless: true });
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: SCALE });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(installBackend, { elements: elements(), storage: { "mine.detail.elementView": "peek" } });
  await page.addInitScript(installWatch);
  await page.goto(`${app.origin}${PAGES.tab}`, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
  await page.waitForSelector("[data-feed-grid-item-slug] [data-element-slug]", { timeout: LOAD_MS });
  await painted(page, 4);

  const steps = [];
  await page.locator('[data-element-slug="element-1"]').first().click();
  for (let run = 1; run <= RUNS; run += 1) {
    await page.waitForSelector("[data-element-peek-stance='window'] [data-detail-scroll] .cm-content", { timeout: WAY_MS * 5 });
    // The window at rest, its element's late work done.
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      const state = window.__handover;
      Object.assign(state, {
        frames: [], added: [], editors: new Map(), before: new Set(document.querySelectorAll(".cm-editor")),
        heldEditor: null, watching: true, pressAt: 0,
      });
      const button = document.querySelector("[data-element-peek-expand]");
      button?.addEventListener("pointerdown", () => { state.pressAt = performance.now(); }, { once: true });
    });
    const expand = await page.locator("[data-element-peek-expand]").boundingBox();
    if (!expand) throw new Error("the window shows no button to the full page");
    await page.mouse.click(expand.x + expand.width / 2, expand.y + expand.height / 2);
    await page.waitForFunction(() => document.querySelector("[data-element-peek-stance]") === null
      && document.querySelector("[data-detail-held]") === null
      && document.querySelector("[data-detail-scroll] .cm-editor") !== null, null, { timeout: WAY_MS });
    await painted(page, 10);
    const seen = await page.evaluate(() => {
      const state = window.__handover;
      state.watching = false;
      const shown = document.querySelector("[data-detail-scroll] .cm-editor");
      // The handover runs in the last frame that began with the full page
      // unseen (the window's frame callback hands it over): its step ends
      // as the next frame begins.
      const lastHeld = state.frames.findLastIndex((frame) => frame.held);
      const handoverFrom = lastHeld >= 0 ? state.frames[lastHeld].at : null;
      const handoverTo = lastHeld >= 0 && state.frames[lastHeld + 1] ? state.frames[lastHeld + 1].at : null;
      const inHandover = state.added.filter((add) => handoverFrom !== null && add.at > handoverFrom && (handoverTo === null || add.at <= handoverTo));
      const gaps = state.frames.slice(1).map((frame, i) => ({ at: state.frames[i].at - state.pressAt, ms: frame.at - state.frames[i].at }));
      const most = (from, to) => Math.round(Math.max(0, ...gaps.filter((gap) => gap.at >= from && gap.at < to).map((gap) => gap.ms)));
      return {
        heldSeen: state.heldEditor !== null,
        sameEditor: state.heldEditor !== null && state.heldEditor === shown && shown.isConnected,
        editorsMade: state.editors.size,
        editorsFromHandover: [...state.editors.values()].filter((at) => handoverFrom !== null && at > handoverFrom).length,
        handoverNodes: inHandover.reduce((sum, add) => sum + add.nodes, 0),
        handoverFound: handoverFrom !== null,
        pressStep: most(-20, 120),
        handoverStep: handoverFrom === null || handoverTo === null ? null : Math.round(handoverTo - handoverFrom),
        handoverAt: handoverFrom === null ? null : Math.round(handoverFrom - state.pressAt),
      };
    });
    steps.push(seen);
    check(seen.heldSeen && seen.handoverFound, `way ${run}: the page held the full page unseen on the way`);
    check(seen.sameEditor, `way ${run}: the editor laid out unseen is the one shown after the handover`);
    check(seen.editorsMade === 1 && seen.editorsFromHandover === 0, `way ${run}: one editor made over the way, none from the handover on`,
      `made ${seen.editorsMade}, ${seen.editorsFromHandover} of them from the handover on`);
    check(seen.handoverNodes <= HANDOVER_NODES_MOST, `way ${run}: the handover frame adds at most ${HANDOVER_NODES_MOST} nodes`,
      `${seen.handoverNodes} nodes, handover ${seen.handoverAt} ms after the press`);
    // Back to the window for the next way, unmeasured: the window's button
    // chose «Full page», the full page's own gives «Peek» back (О9).
    await page.locator("[data-secondary-detail-collapse]").click();
  }
  console.log(`frames, ms: at the press ${steps.map((step) => step.pressStep).join(", ")}; at the handover ${steps.map((step) => step.handoverStep).join(", ")} (read only)`);
  check(errors.length === 0, "the page threw nothing", errors.join("; "));
} finally {
  await browser?.close();
  await app.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log("\nelement-full-page-handover: all checks passed");
}
