// The open element between its window and the full page (SPEC_ELEMENT_PEEK.md,
// О17; SPEC_MOTION_LEVELS.md, «Реализация 13.11.2026»), on the app's tab page
// built for production (scripts/built-app-pages.mjs) in WebKit without a
// window, the engine of Mine's window, at the size of the debug copy the
// frame cost was measured in (1052 × 634 at scale 2).
//
// О17, п. 5: the element inside the window stands in the layout of the view
// the way goes to from the first frame, and only the window's edges move. So
// the element is one on the whole way, both ways: the window's element is the
// full page's. Until 14.12.2026 the page kept a second copy, the full page laid
// out unseen beside the window's own, and swapped them in the frame of the
// handover: the editor with the whole note was made, or thrown away, in the
// frame the way ended or began.
//
// Over a few ways to the full page and back, each by the real press of the
// button that starts it, every frame read, the audit holds:
// - in every frame of the way the page holds one open element and one
//   editor;
// - the open element and its editor after the way are the very nodes it had
//   before the press, still in the document;
// - no editor is made or thrown away over the way;
// - the frame the element changes frames in adds no more than a handful of
//   nodes: the header's or the top row's own, not an element's;
// - the focus is in the element after the way, though the button pressed
//   went with the frame it stood in;
// - the frame the element becomes the full page in renders no more than a
//   share of the page's components (RENDERED_SHARE_MOST): the top rows, the
//   element's frame and the bottom bar's entries, which change in it, and not
//   the page. Until 14.12.2026 the page kept the handover, the top rows'
//   key mark and the bar's hidden entries in its own state, and that frame
//   rendered the whole page twice: some 1500 components of 2500 (PLAN.md,
//   51.128). React tells each commit to the developer tools' hook, which the
//   audit sets in the page's place; a component counts as rendered when its
//   commit ran it, not when it only kept its last output.
// The frames' steps at the press and at the change of frames are printed
// beside, to read: in headless WebKit they swing with the machine's load and
// are not judged.
//
//   node scripts/element-full-page-handover-audit.mjs
import { webkit } from "playwright";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

/** The debug copy's window when the frame cost showed the jank. */
const VIEWPORT = { width: 1052, height: 634 };
const SCALE = 2;
/** Ways there and back measured. */
const RUNS = 3;
/** Nodes the frame of the change may add: the window's header or the full
 *  page's top row takes the element's name, its menu and its buttons, about
 *  thirty. An element built anew adds the lines of its note on screen, near
 *  four hundred at this size. */
const CHANGE_NODES_MOST = 150;
/** The share of the page's components the frame of the change may render.
 *  The parts that change in it run about a quarter of them (some 590 of
 *  2500), and one render of the page itself another quarter (some 640): one
 *  such render in the frame goes over. */
const RENDERED_SHARE_MOST = 0.4;
/** How long a way may take: the window's spring from rest to rest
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

/** In the page before its scripts: every frame's time with how many open
 *  elements and editors the page holds and where the window stands, and
 *  every node the page adds or takes away, with its time. */
