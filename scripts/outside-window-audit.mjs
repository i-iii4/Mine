// The outside window's page in WebKit without a window (SPEC_OUTSIDE_WINDOW.md,
// НО1, ПН8), its own Vite (audit-vite.mjs). It holds what the outside window
// shows to its pixels, in both themes:
//
// - at rest the page draws nothing: every pixel of a snapshot with no
//   background is clear, and the page says it listens;
// - a showing draws its window in the column the backend framed for it: an
//   element and a collection, each opaque, at the column's left, centred on its
//   trigger; its shadow is drawn by the page, lies whole inside the frame, and
//   everything off the window and its field stays clear;
// - the page reports the element settled and its first frame, the backend's
//   deadline (НО9);
// - a dragged element is drawn as its page lifted it, as wide, as far behind the
//   hand and as raised, opaque, its shadow inside the frame, and the page says
//   when it is drawn and how large, with its pictures in and not before (ПК1,
//   ПК2);
// - the first action moves it from there, frame by frame without a jump, its
//   caption at its left edge in each (drag-motion-frames.mjs);
// - what a drop would do stands in its size and its caption
//   (SPEC_DRAG_ACTIONS.md, ДП1, ДП7 to ДП9, ДП14, ДП15): 125 and 80 %, its
//   corner at the cursor's tip, the caption opaque, 4 px off the element or at
//   the place the backend named, all inside the frame, and the page says when
//   each is drawn;
// - dropped to a new window it grows into that window's picture (ДП17 to ДП21),
//   its frames looked at one by one: the first is what was held, no edge goes
//   back, the last is the window's frame; it stands and waits, its shadow goes
//   as the window comes through, it fades when none does.
//   OUTSIDE_GROWTH_STRIP_DIR=<folder> writes the frames as strips;
// - dropped anywhere else it goes into its target and fades, or fades where it
//   was let go (ДП22 to ДП24), every frame read; another drag takes it away.
//
// The page's Tauri is a stand-in that delivers the backend's events and
// records the page's commands, as the menu panel's audit does.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { webkit } from "playwright";
import { PNG } from "pngjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";
import { between, captionsBroken, captionsOff, installDragReader, landingFaults, poseJumps } from "./drag-motion-frames.mjs";
import { drawnShare } from "./drawn-pixels.mjs";

/** The column's frame of a short bound, the shadow's field round it
 *  (src-tauri/src/outside_window/geometry.rs: 240 + 2 × 22 across). */
const FIELD = 22;
const FRAME = { width: 240 + 2 * FIELD, height: 640 };
const AREA = { left: FIELD, top: FIELD, right: FRAME.width - FIELD, bottom: FRAME.height - FIELD };
const TRIGGER_Y = 300;

function installTauri() {
  const callbacks = new Map();
  const listeners = [];
  let next = 1;
  window.__auditCommands = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "outside-window" }, currentWebview: { label: "outside-window" } },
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
      return null;
    },
    convertFileSrc(path) {
      return `${location.origin}/__audit-asset${path}`;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__auditFire = (event, payload) => {
    for (const listener of listeners) {
      if (listener.event === event) callbacks.get(listener.handler)?.({ event, id: 0, payload });
    }
  };
}

/** A text element: no picture to fetch, its height its own. */
const ELEMENT = {
  id: 1,
  slug: "a-note",
  element_kind: "article",
  title: "A note kept for later",
  content_heading: null,
  display_title: "A note kept for later",
  fallback_label: "a-note",
  url: null,
  media_file: null,
  thumbnail: null,
  saved_at: "2026-11-16T10:00:00Z",
  width: null,
  height: null,
  author: "Someone",
  body: "The first lines of the note, as the feed shows them under the title.",
  preview_text: "The first lines of the note, as the feed shows them under the title.",
  first_image: null,
  media_urls: null,
  media_dimensions: null,
  preview_manifest: null,
  feed_playback: null,
  collections: ["Reading"],
  search_match: null,
};

const COLLECTION = { row_key: "tag:Reading", name: "Reading", count: 5, elements: [], placeholders: 5 };

/** An element with a picture whose file takes this long to come. */
const PICTURE = {
  ...ELEMENT, slug: "a-picture", element_kind: "media", media_file: "Media/a.png", width: 40, height: 60, body: "", preview_text: null, author: null,
  preview_manifest: JSON.stringify({ kind: "media", primary_preview_path: "a.png", width: 40, height: 60, preview_width: 40, preview_height: 60, tiles: [], overflow_count: 0 }),
};
const PICTURE_MS = 250;

/** An element 147 wide taken by a point well inside it, on a screen 640 tall,
 *  the pointer 10 px on as the drag began:
 *  its frame and where the cursor's tip stands on the page (`DragFrame` in
 *  src-tauri/src/outside_window/geometry.rs, SPEC_DRAG_ACTIONS.md, ДП14): the
 *  window it may grow into, 390 × 640, and the field of that window's shadow,
 *  58, on either side of the tip and over it, the screen and the field under
 *  it. */
const DRAG_WIDTH = 147;
const DRAG_GRAB = { x: 88, y: 60 };
const DRAG_SLACK = { x: 10, y: 0 };
const DRAG_TIP = { x: 448, y: 698 };
const DRAG_FRAME = { width: 896, height: 1396 };
/** The cursor's tip on the element once an action is named
 *  (`CURSOR_TIP_INSET_PX`). */
const TIP = 4;
/** From the element's left edge to a caption on it: the tip's 4, the arrow's
 *  10 and a plate's gap. */
