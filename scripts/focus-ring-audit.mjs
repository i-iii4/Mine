// No browser focus ring anywhere in the main window, in headless WebKit, the
// engine of Mine's window (DESIGN_SYSTEM.md, «Focus», «Своя рамка фокуса у
// каждого элемента»). WebKit turns :focus-visible on for the focused element
// at any key press, a modifier alone included, even when the focus came from
// a press or a script; an element without a focus look of its own then shows
// the user agent's `outline-style: auto` ring. The audit plays the presses
// that leave focus on an element and the key after them, then focuses every
// focusable element after a key in each state of the window, and fails on any
// computed `auto` outline. It also plays an element's More button under a real
// pointer: no ring of its own after a press, and the hover back under the still
// pointer when the menu closes. The full App runs on a Tauri mock. Starts and
// stops its own Vite.
//
// An open element with its YouTube source in the player, above an article with a
// link and a picture, in the editor and in reading (21.11.2026): the ways a
// person leaves the focus somewhere in it, each followed by a key, and every
// focusable element of it after a key. The player's frame, its source video
// menu closed by Escape or a press beside it, on the page and in the menu
// window; a picture's right click menu and its ellipsis menu closed the same
// ways, Copy Media and Create Element that close them; text selected in the
// article and copied; the element opened from the feed by a press and by keys.
// Last, that a ring none of these ways shows is named in Mine's log
// (src/lib/focusRingLog.ts).
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";

const NOTE_BODY = [
  "# Note heading",
  "",
  "связанные_истории **Бустер депозита**",
  "",
  "A paragraph with a [link](https://example.com), a [[element-3]] wikilink and `code`.",
  "",
  "- [ ] task one",
  "- [x] task two",
  "",
  "| Key | Value |",
  "| --- | --- |",
  "| связанные_истории | **Бустер** |",
  "",
  "> [!note]- Folded callout",
  "> Inside the callout.",
  "",
  "```js",
  "const a = 1;",
  "```",
  "",
  "<details><summary>More</summary>Hidden text</details>",
  "",
  "![[element-3]]",
  "",
].join("\n");

/** The article of the element with a YouTube source: a paragraph, a link, a
 *  picture of the space and text under it. */
const SOURCE_BODY = [
  "A paragraph of the article above its picture, with words to select.",
  "",
  "Text with a [link](https://example.com) in it.",
  "",
  "![](Media/picture-3.svg)",
  "",
  "The last paragraph of the article.",
].join("\n");

/** The page the player's frame shows: YouTube's own refusal, as in the
 *  snapshot of 21.11.2026. */
const PLAYER_PAGE = "<!doctype html><html><body style='margin:0;background:#000;color:#fff;font:14px sans-serif'><p>This video is unavailable</p><a href='https://www.youtube.com/'>Watch on YouTube</a></body></html>";

/** The Tauri bridge the App boots on: a space of notes, links and pictures.
 *  `source` gives element 1 a YouTube source and `SOURCE_BODY`; `readOnly`
 *  refuses the editor, so the article stays in reading (SPEC_EDITING.md,
 *  Л2.8); `menuWindow` has menus open in the menu window. */
