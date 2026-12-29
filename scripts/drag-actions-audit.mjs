// What letting a dragged element go would do, as a person sees it, in headless
// WebKit, the engine of Mine's window (SPEC_DRAG_ACTIONS.md, «Проверки»): the
// caption under the element, the element's size and what the drop then does.
// Real pointer presses and moves over the full App as a tab, on a Tauri mock
// that records the commands: the drop asks for what the caption said and for
// nothing else. Every frame is read (drag-motion-frames.mjs): the element is
// taken from under the pointer as the feed shows it there, pixel for pixel, the
// outside window draws the same pixels over it, no change of its size, place
// or lift jumps, and one readable caption keeps to its left edge, 4 px under
// it, or clear of the arrow on it. Let go, the element goes into the row or the
// field and fades there, or fades where it is (ДП22 to ДП24), its target bright
// until it is gone. Starts and stops its own Vite.
import { readFileSync } from "node:fs";
import { webkit } from "playwright";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";
import { between, captionsBroken, captionsOff, installDragReader, landingFaults, poseJumps, poseTrack } from "./drag-motion-frames.mjs";
import { differingPixels, drawnShare } from "./drawn-pixels.mjs";

/** The width of the window a drop opens, the smallest of Mine's, as the backend
 *  has it (ДП6): sums and products of the constants beside it. */
const WINDOWS_SOURCE = readFileSync(new URL("../src-tauri/src/domain/windows.rs", import.meta.url), "utf8");
function windowConstant(name) {
  const [, value] = new RegExp(`const ${name}: u32 = ([^;]+);`).exec(WINDOWS_SOURCE);
  return value.split(" + ").reduce((sum, term) => sum + term.split(" * ").reduce((product, factor) => (
    product * (/^\d+$/.test(factor) ? Number(factor) : windowConstant(factor))
  ), 1), 0);
}
const NEW_WINDOW_WIDTH = windowConstant("WINDOW_MIN_WIDTH_PX");
/** The widest page an element still stands whole in, not in its window over the
 *  feed: that window's 390 px and its fields of 40 (SPEC_ELEMENT_PEEK.md). */
const FULL_PAGE_WIDTH = 470;