const ON_INSET = 18;
/** The spring's 441 ms and a few frames. */
const SETTLE_MS = 550;

/** What the backend says a drop would do, in the order a drag may pass them:
 *  the size, the caption and where it stands. */
const LOOKS = [
  { action: "open_in_new_window", place: { row: "below", beside: false }, scale: 1.25, caption: "Open in New Window" },
  { action: "connect", place: { row: "below", beside: false }, scale: 0.8, caption: "Connect" },
  { action: "open_in_new_window", place: { row: "on", beside: false }, scale: 1.25, caption: "Open in New Window" },
  { action: "open_in_new_window", place: { row: "above", beside: false }, scale: 1.25, caption: "Open in New Window" },
  { action: "open_in_new_window", place: { row: "below", beside: true }, scale: 1.25, caption: "Open in New Window" },
  { action: null, place: { row: "below", beside: false }, scale: 1, caption: null },
];
/** Every row a caption may stand in, by the one table of cases, is looked at,
 *  and the stylesheet places no other. */
const ROWS = [...new Set(JSON.parse(readFileSync(new URL("../src/lib/dragCaptionPlaces.json", import.meta.url), "utf8")).map(({ place }) => place.row))];
const STYLED = readFileSync(new URL("../src/styles/dragView.css", import.meta.url), "utf8").matchAll(/^\[data-drag-caption-place="(\w+)"\] \{/gm);
assert.deepEqual([...new Set(LOOKS.map(({ place }) => place.row))].sort(), [...ROWS].sort(), "a caption's place nobody looks at");
assert.deepEqual([...STYLED].map(([, row]) => row).filter((row) => !ROWS.includes(row)), [], "a style for a place no caption has");

/** Where the caption on the page differs from a tooltip's surface (ДП7). */
function offTooltipSurface(page, module) {
  return page.evaluate(async (module) => {
    const { TOOLTIP_SURFACE_CLASS } = await import(module);
    const surface = document.body.appendChild(document.createElement("div"));
    surface.className = TOOLTIP_SURFACE_CLASS;
    const [caption, tooltip] = [document.querySelector("[data-drag-caption][data-shown]"), surface].map((node) => getComputedStyle(node));
    const off = ["backgroundColor", "borderTopColor", "borderTopWidth", "borderTopLeftRadius", "boxShadow", "fontSize", "paddingLeft"].filter((name) => caption[name] !== tooltip[name]);
    surface.remove();
    return off;
  }, module);
}

/** The picture of a photo element, light at its top left. */
const PHOTO = (() => {
  const png = new PNG({ width: 320, height: 240, colorType: 2 });
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) png.data.set([230 - x / 2, 200 - y / 2, 90 + (x + y) / 5, 255], (y * png.width + x) * 4);
  }
  return PNG.sync.write(png);
})();
/** An element whose original is 1600 × 1200. */
const PHOTO_ELEMENT = {
  ...PICTURE, slug: "a-photo", media_file: "Media/photo.png", width: 1600, height: 1200,
  preview_manifest: JSON.stringify({ kind: "media", primary_preview_path: "photo.png", width: 1600, height: 1200, preview_width: 320, preview_height: 240, tiles: [], overflow_count: 0 }),
};
const STACK = ["b", "c", "d", "e"].map((name) => ({ ...ELEMENT, slug: `a-note-${name}` }));

/** Where the new window comes: under the pointer, its first tab's label at the
 *  tip, or as far back as the screen's bottom right corner leaves it
 *  (`frame_under_pointer` in src-tauri/src/domain/windows.rs). */
const UNDER_POINTER = { x: DRAG_TIP.x - 92, y: DRAG_TIP.y - 20, width: 390, height: 640 };
const AT_THE_EDGE = { x: DRAG_TIP.x - 340, y: DRAG_TIP.y - 560, width: 390, height: 640 };
const GROWTHS = [
  { name: "a photo", elements: [PHOTO_ELEMENT], to: UNDER_POINTER, level: "full", end: "drag_reveal", photo: true },
  { name: "a note", elements: [ELEMENT], to: UNDER_POINTER, level: "full", end: "drag_fade" },
  { name: "a note let go on its way to its size", elements: [ELEMENT], to: UNDER_POINTER, level: "full", end: "drag_reveal", afterMs: 60 },
  { name: "a stack at the screen's edge", elements: [PHOTO_ELEMENT, ...STACK], to: AT_THE_EDGE, level: "full", end: "drag_reveal", photo: true },
  { name: "a photo, Minimal", elements: [PHOTO_ELEMENT], to: UNDER_POINTER, level: "minimal", end: "drag_reveal", photo: true },
  { name: "a photo, Off", elements: [PHOTO_ELEMENT], to: UNDER_POINTER, level: "off", end: "drag_reveal", photo: true },
];
/** The grown picture: the window's shadow round it, the rows over and under the
 *  page, the photo's place (ДП18). */
const SHADOW_FIELD = 58;
const GROWN_ROWS = { top: 80, bottom: 32 };
const GROWN_PHOTO = { x: 16, y: 96, width: 358, height: 268.5 };
/** The frame's step on a 60 Hz screen, ms. */
const FRAME_MS = 1000 / 60;
const STRIP_DIR = process.env.OUTSIDE_GROWTH_STRIP_DIR ?? null;
const STRIP_AT_MS = [0, 33, 67, 100, 150, 200, 267, 367];

/** Where a drop may take the element (ДП23): a row of collections under the
 *  tip, a tab further left than the outside window reaches. */
