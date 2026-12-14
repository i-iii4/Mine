// The element's row on the way between its window and the full page
// (SPEC_ELEMENT_PEEK.md, О9, О17; SPEC_GLASS_ROW.md), frame by frame, on the
// app's tab page built for production (scripts/built-app-pages.mjs) in WebKit
// without a window at 1052 × 634 and scale 2.
//
// The page's clock is stepped by hand, 16 ms a frame, and every running
// transition is held at the time of that frame, so each frame is read as it
// is drawn: the window's header, the window's edges and the page's top row.
// The top row's layers are read besides after every change made to the page,
// before the frame it is drawn in: a transition starts at that frame's time,
// so a fade the key's mark makes near zero still draws its first value in it,
// and only there is that frame seen whatever the machine's pace.
// Both ways, by the button and by the app's width crossing the narrow window
// (О16), in Full and Minimal, in the solid and the glass rows. In every frame
// the audit holds:
// - the page's top row shows one row: never the place's name and view switch
//   together with the element's row. Until 14.12.2026 the frame the window
//   gave way to the full page drew both: the place's layers, leaving with
//   the key's near-zero fade, drew their first frame at full strength
//   (PLAN.md, 51.129);
// - the header's fill spans the window's top edge from edge to edge, and its
//   name and buttons stand inside the window's edges, each at the distance
//   from its edge it has in the view the way goes to: the window at rest, or
//   the full page's top row, give or take a pixel. Until 14.12.2026 the
//   header was laid out with the element in the view the way went to and
//   clipped by the moving edges: to the full page its name jumped 41 px left
//   under the edge and its × stood past the right edge until the edge came;
//   back to the window its fill stood narrower than the window, with bare
//   strips at both ends;
// - the element's name keeps one size in every frame: the header becomes the
//   top row, so its text is the row's. Until 14.12.2026 the header's name
//   was 12 px and the row's 13, and it changed size in the frame of the
//   handover;
// - where the header gives way to the top row and back, the row keeps its
//   buttons and their places: the first frame of the one owner shows the
//   name and each button as far from the element's edges as the last frame
//   of the other did. Until 14.12.2026, where the app grew too narrow for
//   the window, the header went to the full page with its button to the
//   full page and the top row took over without it: in that frame the
//   button went out and the menu's button jumped a button's width right.
//   Now the header holds the buttons of the view the way goes to from the
//   way's first frame, as the full page's top row drops or takes the same
//   button in the frame the right part crosses 470 px (requirement 35): the
//   frame the app's width changes in is the one frame the buttons change.
//
//   node scripts/element-full-page-rows-audit.mjs
import { webkit } from "playwright";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

const VIEWPORT = { width: 1052, height: 634 };
/** The width at which the right part takes the narrow window only (О16). */
const NARROW_WIDTH = 790;
const SCALE = 2;
const FRAME_MS = 16;
/** Frames read after the press: the Full way (367 ms) and the frames after. */
const FRAMES = 34;
/** A row's layer counts as shown from this strength. */
const SHOWN_OPACITY = 0.02;
/** How far a name or a button may stand from its place, in px: subpixel
 *  rounding of the window's scale. */
const PLACE_PX = 1.5;
const LOAD_MS = 120_000;

const failures = [];
const check = (ok, label, detail = "") => {
  if (ok) console.log(`ok   ${label}`);
  else {
    failures.push(detail ? `${label}: ${detail}` : label);
    console.log(`FAIL ${label}${detail ? `: ${detail}` : ""}`);
  }
};

/** In the page: how strong the top row's place layers and its element row
 *  stand, and the rows shown together after any change to the page. */
function installRowWatch() {
  const strength = (node, root) => {
    let opacity = 1;
    for (let n = node; n && n !== root.parentElement; n = n.parentElement) {
      const style = getComputedStyle(n);
      if (style.display === "none" || style.visibility === "hidden") return 0;
      opacity *= Number(style.opacity);
    }
    return opacity;
  };
  const rows = () => {
    const pane = document.querySelector('[data-glass-row-pane="feed"]');
    const detail = pane?.querySelector("[data-secondary-detail-top-menu]") ?? null;
    const place = pane ? [...pane.querySelectorAll("[data-top-row-fade], [data-main-secondary-main-layer]")] : [];
    return {
      pane,
      detail,
      place: Math.max(0, ...place.map((node) => strength(node, pane))),
      rowShown: detail ? strength(detail, pane) : 0,
    };
  };
  globalThis.__topRows = rows;
  globalThis.__bothRows = [];
  new MutationObserver(() => {
    const { place, rowShown } = rows();
    if (place >= 0.02 && rowShown >= 0.02) globalThis.__bothRows.push({ place, rowShown, at: performance.now() });
  }).observe(document, { subtree: true, childList: true, attributes: true });
}

