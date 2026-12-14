// The frame cost run of the debug copy, checked without the copy
// (SPEC_GLASS_ROW.md, СР19): the app's tab page under a Vite dev server of
// its own, with the frame cost plugin on and the backend stand-in
// (app-backend-stand-in.mjs), in headless WebKit. The check starts the run
// as `bun run frame-cost:run` does, through the dev server, and holds that
// the run goes through every action in both looks and gives everything
// back: the look, the feed's scroll, no element and no menu open. The
// numbers of a headless page say nothing of the glass and are not read.
//
//   node scripts/frame-cost-run-audit.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import { createServer } from "vite";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { COLD_START_MS } from "./audit-vite.mjs";
import { frameCostPlugin, RUN_HEADER, RUN_PATH } from "./frame-cost-dev-server.mjs";
import { ACTION_NAMES } from "./frame-cost-report.mjs";
import { lines } from "./frame-cost-run.mjs";

const CHECK_STARTED_AT = Date.now();

const HOST = "127.0.0.1";
const root = fileURLToPath(new URL("..", import.meta.url));
/** Where the feed stands before the run: off its top, so a scroll not given
 *  back shows. */
const FEED_TOP = 60;

/** Every note long enough to scroll in the window and on the full page. */
const longNote = (title) => [`# ${title}`, ...Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\nA paragraph of the note, long enough to wrap over the reading column: part ${i + 1}.`)].join("\n\n");
const elements = () => spaceElements({ count: 80 }).map((element) => (
  element.element_kind === "article" ? { ...element, body: longNote(element.title), preview_text: "A long note" } : element
));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, HOST, () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no free port"))));
    });
  });
}

const cacheDir = mkdtempSync(join(tmpdir(), "mine-frame-cost-run-"));
const port = await freePort();
// The dev server as `cargo tauri dev` runs it, with its hot channel: the
// probe and the run speak to the plugin through it.
const vite = await createServer({
  root,
  cacheDir,
  plugins: [frameCostPlugin({
      enabled: true,
      // No app here: the check's own process stands for the copy, launched
      // as the check started, so the run waits only for the page to load.
      findCopy: () => ({ pid: process.pid, at: CHECK_STARTED_AT }),
    })],
  // Every module of the app is crawled for its dependencies before the
  // page loads: a dependency found only when the run first opens a view
  // would make the dev server reload the page in the middle of the run.
  optimizeDeps: { entries: ["index.html", "src/**/*.{ts,tsx}", "!src/**/*.test.{ts,tsx}", "!src/test/**"] },
  clearScreen: false,
  logLevel: "warn",
  server: { host: HOST, port, strictPort: true, open: false },
});
await vite.listen();
const origin = `http://${HOST}:${port}`;
let browser;
try {
  browser = await webkit.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const consoleLines = [];
  page.on("console", (message) => {
    if (!message.text().includes("Content Security Policy")) consoleLines.push(`${new Date().toISOString()} ${message.text()}`);
  });
  await page.addInitScript(installBackend, {
    elements: elements(),
    storage: { "mine.detail.elementView": "peek" },
    // The backend's hold of the activity answers as the copy's does when
    // the system made it active and gave the activity back.
    answers: { frame_cost_focus: { active: true, held: true, given_back: true } },
  });
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded", timeout: COLD_START_MS });
  await page.waitForSelector("[data-feed-grid-item-slug] [data-element-slug]", { timeout: COLD_START_MS });
  await painted(page, 4);
  // A fresh dev server finds the modules of the open element only when one
  // opens, and reloads the page for them: an element is opened once before
  // the run, and the page loaded again with them in hand.
  await page.locator('[data-element-slug="element-1"]').first().click();
  await page.waitForSelector("[data-detail-scroll] .cm-content", { timeout: COLD_START_MS });
  await page.waitForTimeout(3000);
  await page.reload({ waitUntil: "domcontentloaded", timeout: COLD_START_MS });
  await page.waitForSelector("[data-feed-grid-item-slug] [data-element-slug]", { timeout: COLD_START_MS });
  await painted(page, 4);
  // The probe's greeting and the plugin's answer travel over the hot
  // channel after the page loads.
  await page.waitForTimeout(2000);
  await page.evaluate((top) => document.querySelector("[data-grid-scroll]")?.scrollTo({ top, behavior: "instant" }), FEED_TOP);
  await painted(page, 2);
  const before = await page.evaluate(() => ({
    material: document.documentElement.getAttribute("data-top-row-material"),
    stored: localStorage.getItem("mine.topRowMaterial"),
    feedTop: document.querySelector("[data-grid-scroll]")?.scrollTop ?? null,
    sidebarTop: document.querySelector("[data-sidebar-scroll]")?.scrollTop ?? null,
  }));

  // The menu window's page: the run waits for it to greet when menus go
  // to the menu window, as in the copy.
  const menuPage = await browser.newPage({ viewport: { width: 400, height: 600 } });
  await menuPage.addInitScript(installBackend, { elements: [], label: "menu-panel" });
  await menuPage.goto(`${origin}/menu-panel.html`, { waitUntil: "domcontentloaded", timeout: COLD_START_MS });

  page.on("framenavigated", (navigated) => consoleLines.push(`${new Date().toISOString()} navigated ${navigated.url()}`));
  page.on("crash", () => consoleLines.push(`${new Date().toISOString()} crash`));
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });
  const response = await fetch(`${origin}${RUN_PATH}`, { method: "POST", headers: { [RUN_HEADER]: "run" } });
  assert.equal(response.status, 200, "the dev server takes the run");
  const records = [];
  const progress = [];
  let done = null;
  let refused = null;
  for await (const line of lines(response.body)) {
    if (line.type === "refused") refused = line.reasons;
    if (line.type === "progress") progress.push(line.line);
    if (line.type === "record") records.push(line.record);
    if (line.type === "done") done = line;
  }
  assert.equal(refused, null, `the run starts: ${refused?.join("; ")}`);
  assert.ok(done, "the run ends with its summary");
  assert.equal(done.error, null, `the run goes to its end: ${done.error}; the page loaded ${loads} times during it\n${progress.join("\n")}\n${consoleLines.join("\n")}\n${errors.join("\n")}`);
  assert.deepEqual(done.restored, [], "the run gives everything back");
  assert.equal(done.ok, true, "the run is complete");

  const counts = {};
  for (const record of records) {
    const key = `${record.action}/${record.look}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const excludedActions = new Set(done.excluded.map((item) => item.action));
  for (const action of Object.keys(ACTION_NAMES)) {
    if (excludedActions.has(action)) continue;
    for (const look of ["glass", "solid"]) {
      assert.ok((counts[`${action}/${look}`] ?? 0) >= 5, `${action} in ${look}: ${counts[`${action}/${look}`] ?? 0} records`);
    }
  }
  for (const record of records) {
    for (const key of ["theme", "motion", "width", "height", "scale"]) assert.ok(record[key] !== undefined, `a record carries ${key}`);
  }

  const after = await page.evaluate(() => ({
    material: document.documentElement.getAttribute("data-top-row-material"),
    stored: localStorage.getItem("mine.topRowMaterial"),
    feedTop: document.querySelector("[data-grid-scroll]")?.scrollTop ?? null,
    sidebarTop: document.querySelector("[data-sidebar-scroll]")?.scrollTop ?? null,
    open: document.querySelector("[data-element-peek-stance]") !== null || document.querySelector("[data-detail-scroll]") !== null,
    menus: document.querySelectorAll("[data-floating-menu]").length,
  }));
  assert.deepEqual(
    { material: after.material, stored: after.stored, feedTop: after.feedTop, sidebarTop: after.sidebarTop },
    before,
    "the look and the scroll are as before",
  );
  assert.equal(after.open, false, "no element is open");
  // The run took the activity first and gave it back last; the page with
  // no menu window opened the menu on the page and said why.
  const focusAsked = await page.evaluate(() => window.__auditCommands.filter((call) => call.command === "frame_cost_focus").map((call) => call.args.request));
  assert.equal(focusAsked[0], "take", `the run takes the activity first: ${focusAsked}`);
  assert.equal(focusAsked.at(-1), "give_back", `the run gives the activity back last: ${focusAsked}`);
  assert.match(done.focusNote, /Фокус возвращён/);
  assert.ok(done.excluded.some((item) => item.action === "menu-open" && /окно меню отказало/.test(item.reason)), "the menu window's opening is left out with its reason");
  assert.equal(after.menus, 0, "no menu is open");
  assert.deepEqual(errors, [], "the page threw nothing");

  console.log(`frame-cost run: ${done.seconds} s, ${records.length} records, excluded: ${done.excluded.map((item) => `${item.action} (${item.reason})`).join("; ") || "none"}`);
  console.log(Object.entries(counts).map(([key, n]) => `${key}=${n}`).join(" "));
} finally {
  await browser?.close();
  await vite.close();
  rmSync(cacheDir, { recursive: true, force: true });
}