const ROW = { x: DRAG_TIP.x - 100, y: DRAG_TIP.y - 26, width: 288, height: 40 };
const FAR_TAB = { x: -320, y: DRAG_TIP.y - 20, width: 240, height: 40 };
const LANDINGS = [
  { name: "a photo let go on a row", element: PHOTO_ELEMENT, into: ROW },
  { name: "a note let go on a row", element: ELEMENT, into: ROW },
  { name: "a note let go on its way to its size", element: ELEMENT, into: ROW, afterMs: 60 },
  { name: "a note whose tab is past the frame", element: ELEMENT, into: FAR_TAB },
  { name: "a note whose target has no place", element: ELEMENT, into: null },
  { name: "a note let go on a row, Minimal", element: ELEMENT, into: ROW, level: "minimal" },
  { name: "a note let go on a row, Off", element: ELEMENT, into: ROW, level: "off" },
  { name: "a note, and another drag 60 ms on", element: ELEMENT, into: ROW, again: 60 },
];

/** One element dropped where no window opens, frame by frame (ДП22 to ДП24). */
async function auditLanding(page, theme, landing, session) {
  const { element, into, level = "full", afterMs, again } = landing;
  const fire = (payload) => page.evaluate((payload) => window.__auditFire("outside-window-message", payload), payload);
  const drag = (session) => ({
    kind: "drag", session, tip: DRAG_TIP,
    stack: {
      elements: [element], width: DRAG_WIDTH, grab: DRAG_GRAB, slack: DRAG_SLACK, raised: 0,
      thumb_versions: [null], look: { vault_id: null, vault_path: "/vault", thumbs_root_path: "/thumbs", collection_order: [] },
    },
  });
  await page.evaluate(async ({ level, tip }) => {
    localStorage.setItem("mine.motion", level);
    (await import("/src/lib/motion.ts")).reloadMotionLevel();
    window.__auditCommands.length = 0;
    // The page hears no pointer of its own: it stands at the tip.
    window.dispatchEvent(new MouseEvent("pointerdown"));
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: tip.x, clientY: tip.y }));
  }, { level, tip: DRAG_TIP });
  await fire(drag(session));
  await page.waitForFunction(() => window.__auditCommands.some(({ args }) => args.report?.kind === "drag_shown"), null, { timeout: 5000 });
  await fire({ kind: "drag_look", session, number: 1, action: "connect", place: { row: "below", beside: false } });
  await page.waitForTimeout(afterMs ?? SETTLE_MS);
  await page.evaluate(() => window.__auditRecord());
  await page.waitForTimeout(afterMs === undefined ? 50 : 20);
  await page.evaluate(({ session, into }) => {
    window.__auditRelease();
    window.__auditFire("outside-window-message", { kind: "drag_land", session, into });
  }, { session, into });
  const label = `${theme}, ${landing.name}`;
  if (again !== undefined) {
    await page.waitForTimeout(again);
    await fire(drag(session + 0.5));
    await page.waitForTimeout(400);
    const frames = await page.evaluate(() => window.__auditFrames());
    const doubled = frames.filter(({ views }) => views > 1).length;
    const { element: now, views } = frames.at(-1);
    console.log(`${label}: ${doubled} of ${frames.length} frames with two of them`);
    if (doubled > 0 || views !== 1 || now?.opacity !== 1 || now.scale !== 1) failures.push(`${label}: the new one does not stand alone, whole and at its own size`);
    await fire({ kind: "drag_end", session: session + 0.5 });
    return;
  }
  await page.waitForTimeout(400);
  const frames = await page.evaluate(() => window.__auditFrames());
  const { faults, track } = landingFaults(frames, { into, level, turned: afterMs !== undefined });
  console.log(`${label}: ${track}`);
  failures.push(...faults.map((fault) => `${label}: ${fault}`));
  if (opaqueOutside(PNG.sync.read(await page.screenshot({ omitBackground: true })), { x: 0, y: 0, width: 0, height: 0 }) > 0) failures.push(`${label}: the page is not clear after it`);
  await fire({ kind: "drag_end", session });
}

/** What is drawn of the growing window now, from its frame's corner. */
function readGrowth() {
  const boxOf = (node) => {
    if (!node) return null;
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  };
  const layer = document.querySelector("[data-drag-growth]");
  return {
    frame: boxOf(layer?.querySelector("[data-peek-piece='shadow']")),
    top: boxOf(layer?.querySelector("[data-drag-growth-rows='top']")),
    bottom: boxOf(layer?.querySelector("[data-drag-growth-rows='bottom']")),
    photo: boxOf(layer?.querySelector("[data-drag-growth-picture] canvas")),
  };
}

/** Pixels of `one` that have none like them in `other` within a pixel, but for
 *  the hairlines along the edges of `frame`. */
function changed(one, other, frame = null) {
  const { width } = one;
  const alike = (at, there) => [0, 1, 2, 3].every((part) => Math.abs(one.data[at + part] - other.data[there + part]) <= 24);
  const around = [0, -1, 1, -width, width, -width - 1, -width + 1, width - 1, width + 1].map((step) => step * 4);
  const onEdge = (at) => {
    if (frame === null) return false;
    const [x, y] = [(at / 4) % width, Math.floor(at / 4 / width)];
    return [x - frame.x, x - frame.x - frame.width, y - frame.y, y - frame.y - frame.height].some((off) => Math.abs(off) <= 3);
  };
  let count = 0;
  for (let at = 0; at < one.data.length; at += 4) {
    if (!onEdge(at) && !around.some((step) => at + step >= 0 && at + step < other.data.length && alike(at, at + step))) count += 1;
  }
  return count;
}