/** The top band as drawn in this frame. */
function readFrame() {
  const box = (node) => {
    if (!node) return null;
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return { left, right, top, bottom };
  };
  const rowOf = (root) => root && {
    name: box(root.querySelector("[data-secondary-detail-element-name]")),
    nameSize: (() => {
      const name = root.querySelector("[data-secondary-detail-element-name]");
      return name ? getComputedStyle(name).fontSize : null;
    })(),
    buttons: [...root.querySelectorAll("[data-chrome-actions] button")].map(box),
  };
  const { pane, detail, place, rowShown } = globalThis.__topRows();
  const surface = document.querySelector("[data-element-peek-surface]");
  const plate = surface?.querySelector("[data-element-peek-plate]") ?? null;
  return {
    // The element's edges: the window's while it has its header, else the
    // top row's own.
    edges: plate ? box(surface) : box(pane),
    window: plate ? box(surface) : null,
    header: plate && { fill: box(plate.querySelector('[data-glass-row-pane="element"]')), ...rowOf(plate) },
    place,
    row: rowShown >= 0.02 ? rowOf(detail) : null,
    rowShown,
  };
}

/** Holds every running transition at the time of the frame drawn now. */
function holdTransitions() {
  const now = performance.now();
  for (const animation of document.getAnimations()) {
    if (animation.__heldFrom === undefined) {
      animation.__heldFrom = now - Number(animation.currentTime ?? 0);
      animation.pause();
    }
    animation.currentTime = now - animation.__heldFrom;
  }
}

/** The element row's places: the name's left end, and each button's left
 *  end, from the window's right edge. */
const offsets = (row, edges) => row && edges && {
  name: row.name ? row.name.left - edges.left : null,
  buttons: row.buttons.map((button) => edges.right - button.left),
};

const near = (a, b) => Math.abs(a - b) <= PLACE_PX;

/** The frame the way's cause lands in: the press, or the app's new width. */
const CAUSE_FRAME = 1;

function judge(label, { frames, bothRows }, windowRest) {
  // Where the header's parts stand: as the view the way goes to holds them.
  const end = frames.at(-1);
  const rest = end.header ? windowRest : offsets(end.row, end.edges);
  check(rest !== null, `${label}: the way ends with the element's row shown`);
  if (!rest) return;
  const bad = { rows: [], fill: [], inside: [], places: [] };
  for (const [index, frame] of frames.entries()) {
    if (frame.place >= SHOWN_OPACITY && frame.rowShown >= SHOWN_OPACITY) {
      bad.rows.push(`frame ${index}: place ${frame.place.toFixed(2)}, element ${frame.rowShown.toFixed(2)}`);
    }
    const { header, window: edges } = frame;
    if (!header || !edges) continue;
    if (!header.fill || header.fill.left > edges.left + PLACE_PX || header.fill.right < edges.right - PLACE_PX) {
      bad.fill.push(`frame ${index}: fill ${header.fill?.left.toFixed(0)}–${header.fill?.right.toFixed(0)}, window ${edges.left.toFixed(0)}–${edges.right.toFixed(0)}`);
    }
    const parts = [header.name, ...header.buttons].filter(Boolean);
    if (parts.some((part) => part.left < edges.left - PLACE_PX || part.right > edges.right + PLACE_PX)) {
      bad.inside.push(`frame ${index}: parts ${parts.map((part) => part.left.toFixed(0)).join(", ")}, window ${edges.left.toFixed(0)}–${edges.right.toFixed(0)}`);
    }
    // Before the cause the header stands as the view the way leaves.
    if (index < CAUSE_FRAME) continue;
    const seen = offsets(header, edges);
    const off = seen.name !== null && !near(seen.name, rest.name)
      || seen.buttons.length !== rest.buttons.length
      || seen.buttons.some((value, i) => !near(value, rest.buttons[i]));
    if (off) bad.places.push(`frame ${index}: name ${seen.name?.toFixed(1)} (${rest.name.toFixed(1)}), buttons ${seen.buttons.map((v) => v.toFixed(1)).join(", ")} (${rest.buttons.map((v) => v.toFixed(1)).join(", ")})`);
  }
  for (const both of bothRows) bad.rows.push(`after a change: place ${both.place.toFixed(2)}, element ${both.rowShown.toFixed(2)}`);
  check(bad.rows.length === 0, `${label}: the top row shows one row in every frame`, bad.rows.slice(0, 3).join("; "));
  check(bad.fill.length === 0, `${label}: the header's fill spans the window's top edge in every frame`, bad.fill.slice(0, 3).join("; "));
  check(bad.inside.length === 0, `${label}: the header's name and buttons stand inside the window in every frame`, bad.inside.slice(0, 3).join("; "));
  const sizes = [...new Set(frames.map((frame) => (frame.header ?? frame.row)?.nameSize).filter(Boolean))];
  check(sizes.length === 1, `${label}: the name keeps one size in every frame`, sizes.join(" → "));
  check(bad.places.length === 0, `${label}: the header's name and buttons keep their distance to the window's edges`, bad.places.slice(0, 3).join("; "));
  // Where the header and the top row hand the element's row over.
  for (let index = 1; index < frames.length; index += 1) {
    const [before, after] = [frames[index - 1], frames[index]];
    if (Boolean(before.header) === Boolean(after.header)) continue;
    // Each side's places from the element's edges in its own frame: the
    // window's edges may have moved a frame's step between them.
    const from = offsets(before.header ?? before.row, before.edges);
    const to = offsets(after.header ?? after.row, after.edges);
    if (!from || !to) continue;
    const moved = [];
    if (from.name !== null && to.name !== null && !near(from.name, to.name)) moved.push(`name ${from.name.toFixed(1)} → ${to.name.toFixed(1)} from the left edge`);
    if (from.buttons.length !== to.buttons.length) {
      if (index !== CAUSE_FRAME) moved.push(`${from.buttons.length} buttons → ${to.buttons.length}`);
    }
    else from.buttons.forEach((value, i) => {
      if (!near(value, to.buttons[i])) moved.push(`button ${i + 1} ${value.toFixed(1)} → ${to.buttons[i].toFixed(1)} from the right edge`);
    });
    check(moved.length === 0, `${label}: the row stays in place where the ${before.header ? "header gives way to the top row" : "top row gives way to the header"} (frame ${index})`, moved.join(", "));
  }
}

