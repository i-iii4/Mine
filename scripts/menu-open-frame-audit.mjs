// The first frame of a menu opened on the page (SPEC_MENU_WINDOW.md, МО71а):
// the element's menu from the open element's top row, pressed as a person
// presses it, on the app's pages built for production
// (scripts/built-app-pages.mjs) in WebKit without a window. Both ways a menu
// opens on the page: the `Web` mode, and the menu window refusing it (Mine
// not the active app, МО61; the run of the debug copy opens every menu so).
//
// What the person sees: the longest frame between the press and the menu's
// first frame lasts, in the median of the openings, no more than one and a
// half frames of a 60 Hz screen (25 ms), and in none more than three (50 ms).
// Before 14.12.2026 it lasted 36 to 75 ms, 44 ms in the median, for two
// reasons this audit holds apart:
//
// - the focus moving into the menu rendered the whole page, some 1800
//   components: the page read where the keyboard stands for three entries of
//   the bottom bar (src/components/BottomBarEntries.tsx now reads it). The
//   opening may render the menu, its button and the bar, and no more than
//   OPENING_COMPONENTS components in all;
// - the menu's surface, mounted as the last child of <body>, took that place
//   from the app's root, and WebKit restyled the root's whole subtree when it
//   was next asked for a style: 15-25 ms. An element mounted in <body> now
//   costs its own style only (`data-layer-boundary` in index.html).
import { webkit } from "playwright";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

/** The copy's window and screen (frame-cost run of 14.12.2026). */
const VIEWPORT = { width: 1052, height: 634 };
const SCALE = 2;
/** One and a half frames of a 60 Hz screen, in the median of the openings,
 *  and three frames in any. */
const MEDIAN_GAP_MS = 25;
const LONGEST_GAP_MS = 50;
/** Openings measured in each mode, after one that loads the menu's code. */
const OPENINGS = 6;
/** The menu, its trigger, its rows and the bar render some 650 components in
 *  an opening; the whole page rendered with them some 2400. */
const OPENING_COMPONENTS = 800;
/** A style read after an element joins <body>: its own style, not the page's. */
const BODY_CHILD_STYLE_MS = 5;

const failures = [];
function check(ok, label, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(label);
}
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** Installed before the app: frames, the press, and the components each
 *  React commit rendered, read from the hook React reports its commits to. */
function installProbe() {
  const marks = { frames: [], clicks: [], rendered: [] };
  window.__menuOpenProbe = marks;
  const surface = () => document.querySelector("[data-radix-menu-content][data-state='open']") !== null;
  const step = (now) => {
    marks.frames.push({ at: now, menu: surface() });
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  window.addEventListener("click", () => marks.clicks.push(performance.now()), true);
  // A component rendered in a commit: mounted, or worked on in it. A subtree
  // React left as it was keeps its child fibers from the commit before.
  const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);
  const countRendered = (first) => {
    let count = 0;
    const stack = first ? [first] : [];
    while (stack.length > 0) {
      let fiber = stack.pop();
      while (fiber) {
        if (COMPONENT_TAGS.has(fiber.tag)) {
          const previous = fiber.alternate;
          if (previous === null || ((fiber.flags & 1) !== 0
            && (previous.memoizedProps !== fiber.memoizedProps || previous.memoizedState !== fiber.memoizedState))) count += 1;
        }
        if (fiber.child && !(fiber.alternate && fiber.alternate.child === fiber.child)) stack.push(fiber.child);
        fiber = fiber.sibling;
      }
    }
    return count;
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      marks.rendered.push({ at: performance.now(), count: countRendered(root.current.child) });
    },
  };
}

/** The menu window refuses every menu, as it does while Mine is not the
 *  active app (`AppInactive`, МО61): the tab opens it on its page. */
function refuseMenuWindow() {
  const internals = window.__TAURI_INTERNALS__;
  const invoke = internals.invoke.bind(internals);
  internals.invoke = (command, args) => (command === "menu_panel_open"
    ? Promise.reject({ kind: "app_inactive" })
    : invoke(command, args));
}

