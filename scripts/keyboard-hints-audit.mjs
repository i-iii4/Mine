// The bottom bar shows a command exactly while its key acts (SPEC_KEYBOARD.md,
// «Доступность команд»; AUDIT_KEYBOARD.md). In headless WebKit, the engine of
// Mine's window, the full App on a Tauri mock is driven by real presses of the
// pointer and the keyboard through the transitions where an entry outlived its
// state or stood where its key did nothing: the open element closed by its ×,
// by Escape and by a step of history (⌘[ ⌘]), with the keyboard on a row of
// its panel before the close, the element's window closed by its ×, Grid ↔
// Graph, the caret in the note's text and at its very end, Escape from the
// middle of the text and the keys the bar names after it, the element under
// the keyboard's focus scrolled off screen, and the search window over the feed.
// In every state it reads the entries the bar shows and compares them with the
// keys that act there. Starts and stops its own Vite.
import { webkit } from "playwright";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";

const NOTE_BODY = ["# Note heading", "", "A paragraph of the note with words in it.", "", "Last line."].join("\n");

function tauriMock({ noteBody }) {
  const makeElement = (i) => {
    const kind = i % 3 === 1 ? "note" : i % 3 === 2 ? "link" : "image";
    return {
      id: i, slug: `element-${i}`,
      element_kind: kind === "note" ? "article" : kind === "image" ? "media" : "link",
      title: `Element ${i}`, display_title: `Element ${i}`, fallback_label: `Element ${i}`,
      content_heading: null, description: null,
      url: kind === "link" ? `https://example.com/${i}` : null,
      media_file: kind === "image" ? `Media/picture-${i}.svg` : null,
      thumbnail: null, saved_at: "2026-10-18T14:23:24Z", source: null,
      width: kind === "image" ? 800 : null, height: kind === "image" ? 600 : null,
      author: kind === "link" ? "Author" : null, preview_text: `Some text of element ${i}`,
      first_image: null, media_urls: null, media_dimensions: null, preview_manifest: null,
      feed_playback: null, thumb_format: null, thumb_mtime: 0, related_notes: [], origin: null,
      index_warning: null, tags: ["Inbox"], collections: ["Inbox"],
      body: kind === "note" ? noteBody : "", body_hash: `h${i}`,
    };
  };
  const elements = Array.from({ length: 60 }, (_, i) => makeElement(i + 1));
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
      channels: [],
      total_elements: elements.length,
      memberships: elements.map((b) => ({ element_id: b.id, tag: "Inbox" })),
    },
    list_pending_thumb_upgrades: [],
    search_grid_elements: { generation: 1, search_generation: 1, elements, has_more: false, next_cursor: null, cursor_reset: false },
    begin_note_edit: find,
    note_body_state: (args) => { const b = find(args); return { body_hash: b.body_hash, body: b.body }; },
    get_element: find,
    end_note_edit: null,
    list_element_associations: (args) => ({
      generation: 1, slug: args?.slug,
      groups: [{ kind: "site", label: "example.com", elements: elements.slice(1, 4) }],
    }),
  };
  try { localStorage.setItem("mine.menus", "web"); } catch { /* menus on the page */ }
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

/** Entries of the open element and its panel: none may stand once it is closed. */
const ELEMENT_ENTRIES = [
  "close-element",
  "element-to-related-below",
  "element-to-related-beside",
  "related-buttons-navigate",
  "related-navigate",
  "related-open",
  "related-to-list",
  "related-menu",
  "related-back",
];
const FEED_ENTRIES = ["navigate", "open-focused", "element-menu", "clear-selection"];
const PANEL_WAY = ["element-to-related-below", "element-to-related-beside"];

const failures = [];
function expectNone(label, shown, ids) {
  const wrong = shown.filter((id) => ids.includes(id));
  if (wrong.length > 0) failures.push(`${label}: the bar shows ${wrong.join(", ")} (all: ${shown.join(", ")})`);
}
function expectAll(label, shown, ids) {
  const missing = ids.filter((id) => !shown.includes(id));
  if (missing.length > 0) failures.push(`${label}: the bar lacks ${missing.join(", ")} (all: ${shown.join(", ")})`);
}
function expectSome(label, shown, ids) {
  if (!ids.some((id) => shown.includes(id))) failures.push(`${label}: the bar shows none of ${ids.join(", ")} (all: ${shown.join(", ")})`);
}

