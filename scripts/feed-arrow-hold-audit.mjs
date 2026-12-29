// A held arrow walks the feed, with real key presses in headless WebKit, the
// engine of Mine's window (SPEC_KEYBOARD.md, «Feed»; SPEC_ELEMENT_STATES.md,
// С8.5). The feed holds 855 elements, as large a space as the person's, so it
// is virtualized and the walk reaches elements the first screen never
// mounted. Playwright sends a second `keydown` of a key that is still down
// with `repeat` set, as the system's key repeat does; the presses come every
// 30 ms, macOS's fastest repeat. What a person sees is read every frame: the
// element in the keyboard's focus, where it stands, what is lifted and how far.
// The full App runs on a Tauri mock. Starts and stops its own Vite.
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";

const ELEMENT_COUNT = 855;
/** macOS's fastest key repeat (KeyRepeat = 2: 2 × 15 ms). */
const REPEAT_MS = 30;
/** macOS's shortest delay before the repeat (InitialKeyRepeat = 15). */
const REPEAT_DELAY_MS = 225;

/** The Tauri bridge the App boots on: a space of `count` elements of mixed
 *  kinds and heights. */
function tauriMock(count) {
  const ratios = [[800, 600], [600, 900], [1000, 500], [700, 700], [500, 1000]];
  const makeElement = (i) => {
    const kind = i % 4 === 1 ? "note" : i % 4 === 2 ? "link" : "image";
    const [width, height] = ratios[i % ratios.length];
    return {
      id: i, slug: `element-${i}`,
      element_kind: kind === "note" ? "article" : kind === "image" ? "media" : "link",
      title: `Element ${i}`, display_title: `Element ${i}`, fallback_label: `Element ${i}`,
      content_heading: null, description: null,
      url: kind === "link" ? `https://example.com/${i}` : null,
      media_file: kind === "image" ? `Media/picture-${i}.svg` : null,
      thumbnail: null, saved_at: "2026-10-18T14:23:24Z", source: null,
      width: kind === "image" ? width : null, height: kind === "image" ? height : null,
      author: kind === "link" ? "Author" : null,
      preview_text: `Some text of element ${i}. `.repeat(1 + (i % 5)),
      first_image: null, media_urls: null, media_dimensions: null, preview_manifest: null,
      feed_playback: null, thumb_format: null, thumb_mtime: 0, related_notes: [], origin: null,
      index_warning: null, tags: ["Inbox"], collections: ["Inbox"],
      body: kind === "note" ? "# Note\n\nText." : "", body_hash: `h${i}`,
    };
  };
  const elements = Array.from({ length: count }, (_, i) => makeElement(i + 1));
  const find = (args) => elements.find((b) => b.slug === args?.slug) ?? elements[0];
  const answers = {
    get_vault_path: "/vault",
    open_vault: { vault_id: "space", indexed: elements.length, derived_store_ready: true, thumbs_root: "/thumbs" },
    selection_generation: 1,
    list_known_vaults: ["/vault"],
    list_spaces: [],
    cloud_recommendation_state: { due: false },
    list_vault_conflict_paths: [],
    list_channel_previews: { generation: 1, previews: {} },
    space_onboarding_pending: false,
    list_grid_elements: { generation: 1, elements, total_elements: elements.length, has_more: false },
    list_taxonomy_snapshot: {
      generation: 1,
      tags: [{ tag: "Inbox", count: elements.length }],
      channels: [], total_elements: elements.length,
      memberships: elements.map((b) => ({ element_id: b.id, tag: "Inbox" })),
    },
    list_pending_thumb_upgrades: [],
    search_grid_elements: { generation: 1, search_generation: 1, elements, has_more: false, next_cursor: null, cursor_reset: false },
    get_element: find,
    list_element_associations: (args) => ({ generation: 1, slug: args?.slug, groups: [] }),
  };
  let callback = 1;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    convertFileSrc: () => `${location.origin}/feed-scroll-audit/audit-0.svg`,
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

/** Reads, every frame, the element in the keyboard's focus, where it stands
 *  against the viewport, which elements are lifted and how far it is lifted. */
function startSampler() {
  window.__samples = [];
  const scroller = document.querySelector("[data-grid-scroll]");
  const frame = () => {
    const focused = document.querySelector('[data-feed-grid-item-focused="true"]');
    const lifted = [...document.querySelectorAll("[data-element-lift-pinned]")]
      .map((node) => node.getAttribute("data-element-slug"));
    let liftY = null;
    let onScreen = null;
    if (focused) {
      const part = focused.querySelector('[data-element-lift="text"], [data-element-lift="window"]');
      if (part) liftY = new DOMMatrixReadOnly(getComputedStyle(part).transform).m42;
      const box = focused.getBoundingClientRect();
      const port = scroller.getBoundingClientRect();
      onScreen = box.bottom > port.top && box.top < port.bottom;
    }
    window.__samples.push({
      t: performance.now(),
      scrollTop: scroller.scrollTop,
      slug: focused?.getAttribute("data-feed-grid-item-slug") ?? null,
      top: focused ? Number(focused.getAttribute("data-feed-grid-item-top")) : null,
      left: focused ? Math.round(focused.getBoundingClientRect().left) : null,
      onScreen,
      lifted,
      liftY,
    });
    window.__sampler = requestAnimationFrame(frame);
  };
  window.__sampler = requestAnimationFrame(frame);
}

const stopSampler = (page) => page.evaluate(() => {
  cancelAnimationFrame(window.__sampler);
  return window.__samples;
});

/** Holds `key` for `repeats` repeats after the system's delay; the samples
 *  from the first repeat on to the key coming up, and the samples after. The
 *  first `keydown` cannot tell a hold from a press (SPEC_KEYBOARD.md, СК6):
 *  its element lifts until the repeat begins. */
async function hold(page, key, repeats) {
  await page.evaluate(startSampler);
  await page.keyboard.down(key);
  await page.waitForTimeout(REPEAT_DELAY_MS);
  await page.keyboard.down(key);
  await page.waitForTimeout(REPEAT_MS);
  const heldFrom = await page.evaluate(() => performance.now());
  for (let i = 1; i < repeats; i += 1) {
    await page.keyboard.down(key);
    await page.waitForTimeout(REPEAT_MS);
  }
  const upAt = await page.evaluate(() => performance.now());
  await page.keyboard.up(key);
  await page.waitForTimeout(700);
  const samples = await stopSampler(page);
  return {
    during: samples.filter((s) => s.t >= heldFrom && s.t < upAt),
    after: samples.filter((s) => s.t >= upAt),
  };
}

/** The checks of a hold: the focus keeps its column and its direction, goes
 *  on to new elements, stays on screen, lifts nothing on its way and lifts
 *  where it stops. */
function checkHold(label, { during, after }, direction, failures, minSteps) {
  const focused = during.filter((s) => s.slug !== null);
  const steps = new Set(focused.map((s) => s.slug)).size - 1;
  const columns = new Set(focused.map((s) => s.left));
  let backwards = 0;
  for (let i = 1; i < focused.length; i += 1) {
    const move = focused[i].top - focused[i - 1].top;
    if (direction * move < 0) backwards += 1;
  }
  let offScreenRun = 0;
  let longestOffScreenRun = 0;
  for (const s of focused) {
    offScreenRun = s.onScreen ? 0 : offScreenRun + 1;
    longestOffScreenRun = Math.max(longestOffScreenRun, offScreenRun);
  }
  const liftedDuring = new Set(during.flatMap((s) => s.lifted));
  const last = after.at(-1);
  const verdicts = [
    [backwards === 0, `the focus never stepped back (${backwards} steps back)`],
    [columns.size === 1, `the focus kept its column (${columns.size} columns)`],
    [steps >= minSteps, `the focus went on through ${steps} elements, at least ${minSteps}`],
    [longestOffScreenRun <= 1, `the focus left the viewport for ${longestOffScreenRun} frames in a row, at most 1`],
    [liftedDuring.size === 0, `nothing lifted during the hold (${[...liftedDuring].join(", ") || "none"})`],
    [Boolean(last?.slug) && last.lifted.includes(last.slug) && last.liftY < -1,
      `the element the hold stopped on lifted after the key came up (lift ${last?.liftY?.toFixed(1)} px)`],
    [Boolean(last?.onScreen), "the element the hold stopped on is on screen"],
  ];
  for (const [ok, text] of verdicts) {
    if (ok) console.log(`PASS: ${label}: ${text}`);
    else failures.push(`${label}: ${text}`);
  }
}

const vite = await startAuditVite();
let browser;
const failures = [];
try {
  browser = await webkit.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(COLD_START_MS);
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.addInitScript(tauriMock, ELEMENT_COUNT);
  await page.goto(vite.origin);
  await page.getByText("Find elements").waitFor({ timeout: COLD_START_MS });
  await page.waitForTimeout(1500);

  // The first press takes the first visible element (SPEC_KEYBOARD.md, «Feed»).
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(500);

  // Two separate presses 90 ms apart: the second is no repeat and comes while
  // the first one's smooth scroll is on its way. It steps on from the focus.
  // First the walk reaches the viewport's bottom edge.
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(450);
  }
  const before = await page.evaluate(() => {
    const node = document.querySelector('[data-feed-grid-item-focused="true"]');
    return { top: Number(node.getAttribute("data-feed-grid-item-top")), left: Math.round(node.getBoundingClientRect().left) };
  });
  await page.evaluate(startSampler);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(90);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(600);
  {
    const samples = (await stopSampler(page)).filter((s) => s.slug !== null);
    const tops = [...new Set(samples.map((s) => s.top))].filter((top) => top !== before.top);
    const scrollFrames = samples.filter((s, i) => i > 0 && Math.abs(s.scrollTop - samples[i - 1].scrollTop) > 0.5).length;
    const last = samples.at(-1);
    const verdicts = [
      [tops.length === 2 && tops[0] > before.top && tops[1] > tops[0] && last.left === before.left,
        `two quick presses stepped twice down the column (tops ${before.top} → ${tops.join(" → ")})`],
      [scrollFrames >= 3, `the scroll of separate presses is smooth (${scrollFrames} frames of movement)`],
      [Boolean(last.onScreen) && last.lifted.includes(last.slug), "the element of the second press is on screen and lifted"],
    ];
    for (const [ok, text] of verdicts) {
      if (ok) console.log(`PASS: quick presses: ${text}`);
      else failures.push(`quick presses: ${text}`);
    }
  }

  checkHold("held ArrowDown", await hold(page, "ArrowDown", 60), 1, failures, 40);
  checkHold("held ArrowUp", await hold(page, "ArrowUp", 30), -1, failures, 20);

  assert.deepEqual(failures, []);
  console.log("PASS: a held arrow walks the feed straight on, the feed follows it, and only the element it stops on lifts");
} finally {
  await browser?.close();
  await vite.close();
}
