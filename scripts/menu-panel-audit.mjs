// Menu window (SPEC_MENU_WINDOW.md, МО74; DESIGN_SYSTEM.md, «Меню в
// отдельном окне»): the menu panel's page in WebKit without a window,
// its own Vite (audit-vite.mjs). It holds what the panel's window shows to
// its pixels, for every menu that opens in the panel:
//
// - at rest the page draws nothing: every pixel of a snapshot with no
//   background is clear, in both themes. The panel's first run in the app
//   (15.11.2026) stood as an opaque square the size of the panel: global.css
//   paints `#root` with the theme's background by its id;
// - a menu the page draws whole (under the system's Reduce transparency,
//   SPEC_GLASS_MENUS.md, ГМ6) is opaque, its shadow is drawn by the page and
//   lies whole inside the panel's frame, and everything else stays clear;
// - the menu as laid out is the size the page it came from counts from its
//   description (`menuSpecSize`): the backend sets the panel's frame by that
//   count before the panel's page has drawn anything (МО28, МО29). A menu
//   whose height changes while open is counted at its largest and is never
//   drawn larger;
// - the menu stands where the backend's layout puts it, for a button's menu
//   and for a right click's, whose corner the backend sets on the point of
//   the click with no offset (МО10): the page adds none of its own;
// - a group of rows has icons on all of them or on none, and only a group
//   with icons keeps a place for them: every other label starts at its row's
//   edge (SPEC_MENU_WINDOW.md, 2.3);
// - a submenu opens inside the frame on the side the backend chose, no
//   larger than counted (МО31);
// - the page draws a menu only once its area is the frame the backend set
//   for it (МО30);
// - the keys work in the page (МО49 to МО51): the arrows, Enter, Escape, the
//   search field's own Escape, typing;
// - otherwise the backend draws a menu's surfaces and the page their
//   content alone (МО76а): the page paints no fill, border or shadow of a
//   surface the backend has, and tells it the ones its own styles give. The
//   two are one thing in every frame (МО76, МО77): the content is never seen
//   without its surface, moves as the page told the backend, and never shows
//   outside the surface. One of the two paints a surface in every frame,
//   never both, the changes of the look included (МО79);
// - a submenu hides its menu's content under it as its surface does the
//   menu's (МО76б).
//
// The backend's messages come as it sends them: one event, the menu named by
// its page and its number, each message counted (МО35, МО36).
//
// The page's Tauri is a stand-in that delivers the backend's events and
// records the page's commands.
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { PNG } from "pngjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";
import { menuLines } from "./menu-lines.mjs";

/** The panel before its first menu (src-tauri/src/menu_panel/geometry.rs,
 *  `REST_WIDTH_PX`, `REST_HEIGHT_PX`). */
const REST = { width: 264, height: 56 };
const FIELD = 12;

function installTauri() {
  const callbacks = new Map();
  const listeners = [];
  let next = 1;
  window.__auditCommands = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "menu-panel" }, currentWebview: { label: "menu-panel" } },
    transformCallback(callback) {
      const id = next++;
      callbacks.set(id, callback);
      return id;
    },
    async invoke(command, args) {
      if (command === "plugin:event|listen") {
        listeners.push({ event: args.event, handler: args.handler });
        return listeners.length;
      }
      window.__auditCommands.push({ command, args });
      if (command !== "menu_panel_glass") return null;
      // The backend draws the surfaces where it is asked (МО76). They may
      // stand there from the moment the page asks, and are known to stand
      // there at the answer, `frames` of the page later. Refused, what stood
      // stays (МО78).
      const laid = (window.__auditLaid ??= { asked: [], answered: [] });
      const { frames = 0, answer = true } = window.__auditGlass ?? {};
      laid.asked = args.glass.shapes;
      for (let frame = 0; frame < frames; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
      if (answer === null) return new Promise(() => undefined);
      if (answer) laid.answered = args.glass.shapes;
      else laid.asked = laid.answered;
      return answer;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__auditFire = (event, payload) => {
    for (const listener of listeners) {
      if (listener.event === event) callbacks.get(listener.handler)?.({ event, id: 0, payload });
    }
  };
}

/** Pixels with any alpha in `png` inside `rect`, or outside it with `outside`. */
function opaquePixels(png, rect = null, outside = false) {
  let count = 0;
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const inRect = rect !== null && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      if (rect !== null && inRect === outside) continue;
      if (png.data[(y * png.width + x) * 4 + 3] > 0) count += 1;
    }
  }
  return count;
}

function alphaAt(png, x, y) {
  return png.data[(Math.round(y) * png.width + Math.round(x)) * 4 + 3];
}

/** Twenty collections: the picker's list at its most rows, and a scroll. */
const MANY = Array.from({ length: 20 }, (_, index) => ({ tag: `Collection ${String(index + 1).padStart(2, "0")}`, count: index }));
/** A name longer than any menu's row: a space's, and a collection's. */
const LONG_NAME = "A name of a space or a collection that no menu shows whole";
MANY[2].tag = LONG_NAME;

/** The menus that open in the panel, by what the page they come from holds. */
const SHAPES = [
  { name: "element menu: link, collection, table", kind: "menu", hasUrl: true, disconnectFrom: "Web", table: true, tags: MANY, rightClick: false },
  { name: "element menu: no link", kind: "menu", hasUrl: false, disconnectFrom: null, table: false, tags: [{ tag: "Web", count: 1 }], rightClick: false },
  { name: "element menu by a right click", kind: "menu", hasUrl: true, disconnectFrom: null, table: false, tags: MANY, rightClick: true },
  { name: "Connect: many collections", kind: "connect", tags: MANY, rightClick: false },
  { name: "Connect: one collection, turned at the screen's right edge", kind: "connect", tags: [{ tag: "Web", count: 1 }], rightClick: false, turned: true },
  { name: "selection's menu by a right click", kind: "group", error: null, tags: MANY, rightClick: true },
  { name: "selection's menu with a failed read", kind: "group", error: "The collections could not be read.", tags: MANY, rightClick: false },
  { name: "selection's Connect", kind: "group-connect", tags: MANY, rightClick: false },
  { name: "media file's menu", kind: "media", error: null, tags: MANY, rightClick: false },
  { name: "media file's menu with a failed copy", kind: "media", error: "Media file was not found.", tags: MANY, rightClick: true },
  { name: "media file's menu while a copy waits for iCloud", kind: "media", error: null, waiting: "Downloading from iCloud", tags: MANY, rightClick: true },
  { name: "new element's collection", kind: "new-element", tags: MANY, rightClick: false },
  { name: "embedded video's menu, a download running", kind: "source-video", tags: [], rightClick: true },
  { name: "feed's Display panel", kind: "display-feed", tags: [], rightClick: false },
  { name: "graph's Display panel", kind: "display-graph", tags: [], rightClick: false },
  { name: "settings window's open spaces", kind: "open-spaces", tags: [], rightClick: false },
  { name: "settings window's space actions", kind: "space-actions", tags: [], rightClick: false },
  { name: "space menu: ten spaces", kind: "spaces", count: 10, tags: [], rightClick: false },
  { name: "space menu: two spaces, one gone", kind: "spaces", count: 2, tags: [], rightClick: false },
  { name: "collection row's menu, its page not found yet", kind: "collection-row", tags: [], rightClick: true },
  { name: "tab's menu, the only tab's", kind: "tab", tags: [], rightClick: true },
];

/** Build the opening of `shape` in the page and keep it there: the menu's
 *  description, the sizes its page counts, and the frame and the layout the
 *  backend makes of them for a menu at the frame's corner
 *  (src-tauri/src/menu_panel/geometry.rs, `panel_frame`, `panel_anchor`). */
