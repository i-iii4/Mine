// The menus as a person uses them, on the app's pages built for production
// (scripts/built-app-pages.mjs) in WebKit without a window: real presses,
// right clicks, keys and pointer moves, and what the person sees after each:
// where the menu stands, that it holds its rows, what closes it, which element
// looks hovered (SPEC_MENU_WINDOW.md, sections 3, 6, 7 and 10;
// SPEC_ELEMENT_STATES.md, С7.8).
//
// Both places a menu opens:
//
// - on the page (the `Web` mode, and every refusal of the menu window): the
//   menu by a right click stands with its corner on the click, turned at the
//   window's right edge, moved up at its bottom; a button's menu stands 4 px
//   under the button's plate, its left edge on the plate's, turned at the
//   right edge (МО6, МО7, МО10–МО12, МО69). A press beside the menu only
//   closes it, Escape closes it and gives the focus back to its button, the
//   arrows light its rows and Enter chooses one;
// - in the menu window (the `Window` mode): the tab's page and the menu
//   window's page run side by side, and this audit stands for the backend
//   between them: it passes their messages on as the backend does and sets
//   the menu window's frame for the size the tab counted. The menu window
//   draws the menu the tab asked for, row for row the menu of the page; the
//   tab anchors a right click's menu on the click and a button's on its
//   visible plate; a choice made in the window runs in the tab; Escape in
//   the window and a press beside it close it.
//
// Where the backend puts the menu window on the screen is the backend's
// (src-tauri/src/menu_panel/geometry.rs, its Rust tests): this audit does
// not stand for that.
//
// An element a right click opened a menu on keeps its hovered look while the
// menu is open, in both places, and after it closed until the pointer shows
// off the element (С7.8, decision of 16.11.2026).
//
// Copy Media in the menu of an open element's picture, in both places
// (SPEC_MEDIA_ASSET_ACTIONS.md, «Copy Media»; decision of 20.11.2026): the
// row blinks as every chosen row does, its highlight out and back; a copy of
// a file on the disk then closes the menu, and the system is asked for the
// copy once. A copy that waits for iCloud keeps the menu and says so under
// the row; one that fails keeps it and says why.
//
// Create Element in the same menu, in both places (SPEC_MEDIA_ASSET_ACTIONS.md,
// «Create Element from primary media»; decision of 21.11.2026): the row of
// the collection chosen blinks, its highlight out and back; the element made
// closes the menu and its submenu, and the element is asked for once, in that
// collection. A collection created from the search does the same. An element
// that could not be made keeps the menu and its submenu, and says why.
import { webkit } from "playwright";
import { PNG } from "pngjs";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

const VIEWPORT = { width: 1200, height: 760 };
/** The page's edge field (FLOATING_LAYER_EDGE_PX) and the gap off a plate
 *  (MENU_PLATE_GAP_PX), src/lib/floatingLayer.ts. */
const EDGE = 8;
const GAP = 4;
/** The menu window's field for the shadow (SHADOW_FIELD_PX, geometry.rs). */
const FIELD = 12;
const NEAR = 1;
/** A person's fastest answer to what shows up: a key pressed after the
 *  menu appeared is pressed this much later at the earliest. */
const REACTION_MS = 150;
/** The blink of a chosen row, MOTION_MENU_BLINK_MS (src/lib/motion.ts), and
 *  the delay after which a copy says it waits for iCloud,
 *  CLOUD_BADGE_DELAY_MS (src/lib/cloudContent.ts). */
const BLINK_MS = 150;
const BADGE_DELAY_MS = 1500;
/** When a quick hand presses a second row after the first, inside the
 *  first one's blink: late enough that the first element is made and its
 *  menu closing before the second row's blink would end. */
const SECOND_PRESS_MS = 120;
/** Longest wait for the menu window's entrance to land before it is
 *  measured anyway: at Off it lasts 0.01ms once started. */
const ENTRANCE_CAP_MS = 1000;
/** A picture's element (spaceElements: elements 3, 6, 9… are pictures) and its file. */
const PICTURE = "element-3";
const PICTURE_FILE = "Media/picture-3.png";
const COPY = "copy_media_asset_to_clipboard";
const CREATE = "create_media_asset_element";
/** The backend's word on an element made: no element of the feed changed yet. */
const MADE = { value: null, elements: [] };