/** The Tauri bridge the App boots on as a tab, and every command it is asked. */
function tauriMock() {
  // The first collections: one that holds every element, and others.
  const collections = Array.from({ length: 40 }, (_, i) => (i === 1 ? "Inbox" : `Collection ${i}`));
  const elements = Array.from({ length: 60 }, (_, i) => ({
    id: i + 1, slug: `element-${i + 1}`, element_kind: "article",
    title: `Element ${i + 1}`, display_title: `Element ${i + 1}`, fallback_label: `Element ${i + 1}`,
    content_heading: null, description: null, url: null, media_file: null, thumbnail: null,
    saved_at: "2026-12-26T14:23:24Z", source: null, width: null, height: null, author: null,
    preview_text: `Some text of element ${i + 1}, long enough for a few lines of the feed. `.repeat(4),
    first_image: null, media_urls: null, media_dimensions: null, preview_manifest: null,
    feed_playback: null, thumb_format: null, thumb_mtime: 0, related_notes: [], origin: null,
    index_warning: null, tags: ["Inbox"], collections: ["Inbox"], body: "Text.", body_hash: `h${i + 1}`,
  }));
  // The two that are looked at closely: a text with a source, and a picture.
  elements[0].url = "https://example.com/";
  Object.assign(elements[1], {
    element_kind: "media", media_file: "Media/picture.png", media_file_origin: "property", width: 800, height: 600,
    preview_manifest: JSON.stringify({ kind: "media", primary_preview_path: "picture.jpg", width: 800, height: 600, preview_width: 400, preview_height: 300, tiles: [], overflow_count: 0 }),
  });
  const find = (args) => elements.find((element) => element.slug === args?.slug) ?? elements[0];
  const answers = {
    get_tab_bootstrap: {
      tab_id: "a".repeat(32), window_id: "b".repeat(32),
      space: { kind: "space", vault_id: "vault-id" },
      view: { location: { kind: "everything" }, mode: "grid", open_element: window.__auditOpenElement ?? null, scroll_anchor: null, collection_filter: "" },
      sidebar: { width_px: 620, collapsed: window.__auditOpenElement !== undefined }, lead: true, fresh_start: false,
    },
    get_vault_path: "/vault",
    open_vault: { vault_id: "space", indexed: elements.length, derived_store_ready: true, thumbs_root: "/thumbs" },
    selection_generation: 1,
    list_shortcut_overrides: {},
    list_known_vaults: ["/vault"],
    list_spaces: [],
    cloud_recommendation_state: { due: false },
    list_vault_conflict_paths: [],
    list_channel_previews: {
      generation: 1,
      previews: Object.fromEntries(["__all__", "Collection 3"].map((key) => [
        key, elements.slice(10, 16).map(({ slug }) => ({ slug, text: true, mtime: 1, has_thumb: true })),
      ])),
    },
    space_onboarding_pending: false,
    list_grid_elements: { generation: 1, elements, total_elements: elements.length, has_more: false },
    list_taxonomy_snapshot: {
      generation: 1,
      tags: collections.map((tag) => ({ tag, count: 3 })),
      channels: collections.map((tag, position) => ({
        tag, description: null, color: null, icon: null, position, created_at: "2026-12-26T14:23:24Z", element_count: 3,
      })),
      total_elements: elements.length,
      memberships: elements.map(({ id }) => ({ element_id: id, tag: "Inbox" })),
    },
    list_pending_thumb_upgrades: [],
    search_grid_elements: { generation: 1, search_generation: 1, elements, has_more: false, next_cursor: null, cursor_reset: false },
    get_element: find,
    list_element_associations: (args) => ({ generation: 1, slug: args?.slug, groups: [] }),
    read_clipboard_payload: { kind: "text", text: "" },
    element_drop_is_here: () => window.__auditHere,
    add_tag: { value: null, elements: [1] },
    create_untitled_channel: {
      value: { tag: "Untitled Collection", description: null, color: null, icon: null, position: 0, created_at: "2026-12-26T14:23:24Z", element_count: 0 },
      elements: [],
    },
  };
  const callbacks = new Map();
  const listeners = [];
  let next = 1;
  window.__auditHere = true;
  window.__auditCommands = [];
  // `isTauri()` of the page: it asks for its place as a tab.
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "window-audit" }, currentWebview: { label: `tab-${"a".repeat(32)}` } },
    convertFileSrc: () => `${location.origin}/feed-scroll-audit/audit-0.svg`,
    transformCallback: (callback) => {
      const id = next++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: () => {},
    invoke: async (command, args) => {
      if (command === "plugin:event|listen") {
        listeners.push({ event: args.event, handler: args.handler });
        return listeners.length;
      }
      window.__auditCommands.push({ command, args, time: performance.now() });
      // The outside window drew nothing in its time: the page draws to the end
      // (SPEC_OUTSIDE_WINDOW.md, ПК2).
      if (command === "begin_element_drag" && !window.__auditUndecided) {
        setTimeout(() => window.__auditFire("element-drag-view", { seq: args.seq, outside: false }), 100);
      }
      const answer = answers[command];
      if (answer === undefined) return null;
      return typeof answer === "function" ? answer(args) : answer;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__auditFire = (event, payload) => {
    for (const listener of listeners) {
      if (listener.event === event) callbacks.get(listener.handler)?.({ event, id: 0, payload });
    }
  };
}

/** The size, the place and the caption have settled: the spring's 441 ms from
 *  a drag nobody but the page draws, which waits 100 ms for the outside window
 *  (SPEC_OUTSIDE_WINDOW.md, ПК2), and a few frames. */
const SETTLE_MS = 600;
/** How large the element is by what the drop would do (ДП1). */
const GROWN = 1.25;
const TAKEN = 0.8;
/** Commands a drop may ask for, and the one an element that opened asks. */
const DROP_COMMANDS = [
  "add_tag", "set_elements_membership", "create_untitled_channel", "open_dropped_elements", "copy_elements_here",
  "begin_note_edit",
];

const vite = await startAuditVite();
let browser;
const failures = [];
try {
  browser = await webkit.launch({ headless: true });
  // The motion answers a drag in hand: the same at Off (SPEC_MOTION_LEVELS.md,
  // Р1). What the drops do hangs on neither the theme nor the level.
  for (const { theme, motion, width, show } of [{ theme: "dark", motion: "full", width: 1460, show: "elements" }, { theme: "light", motion: "off", width: 716, show: "media" }]) {
    const say = `${theme}, ${motion}, ${width} px`;
    const check = (ok, label) => {
      if (ok) console.log(`PASS: ${say}: ${label}`);
      else failures.push(`${say}: ${label}`);
    };
    const page = await browser.newPage({ viewport: { width, height: 760 } });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(COLD_START_MS);
    page.on("pageerror", (error) => failures.push(`${say}: page error: ${error.message}`));
    await page.addInitScript(tauriMock);
    await page.addInitScript(installDragReader);
    const settings = [({ theme, motion, show }) => {
      localStorage.setItem("theme", theme);
      localStorage.setItem("mine.motion", motion);
      localStorage.setItem("mine.feed.show", show);
    }, { theme, motion, show }];
    await page.addInitScript(...settings);
    await page.goto(vite.origin);
    await page.locator("[data-element-slug]").first().waitFor({ timeout: COLD_START_MS });
    await page.locator('[data-sidebar-row-key="tag:Inbox"]').waitFor();
    await page.waitForTimeout(800);

    const drag = () => page.evaluate(() => window.__auditDrag());
    const settled = async () => {
      await page.waitForTimeout(SETTLE_MS);
      return drag();
    };
    const centre = async (selector) => {
      const box = await page.locator(selector).first().boundingBox();
      if (!box) throw new Error(`nothing at ${selector}`);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
    };
    const home = await centre('[data-element-slug="element-1"]');
    /** Free place far from the element, over the feed's other elements. */
    const free = { x: Math.min(home.x + 420, width - 200), y: home.box.y + home.box.height + 40 };
    const row = async (tag) => centre(`[data-sidebar-row-key="tag:${tag}"]`);
    const field = await centre("[data-sidebar-search-drop]");
    const move = (to, steps = 10) => page.mouse.move(to.x, to.y, { steps });
    const pickUp = async () => {
      await page.evaluate(() => {
        window.__auditCommands.length = 0;
      });
      await page.mouse.move(home.x, home.y);
      await page.mouse.down();
      await page.mouse.move(home.x + 12, home.y, { steps: 4 });
    };
    /** Let go: what the drop asked for. */
    const letGo = async () => {
      await page.mouse.up();
      await page.waitForTimeout(150);
      return page.evaluate((names) => window.__auditCommands
        .filter(({ command }) => names.includes(command))
        .map(({ command, args }) => ({ command, ...args })), DROP_COMMANDS);
    };
    const near = (one, other, within = 0.75) => Math.abs(one - other) <= within;
    const isScale = (shown, scale) => shown.element !== null && near(shown.element.scale, scale, 0.003);
    const describe = (shown) => `${shown.caption?.text ?? "no caption"}, ${shown.element === null ? "no element" : `${Math.round(shown.element.scale * 100)} %`}`;

    /** The element and its caption as a person sees them, not by their boxes. */
    const checkSeen = async (step) => {
      const element = await drawnShare(page, "[data-drag-view-element]");
      const caption = await drawnShare(page, "[data-drag-caption][data-shown]");
      const { opacity } = (await drag()).caption;
      check(element > 0.9 && caption > 0.9 && opacity === 1, `${step} the element and one whole caption are seen (${Math.round(element * 100)} % and ${Math.round(caption * 100)} % of their boxes, opacity ${opacity})`);
    };

    // The motion, frame by frame, at a hand's speed: about 60 moves a second.
    const glide = async (from, to, ms) => {
      const steps = Math.max(1, Math.round(ms / 16));
      for (let step = 1; step <= steps; step += 1) {
        await page.mouse.move(from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps);
        await page.waitForTimeout(16);
      }
    };
    /** Every frame of `run`, and of the rest before it: a move begun before
     *  the first frame read would not be seen to begin. */
    const record = async (run) => {
      await page.evaluate(() => window.__auditRecord());
      await page.waitForTimeout(50);
      await run();
      return page.evaluate(() => window.__auditFrames());
    };
    /** Held by a point well inside it, as a hand takes it. */
    const press = { x: Math.round(home.box.x + home.box.width * 0.6), y: Math.round(home.box.y + home.box.height * 0.6) };
    const grab = { x: press.x - home.box.x, y: press.y - home.box.y };
    const rows = [await row("Collection 0"), await row("Collection 9")];
    const jumpsFree = (frames, label, spans) => {
      const jumps = poseJumps(frames, spans);
      check(jumps.length === 0, `${label} (${jumps.length} jumps in ${frames.length} frames${jumps.length === 0 ? "" : `: ${jumps.slice(0, 3).join("; ")}`})`);
    };
    const saidWell = (frames, label) => {
      const [off, broken] = [captionsOff(frames), captionsBroken(frames)];
      check(frames.length > 5 && off.length === 0 && broken.length === 0, `${label}: one readable caption, from the element's left edge, 4 px under it, in every frame (${off.length} off, ${broken.length} broken of ${frames.length})`);
    };
    const fades = (frames) => between(frames.map(({ caption }) => caption?.opacity ?? 0));

    // Taken from under the pointer, which had raised it. While it is not known
    // who draws it, it is held as it was taken; then it comes to the hand.
    const outside = await browser.newPage({ viewport: { width: 1000, height: 760 } });
    outside.on("pageerror", (error) => failures.push(`${say}: outside: page error: ${error.message}`));
    await outside.addInitScript(tauriMock);
    await outside.addInitScript(...settings);
    await outside.goto(`${vite.origin}/outside-window.html`);
    await outside.waitForFunction(() => window.__auditCommands.some(({ args }) => args?.report?.kind === "ready"), null, { timeout: COLD_START_MS });
    const twoFrames = () => page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    const taken = async (slug, press) => {
      const { box } = await centre(`[data-element-slug="${slug}"]`);
      const shot = (on, { x, y }) => on.screenshot({ clip: { ...box, x, y } });
      await page.mouse.move(width - 4, 4);
      await page.waitForTimeout(300);
      const atRest = await shot(page, box);
      await page.mouse.move(press.x, press.y);
      await page.waitForTimeout(400);
      const raised = await shot(page, box);
      await page.evaluate(() => {
        window.__auditCommands.length = 0;
        window.__auditUndecided = true;
        window.__auditRecord();
      });
      await page.mouse.down();
      await page.mouse.move(press.x + 10, press.y);
      await twoFrames();
      const held = await shot(page, box);
      const drawn = (await page.evaluate(() => window.__auditFrames())).filter(({ element }) => element !== null);
      const off = drawn.filter(({ element }) => !near(element.left, box.x, 1) || !near(element.top, box.y, 1) || !near(element.width, box.width, 1) || !near(element.height, box.height, 1));
      const changed = differingPixels(raised, held);
      check(drawn.length > 0 && off.length === 0 && differingPixels(atRest, raised) > 200 && changed === 0, `${slug} is taken as the feed shows it under the pointer: ${off.length} of ${drawn.length} first frames off its place, ${changed} pixels changed`);

      const begun = await page.evaluate(() => window.__auditCommands.find(({ command }) => command === "begin_element_drag").args);
      const { stack } = begun.begin;
      const at = { x: 400, y: 200 };
      await outside.evaluate(([stack, tip, seq]) => {
        window.__auditCommands.length = 0;
        window.__auditFire("outside-window-message", { kind: "drag", session: seq, tip, stack });
      }, [stack, { x: at.x + stack.grab.x + stack.slack.x, y: at.y + stack.grab.y + stack.slack.y }, begun.seq]);
      await outside.waitForFunction(() => window.__auditCommands.some(({ args }) => args?.report?.kind === "drag_shown"), null, { timeout: 5000 });
      const seam = differingPixels(held, await shot(outside, at));
      await outside.evaluate((session) => window.__auditFire("outside-window-message", { kind: "drag_end", session }), begun.seq);
      check(seam === 0, `${slug}: the outside window draws it over the page's own as it is: ${seam} pixels of another colour`);

      await page.mouse.move(press.x + 13, press.y);
      await twoFrames();
      const moved = (await drag()).element?.left ?? 0;
      check(near(moved - box.x, 3, 1), `${slug}: the pointer's next 3 px move it as far (${(moved - box.x).toFixed(1)} px)`);
      const settling = await record(async () => {
        await page.evaluate((seq) => {
          window.__auditUndecided = false;
          window.__auditFire("element-drag-view", { seq, outside: false });
        }, begun.seq);
        await page.waitForTimeout(SETTLE_MS);
      });
      jumpsFree(settling, `${slug} comes to the hand without a jump`);
      const { element, pointer, captions } = await drag();
      const lowered = between(settling.map(({ element: one }) => one?.raised ?? 0));
      const left = differingPixels(atRest, await shot(page, { x: box.x + 13, y: box.y }));
      check(isScale({ element }, 1) && near(pointer.x - element.left, press.x - box.x, 1) && near(pointer.y - element.top, press.y - box.y, 1) && captions === 0, `${slug} is held there by the point it was taken by, with no caption`);
      check(lowered >= 4 && left === 0, `${slug} goes down to its rest as the feed's does (${lowered} frames between, ${left} pixels off the feed's at rest)`);
    };
    const picture = await centre('[data-element-slug="element-2"]');
    await taken("element-2", { x: Math.round(picture.x), y: Math.round(picture.y) });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await taken("element-1", press);
    await outside.close();

    const grown = await record(async () => {
      await glide({ x: press.x + 13, y: press.y }, free, 200);
      await page.waitForTimeout(SETTLE_MS);
    });
    console.log(`${say}: growing: ${poseTrack(grown)}`);
    jumpsFree(grown, "it grows and comes to the pointer without a jump");
    saidWell(grown, "growing");
    let shown = await drag();
    check(isScale(shown, GROWN) && near(shown.pointer.x - shown.element.left, 4) && near(shown.pointer.y - shown.element.top, 4) && shown.caption?.text === "Open in New Window", `on free place it rests at 125 %, its corner at the pointer (${describe(shown)})`);
    check(fades(grown) >= 2, `its caption fades in (${fades(grown)} frames between)`);

    const shrunk = await record(async () => {
      await page.mouse.move(rows[0].x, rows[0].y);
      await page.waitForTimeout(SETTLE_MS);
    });
    console.log(`${say}: shrinking: ${poseTrack(shrunk)}`);
    jumpsFree(shrunk, "over a row it shrinks without a jump");
    saidWell(shrunk, "shrinking and renamed");
    check(isScale(await drag(), TAKEN), `on a row it rests at 80 % (${describe(await drag())})`);
    const words = shrunk.flatMap(({ caption }) => caption?.words ?? []);
    const [left, came] = ["Open in New Window", "Connect"].map((text) => between(words.filter((word) => word.text === text).map(({ opacity }) => opacity)));
    const widths = new Set(shrunk.flatMap(({ caption }) => (caption === null ? [] : [Math.round(caption.right - caption.left)])));
    check(left >= 2 && came >= 2 && widths.size >= 4 && fades(shrunk) === 0, `one caption's words change into the other's: the old fade out, the new fade in, the plate goes from one width to the other (${left} and ${came} frames between, ${widths.size} widths)`);

    const passed = await record(async () => {
      await glide(rows[0], rows[1], 350);
      await glide(rows[1], rows[0], 350);
      await page.waitForTimeout(200);
    });
    const named = new Set(passed.map(({ caption }) => caption?.text));
    const misnamed = passed.filter(({ row: under, caption }) => under?.startsWith("tag:") && caption?.text !== (under === "tag:Inbox" ? "Connected" : "Connect"));
    const sizes = passed.map(({ element }) => element?.scale ?? 0);
    check(named.has("Connected") && named.has("Connect") && misnamed.length === 0, `a pass down the rows names each one under the pointer (${misnamed.length} of ${passed.length} wrong)`);
    check(sizes.every((size) => near(size, TAKEN, 0.002)), `and changes no size (${Math.min(...sizes).toFixed(3)} to ${Math.max(...sizes).toFixed(3)})`);
    saidWell(passed, "the pass");

    const turned = await record(async () => {
      for (const to of [free, rows[0], free, rows[0], free]) {
        await page.mouse.move(to.x, to.y);
        await page.waitForTimeout(90);
      }
      await page.waitForTimeout(SETTLE_MS);
    });
    jumpsFree(turned, "turned halfway, five times, it never jumps", [GROWN - TAKEN, 0, 0]);
    saidWell(turned, "turned halfway");

    const returned = await record(async () => {
      await page.mouse.move(press.x + 10, press.y);
      await page.waitForTimeout(SETTLE_MS);
    });
    jumpsFree(returned, "back at its place it returns to the hand without a jump");
    shown = await drag();
    check(isScale(shown, 1) && near(shown.pointer.x - shown.element.left, grab.x, 1) && near(shown.pointer.y - shown.element.top, grab.y, 1) && shown.captions === 0, `and is held as it was taken (${describe(shown)})`);
    check(fades(returned) >= 2 && captionsOff(returned).length === 0, `its caption fades out where it stands (${fades(returned)} frames between)`);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    /** Let go at `to`: every frame from a moment before it to the end of its
     *  way, and when the drop asked for its command. */
    const dropped = async (to, { into = null, level = motion, lit = null, command = null, ms = SETTLE_MS }, label) => {
      await page.evaluate(async (level) => {
        localStorage.setItem("mine.motion", level);
        (await import("/src/lib/motion.ts")).reloadMotionLevel();
      }, level);
      await pickUp();
      await page.waitForTimeout(150);
      await page.mouse.move(to.x, to.y);
      await page.waitForTimeout(ms);
      const frames = await record(async () => {
        await page.mouse.up();
        await page.waitForTimeout(450);
      });
      const { faults, track } = landingFaults(frames, { into, level, lit });
      console.log(`${say}: ${label}: ${track}`);
      check(faults.length === 0, `${label} (${faults.length === 0 ? "every frame" : faults.join("; ")})`);
      if (command !== null) {
        const asked = await page.evaluate((command) => window.__auditCommands.find((one) => one.command === command)?.time ?? null, command);
        const wait = asked === null ? null : asked - frames.at(-1).released;
        check(wait !== null && wait < 100, `${label}: its command waits for no motion (${wait?.toFixed(0)} ms)`);
      }
    };
    const connects = await row("Collection 2");
    const held = await row("Inbox");
    if (width < 1000) {
      await dropped(connects, { command: "add_tag" }, "15. let go on a row at Off it is gone at once");
      await page.close();
      continue;
    }

    // 1. By its press: nothing.
    await pickUp();
    shown = await settled();
    check(isScale(shown, 1) && shown.captions === 0, `1. moved 12 px: no caption, its own size (${describe(shown)})`);
    let asked = await letGo();
    check(asked.length === 0, `1. let go there, it does nothing (${JSON.stringify(asked)})`);

    // 2. Free place: a new window.
    await pickUp();
    await move(free, 24);
    await settled();
    await checkSeen("2.");
    asked = await letGo();
    check(asked.length === 1 && asked[0].command === "open_dropped_elements", `2. let go there, it asks for a new window (${JSON.stringify(asked)})`);

    // 3. Back on the element it was taken from.
    await pickUp();
    await move(free);
    await move({ x: home.x + 40, y: home.y + 10 });
    shown = await settled();
    check(isScale(shown, 1) && shown.captions === 0, `3. back on its dimmed element: no caption, its own size (${describe(shown)})`);
    asked = await letGo();
    check(asked.length === 0, `3. let go there, it does nothing (${JSON.stringify(asked)})`);

    // 4. A collection's row.
    await pickUp();
    await move(await row("Collection 2"));
    shown = await settled();
    check(isScale(shown, TAKEN) && shown.caption?.text === "Connect", `4. on a row: 80 %, Connect (${describe(shown)})`);
    if (shown.caption !== null) await checkSeen("4.");
    const commandColor = shown.caption?.color;
    asked = await letGo();
    check(asked.length === 1 && asked[0].command === "add_tag" && asked[0].tag === "Collection 2" && asked[0].slug === "element-1", `4. let go there, it connects to that row (${JSON.stringify(asked)})`);

    // 5. The collection it is in.
    await pickUp();
    await move(await row("Inbox"));
    shown = await settled();
    check(isScale(shown, TAKEN) && shown.caption?.text === "Connected", `5. on the row that has it: 80 %, Connected (${describe(shown)})`);
    check(shown.caption !== null && shown.caption.color !== commandColor, "5. and muted");
    asked = await letGo();
    check(asked.length === 0, `5. let go there, it does nothing (${JSON.stringify(asked)})`);

    // 6. The sidebar's field.
    await pickUp();
    await move(field);
    shown = await settled();
    check(isScale(shown, TAKEN) && shown.caption?.text === "New Collection", `6. on the field: 80 %, New Collection (${describe(shown)})`);
    asked = await letGo();
    check(asked.length === 2 && asked[0].command === "create_untitled_channel" && asked[1].command === "add_tag" && asked[1].tag === "Untitled Collection", `6. let go there, it founds a collection with it (${JSON.stringify(asked)})`);

    // 8. The page's bottom, which the element reaches past; and the bar there.
    const whole = ({ caption, page: view }) => caption !== null
      && caption.left >= 0 && caption.top >= 0 && caption.right <= view.width && caption.bottom <= view.height;
    // The list stands at its end: it has nowhere to scroll under the pointer.
    const list = page.locator("[data-sidebar-scroll]");
    await list.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await page.waitForTimeout(100);
    await pickUp();
    const low = await page.evaluate(() => [...document.querySelectorAll('[data-sidebar-row-key^="tag:"]')]
      .map((node) => ({ box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom <= document.querySelector("[data-bottom-action-bar]").getBoundingClientRect().top)
      .map(({ box }) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 })).at(-1));
    await move(low);
    shown = await settled();
    check(whole(shown) && shown.row?.startsWith("tag:") && shown.caption.text === "Connect", `8. on the lowest row the caption is whole on the page (${shown.caption?.place}, ${describe(shown)})`);
    check(shown.caption !== null && shown.element !== null && (shown.caption.top >= shown.element.bottom
      || (shown.caption.top >= shown.element.top && shown.caption.left >= shown.element.left - 0.5)), "8. and hides nothing of that row the element does not");
    if (shown.caption !== null) await checkSeen("8.");
    const bar = await centre("[data-bottom-action-bar]");
    await move({ x: free.x, y: bar.y });
    shown = await settled();
    check(whole(shown) && shown.caption.text === "Open in New Window", `8. on the bottom bar: Open in New Window, whole (${shown.caption?.place}, ${describe(shown)})`);
    await move({ x: 1450, y: free.y });
    shown = await settled();
    check(whole(shown) && near(shown.caption.right, shown.pointer.x), `8. at the right edge it ends at the pointer (${describe(shown)}, ends at ${shown.caption?.right.toFixed(1)} of ${shown.pointer.x})`);
    await page.keyboard.press("Escape");
    await page.mouse.up();

    await list.evaluate((node) => {
      node.scrollTop = 0;
    });

    // 9. Escape at every step: nothing runs, the view is gone in a frame.
    for (const [where, point] of [
      ["by its press", null],
      ["on free place", free],
      ["on a row", await row("Collection 2")],
      ["on the row that has it", await row("Inbox")],
      ["on the field", field],
    ]) {
      await pickUp();
      if (point !== null) await move(point);
      await page.waitForTimeout(SETTLE_MS);
      await page.evaluate(() => {
        window.__auditGone = null;
        window.addEventListener("keydown", () => {
          let frames = 0;
          const frame = () => {
            frames += 1;
            if (window.__auditDrag().element === null) window.__auditGone = frames;
            else requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }, { capture: true, once: true });
      });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
      const gone = await page.evaluate(() => window.__auditGone);
      asked = await letGo();
      check(gone !== null && gone <= 1 && asked.length === 0, `9. Escape ${where}: gone in ${gone} frame, nothing asked (${JSON.stringify(asked)})`);
    }

    // 16. A right press lets go of it and opens no menu, and the left button's
    // release then does nothing (ДП5).
    const menus = () => page.evaluate(() => [
      document.querySelectorAll('[role="menu"]').length,
      window.__auditCommands.filter(({ command }) => /menu/.test(command) && command !== "report_focused_editor").map(({ command }) => command),
    ]);
    await pickUp();
    await move(free);
    await settled();
    await page.mouse.down({ button: "right" });
    await page.waitForTimeout(100);
    const [opened, askedMenus] = await menus();
    shown = await drag();
    await page.mouse.up({ button: "right" });
    asked = await letGo();
    check(shown.element === null && opened === 0 && askedMenus.length === 0 && asked.length === 0, `16. a right press lets go of it, opens no menu, and the release does nothing (${describe(shown)}, ${opened} menus, ${JSON.stringify([...askedMenus, ...asked])})`);

    // 17. ⌘A takes every element of the feed; the stack's caption stands under
    // the lowest element it shows, whichever that is (ДП8).
    await page.evaluate(() => window.__auditFire("edit-menu-command", "select_all"));
    const every = await page.getByText("60 elements selected").waitFor({ timeout: 2000 }).then(() => true, () => false);
    check(every, "17. Select All takes all 60 elements of the feed");
    const short = await centre('[data-element-slug="element-3"]');
    await page.mouse.move(short.x, short.y);
    await page.mouse.down();
    await page.mouse.move(short.x + 12, short.y, { steps: 4 });
    for (const [where, point] of [["free place", home], ["a row", connects]]) {
      await move(point);
      shown = await settled();
      const bottoms = await page.evaluate(() => [...document.querySelectorAll("[data-drag-view] [data-feed-drag-stack-element]")].map((node) => node.getBoundingClientRect().bottom));
      const lowest = Math.max(...bottoms);
      check(bottoms.length === 4 && lowest > shown.element.bottom + 8 && near(shown.caption.top - lowest, 4, 1), `17. on ${where} a stack's caption stands 4 px under its lowest element (${(shown.caption.top - lowest).toFixed(1)} px; the front one ends ${(lowest - shown.element.bottom).toFixed(0)} px higher)`);
    }
    // The row is named before the release, for the outside window (ДП25).
    const said = await page.evaluate(() => window.__auditCommands.filter(({ command }) => command === "report_element_action").at(-1)?.args);
    check(said?.action === "connect" && near(said.into?.y ?? -1, connects.box.y, 1) && near(said.into?.height ?? -1, connects.box.height, 1), `17. and the page has named the row they go into (${JSON.stringify(said)})`);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.keyboard.press("Escape");

    // 15. Let go, it goes where it was let go (ДП22 to ДП24).
    await dropped(connects, { into: connects.box, lit: "tag:Collection 2", command: "add_tag" }, "15. let go on a row it goes into it and fades");
    await dropped(field, { into: field.box, lit: "field", command: "create_untitled_channel" }, "15. let go on the field it goes into it and fades");
    await dropped(held, { lit: "tag:Inbox" }, "15. let go on the row that has it, it fades where it is");
    await dropped(connects, { level: "minimal", lit: "tag:Collection 2", command: "add_tag" }, "15. let go on a row at Minimal it fades where it is");
    await page.evaluate(async () => {
      localStorage.setItem("mine.motion", "full");
      (await import("/src/lib/motion.ts")).reloadMotionLevel();
    });
    // Another drag while it goes: the new one stands alone.
    await pickUp();
    await move(connects);
    await settled();
    const again = await record(async () => {
      await page.mouse.up();
      await page.mouse.move(home.x, home.y);
      await page.mouse.down();
      await page.mouse.move(home.x + 12, home.y);
      await page.waitForTimeout(300);
    });
    const doubled = again.filter(({ views }) => views > 1).length;
    check(doubled === 0 && again.at(-1).views === 1 && isScale(again.at(-1), 1), `15. another drag while it goes: the new one alone is seen (${doubled} of ${again.length} frames with two)`);
    await page.keyboard.press("Escape");
    await page.mouse.up();

    // Past the page the backend names the drop and takes it (ДП12, ДП16).
    await pickUp();
    await move(free);
    await page.evaluate(() => {
      const begun = window.__auditCommands.filter(({ command }) => command === "begin_element_drag").at(-1);
      window.__auditFire("element-drag-place", { seq: begun?.args.seq, here: false, action: "open_in_new_tab" });
      window.__auditHere = false;
    });
    shown = await settled();
    check(isScale(shown, TAKEN) && shown.caption?.text === "Open in New Tab", `over the tab bar, as the backend says: 80 %, Open in New Tab (${describe(shown)})`);
    asked = await letGo();
    check(asked.length === 0, `let go there, the page leaves the drop to the backend (${JSON.stringify(asked)})`);
    await page.evaluate(() => {
      window.__auditHere = true;
    });

    // The backend hears of a drag in the order it went, each report above the
    // one before (SPEC_TABS.md, В10).
    const reports = await page.evaluate(() => window.__auditCommands
      .filter(({ command }) => /^(begin|update|end)_element_drag$|^report_element_action$/.test(command))
      .map(({ command, args }) => [command, args.seq]));
    check(reports[0]?.[0] === "begin_element_drag" && reports.at(-1)?.[0] === "end_element_drag"
      && reports.every(([, seq], index) => index === 0 || seq > reports[index - 1][1]), `the backend hears the drag from its beginning to its end, in order (${JSON.stringify(reports)})`);

    // 11. A thumbnail back on the sidebar's row it was taken from, Everything's
    // too. The row is a link: the release's click is not to load the page anew.
    const open = async (path) => {
      await page.goto(vite.origin + path);
      await page.locator("[data-sidebar-preview-row]").first().waitFor({ timeout: COLD_START_MS });
      await page.waitForTimeout(800);
      await page.evaluate(() => {
        window.__auditSamePage = true;
      });
    };
    const pickUpThumbnail = async (key) => {
      const thumbnail = await centre(`[data-sidebar-preview-row="${key}"]`);
      await page.evaluate(() => {
        window.__auditCommands.length = 0;
      });
      await page.mouse.move(thumbnail.x, thumbnail.y);
      await page.mouse.down();
      await page.mouse.move(thumbnail.x + 12, thumbnail.y, { steps: 4 });
    };
    /** The row's name, clear of its thumbnails. */
    const nameOf = async (key) => {
      const { box } = await centre(`[data-sidebar-row-key="${key}"]`);
      return { x: box.x + 40, y: box.y + box.height / 2 };
    };
    const place = () => page.evaluate(() => (window.__auditSamePage ? decodeURIComponent(location.pathname) : "loaded again"));
    for (const key of ["all", "tag:Collection 3"]) {
      await open("/");
      await pickUpThumbnail(key);
      await move(free);
      await move(await nameOf(key));
      shown = await settled();
      check(isScale(shown, 1) && shown.captions === 0, `11. a thumbnail back on its row ${key}: no caption, its own size (${describe(shown)})`);
      asked = await letGo();
      await page.waitForTimeout(500);
      const stays = await place();
      check(asked.length === 0 && stays === "/", `11. let go there, it does nothing and the page stays (${stays}, ${JSON.stringify(asked)})`);
    }
    const next = await nameOf("tag:Collection 0");
    await page.mouse.click(next.x, next.y);
    await page.waitForTimeout(300);
    const clicked = await place();
    await page.locator('[data-sidebar-row-key="all"] a').first().focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    const entered = await place();
    check(clicked === "/channel/Collection 0" && entered === "/", `11. the next click and the next Enter on a row go there (${clicked}, ${entered})`);

    // 12. A narrow window's panel over the feed of an open collection takes
    // nothing for that feed.
    await page.setViewportSize({ width: 660, height: 760 });
    await page.goto(`${vite.origin}/channel/Collection%200`);
    await page.locator("[data-open-collection-drop]").waitFor({ state: "attached", timeout: COLD_START_MS });
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__auditFire("sidebar-overlay-command", { kind: "toggle" }));
    await page.locator("[data-sidebar-overlay-panel]").waitFor();
    await page.waitForTimeout(600);
    await pickUpThumbnail("tag:Collection 3");
    await move(await nameOf("all"));
    shown = await settled();
    const framed = await page.locator("[data-open-collection-drop-over]").count();
    check(isScale(shown, GROWN) && shown.caption?.text === "Open in New Window" && framed === 0, `12. on the panel over an open collection: 125 %, Open in New Window, the feed under it unframed (${describe(shown)}, ${framed} framed)`);
    asked = await letGo();
    check(asked.length === 1 && asked[0].command === "open_dropped_elements", `12. let go there, it asks for a new window (${JSON.stringify(asked)})`);

    // 13. The backend cancels the drag with the button still down, another
    // screen or desktop: nothing answers the pointer any more, the sidebar's
    // panel stays, and the next drag works.
    const lose = async () => {
      await page.evaluate(() => {
        const begun = window.__auditCommands.filter(({ command }) => command === "begin_element_drag").at(-1);
        window.__auditFire("element-drag-lost", begun?.args.seq);
      });
      await page.waitForTimeout(50);
    };
    await pickUpThumbnail("tag:Collection 3");
    await lose();
    await page.mouse.up();
    await page.waitForTimeout(400);
    check(await page.locator('[data-sidebar-overlay][data-state="open"]').count() === 1, "13. a drag cancelled by the backend leaves the sidebar's panel open");
    await page.setViewportSize({ width: 1460, height: 760 });
    await open("/channel/Collection%200");
    await pickUpThumbnail("tag:Collection 3");
    await move(free);
    await lose();
    const answers = [];
    for (const point of [{ x: free.x + 20, y: free.y }, await centre("[data-sidebar-search-drop]")]) {
      await move(point);
      await page.waitForTimeout(100);
      answers.push(await page.evaluate(() => document.querySelectorAll("[data-drag-view], [data-open-collection-drop-over], [data-sidebar-search-drop-over], [data-sidebar-preview-dragging]").length));
    }
    asked = await letGo();
    check(answers.every((count) => count === 0) && asked.length === 0, `13. after it nothing is lit over the feed and the field, and the release does nothing (${answers.join(", ")} lit, ${JSON.stringify(asked)})`);
    await pickUpThumbnail("tag:Collection 3");
    await move(free);
    asked = await letGo();
    check(asked.length === 1 && asked[0].command === "add_tag" && asked[0].tag === "Collection 0", `13. and the next drag connects as ever (${JSON.stringify(asked)})`);
    await page.close();
  }

  // 14. The window a drop opens, its sidebar folded and its element open: the
  // element stands full page from its first frame, whatever «Open elements in», and
  // on in a wider one; past 470 px it stands in its window over the feed (ДП6).
  for (const width of [NEW_WINDOW_WIDTH, FULL_PAGE_WIDTH, FULL_PAGE_WIDTH + 1]) {
    const page = await browser.newPage({ viewport: { width, height: 640 } });
    await page.addInitScript(() => {
      window.__auditOpenElement = "element-1";
      window.__auditStood = [];
      const read = () => {
        const frame = document.querySelector("[data-element-peek-window]")?.getBoundingClientRect();
        if (frame && frame.width > 0) window.__auditStood.push(Math.round(window.innerWidth - frame.width));
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
      localStorage.setItem("mine.detail.elementView", "peek");
    });
    await page.addInitScript(tauriMock);
    await page.goto(vite.origin);
    await page.waitForFunction(() => window.__auditStood.length > 0, null, { timeout: COLD_START_MS });
    await page.waitForTimeout(600);
    const stood = await page.evaluate(() => window.__auditStood);
    const full = width <= FULL_PAGE_WIDTH;
    const label = `14. a window ${width} px wide opens its element ${full ? "full page" : "in its window over the feed"} from the first of ${stood.length} frames (margins ${[...new Set(stood)].join(", ")} px)`;
    if (stood.every((margin) => (margin <= 0) === full)) console.log(`PASS: ${label}`);
    else failures.push(label);
    await page.close();
  }
} finally {
  await browser?.close();
  await vite.close();
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  process.exit(1);
}
console.log("Drag actions audit passed.");