const app = await serveBuiltApp({ name: "menu-open-frame-audit" });
const browser = await webkit.launch();
try {
  for (const mode of ["web", "refused"]) {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: SCALE });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installProbe);
    await page.addInitScript(installBackend, {
      elements: spaceElements({ count: 60 }),
      collections: Array.from({ length: 40 }, (_, index) => `Collection ${index + 1}`),
      label: "main",
      answers: mode === "web" ? {} : { menu_panel_prepare: { ready: true }, menu_panel_close: { closed: true, key_returned: false } },
      storage: {
        "mine.motion": "full",
        theme: "light",
        "mine.menus": mode === "web" ? "web" : "window",
        "mine.detail.elementView": "full",
      },
    });
    if (mode === "refused") await page.addInitScript(refuseMenuWindow);
    await page.goto(`${app.origin}${PAGES.tab}`);
    await page.waitForSelector("[data-element-slug]", { timeout: 60_000 });
    await painted(page, 4);

    // The element open on its full page, as a person opens it.
    const tile = page.locator("[data-element-slug]").first();
    const tileBox = await tile.boundingBox();
    await page.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2, { steps: 4 });
    await page.mouse.click(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
    const trigger = page.locator('[data-secondary-detail-top-menu] button[aria-label="Element actions"]');
    await trigger.waitFor({ state: "visible" });
    await page.waitForTimeout(1200);

    if (mode === "web") {
      // An element joining <body>, as a menu's surface does: the style read
      // after it costs that element's style, not the page's.
      const reads = await page.evaluate(() => {
        const spent = [];
        for (let i = 0; i < 5; i += 1) {
          const node = document.createElement("div");
          document.body.appendChild(node);
          const start = performance.now();
          void getComputedStyle(node).animationName;
          spent.push(performance.now() - start);
          node.remove();
          void getComputedStyle(document.body).color;
        }
        return spent;
      });
      check(median(reads) <= BODY_CHILD_STYLE_MS, `an element joining <body> restyles only itself: a style read after it takes no more than ${BODY_CHILD_STYLE_MS} ms`, `${reads.map((value) => Math.round(value)).join(", ")} ms`);
    }

    const plate = await trigger.boundingBox();
    const at = { x: plate.x + plate.width / 2, y: plate.y + plate.height / 2 };
    const gaps = [];
    const components = [];
    for (let opening = 0; opening <= OPENINGS; opening += 1) {
      if ((await trigger.getAttribute("data-state")) === "open") {
        await page.mouse.click(at.x, at.y);
        await page.waitForFunction(() => document.querySelector("[data-radix-menu-content]") === null);
      }
      await page.mouse.move(at.x + 6, at.y + 4, { steps: 3 });
      await page.mouse.move(at.x, at.y, { steps: 3 });
      await page.waitForTimeout(300);
      await page.evaluate(() => {
        const probe = window.__menuOpenProbe;
        probe.frames.length = 0;
        probe.clicks.length = 0;
        probe.rendered.length = 0;
      });
      await page.mouse.down();
      await page.waitForTimeout(80);
      await page.mouse.up();
      await page.waitForFunction(() => window.__menuOpenProbe.frames.some((frame) => frame.menu), null, { timeout: 3_000 });
      const probe = await page.evaluate(() => window.__menuOpenProbe);
      const click = probe.clicks[0];
      if (click === undefined) {
        check(false, `${mode}: the press reached the page as a click`);
        continue;
      }
      const shown = probe.frames.findIndex((frame) => frame.menu);
      const before = probe.frames.findLastIndex((frame, index) => index < shown && frame.at <= click);
      const span = probe.frames.slice(Math.max(0, before), shown + 1).map((frame) => frame.at);
      const longest = Math.max(...span.slice(1).map((time, index) => time - span[index]));
      const rendered = probe.rendered
        .filter((commit) => commit.at >= click && commit.at <= probe.frames[shown].at)
        .reduce((sum, commit) => sum + commit.count, 0);
      // The first opening loads the menu's code: it is not the person's
      // every opening.
      if (opening === 0) continue;
      gaps.push(Math.round(longest));
      components.push(rendered);
    }
    check(gaps.length === OPENINGS && median(gaps) <= MEDIAN_GAP_MS && Math.max(...gaps) <= LONGEST_GAP_MS, `${mode}: the longest frame between the press and the menu's first frame lasts no more than ${MEDIAN_GAP_MS} ms in the median and ${LONGEST_GAP_MS} ms in any opening`, `${gaps.join(", ")} ms`);
    check(components.length === OPENINGS && Math.max(...components) <= OPENING_COMPONENTS, `${mode}: the opening renders the menu, its button and the bar, no more than ${OPENING_COMPONENTS} components`, components.join(", "));
    check(errors.length === 0, `${mode}: the page threw nothing`, errors.join(" | "));
    await page.close();
  }
} finally {
  await browser.close();
  await app.close();
}

if (failures.length > 0) {
  console.error(`menu-open-frame-audit: ${failures.length} failed`);
  process.exit(1);
}
console.log("menu-open-frame-audit: passed");
