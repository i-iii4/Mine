// ⌘↓, ⌘↑, Home and End in the feed, with real key presses in headless WebKit, the engine
// of Mine's window (SPEC_FEED_SCROLL_PERFORMANCE.md, «Переход в начало и в
// конец ленты»). Before 28.12.2026 the engine carried the viewport over places
// with no elements: 200 to 560 ms of an empty screen a press. The page tells
// nothing of it, its elements stand mounted for a place the screen has already
// left, so the verdict comes from a recording of the page. The feed holds 891
// elements in pages of 200, as the App reads it, over a Tauri mock. Starts and
// stops its own Vite.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webkit } from "playwright";
import { PNG } from "pngjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";
import { playwrightFfmpeg } from "./page-recording.mjs";

const VIEWPORT = { width: 1440, height: 900 };
const ELEMENT_COUNT = 891;
const PAGE_SIZE = 200;
/** What the store takes to answer a page. */
const PAGE_DELAY_MS = 20;
/** The recording's frame (Playwright's video, 25 a second). */
const FRAME_MS = 40;
/** The recording is judged for this long after a press. */
const WATCH_MS = 1200;
/** A point brighter than this belongs to a picture or a letter: the dark
 *  theme's surfaces are under 45, the fixtures' darkest point is over 100. */
const LIT_LUMA = 70;
/** A frame with a smaller share of lit points shows no element. Elements
 *  whose pictures have not come light 0.7 % with their text alone. */
const EMPTY_SHARE = 0.004;
/** The mark in the page's top left corner that stands from a press on. The
 *  recording can be a little smaller than the page (PLAN.md, 51.146), and that
 *  corner stays in its place. */
const MARK_PX = 24;
const picture = readFileSync(new URL("./fixtures/feed-images/wide.jpg", import.meta.url));

/** The Tauri bridge the App boots on: a space of `count` elements, read by
 *  pages. Every fifth element is a note, the others are pictures. */