const vite = await startAuditVite();
let browser;
try {
  browser = await webkit.launch({ headless: true });
  const fresh = async (view) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, colorScheme: "dark" });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(COLD_START_MS);
    page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
    await page.addInitScript(tauriMock, { noteBody: NOTE_BODY });
    await page.addInitScript((v) => {
      try { localStorage.setItem("mine.detail.elementView", v); } catch { /* default */ }
    }, view);
    await page.goto(vite.origin);
    await page.getByText("Find elements").waitFor({ timeout: COLD_START_MS });
    await page.waitForTimeout(600);
    return page;
  };
  const settle = (page, ms = 400) => page.waitForTimeout(ms);
  const bar = (page) => page.evaluate(() => [...document.querySelectorAll("[data-bottom-action-bar] [data-bar-entry]")]
    .filter((node) => node.style.display !== "none")
    .map((node) => node.dataset.barEntry));
  const detailCount = (page) => page.evaluate(() => document.querySelectorAll("[data-detail-root]").length);
  /** The first element of the feed opened by its keys, the keyboard then on its root. */
  const openByKeys = async (page) => {
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await settle(page, 1200);
    await page.locator("[data-panel-row-key] > button").first().waitFor();
    await page.evaluate(() => document.querySelector("[data-detail-root] [data-detail-scroll]").focus({ preventScroll: true }));
    await settle(page, 200);
  };
  const closeByPointer = async (page) => {
    await page.locator('[aria-label="Close"]:visible').first().click();
  };

  // The full page closed by its ×, then Tab to the graph (AUDIT_KEYBOARD.md, A).
  {
    const page = await fresh("full");
    await openByKeys(page);
    const onRoot = await bar(page);
    expectAll("full page, keyboard on its root", onRoot, ["close-element", "element-menu"]);
    expectSome("full page, keyboard on its root", onRoot, PANEL_WAY);
    await closeByPointer(page);
    await settle(page, 1200);
    if (await detailCount(page) !== 0) failures.push("closed by its ×: the element is still on the page");
    expectNone("closed by its ×", await bar(page), ELEMENT_ENTRIES);
    await page.mouse.move(5, 300);
    await page.keyboard.press("Tab");
    await settle(page, 1200);
    const graph = await bar(page);
    expectNone("graph after the element closed by its ×", graph, [...ELEMENT_ENTRIES, ...FEED_ENTRIES]);
    await page.close();
  }

  // The full page closed by Escape from its root (B).
  {
    const page = await fresh("full");
    await openByKeys(page);
    await page.keyboard.press("Escape");
    await settle(page, 1200);
    expectNone("closed by Escape", await bar(page), ELEMENT_ENTRIES);
    await page.close();
  }

  // The keyboard on a row of the panel, the element closed by its ×, then the
  // feed's arrows (D).
  {
    const page = await fresh("full");
    await openByKeys(page);
    const beside = (await bar(page)).includes("element-to-related-beside");
    await page.keyboard.press(beside ? "ArrowRight" : "ArrowDown");
    await settle(page, 200);
    await page.keyboard.press("ArrowDown");
    await settle(page, 200);
    const onRow = await bar(page);
    expectAll("keyboard on a row of the panel", onRow, ["related-navigate", "related-open", "related-menu", "related-back"]);
    expectNone("keyboard on a row of the panel", onRow, ["close-element", "element-menu"]);
    await closeByPointer(page);
    await settle(page, 1200);
    await page.keyboard.press("ArrowRight");
    await settle(page, 600);
    const feed = await bar(page);
    expectNone("feed after closing from a row", feed, ELEMENT_ENTRIES);
    expectAll("feed after closing from a row", feed, ["navigate", "open-focused", "element-menu"]);
    await page.close();
  }

  // The graph with nothing opened before: the arrows walk nothing there (E).
  {
    const page = await fresh("full");
    expectAll("feed", await bar(page), ["navigate"]);
    await page.mouse.move(5, 300);
    await page.keyboard.press("Tab");
    await settle(page, 1200);
    expectNone("graph", await bar(page), FEED_ENTRIES);
    await page.keyboard.press("Tab");
    await settle(page, 1200);
    expectAll("feed again", await bar(page), ["navigate"]);
    await page.close();
  }

  // A step of history closes the element: ⌘[ back to Everything, ⌘] forward.
  {
    const page = await fresh("full");
    await page.mouse.move(5, 300);
    await page.keyboard.press("Meta+Alt+ArrowDown");
    await settle(page, 1200);
    await openByKeys(page);
    await page.keyboard.press("Meta+BracketLeft");
    await settle(page, 1200);
    if (await detailCount(page) !== 0) failures.push("⌘[: the element is still on the page");
    expectNone("after ⌘[", await bar(page), ELEMENT_ENTRIES);
    await page.keyboard.press("Meta+BracketRight");
    await settle(page, 1200);
    expectNone("after ⌘]", await bar(page), ELEMENT_ENTRIES);
    await page.close();
  }

  // The caret in the note's text: ⌘K and the first Escape are the text's, ↓ moves
  // the caret; only at the very end does ↓ cross into the panel.
  {
    const page = await fresh("full");
    await openByKeys(page);
    await page.locator(".cm-content").getByText("A paragraph of the note").click({ position: { x: 20, y: 4 } });
    await settle(page, 300);
    const midText = await bar(page);
    expectNone("caret in the middle of the text", midText, ["element-menu", "close-element", ...PANEL_WAY]);
    await page.keyboard.press("Meta+ArrowDown");
    await settle(page, 300);
    const atEnd = await bar(page);
    expectSome("caret at the very end of the text", atEnd, PANEL_WAY);
    expectNone("caret at the very end of the text", atEnd, ["element-menu", "close-element"]);
    await page.keyboard.press("Escape");
    await settle(page, 300);
    expectAll("Escape left the text for the root", await bar(page), ["close-element", "element-menu"]);
    await page.close();
  }

  // Escape from the middle of the text: the bar turns to the root's entries, and
  // the keys they name act there. A caret left in the text kept the arrows and
  // the typing in the note while the bar showed the root (SPEC_EDITING.md, Л16;
  // SPEC_KEYBOARD.md, СК4, М9).
  {
    const page = await fresh("full");
    await openByKeys(page);
    await page.locator(".cm-content").getByText("A paragraph of the note").click({ position: { x: 20, y: 4 } });
    await settle(page, 300);
    const where = () => page.evaluate(() => {
      const active = document.activeElement;
      const content = document.querySelector(".cm-content");
      const anchor = document.getSelection()?.anchorNode ?? null;
      return {
        focus: active?.hasAttribute("data-detail-scroll") ? "root" : active === content ? "text" : active?.tagName ?? "none",
        caretInText: anchor !== null && content.contains(anchor),
        text: content.textContent,
      };
    });
    const inText = await where();
    await page.keyboard.press("Escape");
    await settle(page, 300);
    const onRoot = ["close-element", "element-menu"];
    expectAll("Escape from the middle of the text", await bar(page), onRoot);
    const escaped = await where();
    if (escaped.focus !== "root" || escaped.caretInText) failures.push(`Escape from the middle of the text: the bar shows the root, the keyboard is not there (${JSON.stringify(escaped)})`);
    await page.keyboard.type("x");
    await settle(page, 300);
    const typed = await where();
    if (typed.focus !== "root" || typed.text !== inText.text) failures.push(`a letter after Escape from the text: typed into the note or the focus left the root (${JSON.stringify(typed)})`);
    await page.keyboard.press("ArrowUp");
    await settle(page, 300);
    const arrowed = await where();
    if (arrowed.focus !== "root") failures.push(`↑ after Escape from the text: the focus left the root (${JSON.stringify(arrowed)})`);
    expectAll("↑ after Escape from the text", await bar(page), onRoot);
    await page.keyboard.press("ArrowLeft");
    await settle(page, 300);
    expectAll("← after Escape from the text", await bar(page), ["sidebar-navigate", "sidebar-unfocus"]);
    expectNone("← after Escape from the text", await bar(page), onRoot);
    await page.close();
  }

  // The element under the keyboard's focus scrolled off screen by the wheel: ⌘K
  // opens nothing there (4.5).
  {
    const page = await fresh("full");
    await page.mouse.move(600, 400);
    await page.keyboard.press("ArrowRight");
    await settle(page, 400);
    expectAll("an element under the keyboard's focus", await bar(page), ["element-menu", "open-focused"]);
    await page.mouse.wheel(0, 4000);
    await settle(page, 800);
    const scrolled = await bar(page);
    expectNone("the focused element scrolled off screen", scrolled, ["element-menu"]);
    await page.keyboard.press("Meta+K");
    await settle(page, 400);
    const menus = await page.evaluate(() => document.querySelectorAll("[role='menu']").length);
    if (menus !== 0) failures.push(`⌘K with the focused element off screen opened ${menus} menu(s)`);
    await page.close();
  }

  // The element's window closed by its ×: its entries leave as it starts to go.
  {
    const page = await fresh("peek");
    await openByKeys(page);
    expectSome("element's window, keyboard on its root", await bar(page), PANEL_WAY);
    await closeByPointer(page);
    await settle(page, 60);
    expectNone("element's window leaving", await bar(page), ELEMENT_ENTRIES);
    await settle(page, 1200);
    expectNone("element's window gone", await bar(page), ELEMENT_ENTRIES);
    await page.close();
  }

  // The search window over the feed holds every key but the page's own.
  {
    const page = await fresh("full");
    await page.mouse.move(5, 300);
    await page.keyboard.press("ArrowRight");
    await settle(page, 300);
    await page.keyboard.press("Meta+F");
    await settle(page, 800);
    const shown = await bar(page);
    expectNone("search window open", shown, [...FEED_ENTRIES, ...ELEMENT_ENTRIES, "new-collection", "switch-collection"]);
    await page.close();
  }
} finally {
  await browser?.close();
  await vite.close();
}

if (failures.length > 0) {
  console.error(`keyboard-hints audit: ${failures.length} failure(s)`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log("keyboard-hints audit: every entry of the bottom bar stood exactly while its key acted");