async function prepare(page, shape) {
  return page.evaluate(async ({ shape, FIELD, LONG_NAME }) => {
    const { elementConnectSpec, elementMenuSpec } = await import("/src/lib/elementMenuEntries.ts");
    const { groupConnectSpec, groupSelectionSpec } = await import("/src/lib/groupSelectionMenu.ts");
    const { mediaAssetSpec, newElementSpec, sourceVideoSpec } = await import("/src/lib/openElementMenus.ts");
    const { displayChoice, displaySpec } = await import("/src/lib/displayMenu.ts");
    const { tabMenuSpec } = await import("/src/tabbar/barMenus.ts");
    const { collectionRowSpec } = await import("/src/lib/collectionRowMenu.ts");
    const { spaceMenuSpec } = await import("/src/components/VaultSwitcher.tsx");
    const { menuItem, menuSpecSize } = await import("/src/lib/menuSpec.ts");
    const choices = (...labels) => labels.map((label) => ({ value: label, label }));
    const chrome = {
      "display-feed": () => displaySpec([
        displayChoice("show", "Text Under Media", "Always", choices("Always", "On Hover")),
        [
          { kind: "caption", text: "Text Includes" },
          { kind: "checkbox", id: "text.name", label: "Name", checked: true },
          { kind: "checkbox", id: "text.headingAndText", label: "Excerpt", checked: true },
          { kind: "checkbox", id: "text.author", label: "Author", checked: true },
        ],
        displayChoice("sort", "Sort", shape.sort ?? "Newest First", choices("Newest First", "Oldest First")),
      ]),
      "display-graph": () => displaySpec([
        [
          { kind: "caption", text: "Links" },
          { kind: "checkbox", id: "links.wikilinks", label: "Wikilinks", checked: true },
          { kind: "checkbox", id: "links.related", label: "Related notes", checked: false },
        ],
      ]),
      // A space's name longer than the row is cut, the menu keeps its width.
      "open-spaces": () => ({
        role: "action",
        entries: [{
          kind: "radio",
          id: "space",
          value: "mine",
          options: [
            { value: "mine", label: "Mine" },
            { value: "archive", label: "An archive of everything saved before the move to the new library" },
          ],
          closes: true,
        }],
      }),
      spaces: () => spaceMenuSpec(
        Array.from({ length: shape.count }, (_, index) => ({ path: `/spaces/Space ${index + 1}`, name: index === 1 ? LONG_NAME : `Space ${index + 1}`, tab: index % 2 === 0 })),
        shape.count < 8 ? [{ path: "/spaces/Gone", name: "Gone", tab: false }] : [],
        true,
      ),
      "collection-row": () => collectionRowSpec({ pageFound: false }),
      tab: () => tabMenuSpec(0, 1),
      "space-actions": () => ({
        role: "action",
        entries: [menuItem("remove", "Remove Space", { icon: "unlink", variant: "detach", detail: "Files stay on disk" })],
      }),
    };
    const picker = { element: "element", selected: ["Web"], tags: shape.tags, currentTag: "Web" };
    const groupPicker = { elements: ["one", "two"], tags: shape.tags, lookup: new Map([["one", ["Collection 01"]], ["two", ["Collection 01"]]]) };
    const spec = shape.kind in chrome
      ? chrome[shape.kind]()
      : shape.kind === "connect"
      ? elementConnectSpec(picker)
      : shape.kind === "group-connect"
        ? groupConnectSpec(groupPicker)
        : shape.kind === "group"
          ? groupSelectionSpec({ count: 2, inCollection: true, error: shape.error, picker: groupPicker })
          : shape.kind === "media"
            ? mediaAssetSpec({
              tags: shape.tags,
              currentTag: "Web",
              copyNote: shape.error !== null
                ? { text: shape.error, tone: "error" }
                : shape.waiting ? { text: shape.waiting, tone: "waiting" } : null,
            })
            : shape.kind === "new-element"
              ? newElementSpec(shape.tags, "Web")
              : shape.kind === "source-video"
                ? sourceVideoSpec({ downloading: true })
                : elementMenuSpec({
                  hasUrl: shape.hasUrl,
                  disconnectFrom: shape.disconnectFrom,
                  tableCommands: shape.table ? [{ id: "a", label: "Add Row Above", destructive: false, separatorBefore: false }] : [],
                  picker,
                });
    const { size, submenus } = menuSpecSize(spec);
    const menu = { x: FIELD, y: FIELD, width: size.width, height: size.height };
    const widest = Math.max(0, ...submenus.map((submenu) => submenu.width));
    const lowest = Math.max(size.height, ...submenus.map((submenu) => submenu.row_top + submenu.height));
    const frame = { width: size.width + widest + 2 * FIELD, height: lowest + 2 * FIELD };
    // A button's menu opens right and down off its plate, its left edge on
    // the plate's; turned at the screen's right edge, its right edge on the
    // plate's (SPEC_MENU_WINDOW.md, МО7).
    const anchor = shape.rightClick
      ? { anchor: { x: menu.x - 4, y: menu.y }, side: "right", align: "start" }
      : shape.turned
        ? { anchor: { x: menu.x + menu.width, y: menu.y - 4 }, side: "bottom", align: "end" }
        : { anchor: { x: menu.x, y: menu.y - 4 }, side: "bottom", align: "start" };
    window.__auditMenu = (window.__auditMenu ?? 0) + 1;
    window.__auditOpening = {
      source: "tab-audit",
      menu: window.__auditMenu,
      seq: 1,
      body: {
        kind: "open",
        size,
        spec,
        by_key: false,
        buttons: null,
        layout: { menu, origin: { x: 0, y: 0 }, frame, ...anchor, max_height: null, submenu_right: true },
      },
    };
    return { size, submenus, frame };
  }, { shape, FIELD, LONG_NAME });
}

/** The backend's opening kept by `prepare` reaches the page. */
async function fire(page) {
  await page.evaluate(async () => {
    window.__auditFire("menu-panel-to-page", window.__auditOpening);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

/** The backend closes the menu the page draws: its message number `seq` of
 *  the menu, the second unless the page has heard more. */
async function closeMenu(page, seq = 2) {
  await page.evaluate(async (seq) => {
    window.__auditFire("menu-panel-to-page", { source: "tab-audit", menu: window.__auditMenu, seq, body: { kind: "closed", reason: "outside" } });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, seq);
  await page.waitForFunction(() => document.querySelector("[data-menu-panel-surface]") === null);
}

/** What the page asked of the backend for the menu it draws now. */
async function requests(page) {
  return page.evaluate(() => window.__auditCommands
    .filter(({ command, args }) => command === "menu_panel_request" && args.request.menu === window.__auditMenu)
    .map(({ args }) => args.request));
}

function alphaOf(color) {
  const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(color);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(color);
  return rgba ? Number(rgba[1]) : 1;
}

/** Record every frame of the page as it is painted: each menu surface, the
 *  surfaces the backend may have, and the time of the page's timeline. */
async function record(page) {
  await page.evaluate(() => {
    const frames = (window.__auditFrames = []);
    const channel = new MessageChannel();
    let on = true;
    let drawn = 0;
    window.__auditStop = () => {
      on = false;
    };
    // After the frame's callbacks and its painting: what was painted.
    channel.port1.onmessage = () => {
      frames.push({
        at: document.timeline.currentTime,
        drawn,
        origin: performance.timeOrigin,
        laid: JSON.parse(JSON.stringify(window.__auditLaid ?? { asked: [], answered: [] })),
        surfaces: Array.from(document.querySelectorAll("[data-floating-menu]")).map((node) => {
          const style = getComputedStyle(node);
          const { x, y, width, height } = node.getBoundingClientRect();
          const started = node.getAnimations().find((animation) => "animationName" in animation)?.startTime ?? null;
          return { slot: node.dataset.slot, state: node.dataset.state, started, opacity: Number(style.opacity), fill: style.backgroundColor, line: style.borderTopColor, shadow: style.boxShadow, mark: node.dataset.menuGlass ?? null, clip: style.clipPath, cover: Number(style.getPropertyValue("--menu-cover-1")), mask: style.maskImage, x, y, width, height };
        }).filter(({ y }) => y >= 0),
        // WebKit gives a running animation's style at the time it is asked.
        read: performance.now(),
      });
      if (on) requestAnimationFrame(tick);
    };
    const tick = () => {
      // The time of the frame: on a busy page the timeline has gone on by
      // the time the message is heard.
      drawn = document.timeline.currentTime;
      channel.port2.postMessage(null);
    };
    requestAnimationFrame(tick);
  });
}

async function recorded(page) {
  return page.evaluate(() => {
    window.__auditStop();
    return window.__auditFrames;
  });
}

/** Whether a computed `box-shadow` is seen. */
function castsShadow(shadow) {
  return (shadow.match(/(?:rgba?|color)\([^)]*\)/g) ?? []).some((color) => alphaOf(color) > 0);
}

/** The part of a recorded surface's content its `clip-path` leaves. */
function shownContent({ x, y, width, height, clip }) {
  const [top = 0, right = top, bottom = top, left = right] = (/^inset\(([^)]*)\)$/.exec(clip)?.[1] ?? "0px").split(" ").map(Number.parseFloat);
  return { x: x + left, y: y + top, width: width - left - right, height: height - top - bottom };
}

/** What is wrong with who paints the surfaces of a recorded `frame`: each
 *  one whole, by the page or by the backend. */
function wrongPainter({ laid, surfaces }) {
  const wrong = [];
  const seen = surfaces.filter(({ opacity }) => opacity > 0);
  // The backend may have them from the asking, and surely has them from the
  // answer.
  const surely = laid.answered.filter(({ id }) => laid.asked.some((shape) => shape.id === id));
  for (const surface of seen) {
    const [fill, line] = [alphaOf(surface.fill), alphaOf(surface.line)];
    const shadow = castsShadow(surface.shadow);
    if (surface.mark === "on" || surface.mark === "held") {
      if (fill > 0 || line > 0 || shadow) wrong.push(`the page paints a surface of the backend's: ${JSON.stringify(surface)}`);
    } else if (fill < 1 || line < 1) wrong.push(`nobody paints a surface whole: ${JSON.stringify(surface)}`);
    if (surface.mark === "solid" && shadow) wrong.push("the page casts a shadow while it hands a surface over");
    if (surface.mark === "read") wrong.push("a frame shows a surface as it is read");
  }
  const native = seen.filter(({ mark }) => mark === "on").length;
  if (surely.length < native) wrong.push(`${native} surface(s) are the backend's, it has ${surely.length}`);
  if (seen.some(({ mark, shadow }) => mark === null && castsShadow(shadow)) && laid.asked.length + laid.answered.length > 0) wrong.push("the page and the backend both paint a surface");
  return wrong;
}

/** Every request for the surfaces of the menu now drawn. */
async function glassRequests(page) {
  return page.evaluate(() => window.__auditCommands
    .filter(({ command, args }) => command === "menu_panel_glass" && args.glass.menu === window.__auditMenu)
    .map(({ args }) => args.glass.shapes));
}

/** How far `cubic-bezier(x1, y1, x2, y2)` has come at `time` of its time. */
function eased([x1, y1, x2, y2], time) {
  const at = (a, b, s) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3;
  let [low, high] = [0, 1];
  for (let step = 0; step < 40; step += 1) {
    const middle = (low + high) / 2;
    if (at(x1, x2, middle) < time) low = middle;
    else high = middle;
  }
  return at(y1, y2, (low + high) / 2);
}

/** How the backend shows the material of `shape` at `epoch`, by the numbers
 *  the page gave it: its opacity and its box. */
function materialAt(shape, epoch) {
  const { motion } = shape;
  const time = Math.min(1, Math.max(0, (epoch - motion.start) / motion.duration));
  const done = eased(motion.curve, time);
  const of = (name) => motion.from[name] + (motion.to[name] - motion.from[name]) * done;
  const scale = of("scale");
  return {
    opacity: of("opacity"),
    x: shape.x + motion.origin.x * (1 - scale) + of("x"),
    y: shape.y + motion.origin.y * (1 - scale) + of("y"),
    width: shape.width * scale,
    height: shape.height * scale,
  };
}

async function surfaceBox(page) {
  return page.evaluate(() => {
    const surface = document.querySelector("[data-menu-panel-surface]");
    if (surface === null) return null;
    const box = surface.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, shadow: getComputedStyle(surface).boxShadow };
  });
}

/** Where the labels of the rows drawn now stand: each row's group, whether it
 *  leads with an icon, and how far its label is from the row's inset. */
async function labelStarts(page) {
  return page.evaluate(() => {
    let group = 0;
    const rows = [];
    // A list's groups of pinned commands stand under lines of their own, no separators.
    const PINNED = "[data-vault-switcher-pinned-actions] > *";
    for (const node of document.querySelectorAll(`[data-floating-menu] :is([role='menuitem'], [role='separator'], ${PINNED})`)) {
      if (node.matches(`[role='separator'], ${PINNED}`)) {
        group += 1;
        continue;
      }
      const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      range.selectNodeContents(texts.nextNode());
      const inset = node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft);
      rows.push({
        group,
        text: node.textContent.trim(),
        icon: node.querySelector("[data-menu-icon-slot] svg") !== null,
        // The icon's colour at rest: a lit row's and a disabled one's differ.
        color: node.matches(":focus, :disabled, [data-disabled], [data-search-menu-action-active]")
          ? null
          : getComputedStyle(node.querySelector("[data-menu-icon-slot] svg") ?? node).color,
        start: Math.round((range.getBoundingClientRect().left - inset) * 10) / 10,
      });
    }
    return rows;
  });
}