/** One element dropped to a new window, frame by frame (ДП17 to ДП21). */
async function auditGrowth(page, theme, growth, session) {
  const label = `${theme}, ${growth.name} dropped to a new window`;
  const fail = (what) => failures.push(`${label}: ${what}`);
  const fire = (payload) => page.evaluate((payload) => window.__auditFire("outside-window-message", payload), payload);
  const heard = (kind) => page.waitForFunction((kind) => window.__auditCommands.some(({ args }) => args.report?.kind === kind), kind, { timeout: 5000 });
  const shoot = async () => PNG.sync.read(await page.screenshot({ omitBackground: true }));
  const { to } = growth;
  await page.evaluate(async (level) => {
    localStorage.setItem("mine.motion", level);
    (await import("/src/lib/motion.ts")).reloadMotionLevel();
    window.__auditCommands.length = 0;
  }, growth.level);
  await fire({
    kind: "drag", session, tip: DRAG_TIP,
    stack: {
      elements: growth.elements, width: DRAG_WIDTH, grab: DRAG_GRAB, slack: DRAG_SLACK, raised: 0,
      thumb_versions: growth.elements.map(() => null), look: { vault_id: null, vault_path: "/vault", thumbs_root_path: "/thumbs", collection_order: [] },
    },
  });
  await heard("drag_shown");
  await fire({ kind: "drag_look", session, number: 1, action: "open_in_new_window", place: { row: "below", beside: false } });
  await page.waitForTimeout(growth.afterMs ?? SETTLE_MS);
  const before = growth.afterMs === undefined ? await shoot() : null;
  // The first frame, its animations held at their start.
  const held = await page.evaluate(({ session, to }) => {
    const { x, y, width, height } = (document.querySelector("[data-feed-drag-stack-front] [data-element-preview]") ?? document.querySelector("[data-outside-drag] [data-element-preview]")).getBoundingClientRect();
    window.__auditFire("outside-window-message", { kind: "drag_open", session, to });
    return new Promise((resolve) => {
      void Promise.resolve().then(() => {
        window.__auditGrowth = document.getAnimations();
        window.__auditAt = (ms) => {
          for (const one of window.__auditGrowth) {
            one.pause();
            one.currentTime = Math.min(ms, one.effect.getComputedTiming().endTime - 0.01);
          }
        };
        window.__auditAt(0);
        resolve({ x, y, width, height });
      });
    });
  }, { session, to });
  if ((await page.evaluate(readGrowth)).frame === null) {
    fail("no picture of the window grows");
    await fire({ kind: "drag_end", session });
    return;
  }
  const near = (one, other, within = 0.5) => ["x", "y", "width", "height"].every((side) => Math.abs(one[side] - other[side]) <= within);
  const ends = await page.evaluate(() => window.__auditGrowth.map((one) => one.effect.getComputedTiming().endTime));
  const lasts = Math.max(0, ...ends);
  const strip = [];
  if (growth.level === "off") {
    if (ends.some((ms) => ms > 100)) fail("something of it moves");
  } else {
    const first = await shoot();
    const jumped = before === null ? 0 : changed(before, first, held);
    if (jumped > 60) fail(`${jumped} pixels change as it is let go`);
    const frames = [];
    for (let ms = 0; ms < lasts; ms += FRAME_MS) {
      await page.evaluate((ms) => window.__auditAt(ms), ms);
      frames.push(await page.evaluate(readGrowth));
    }
    if (growth.level === "full") {
      if (!near(frames[0].frame, held, growth.afterMs === undefined ? 0.5 : 2)) fail(`it begins at ${JSON.stringify(frames[0].frame)}, held at ${JSON.stringify(held)}`);
      const edges = (box) => [box.x, box.y, box.x + box.width, box.y + box.height];
      const goal = edges(to);
      for (let at = 1; at < frames.length; at += 1) {
        const [one, next] = [edges(frames[at - 1].frame), edges(frames[at].frame)];
        const back = growth.afterMs !== undefined ? -1 : next.findIndex((value, edge) => Math.abs(value - goal[edge]) > Math.abs(one[edge] - goal[edge]) + 0.05);
        if (back >= 0) fail(`edge ${back} goes back at ${Math.round(at * FRAME_MS)} ms`);
        const { photo, frame } = frames[at];
        if (photo && Math.abs(photo.width / photo.height - 4 / 3) > 0.02) fail(`the photo is stretched at ${Math.round(at * FRAME_MS)} ms: ${photo.width}x${photo.height}`);
        if (photo && (photo.x < frame.x - 1 || photo.y < frame.y - 1)) fail(`the photo leaves the frame at ${Math.round(at * FRAME_MS)} ms`);
      }
    } else if (frames.some(({ frame, photo }) => !near(frame, to) || !near(photo, { ...GROWN_PHOTO, x: to.x + GROWN_PHOTO.x, y: to.y + GROWN_PHOTO.y }))) {
      fail("something of it moves");
    }
    const seen = [];
    for (const ms of STRIP_AT_MS.filter((ms) => ms <= Math.ceil(lasts))) {
      await page.evaluate((ms) => window.__auditAt(ms), ms);
      const image = await shoot();
      const { frame } = await page.evaluate(readGrowth);
      seen.push(alphaAt(image, frame.x + frame.width / 2, frame.y + frame.height / 2));
      strip.push({ name: `${ms} ms`, image });
    }
    console.log(`${label}: ${Math.round(lasts)} ms, ${jumped} pixels off what was held, opaque at its middle ${seen.join(", ")}`);
    if (growth.level === "full" && seen.some((alpha) => alpha !== 255)) fail("the desktop shows through it");
  }
  await page.evaluate(() => window.__auditGrowth.forEach((one) => one.play()));
  await heard("drag_grown");
  const said = await page.evaluate(() => window.__auditCommands.map(({ args }) => args.report).filter((report) => report?.kind.startsWith("drag_grow")));
  if (said.map(({ kind }) => kind).join() !== "drag_growing,drag_grown") fail(`it says ${JSON.stringify(said)}`);
  const { reveal } = said[0];
  if (reveal.ms !== (growth.level === "off" ? 0 : 200) || reveal.curve.join() !== "0.2,0,0,1") fail(`the window is to come by ${JSON.stringify(reveal)}`);
  const inside = { x: to.x + 20, y: to.y + 1, width: to.width - 40, height: to.height - 2 };
  const clearInside = (png) => {
    let count = 0;
    for (let y = inside.y; y < inside.y + inside.height; y += 1) for (let x = inside.x; x < inside.x + inside.width; x += 1) if (alphaAt(png, x, y) !== 255) count += 1;
    return count;
  };
  const grown = await shoot();
  const rest = await page.evaluate(readGrowth);
  if (!near(rest.frame, to)) fail(`it stands at ${JSON.stringify(rest.frame)}, the window at ${JSON.stringify(to)}`);
  if (Math.abs(rest.top.height - GROWN_ROWS.top) > 0.5 || Math.abs(rest.bottom.height - GROWN_ROWS.bottom) > 0.5) fail(`its rows are ${rest.top.height} and ${rest.bottom.height} high`);
  if (growth.photo && !near(rest.photo, { ...GROWN_PHOTO, x: to.x + GROWN_PHOTO.x, y: to.y + GROWN_PHOTO.y })) fail(`the photo stands at ${JSON.stringify(rest.photo)}`);
  if (clearInside(grown) > 0) fail(`${clearInside(grown)} pixels of it are not opaque`);
  const field = { x: to.x - SHADOW_FIELD, y: to.y - SHADOW_FIELD, width: to.width + 2 * SHADOW_FIELD, height: to.height + 2 * SHADOW_FIELD };
  if (opaqueOutside(grown, field) > 0) fail(`${opaqueOutside(grown, field)} pixels drawn off the window and its shadow`);
  if (field.x < 0 || field.y < 0 || field.x + field.width > DRAG_FRAME.width || field.y + field.height > DRAG_FRAME.height) fail("the window's shadow leaves the outside window");
  // It waits for the window as it stands.
  await page.waitForTimeout(100);
  if (changed(grown, await shoot()) > 0) fail("it does not stand still while it waits");
  await fire({ kind: growth.end, session });
  await page.waitForTimeout(growth.level === "off" ? 50 : 300);
  const gone = await shoot();
  if (growth.end === "drag_reveal") {
    if (opaqueOutside(gone, to) > 0) fail("its shadow stays under the window's own");
    if (clearInside(gone) > 0) fail("the desktop shows through under the window");
    strip.push({ name: "drag_reveal", image: gone });
    await fire({ kind: "drag_end", session });
    await page.waitForTimeout(50);
  }
  if (opaqueOutside(await shoot(), { x: 0, y: 0, width: 0, height: 0 }) > 0) fail(`the page is not clear after ${growth.end}`);
  if (STRIP_DIR !== null && strip.length > 0) await writeStrip(page.context(), `${theme}-${growth.name.replaceAll(/[^a-z]+/gi, "-").toLowerCase()}`, theme, strip);
}

