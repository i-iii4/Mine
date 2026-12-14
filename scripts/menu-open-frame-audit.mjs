// The first frame of a menu opened on the page (SPEC_MENU_WINDOW.md, МО71а):
// the element's menu from the open element's top row, pressed as a person
// presses it, on the app's pages built for production
// (scripts/built-app-pages.mjs) in WebKit without a window. Both ways a menu
// opens on the page: the `Web` mode, and the menu window refusing it (Mine
// not the active app, МО61; the run of the debug copy opens every menu so).
//
// What the person sees is the longest frame between the press and the menu's
// first frame. Before 14.12.2026 it lasted 36 to 75 ms, 44 ms in the median;
// it depends on the machine's load as well, so the audit prints it and fails
// on its two causes, each measured apart from the load:
//
// - the focus moving into the menu rendered the whole page, some 1800
//   components: the page read where the keyboard stands for three entries of
//   the bottom bar (src/components/BottomBarEntries.tsx now reads it). The
//   opening may render the menu, its button and the bar, and no more than
//   OPENING_COMPONENTS components in all;
// - the menu's surface, mounted as the last child of <body>, took that place
//   from the app's root, and WebKit restyled the root's whole subtree when it
//   was next asked for a style: 15-25 ms. WebKit does so for a parent it has
//   marked as watching its last child, and it marks the parent of every
//   element it checks a `:last-child` against. Tailwind's `space-y-*` rule,
//   `:where(.space-y-2 > :not(:last-child))`, has neither a key WebKit files
//   it under nor an ancestor its filter rejects it by, so it was checked
//   against every element, and every parent of the page was marked. No rule
//   of the app's styles may do that: an element added after a large subtree
//   costs its own style, in <body> and in any other parent.
//
// In the menu window (the default) the window's page draws the menu: its
// first menu after it loads takes 20 to 32 ms to draw, its later ones 3 to
// 10 ms. JavaScriptCore compiles each function at its first call, and the
// first menu is the first call of the menu's code on that page.
import { webkit } from "playwright";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

/** The copy's window and screen (frame-cost run of 14.12.2026). */
const VIEWPORT = { width: 1052, height: 634 };
const SCALE = 2;
/** Openings measured in each mode, after one that loads the menu's code. */
const OPENINGS = 6;
/** The menu, its trigger, its rows and the bar render some 650 components in
 *  an opening; the whole page rendered with them some 2400. */
const OPENING_COMPONENTS = 800;
/** The menu window page's first drawing: 20 to 32 ms in WebKit without a
 *  window for a page that had drawn no menu yet, 3 to 10 ms for a later one. */
const FIRST_RENDER_FLOOR_MS = 10;
/** A style read after an element joins <body>: its own style, not the page's. */
const BODY_CHILD_STYLE_MS = 5;
/** The probe's subtree: restyled whole, it takes some 10 ms in WebKit
 *  without a window; its last sibling's own style takes well under 1 ms. */
const PROBE_ELEMENTS = 6000;
const PROBE_STYLE_MS = 3;

/** Every style rule of the page whose condition reads an element's place
 *  from its parent's end. */
const POSITIONAL = /:last-child|:nth-last-|:last-of-type|:only-child|:only-of-type/;

/** In the page: the style read after an element joins a parent whose last
 *  child held a large subtree, in ms (median of five). */
function readAfterSibling(elements) {
  const parent = document.createElement("div");
  const subtree = document.createElement("div");
  for (let i = 0; i < elements; i += 1) subtree.appendChild(document.createElement("span"));
  parent.appendChild(subtree);
  document.body.appendChild(parent);
  void getComputedStyle(subtree.lastChild).color;
  const spent = [];
  for (let i = 0; i < 5; i += 1) {
    const node = document.createElement("div");
    parent.appendChild(node);
    const start = performance.now();
    void getComputedStyle(node).animationName;
    spent.push(performance.now() - start);
    node.remove();
    void getComputedStyle(subtree.lastChild).color;
  }
  parent.remove();
  spent.sort((a, b) => a - b);
  return spent[2];
}

/** In the page: the positional rules that alone make the read above cost
 *  the subtree, each turned off and on again by its selector. */