const app = await serveBuiltApp({ name: "element-full-page-rows-audit" });
let browser;
try {
  browser = await webkit.launch({ headless: true });
  const scenario = async (name, storage, body) => {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: SCALE });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installBackend, { elements: spaceElements({ count: 40 }), storage: { "mine.detail.elementView": "peek", ...storage } });
    // In the app every page is a tab, and a tab's top row has no settings
    // menu after the × (SPEC_ELEMENT_PEEK.md, «Открытые вопросы»).
    await page.addInitScript(installRowWatch);
    await page.addInitScript(() => {
      const hide = () => {
        for (const node of document.querySelectorAll("[data-top-chrome-settings-menu]")) node.style.display = "none";
      };
      new MutationObserver(hide).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${app.origin}${PAGES.tab}`, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
    await page.waitForSelector("[data-feed-grid-item-slug] [data-element-slug]", { timeout: LOAD_MS });
    await painted(page, 4);
    const way = async (act) => {
      await page.clock.install();
      await page.clock.pauseAt(Date.now() + 1000);
      const frames = [];
      const read = async () => {
        await page.evaluate(holdTransitions);
        frames.push(await page.evaluate(readFrame));
      };
      await read();
      await page.evaluate(() => { globalThis.__bothRows = []; });
      await act();
      for (let index = 1; index <= FRAMES; index += 1) {
        await page.clock.runFor(FRAME_MS);
        await read();
      }
      await page.clock.resume();
      await page.evaluate(() => {
        for (const animation of document.getAnimations()) animation.play();
      });
      const bothRows = await page.evaluate(() => globalThis.__bothRows);
      return { frames, bothRows };
    };
    const atRest = async () => {
      await page.waitForSelector("[data-element-peek-stance='window'] [data-element-peek-plate]", { timeout: 20_000 });
      await page.waitForTimeout(1200);
      const frame = await page.evaluate(readFrame);
      return offsets(frame.header, frame.window);
    };
    await body({ page, way, atRest, label: name });
    check(errors.length === 0, `${name}: the page threw nothing`, errors.join("; "));
    await page.close();
  };
  const press = async (page, selector) => {
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`no ${selector} to press`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    // The pointer leaves the row, so no button keeps its hover.
    await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height - 4);
  };
  const byButton = async ({ page, way, atRest, label }) => {
    await page.locator('[data-element-slug="element-1"]').first().click();
    const rest = await atRest();
    judge(`${label}, to the full page`, await way(() => press(page, "[data-element-peek-expand]")), rest);
    await page.waitForTimeout(1000);
    judge(`${label}, back to the window`, await way(() => press(page, "[data-secondary-detail-collapse]")), rest);
  };
  const byWidth = async ({ page, way, atRest, label }) => {
    await page.locator('[data-element-slug="element-1"]').first().click();
    const rest = await atRest();
    judge(`${label}, narrower: to the full page`, await way(() => page.setViewportSize({ width: NARROW_WIDTH, height: VIEWPORT.height })), rest);
    await page.waitForTimeout(1000);
    judge(`${label}, wider: back to the window`, await way(() => page.setViewportSize(VIEWPORT)), rest);
  };
  for (const [look, lookStorage] of [["solid", {}], ["glass", { "mine.topRowMaterial": "glass" }]]) {
    for (const [level, levelStorage] of [["Full", {}], ["Minimal", { "mine.motion": "minimal" }]]) {
      await scenario(`${look} ${level}, button`, { ...lookStorage, ...levelStorage }, byButton);
      await scenario(`${look} ${level}, width`, { ...lookStorage, ...levelStorage }, byWidth);
    }
  }
} finally {
  await browser?.close();
  await app.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log("\nelement-full-page-rows: all checks passed");
}