/** The frames side by side with their times, over a desktop's colour. */
async function writeStrip(context, name, theme, strip) {
  mkdirSync(STRIP_DIR, { recursive: true });
  const sheet = await context.browser().newPage();
  const shown = { x: 60, y: 100, width: 780, height: 1290 };
  const scale = 0.36;
  await sheet.setViewportSize({ width: Math.ceil(strip.length * (shown.width * scale + 8)), height: Math.ceil(shown.height * scale + 24) });
  await sheet.setContent(`<body style="margin:0;display:flex;gap:8px;background:${theme === "dark" ? "#4a5a72" : "#b9c6d6"};font:12px system-ui;color:${theme === "dark" ? "#fff" : "#000"}">${strip.map(({ name, image }) => `<div style="width:${shown.width * scale}px"><div style="height:24px;padding:4px;box-sizing:border-box">${name}</div><div style="position:relative;overflow:hidden;height:${shown.height * scale}px"><img style="position:absolute;left:${-shown.x * scale}px;top:${-shown.y * scale}px;width:${DRAG_FRAME.width * scale}px" src="data:image/png;base64,${PNG.sync.write(image).toString("base64")}"></div></div>`).join("")}</body>`);
  await sheet.screenshot({ path: `${STRIP_DIR}/${name}.png` });
  await sheet.close();
}

const SHAPES = [
  { name: "an element", content: { kind: "element", element: ELEMENT, thumb_version: null } },
  { name: "a collection", content: { kind: "collection", collection: COLLECTION } },
];

/** Pixels with any alpha in `png` outside `rect`. */
function opaqueOutside(png, rect) {
  let count = 0;
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const inside = x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      if (!inside && png.data[(y * png.width + x) * 4 + 3] > 0) count += 1;
    }
  }
  return count;
}