function installWatch() {
  window.__way = { frames: [], added: [], commits: [], editorsMade: 0, editorsGone: 0, watching: false };
  const state = window.__way;
  // Function, class, context consumer, forward ref and memo components.
  const COMPONENT = new Set([0, 1, 9, 11, 14, 15]);
  /** The page's components, and those this commit ran: a fiber whose child is
   *  still its last commit's child kept its whole subtree as it was. */
  const countCommit = (current) => {
    let all = 0;
    let rendered = 0;
    const walk = (fiber, fresh) => {
      const component = COMPONENT.has(fiber.tag);
      if (component) all += 1;
      const before = fiber.alternate;
      if (fresh && component && (before === null || (fiber.flags & 1) === 1)) rendered += 1;
      const childFresh = fresh && (before === null || fiber.child !== before.child);
      for (let child = fiber.child; child; child = child.sibling) walk(child, childFresh);
    };
    walk(current, true);
    return { all, rendered };
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(renderer) { this.renderers.set(1, renderer); return 1; },
    onCommitFiberRoot(_id, root) {
      if (state.watching) state.commits.push({ at: performance.now(), ...countCommit(root.current) });
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
  };
  const frame = (now) => {
    if (state.watching) {
      state.frames.push({
        at: now,
        roots: document.querySelectorAll("[data-detail-root]").length,
        editors: document.querySelectorAll(".cm-editor").length,
        stance: document.querySelector("[data-element-peek-stance]")?.getAttribute("data-element-peek-stance") ?? null,
      });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const editorsIn = (node) => (node.matches(".cm-editor") ? 1 : 0) + node.querySelectorAll(".cm-editor").length;
  new MutationObserver((records) => {
    if (!state.watching) return;
    const at = performance.now();
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        state.added.push({ at, nodes: 1 + node.querySelectorAll("*").length });
        state.editorsMade += editorsIn(node);
      }
      for (const node of record.removedNodes) {
        if (node instanceof Element) state.editorsGone += editorsIn(node);
      }
    }
  }).observe(document, { childList: true, subtree: true });
}

/** Starts watching and keeps the open element and its editor as they stand. */
function startWatch(buttonSelector) {
  const state = window.__way;
  Object.assign(state, {
    frames: [], added: [], commits: [], editorsMade: 0, editorsGone: 0, watching: true, pressAt: 0,
    root: document.querySelector("[data-detail-root]"),
    editor: document.querySelector("[data-detail-root] .cm-editor"),
  });
  document.querySelector(buttonSelector)?.addEventListener("pointerdown", () => { state.pressAt = performance.now(); }, { once: true });
}

/** What the way showed. The frame of the change is the one whose start
 *  first shows the element where the way takes it, the full page with no
 *  window standing or the window at its place (`to`); it ran from the start
 *  of the frame before. */
function readWatch(way) {
  const state = window.__way;
  state.watching = false;
  const changed = (frame) => (way === "full" ? frame.stance === null : frame.stance === "window");
  const root = document.querySelector("[data-detail-root]");
  const editor = document.querySelector("[data-detail-root] .cm-editor");
  const index = state.frames.findIndex((frame) => changed(frame));
  const from = index > 0 ? state.frames[index - 1].at : null;
  const to = index > 0 ? state.frames[index].at : null;
  const gaps = state.frames.slice(1).map((frame, i) => ({ at: state.frames[i].at - state.pressAt, ms: frame.at - state.frames[i].at }));
  const most = (a, b) => Math.round(Math.max(0, ...gaps.filter((gap) => gap.at >= a && gap.at < b).map((gap) => gap.ms)));
  const changeCommits = state.commits.filter((commit) => from !== null && commit.at > from && commit.at <= to);
  return {
    mostRoots: Math.max(0, ...state.frames.map((frame) => frame.roots)),
    mostEditors: Math.max(0, ...state.frames.map((frame) => frame.editors)),
    sameRoot: state.root !== null && state.root === root && root.isConnected,
    sameEditor: state.editor !== null && state.editor === editor && editor.isConnected,
    focusInElement: root !== null && root.contains(document.activeElement),
    editorsMade: state.editorsMade,
    editorsGone: state.editorsGone,
    changeFound: from !== null,
    changeNodes: state.added.filter((add) => from !== null && add.at > from && add.at <= to).reduce((sum, add) => sum + add.nodes, 0),
    changeAt: from === null ? null : Math.round(from - state.pressAt),
    changeCommits: changeCommits.length,
    changeRendered: changeCommits.reduce((sum, commit) => sum + commit.rendered, 0),
    pageComponents: Math.max(0, ...changeCommits.map((commit) => commit.all)),
    pressStep: most(-20, 120),
    changeStep: from === null ? null : Math.round(to - from),
  };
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

  const press = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`no ${selector} to press`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  const judge = (seen, label, way) => {
    check(seen.changeFound, `${label}: the element changed frames`);
    check(seen.mostRoots === 1 && seen.mostEditors === 1, `${label}: one open element and one editor in every frame`,
      `at most ${seen.mostRoots} elements, ${seen.mostEditors} editors`);
    check(seen.sameRoot && seen.sameEditor, `${label}: the element and its editor after the way are the ones before the press`);
    check(seen.editorsMade === 0 && seen.editorsGone === 0, `${label}: no editor made or thrown away`,
      `made ${seen.editorsMade}, thrown away ${seen.editorsGone}`);
    check(seen.focusInElement, `${label}: the focus is in the element after the way`);
    check(seen.changeNodes <= CHANGE_NODES_MOST, `${label}: the frame of the change adds at most ${CHANGE_NODES_MOST} nodes`,
      `${seen.changeNodes} nodes, ${seen.changeAt} ms after the press`);
    if (way !== "full") return;
    check(seen.changeCommits > 0 && seen.changeRendered <= seen.pageComponents * RENDERED_SHARE_MOST,
      `${label}: the frame of the change renders at most ${RENDERED_SHARE_MOST * 100}% of the page's components`,
      `${seen.changeRendered} of ${seen.pageComponents} in ${seen.changeCommits} commits`);
  };

  const steps = { full: [], window: [] };
  await page.locator('[data-element-slug="element-1"]').first().click();
  for (let run = 1; run <= RUNS; run += 1) {
    await page.waitForSelector("[data-element-peek-stance='window'] [data-detail-scroll] .cm-content", { timeout: WAY_MS * 5 });
    // The window at rest, its element's late work done.
    await page.waitForTimeout(800);
    await page.evaluate(startWatch, "[data-element-peek-expand]");
    await press("[data-element-peek-expand]");
    // At the full page: no window stands, and the full page's top row offers
    // the way back.
    await page.waitForFunction(() => document.querySelector("[data-element-peek-stance]") === null
      && document.querySelector("[data-secondary-detail-collapse]") !== null, null, { timeout: WAY_MS });
    await painted(page, 10);
    const toFull = await page.evaluate(readWatch, "full");
    steps.full.push(toFull);
    judge(toFull, `to the full page ${run}`, "full");

    await page.waitForTimeout(800);
    await page.evaluate(startWatch, "[data-secondary-detail-collapse]");
    await press("[data-secondary-detail-collapse]");
    // At the window's place: the window stands and nothing of the way is on
    // the page.
    await page.waitForFunction(() => document.querySelector("[data-element-peek-stance='window']") !== null
      && document.querySelector("[data-peek-piece]") === null
      && document.querySelector("[data-element-peek-preparing]") === null, null, { timeout: WAY_MS * 2 });
    await painted(page, 10);
    const toWindow = await page.evaluate(readWatch, "window");
    steps.window.push(toWindow);
    judge(toWindow, `back to the window ${run}`, "window");
  }
  for (const [way, seen] of Object.entries(steps)) {
    console.log(`frames to the ${way === "full" ? "full page" : "window"}, ms: at the press ${seen.map((step) => step.pressStep).join(", ")}; at the change ${seen.map((step) => step.changeStep).join(", ")} (read only)`);
  }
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