function tauriMock({ noteBody, sourceBody = null, readOnly = false, menuWindow = false }) {
  const makeElement = (i) => {
    const kind = i % 3 === 1 ? "note" : i % 3 === 2 ? "link" : "image";
    return {
      id: i, slug: `element-${i}`,
      element_kind: kind === "note" ? "article" : kind === "image" ? "media" : "link",
      title: `Element ${i}`, display_title: `Element ${i}`, fallback_label: `Element ${i}`,
      content_heading: null, description: null,
      url: kind === "link" ? `https://example.com/${i}` : null,
      media_file: kind === "image" ? `Media/picture-${i}.png` : null,
      // The file of `file`, which the text does not show, named by the backend
      // with its place (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5).
      media_file_origin: kind === "image" ? "property" : null,
      pending_parts: kind === "image" ? [{ at: 0, kind: "file", value: `Media/picture-${i}.png` }] : [],
      thumbnail: null, saved_at: "2026-10-18T14:23:24Z", source: null,
      width: kind === "image" ? 800 : null, height: kind === "image" ? 600 : null,
      author: kind === "link" ? "Author" : null, preview_text: `Some text of element ${i}`,
      first_image: null, media_urls: null, media_dimensions: null, preview_manifest: null,
      feed_playback: null, thumb_format: null, thumb_mtime: 0, related_notes: [], origin: null,
      index_warning: null, tags: ["Inbox"], collections: ["Inbox"],
      body: kind === "note" ? noteBody : "", body_hash: `h${i}`,
    };
  };
  const withSource = (element) => (sourceBody !== null && element.id === 1
    // The video of `url` the text does not show: the backend names it and its
    // place with the row (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5).
    ? { ...element, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", body: sourceBody, pending_parts: [{ at: 0, kind: "youtube_line", value: "dQw4w9WgXcQ" }] }
    : element);
  const elements = Array.from({ length: 24 }, (_, i) => withSource(makeElement(i + 1)));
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
    list_grid_elements: { generation: 1, elements: elements, total_elements: elements.length, has_more: false },
    list_taxonomy_snapshot: { generation: 1, tags: [{ tag: "Inbox", count: elements.length }], channels: [], total_elements: elements.length, memberships: elements.map((b) => ({ element_id: b.id, tag: "Inbox" })) },
    list_pending_thumb_upgrades: [],
    search_grid_elements: { generation: 1, search_generation: 1, elements: elements, has_more: false, next_cursor: null, cursor_reset: false },
    begin_note_edit: (args) => {
      if (readOnly) throw new Error("The note is read-only.");
      return find(args);
    },
    // The open element checks the file once its listener is in place (SPEC_EDITING.md, Л4.1).
    note_body_state: (args) => { const b = find(args); return { body_hash: b.body_hash, body: b.body }; },
    get_element: find,
    end_note_edit: null,
    list_element_associations: (args) => ({ generation: 1, slug: args?.slug, groups: [{ kind: "site", label: "example.com", elements: elements.slice(1, 4) }] }),
    youtube_player_url: `${location.origin}/__focus-ring-player.html`,
    // Copy Media and Create Element succeed: their menu closes.
    create_media_asset_element: { value: null, elements: [] },
    ...(menuWindow ? { menu_panel_prepare: { ready: true } } : {}),
  };
  try {
    // No key is Window (SPEC_MENU_WINDOW.md, МО33): Web is stored.
    localStorage.setItem("mine.menus", menuWindow ? "window" : "web");
  } catch { /* menus on the page */ }
  let callback = 1;
  const listeners = [];
  window.__focusRingCommands = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    convertFileSrc: () => `${location.origin}/feed-scroll-audit/audit-0.svg`,
    transformCallback: (fn) => { const id = callback++; window[`_${id}`] = fn; return id; },
    unregisterCallback: () => {},
    invoke: async (command, args) => {
      window.__focusRingCommands.push({ command, args });
      const answer = answers[command];
      if (answer !== undefined) return typeof answer === "function" ? answer(args) : answer;
      if (command.startsWith("plugin:event|listen")) {
        listeners.push({ event: args.event, handler: args.handler });
        return callback++;
      }
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  /** The backend's event, as the shell sends it. */
  window.__focusRingFire = (event, payload) => {
    for (const listener of listeners) {
      if (listener.event === event) window[`_${listener.handler}`]?.({ event, id: 0, payload });
    }
  };
}

const FOCUSABLE = "a[href],button,input,textarea,select,[tabindex],[contenteditable]";

/** Every element whose computed outline is the user agent's ring. */
function ringed() {
  return [...document.querySelectorAll("*")]
    .filter((el) => getComputedStyle(el).outlineStyle === "auto")
    .map((el) => `${el.tagName.toLowerCase()}${[...el.attributes].filter((a) => a.name.startsWith("data-") || a.name === "role").map((a) => `[${a.name}]`).join("")}.${(el.getAttribute("class") ?? "").slice(0, 60)}`);
}

const vite = await startAuditVite();
let browser;
const failures = [];
try {
  browser = await webkit.launch({ headless: true });

  const fresh = async (view = "full", mock = {}) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, colorScheme: "dark" });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(COLD_START_MS);
    page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
    await page.route("**/__focus-ring-player.html", (route) => route.fulfill({ contentType: "text/html", body: PLAYER_PAGE }));
    await page.addInitScript(tauriMock, { noteBody: NOTE_BODY, ...mock });
    await page.addInitScript((elementView) => {
      try { localStorage.setItem("mine.detail.elementView", elementView); } catch { /* the default view */ }
    }, view);
    await page.goto(vite.origin);
    await page.getByText("Find elements").waitFor({ timeout: COLD_START_MS });
    await page.waitForTimeout(600);
    return page;
  };
  const settle = (page, ms = 400) => page.waitForTimeout(ms);
  const expectNoRing = async (page, label) => {
    const found = await page.evaluate(ringed);
    if (found.length) failures.push(`${label}: ${found.join(", ")}`);
    else console.log(`PASS: ${label}`);
  };
  /** Focuses each focusable element right after a key, as WebKit's
   *  heuristic needs, and records those that show the browser's ring. */
  const sweep = async (page, label) => {
    const count = await page.evaluate((sel) => document.querySelectorAll(sel).length, FOCUSABLE);
    const found = [];
    for (let index = 0; index < count; index += 1) {
      await page.keyboard.press("Shift");
      const hit = await page.evaluate(({ sel, index }) => {
        const el = document.querySelectorAll(sel)[index];
        if (!el || el.getClientRects().length === 0) return null;
        el.focus({ preventScroll: true });
        if (document.activeElement !== el || !el.matches(":focus-visible")) return null;
        const ring = getComputedStyle(el).outlineStyle === "auto";
        const name = `${el.tagName.toLowerCase()}${[...el.attributes].filter((a) => a.name.startsWith("data-") || a.name === "role").map((a) => `[${a.name}]`).join("")}.${(el.getAttribute("class") ?? "").slice(0, 60)}`;
        el.blur();
        return ring ? name : null;
      }, { sel: FOCUSABLE, index });
      if (hit && !found.includes(hit)) found.push(hit);
    }
    if (found.length) failures.push(`${label}, focus after a key: ${found.join(", ")}`);
    else console.log(`PASS: ${label}: ${count} focusable elements, no browser ring`);
  };

  // The presses that leave focus on an element, then a key.
  {
    const page = await fresh();
    for (const modifier of ["Shift", "Meta"]) {
      await page.locator('[data-feed-grid-item-slug="element-3"]').first().click({ modifiers: [modifier] });
      await settle(page);
      await page.keyboard.press("ArrowRight");
      await settle(page, 150);
      await expectNoRing(page, `${modifier}-click on a feed element, then an arrow`);
      await page.keyboard.press("Escape");
      await settle(page);
    }
    await page.locator('[data-feed-grid-item-slug="element-5"]').first().click({ button: "right" });
    await settle(page);
    await page.keyboard.press("Escape");
    await settle(page);
    await page.keyboard.press("ArrowRight");
    await settle(page, 150);
    await expectNoRing(page, "an element's context menu closed with Escape, then an arrow");
    await page.close();
  }
  {
    const page = await fresh();
    await page.locator('[data-feed-grid-item-slug="element-3"]').first().click();
    await settle(page, 1200);
    await page.locator("[data-detail-scroll] img").first().click();
    await settle(page, 800);
    await page.keyboard.press("ArrowRight");
    await settle(page, 300);
    await expectNoRing(page, "the picture's preview opened with a press, then an arrow");
    await page.close();
  }

  // An element's More button under a real pointer: a press leaves no ring on it, a
  // key still does, and the hover comes back to the still pointer when the menu
  // closes, with no movement (SPEC_ELEMENT_STATES.md, С7.8, С8.8).
  {
    const page = await fresh();
    const item = page.locator('[data-feed-grid-item-slug="element-5"]');
    const more = item.locator('[aria-label="Element actions"]');
    const box = await item.boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20, { steps: 3 });
    await settle(page, 150);
    const button = await more.boundingBox();
    const onButton = { x: button.x + button.width / 2, y: button.y + button.height / 2 };
    await page.mouse.move(onButton.x, onButton.y, { steps: 2 });
    await settle(page, 150);
    const pressMore = async () => {
      await page.mouse.down();
      await page.mouse.up();
      await settle(page, 300);
    };
    const expectNoRingOnMore = async (label) => {
      await settle(page);
      await page.keyboard.press("Shift");
      await settle(page, 100);
      if (await more.evaluate((el) => el.matches(":focus-visible"))) failures.push(`${label}: a ring on More`);
      else console.log(`PASS: ${label}: no ring on More`);
    };
    await pressMore();
    await page.keyboard.press("Escape");
    await expectNoRingOnMore("More pressed, its menu closed with Escape, then a key");
    await pressMore();
    await pressMore();
    await expectNoRingOnMore("More pressed twice, then a key");

    /** The element under the still point answers, within what WebKit takes to say so. */
    const expectHoverAt = async (label, x, y) => {
      const answered = await page.waitForFunction(([px, py]) => {
        const hit = document.elementsFromPoint(px, py).find((el) => !el.closest("[data-radix-popper-content-wrapper]"));
        const frame = hit?.closest('[data-feed-grid-item-live="true"]')?.querySelector("[data-element-slug]");
        return frame?.matches(":hover") && frame.hasAttribute("data-element-lift-hover") ? frame.getAttribute("data-element-slug") : false;
      }, [x, y], { timeout: 1500 }).then((handle) => handle.jsonValue()).catch(() => null);
      if (answered) console.log(`PASS: ${label}: ${answered} answers with no movement`);
      else failures.push(`${label}: no hover under the still pointer`);
    };
    await pressMore();
    // A row of the menu that stands over another element of the feed, so an
    // element is under the pointer once the menu is gone. Which row that is
    // depends on the menu's rows and the elements' heights. Not a submenu's
    // row: its submenu would take the Escape.
    const onEntry = await page.evaluate(() => {
      for (const row of document.querySelectorAll("[data-radix-menu-content] [role=menuitem]:not([aria-haspopup])")) {
        const rect = row.getBoundingClientRect();
        const point = { x: rect.left + 20, y: rect.top + rect.height / 2 };
        const under = document.elementsFromPoint(point.x, point.y).find((el) => !el.closest("[data-radix-popper-content-wrapper]"));
        if (under?.closest('[data-feed-grid-item-live="true"]')?.querySelector("[data-element-slug]")) return point;
      }
      return null;
    });
    if (!onEntry) throw new Error("no row of More's menu stands over an element of the feed");
    await page.mouse.move(onEntry.x, onEntry.y, { steps: 3 });
    await settle(page, 100);
    await page.keyboard.press("Escape");
    await expectHoverAt("More's menu closed with the pointer on it", onEntry.x, onEntry.y);
    await page.mouse.click(onEntry.x, onEntry.y, { button: "right" });
    await settle(page, 300);
    await page.keyboard.press("Escape");
    await expectHoverAt("an element's context menu closed", onEntry.x, onEntry.y);
    await page.close();
  }
  // The keyboard's own way to the button keeps its ring.
  {
    const page = await fresh();
    const more = page.locator('[data-feed-grid-item-slug="element-5"] [aria-label="Element actions"]');
    await page.keyboard.press("Shift");
    await more.evaluate((el) => el.focus());
    await page.keyboard.press("Enter");
    await settle(page, 300);
    await page.keyboard.press("Escape");
    await settle(page);
    const ring = await more.evaluate((el) => ({
      focused: document.activeElement === el,
      active: document.activeElement?.tagName,
      visible: el.matches(":focus-visible"),
      outline: getComputedStyle(el).outlineStyle,
    }));
    if (ring.focused && ring.visible && ring.outline !== "none") console.log("PASS: More opened and closed with keys keeps its ring");
    else failures.push(`More opened and closed with keys: no ring, ${JSON.stringify(ring)}`);
    await page.close();
  }

  // Every focusable element of each state.
  {
    const page = await fresh();
    await sweep(page, "the feed");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await settle(page, 1200);
    await sweep(page, "an open note");
    await page.locator("td").filter({ hasText: "Бустер" }).first().click();
    await settle(page);
    await sweep(page, "a table's cell in edit");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await settle(page, 900);
    await page.keyboard.press("Meta+f");
    await settle(page, 700);
    await sweep(page, "the search overlay");
    await page.close();
  }
  {
    const page = await fresh("peek");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await settle(page, 1200);
    await sweep(page, "an open note in Peek");
    await page.close();
  }

  // ── An open element with its YouTube source (21.11.2026) ────────────────
  // The ways a person leaves the focus somewhere in the element, each followed
  // by a key, as the person's next key would; then every focusable element
  // of the element after a key.
  const keyThenNoRing = async (page, label) => {
    await page.keyboard.press("Shift");
    await settle(page, 150);
    await expectNoRing(page, `${label}, then a key`);
  };
  const openSourceElement = async (page) => {
    await page.locator('[data-feed-grid-item-slug="element-1"]').first().click();
    await page.locator("[data-youtube-source-player] iframe").waitFor();
    await settle(page, 1200);
    const frame = await page.locator("[data-source-video-surface]").boundingBox();
    return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  };
  /** The menu window's backend closes the menu the tab asked for: the
   *  window gives the keyboard back, as on Escape or a press beside it. */
  const closeInMenuWindow = async (page, reason) => {
    await page.waitForFunction(() => window.__focusRingCommands.some((call) => call.command === "menu_panel_open"));
    await page.evaluate((why) => {
      const open = window.__focusRingCommands.filter((call) => call.command === "menu_panel_open").at(-1);
      window.dispatchEvent(new window.FocusEvent("blur"));
      window.__focusRingFire("menu-panel-to-source", { menu: open.args.request.menu, seq: 1, body: { kind: "closed", reason: why, key_returned: true } });
      window.dispatchEvent(new window.FocusEvent("focus"));
    }, reason);
    await settle(page);
  };
  for (const reading of [false, true]) {
    const where = reading ? "the YouTube element in reading" : "the YouTube element in the editor";
    const mock = { sourceBody: SOURCE_BODY, readOnly: reading };
    {
      const page = await fresh("full", mock);
      const inFrame = await openSourceElement(page);
      await keyThenNoRing(page, `${where}: opened by a press`);
      await page.mouse.click(inFrame.x, inFrame.y);
      await settle(page);
      await keyThenNoRing(page, `${where}: the player's frame pressed`);
      await page.getByText("The last paragraph of the article.").click();
      await settle(page);
      await keyThenNoRing(page, `${where}: the text pressed after the player's frame`);
      const text = await page.getByText("A paragraph of the article").boundingBox();
      await page.mouse.move(text.x + 4, text.y + text.height / 2);
      await page.mouse.down();
      await page.mouse.move(text.x + 220, text.y + text.height / 2, { steps: 8 });
      await page.mouse.up();
      await settle(page);
      await keyThenNoRing(page, `${where}: text selected in the article`);
      await page.keyboard.press("Meta+c");
      await settle(page, 150);
      await expectNoRing(page, `${where}: the selected text copied`);
      await page.mouse.click(inFrame.x, inFrame.y);
      await settle(page);
      await page.keyboard.press("Tab");
      await settle(page, 150);
      await expectNoRing(page, `${where}: Tab out of the player's frame`);
      await sweep(page, where);
      await page.close();
    }
    for (const menuWindow of [false, true]) {
      for (const close of ["Escape", "a press beside it"]) {
        const page = await fresh("full", { ...mock, menuWindow });
        const inFrame = await openSourceElement(page);
        // A right click in the frame: the shell sends its point and the
        // player replays it as a right click on itself (YoutubeSourcePlayer).
        await page.mouse.click(inFrame.x, inFrame.y, { button: "right" });
        await page.evaluate((point) => window.__focusRingFire("source-video-context-menu", point), inFrame);
        await settle(page);
        if (menuWindow) await closeInMenuWindow(page, close === "Escape" ? "escape" : "outside");
        else {
          await page.locator("[data-source-video-menu]").waitFor();
          if (close === "Escape") await page.keyboard.press("Escape");
          else await page.mouse.click(inFrame.x, inFrame.y + 300);
          await settle(page);
        }
        await keyThenNoRing(page, `${where}: the source video menu ${menuWindow ? "in the menu window" : "on the page"} closed by ${close}`);
        await page.close();
      }
    }
  }
  {
    const page = await fresh("full", { sourceBody: SOURCE_BODY });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await settle(page, 1200);
    await keyThenNoRing(page, "the YouTube element opened by keys");
    await page.close();
  }

  // A picture's menus: the right click's and the ellipsis's, closed by
  // Escape, by a press beside them, by Copy Media and by Create Element, on
  // the page and in the menu window.
  const openPictureElement = async (page) => {
    await page.locator('[data-feed-grid-item-slug="element-3"]').first().click();
    await settle(page, 1200);
    const picture = await page.locator("[data-detail-scroll] [data-detail-media-action-frame]").first().boundingBox();
    const at = { x: picture.x + picture.width / 2, y: picture.y + picture.height / 2 };
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await settle(page, 200);
    return at;
  };
  const pageMenuRow = (page, label) => page.locator("[data-radix-menu-content] [role=menuitem]").filter({ hasText: label }).locator("visible=true").first();
  for (const close of ["Escape", "a press beside it"]) {
    for (const opener of ["right click", "ellipsis"]) {
      const page = await fresh();
      const at = await openPictureElement(page);
      if (opener === "right click") await page.mouse.click(at.x, at.y, { button: "right" });
      else await page.locator("[aria-label='Media actions']").locator("visible=true").first().click();
      await pageMenuRow(page, "Copy Media").waitFor();
      if (close === "Escape") await page.keyboard.press("Escape");
      else await page.mouse.click(40, 700);
      await settle(page);
      await keyThenNoRing(page, `the picture's ${opener} menu closed by ${close}`);
      await page.close();
    }
    const page = await fresh("full", { menuWindow: true });
    const at = await openPictureElement(page);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await closeInMenuWindow(page, close === "Escape" ? "escape" : "outside");
    await keyThenNoRing(page, `the picture's right click menu in the menu window closed by ${close}`);
    await page.close();
  }
  for (const opener of ["right click", "ellipsis"]) {
    {
      const page = await fresh();
      const at = await openPictureElement(page);
      if (opener === "right click") await page.mouse.click(at.x, at.y, { button: "right" });
      else await page.locator("[aria-label='Media actions']").locator("visible=true").first().click();
      await pageMenuRow(page, "Copy Media").click();
      await settle(page, 600);
      if (await page.locator("[data-radix-menu-content][data-state=open]").count()) failures.push(`the picture's ${opener} menu stays open after Copy Media`);
      await keyThenNoRing(page, `the picture's ${opener} menu closed by Copy Media`);
      await page.close();
    }
    {
      const page = await fresh();
      const at = await openPictureElement(page);
      if (opener === "right click") await page.mouse.click(at.x, at.y, { button: "right" });
      else await page.locator("[aria-label='Media actions']").locator("visible=true").first().click();
      await pageMenuRow(page, "Create Element").hover();
      await page.locator("input[placeholder='Search collections...']").locator("visible=true").first().waitFor();
      await pageMenuRow(page, "Everything").click();
      await settle(page, 700);
      if (await page.locator("[data-radix-menu-content][data-state=open]").count()) failures.push(`the picture's ${opener} menu stays open after Create Element`);
      await keyThenNoRing(page, `the picture's ${opener} menu closed by Create Element`);
      await page.close();
    }
  }

  // The bottom bar under the open element's panel, in both views
  // (SPEC_KEYBOARD.md, СК9, СК10): on the root the way into the panel, ↓ under
  // the text or → beside it, beside the element's Command and Close; on the
  // panel's button its Navigate, the button's own ↵, the way down to the
  // lists and Back; on a row the row's Navigate, Open, Command and Back,
  // instead of the element's; the entries press what the keys do.
  for (const view of ["full", "peek"]) {
    const page = await fresh(view);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await settle(page, 1200);
    await page.locator("[data-panel-row-key] > button").first().waitFor();
    const bar = () => page.evaluate(() => [...document.querySelectorAll("[data-bottom-action-bar] [data-bar-entry]")]
      .filter((node) => node.style.display !== "none")
      .map((node) => [node.dataset.barEntry, node.textContent.trim()]));
    const where = () => page.evaluate(() => {
      const active = document.activeElement;
      if (active?.matches("[data-panel-row-key] > button")) return "row";
      if (active?.matches("[data-detail-action-row] button")) return `button ${active.textContent.trim()}`;
      return active === document.querySelector("[data-detail-root] [data-detail-scroll]") ? "root" : active?.tagName ?? "none";
    });
    const has = (entries, id, text) => entries.some(([entry, label]) => entry === id && label === text);
    const lacks = (entries, ...ids) => ids.every((id) => !entries.some(([entry]) => entry === id));
    await page.evaluate(() => document.querySelector("[data-detail-root] [data-detail-scroll]").focus({ preventScroll: true }));
    await settle(page, 150);
    const onRoot = await bar();
    const beside = onRoot.some(([entry]) => entry === "element-to-related-beside");
    const crossing = beside ? ["element-to-related-beside", "→Panel"] : ["element-to-related-below", "↓Panel"];
    if (has(onRoot, ...crossing) && has(onRoot, "close-element", "escClose") && lacks(onRoot, "related-open", "related-back")) {
      console.log(`PASS: ${view}: on the element's root the bar shows ${crossing[1]} beside Command and Close`);
    } else failures.push(`${view}: the bar on the element's root: ${JSON.stringify(onRoot)}`);
    await page.keyboard.press(beside ? "ArrowRight" : "ArrowDown");
    await settle(page, 200);
    const onButton = await bar();
    const buttonEntries = [["related-buttons-navigate", "←→Navigate"], ["related-open", "↵Connect"], ["related-to-list", "↓Related"], ["related-back", "escBack"]];
    if ((await where()) === "button Connect" && buttonEntries.every(([id, text]) => has(onButton, id, text)) && lacks(onButton, "element-menu", "close-element", crossing[0], "related-navigate")) {
      console.log(`PASS: ${view}: on the panel's button the bar shows Navigate, the button's ↵, the way down to the lists and Back`);
    } else failures.push(`${view}: the bar on the panel's button: ${await where()}, ${JSON.stringify(onButton)}`);
    await page.locator('[data-bar-entry="related-to-list"]').click();
    await settle(page, 200);
    const onRow = await bar();
    const rowEntries = [["related-navigate", "↑↓Navigate"], ["related-open", "↵Open"], ["related-menu", "⌘KCommand"], ["related-back", "escBack"]];
    if ((await where()) === "row" && rowEntries.every(([id, text]) => has(onRow, id, text)) && lacks(onRow, "element-menu", "close-element", crossing[0])) {
      console.log(`PASS: ${view}: on a row the bar shows the row's Navigate, Open, Command and Back, and not the element's Command and Close`);
    } else failures.push(`${view}: the bar on a row: ${await where()}, ${JSON.stringify(onRow)}`);
    await page.locator('[data-bar-entry="related-back"]').click();
    await settle(page, 200);
    const back = await where();
    await page.locator(`[data-bar-entry="${crossing[0]}"]`).click();
    await settle(page, 200);
    const entered = await where();
    if (back === "root" && entered === "button Connect") console.log(`PASS: ${view}: the bar's Back and ${crossing[1]} do what esc and ${crossing[1].slice(0, 1)} do`);
    else failures.push(`${view}: the bar's entries pressed: Back ${back}, ${crossing[1]} ${entered}`);
    // ↵ on the bar presses the button in focus: Connect opens its menu.
    await page.locator('[data-bar-entry="related-open"]').click();
    await settle(page, 300);
    const picker = await page.evaluate(() => document.querySelectorAll('[role="menu"]').length);
    await page.keyboard.press("Escape");
    await settle(page, 300);
    if (picker === 1 && (await where()) === "button Connect") console.log(`PASS: ${view}: the bar's ↵Connect opens Connect's menu, and its closing gives the focus back to Connect`);
    else failures.push(`${view}: the bar's ↵Connect: menus ${picker}, then ${await where()}`);
    await page.close();
  }

  // A ring the audit does not know of is named in Mine's log, in WebKit
  // (src/lib/focusRingLog.ts): an element with no focus look of its own,
  // put on the page for the check, focused after a key.
  {
    const page = await fresh();
    await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.tabIndex = 0;
      probe.setAttribute("data-focus-ring-probe", "");
      probe.textContent = "probe";
      document.body.append(probe);
    });
    await page.keyboard.press("Shift");
    await page.evaluate(() => document.querySelector("[data-focus-ring-probe]").focus());
    await settle(page, 150);
    const lines = await page.evaluate(() => window.__focusRingCommands
      .filter((call) => call.command === "plugin:log|log" && call.args.message.startsWith("Browser focus ring"))
      .map((call) => call.args.message));
    if (lines.length === 1 && lines[0].includes("span[tabindex=0][data-focus-ring-probe]") && !lines[0].includes("probe\"")) console.log(`PASS: the log names an element that shows the browser's ring: ${lines[0]}`);
    else failures.push(`the browser's ring is not named in the log: ${JSON.stringify(lines)}`);
    await page.close();
  }

  assert.deepEqual(failures, []);
  console.log("PASS: no browser focus ring in the main window");
} finally {
  await browser?.close();
  await vite.close();
}