function tauriMock({ count, pageSize, delayMs }) {
  localStorage.setItem("theme", "dark");
  const shapes = [[640, 360], [640, 480], [640, 640], [480, 640]];
  const elements = Array.from({ length: count }, (_, i) => {
    const note = i % 5 === 4;
    const [width, height] = shapes[i % shapes.length];
    const text = `A note about element ${i}, long enough to wrap in its column. `.repeat(1 + (i % 4));
    return {
      id: i + 1, slug: `element-${i}`, element_kind: note ? "article" : "media",
      title: `Element ${i}`, display_title: `Element ${i}`, fallback_label: `Element ${i}`,
      content_heading: null, description: null, url: null, media_file: note ? null : `Media/p-${i}.jpg`,
      thumbnail: null, saved_at: new Date(Date.UTC(2026, 9, 18) - i * 60_000).toISOString(), source: null,
      width: note ? null : width * 2, height: note ? null : height * 2, author: null,
      preview_text: note ? text : null, first_image: null, media_urls: null, media_dimensions: null,
      preview_manifest: note ? null : JSON.stringify({
        kind: "media", primary_preview_path: `p-${i}.jpg`, width: width * 2, height: height * 2,
        preview_width: width, preview_height: height, tiles: [], overflow_count: 0,
      }),
      feed_playback: null, thumb_format: null, thumb_mtime: 0, related_notes: [], origin: null,
      index_warning: null, tags: ["Inbox"], collections: ["Inbox"], body: note ? text : "", body_hash: `h${i}`,
    };
  });
  const answers = {
    get_vault_path: "/vault",
    open_vault: { vault_id: "space", indexed: count, derived_store_ready: true, thumbs_root: "/thumbs" },
    selection_generation: 1, list_known_vaults: ["/vault"], list_spaces: [],
    cloud_recommendation_state: { due: false }, list_vault_conflict_paths: [],
    list_channel_previews: { generation: 1, previews: {} }, space_onboarding_pending: false,
    list_grid_elements: async (args) => {
      const from = args?.after ? elements.findIndex((element) => element.slug === args.after.slug) + 1 : 0;
      const limit = args?.limit ?? pageSize;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { generation: 1, elements: elements.slice(from, from + limit), total_elements: count, has_more: from + limit < count };
    },
    list_taxonomy_snapshot: {
      generation: 1, tags: [{ tag: "Inbox", count }], channels: [], total_elements: count,
      memberships: elements.map((element) => ({ element_id: element.id, tag: "Inbox" })),
    },
    list_pending_thumb_upgrades: [],
    get_element: (args) => elements.find((element) => element.slug === args?.slug) ?? elements[0],
    list_element_associations: (args) => ({ generation: 1, slug: args?.slug, groups: [] }),
  };
  let callback = 1;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    convertFileSrc: (path) => `${location.origin}${path.startsWith("/") ? "" : "/"}${path}`,
    transformCallback: (fn) => { const id = callback++; window[`_${id}`] = fn; return id; },
    unregisterCallback: () => {},
    invoke: async (command, args) => {
      const answer = answers[command];
      if (answer !== undefined) return typeof answer === "function" ? answer(args) : answer;
      if (command.startsWith("plugin:event|listen")) return callback++;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
}

/** Where the feed stands and which element has the keyboard's focus. */
const readFeed = (page) => page.evaluate(() => {
  const feed = document.querySelector("[data-grid-scroll]");
  const box = feed.getBoundingClientRect();
  const focused = document.querySelector('[data-feed-grid-item-focused="true"]');
  const place = focused?.getBoundingClientRect();
  const items = [...document.querySelectorAll("[data-feed-grid-item]")];
  return {
    top: Math.round(feed.scrollTop),
    end: feed.scrollHeight - feed.clientHeight,
    last: Math.max(...items.map((item) => Number(item.dataset.feedGridItemIndex))),
    focused: focused?.dataset.feedGridItemSlug ?? null,
    focusOnScreen: Boolean(place) && place.bottom > box.top && place.top < box.bottom,
    box: { x: box.x, y: box.y, width: box.width, height: box.height },
  };
});

/** Presses `key` with the mark on for the recording. */
async function press(page, key) {
  await page.evaluate((size) => {
    const mark = document.createElement("div");
    mark.id = "audit-mark";
    mark.style.cssText = `position:fixed;left:0;top:0;width:${size}px;height:${size}px;background:#fff;z-index:2147483647`;
    document.body.append(mark);
  }, MARK_PX);
  await page.keyboard.press(key);
  await page.waitForTimeout(WATCH_MS);
  const feed = await readFeed(page);
  await page.evaluate(() => document.getElementById("audit-mark").remove());
  await page.waitForTimeout(300);
  return feed;
}

/** The share of lit points of the feed in every frame of the recording, one
 *  list a press. */
function litShares(folder, box) {
  const frames = join(folder, "frames");
  mkdirSync(frames);
  const video = readdirSync(folder).find((name) => name.endsWith(".webm"));
  const made = spawnSync(playwrightFfmpeg(), ["-loglevel", "error", "-i", join(folder, video), "-pix_fmt", "gray", join(frames, "frame-%05d.png")], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`ffmpeg could not read the recording: ${made.stderr}`);
  const presses = [];
  let marked = false;
  for (const name of readdirSync(frames).sort()) {
    const png = PNG.sync.read(readFileSync(join(frames, name)));
    const luma = (x, y) => png.data[(y * png.width + x) * 4];
    // The page is white all over until it loads: the mark has the dark beside it.
    const mark = luma(MARK_PX / 2, MARK_PX / 2) > 200 && luma(MARK_PX * 2, MARK_PX / 2) < LIT_LUMA;
    if (mark && !marked) presses.push([]);
    marked = mark;
    if (!mark) continue;
    let lit = 0;
    let all = 0;
    for (let y = Math.round(box.y + 60); y < box.y + box.height - 60; y += 4) {
      for (let x = Math.round(box.x + 20); x < box.x + box.width - 60; x += 4) {
        all += 1;
        if (luma(x, y) > LIT_LUMA) lit += 1;
      }
    }
    presses.at(-1).push(lit / all);
  }
  return presses;
}

const vite = await startAuditVite();
const folder = mkdtempSync(join(tmpdir(), "mine-feed-edge-jump-"));
const failures = [];
const check = (ok, text) => {
  if (ok) console.log(`PASS: ${text}`);
  else failures.push(text);
};
let browser;
try {
  browser = await webkit.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, recordVideo: { dir: folder, size: VIEWPORT } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.route("**/thumbs/**", (route) => route.fulfill({ contentType: "image/jpeg", body: picture }));
  await page.addInitScript(tauriMock, { count: ELEMENT_COUNT, pageSize: PAGE_SIZE, delayMs: PAGE_DELAY_MS });
  await page.goto(vite.origin, { timeout: COLD_START_MS });
  await page.waitForSelector("[data-feed-grid-item-live='true'] img", { timeout: COLD_START_MS });
  await page.waitForTimeout(1500);

  // A person's click on an empty place of the feed: the engine's own ⌘↓ goes
  // to what was clicked last.
  const spot = await page.evaluate(() => {
    const feed = document.querySelector("[data-grid-scroll]");
    const box = feed.getBoundingClientRect();
    for (let y = box.y + 200; y < box.bottom - 50; y += 7) {
      for (let x = box.x + 5; x < box.right - 30; x += 5) {
        if (document.elementFromPoint(x, y) === feed) return { x, y };
      }
    }
    return null;
  });
  assert.ok(spot, "the feed has an empty place to click");
  await page.mouse.click(spot.x, spot.y);
  // A focused element at the top: the jump leaves it there.
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(400);
  const start = await readFeed(page);

  const down = await press(page, "Meta+ArrowDown");
  check(down.end > start.end * 1.5 && Math.abs(down.top - down.end) <= 1 && down.last === ELEMENT_COUNT - 1,
    `the first ⌘↓ stands at the end of the whole feed, its unread part too (${start.end} → ${down.top} of ${down.end} px, last element ${down.last})`);
  const up = await press(page, "Meta+ArrowUp");
  check(up.top === 0 && up.focused === start.focused && up.focusOnScreen, `⌘↑ stands at the start, the focus still on its element (${up.focused})`);
  const again = await press(page, "Meta+ArrowDown");
  check(Math.abs(again.top - again.end) <= 1, `⌘↓ of a feed read whole stands at its end (${again.top} of ${again.end} px)`);
  const home = await press(page, "Home");
  check(home.top === 0, `Home stands at the start (${home.top} px)`);
  const end = await press(page, "End");
  check(Math.abs(end.top - end.end) <= 1, `End stands at the end (${end.top} of ${end.end} px)`);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(600);
  const walked = await readFeed(page);
  check(walked.focused !== start.focused && walked.focusOnScreen && walked.end - walked.top < VIEWPORT.height,
    `the next arrow takes an element on screen there (${walked.focused})`);

  await context.close();
  const presses = litShares(folder, start.box);
  check(presses.length === 5, `the recording shows the five presses (${presses.length})`);
  presses.forEach((shares, index) => {
    const empty = shares.filter((share) => share < EMPTY_SHARE).length;
    const name = ["⌘↓ with the rest unread", "⌘↑", "⌘↓ with the feed read", "Home", "End"][index];
    check(shares.length >= (WATCH_MS / FRAME_MS) * 0.8, `${name}: the recording holds the press (${shares.length} frames)`);
    check(empty === 0, `${name}: no empty frame (${empty * FRAME_MS} ms empty; least lit ${(Math.min(...shares) * 100).toFixed(1)} %)`);
  });

  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  await vite.close();
  rmSync(folder, { recursive: true, force: true });
}