/** An icon's place before a label: the icon 13 px, the row's gap 8 px. */
const ICON_PLACE_PX = 13 + 8;

function misplacedLabels(rows) {
  const withIcons = new Set(rows.filter(({ icon }) => icon).map(({ group }) => group));
  return rows.filter(({ group, icon, start }) => icon !== withIcons.has(group) || Math.abs(start - (icon ? ICON_PLACE_PX : 0)) > 1);
}

/** Where the rows of the open menus stand, and what stands in them
 *  (DESIGN_SYSTEM.md, «Поля строки меню»): a row 4 px from its surface's
 *  edges, a text 8 px from its row's, and a cut name that gives room only to
 *  what shows beside it. */
async function insetFaults(page) {
  return page.evaluate((iconPlace) => {
    const ROWS = "[role^='menuitem'], [data-collection-picker-row], [data-collection-picker-create], [data-vault-switcher-unavailable], input";
    const near = (value, expected) => Math.abs(value - expected) <= 0.6;
    const shows = (node, root) => {
      for (let at = node; at !== null && at !== root.parentElement; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
      }
      return true;
    };
    const faults = [];
    for (const surface of document.querySelectorAll("[data-floating-menu]")) {
      const edge = surface.getBoundingClientRect();
      const inner = { left: edge.left + 1 + 4, right: edge.right - 1 - 4 };
      for (const list of surface.querySelectorAll("[data-menu-row-size]:has([data-collection-picker-row], [role^='menuitem'])")) {
        const first = list.querySelector(ROWS);
        const top = first.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
        if (!near(top, 4)) faults.push(`the list's first row is ${top} px under its edge`);
      }
      for (const row of surface.querySelectorAll(ROWS)) {
        const name = (row.textContent.trim() || row.placeholder).slice(0, 30);
        const box = row.getBoundingClientRect();
        if (!near(box.left, inner.left) || !near(box.right, inner.right)) faults.push(`${name}: the row stands ${box.left - edge.left} and ${edge.right - box.right} px from the menu's edges`);
        // What shows in the row, its actions beside it among them: a text,
        // or a button with a plate of its own.
        const holder = row.closest("[data-vault-switcher-row]") ?? row;
        const texts = [];
        const beside = [];
        for (const button of holder.querySelectorAll("button")) {
          if (button !== row && shows(button, holder)) beside.push(button.getBoundingClientRect().left);
        }
        const walk = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) {
          const parent = walk.currentNode.parentElement;
          const button = parent.closest("button");
          if ((button !== null && button !== row && holder.contains(button)) || !shows(parent, holder)) continue;
          const range = document.createRange();
          range.selectNodeContents(walk.currentNode);
          const text = range.getBoundingClientRect();
          const cut = parent.scrollWidth > parent.clientWidth + 1;
          texts.push({ left: text.left, right: cut ? parent.getBoundingClientRect().right : text.right, cut });
        }
        if (texts.length === 0) continue;
        const start = Math.min(...texts.map(({ left }) => left)) - box.left - 8;
        if (!near(start, 0) && !near(start, iconPlace)) faults.push(`${name}: the text starts ${start} px off its place`);
        const right = box.right - 8;
        for (const text of texts) {
          if (text.right > right + 0.6) faults.push(`${name}: a text ends ${box.right - text.right} px from the row's edge`);
          if (!text.cut) continue;
          const next = Math.min(right + 8, ...beside, ...texts.map(({ left }) => left).filter((left) => left > text.right));
          if (next - text.right > 8.6) faults.push(`${name}: cut with ${Math.round(next - text.right)} px free beside it`);
        }
      }
    }
    return faults;
  }, ICON_PLACE_PX);
}