function alphaAt(png, x, y) {
  return png.data[(Math.round(y) * png.width + Math.round(x)) * 4 + 3];
}

const failures = [];
const vite = await startAuditVite();
let browser;
try {
  browser = await webkit.launch({ headless: true });
  for (const theme of ["dark", "light"]) {
    const page = await browser.newPage({ viewport: FRAME, deviceScaleFactor: 1 });
    page.setDefaultNavigationTimeout(COLD_START_MS);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/__audit-asset/**", async (route) => {
      await new Promise((resolve) => {
        setTimeout(resolve, PICTURE_MS);
      });
      if (route.request().url().includes("photo.png")) return void await route.fulfill({ contentType: "image/png", body: PHOTO });
      await route.fulfill({ contentType: "image/png", body: PNG.sync.write(new PNG({ width: 40, height: 60, colorType: 2 })) });
    });
    await page.addInitScript(installTauri);
    await page.addInitScript(installDragReader);
    await page.addInitScript((theme) => localStorage.setItem("theme", theme), theme);
    await page.goto(`${vite.origin}/outside-window.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.__auditCommands.some(({ command, args }) => command === "outside_window_report" && args.report.kind === "ready"));

    const rest = PNG.sync.read(await page.screenshot({ omitBackground: true }));
    const restOpaque = opaqueOutside(rest, { x: 0, y: 0, width: 0, height: 0 });
    console.log(`${theme}: at rest ${restOpaque} of ${rest.width * rest.height} pixels not clear`);
    if (restOpaque !== 0) failures.push(`${theme}: the page at rest is not clear`);

    let session = 0;
    for (const shape of SHAPES) {
      const label = `${theme}, ${shape.name}`;
      session += 1;
      await page.evaluate(({ session, area, content, triggerY, look }) => {
        window.__auditCommands.length = 0;
        window.__auditFire("outside-window-message", { kind: "preview", session, area, look });
        window.__auditFire("outside-window-message", {
          kind: "preview_step",
          session,
          number: 1,
          step: { kind: "offer", key: "row", trigger: { x: -300, y: triggerY - 20, width: 280, height: 40 }, content },
        });
      }, { session, area: AREA, content: shape.content, triggerY: TRIGGER_Y, look: { vault_id: null, vault_path: "/vault", thumbs_root_path: null, collection_order: [{ tag: "Reading", count: 5 }] } });
      try {
        await page.waitForFunction(() => window.__auditCommands.some(({ args }) => args.report?.kind === "first_frame"), null, { timeout: 5000 });
      } catch {
        failures.push(`${label}: no first frame reported`);
        continue;
      }
      // The fade in is over (Отклик, 150 ms).
      await page.waitForTimeout(400);
      const box = await page.evaluate(() => {
        const shell = document.querySelector("[data-outside-preview]");
        const frame = shell?.querySelector("[data-feed-element-frame]") ?? shell?.querySelector("[data-collection-preview]");
        const rect = frame?.getBoundingClientRect();
        return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
      });
      if (box === null) {
        failures.push(`${label}: the window was not drawn`);
        continue;
      }
      const shot = PNG.sync.read(await page.screenshot({ omitBackground: true }));
      const settled = await page.evaluate(() => window.__auditCommands.some(({ args }) => args.report?.report?.event?.kind === "settled"));
      console.log(`${label}: drawn ${box.width}x${box.height} at ${box.x},${box.y}; settled reported ${settled}`);
      if (!settled) failures.push(`${label}: no settled report`);
      if (Math.abs(box.x - AREA.left) > 0.5) failures.push(`${label}: the window is not at the column's left`);
      if (Math.abs(box.width - 240) > 0.5) failures.push(`${label}: the window is not 240 wide`);
      if (Math.abs(box.y + box.height / 2 - TRIGGER_Y) > 1) failures.push(`${label}: the window is not centred on its trigger`);
      if (alphaAt(shot, box.x + box.width / 2, box.y + box.height / 2) !== 255) failures.push(`${label}: the window is not opaque`);
      if (!(alphaAt(shot, box.x + box.width / 2, box.y + box.height + 6) > 0)) failures.push(`${label}: no shadow under the window`);
      const field = { x: box.x - FIELD, y: box.y - FIELD, width: box.width + 2 * FIELD, height: box.height + 2 * FIELD };
      const stray = opaqueOutside(shot, field);
      if (stray !== 0) failures.push(`${label}: ${stray} pixels drawn off the window and its field`);
      if (field.x < 0 || field.x + field.width > FRAME.width) failures.push(`${label}: the shadow's field leaves the frame`);
      // The showing ends: the page is clear again.
      await page.evaluate((session) => window.__auditFire("outside-window-message", { kind: "end", session, reason: "source" }), session);
      await page.waitForTimeout(50);
      const after = PNG.sync.read(await page.screenshot({ omitBackground: true }));
      if (opaqueOutside(after, { x: 0, y: 0, width: 0, height: 0 }) !== 0) failures.push(`${label}: the page is not clear after the showing ended`);
    }
    {
      const label = `${theme}, a dragged element`;
      await page.setViewportSize(DRAG_FRAME);
      session += 1;
      await page.evaluate(({ session, tip, width, grab, slack, element }) => {
        window.__auditCommands.length = 0;
        window.__auditFire("outside-window-message", {
          kind: "drag",
          session,
          tip,
          stack: { elements: [element], width, grab, slack, raised: 1, thumb_versions: [null], look: { vault_id: null, vault_path: "/vault", thumbs_root_path: null, collection_order: [] } },
        });
      }, { session, tip: DRAG_TIP, width: DRAG_WIDTH, grab: DRAG_GRAB, slack: DRAG_SLACK, element: ELEMENT });
      try {
        await page.waitForFunction(() => window.__auditCommands.some(({ args }) => args.report?.kind === "drag_shown"), null, { timeout: 5000 });
        const box = await page.evaluate(() => {
          const frame = document.querySelector("[data-outside-drag] [data-feed-element-frame]") ?? document.querySelector("[data-outside-drag] [data-element-preview]");
          const rect = frame?.getBoundingClientRect();
          return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
        });
        if (box === null) {
          failures.push(`${label}: the element was not drawn`);
        } else {
          const shot = PNG.sync.read(await page.screenshot({ omitBackground: true }));
          console.log(`${label}: drawn ${box.width}x${box.height} at ${box.x},${box.y}`);
          if (Math.abs(box.x - DRAG_TIP.x + DRAG_GRAB.x + DRAG_SLACK.x) > 0.5 || Math.abs(box.y - DRAG_TIP.y + DRAG_GRAB.y) > 0.5 || Math.abs(box.width - DRAG_WIDTH) > 0.5) failures.push(`${label}: the element is not drawn as its page lifted it`);
          if (alphaAt(shot, box.x + box.width / 2, box.y + box.height / 2) !== 255) failures.push(`${label}: the element is not opaque`);
          if (!(alphaAt(shot, box.x + box.width / 2, box.y + box.height + 6) > 0)) failures.push(`${label}: no shadow under the element`);
          const field = { x: box.x - FIELD, y: box.y - FIELD, width: box.width + 2 * FIELD, height: box.height + 2 * FIELD };
          const stray = opaqueOutside(shot, field);
          if (stray !== 0) failures.push(`${label}: ${stray} pixels drawn off the element and its field`);
          const size = await page.evaluate(() => window.__auditCommands.find(({ args }) => args.report?.kind === "drag_shown").args.report.size);
          console.log(`${label}: reported ${JSON.stringify(size)}`);
          if (Math.abs(size.height - box.height) > 1) failures.push(`${label}: the reported height is not the element's`);

          for (const [index, look] of LOOKS.entries()) {
            const number = index + 1;
            const what = `${label}, ${look.caption ?? "no action"} ${look.place.row}${look.place.beside ? " beside" : ""}`;
            // The first moves it from where its page held it: frame by frame.
            if (index === 0) {
              await page.evaluate(() => window.__auditRecord());
              await page.waitForTimeout(50);
            }
            await page.evaluate(({ session, number, action, place }) => {
              window.__auditFire("outside-window-message", { kind: "drag_look", session, number, action, place });
            }, { session, number, action: look.action, place: look.place });
            await page.waitForFunction((number) => window.__auditCommands.some(({ args }) => args.report?.kind === "drag_look_shown" && args.report.number === number), number, { timeout: 5000 });
            await page.waitForTimeout(SETTLE_MS);
            if (index === 0) {
              const frames = await page.evaluate(() => window.__auditFrames());
              const [jumps, off, broken] = [poseJumps(frames), captionsOff(frames), captionsBroken(frames)];
              const faded = between(frames.map(({ caption }) => caption?.opacity ?? 0));
              console.log(`${what}: ${frames.length} frames from the page's pose, ${jumps.length} jumps, ${off.length + broken.length} with the caption off or broken, ${faded} of its fade`);
              const lowered = between(frames.map(({ element }) => element?.raised ?? 0));
              if (frames.length < 20 || frames[0].element.scale !== 1 || jumps.length > 0) failures.push(`${what}: it jumps from its page's pose: ${jumps.join("; ")}`);
              if (frames[0].element.raised !== 1 || lowered < 4 || frames.at(-1).element.raised !== 0) failures.push(`${what}: it does not go down from where the feed had raised it (${lowered} frames between)`);
              if (off.length + broken.length > 0 || faded < 2) failures.push(`${what}: its caption does not fade in at its left edge in every frame`);
            }
            const drawn = await page.evaluate(() => {
              const rectOf = (node) => {
                const { x, y, width, height } = node.getBoundingClientRect();
                return { x, y, width, height };
              };
              const element = document.querySelector("[data-drag-view-element]");
              const caption = document.querySelector("[data-drag-caption][data-shown]");
              return {
                element: rectOf(element),
                scale: element.getBoundingClientRect().width / element.offsetWidth,
                caption: caption && {
                  ...rectOf(caption),
                  text: [...caption.querySelectorAll("[data-drag-caption-words]")].filter((node) => getComputedStyle(node).opacity !== "0").map((node) => node.textContent).join(" and "),
                },
              };
            });
            const image = PNG.sync.read(await page.screenshot({ omitBackground: true }));
            const { element, caption } = drawn;
            console.log(`${what}: ${Math.round(drawn.scale * 100)} %, caption ${caption === null ? "none" : `${caption.width.toFixed(1)}x${caption.height.toFixed(1)} at ${caption.x.toFixed(1)},${caption.y.toFixed(1)}`}`);
            const near = (one, other) => Math.abs(one - other) <= 0.75;
            if (Math.abs(drawn.scale - look.scale) > 0.003) failures.push(`${what}: the size is ${drawn.scale}, not ${look.scale}`);
            const held = look.action === null ? DRAG_GRAB : { x: TIP, y: TIP };
            if (!near(element.x, DRAG_TIP.x - held.x) || !near(element.y, DRAG_TIP.y - held.y)) failures.push(`${what}: the element is not held where it should be`);
            if ((caption?.text ?? null) !== look.caption) failures.push(`${what}: the caption is ${caption?.text ?? "absent"}`);
            const drawnBoxes = [element, ...(caption === null ? [] : [caption])];
            if (caption !== null) {
              const top = { below: element.y + element.height + 4, on: element.y + 4, above: element.y - 4 - caption.height }[look.place.row];
              const left = look.place.beside ? DRAG_TIP.x - caption.width : element.x + (look.place.row === "on" ? ON_INSET : 0);
              if (!near(caption.y, top)) failures.push(`${what}: the caption's top is ${caption.y}, not ${top}`);
              if (!near(caption.x, left)) failures.push(`${what}: the caption's left is ${caption.x}, not ${left}`);
              if (caption.width > size.caption_width + 0.5 || !near(caption.height, size.caption_height)) failures.push(`${what}: the caption is larger than the reported widest`);
              if (alphaAt(image, caption.x + 3, caption.y + caption.height / 2) !== 255) failures.push(`${what}: the caption is not opaque`);
              const off = await offTooltipSurface(page, "/src/lib/tooltipSurface.ts");
              if (off.length > 0) failures.push(`${what}: the caption is no tooltip's surface: ${off.join(", ")}`);
              const seen = await drawnShare(page, "[data-drag-caption][data-shown]");
              if (seen < 0.9) failures.push(`${what}: ${Math.round(seen * 100)} % of the caption is seen`);
            }
            const field = FIELD * look.scale;
            const left = Math.min(...drawnBoxes.map((one) => one.x)) - field;
            const top = Math.min(...drawnBoxes.map((one) => one.y)) - field;
            const right = Math.max(...drawnBoxes.map((one) => one.x + one.width)) + field;
            const bottom = Math.max(...drawnBoxes.map((one) => one.y + one.height)) + field;
            if (left < 0 || right > DRAG_FRAME.width || top < 0 && look.place.row !== "above") failures.push(`${what}: the drawing leaves the frame`);
            const off = opaqueOutside(image, { x: left, y: top, width: right - left, height: bottom - top });
            if (off !== 0) failures.push(`${what}: ${off} pixels drawn off the element, its caption and their fields`);
          }
        }
      } catch (error) {
        failures.push(`${label}: the page did not say what is drawn: ${error.message}`);
      }
      await page.evaluate((session) => window.__auditFire("outside-window-message", { kind: "drag_end", session }), session);
      await page.waitForTimeout(50);
      const after = PNG.sync.read(await page.screenshot({ omitBackground: true }));
      if (opaqueOutside(after, { x: 0, y: 0, width: 0, height: 0 }) !== 0) failures.push(`${label}: the page is not clear after the drag ended`);
      // The page draws it on until this one has it whole: one that lost its
      // picture on the way would be a jump (ПК2).
      session += 1;
      await page.evaluate(({ session, tip, width, grab, slack, element }) => {
        window.__auditCommands.length = 0;
        window.__auditFire("outside-window-message", {
          kind: "drag",
          session,
          tip,
          stack: { elements: [element], width, grab, slack, raised: 0, thumb_versions: [null], look: { vault_id: null, vault_path: "/vault", thumbs_root_path: "/thumbs", collection_order: [] } },
        });
        const heard = () => window.__auditCommands.some(({ args }) => args.report?.kind === "drag_shown");
        const read = () => {
          if (!heard()) return void requestAnimationFrame(read);
          window.__auditPictures = [...document.querySelectorAll("[data-outside-drag] img")].map((image) => image.complete && image.naturalWidth > 0);
        };
        window.__auditPictures = null;
        read();
      }, { session, tip: DRAG_TIP, width: DRAG_WIDTH, grab: DRAG_GRAB, slack: DRAG_SLACK, element: PICTURE });
      await page.waitForFunction(() => window.__auditPictures !== null, null, { timeout: 5000 });
      const pictures = await page.evaluate(() => window.__auditPictures);
      console.log(`${label} with a picture ${PICTURE_MS} ms away: said drawn with ${pictures.filter(Boolean).length} of ${pictures.length} pictures in`);
      if (pictures.length === 0 || !pictures.every(Boolean)) failures.push(`${label}: said to be drawn without its picture`);
      await page.evaluate((session) => window.__auditFire("outside-window-message", { kind: "drag_end", session }), session);
      for (const growth of GROWTHS) {
        session += 1;
        await auditGrowth(page, theme, growth, session);
      }
      // The theme changes nothing of how it goes.
      for (const landing of theme === "dark" ? LANDINGS : []) {
        session += 1;
        await auditLanding(page, theme, landing, session);
      }
      await page.setViewportSize(FRAME);
    }
    assert.deepEqual(errors, [], `${theme}: page errors`);
    await page.close();
  }
} finally {
  await browser?.close();
  await vite.close();
}
if (failures.length > 0) {
  console.error(`Outside window audit failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("Outside window audit passed: the page is clear at rest, after a showing and after a drag; an element and a collection are drawn opaque in the column, centred on their trigger, their shadow whole inside the frame; a dragged element stands as its page lifted it, opaque, its shadow inside, goes to each of its sizes without a jump, its caption where the backend put it, and grows into its window from what was held without a step back; the page reports each.");