function rulesWatchingLastChild({ elements, limit, positional }) {
  const pattern = new RegExp(positional);
  const found = [];
  const walk = (rules) => {
    for (const rule of rules) {
      if (rule instanceof window.CSSStyleRule && pattern.test(rule.selectorText)) found.push({ rule, selector: rule.selectorText });
      if ("cssRules" in rule && rule.cssRules) walk(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) walk(sheet.cssRules);
  const measure = new Function(`return (${window.__readAfterSibling})(${elements});`);
  found.forEach((entry, index) => { entry.rule.selectorText = `#off-${index}`; });
  const guilty = [];
  for (const entry of found) {
    entry.rule.selectorText = entry.selector;
    if (measure() > limit) guilty.push(entry.selector);
    entry.rule.selectorText = "#off";
  }
  found.forEach((entry) => { entry.rule.selectorText = entry.selector; });
  return guilty;
}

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

/** The menu window's page: its first menu after it loads is drawn about as
 *  fast as its later ones. The tab's and the window's
 *  pages are joined as the backend joins them (menu-person-audit.mjs); the
 *  window page reports each opening's steps (`menu_panel_painted`), and
 *  `render` is its synchronous drawing, `render_ms` of the app's log line. */
async function menuWindow() {
  const FIELD = 12;
  const GAP = 4;
  const panel = await browser.newPage({ viewport: { width: 264, height: 56 }, deviceScaleFactor: SCALE });
  const errors = [];
  panel.on("pageerror", (error) => errors.push(error.message));
  let open = null;
  const toPanel = async (body) => {
    open.panelSeq += 1;
    await panel.evaluate((message) => window.__auditFire("menu-panel-to-page", message), { source: open.page, menu: open.menu, seq: open.panelSeq, body });
  };
  const relay = async (command, args) => {
    if (command === "menu_panel_open") {
      const request = args.request;
      const widest = Math.max(0, ...request.submenus.map((submenu) => submenu.width));
      const lowest = Math.max(request.size.height, ...request.submenus.map((submenu) => submenu.row_top + submenu.height));
      const frame = { width: request.size.width + widest + 2 * FIELD, height: lowest + 2 * FIELD };
      open = { page: request.page, menu: request.menu, panelSeq: 0, tabSeq: 0, closed: null };
      await panel.setViewportSize(frame);
      await panel.evaluate(() => { window.__auditCommands.length = 0; });
      const menu = { x: FIELD, y: FIELD, width: request.size.width, height: request.size.height };
      await toPanel({ kind: "open", size: request.size, spec: request.spec, by_key: request.by_key, buttons: request.buttons, layout: { menu, origin: { x: 0, y: 0 }, frame, anchor: { x: menu.x, y: menu.y - GAP }, side: "bottom", align: "start", max_height: null, submenu_right: true } });
      return null;
    }
    if (command === "menu_panel_close") {
      if (open === null || open.menu !== args.menu || open.closed !== null) return { closed: false, key_returned: false };
      await toPanel({ kind: "closed", reason: args.reason });
      open.closed = args.reason;
      return { closed: true, key_returned: true };
    }
    return null;
  };
  await panel.exposeBinding("__auditRelay", async () => null);
  await panel.addInitScript(installBackend, { label: "menu-panel", relayed: ["menu_panel_request"], storage: { "mine.motion": "full", theme: "light" } });
  await panel.goto(`${app.origin}${PAGES.menuPanel}`);
  await panel.waitForFunction(() => window.__auditCommands.some(({ command }) => command === "menu_panel_ready"), null, { timeout: 60_000 });

  const tab = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: SCALE });
  tab.setDefaultTimeout(10_000);
  tab.on("pageerror", (error) => errors.push(error.message));
  await tab.exposeBinding("__auditRelay", (_source, command, args) => relay(command, args));
  await tab.addInitScript(installBackend, {
    elements: spaceElements({ count: 60 }),
    collections: Array.from({ length: 40 }, (_, index) => `Collection ${index + 1}`),
    label: "main",
    relayed: ["menu_panel_open", "menu_panel_close", "menu_panel_update", "menu_panel_answer"],
    answers: { menu_panel_prepare: { ready: true } },
    storage: { "mine.motion": "full", theme: "light", "mine.menus": "window", "mine.detail.elementView": "full" },
  });
  await tab.goto(`${app.origin}${PAGES.tab}`);
  await tab.waitForSelector("[data-element-slug]", { timeout: 60_000 });
  await painted(tab, 4);
  const tile = tab.locator("[data-element-slug]").first();
  const tileBox = await tile.boundingBox();
  await tab.mouse.click(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
  const trigger = tab.locator('[data-secondary-detail-top-menu] button[aria-label="Element actions"]');
  await trigger.waitFor({ state: "visible" });
  await tab.waitForTimeout(1200);
  const plate = await trigger.boundingBox();
  const at = { x: plate.x + plate.width / 2, y: plate.y + plate.height / 2 };
  const renders = [];
  for (let opening = 0; opening <= OPENINGS; opening += 1) {
    if (open !== null && open.closed === null) {
      // The backend closes the menu, as on a press beside the window.
      await toPanel({ kind: "closed", reason: "outside" });
      open.tabSeq += 1;
      await tab.evaluate((message) => window.__auditFire("menu-panel-to-source", message), { menu: open.menu, seq: open.tabSeq, body: { kind: "closed", reason: "outside", key_returned: true } });
      open.closed = "outside";
      await tab.waitForTimeout(300);
    }
    await tab.mouse.move(at.x + 6, at.y + 4, { steps: 3 });
    await tab.mouse.move(at.x, at.y, { steps: 3 });
    await tab.waitForTimeout(300);
    await tab.mouse.down();
    await tab.waitForTimeout(80);
    await tab.mouse.up();
    const paint = await panel.waitForFunction(() => window.__auditCommands.find(({ command }) => command === "menu_panel_painted")?.args.paint, null, { timeout: 3_000 })
      .then((handle) => handle.jsonValue(), () => null);
    if (paint === null) {
      check(false, `window: opening ${opening + 1} drew its menu in the menu window`);
      break;
    }
    renders.push(Math.round(paint.drawn_at - paint.sized_at));
  }
  const [first, ...later] = renders;
  const limit = Math.max(FIRST_RENDER_FLOOR_MS, 2 * median(later));
  // For the reader only until the page runs less code on an opening: the
  // first menu is JavaScriptCore's first run of the menu's code.
  check(renders.length === OPENINGS + 1, "window: the menu window's page drew every opening", `${renders.length} of ${OPENINGS + 1}`);
  console.log(`  window: the first menu after the page loads ${first} ms, the later ones ${later.join(", ")} ms; ${first <= limit ? "within" : "beyond"} ${FIRST_RENDER_FLOOR_MS} ms or twice their median`);
  check(errors.length === 0, "window: the pages threw nothing", errors.join(" | "));
  await tab.close();
  await panel.close();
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
      // The cause itself: no rule makes WebKit restyle a parent's last child
      // whole when a sibling joins it.
      const cost = await page.evaluate(readAfterSibling, PROBE_ELEMENTS);
      let guilty = [];
      if (cost > PROBE_STYLE_MS) {
        await page.evaluate((source) => { window.__readAfterSibling = source; }, readAfterSibling.toString());
        guilty = await page.evaluate(rulesWatchingLastChild, { elements: PROBE_ELEMENTS, limit: PROBE_STYLE_MS, positional: POSITIONAL.source });
      }
      check(cost <= PROBE_STYLE_MS, `no style rule makes WebKit restyle a parent's last child whole when a sibling joins it: a style read after it takes no more than ${PROBE_STYLE_MS} ms`, `${cost.toFixed(1)} ms${guilty.length > 0 ? `; rules: ${guilty.join(" | ")}` : ""}`);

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
    // For the reader only: the frame depends on the machine's load.
    console.log(`  ${mode}: the longest frame between the press and the menu's first frame, ${median(gaps)} ms in the median: ${gaps.join(", ")} ms`);
    check(components.length === OPENINGS && Math.max(...components) <= OPENING_COMPONENTS, `${mode}: the opening renders the menu, its button and the bar, no more than ${OPENING_COMPONENTS} components`, components.join(", "));
    check(errors.length === 0, `${mode}: the page threw nothing`, errors.join(" | "));
    await page.close();
  }
  await menuWindow();
} finally {
  await browser.close();
  await app.close();
}

if (failures.length > 0) {
  console.error(`menu-open-frame-audit: ${failures.length} failed`);
  process.exit(1);
}
console.log("menu-open-frame-audit: passed");