const vite = await startAuditVite();
let browser;
const failures = [];
try {
  browser = await webkit.launch({ headless: true });
  for (const theme of ["dark", "light"]) {
    const page = await browser.newPage({ viewport: REST, deviceScaleFactor: 1 });
    page.setDefaultNavigationTimeout(COLD_START_MS);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installTauri);
    await page.addInitScript(`window.__menuLines = ${menuLines};`);
    await page.addInitScript((theme) => {
      localStorage.setItem("theme", theme);
      // The menu lands at once, at the level the person can choose.
      localStorage.setItem("mine.motion", "off");
    }, theme);
    await page.goto(`${vite.origin}/menu-panel.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.__auditCommands.some(({ command }) => command === "menu_panel_ready"));

    const rest = PNG.sync.read(await page.screenshot({ omitBackground: true }));
    const restOpaque = opaquePixels(rest);
    const backgrounds = await page.evaluate(() => ["html", "body", "#root"].map((selector) => getComputedStyle(document.querySelector(selector)).backgroundColor));
    console.log(`${theme}: at rest ${restOpaque} of ${rest.width * rest.height} pixels not clear; html, body, #root: ${backgrounds.join(", ")}`);
    if (restOpaque !== 0) failures.push(`${theme}: the page at rest is not clear`);

    // The menus the page draws whole, until the glass below.
    await page.evaluate(() => document.documentElement.setAttribute("data-reduce-transparency", ""));
    // One command's icon has one colour in every menu.
    const iconColors = new Map();
    for (const shape of SHAPES) {
      const label = `${theme}, ${shape.name}`;
      const { size, submenus, frame } = await prepare(page, shape);
      // The backend sets the panel's frame for this menu, then tells the page.
      await page.setViewportSize(frame);
      await fire(page);
      const box = await surfaceBox(page);
      if (box === null) {
        failures.push(`${label}: the menu was not drawn`);
        continue;
      }
      const painted = await page.evaluate(() => window.__auditCommands
        .filter(({ command, args }) => command === "menu_panel_painted" && args.paint.menu === window.__auditMenu)
        .map(({ args }) => args.paint).at(-1) ?? null);
      const shot = PNG.sync.read(await page.screenshot({ omitBackground: true }));
      console.log(`${label}: frame ${frame.width}x${frame.height}; counted ${size.width}x${size.height}, laid out ${box.width}x${box.height} at ${box.x},${box.y}; painted report ${JSON.stringify(painted?.measured)}`);
      if (Math.abs(box.width - size.width) > 0.5) failures.push(`${label}: the menu is not the width its role counts`);
      // The count is the largest the menu gets: a list of fewer rows than the
      // most is lower, every other menu is the count exactly.
      const lower = ((shape.kind === "connect" || shape.kind === "group-connect") && shape.tags.length < 8)
        || (shape.kind === "spaces" && shape.count < 8);
      if (lower ? box.height > size.height + 0.5 : Math.abs(box.height - size.height) > 0.5) failures.push(`${label}: the menu is not the height its description counts`);
      if (Math.abs(box.x - FIELD) > 0.5 || Math.abs(box.y - FIELD) > 0.5) failures.push(`${label}: the menu is not where the layout puts it`);
      if (painted === null) failures.push(`${label}: no paint report`);
      const labels = await labelStarts(page);
      for (const { text, icon, color } of labels) {
        if (icon && color !== null) iconColors.set(text, (iconColors.get(text) ?? new Set()).add(color));
      }
      const misplaced = misplacedLabels(labels);
      if (misplaced.length > 0) failures.push(`${label}: labels out of their group's column: ${JSON.stringify(misplaced)}`);
      for (const fault of await insetFaults(page)) failures.push(`${label}: ${fault}`);
      // The long name gives the row's buttons their room while they show.
      if (shape.kind === "spaces") {
        await page.locator("[data-vault-switcher-row]").nth(1).hover();
        await page.waitForTimeout(200);
        for (const fault of await insetFaults(page)) failures.push(`${label}, a row under the pointer: ${fault}`);
        await page.mouse.move(0, 0);
      }
      // The menu is opaque.
      if (alphaAt(shot, box.x + box.width / 2, box.y + box.height / 2) !== 255) failures.push(`${label}: the menu is not opaque`);
      // The page draws the shadow: below the menu, inside the field.
      const below = alphaAt(shot, box.x + box.width / 2, box.y + box.height + 3);
      if (!(below > 0)) failures.push(`${label}: no shadow under the menu`);
      // Nothing beyond the menu and its field: the shadow is whole inside it
      // and the rest of the frame is clear.
      const field = { x: box.x - FIELD, y: box.y - FIELD, width: box.width + 2 * FIELD, height: box.height + 2 * FIELD };
      const outside = opaquePixels(shot, field, true);
      const edgeOfField = [
        alphaAt(shot, field.x, box.y + box.height / 2),
        alphaAt(shot, field.x + field.width - 1, box.y + box.height / 2),
        alphaAt(shot, box.x + box.width / 2, field.y + field.height - 1),
      ];
      console.log(`${label}: shadow ${box.shadow}; alpha below the menu ${below}; pixels beyond the field ${outside}; alpha at the field's edges ${edgeOfField.join(", ")}`);
      if (outside !== 0) failures.push(`${label}: pixels beyond the menu's field are not clear`);
      if (edgeOfField.some((alpha) => alpha > 0)) failures.push(`${label}: the shadow reaches the field's edge`);

      // The submenu: inside the frame, right of the menu, no larger than
      // counted, and as tall as counted with a list of the most rows.
      if (submenus.length > 0) {
        await page.locator("[data-menu-panel-surface] [role='menuitem'][aria-haspopup='menu']").first().focus();
        await page.keyboard.press("ArrowRight");
        await page.waitForSelector("[data-slot='dropdown-menu-sub-content']");
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const sub = await page.evaluate(() => {
          const box = document.querySelector("[data-slot='dropdown-menu-sub-content']").getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        });
        for (const fault of await insetFaults(page)) failures.push(`${label}, with its submenu: ${fault}`);
        const counted = submenus[0];
        console.log(`${label}: submenu counted ${counted.width}x${counted.height} off row ${counted.row_top}, laid out ${sub.width}x${sub.height} at ${sub.x},${sub.y}`);
        if (sub.x < box.x + box.width - 6) failures.push(`${label}: the submenu is not right of the menu`);
        if (Math.abs(sub.y - (box.y + counted.row_top)) > 0.5) failures.push(`${label}: the submenu's top is not on its row's`);
        if (Math.abs(sub.width - counted.width) > 0.5) failures.push(`${label}: the submenu is not the width its role counts`);
        if (shape.tags.length >= 8 ? Math.abs(sub.height - counted.height) > 0.5 : sub.height > counted.height + 0.5) failures.push(`${label}: the submenu is not the height its description counts`);
        if (sub.x + sub.width > frame.width - FIELD + 0.5 || sub.y + sub.height > frame.height - FIELD + 0.5) failures.push(`${label}: the submenu does not keep the shadow's field inside the frame`);
      }
      await closeMenu(page);
    }

    for (const [command, colors] of iconColors) {
      if (colors.size > 1) failures.push(`${theme}: the icon of ${command} is ${[...colors].join(" and ")} in different menus`);
    }

    // The page draws a menu only once its area is the frame set for it (МО30).
    {
      const label = `${theme}, the frame`;
      const { frame } = await prepare(page, SHAPES[1]);
      await page.setViewportSize({ width: frame.width + 40, height: frame.height + 40 });
      await fire(page);
      if ((await surfaceBox(page)) !== null) failures.push(`${label}: a menu was drawn in another frame than its own`);
      await page.setViewportSize(frame);
      await page.waitForSelector("[data-menu-panel-surface]");
      const waited = await page.evaluate(() => window.__auditCommands
        .filter(({ command, args }) => command === "menu_panel_painted" && args.paint.menu === window.__auditMenu)
        .map(({ args }) => args.paint.sized_at - args.paint.received_at).at(-1) ?? null);
      console.log(`${label}: drawn once the area took the frame, ${waited === null ? "no report" : `${waited.toFixed(1)} ms after the opening was heard`}`);
      await closeMenu(page);
    }

    // The keys in the page (МО49 to МО51).
    {
      const label = `${theme}, the keys`;
      const { frame } = await prepare(page, SHAPES[1]);
      await page.setViewportSize(frame);
      await fire(page);
      // The arrows move the highlight row by row, down and up; Enter chooses
      // the lit row.
      const litRow = () => page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll("[data-menu-panel-surface] > [role='menuitem']"));
        return { index: rows.indexOf(document.activeElement), text: document.activeElement?.textContent?.trim() ?? null, rows: rows.length };
      });
      // Radix moves the focus of an arrow in a timeout after the key
      // (`RovingFocusGroup`): each press is read once the lit row moved off
      // the row before it, or after a second when it did not move.
      const press = async (key, before) => {
        await page.keyboard.press(key);
        await page.waitForFunction((index) => {
          const rows = Array.from(document.querySelectorAll("[data-menu-panel-surface] > [role='menuitem']"));
          return rows.indexOf(document.activeElement) !== index;
        }, before.index, { timeout: 1000 }).catch(() => {});
        return litRow();
      };
      const first = await press("ArrowDown", await litRow());
      const second = await press("ArrowDown", first);
      const third = await press("ArrowDown", second);
      const back = await press("ArrowUp", third);
      if (first.index < 0 || second.index !== first.index + 1 || back.index !== second.index) {
        failures.push(`${label}: the arrows do not move the highlight row by row: ${JSON.stringify([first, second, back])}`);
      }
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.__auditCommands.some(({ command, args }) => command === "menu_panel_request" && args.request.menu === window.__auditMenu));
      const chosen = await requests(page);
      console.log(`${label}: arrows lit ${JSON.stringify(first.text)}, then ${JSON.stringify(second.text)}; Enter asks ${JSON.stringify(chosen)}`);
      const ids = { "Reveal in Finder": "reveal", "Copy Path": "copy-path", "Rename…": "rename", Delete: "delete" };
      if (chosen.length !== 1 || chosen[0].action?.kind !== "run" || chosen[0].action.id !== ids[back.text] || chosen[0].close !== "chosen") {
        failures.push(`${label}: Enter did not choose the lit row ${JSON.stringify(back.text)} and close the menu`);
      }
      await closeMenu(page);

      // Escape closes the menu.
      await prepare(page, SHAPES[1]);
      await fire(page);
      await page.locator("[data-menu-panel-surface]").focus();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => window.__auditCommands.some(({ command, args }) => command === "menu_panel_request" && args.request.menu === window.__auditMenu));
      const escaped = await requests(page);
      if (escaped.length !== 1 || escaped[0].action !== null || escaped[0].close !== "escape") failures.push(`${label}: Escape did not close the menu as escaped`);
      await closeMenu(page);

      // The search field: typing filters the list in the page, the page the
      // menu came from hears nothing; Escape clears the query first, and
      // closes the menu when there is none.
      const connect = await prepare(page, SHAPES[3]);
      await page.setViewportSize(connect.frame);
      await fire(page);
      await page.waitForFunction(() => document.activeElement?.getAttribute("placeholder") === "Search collections...");
      await page.keyboard.type("Collection 07");
      const filtered = await page.evaluate(() => Array.from(document.querySelectorAll("[data-collection-picker-row]")).map((row) => row.textContent.trim()));
      if (filtered.length !== 1 || !filtered[0].startsWith("Collection 07")) failures.push(`${label}: typing did not filter the list to one row: ${JSON.stringify(filtered)}`);
      if ((await requests(page)).length !== 0) failures.push(`${label}: typing in the search field asked the backend`);
      await page.keyboard.press("Escape");
      const afterFirst = await page.evaluate(() => ({ value: document.activeElement?.value, rows: document.querySelectorAll("[data-collection-picker-row]").length }));
      if (afterFirst.value !== "" || afterFirst.rows < 8) failures.push(`${label}: Escape with a query did not clear the query`);
      if ((await requests(page)).length !== 0) failures.push(`${label}: Escape with a query closed the menu`);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => window.__auditCommands.some(({ command, args }) => command === "menu_panel_request" && args.request.menu === window.__auditMenu));
      const closed = await requests(page);
      console.log(`${label}: typing left ${JSON.stringify(filtered)}; Escape cleared the query, then asked ${JSON.stringify(closed)}`);
      if (closed.length !== 1 || closed[0].close !== "escape") failures.push(`${label}: Escape with no query did not close the menu`);
      await closeMenu(page);
    }
    // What comes of a choice shows in the menu, and the menu keeps its
    // frame (МО24, МО28, МО29).
    {
      const label = `${theme}, a menu that stays open`;
      const shapeOf = (kind) => SHAPES.find((shape) => shape.kind === kind);
      const asked = () => page.waitForFunction(() => window.__auditCommands.some(({ command, args }) => command === "menu_panel_request" && args.request.menu === window.__auditMenu));

      // A new element that could not be made: the words stand under the list,
      // and the list gives them its rows.
      const picker = await prepare(page, shapeOf("new-element"));
      await page.setViewportSize(picker.frame);
      await fire(page);
      const rowsShown = () => page.evaluate(() => {
        const list = document.querySelector("[data-menu-panel-surface] [data-quantized-menu-scroll-area]");
        return Math.round((list.getBoundingClientRect().height - 4) / 32);
      });
      const rowsBefore = await rowsShown();
      await page.locator("[data-menu-panel-surface] [role='menuitem']").first().click();
      await asked();
      const creating = await requests(page);
      if (creating.length !== 1 || creating[0].action?.action?.kind !== "create_element" || creating[0].close !== null) {
        failures.push(`${label}: a choice in the picker did not ask for the element alone: ${JSON.stringify(creating)}`);
      }
      const why = "This selection cannot be mapped safely to the note. Select a smaller text fragment.";
      await page.evaluate(async (message) => {
        window.__auditFire("menu-panel-to-page", { source: "tab-audit", menu: window.__auditMenu, seq: 2, body: { kind: "answer", request: 1, answer: { kind: "failed", message } } });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, why);
      await page.waitForSelector("[data-menu-panel-surface] [role='alert']");
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const failed = await page.evaluate(() => {
        const surface = document.querySelector("[data-menu-panel-surface]").getBoundingClientRect();
        const alert = document.querySelector("[data-menu-panel-surface] [role='alert']").getBoundingClientRect();
        return { bottom: surface.bottom, height: surface.height, alert: { top: alert.top, bottom: alert.bottom, height: alert.height } };
      });
      const rowsAfter = await rowsShown();
      console.log(`${label}: the picker ${picker.size.height} px in a frame of ${picker.frame.height}; with the words of a failure ${failed.height} px, the words ${failed.alert.height} px, the list ${rowsBefore} rows, then ${rowsAfter}`);
      if (failed.bottom > picker.frame.height - FIELD + 0.5) failures.push(`${label}: the picker with the words of a failure leaves its frame`);
      if (failed.alert.bottom > failed.bottom + 0.5 || failed.alert.height < 16) failures.push(`${label}: the words of a failure are not whole inside the picker`);
      if (rowsAfter >= rowsBefore || rowsAfter < 1) failures.push(`${label}: the list did not give its rows to the words of a failure`);
      await closeMenu(page, 3);

      // Copy Media: the page the menu came from hears the choice; the menu
      // window does not close the menu, the page does once the copy is done.
      const media = await prepare(page, shapeOf("media"));
      await page.setViewportSize(media.frame);
      await fire(page);
      await page.locator("[data-menu-panel-surface] [role='menuitem']", { hasText: "Copy Media" }).click();
      await asked();
      const copied = await requests(page);
      const still = await surfaceBox(page);
      console.log(`${label}: Copy Media asks ${JSON.stringify(copied)}`);
      if (copied.length !== 1 || copied[0].action?.id !== "copy-media" || copied[0].close !== null) failures.push(`${label}: Copy Media closed the menu`);
      if (still === null) failures.push(`${label}: the menu is gone after Copy Media`);
      await closeMenu(page);

      // A command that cannot be chosen takes no press.
      const video = await prepare(page, shapeOf("source-video"));
      await page.setViewportSize(video.frame);
      await fire(page);
      await page.locator("[data-menu-panel-surface] [role='menuitem']", { hasText: "Download Media" }).click({ force: true });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if ((await requests(page)).length !== 0) failures.push(`${label}: a command that cannot be chosen was chosen`);
      await closeMenu(page);

      // A row's button of the list of spaces says what it does in a tooltip
      // that stays inside the panel's frame (МО27).
      const spaces = await prepare(page, SHAPES.find((shape) => shape.kind === "spaces" && shape.count === 10));
      await page.setViewportSize(spaces.frame);
      await fire(page);
      const lastRow = page.locator("[data-menu-panel-surface] [data-vault-switcher-row]").nth(7);
      await lastRow.hover();
      const remove = lastRow.locator("button[aria-label^='Remove']");
      await remove.hover();
      await page.waitForSelector("[data-slot='tooltip-content']");
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const tooltip = await page.evaluate(() => {
        const box = document.querySelector("[data-slot='tooltip-content']").getBoundingClientRect();
        return { x: box.x, y: box.y, right: box.right, bottom: box.bottom, text: document.querySelector("[data-slot='tooltip-content']").textContent };
      });
      console.log(`${label}: a row's tooltip ${JSON.stringify(tooltip)} in a frame of ${spaces.frame.width}x${spaces.frame.height}`);
      if (!tooltip.text.includes("Remove from the list")) failures.push(`${label}: the tooltip does not say what the button does`);
      if (tooltip.x < 0 || tooltip.y < 0 || tooltip.right > spaces.frame.width + 0.5 || tooltip.bottom > spaces.frame.height + 0.5) {
        failures.push(`${label}: a row's tooltip leaves the panel's frame`);
      }
      await remove.click();
      await asked();
      const forgotten = await requests(page);
      if (forgotten.length !== 1 || forgotten[0].action?.action?.kind !== "forget_space" || forgotten[0].close !== "chosen") {
        failures.push(`${label}: the button did not ask to forget the space and close the menu: ${JSON.stringify(forgotten)}`);
      }
      await closeMenu(page);

      // A choice of the Display panel: the page the menu came from hears it,
      // the menu stays, and the tick moves with the next description.
      const display = await prepare(page, shapeOf("display-feed"));
      await page.setViewportSize(display.frame);
      await fire(page);
      const ticked = () => page.evaluate(() => Array.from(document.querySelectorAll("[data-menu-panel-surface] [role='menuitemradio'][aria-checked='true']")).map((row) => row.textContent.trim()));
      const tickedBefore = await ticked();
      await page.locator("[data-menu-panel-surface] [role='menuitemradio']", { hasText: "Oldest First" }).click();
      await asked();
      const chosen = await requests(page);
      if (chosen.length !== 1 || chosen[0].action?.kind !== "choose" || chosen[0].action.id !== "sort" || chosen[0].action.value !== "Oldest First" || chosen[0].close !== null) {
        failures.push(`${label}: a choice of the Display panel did not ask for the value alone: ${JSON.stringify(chosen)}`);
      }
      await page.evaluate(async () => {
        const next = JSON.parse(JSON.stringify(window.__auditOpening.body.spec));
        next.entries.find((entry) => entry.id === "sort").value = "Oldest First";
        window.__auditFire("menu-panel-to-page", { source: "tab-audit", menu: window.__auditMenu, seq: 2, body: { kind: "update", spec: next } });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const tickedAfter = await ticked();
      const displayBox = await surfaceBox(page);
      console.log(`${label}: the Display panel ticked ${JSON.stringify(tickedBefore)}, then ${JSON.stringify(tickedAfter)}`);
      if (tickedBefore.at(-1) !== "Newest First" || tickedAfter.at(-1) !== "Oldest First" || tickedAfter.length !== tickedBefore.length) failures.push(`${label}: the tick did not move with the next description`);
      if (displayBox === null || Math.abs(displayBox.height - display.size.height) > 0.5) failures.push(`${label}: the Display panel changed its size with a choice`);
      await closeMenu(page, 3);
    }
    // The lines of every menu and of its submenu on the glass: each border
    // and strip drawn inside a surface, whatever its element, is the
    // surface's own line (SPEC_GLASS_MENUS.md, ГМ9). On a solid menu its
    // line and any other of the palette's are one colour.
    await page.evaluate(() => document.documentElement.removeAttribute("data-reduce-transparency"));
    {
      let found = 0;
      const holdLines = async (label) => {
        await page.waitForFunction(() => Array.from(document.querySelectorAll("[data-floating-menu]")).every((surface) => surface.dataset.menuGlass === "on"));
        const surfaces = await page.evaluate(() => Array.from(document.querySelectorAll("[data-floating-menu]")).map((surface) => {
          const lines = window.__menuLines(surface);
          surface.setAttribute("data-menu-glass", "read");
          const line = getComputedStyle(surface).borderTopColor;
          surface.setAttribute("data-menu-glass", "on");
          return { line, lines };
        }));
        const lines = surfaces.flatMap((surface) => surface.lines);
        found += lines.length;
        console.log(`${label}: ${lines.length} line(s) inside ${surfaces.length} surface(s)`);
        for (const { line, lines } of surfaces) {
          if (alphaOf(line) >= 0.2) failures.push(`${label}: the menu's own line is no glass line: ${line}`);
          for (const { by, color } of lines) if (color !== line) failures.push(`${label}: a line is ${color}, the menu's is ${line}: ${by}`);
        }
      };
      for (const shape of SHAPES) {
        const label = `${theme}, the lines, ${shape.name}`;
        const { submenus, frame } = await prepare(page, shape);
        await page.setViewportSize(frame);
        await fire(page);
        await page.waitForSelector("[data-menu-panel-surface]");
        await holdLines(label);
        if (submenus.length > 0) {
          await page.locator("[data-menu-panel-surface] [role='menuitem'][aria-haspopup='menu']").first().focus();
          await page.keyboard.press("ArrowRight");
          await page.waitForSelector("[data-slot='dropdown-menu-sub-content']");
          await holdLines(`${label}, with its submenu`);
        }
        await closeMenu(page);
      }
      if (found === 0) failures.push(`${theme}, the lines: no line was found in any menu`);
    }
    // The glass (SPEC_MENU_WINDOW.md, МО75, МО76): on Radix's real layout,
    // the page asks for each surface of the menu exactly where its content
    // stands, inside the frame, painted as the page's own styles say, and
    // then paints none of it; a submenu adds its own surface, and a closing
    // takes them away.
    {
      const label = `${theme}, the glass`;
      const { frame } = await prepare(page, SHAPES[0]);
      await page.setViewportSize(frame);
      await fire(page);
      /** The last surfaces the page asked for this menu, and where the open
       *  ones stand now. */
      const asked = () => page.evaluate(async () => {
        // Where the surfaces stand once every entrance has played: a surface
        // measured in the middle of its entrance stood elsewhere.
        await Promise.all(document.getAnimations().map((animation) => animation.finished));
        const calls = window.__auditCommands.filter(({ command, args }) => command === "menu_panel_glass" && args.glass.menu === window.__auditMenu);
        const surfaces = Array.from(document.querySelectorAll("[data-floating-menu][data-state='open']")).map((node) => {
          const box = node.getBoundingClientRect();
          const glass = node.getAttribute("data-menu-glass");
          node.setAttribute("data-menu-glass", "read");
          const { backgroundColor: fill, borderTopColor: line, borderTopWidth: lineWidth, boxShadow: shadow } = getComputedStyle(node);
          node.setAttribute("data-menu-glass", glass);
          return { x: box.x, y: box.y, width: box.width, height: box.height, glass, fill, line, lineWidth, shadow };
        });
        return { calls: calls.length, shapes: calls.at(-1)?.args.glass.shapes ?? null, surfaces };
      });
      const tinted = (count) => page.waitForFunction((count) => document.querySelectorAll("[data-floating-menu][data-menu-glass='on']").length === count, count, { timeout: 5000 }).then(() => true, () => false);
      const holds = async (count, what) => {
        const laid = await tinted(count);
        const seen = await asked();
        console.log(`${label}, ${what}: asked ${JSON.stringify(seen.shapes)} for surfaces ${JSON.stringify(seen.surfaces)}`);
        if (!laid) failures.push(`${label}, ${what}: ${count} surface(s) did not go to the backend`);
        if (seen.shapes === null || seen.shapes.length !== seen.surfaces.length) {
          failures.push(`${label}, ${what}: the page asked for ${seen.shapes?.length ?? 0} surface(s), ${seen.surfaces.length} are open`);
          return;
        }
        seen.shapes.forEach((shape, index) => {
          const surface = seen.surfaces[index];
          const off = Math.max(Math.abs(shape.x - surface.x), Math.abs(shape.y - surface.y), Math.abs(shape.width - surface.width), Math.abs(shape.height - surface.height));
          if (off > 0.5) failures.push(`${label}, ${what}: surface ${index} was asked at ${shape.x},${shape.y} ${shape.width}x${shape.height}, it stands at ${surface.x},${surface.y} ${surface.width}x${surface.height}`);
          // The colours are the ones the styles give, a hair of a level apart.
          const near = (color, text) => {
            const numbers = text.match(/-?[\d.]+(?:e-?\d+)?|none/g).map((part) => (part === "none" ? 0 : Number(part)));
            const scale = text.startsWith("rgb") ? 255 : 1;
            return color.every((value, channel) => Math.abs(value - Math.min(1, Math.max(0, channel < 3 ? numbers[channel] / scale : numbers[3] ?? 1))) < 0.001);
          };
          const { paint } = shape;
          if (!near(paint.fill, surface.fill) || !near(paint.line, surface.line) || paint.line_width !== Number.parseFloat(surface.lineWidth)) failures.push(`${label}, ${what}: surface ${index} was asked in ${JSON.stringify(paint)}, its styles paint ${surface.fill}, ${surface.line}`);
          if (!(alphaOf(surface.fill) > 0.5 && alphaOf(surface.fill) < 1 && alphaOf(surface.line) > 0 && alphaOf(surface.line) < 0.2)) failures.push(`${label}, ${what}: surface ${index} is asked with no glass: ${surface.fill}, ${surface.line}`);
          const shadows = surface.shadow.split(/,\s*(?![^(]*\))/).filter(castsShadow);
          const lengths = shadows.map((shadow) => shadow.replace(/^.*\)/, "").match(/-?[\d.]+/g).map(Number).join());
          if (shadows.length === 0 || paint.shadows.map(({ x, y, blur, spread }) => [x, y, blur, spread].join()).join(";") !== lengths.join(";") || !paint.shadows.every(({ color }, at) => near(color, shadows[at]))) failures.push(`${label}, ${what}: surface ${index} was asked with the shadows ${JSON.stringify(paint.shadows)}, its styles cast ${surface.shadow}`);
          if (shape.x < -0.5 || shape.y < -0.5 || shape.x + shape.width > frame.width + 0.5 || shape.y + shape.height > frame.height + 0.5) failures.push(`${label}, ${what}: surface ${index} was asked outside the frame`);
        });
      };
      await holds(1, "the menu");
      // The menu's separator is its line (SPEC_GLASS_MENUS.md, ГМ9): it is
      // content, and keeps on the page the colour of the border the backend
      // draws, a thin layer.
      const separators = await page.evaluate(() => window.__menuLines(document.querySelector("[data-floating-menu][data-state='open']")));
      const { surfaces: [menuSurface] } = await asked();
      console.log(`${label}, the separators over the border ${menuSurface.line}: ${JSON.stringify(separators)}`);
      if (separators.length === 0) failures.push(`${label}: the menu has no separator to check`);
      for (const { color } of separators) if (color !== menuSurface.line) failures.push(`${label}: the separator is ${color}, the border ${menuSurface.line}`);
      /** The page's own pixels: nothing of a surface, its edge or round it. */
      const drawsContentAlone = async (what) => {
        const png = PNG.sync.read(await page.screenshot({ omitBackground: true }));
        const { surfaces } = await asked();
        for (const { x, y, width, height } of surfaces) {
          const [left, top, right, bottom] = [Math.round(x), Math.round(y), Math.round(x + width) - 1, Math.round(y + height) - 1];
          const edge = [];
          // The rows away from the round corners.
          for (let at = top + 6; at < bottom - 6; at += 1) edge.push([left, at], [right, at], [left - 2, at], [right + 2, at]);
          for (let at = left + 6; at < right - 6; at += 1) edge.push([at, top], [at, bottom], [at, bottom + 3], [at, top + 2]);
          // Over another surface the page may draw that one's content.
          const mine = edge.filter(([px, py]) => !surfaces.some((other) => other.x !== x && px >= other.x - 0.5 && px < other.x + other.width && py >= other.y - 0.5 && py < other.y + other.height));
          const drawn = mine.filter(([px, py]) => alphaAt(png, px, py) > 0);
          // The separators run to the border, across the menu's inset.
          const odd = drawn.filter(([px]) => px < left || px >= right || px === left);
          if (odd.length > 0) failures.push(`${label}, ${what}: the page paints ${odd.length} pixels of a surface's edge or shadow, the first at ${odd[0]}`);
        }
        return png;
      };
      await drawsContentAlone("the menu");
      await page.locator("[data-menu-panel-surface] [role='menuitem'][aria-haspopup='menu']").first().focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForSelector("[data-slot='dropdown-menu-sub-content']");
      await holds(2, "the menu and its submenu");
      {
        // Where the submenu lies over the menu's edge the page draws nothing
        // of the menu: its separators run there (МО76б).
        const png = await drawsContentAlone("the menu and its submenu");
        const { surfaces: [menu, submenu] } = await asked();
        const [from, to] = [Math.round(Math.max(menu.x, submenu.x)), Math.round(Math.min(menu.x + menu.width, submenu.x + submenu.width))];
        const covered = separators.filter(({ y, right }) => y > submenu.y && y < submenu.y + submenu.height && right > from);
        let through = 0;
        for (const { y } of covered) for (let x = from; x < to; x += 1) if (alphaAt(png, x, Math.floor(y)) > 0) through += 1;
        const besides = covered.filter(({ y }) => alphaAt(png, from - 2, Math.floor(y)) === 0).length;
        console.log(`${label}: the submenu lies ${to - from} px over the menu, over the ends of ${covered.length} separators, ${through} of their pixels are seen through it`);
        if (to - from !== 5 || covered.length === 0) failures.push(`${label}: no separator runs under the submenu to check, it lies ${to - from} px over`);
        if (through > 0 || besides > 0) failures.push(`${label}: ${through} pixels of the menu's separators show over the submenu, ${besides} separators are cut beside it`);
        // The mask takes nothing else: with the menu's row under the focus,
        // every pixel away from the submenu is the one drawn with no mask,
        // and the presses beside the submenu's edge are the row's.
        const edge = await page.evaluate(() => {
          const surface = document.querySelector("[data-menu-panel-surface]");
          const row = surface.querySelector("[role='menuitem'][data-state='open']");
          window.__auditFocus = document.activeElement;
          row.focus({ preventScroll: true });
          const box = row.getBoundingClientRect();
          const submenu = document.querySelector("[data-slot='dropdown-menu-sub-content']");
          const left = submenu.getBoundingClientRect().left;
          const y = box.top + box.height / 2;
          const at = (x) => document.elementFromPoint(x, y);
          return { focused: document.activeElement === row, mask: getComputedStyle(surface).maskImage !== "none", rowRight: box.right, left, row: row.contains(at(left - 1)) && row.contains(at(box.left + 1)), submenu: submenu.contains(at(left + 1)), outline: getComputedStyle(row).outlineStyle, highlight: getComputedStyle(row).backgroundImage !== "none" };
        });
        const masked = PNG.sync.read(await page.screenshot({ omitBackground: true }));
        const mask = await page.evaluate(() => {
          const { style } = document.querySelector("[data-menu-panel-surface]");
          const was = style.mask;
          style.setProperty("mask", "none", "important");
          return was;
        });
        const plain = PNG.sync.read(await page.screenshot({ omitBackground: true }));
        await page.evaluate((was) => {
          const { style } = document.querySelector("[data-menu-panel-surface]");
          style.removeProperty("mask");
          style.mask = was;
          // The keys below go where they went before.
          window.__auditFocus.focus({ preventScroll: true });
        }, mask);
        let away = 0;
        let under = 0;
        for (let y = 0; y < plain.height; y += 1) {
          for (let x = 0; x < plain.width; x += 1) {
            const at = (y * plain.width + x) * 4;
            if ([0, 1, 2, 3].every((channel) => Math.abs(plain.data[at + channel] - masked.data[at + channel]) <= 1)) continue;
            if (x >= from && x < submenu.x + submenu.width && y >= Math.floor(submenu.y) && y < Math.ceil(submenu.y + submenu.height)) under += 1;
            else away += 1;
          }
        }
        console.log(`${label}, the mask: ${JSON.stringify(edge)}, it changes ${away} pixels away from the submenu, ${under} under it`);
        if (!edge.focused || !edge.mask || !edge.highlight) failures.push(`${label}: no focused row under a mask to check: ${JSON.stringify(edge)}`);
        if (!edge.row || !edge.submenu) failures.push(`${label}: a press at the submenu's edge does not go to what is seen there: ${JSON.stringify(edge)}`);
        if (away > 0 || under === 0) failures.push(`${label}: the mask changes ${away} pixels away from the submenu, ${under} under it`);
      }
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(() => document.querySelector("[data-slot='dropdown-menu-sub-content']") === null, null, { timeout: 5000 }).catch(() => failures.push(`${label}: the closed submenu stayed`));
      await holds(1, "the menu after its submenu closed");
      await closeMenu(page);
      const last = await asked();
      if (last.shapes === null || last.shapes.length !== 0) failures.push(`${label}: the closing did not take the surfaces away: ${JSON.stringify(last.shapes)}`);
    }

    assert.deepEqual(errors, [], `${theme}: page errors`);
    await page.close();
  }

  // One motion (МО76, МО77): every frame of a menu's life on the glass,
  // as painted, with the backend answering two frames later.
  for (const level of ["full", "off", "key"]) {
    const page = await browser.newPage({ viewport: REST, deviceScaleFactor: 1 });
    page.setDefaultNavigationTimeout(COLD_START_MS);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installTauri);
    await page.addInitScript(`window.__menuLines = ${menuLines};`);
    await page.addInitScript((level) => {
      localStorage.setItem("theme", "dark");
      localStorage.setItem("mine.motion", level === "off" ? "off" : "full");
      window.__auditGlass = { frames: 2, answer: true };
    }, level);
    await page.goto(`${vite.origin}/menu-panel.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.__auditCommands.some(({ command }) => command === "menu_panel_ready"));

    const label = `the glass in motion, ${level}`;
    const openRecorded = async (shape) => {
      const { frame } = await prepare(page, shape);
      await page.setViewportSize(frame);
      await page.evaluate((byKey) => {
        window.__auditOpening.body.by_key = byKey;
      }, level === "key");
      await record(page);
      await fire(page);
    };
    const painted = () => page.evaluate(() => window.__auditCommands.some(({ command, args }) => command === "menu_panel_painted" && args.paint.menu === window.__auditMenu));
    const settled = () => page.evaluate(async () => {
      for (let frame = 0; frame < 30; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    /** Every frame shows each surface painted whole by the backend and by
     *  nobody else; at once, a surface is whole in its first frame. */
    const holdsEveryFrame = (frames, what) => {
      const seen = frames.flatMap((frame) => frame.surfaces.filter(({ opacity }) => opacity > 0));
      const own = seen.filter(({ mark }) => mark !== "on").length;
      const part = seen.filter(({ opacity }) => opacity < 1).length;
      const wrong = frames.flatMap(wrongPainter);
      console.log(`${label}, ${what}: ${frames.length} frames, a surface seen ${seen.length} times, painted by the page ${own}, on its way ${part}, wrong ${wrong.length}`);
      if (seen.length === 0) failures.push(`${label}, ${what}: no menu was seen`);
      if (own > 0) failures.push(`${label}, ${what}: the page painted the menu in ${own} of the ${seen.length} times it was seen`);
      if (wrong.length > 0) failures.push(`${label}, ${what}: ${wrong.length} times wrong, first: ${wrong[0]}`);
      if (level === "full" ? part < 4 : part > 0) failures.push(`${label}, ${what}: ${part} frames show a surface on its way`);
    };

    await openRecorded(SHAPES[0]);
    await settled();
    await page.locator("[data-menu-panel-surface] [role='menuitem'][aria-haspopup='menu']").first().hover();
    await page.waitForSelector("[data-slot='dropdown-menu-sub-content']");
    await settled();
    await closeMenu(page);
    const life = await recorded(page);
    holdsEveryFrame(life, "a menu and its submenu open and close");
    const requested = await glassRequests(page);
    if (requested.length === 0 || requested.at(-1).length !== 0) failures.push(`${label}: the closed menu left its surfaces: ${JSON.stringify(requested.at(-1))}`);
    const first = requested[0]?.[0];
    if (first?.seen !== false) failures.push(`${label}: the surface was not asked for before the menu was seen`);
    const motions = new Map(requested.flat().filter(({ motion }) => motion).map((shape) => [`${shape.id} ${shape.motion.start}`, shape]));
    if (level === "full") {
      // The menu and its submenu, each in and out.
      if (motions.size !== 4) failures.push(`${label}: the backend was told of ${motions.size} motions, not four`);
      const slots = new Map([...new Set(requested.flat().map(({ id }) => id))].map((id, index) => [id, ["dropdown-menu-content", "dropdown-menu-sub-content"][index]]));
      let compared = 0;
      for (const shape of motions.values()) {
        const { motion } = shape;
        if (motion.duration !== 150 || motion.curve.join() !== "0.2,0,0,1") failures.push(`${label}: a motion of ${motion.duration} ms by ${motion.curve}, not the menus' own`);
        for (const { drawn, read, origin, surfaces } of life) {
          // The surface this motion is of started in the same moment: WebKit
          // works `timeOrigin` out anew at every reading, to a step of 1 ms.
          const from = drawn + origin - motion.start;
          if (from <= 1 || from >= motion.duration - 1) continue;
          // WebKit gives the opacity and the transform of a running animation
          // at the time it is asked, not at the frame's. Asked past the
          // motion's end, it gives a value no frame has: the frame on the
          // screen keeps the motion's last one (a video of 22.12.2026).
          if (read + origin >= motion.start + motion.duration) continue;
          const surface = surfaces.find(({ slot, started }) => started !== null && Math.abs(started + origin - motion.start) < 1.01 && slot === slots.get(shape.id));
          compared += 1;
          if (surface === undefined) {
            failures.push(`${label}: ${from.toFixed(0)} ms into its motion no content that started with its surface: ${JSON.stringify(surfaces)}`);
            continue;
          }
          // The surface is of a moment between the frame's, less a step of
          // the page's clock, and `read`: at one of these moments the backend has it so.
          let nearest = Infinity;
          for (let epoch = origin + drawn - 1; epoch <= origin + read + 1; epoch += 0.1) {
            const material = materialAt(shape, epoch);
            const far = Math.max(...["x", "y", "width", "height"].map((side) => Math.abs(surface[side] - material[side])), Math.abs(surface.opacity - material.opacity) * 50);
            nearest = Math.min(nearest, far);
          }
          if (nearest > 0.5) failures.push(`${label}: ${from.toFixed(0)} ms into its motion the content is ${JSON.stringify(surface)}, ${nearest.toFixed(1)} px off its surface ${JSON.stringify(materialAt(shape, origin + drawn))}`);
        }
      }
      console.log(`${label}: ${compared} frames of ${motions.size} motions compared with what the backend was told`);
      if (compared < 16) failures.push(`${label}: only ${compared} frames were compared`);
      // While the submenu comes and goes over its menu, the menu's content
      // under it goes and comes as much as the submenu is there (МО76б).
      let covered = 0;
      for (const { drawn, read, origin, surfaces } of life) {
        const [menu, submenu] = ["dropdown-menu-content", "dropdown-menu-sub-content"].map((name) => surfaces.find(({ slot }) => slot === name));
        if (menu === undefined || submenu === undefined || submenu.opacity <= 0 || submenu.opacity >= 1) continue;
        covered += 1;
        // As above: at one moment of the reading the cover is the motion's.
        // It is a value of the page's own, worked out for the frame.
        const { motion } = [...motions.values()].find((shape) => slots.get(shape.id) === submenu.slot && Math.abs(submenu.started + origin - shape.motion.start) < 1.01) ?? {};
        let nearest = Infinity;
        for (let epoch = origin + drawn - 1; motion !== undefined && epoch <= origin + read + 1; epoch += 0.1) {
          nearest = Math.min(nearest, Math.abs(menu.cover - eased(motion.curve, Math.min(1, Math.max(0, (epoch - motion.start) / motion.duration)))));
        }
        if (menu.mask === "none" || nearest > 0.01) failures.push(`${label}: the submenu is there by ${submenu.opacity}, ${submenu.state}, its menu's cover by ${menu.cover}, ${nearest} off its motion, mask ${menu.mask}`);
      }
      console.log(`${label}: ${covered} frames of the submenu on its way over its menu`);
      if (covered < 6) failures.push(`${label}: only ${covered} frames show the submenu on its way over its menu`);
    } else if (motions.size !== 0) failures.push(`${label}: the backend was told to move what stands at once`);

    // A search narrows the list and gives it back: the content shows inside
    // its surface whether that stands where it was last asked or last
    // answered.
    await openRecorded(SHAPES.find(({ kind }) => kind === "connect"));
    await settled();
    const whole = await surfaceBox(page);
    await page.locator("[data-menu-panel-surface] input").fill("Collection 01");
    await settled();
    const narrowed = await surfaceBox(page);
    await page.locator("[data-menu-panel-surface] input").fill("");
    await settled();
    const back = await surfaceBox(page);
    await closeMenu(page);
    const search = await recorded(page);
    holdsEveryFrame(search, "a search narrows the list and gives it back");
    if (!(narrowed.height < whole.height && back.height === whole.height)) failures.push(`${label}: the search did not change the menu's height: ${whole.height}, ${narrowed.height}, ${back.height}`);
    let outside = 0;
    let last = null;
    for (const { laid, surfaces } of search) {
      const [surface] = surfaces;
      if (surface === undefined || surface.opacity < 1 || surface.state !== "open") continue;
      const content = shownContent(surface);
      for (const shape of [...laid.asked, ...laid.answered]) {
        if (content.x < shape.x - 0.5 || content.y < shape.y - 0.5 || content.x + content.width > shape.x + shape.width + 0.5 || content.y + content.height > shape.y + shape.height + 0.5) outside += 1;
      }
      last = { content, shapes: laid.answered };
    }
    if (outside > 0) failures.push(`${label}: the menu's content showed outside its surface ${outside} times while a search changed its height`);
    if (last === null || Math.abs(last.content.height - last.shapes[0].height) > 0.5) failures.push(`${label}: after the search the surface is not its content's: ${JSON.stringify(last)}`);

    // A menu that has left is not seen again while its node waits to be taken
    // off the page: with work before React's, the frames in between came with
    // the menu whole (МО77).
    {
      await openRecorded(SHAPES[0]);
      await settled();
      await page.evaluate(() => {
        const node = document.querySelector("[data-menu-panel-surface]");
        const after = (window.__auditAfter = []);
        let ended = false;
        document.addEventListener("animationend", ({ target }) => {
          if (target !== node || ended) return;
          ended = true;
          const work = new MessageChannel();
          work.port1.onmessage = () => {
            for (const until = performance.now() + 10; performance.now() < until;);
          };
          for (let task = 0; task < 12; task += 1) work.port2.postMessage(null);
        }, true);
        const look = () => {
          if (!node.isConnected) return;
          if (ended) after.push(Number(getComputedStyle(node).opacity));
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await closeMenu(page);
      await recorded(page);
      const after = await page.evaluate(() => window.__auditAfter);
      console.log(`${label}, a busy page at the end of the leaving: ${after.length} frames before the node went, opacity ${after.join(", ")}`);
      if (after.length < (level === "full" ? 2 : 1)) failures.push(`${label}: no frame between the end of the leaving and the node's going to check`);
      if (after.some((opacity) => opacity > 0)) failures.push(`${label}: the menu that had left was seen again: opacity ${after.join(", ")}`);
    }

    if (level === "full") {
      // The look goes solid and comes back while the menu is open (МО79):
      // the page and the backend hand the surfaces over with no frame of
      // two fills, borders or shadows.
      await openRecorded(SHAPES[0]);
      await settled();
      await page.locator("[data-menu-panel-surface] [role='menuitem'][aria-haspopup='menu']").first().hover();
      await page.waitForSelector("[data-slot='dropdown-menu-sub-content']");
      await settled();
      const marks = () => page.evaluate(() => [Array.from(document.querySelectorAll("[data-floating-menu]")).map((node) => node.dataset.menuGlass ?? null), window.__auditLaid.answered.length]);
      await page.evaluate(() => document.documentElement.setAttribute("data-reduce-transparency", ""));
      await settled();
      const taken = await marks();
      await page.evaluate(() => document.documentElement.removeAttribute("data-reduce-transparency"));
      await settled();
      const given = await marks();
      const turned = await recorded(page);
      const wrong = turned.flatMap(wrongPainter);
      console.log(`${label}, Reduce transparency and back: ${turned.length} frames, wrong ${wrong.length}, then ${JSON.stringify(taken)}, ${JSON.stringify(given)}`);
      if (JSON.stringify(taken) !== "[[null,null],0]" || JSON.stringify(given) !== '[["on","on"],2]') failures.push(`${label}: Reduce transparency left ${JSON.stringify(taken)}, its end ${JSON.stringify(given)}`);
      if (wrong.length > 0) failures.push(`${label}, Reduce transparency and back: ${wrong.length} times wrong, first: ${wrong[0]}`);
      await closeMenu(page);
    }

    if (level === "full") {
      // Refused: solid from the first frame that shows, its entrance whole.
      await page.evaluate(() => {
        window.__auditGlass = { frames: 2, answer: false };
      });
      await openRecorded(SHAPES[0]);
      await settled();
      const refused = (await recorded(page)).flatMap(({ surfaces }) => surfaces).filter(({ opacity }) => opacity > 0);
      console.log(`${label}, refused: seen ${refused.length} times, glass ${refused.filter(({ fill }) => alphaOf(fill) < 1).length}`);
      if (refused.length === 0 || refused[0].opacity > 0.9 || refused.some(({ fill }) => alphaOf(fill) < 1)) failures.push(`${label}: a menu refused its surface is not solid from its first frame`);
      if (!(await painted())) failures.push(`${label}: the first frame of a menu refused its surface was not reported`);
      await closeMenu(page);
      // No answer: unseen, and the first frame not reported, so the
      // backend's deadline closes it (МО40).
      await page.evaluate(() => {
        window.__auditGlass = { frames: 0, answer: null };
      });
      await openRecorded(SHAPES[0]);
      await settled();
      const silent = (await recorded(page)).flatMap(({ surfaces }) => surfaces).filter(({ opacity }) => opacity > 0);
      if (silent.length > 0 || await painted()) failures.push(`${label}: a menu with no answer was seen ${silent.length} times, or reported its first frame`);
    }
    assert.deepEqual(errors, [], `${label}: page errors`);
    await page.close();
  }
} finally {
  await browser?.close();
  await vite.close();
}
if (failures.length > 0) {
  console.error(`Menu panel audit failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("Menu panel audit passed: the page is clear at rest; every menu is opaque with its shadow whole inside its frame, its size as its description counts, its submenu inside the frame; a menu waits for its frame; the keys work; a menu that stays open keeps its frame; in the glass look the page draws a menu's content alone, one with its surface in every frame, and a submenu hides its menu's content under it.");