const picture = (() => {
  const png = new PNG({ width: 400, height: 300 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([90, 120, 160, 255], i);
  return PNG.sync.write(png);
})();

const failures = [];
function check(ok, label, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}
const near = (a, b) => Math.abs(a - b) <= NEAR;
const round = (box) => box && Object.fromEntries(Object.entries(box).map(([key, value]) => [key, typeof value === "number" ? Math.round(value * 10) / 10 : value]));

const app = await serveBuiltApp({
  name: "menu-person-audit",
  respond(url, response) {
    if (url.pathname !== "/__asset") return false;
    response.writeHead(200, { "Content-Type": "image/png" });
    response.end(picture);
    return true;
  },
});

/** A tab's page of the space, the feed drawn. */
async function openTab(browser, { mode, relay = null, relayedCommands = [], motion = "off" }) {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (relay) await page.exposeBinding("__auditRelay", (_source, command, args) => relay(command, args));
  await page.addInitScript(installBackend, {
    elements: spaceElements(),
    collections: ["Reading", "Design"],
    label: "main",
    relayed: relay ? [...(mode === "window" ? ["menu_panel_open", "menu_panel_close", "menu_panel_update", "menu_panel_answer"] : []), ...relayedCommands] : [],
    answers: mode === "window" ? { menu_panel_prepare: { ready: true } } : {},
    // The mode is stored either way: no key is Window (SPEC_MENU_WINDOW.md, МО33).
    storage: { "mine.motion": motion, theme: "light", "mine.menus": mode },
  });
  await page.goto(`${app.origin}${PAGES.tab}`);
  await page.waitForSelector("[data-element-slug]", { timeout: 60_000 });
  await painted(page, 4);
  if (mode === "window") {
    await page.waitForFunction(() => window.__auditCommands.some(({ command }) => command === "menu_panel_prepare"));
  }
  return { page, errors };
}

/** Elements wholly in the feed's view, with their boxes. */
function shownElements(page) {
  return page.evaluate(() => {
    const tiles = [...document.querySelectorAll("[data-element-slug]")];
    return tiles.map((tile) => {
      const box = tile.getBoundingClientRect();
      return { slug: tile.getAttribute("data-element-slug"), left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
    }).filter((box) => box.width > 0 && box.top >= 48 && box.bottom <= window.innerHeight - 40);
  });
}

/** What the person sees of an element's hovered look: its hover shade and its
 *  buttons at the top right. */
function hovered(page, slug) {
  return page.evaluate((wanted) => {
    const tile = document.querySelector(`[data-element-slug="${wanted}"]`);
    const overlay = tile?.querySelector("[data-element-hover-overlay]");
    const actions = tile?.querySelector("[data-element-hover-more-action]");
    if (!overlay || !actions) return null;
    return Number(getComputedStyle(overlay).opacity) > 0.5 && Number(getComputedStyle(actions).opacity) > 0.5;
  }, slug);
}

/** The menu open on the page: its box, rows, and the colour behind them. */
function pageMenu(page) {
  return page.evaluate(() => {
    const surface = [...document.querySelectorAll("[data-radix-menu-content]")]
      .find((element) => element.getAttribute("data-state") === "open" && !element.closest("[data-slot='dropdown-menu-sub-content']") && element.getAttribute("data-slot") !== "dropdown-menu-sub-content");
    if (!surface) return null;
    const box = surface.getBoundingClientRect();
    const rows = [...surface.querySelectorAll("[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio']")]
      .filter((row) => row.closest("[data-radix-menu-content]") === surface)
      .map((row) => row.textContent.trim());
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height, rows, background: getComputedStyle(surface).backgroundColor };
  });
}

/** The visible plate of a button: the chrome plate inside it, or itself. */
function plateOf(locator) {
  return locator.evaluate((button) => {
    const box = (button.querySelector("[data-chrome-plate]") ?? button).getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  });
}

/** Where a right click's menu of `size` stands on a page of `viewport`
 *  (МО10–МО12, МО69). */
function pointPlace(point, size) {
  const left = point.x + size.width <= VIEWPORT.width - EDGE ? point.x : point.x - size.width;
  const top = point.y + size.height <= VIEWPORT.height - EDGE ? point.y : VIEWPORT.height - EDGE - size.height;
  return { left, top };
}

/** Where a button's menu of `size` stands (МО6, МО7, МО69). */
function platePlace(plate, size) {
  const left = plate.left + size.width <= VIEWPORT.width - EDGE ? plate.left : plate.right - size.width;
  const top = plate.bottom + GAP + size.height <= VIEWPORT.height - EDGE ? plate.bottom + GAP : plate.top - GAP - size.height;
  return { left, top };
}

/** Open the picture's element from the feed: a press on it, as a person opens
 *  it. Resolves to the centre of the open element's picture. */
async function openPicture(page) {
  const tile = page.locator(`[data-element-slug="${PICTURE}"]`);
  await tile.scrollIntoViewIfNeeded();
  const box = await tile.boundingBox();
  await moveTo(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => [...document.querySelectorAll("[data-detail-media-action-frame] img")].some((image) => image.complete && image.naturalWidth > 0 && image.checkVisibility()), null, { timeout: 5_000 });
  await painted(page, 4);
  return page.evaluate(() => {
    const frame = [...document.querySelectorAll("[data-detail-media-action-frame]")].find((element) => element.checkVisibility());
    const rect = frame.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
}

/** Watch the row `label` of the menu open in `page` from now on, a sample a
 *  frame: whether its highlight is on. Read the samples with `blinkOf`. */
function watchRow(page, label) {
  return page.evaluate((text) => {
    const row = [...document.querySelectorAll("[role='menuitem']")].find((item) => item.textContent.trim() === text && item.checkVisibility());
    const samples = [];
    window.__rowSamples = samples;
    if (!row) return false;
    const sample = () => samples.push(getComputedStyle(row).backgroundImage !== "none");
    // The row as it stands before the press: lit under the pointer.
    sample();
    const step = () => {
      if (!row.isConnected || samples.length >= 120) return;
      sample();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return true;
  }, label);
}

/** What the watched row did: its highlight on before the press, then out,
 *  then on again. */
async function blinkOf(page) {
  const samples = await page.evaluate(() => window.__rowSamples ?? []);
  const lit = samples[0] === true ? 0 : -1;
  const out = lit < 0 ? -1 : samples.indexOf(false, lit + 1);
  const back = out < 0 ? -1 : samples.indexOf(true, out + 1);
  // The frames in runs: "on 1, out 4, on 5".
  const runs = [];
  for (const on of samples) {
    const last = runs.at(-1);
    if (last?.on === on) last.frames += 1;
    else runs.push({ on, frames: 1 });
  }
  const trace = runs.map((run) => `${run.on ? "on" : "out"} ${run.frames}`).join(", ") || "not watched";
  return { blinked: lit >= 0 && out > lit && back > out, trace: `highlight by frames: ${trace}` };
}

/** The line under the row `label` of the menu open in `page`, as shown. */
function noteUnder(page, label) {
  return page.evaluate((text) => {
    const row = [...document.querySelectorAll("[role='menuitem']")].find((item) => item.textContent.trim() === text && item.checkVisibility());
    const next = row?.nextElementSibling;
    if (!next?.hasAttribute("data-menu-note") || !next.checkVisibility()) return null;
    return { text: next.textContent.trim(), tone: next.getAttribute("data-menu-note") };
  }, label);
}

/** The copies the tab asked the system for. */
function copiesOf(page) {
  return page.evaluate((command) => window.__auditCommands.filter((call) => call.command === command).map((call) => call.args), COPY);
}

/** Move the pointer onto the row `label` of the menu open in `page`, read
 *  it as a person does, and press it. */
async function pressRow(page, label) {
  const row = page.locator("[role='menuitem']", { hasText: label }).locator("visible=true").first();
  const box = await row.boundingBox();
  await page.mouse.move(box.x + 24, box.y + box.height / 2, { steps: 6 });
  await page.waitForTimeout(REACTION_MS);
  await painted(page);
  const watched = await watchRow(page, label);
  await page.mouse.click(box.x + 24, box.y + box.height / 2);
  return watched;
}

/** The elements of a file the tab asked the backend for: the file and the
 *  collection of each. */
function creationsOf(page) {
  return page.evaluate((command) => window.__auditCommands.filter((call) => call.command === command)
    .map((call) => ({ media_ref: call.args.params.media_ref, target_tag: call.args.params.target_tag })), CREATE);
}

/** Point at Create Element in the menu open in `page`, as a person opens a
 *  submenu, and move into the picker it opens. Whether the picker shows. */
async function openCreatePicker(page) {
  const trigger = page.locator("[role='menuitem']", { hasText: "Create Element" }).locator("visible=true").first();
  const box = await trigger.boundingBox();
  if (!box) return false;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 24, y, { steps: 6 });
  const search = page.locator("input[placeholder='Search collections...']").locator("visible=true").first();
  if (!(await search.waitFor({ state: "visible", timeout: 2_000 }).then(() => true, () => false))) return false;
  await painted(page);
  // Along the row into the submenu beside it, onto its search field.
  const field = await search.boundingBox();
  // A hand's pace: a few pixels a frame, not a jump over the row's edge.
  await page.mouse.move(field.x + 24, y, { steps: Math.ceil(Math.abs(box.x + 24 - field.x - 24) / 6) });
  await page.mouse.move(field.x + 24, field.y + field.height / 2, { steps: 4 });
  await page.waitForTimeout(REACTION_MS);
  await painted(page);
  return (await pickerOf(page)) !== null;
}

/** What the menu open in `page` shows of the picker: whether its submenu
 *  is open, the words under its list, its rows. */
function pickerOf(page) {
  return page.evaluate(() => {
    const search = [...document.querySelectorAll("input[placeholder='Search collections...']")].find((input) => input.checkVisibility());
    if (!search) return null;
    const surface = search.closest("[role='menu']");
    const alert = surface?.querySelector("[role='alert']");
    return {
      rows: [...(surface?.querySelectorAll("[role='menuitem']") ?? [])].map((row) => row.textContent.trim()),
      alert: alert?.checkVisibility() ? alert.textContent.trim() : null,
    };
  });
}

/** Wait for the stand-in backend's books to say `done`, 2 s at most: the
 *  messages it passes between the pages are on their way meanwhile. */
async function until(done) {
  for (let waited = 0; waited < 2_000 && !done(); waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Move the pointer to `to` as a hand does: in steps, not a jump. */
async function moveTo(page, to, steps = 12) {
  await page.mouse.move(to.x, to.y, { steps });
  // The pointer comes to rest: an element a fast pass crossed answers a still
  // pointer within 60 ms (SPEC_ELEMENT_STATES.md, С7.2).
  await page.waitForTimeout(120);
  await painted(page);
}

let browser;
/** The element menu's rows as the page draws them. */
let pageRowsOfElement;
try {
  browser = await webkit.launch({ headless: true });

  // ── On the page ───────────────────────────────────────────────────────
  {
    const { page, errors } = await openTab(browser, { mode: "web" });
    const elements = await shownElements(page);
    const leftmost = Math.min(...elements.map((element) => element.left));
    const rightmost = Math.max(...elements.map((element) => element.right));
    const left = elements.find((element) => element.left === leftmost);
    const right = elements.find((element) => element.right === rightmost);

    // A right click in the middle of an element of the left column.
    const point = { x: left.left + left.width / 2, y: left.top + left.height / 2 };
    await moveTo(page, point);
    check(await hovered(page, left.slug), "page: the element under the pointer looks hovered before the right click");
    await page.mouse.click(point.x, point.y, { button: "right" });
    await painted(page);
    const menu = await pageMenu(page);
    check(menu !== null, "page: a right click on an element opens its menu");
    const pageRows = menu?.rows ?? [];
    if (menu) {
      const want = pointPlace(point, menu);
      check(near(menu.left, want.left) && near(menu.top, want.top), "page: the right click's menu has its corner on the click", `click ${point.x},${point.y}; menu ${JSON.stringify(round(menu))}`);
      check(menu.rows.length >= 5 && menu.rows.every((row) => row.length > 0), "page: the menu holds its rows", JSON.stringify(menu.rows));
      check(!/rgba\(.*, 0\)|transparent/.test(menu.background), "page: the menu is drawn on its own surface", menu.background);
    }
    check(await hovered(page, left.slug), "page: the element keeps its hovered look while its menu is open");
    // The pointer goes over the menu's rows: the element stays hovered, the
    // element under the menu does not answer.
    if (menu) await moveTo(page, { x: menu.left + menu.width / 2, y: menu.top + menu.height - 20 });
    check(await hovered(page, left.slug), "page: the element keeps its hovered look while the pointer is on its menu");
    // Escape closes the menu; the look stays until the pointer is off the element.
    await page.keyboard.press("Escape");
    await painted(page);
    check(await pageMenu(page) === null, "page: Escape closes the right click's menu");
    await moveTo(page, { x: 200, y: 600 });
    check(!(await hovered(page, left.slug)), "page: the element's hovered look goes once the pointer is off the element and off the menu");

    // At the window's right edge the menu turns left of the click.
    const edgePoint = { x: right.right - 12, y: right.top + 30 };
    await moveTo(page, edgePoint);
    await page.mouse.click(edgePoint.x, edgePoint.y, { button: "right" });
    await painted(page);
    const turned = await pageMenu(page);
    // Each element's right click menu, for its More menu to match: the rows
    // depend on the element (`Copy Media` only where it has media,
    // SPEC_MENU_WINDOW.md, group А).
    const rightClickRows = new Map([[left.slug, pageRows], [right.slug, turned?.rows ?? null]]);
    if (turned) {
      const want = pointPlace(edgePoint, turned);
      check(near(turned.right, edgePoint.x) && near(turned.left, want.left) && near(turned.top, want.top), "page: at the right edge the menu turns, its right corner on the click", `click ${edgePoint.x},${edgePoint.y}; menu ${JSON.stringify(round(turned))}`);
      check(turned.left >= EDGE - NEAR, "page: the turned menu stays inside the window", `left ${turned.left}`);
    } else check(false, "page: a right click at the right edge opens the menu");
    // A press beside the menu, on another element, only closes the menu.
    const other = elements.find((element) => element.slug !== right.slug && element.slug !== left.slug && element.left > leftmost);
    const before = await page.evaluate(() => ({ path: location.pathname + location.search, opens: window.__auditCommands.filter(({ command }) => command === "begin_note_edit").length }));
    await moveTo(page, { x: other.left + 20, y: other.top + 20 });
    await page.mouse.click(other.left + 20, other.top + 20);
    await painted(page, 4);
    const after = await page.evaluate(() => ({ path: location.pathname + location.search, opens: window.__auditCommands.filter(({ command }) => command === "begin_note_edit").length, open: document.querySelector("[data-detail-root],[data-element-peek]") !== null }));
    check(await pageMenu(page) === null, "page: a press beside the menu closes it");
    check(after.path === before.path && after.opens === before.opens && !after.open, "page: the press that closes the menu does not open the element under it", `${JSON.stringify(before)} → ${JSON.stringify(after)}`);

    // At the window's bottom the menu moves up to stand inside it: a right
    // click on whatever element is under the point 50 px over the window's
    // bottom, in the left column.
    {
      const lowPoint = await page.evaluate((x) => {
        for (let y = window.innerHeight - 50; y > window.innerHeight - 120; y -= 5) {
          if (document.elementFromPoint(x, y)?.closest("[data-element-slug]")) return { x, y };
        }
        return null;
      }, leftmost + 30);
      if (lowPoint) {
        await moveTo(page, lowPoint);
        await page.mouse.click(lowPoint.x, lowPoint.y, { button: "right" });
        await painted(page);
        const raised = await pageMenu(page);
        if (raised) {
          check(near(raised.bottom, VIEWPORT.height - EDGE) && near(raised.left, lowPoint.x), "page: at the bottom the menu moves up, its bottom on the window's edge field", `click ${lowPoint.x},${lowPoint.y}; menu ${JSON.stringify(round(raised))}`);
        } else check(false, "page: a right click near the bottom opens the menu");
        await page.keyboard.press("Escape");
        await painted(page);
      } else check(false, "page: an element near the window's bottom to right click");
    }

    // The element's `More` button: under its plate, its left edge on the plate's.
    for (const [name, element] of [["left column", left], ["right column", right]]) {
      await moveTo(page, { x: element.left + element.width / 2, y: element.top + element.height / 2 });
      const button = page.locator(`[data-element-slug="${element.slug}"] button[aria-label="Element actions"]`);
      await button.waitFor({ state: "visible" });
      const box = await button.boundingBox();
      await moveTo(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 6);
      const plate = await plateOf(button);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await painted(page);
      const opened = await pageMenu(page);
      if (!opened) {
        check(false, `page, ${name}: More opens the element's menu`);
        continue;
      }
      const want = platePlace(plate, opened);
      check(near(opened.left, want.left) && near(opened.top, want.top), `page, ${name}: More's menu stands under the plate, right and down unless the edge turns it`, `plate ${JSON.stringify(round(plate))}; menu ${JSON.stringify(round(opened))}; want ${JSON.stringify(round(want))}`);
      const clicked = rightClickRows.get(element.slug) ?? null;
      check(clicked !== null && JSON.stringify(opened.rows) === JSON.stringify(clicked), `page, ${name}: More opens the same menu as the right click`, `More ${JSON.stringify(opened.rows)}; right click ${JSON.stringify(clicked)}`);
      await page.waitForTimeout(REACTION_MS);
      // The keys: the arrows light the rows in turn. Escape closes; a menu
      // a press opened gives the focus to nothing, so the button that shows
      // under the pointer draws no focus ring (С8.8, `noFocusBackAfterPress`).
      await page.keyboard.press("ArrowDown");
      const firstLit = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? null);
      await page.keyboard.press("ArrowDown");
      const secondLit = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? null);
      check(firstLit !== null && secondLit !== null && firstLit !== secondLit && opened.rows.includes(secondLit), `page, ${name}: the arrows light the menu's rows in turn`, `${firstLit} → ${secondLit}`);
      await page.keyboard.press("Escape");
      await painted(page);
      const focus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
      check(await pageMenu(page) === null && focus !== "Element actions", `page, ${name}: Escape closes More's menu and gives the focus to nothing`, `focus on ${focus}`);
    }

    // Enter chooses the lit row: Reveal in Finder asks the system.
    {
      await moveTo(page, { x: left.left + left.width / 2, y: left.top + left.height / 2 });
      await page.mouse.click(left.left + left.width / 2, left.top + left.height / 2, { button: "right" });
      await painted(page);
      // A person reads the menu before pressing a key.
      await page.waitForTimeout(REACTION_MS);
      for (let step = 0; step < 12; step += 1) {
        await page.keyboard.press("ArrowDown");
        const lit = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
        if (lit === "Reveal in Finder") break;
      }
      await page.keyboard.press("Enter");
      await page.waitForTimeout(400);
      const asked = await page.evaluate(() => window.__auditCommands.filter(({ command }) => command.includes("reveal")).map(({ command, args }) => ({ command, args })));
      check(await pageMenu(page) === null && asked.length === 1, "page: Enter on Reveal in Finder closes the menu and asks the system once", JSON.stringify(asked));
    }

    // The Display button at the window's top right: under its plate, turned
    // at the edge.
    {
      const button = page.locator("button[aria-label='Display options']").first();
      const plate = await plateOf(button);
      const box = await button.boundingBox();
      await moveTo(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await painted(page);
      const opened = await pageMenu(page);
      if (opened) {
        const want = platePlace(plate, opened);
        check(near(opened.left, want.left) && near(opened.top, want.top) && opened.right <= VIEWPORT.width - EDGE + NEAR, "page: the Display panel stands under its button, turned at the window's right edge", `plate ${JSON.stringify(round(plate))}; menu ${JSON.stringify(round(opened))}`);
        await page.mouse.click(300, 400);
        await painted(page);
        check(await pageMenu(page) === null, "page: a press beside the Display panel closes it");
        // From the keyboard: the button reached by Tab, Enter opens the panel
        // with its first row lit (МО49), Escape closes it and the button has
        // the focus again (МО53; a pointer's opening gives it to nothing,
        // `useTopChromeTriggerInteraction`).
        await button.focus();
        await page.keyboard.press("Enter");
        await painted(page);
        const byKey = await pageMenu(page);
        const lit = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? null);
        check(byKey !== null && lit === byKey.rows[0], "page: Enter on the focused Display button opens the panel with its first row lit", `lit ${lit}`);
        await page.keyboard.press("Escape");
        await painted(page);
        const focus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
        check(await pageMenu(page) === null && focus === "Display options", "page: Escape closes the panel a key opened and gives the focus back to its button", `focus on ${focus}`);
      } else check(false, "page: the Display button opens its panel");
    }
    check(errors.length === 0, "page: no page errors", errors.join("; "));
    await page.close();
    pageRowsOfElement = pageRows;
  }

  // ── Copy Media in the menu of an open element's picture, on the page ─────
  {
    // A file on the disk: the copy is done at once.
    const { page, errors } = await openTab(browser, { mode: "web" });
    const picture = await openPicture(page);
    await page.mouse.click(picture.x, picture.y, { button: "right" });
    await painted(page);
    const menu = await pageMenu(page);
    check(menu !== null && menu.rows.includes("Copy Media"), "page, picture: a right click on the picture opens the file's menu with Copy Media", JSON.stringify(menu?.rows));
    const watched = await pressRow(page, "Copy Media");
    await page.waitForTimeout(BLINK_MS + 450);
    await painted(page);
    const blink = await blinkOf(page);
    const copies = await copiesOf(page);
    console.log(`page, picture: Copy Media's ${blink.trace}; copies asked ${JSON.stringify(copies)}`);
    check(watched && blink.blinked, "page, picture: Copy Media blinks as it is chosen, its highlight out and back", blink.trace);
    check(await pageMenu(page) === null, "page, picture: a copy of a file on the disk closes the menu");
    check(copies.length === 1 && copies[0]?.media_refs?.length === 1 && copies[0].media_refs[0] === PICTURE_FILE, "page, picture: the system is asked to copy the file once", JSON.stringify(copies));
    check(errors.length === 0, "page, picture: no page errors", errors.join("; "));
    await page.close();
  }
  {
    // A file in iCloud: the copy waits for it, then fails.
    let pending = null;
    const relay = (command) => (command === COPY ? new Promise((resolve, reject) => { pending = { resolve, reject }; }) : null);
    const { page, errors } = await openTab(browser, { mode: "web", relay, relayedCommands: [COPY] });
    const picture = await openPicture(page);
    await page.mouse.click(picture.x, picture.y, { button: "right" });
    await painted(page);
    const watched = await pressRow(page, "Copy Media");
    await page.waitForTimeout(BLINK_MS + BADGE_DELAY_MS + 300);
    await painted(page);
    const blink = await blinkOf(page);
    const waiting = await noteUnder(page, "Copy Media");
    console.log(`page, picture in iCloud: Copy Media's ${blink.trace}; under it ${JSON.stringify(waiting)}`);
    check(watched && blink.blinked, "page, picture in iCloud: Copy Media blinks as it is chosen", blink.trace);
    check(await pageMenu(page) !== null, "page, picture in iCloud: the menu stays open while the copy waits");
    check(waiting?.text === "Downloading from iCloud" && waiting.tone === "waiting", "page, picture in iCloud: under Copy Media the menu says the copy waits for iCloud", JSON.stringify(waiting));
    pending?.reject(new Error("Media file was not found."));
    await page.waitForTimeout(300);
    await painted(page);
    const failed = await noteUnder(page, "Copy Media");
    const copies = await copiesOf(page);
    console.log(`page, picture in iCloud: after the failure under Copy Media ${JSON.stringify(failed)}; copies asked ${JSON.stringify(copies)}`);
    check(await pageMenu(page) !== null, "page, picture in iCloud: the menu stays open once the copy failed");
    check(failed?.tone === "error" && /Media file was not found\./.test(failed.text), "page, picture in iCloud: under Copy Media the menu says why the copy failed", JSON.stringify(failed));
    check(copies.length === 1 && copies[0]?.media_refs?.length === 1 && copies[0].media_refs[0] === PICTURE_FILE, "page, picture in iCloud: the system is asked to copy the file once", JSON.stringify(copies));
    check(errors.length === 0, "page, picture in iCloud: no page errors", errors.join("; "));
    await page.close();
  }

  // ── Create Element in the menu of an open element's picture, on the page ─
  {
    // An element of the file in a collection of the space, then in a collection
    // the search creates, then an element that could not be made.
    let fail = false;
    const relay = (command) => {
      if (command !== CREATE) return null;
      if (fail) throw new Error("The disk is full.");
      return MADE;
    };
    const { page, errors } = await openTab(browser, { mode: "web", relay, relayedCommands: [CREATE] });
    const picture = await openPicture(page);
    const openMenu = async () => {
      await moveTo(page, picture);
      await page.mouse.click(picture.x, picture.y, { button: "right" });
      await painted(page);
      return openCreatePicker(page);
    };

    if (await openMenu()) {
      const shown = await pickerOf(page);
      check(shown?.rows.includes("Reading") ?? false, "page, Create Element: the picker lists the space's collections", JSON.stringify(shown?.rows));
      const watched = await pressRow(page, "Reading");
      await page.waitForTimeout(BLINK_MS + 450);
      await painted(page);
      const blink = await blinkOf(page);
      const made = await creationsOf(page);
      const picker = await pickerOf(page);
      console.log(`page, Create Element: Reading's ${blink.trace}; elements asked ${JSON.stringify(made)}; picker after ${JSON.stringify(picker)}`);
      check(watched && blink.blinked, "page, Create Element: the collection's row blinks as it is chosen, its highlight out and back", blink.trace);
      check(await pageMenu(page) === null && picker === null, "page, Create Element: the element made closes the menu and its submenu", JSON.stringify(picker));
      check(made.length === 1 && made[0].target_tag === "Reading" && made[0].media_ref === PICTURE_FILE, "page, Create Element: the element of the file is asked for once, in the collection chosen", JSON.stringify(made));
    } else check(false, "page, Create Element: the picture's menu opens Create Element's picker");

    if (await openMenu()) {
      await page.locator("input[placeholder='Search collections...']").locator("visible=true").first().click();
      await page.keyboard.type("Films", { delay: 40 });
      await painted(page);
      const label = "Create “Films”";
      const watched = await pressRow(page, label);
      await page.waitForTimeout(BLINK_MS + 450);
      await painted(page);
      const blink = await blinkOf(page);
      const made = await creationsOf(page);
      const collections = await page.evaluate(() => window.__auditCommands.filter((call) => call.command === "create_channel").map((call) => call.args.tag));
      const picker = await pickerOf(page);
      console.log(`page, Create Element of a new collection: the row's ${blink.trace}; collections made ${JSON.stringify(collections)}; elements asked ${JSON.stringify(made)}`);
      check(watched && blink.blinked, "page, Create Element of a new collection: the row to create it blinks as it is chosen", blink.trace);
      check(await pageMenu(page) === null && picker === null, "page, Create Element of a new collection: the element made closes the menu and its submenu", JSON.stringify(picker));
      check(collections.length === 1 && collections[0] === "Films" && made.length === 2 && made[1].target_tag === "Films", "page, Create Element of a new collection: the collection is made once and the element asked for once in it", `${JSON.stringify(collections)}; ${JSON.stringify(made)}`);
    } else check(false, "page, Create Element of a new collection: the picture's menu opens Create Element's picker");

    if (await openMenu()) {
      fail = true;
      const watched = await pressRow(page, "Reading");
      await page.waitForTimeout(BLINK_MS + 450);
      await painted(page);
      const blink = await blinkOf(page);
      const picker = await pickerOf(page);
      const made = await creationsOf(page);
      console.log(`page, Create Element failed: Reading's ${blink.trace}; picker ${JSON.stringify(picker)}`);
      check(watched && blink.blinked, "page, Create Element failed: the collection's row blinks as it is chosen", blink.trace);
      check(await pageMenu(page) !== null && picker !== null && picker.rows.includes("Reading"), "page, Create Element failed: the menu and its submenu stay, the row named again", JSON.stringify(picker));
      check(/The disk is full\./.test(picker?.alert ?? ""), "page, Create Element failed: the picker says why the element could not be made", JSON.stringify(picker?.alert));
      check(made.length === 3, "page, Create Element failed: the element is asked for once", JSON.stringify(made));
      await page.keyboard.press("Escape");
    } else check(false, "page, Create Element failed: the picture's menu opens Create Element's picker");
    check(errors.length === 0, "page, Create Element: no page errors", errors.join("; "));
    await page.close();
  }

  // ── Two rows of Create Element chosen one after the other, on the page ─
  {
    // The second row pressed while the first one blinks, at the level whose
    // menus close with a motion: the first element made closes the menu, and
    // the closing menu still holds the second row when its blink would end.
    // Nothing is chosen while another row of the menu blinks, nor in a menu
    // that closes (SPEC_MOTION_LEVELS.md, РД5): one element, in the first
    // row's collection.
    const relay = (command) => (command === CREATE ? MADE : null);
    const { page, errors } = await openTab(browser, { mode: "web", relay, relayedCommands: [CREATE], motion: "full" });
    const picture = await openPicture(page);
    // The picture's ellipsis, under the pointer on the picture: its menu
    // closes with the level's motion.
    await moveTo(page, picture);
    const more = await page.locator("[aria-label='Media actions']").locator("visible=true").first().boundingBox();
    await moveTo(page, { x: more.x + more.width / 2, y: more.y + more.height / 2 });
    await page.mouse.click(more.x + more.width / 2, more.y + more.height / 2);
    await painted(page);
    if (await openCreatePicker(page)) {
      const rowBox = (label) => page.locator("[role='menuitem']", { hasText: label }).locator("visible=true").first().boundingBox();
      const first = await rowBox("Reading");
      const second = await rowBox("Design");
      const at = (box) => ({ x: box.x + 24, y: box.y + box.height / 2 });
      await page.mouse.move(at(first).x, at(first).y, { steps: 6 });
      await page.waitForTimeout(REACTION_MS);
      const startedAt = Date.now();
      await page.mouse.click(at(first).x, at(first).y);
      // The next row, pressed late in the first one's blink.
      await page.mouse.move(at(second).x, at(second).y, { steps: 2 });
      await page.waitForTimeout(Math.max(0, SECOND_PRESS_MS - (Date.now() - startedAt)));
      await page.mouse.click(at(second).x, at(second).y);
      const secondAfter = Date.now() - startedAt;
      await page.waitForTimeout(BLINK_MS * 2 + 600);
      await painted(page);
      const made = await creationsOf(page);
      const timeline = await page.evaluate((command) => window.__auditCommands.filter((call) => call.command === command).map((call) => Math.round(call.at)), CREATE);
      console.log(`page, two rows of Create Element: the second pressed ${secondAfter} ms after the first; elements asked ${JSON.stringify(made)} at ${JSON.stringify(timeline)}`);
      check(secondAfter < BLINK_MS, "page, two rows of Create Element: the second row is pressed during the first one's blink", `${secondAfter} ms`);
      check(made.length === 1 && made[0].target_tag === "Reading", "page, two rows of Create Element: one element, in the first row's collection", JSON.stringify(made));
      check(await pageMenu(page) === null && await pickerOf(page) === null, "page, two rows of Create Element: the element made closes the menu and its submenu");
    } else check(false, "page, two rows of Create Element: the picture's menu opens Create Element's picker");
    check(errors.length === 0, "page, two rows of Create Element: no page errors", errors.join("; "));
    await page.close();
  }

  // ── In the menu window ────────────────────────────────────────────────
  {
    const panel = await browser.newPage({ viewport: { width: 264, height: 56 }, deviceScaleFactor: 1 });
    const panelErrors = [];
    panel.on("pageerror", (error) => panelErrors.push(error.message));
    let tab = null;
    /** The backend's books of the open menu. */
    let open = null;
    const toPanel = async (body) => {
      open.panelSeq += 1;
      await panel.evaluate((message) => window.__auditFire("menu-panel-to-page", message), { source: open.page, menu: open.menu, seq: open.panelSeq, body });
      await painted(panel);
    };
    const toTab = async (body) => {
      open.tabSeq += 1;
      await tab.evaluate((message) => window.__auditFire("menu-panel-to-source", message), { menu: open.menu, seq: open.tabSeq, body });
      await painted(tab);
    };
    /** The backend closes the menu, as on a press beside the window. */
    const closeAs = async (reason) => {
      await toPanel({ kind: "closed", reason });
      await toTab({ kind: "closed", reason, key_returned: true });
      open.closed = reason;
    };
    /** How the system answers the tab's next copy: at once, or held until
     *  the audit settles `heldCopy`. */
    let holdCopies = false;
    let heldCopy = null;
    /** Whether the backend refuses the tab's next element. */
    let failCreate = false;
    const relayOfTab = async (command, args) => {
      if (command === CREATE) {
        if (failCreate) throw new Error("The disk is full.");
        return MADE;
      }
      if (command === COPY) {
        if (!holdCopies) return null;
        return new Promise((resolve, reject) => { heldCopy = { resolve, reject }; });
      }
      if (command === "menu_panel_open") {
        const request = args.request;
        const widest = Math.max(0, ...request.submenus.map((submenu) => submenu.width));
        const lowest = Math.max(request.size.height, ...request.submenus.map((submenu) => submenu.row_top + submenu.height));
        const frame = { width: request.size.width + widest + 2 * FIELD, height: lowest + 2 * FIELD };
        open = { request, page: request.page, menu: request.menu, panelSeq: 0, tabSeq: 0, frame, closed: null };
        await panel.setViewportSize(frame);
        const menu = { x: FIELD, y: FIELD, width: request.size.width, height: request.size.height };
        const anchor = request.opener.kind === "point"
          ? { anchor: { x: menu.x, y: menu.y }, side: "right", align: "start" }
          : { anchor: { x: menu.x, y: menu.y - GAP }, side: "bottom", align: "start" };
        await toPanel({ kind: "open", size: request.size, spec: request.spec, by_key: request.by_key, buttons: request.buttons, layout: { menu, origin: { x: 0, y: 0 }, frame, ...anchor, max_height: null, submenu_right: true } });
        return null;
      }
      if (command === "menu_panel_close") {
        if (open && open.menu === args.menu && open.closed === null) {
          await toPanel({ kind: "closed", reason: args.reason });
          open.closed = args.reason;
          return { closed: true, key_returned: true };
        }
        return { closed: false, key_returned: false };
      }
      if (command === "menu_panel_update" && open?.menu === args.menu) await toPanel({ kind: "update", spec: args.spec });
      if (command === "menu_panel_answer" && open?.menu === args.menu) await toPanel({ kind: "answer", request: args.request, answer: args.answer });
      return null;
    };
    await panel.exposeBinding("__auditRelay", async (_source, command, args) => {
      if (command !== "menu_panel_request" || open === null || args.request.menu !== open.menu || open.closed) return null;
      const { request, action, close } = args.request;
      if (action !== null) await toTab({ kind: "action", request, action });
      if (close !== null) await closeAs(close);
      return null;
    });
    await panel.addInitScript(installBackend, { label: "menu-panel", relayed: ["menu_panel_request"], storage: { "mine.motion": "off", theme: "light" } });
    await panel.goto(`${app.origin}${PAGES.menuPanel}`);
    await panel.waitForFunction(() => window.__auditCommands.some(({ command }) => command === "menu_panel_ready"), null, { timeout: 60_000 });

    const opened = await openTab(browser, { mode: "window", relay: relayOfTab, relayedCommands: [COPY, CREATE] });
    tab = opened.page;
    const elements = await shownElements(tab);
    const leftmost = Math.min(...elements.map((element) => element.left));
    const element = elements.find((item) => item.left === leftmost);
    /** What the menu window shows, once its entrance has landed. At Off
     *  the entrance lasts 0.01ms, yet until WebKit starts it the menu
     *  stands at the entrance's start, `zoom-in-95`: 0.95 of its size, for
     *  as long as a frame or more after the page drew it. The tab hears
     *  of the menu before this audit's relay has passed the opening to the
     *  window and waited for its frames, so a measure taken as the menu
     *  appears can land there: 18 of 30 openings did on 21.11.2026
     *  (SPEC_MENU_WINDOW.md, 13.1). settings-menu-audit waits the
     *  same way. */
    const panelMenu = () => panel.evaluate(async (capMs) => {
      const entering = document.querySelector("[data-menu-panel-surface]");
      if (!entering) return null;
      const landed = Promise.allSettled(entering.getAnimations({ subtree: true }).map((animation) => animation.finished));
      await Promise.race([landed, new Promise((done) => setTimeout(done, capMs))]);
      const surface = document.querySelector("[data-menu-panel-surface]");
      if (!surface) return null;
      const box = surface.getBoundingClientRect();
      const rows = [...surface.querySelectorAll("[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio']")]
        .filter((row) => !row.closest("[data-slot='dropdown-menu-sub-content']"))
        .map((row) => row.textContent.trim());
      return { width: box.width, height: box.height, rows };
    }, ENTRANCE_CAP_MS);

    // A right click: the tab asks for the menu at the click, the window
    // draws it, the element keeps its hovered look.
    const point = { x: element.left + element.width / 2, y: element.top + element.height / 2 };
    await moveTo(tab, point);
    await tab.mouse.click(point.x, point.y, { button: "right" });
    await tab.waitForFunction(() => window.__auditCommands.some(({ command }) => command === "menu_panel_open"));
    await panel.waitForSelector("[data-menu-panel-surface]", { timeout: 2_000 }).catch(() => undefined);
    let drawn = await panelMenu();
    check(open?.request.opener.kind === "point" && near(open.request.anchor.x, point.x) && near(open.request.anchor.y, point.y) && open.request.anchor.width === 0, "window: the right click's menu is anchored on the click", JSON.stringify(open?.request.anchor));
    check(drawn !== null && drawn.rows.length >= 5, "window: the menu window draws the menu, not an empty frame", JSON.stringify(drawn));
    check(drawn !== null && JSON.stringify(drawn.rows) === JSON.stringify(pageRowsOfElement), "window: the menu window holds the rows the menu has on the page", JSON.stringify(drawn?.rows));
    check(drawn !== null && near(drawn.width, open.request.size.width) && drawn.height <= open.request.size.height + NEAR, "window: the drawn menu is the size the tab counted for its frame", `${JSON.stringify(round(drawn))} vs ${JSON.stringify(open?.request.size)}`);
    check(await tab.evaluate(() => document.querySelector("[data-radix-menu-content][data-state='open']") === null), "window: the tab draws no menu of its own meanwhile");
    check(await hovered(tab, element.slug), "window: the element keeps its hovered look while its menu is open in the window");
    // Escape in the menu window closes it; the tab hears it.
    await panel.locator("[data-menu-panel-surface]").focus().catch(() => undefined);
    await panel.keyboard.press("Escape");
    await painted(panel);
    await painted(tab);
    await until(() => open?.closed !== null);
    check(open?.closed === "escape" && await panelMenu() === null, "window: Escape in the menu window closes the menu", String(open?.closed));
    check(await hovered(tab, element.slug), "window: after the menu closed the element keeps its look while the pointer has not moved off it");
    await moveTo(tab, { x: 200, y: 600 });
    check(!(await hovered(tab, element.slug)), "window: the element's hovered look goes once the pointer is off it");

    // A choice in the window runs in the tab.
    await moveTo(tab, point);
    await tab.mouse.click(point.x, point.y, { button: "right" });
    await panel.waitForSelector("[data-menu-panel-surface]", { timeout: 2_000 }).catch(() => undefined);
    const revealsBefore = await tab.evaluate(() => window.__auditCommands.filter(({ command }) => command.includes("reveal")).length);
    const row = panel.locator("[data-menu-panel-surface] [role='menuitem']", { hasText: "Reveal in Finder" });
    if (await row.count() === 1) {
      const box = await row.boundingBox();
      await panel.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 4 });
      await panel.mouse.click(box.x + 20, box.y + box.height / 2);
      await until(() => open?.closed !== null);
      await painted(tab);
      const reveals = await tab.evaluate(() => window.__auditCommands.filter(({ command }) => command.includes("reveal")).length);
      check(reveals === revealsBefore + 1 && open?.closed === "chosen", "window: Reveal in Finder chosen in the window runs once in the tab and closes the menu", `asked ${reveals - revealsBefore}, closed ${open?.closed}`);
    } else check(false, "window: the menu window has Reveal in Finder");

    // A press beside the window: the backend closes the menu, the tab forgets it.
    await moveTo(tab, { x: element.left + element.width / 2, y: element.top + element.height / 2 });
    const button = tab.locator(`[data-element-slug="${element.slug}"] button[aria-label="Element actions"]`);
    await button.waitFor({ state: "visible" });
    const box = await button.boundingBox();
    await moveTo(tab, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 6);
    const plate = await plateOf(button);
    await tab.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await panel.waitForSelector("[data-menu-panel-surface]", { timeout: 2_000 }).catch(() => undefined);
    drawn = await panelMenu();
    check(open?.request.opener.kind === "plate" && near(open.request.anchor.x, plate.left) && near(open.request.anchor.y, plate.top) && near(open.request.anchor.width, plate.right - plate.left) && near(open.request.anchor.height, plate.bottom - plate.top), "window: More's menu is anchored on the button's visible plate", `anchor ${JSON.stringify(round(open?.request.anchor))}, plate ${JSON.stringify(round(plate))}`);
    check(drawn !== null && JSON.stringify(drawn.rows) === JSON.stringify(pageRowsOfElement), "window: More's menu window holds the element's menu", JSON.stringify(drawn?.rows));
    check(await button.getAttribute("data-state") === "open", "window: More looks pressed while its menu is open in the window");
    await closeAs("outside");
    check(await panelMenu() === null && await button.getAttribute("data-state") !== "open", "window: a press beside the menu closes it and More no longer looks pressed", String(await button.getAttribute("data-state")));
    // Pressing More again opens the menu again (the tab forgot the closed one).
    await tab.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await panel.waitForSelector("[data-menu-panel-surface]", { timeout: 2_000 }).catch(() => undefined);
    check(await panelMenu() !== null, "window: More opens its menu again after a press beside it closed it");
    await closeAs("outside");

    // Copy Media in the menu of an open element's picture: the row blinks in
    // the menu window, the copy runs in the tab, and the tab closes the menu
    // once the file is copied.
    {
      const picture = await openPicture(tab);
      await tab.mouse.click(picture.x, picture.y, { button: "right" });
      await panel.waitForSelector("[data-menu-panel-surface]", { timeout: 2_000 }).catch(() => undefined);
      const rows = (await panelMenu())?.rows ?? [];
      if (rows.includes("Copy Media")) {
        const watched = await pressRow(panel, "Copy Media");
        await until(() => open?.closed !== null);
        await painted(tab);
        const blink = await blinkOf(panel);
        const copies = await copiesOf(tab);
        console.log(`window, picture: Copy Media's ${blink.trace}; closed ${open?.closed}; copies asked ${JSON.stringify(copies)}`);
        check(watched && blink.blinked, "window, picture: Copy Media blinks in the menu window as it is chosen", blink.trace);
        check(open?.closed === "source" && await panelMenu() === null, "window, picture: the tab closes the menu once the file on the disk is copied", String(open?.closed));
        check(copies.length === 1 && copies[0]?.media_refs?.length === 1 && copies[0].media_refs[0] === PICTURE_FILE, "window, picture: the tab asks the system to copy the file once", JSON.stringify(copies));
      } else check(false, "window, picture: the picture's menu in the window has Copy Media", JSON.stringify(rows));
    }

    /** A right click on the open element's picture: the menu in the window. */
    const openPictureMenu = async () => {
      const picture = await tab.evaluate(() => {
        const frame = [...document.querySelectorAll("[data-detail-media-action-frame]")].find((element) => element.checkVisibility());
        const rect = frame.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      await moveTo(tab, picture);
      await tab.mouse.click(picture.x, picture.y, { button: "right" });
      await panel.waitForSelector("[data-menu-panel-surface]", { timeout: 2_000 }).catch(() => undefined);
      await painted(panel, 4);
      return (await panelMenu())?.rows.includes("Copy Media") ?? false;
    };
    /** Escape in the menu window, as a person closes the menu. */
    const escapeInPanel = async () => {
      await panel.locator("[data-menu-panel-surface]").focus().catch(() => undefined);
      await panel.keyboard.press("Escape");
      await until(() => open?.closed !== null);
      await painted(panel);
      await painted(tab);
    };
    /** Copy Media chosen in the window, its copy held by the system. */
    const holdCopy = async () => {
      holdCopies = true;
      heldCopy = null;
      await pressRow(panel, "Copy Media");
      await until(() => heldCopy !== null);
    };

    // A copy that failed, then the menu closed and opened again: the menu
    // that opens says nothing of the last copy.
    if (await openPictureMenu()) {
      await holdCopy();
      heldCopy?.reject(new Error("Media file was not found."));
      await panel.waitForTimeout(300);
      await painted(panel);
      const failed = await noteUnder(panel, "Copy Media");
      await escapeInPanel();
      const reopened = await openPictureMenu();
      const after = reopened ? await noteUnder(panel, "Copy Media") : "no menu";
      console.log(`window, failed copy: under Copy Media ${JSON.stringify(failed)}; reopened, under it ${JSON.stringify(after)}`);
      check(failed?.tone === "error", "window, failed copy: under Copy Media the menu window says why the copy failed", JSON.stringify(failed));
      check(reopened && after === null, "window, failed copy: the menu opened again says nothing of the failed copy", JSON.stringify(after));
      await escapeInPanel();
    } else check(false, "window, failed copy: the picture's menu in the window has Copy Media");

    // A copy that waits for iCloud, then the file comes: the menu closes.
    if (await openPictureMenu()) {
      await holdCopy();
      await panel.waitForTimeout(BLINK_MS + BADGE_DELAY_MS + 300);
      await painted(panel);
      const waiting = await noteUnder(panel, "Copy Media");
      const stillOpen = open?.closed === null && await panelMenu() !== null;
      heldCopy?.resolve(null);
      await until(() => open?.closed !== null);
      await painted(tab);
      console.log(`window, copy from iCloud: while it waits under Copy Media ${JSON.stringify(waiting)}; then closed ${open?.closed}`);
      check(stillOpen && waiting?.text === "Downloading from iCloud", "window, copy from iCloud: the menu window stays and says the copy waits for iCloud", JSON.stringify(waiting));
      check(open?.closed === "source" && await panelMenu() === null, "window, copy from iCloud: the tab closes the menu once the file came and was copied", String(open?.closed));
    } else check(false, "window, copy from iCloud: the picture's menu in the window has Copy Media");

    // A copy that waits for iCloud, the menu closed and opened again: the
    // menu that opens says nothing of the wait, and the end of the copy
    // neither closes it nor leaves a line in it.
    if (await openPictureMenu()) {
      await holdCopy();
      await panel.waitForTimeout(BLINK_MS + BADGE_DELAY_MS + 300);
      await painted(panel);
      const waiting = await noteUnder(panel, "Copy Media");
      await escapeInPanel();
      const reopened = await openPictureMenu();
      const after = reopened ? await noteUnder(panel, "Copy Media") : "no menu";
      heldCopy?.resolve(null);
      await panel.waitForTimeout(300);
      await painted(panel);
      const ended = await noteUnder(panel, "Copy Media");
      const stays = open?.closed === null && await panelMenu() !== null;
      console.log(`window, copy from iCloud, menu opened again: before ${JSON.stringify(waiting)}; reopened ${JSON.stringify(after)}; once the copy ended ${JSON.stringify(ended)}, closed ${open?.closed}`);
      check(waiting?.text === "Downloading from iCloud", "window, copy from iCloud, menu opened again: the first menu said the copy waits", JSON.stringify(waiting));
      check(reopened && after === null, "window, copy from iCloud, menu opened again: the menu opened again says nothing of the wait", JSON.stringify(after));
      check(stays && ended === null, "window, copy from iCloud, menu opened again: the end of the copy neither closes that menu nor leaves a line in it", `${JSON.stringify(ended)}, closed ${open?.closed}`);
      if (stays) await escapeInPanel();
    } else check(false, "window, copy from iCloud, menu opened again: the picture's menu in the window has Copy Media");
    holdCopies = false;

    // Create Element in the menu window: the row blinks there, the element is
    // made in the tab, and the tab closes the menu once it is made.
    if (await openPictureMenu() && await openCreatePicker(panel)) {
      const watched = await pressRow(panel, "Reading");
      await until(() => open?.closed !== null);
      await painted(tab);
      const blink = await blinkOf(panel);
      const made = await creationsOf(tab);
      console.log(`window, Create Element: Reading's ${blink.trace}; closed ${open?.closed}; elements asked ${JSON.stringify(made)}`);
      check(watched && blink.blinked, "window, Create Element: the collection's row blinks in the menu window as it is chosen", blink.trace);
      check(open?.closed === "source" && await panelMenu() === null, "window, Create Element: the tab closes the menu and its submenu once the element is made", String(open?.closed));
      check(made.length === 1 && made[0].target_tag === "Reading" && made[0].media_ref === PICTURE_FILE, "window, Create Element: the tab asks for the element of the file once, in the collection chosen", JSON.stringify(made));
    } else check(false, "window, Create Element: the picture's menu in the window opens Create Element's picker");

    // An element that could not be made: the menu window stays and says why.
    if (await openPictureMenu() && await openCreatePicker(panel)) {
      failCreate = true;
      await pressRow(panel, "Reading");
      await panel.waitForTimeout(BLINK_MS + 450);
      await painted(panel);
      const picker = await pickerOf(panel);
      const made = await creationsOf(tab);
      const stays = open?.closed === null && await panelMenu() !== null;
      console.log(`window, Create Element failed: picker ${JSON.stringify(picker)}; closed ${open?.closed}`);
      check(stays && picker !== null && picker.rows.includes("Reading"), "window, Create Element failed: the menu window keeps the menu and its submenu, the row named again", `${JSON.stringify(picker)}, closed ${open?.closed}`);
      check(/The disk is full\./.test(picker?.alert ?? ""), "window, Create Element failed: the picker in the menu window says why the element could not be made", JSON.stringify(picker?.alert));
      check(made.length === 2, "window, Create Element failed: the tab asks for the element once", JSON.stringify(made));
      failCreate = false;
      if (stays) await escapeInPanel();
    } else check(false, "window, Create Element failed: the picture's menu in the window opens Create Element's picker");

    check(opened.errors.length === 0 && panelErrors.length === 0, "window: no page errors", [...opened.errors, ...panelErrors].join("; "));
    await tab.close();
    await panel.close();
  }
} finally {
  await browser?.close();
  await app.close();
}

if (failures.length > 0) {
  console.error(`Menu person audit failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  process.exit(1);
}
console.log("Menu person audit passed.");
