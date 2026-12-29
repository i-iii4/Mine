// Real packaged classic worker + CSP + WASM + IndexedDB persistence. OPFS lives
// only in a disposable profile: this does not test OS folders/permissions or Dia.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { extensionBuildVersion, stampExtensionBuild } from './clipper-extension-payload.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const argumentsList = process.argv.slice(2);
assert.ok(argumentsList.length === 0 || (argumentsList.length === 2 && argumentsList[0] === '--extension'
  && isAbsolute(argumentsList[1])), 'Usage: node scripts/clipper-worker-smoke.mjs [--extension /absolute/path]');
const extension = argumentsList.length ? argumentsList[1] : join(root, 'build/clipper-extension');
const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
const fixtures = JSON.parse(readFileSync(join(root, 'mine-core/tests/save-fixtures.json'), 'utf8'));
const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64'))
  .digest('hex').slice(0, 32).replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
assert.ok(manifest.content_security_policy.extension_pages.includes("'wasm-unsafe-eval'"));
assert.equal(manifest.background.type, undefined, 'the shipped worker must retain classic importScripts semantics');
// Each build names its own worker wrapper (SPEC_CLIPPER.md, К4).
const workerUrl = `chrome-extension://${extensionId}/${manifest.background.service_worker}`;

const temporaryProfile = mkdtempSync(join(tmpdir(), 'mine-clipper-worker-smoke-'));
const evidenceDirectory = join(root, 'output/playwright');
mkdirSync(evidenceDirectory, { recursive: true });
const reportPath = join(evidenceDirectory, `clipper-worker-${process.pid}-${Date.now()}.json`);
const report = { ok: false, extension, extensionId,
  runtimeIdentity: JSON.parse(readFileSync(join(extension, 'dist/runtime-identity.json'), 'utf8')),
  backgroundSha256: createHash('sha256').update(readFileSync(join(extension, 'background.js'))).digest('hex') };
let context;
async function launch() {
  // Full bundled Chromium supports extension workers with the new headless
  // mode; the separate headless-shell binary does not provide this boundary.
  context = await chromium.launchPersistentContext(temporaryProfile, {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0]
    ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
  assert.equal(worker.url(), workerUrl);
  return worker;
}

async function sendBackgroundMessage(page, message) {
  return page.evaluate((payload) => new Promise((resolve) => {
    chrome.runtime.sendMessage({ target: 'background', ...payload }, (response) => {
      resolve({
        response: response ?? null,
        transportError: chrome.runtime.lastError?.message ?? null,
      });
    });
  }), message);
}

async function waitForTargetToClose(devtools, targetId) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { targetInfos } = await devtools.send('Target.getTargets');
    if (!targetInfos.some((target) => target.targetId === targetId)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`CDP target ${targetId} did not close`);
}

async function checkedBackgroundMessage(page, message) {
  const result = await sendBackgroundMessage(page, message);
  assert.equal(result.transportError, null, JSON.stringify(message));
  assert.equal(result.response?.ok, true, JSON.stringify(result.response));
  return result.response;
}

async function restartWorker(page, browser = context) {
  const devtools = await browser.newCDPSession(page);
  try {
    const { targetInfos } = await devtools.send('Target.getTargets');
    const target = targetInfos.find((candidate) => candidate.type === 'service_worker'
      && candidate.url === workerUrl);
    assert.ok(target, 'packaged service-worker target is unavailable');
    assert.equal((await devtools.send('Target.closeTarget', { targetId: target.targetId })).success, true);
    await waitForTargetToClose(devtools, target.targetId);
    const result = await sendBackgroundMessage(page, { action: 'standaloneStatus' });
    assert.equal(result.transportError, null);
    assert.equal(typeof result.response?.configured, 'boolean');
    const restarted = await devtools.send('Target.getTargets');
    assert.ok(restarted.targetInfos.some((candidate) => candidate.type === 'service_worker'
      && candidate.url === workerUrl), 'standaloneStatus did not wake the worker');
    return browser.serviceWorkers().find((candidate) => candidate.url() === workerUrl)
      ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
  } finally { await devtools.detach(); }
}

// Open the clipper the way the product does where the overlay cannot run:
// background opens its window for a source tab, and the window receives that
// tab's launch (SPEC_AUDIT_FIXES.md, Ф6). The post read beforehand travels in
// the launch, like the Instagram button's.
async function openClipperWindow(worker, preloaded) {
  const source = await context.newPage();
  await source.goto('about:blank');
  const opened = context.waitForEvent('page', { timeout: 15_000 });
  try {
    await worker.evaluate(async (post) => {
      const tab = (await chrome.tabs.query({})).filter((candidate) => candidate.url === 'about:blank').at(-1);
      if (!tab) throw new Error('No source tab for the clipper window');
      await openClipperUi(tab, { preloaded: post });
    }, preloaded);
  } catch (error) {
    opened.catch(() => undefined);
    throw error;
  }
  const popup = await opened;
  await popup.waitForURL(/\/dist\/index\.html/, { timeout: 15_000 });
  return { popup, source };
}

async function quietTransportPage() {
  const page = await context.newPage();
  await page.route('**/dist/assets/*', (route) => route.abort());
  await page.goto(`chrome-extension://${extensionId}/dist/index.html`);
  return page;
}
// Two pages of a local site in the same tab, to check the in-page overlay of
// the built extension the way a person meets it (SPEC_CLIPPER.md, «Доработки
// после живого просмотра», Р5 to Р10): the page under it keeps working, a new
// document brings it back with the same clip, Screenshot takes the page shown
// now for the element of the page the clip was opened on, the header moves it,
// the corners resize it, and the window keeps it whole.
const SITE_PAGES = {
  '/a': { title: 'Page A', colour: 'rgb(255, 0, 0)' },
  '/b': { title: 'Page B', colour: 'rgb(0, 0, 255)' },
};

function sitePage(path) {
  const { title, colour } = SITE_PAGES[path];
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>html,body{margin:0;background:${colour};min-height:3000px}#press{position:fixed;left:20px;top:20px}
#field{position:fixed;left:20px;top:80px}#next{position:fixed;left:20px;top:140px;color:#fff}</style></head>
<body><button id="press" type="button">Pressed 0</button><input id="field"><a id="next" href="/b">Next page</a>
<script>let presses=0;document.getElementById('press').addEventListener('click',(event)=>{presses+=1;event.currentTarget.textContent='Pressed '+presses;});</script>
</body></html>`;
}

async function startSite() {
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    if (!SITE_PAGES[path]) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(sitePage(path));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

// ── Page scripts on demand (SPEC_CLIPPER.md, «Скрипты страницы по требованию»,
// 29.11.2026) ──────────────────────────────────────────────────────────────
//
// An ordinary page gets nothing of Mine until the clipper is called on it; the
// call puts the page reader, then the overlay, and a second call puts no
// second reader (СП2). While a tab keeps a clip, a registered probe asks for it
// on each new document (СП3); a document back from the history cache that
// never had Mine gets it when its tab completes (СП4). The reader announces
// itself to the document with an event the page's own world hears, which
// counts its starts.
const READER_STARTED = 'mine-content-script-started';
const READER_TIMING_RUNS = 5;

/// The page reader of the extension's world in the tab at `url`: whether its
/// helpers are there and whether it says it is alive.
function readerIn(worker, url) {
  return worker.evaluate(async (address) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === address);
    if (!tab) throw new Error(`No tab for ${address}`);
    const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({
      helpers: typeof globalThis.__mineClipper, alive: globalThis.__mineContentScript?.alive?.() === true }) });
    return frame.result;
  }, url);
}

/// The scripts the worker has registered for pages now.
function registeredScripts(worker) {
  return worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id));
}

/// Count the reader's starts in `page`, from the page's own world.
function countReaderStarts(page) {
  return page.addInitScript((event) => {
    window.__smokeReaderStarts = 0;
    document.addEventListener(event, () => { window.__smokeReaderStarts += 1; });
  }, READER_STARTED);
}

/// A page of the local site loaded to its end: past `document_idle`, when the
/// manifest's scripts would have run.
async function loadSitePage(page, url) {
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))));
}

const median = (values) => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
const tenths = (value) => Math.round(value * 10) / 10;

/// Open the clipper in the tab at `url` the way the icon does.
function openClipperAt(worker, url) {
  return worker.evaluate(async (address) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === address);
    if (!tab) throw new Error(`No tab for ${address}`);
    return openClipperUi(tab);
  }, url);
}

async function closeOverlay(page) {
  await page.locator('[data-mine-clipper-overlay]').getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.locator('[data-mine-clipper-panel]').waitFor({ state: 'detached', timeout: 5_000 });
}

async function checkPageReaderOnDemand(worker) {
  const { server, origin } = await startSite();
  const page = await context.newPage();
  try {
    await countReaderStarts(page);
    await loadSitePage(page, `${origin}/a`);
    assert.deepEqual(await readerIn(worker, `${origin}/a`), { helpers: 'undefined', alive: false },
      'an ordinary page got the page reader before any call');
    assert.equal(await page.evaluate(() => window.__smokeReaderStarts), 0, 'a script of Mine started on an ordinary page');
    assert.deepEqual(await registeredScripts(worker), [], 'a script is registered for pages while no tab keeps a clip');

    // The first call's price: the reader goes in before the overlay. Each
    // call is in a new tab, as a person meets a page: its own renderer and a
    // world the extension has not used there yet. The opening is timed from
    // the call to the overlay's answer, against the same opening over a
    // reader put just before; the reader's own injection and a check of a
    // reader already there are timed too.
    const timing = { openWithoutReaderMs: [], openOverReaderMs: [], readerMs: [], readerCheckMs: [] };
    for (let run = 0; run < READER_TIMING_RUNS; run += 1) {
      for (const withReader of [false, true]) {
        const url = `${origin}/a?run=${run}-${withReader}`;
        const tab = await context.newPage();
        try {
          await loadSitePage(tab, url);
          const measured = await worker.evaluate(async ({ address, putFirst }) => {
            const [opened] = (await chrome.tabs.query({})).filter((candidate) => candidate.url === address);
            if (!opened) throw new Error(`No tab for ${address}`);
            const result = {};
            if (putFirst) {
              let start = performance.now();
              await ensurePageReader(opened.id);
              result.readerMs = performance.now() - start;
              // The injection of this call is done with: the next call asks
              // the page.
              await new Promise((resolve) => setTimeout(resolve, 0));
              start = performance.now();
              await ensurePageReader(opened.id);
              result.readerCheckMs = performance.now() - start;
            }
            const start = performance.now();
            if ((await openClipperUi(opened)) !== 'overlay') throw new Error('the overlay did not open');
            result.openMs = performance.now() - start;
            return result;
          }, { address: url, putFirst: withReader });
          await tab.locator('[data-mine-clipper-panel]').waitFor({ state: 'visible', timeout: 15_000 });
          if (withReader) {
            timing.readerMs.push(measured.readerMs);
            timing.readerCheckMs.push(measured.readerCheckMs);
            timing.openOverReaderMs.push(measured.openMs);
          } else {
            timing.openWithoutReaderMs.push(measured.openMs);
          }
          await closeOverlay(tab);
        } finally {
          await tab.close();
        }
      }
    }
    report.pageReader = Object.fromEntries(Object.entries(timing)
      .map(([name, values]) => [name, { median: tenths(median(values)), runs: values.map(tenths) }]));
    report.pageReader.firstCallDelayMs = tenths(report.pageReader.openWithoutReaderMs.median - report.pageReader.openOverReaderMs.median);
    console.log(`page reader on demand: ${JSON.stringify(report.pageReader)}`);

    // Calls on one document, with the overlay open and after its close: one
    // reader, one overlay.
    const twice = `${origin}/a?twice`;
    await loadSitePage(page, twice);
    assert.equal(await openClipperAt(worker, twice), 'overlay');
    await page.locator('[data-mine-clipper-panel]').waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await openClipperAt(worker, twice), 'overlay');
    await closeOverlay(page);
    assert.equal(await openClipperAt(worker, twice), 'overlay');
    await page.locator('[data-mine-clipper-panel]').waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await page.evaluate(() => window.__smokeReaderStarts), 1, 'a second call put a second reader');
    assert.equal(await page.locator('[data-mine-clipper-overlay]').count(), 1, 'a second call put a second overlay');
    assert.deepEqual(await readerIn(worker, twice), { helpers: 'object', alive: true });
    await closeOverlay(page);
    await pollUntil(async () => (await registeredScripts(worker)).length === 0 || undefined,
      'the probe stayed registered after the last clip closed');
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// СП4: the clipper opens on page B, reached from page A, which never had Mine;
// Back shows A again, from the history cache where the browser keeps it, and
// the overlay comes back there with the clip of B.
async function checkKeptClipBackFromHistory(worker) {
  const { server, origin } = await startSite();
  const page = await context.newPage();
  try {
    await page.addInitScript(() => {
      window.__smokeShows = [];
      window.addEventListener('pageshow', (event) => window.__smokeShows.push(event.persisted));
    });
    await loadSitePage(page, `${origin}/a?history`);
    await page.locator('#next').click();
    await page.waitForURL(`${origin}/b`);
    await page.waitForLoadState('load');
    assert.equal(await openClipperAt(worker, `${origin}/b`), 'overlay');
    const panel = page.locator('[data-mine-clipper-panel]');
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByRole('tab', { name: 'Link', exact: true }).click();
    await pollUntil(async () => (await registeredScripts(worker)).includes('mine-open-clip-probe') || undefined,
      'the probe was not registered while the tab keeps a clip');

    await page.goBack();
    await page.waitForURL(`${origin}/a?history`);
    await page.getByRole('tab', { name: 'Link', exact: true }).waitFor({ timeout: 15_000 });
    assert.equal(await page.getByRole('tab', { name: 'Link', exact: true }).getAttribute('aria-selected'), 'true');
    assert.ok((await panel.textContent()).includes(`${origin}/b`), 'the clip of B did not come back on A');
    const shows = await page.evaluate(() => window.__smokeShows);
    const notRestored = await page.evaluate(() => JSON.stringify(performance.getEntriesByType('navigation')[0]?.notRestoredReasons ?? null));
    report.keptClipBackFromHistory = { fromHistoryCache: shows.includes(true), notRestored: JSON.parse(notRestored) };
    console.log(`kept clip back on a page from history: ${JSON.stringify(report.keptClipBackFromHistory)}`);

    await closeOverlay(page);
    await pollUntil(async () => (await registeredScripts(worker)).length === 0 || undefined,
      'the probe stayed registered after the clip closed');
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// The browser's quota of captures, two a second: the time a check leaves
// between two frames it asks for.
const CAPTURE_INTERVAL_MS = 1_000;

// Wherever the panel stands, it keeps 16 px from every edge of the window
// (Р10, 11.10.2026).
const OVERLAY_INSET = 16;

async function panelBox(page) {
  const box = await page.locator('[data-mine-clipper-panel]').boundingBox();
  assert.ok(box, 'the overlay panel is not on the page');
  return box;
}

async function dragBy(page, from, dx, dy) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
  await page.mouse.up();
}

async function checkOverlayAcrossPages(worker) {
  const { server, origin } = await startSite();
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loadSitePage(page, `${origin}/a`);
    // Nothing of Mine on the page before the call; the call puts the reader
    // the Save below reads the page with (СП2).
    assert.deepEqual(await readerIn(worker, `${origin}/a`), { helpers: 'undefined', alive: false });
    await worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      if (!tab) throw new Error('No tab for the local page');
      await chrome.tabs.update(tab.id, { active: true });
      await openClipperUi(tab);
    }, `${origin}/a`);
    const panel = page.locator('[data-mine-clipper-panel]');
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByRole('button', { name: 'Connect Worker collection', exact: true }).waitFor({ timeout: 15_000 });

    // Р5: the overlay does not take the keyboard, and the page under it takes
    // clicks, typing, Escape and scrolling.
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-mine-clipper-overlay') ?? false), false);
    assert.equal(await page.evaluate(() => document.elementFromPoint(30, 30)?.id), 'press');
    // A page without a modal window keeps the clipper's layer ordinary
    // (SPEC_CLIPPER.md, «Клиппер поверх модального окна страницы», М2).
    assert.equal(await page.evaluate(() => document.querySelector('[data-mine-clipper-overlay]')
      .shadowRoot.querySelector('dialog[data-mine-top-layer]').matches(':modal')), false);
    await page.mouse.click(40, 30);
    assert.equal(await page.locator('#press').textContent(), 'Pressed 1');
    await page.locator('#field').click();
    await page.keyboard.type('typed on the page');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#field').inputValue(), 'typed on the page');
    await page.mouse.move(300, 600);
    await page.mouse.wheel(0, 400);
    await page.waitForFunction(() => window.scrollY > 0);
    assert.equal(await panel.isVisible(), true, 'the overlay closed under the page');

    // Р10: the header moves it, the corners resize it, both are kept.
    const start = await panelBox(page);
    const header = await page.locator('[data-clipper-drag-handle]').boundingBox();
    await dragBy(page, { x: header.x + header.width - 100, y: header.y + header.height / 2 }, -400, 120);
    const moved = await panelBox(page);
    assert.ok(Math.abs(moved.x - (start.x - 400)) <= 1 && Math.abs(moved.y - (start.y + 120)) <= 1, JSON.stringify({ start, moved }));
    const corner = await page.locator('[data-clipper-resize-handle="bottom-right"]').boundingBox();
    await dragBy(page, { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }, 100, 60);
    const grown = await panelBox(page);
    assert.ok(Math.abs(grown.width - (moved.width + 100)) <= 1 && Math.abs(grown.height - (moved.height + 60)) <= 1, JSON.stringify({ moved, grown }));
    // The top left corner grows it up and left; the bottom right corner stays.
    const topLeft = await page.locator('[data-clipper-resize-handle="top-left"]').boundingBox();
    await dragBy(page, { x: topLeft.x + topLeft.width / 2, y: topLeft.y + topLeft.height / 2 }, -60, -40);
    const sized = await panelBox(page);
    assert.ok(Math.abs(sized.x - (grown.x - 60)) <= 1 && Math.abs(sized.y - (grown.y - 40)) <= 1
      && Math.abs(sized.x + sized.width - (grown.x + grown.width)) <= 1
      && Math.abs(sized.y + sized.height - (grown.y + grown.height)) <= 1, JSON.stringify({ grown, sized }));
    const kept = await worker.evaluate(async () => (await chrome.storage.local.get('mineOverlayBounds')).mineOverlayBounds);
    assert.ok(Math.abs(kept.left - sized.x) <= 1 && Math.abs(kept.top - sized.y) <= 1 && Math.abs(kept.width - sized.width) <= 1, JSON.stringify(kept));
    // The window shrinks: the panel stays whole in it, 16 px in from its
    // edges; it grows back: the panel returns.
    await page.setViewportSize({ width: 640, height: 500 });
    await page.waitForFunction((inset) => {
      const box = document.querySelector('[data-mine-clipper-overlay]')?.shadowRoot?.querySelector('[data-mine-clipper-panel]')?.getBoundingClientRect();
      return box && box.left >= inset - 0.5 && box.top >= inset - 0.5
        && box.right <= window.innerWidth - inset + 0.5 && box.bottom <= window.innerHeight - inset + 0.5;
    }, OVERLAY_INSET);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForFunction((expected) => {
      const box = document.querySelector('[data-mine-clipper-overlay]')?.shadowRoot?.querySelector('[data-mine-clipper-panel]')?.getBoundingClientRect();
      return box && Math.abs(box.left - expected.x) <= 1 && Math.abs(box.top - expected.y) <= 1 && Math.abs(box.width - expected.width) <= 1;
    }, sized);

    // The clip gets a collection and the Link type, then the page changes.
    await page.getByRole('button', { name: 'Connect Worker collection', exact: true }).click();
    await page.getByRole('tab', { name: 'Link', exact: true }).click();
    // The page changes right after the last edit: what is pending reaches
    // background as the document goes.
    await page.locator('#next').click();
    await page.waitForURL(`${origin}/b`);

    // Р7: the new document opens the overlay with the same clip, where it was.
    await page.getByRole('button', { name: 'Save to 1 collection', exact: true }).waitFor({ timeout: 15_000 });
    assert.equal(await page.getByRole('tab', { name: 'Link', exact: true }).getAttribute('aria-selected'), 'true');
    assert.ok((await panel.textContent()).includes(`${origin}/a`), 'the restored clip lost its page');
    const restored = await panelBox(page);
    assert.ok(Math.abs(restored.x - sized.x) <= 1 && Math.abs(restored.y - sized.y) <= 1, JSON.stringify({ sized, restored }));
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-mine-clipper-overlay') ?? false), false);

    // Р9: Screenshot takes page B for the element of page A. The browser
    // takes at most two frames a second (MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND)
    // and refuses the next; a warm browser gets from the opening's frame to
    // here in half a second, faster than a person.
    await page.getByRole('tab', { name: 'Screenshot', exact: true }).click();
    await page.waitForTimeout(CAPTURE_INTERVAL_MS);
    await page.getByRole('button', { name: 'Retake', exact: true }).click();
    // Save waits for the frame being taken (В4.5).
    await page.getByRole('button', { name: 'Save to 1 collection', exact: true }).click();
    await page.locator('[data-clipper-saved]').waitFor({ state: 'visible', timeout: 15_000 });

    const saved = await worker.evaluate(async () => {
      const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
      const elementFolder = await folder.getDirectoryHandle('Elements');
      const media = await folder.getDirectoryHandle('Media');
      const markdown = await (await (await elementFolder.getFileHandle('Page A.md')).getFile()).text();
      const names = [];
      for await (const name of media.keys()) names.push(name);
      const image = names.find((name) => name.startsWith('Page A.'));
      const bitmap = await createImageBitmap(await (await media.getFileHandle(image)).getFile());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const draw = canvas.getContext('2d');
      draw.drawImage(bitmap, 0, 0);
      const [red, green, blue] = draw.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1).data;
      // The Save took the clip away; background may still be writing that.
      let session = await chrome.storage.session.get(null);
      for (let attempt = 0; attempt < 40 && Object.keys(session).some((key) => key.startsWith('mineOpenClip:')); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        session = await chrome.storage.session.get(null);
      }
      return { markdown, colour: { red, green, blue },
        openClips: Object.keys(session).filter((key) => key.startsWith('mineOpenClip:')), tabs: session.mineOpenClipTabs ?? [] };
    });
    assert.ok(saved.markdown.includes(`${origin}/a`), saved.markdown);
    assert.ok(saved.markdown.includes('[[Worker collection]]'), saved.markdown);
    assert.ok(saved.colour.blue > 200 && saved.colour.red < 60, `the screenshot is not of page B: ${JSON.stringify(saved.colour)}`);
    // Ч12: the Save leaves nothing of the clip for the tab.
    assert.deepEqual(saved.openClips, []);
    assert.deepEqual(saved.tabs, []);
  } finally {
    await page.close();
    // The browser keeps its connections open; the site goes with them.
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Р9 for any clip, the types in any order (SPEC_CLIPPER.md, «Доработки после
// живого просмотра», 12.10.2026). A right click on a link offers only Save
// link of Mine; that clip opens as Link, and Screenshot chosen after Content
// stays chosen and takes the page shown for the clip of the link.
async function checkScreenshotForAnyClip(worker) {
  const { server, origin } = await startSite();
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${origin}/a`);
    // The browser takes two captures a second; the previous check's last one
    // must not count against this one.
    await page.waitForTimeout(1_100);
    await worker.evaluate(async ({ url, link }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      if (!tab) throw new Error('No tab for the local page');
      await chrome.tabs.update(tab.id, { active: true });
      await handleContextMenuClick({ menuItemId: 'save-link', linkUrl: link, pageUrl: url }, tab);
    }, { url: `${origin}/a`, link: `${origin}/b` });
    const type = (name) => page.getByRole('tab', { name, exact: true });
    await type('Link').waitFor({ timeout: 15_000 });
    assert.equal(await type('Link').getAttribute('aria-selected'), 'true');

    // Content takes the keyboard to its segment; Screenshot then hides the
    // overlay for the capture and gives the keyboard back.
    await type('Content').click();
    assert.equal(await type('Content').getAttribute('aria-selected'), 'true');
    await type('Screenshot').click();
    const preview = page.locator('[data-clipper-preview] img');
    await preview.waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await type('Screenshot').getAttribute('aria-selected'), 'true', 'Screenshot chosen after Content went back to Content');
    const error = page.locator('[data-clipper-capture-error]');
    assert.equal(await error.count(), 0, `the screenshot of a Save link clip was refused: ${await error.allTextContents()}`);

    // The frame is of page A, the page shown; the clip stays the one of link B.
    const colour = await preview.evaluate(async (image) => {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const draw = canvas.getContext('2d');
      draw.drawImage(image, 0, 0);
      const [red, green, blue] = draw.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
      return { red, green, blue };
    });
    assert.ok(colour.red > 200 && colour.blue < 60, `the screenshot is not of page A: ${JSON.stringify(colour)}`);
    const kept = await worker.evaluate(async () => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const session = await chrome.storage.session.get(null);
        const clip = Object.entries(session).find(([key, value]) => key.startsWith('mineOpenClip:') && value.currentType === 'screenshot')?.[1];
        if (clip?.screenshot) return { linkTarget: clip.linkTarget, url: clip.metadata.url, framed: clip.screenshot.dataUrl.startsWith('data:image/') };
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return null;
    });
    assert.deepEqual(kept, { linkTarget: `${origin}/b`, url: `${origin}/b`, framed: true });

    await page.locator('[data-mine-clipper-overlay]').getByRole('button', { name: 'Close', exact: true }).first().click();
    await page.locator('[data-mine-clipper-panel]').waitFor({ state: 'detached', timeout: 5_000 });
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Crop Area on a page that hides empty elements (SPEC_CLIPPER.md, «Слой
// обрезки и CSS страницы», 19.10.2026): the Shopify product page on the Dawn
// theme hid the crop's layer with its `div:empty { display: none }`, and
// the crop showed nothing. The page is the reduced fixture of the unit test,
// served locally. The crop's layer shows and takes the mouse, the drawn
// rectangle becomes the frame, and the clipper comes back with it.
const DAWN_PRODUCT_PATH = '/products/mondrian-light-shorts-mud';
const CROP_RECTANGLE = { x: 300, y: 300, width: 300, height: 200 };

async function checkCropOnPageHidingEmptyElements(worker) {
  const fixture = readFileSync(join(root, 'extension/lib/shopifyDawnProduct.fixtures.html'));
  const server = createServer((request, response) => {
    if (new URL(request.url, 'http://127.0.0.1').pathname !== DAWN_PRODUCT_PATH) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(fixture);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}${DAWN_PRODUCT_PATH}`;
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(url);
    // The browser takes two captures a second; the previous check's last one
    // must not count against this one.
    await page.waitForTimeout(1_100);
    await worker.evaluate(async (pageUrl) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (!tab) throw new Error('No tab for the product page');
      await chrome.tabs.update(tab.id, { active: true });
      await openClipperUi(tab);
    }, url);
    const overlay = page.locator('[data-mine-clipper-overlay]');
    await page.getByRole('tab', { name: 'Screenshot', exact: true }).click({ timeout: 15_000 });
    const preview = page.locator('[data-clipper-preview] img');
    await preview.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(1_100);

    await overlay.getByRole('button', { name: 'Crop Area', exact: true }).click();
    const centre = { x: CROP_RECTANGLE.x + CROP_RECTANGLE.width / 2, y: CROP_RECTANGLE.y + CROP_RECTANGLE.height / 2 };
    const layer = await page.waitForFunction(({ x, y }) => {
      const host = document.elementFromPoint(x, y);
      // The crop's layer is the host of a closed shadow tree, outside the clipper.
      if (!host || host.hasAttribute('data-mine-clipper-overlay') || !host.matches('body > div:empty')) return null;
      return { display: getComputedStyle(host).display, clipperHidden: document.querySelector('[data-mine-clipper-overlay]')?.style.display === 'none' };
    }, centre, { timeout: 5_000 }).then((handle) => handle.jsonValue(), () => null);
    assert.deepEqual(layer, { display: 'block', clipperHidden: true }, 'the crop layer is not shown over the page');

    await dragBy(page, { x: CROP_RECTANGLE.x, y: CROP_RECTANGLE.y }, CROP_RECTANGLE.width, CROP_RECTANGLE.height);
    await page.waitForFunction(({ width, height }) => {
      const image = document.querySelector('[data-mine-clipper-overlay]')?.shadowRoot?.querySelector('[data-clipper-preview] img');
      return image?.complete && image.naturalWidth === Math.round(width * devicePixelRatio)
        && image.naturalHeight === Math.round(height * devicePixelRatio);
    }, CROP_RECTANGLE, { timeout: 15_000 });
    assert.equal(await page.locator('[data-mine-clipper-panel]').isVisible(), true, 'the clipper did not come back after the crop');
    assert.equal(await page.evaluate(() => document.documentElement.style.overflow), '', 'the crop kept the page from scrolling');

    await overlay.getByRole('button', { name: 'Close', exact: true }).first().click();
    await page.locator('[data-mine-clipper-panel]').waitFor({ state: 'detached', timeout: 5_000 });
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// The clipper over a modal window of the page (SPEC_CLIPPER.md, «Клиппер
// поверх модального окна страницы», 24.11.2026). On lab.mektxt.com the window
// of an icon is a <dialog> opened with showModal(); it lies in the browser's
// top layer, above any z-index, and the clipper opened under it, unseen and
// out of reach. The page here paints every dialog and every backdrop with
// important rules and moves its window with a transform, as that page does.
const MODAL_PAGE_PATH = '/modal';
const MODAL_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Modal page</title>
<style>html,body{margin:0;height:100%;background:rgb(240,240,240)}#open-first{position:fixed;left:20px;top:20px}
dialog{background:rgb(0,160,0)!important;border:0!important;padding:0!important;margin:0!important;transform:translateY(0)!important}
dialog::backdrop{background:rgba(255,0,0,0.5)!important}::backdrop{background:rgba(255,0,0,0.5)!important}
#first{position:fixed;left:40px;top:40px;width:600px;height:500px}
#second{position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;background:rgb(0,0,160)!important}</style></head>
<body><button id="open-first" type="button">Open the window</button>
<dialog id="first"><button id="first-button" type="button">In the window</button></dialog>
<dialog id="second"><button id="second-button" type="button">In the second window</button></dialog>
<script>window.pageLog=[];for(const d of document.querySelectorAll('dialog')){d.addEventListener('cancel',()=>pageLog.push('cancel '+d.id));d.addEventListener('close',()=>pageLog.push('close '+d.id));}
document.getElementById('open-first').addEventListener('click',()=>document.getElementById('first').showModal());
document.getElementById('first-button').addEventListener('click',()=>pageLog.push('press first-button'));
document.addEventListener('keydown',(event)=>pageLog.push('key '+event.key));</script></body></html>`;
// Inside the first window of the page, clear of the clipper in its default place.
const MODAL_CROP = { x: 100, y: 100, width: 300, height: 200 };
// A point under the page's backdrop, outside its window and the clipper.
const BACKDROP_POINT = { x: 20, y: 700 };
// A point of the crop's notice at the top of the window, over the page's
// first window.
const NOTICE_POINT = { x: 560, y: 45 };

async function pixelAt(page, { x, y }) {
  const image = PNG.sync.read(await page.screenshot({ clip: { x, y, width: 1, height: 1 } }));
  return [...image.data.subarray(0, 3)];
}

async function checkClipperOverPageModal(worker) {
  const server = createServer((request, response) => {
    if (new URL(request.url, 'http://127.0.0.1').pathname !== MODAL_PAGE_PATH) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(MODAL_PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}${MODAL_PAGE_PATH}`;
  const page = await context.newPage();
  const overlay = page.locator('[data-mine-clipper-overlay]');
  const panel = page.locator('[data-mine-clipper-panel]');
  const type = (name) => page.getByRole('tab', { name, exact: true });
  const openClipper = async () => {
    await worker.evaluate(async (pageUrl) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (!tab) throw new Error('No tab for the page with a modal window');
      await chrome.tabs.update(tab.id, { active: true });
      await openClipperUi(tab);
    }, url);
    // This page opens as a Screenshot clip: the clipper hides for its first
    // capture and gives the keyboard back after it.
    await page.locator('[data-clipper-preview] img').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector('[data-mine-clipper-overlay]')?.style.display !== 'none');
  };
  const closeClipper = async () => {
    await overlay.getByRole('button', { name: 'Close', exact: true }).first().click();
    await panel.waitFor({ state: 'detached', timeout: 5_000 });
  };
  const layer = () => page.evaluate(() => {
    const dialog = document.querySelector('[data-mine-clipper-overlay]')?.shadowRoot?.querySelector('dialog[data-mine-top-layer]');
    return dialog ? { open: dialog.open, modal: dialog.matches(':modal') } : null;
  });
  // What a person sees and presses at the panel's middle is the clipper.
  const clipperAtPanel = async () => {
    const box = await panelBox(page);
    return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.hasAttribute('data-mine-clipper-overlay') ?? false,
      { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  };
  const keyboardInPanel = () => page.evaluate(() => {
    const host = document.querySelector('[data-mine-clipper-overlay]');
    return document.activeElement === host && host.shadowRoot.activeElement?.closest('[data-mine-clipper-panel]') != null;
  });
  const pageLog = () => page.evaluate(() => [...window.pageLog]);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(url);
    // The browser takes two captures a second; the previous check's last one
    // must not count against this one.
    await page.waitForTimeout(1_100);

    // М2: no modal window on the page, the layer is ordinary and the page
    // under the clipper takes the click.
    await openClipper();
    assert.deepEqual(await layer(), { open: true, modal: false });
    assert.equal(await page.evaluate(() => document.elementFromPoint(30, 30)?.id), 'open-first');
    assert.equal(await keyboardInPanel(), false, 'the clipper took the keyboard over a page without a modal window');

    // М3, М6: the page opens its window, the clipper rises over it and takes
    // the keyboard; a press in it reaches it.
    await page.mouse.click(30, 30);
    await page.waitForFunction(() => document.getElementById('first').open);
    assert.equal(await clipperAtPanel(), true, 'the page\'s window lies over the clipper');
    assert.equal(await keyboardInPanel(), true, 'the keyboard stayed outside the clipper over the page\'s window');
    await type('Content').click();
    assert.equal(await type('Content').getAttribute('aria-selected'), 'true');
    assert.deepEqual(await layer(), { open: true, modal: true });

    // М6: closed, the clipper gives the keyboard back to the page's window.
    await closeClipper();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'first-button');

    // М2, М4: opened over the page's window, the clipper is on top at once
    // and darkens nothing around itself.
    const backdropBefore = await pixelAt(page, BACKDROP_POINT);
    await openClipper();
    assert.equal(await clipperAtPanel(), true, 'the clipper opened under the page\'s window');
    assert.equal(await keyboardInPanel(), true);
    assert.deepEqual(await pixelAt(page, BACKDROP_POINT), backdropBefore, 'the clipper darkened the page around it');
    assert.deepEqual(await layer(), { open: true, modal: true });
    assert.deepEqual(await page.evaluate(() => {
      const dialog = document.querySelector('[data-mine-clipper-overlay]').shadowRoot.querySelector('dialog[data-mine-top-layer]');
      const look = getComputedStyle(dialog);
      return { backdrop: getComputedStyle(dialog, '::backdrop').backgroundColor, border: look.borderTopWidth,
        background: look.backgroundColor, transform: look.transform };
    }), { backdrop: 'rgba(0, 0, 0, 0)', border: '0px', background: 'rgba(0, 0, 0, 0)', transform: 'none' });

    // М5: Escape keeps the clipper open (Р5), the page's window stays, and the
    // page under the clipper does not hear it. Chromium closed both windows
    // on the second Escape when nothing prevented the browser's own close.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    assert.equal(await panel.isVisible(), true, 'Escape closed the clipper over the page\'s window');
    assert.deepEqual(await layer(), { open: true, modal: true });
    assert.equal(await page.evaluate(() => document.getElementById('first').open), true, 'Escape in the clipper closed the page\'s window');
    assert.deepEqual(await pageLog(), [], 'the page under the clipper heard its Escape');
    // The keyboard on the body, outside the clipper: Escape still closes
    // neither, and stays the page's.
    await page.evaluate(() => document.querySelector('[data-mine-clipper-overlay]').shadowRoot.activeElement?.blur());
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    assert.equal(await panel.isVisible(), true, 'Escape on the page closed the clipper over the page\'s window');
    assert.equal(await page.evaluate(() => document.getElementById('first').open), true, 'Escape on the page closed the page\'s window under the clipper');
    assert.deepEqual(await pageLog(), ['key Escape', 'key Escape', 'key Escape']);
    assert.deepEqual(await layer(), { open: true, modal: true });

    // М3: the page opens a second window over the whole page while the
    // clipper is open; the clipper rises over it, and stays over the first
    // one when the second closes.
    await page.evaluate(() => document.getElementById('second').showModal());
    assert.equal(await clipperAtPanel(), true, 'the page\'s second window lies over the clipper');
    await type('Link').click();
    assert.equal(await type('Link').getAttribute('aria-selected'), 'true');
    await page.evaluate(() => document.getElementById('second').close());
    assert.equal(await clipperAtPanel(), true);

    // М1: the crop's layer lies over the page's window, takes the mouse, and
    // is not in its own frame.
    await type('Screenshot').click();
    await page.locator('[data-clipper-preview] img').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(1_100);
    await overlay.getByRole('button', { name: 'Crop Area', exact: true }).click();
    const centre = { x: MODAL_CROP.x + MODAL_CROP.width / 2, y: MODAL_CROP.y + MODAL_CROP.height / 2 };
    const cropOnTop = await page.waitForFunction(({ x, y }) => {
      const host = document.elementFromPoint(x, y);
      return host !== null && !host.hasAttribute('data-mine-clipper-overlay') && host.matches('body > div:empty');
    }, centre, { timeout: 5_000 }).then(() => true, () => false);
    assert.equal(cropOnTop, true, 'the crop\'s layer is not over the page\'s window');
    // М4: a capture taken while the crop's layer is up hides the layer, its
    // dim included, though the layer resets its own look.
    const dimPoint = { x: MODAL_CROP.x + 20, y: MODAL_CROP.y + MODAL_CROP.height + 40 };
    assert.ok((await pixelAt(page, dimPoint))[1] < 100, 'the crop\'s dim is not over the page\'s window');
    await worker.evaluate(async (pageUrl) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      await chrome.tabs.sendMessage(tab.id, { action: 'prepareViewportCapture' });
    }, url);
    assert.deepEqual(await pixelAt(page, dimPoint), [0, 160, 0], 'the crop\'s layer stayed in the capture');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'visible', timeout: 5_000 });
    assert.equal(await page.evaluate(() => document.getElementById('first').open), true, 'the crop\'s Escape closed the page\'s window');
    await overlay.getByRole('button', { name: 'Crop Area', exact: true }).click();
    await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.matches('body > div:empty') ?? false, centre, { timeout: 5_000 });
    await dragBy(page, { x: MODAL_CROP.x, y: MODAL_CROP.y }, MODAL_CROP.width, MODAL_CROP.height);
    await page.waitForFunction(({ width, height }) => {
      const image = document.querySelector('[data-mine-clipper-overlay]')?.shadowRoot?.querySelector('[data-clipper-preview] img');
      return image?.complete && image.naturalWidth === Math.round(width * devicePixelRatio)
        && image.naturalHeight === Math.round(height * devicePixelRatio);
    }, MODAL_CROP, { timeout: 15_000 });
    const framed = await page.evaluate(async () => {
      const image = document.querySelector('[data-mine-clipper-overlay]').shadowRoot.querySelector('[data-clipper-preview] img');
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const draw = canvas.getContext('2d');
      draw.drawImage(image, 0, 0);
      return [...draw.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data.subarray(0, 3)];
    });
    // The page's window is rgb(0, 160, 0); the crop's dim would halve it.
    assert.ok(framed[1] > 140 && framed[0] < 40 && framed[2] < 40, `the frame is not of the page's window: ${framed}`);
    assert.equal(await panel.isVisible(), true, 'the clipper did not come back after the crop');
    assert.deepEqual(await layer(), { open: true, modal: true });
    assert.equal(await clipperAtPanel(), true);

    // М5, М6: closed, the clipper gives the keyboard back to the page's
    // window, and the next Escape closes that window as usual.
    await closeClipper();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'first-button');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('first').open);
    assert.ok((await pageLog()).includes('cancel first'), JSON.stringify(await pageLog()));
    await checkCropNoticeOverPageModal(worker, `${url}?notice`);
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// М7: the crop's notice of the fallback path (no clipper on the page) is
// seen over the page's modal window and leaves that window pressable; a
// window the page opens while the notice shows stays under it. A page where
// the clipper never opened, so that the crop's result goes to the notice.
async function checkCropNoticeOverPageModal(worker, url) {
  const page = await context.newPage();
  const noticeShown = async () => (await pixelAt(page, NOTICE_POINT)).every((channel) => channel < 60);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(url);
    await page.waitForTimeout(1_100);
    await page.mouse.click(30, 30);
    await page.waitForFunction(() => document.getElementById('first').open);
    assert.equal(await noticeShown(), false);
    await worker.evaluate(async (pageUrl) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (!tab) throw new Error('No tab for the page with a modal window');
      await chrome.tabs.update(tab.id, { active: true });
      // The route of a crop the clipper window asks: the page reader goes in
      // first, as on any page the clipper never opened on (SPEC_CLIPPER.md,
      // «Скрипты страницы по требованию», СП2).
      await ensurePageReader(tab.id);
      const started = await startCropInTab(tab.id, 'notice-over-modal');
      if (!started?.ok) throw new Error(`the crop did not start: ${JSON.stringify(started)}`);
    }, url);
    const centre = { x: MODAL_CROP.x + MODAL_CROP.width / 2, y: MODAL_CROP.y + MODAL_CROP.height / 2 };
    await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.matches('body > div:empty') ?? false, centre, { timeout: 5_000 });
    await dragBy(page, { x: MODAL_CROP.x, y: MODAL_CROP.y }, MODAL_CROP.width, MODAL_CROP.height);
    const deadline = Date.now() + 5_000;
    while (!(await noticeShown()) && Date.now() < deadline) await page.waitForTimeout(50);
    assert.equal(await noticeShown(), true, 'the crop\'s notice is not seen over the page\'s window');

    // The page's window is not made inert by the notice: a press reaches it.
    const button = await page.locator('#first-button').boundingBox();
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    assert.ok((await pageLogOf(page)).includes('press first-button'), 'a press on the page\'s window did not reach it under the notice');
    assert.equal(await noticeShown(), true);

    // The page opens a window over the whole page: the notice rises over it.
    await page.evaluate(() => document.getElementById('second').showModal());
    assert.equal(await noticeShown(), true, 'the page\'s second window lies over the crop\'s notice');
  } finally {
    await page.close();
  }
}

/** What the page with a modal window logged. */
function pageLogOf(page) {
  return page.evaluate(() => [...window.pageLog]);
}

// Р10: the header drags by the window chrome's rule, the space's name
// included. A long name leaves no empty part of the header; a press on it
// that travels past 4 px moves the panel and opens nothing, a press without
// it and a click open the space menu. The space comes from the kept
// destination; Mine need not answer for the header to show it. The name is
// the one of the live acceptance of 11.10.2026: in a 360 px panel it ends in
// an ellipsis before its chevron, short of "…", and a drag to the window's
// edge leaves the panel 16 px in from it.
const LONG_SPACE = '/Users/worker/Spaces/Mine. Длинное название. Прям вот легендарное';

/** The header's parts with a long name, measured in the page. */
async function headerLayout(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-mine-clipper-overlay]').shadowRoot;
    const row = root.querySelector('[data-clipper-space-row]');
    const name = row.querySelector('[data-clipper-space-switcher]');
    const label = name.firstElementChild.firstElementChild;
    const box = (element) => {
      const { left, right, width } = element.getBoundingClientRect();
      return { left, right, width };
    };
    return {
      name: box(name), label: box(label), chevron: box(name.querySelector('svg')),
      more: box(row.querySelector('[data-clipper-overflow-trigger]')),
      close: box(row.querySelector('[aria-label="Close"]')),
      text: label.textContent,
      cut: label.scrollWidth > label.clientWidth,
      textOverflow: getComputedStyle(label).textOverflow,
    };
  });
}

async function checkHeaderDragBySpaceName(worker) {
  const { server, origin } = await startSite();
  const page = await context.newPage();
  try {
    // The panel opens in its default place at 360 px, where the name does not fit.
    await worker.evaluate(async (space) => {
      await chrome.storage.local.remove('mineOverlayBounds');
      await chrome.storage.local.set({
        mineSaveDestination: { executor: 'native', vaultPath: space, bindingId: null },
        mineKnownVaults: [space, '/Users/worker/Spaces/Journal'],
      });
    }, LONG_SPACE);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${origin}/a`);
    await worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      if (!tab) throw new Error('No tab for the local page');
      await chrome.tabs.update(tab.id, { active: true });
      await openClipperUi(tab);
    }, `${origin}/a`);
    const name = page.locator('[data-clipper-space-switcher]');
    await name.waitFor({ state: 'visible', timeout: 15_000 });
    const search = page.getByRole('textbox', { name: 'Search spaces', exact: true });
    const header = await page.locator('[data-clipper-space-row]').boundingBox();
    const nameBox = await name.boundingBox();
    assert.ok(nameBox.width > header.width / 2, `the name does not fill the header: ${JSON.stringify({ header, nameBox })}`);
    const centre = { x: nameBox.x + nameBox.width / 2, y: nameBox.y + nameBox.height / 2 };

    // The long name ends in an ellipsis, then its chevron, then "…" and the
    // close button: it runs over none of them.
    const layout = await headerLayout(page);
    assert.equal(layout.text, 'Mine. Длинное название. Прям вот легендарное');
    assert.ok(layout.cut && layout.textOverflow === 'ellipsis', `the long name is not cut with an ellipsis: ${JSON.stringify(layout)}`);
    assert.ok(layout.label.right < layout.more.left, `the name runs into "…": ${JSON.stringify(layout)}`);
    assert.ok(layout.label.right <= layout.chevron.left + 0.5 && layout.chevron.width > 0
      && layout.chevron.right <= layout.name.right + 0.5, `the name runs over its chevron: ${JSON.stringify(layout)}`);
    assert.ok(layout.name.right <= layout.more.left + 0.5 && layout.more.right <= layout.close.left + 0.5,
      `the name's button runs into the header's buttons: ${JSON.stringify(layout)}`);

    // Past the threshold: the panel follows the pointer, the menu stays shut.
    const before = await panelBox(page);
    await dragBy(page, centre, -200, 30);
    const after = await panelBox(page);
    const expected = {
      x: Math.min(Math.max(before.x - 200, OVERLAY_INSET), 1280 - OVERLAY_INSET - before.width),
      y: Math.min(Math.max(before.y + 30, OVERLAY_INSET), 900 - OVERLAY_INSET - before.height),
    };
    assert.ok(Math.abs(after.x - expected.x) <= 1 && Math.abs(after.y - expected.y) <= 1, JSON.stringify({ before, after, expected }));
    assert.equal(await search.count(), 0, 'the space menu opened after a drag by the name');
    assert.equal(await name.getAttribute('aria-expanded'), 'false');
    const kept = await worker.evaluate(async () => (await chrome.storage.local.get('mineOverlayBounds')).mineOverlayBounds);
    assert.ok(Math.abs(kept.left - after.x) <= 1 && Math.abs(kept.top - after.y) <= 1, JSON.stringify(kept));

    // Below the threshold: the panel stays, the press is a click and opens the menu.
    const moved = await name.boundingBox();
    const pressAt = { x: moved.x + moved.width / 2, y: moved.y + moved.height / 2 };
    await page.mouse.move(pressAt.x, pressAt.y);
    await page.mouse.down();
    await page.mouse.move(pressAt.x + 2, pressAt.y + 1);
    await page.mouse.up();
    await search.waitFor({ state: 'visible', timeout: 5_000 });
    const still = await panelBox(page);
    assert.ok(Math.abs(still.x - after.x) <= 0.5 && Math.abs(still.y - after.y) <= 0.5, JSON.stringify({ after, still }));
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached', timeout: 5_000 });

    // A plain click opens it too.
    await name.click();
    await search.waitFor({ state: 'visible', timeout: 5_000 });
    assert.equal(await name.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached', timeout: 5_000 });

    // Dragged by the name to the window's top left corner and then to its
    // bottom right one, the panel stops 16 px from the edges, as its default
    // place stands, and that place is kept.
    const toTopLeft = await name.boundingBox();
    await dragBy(page, { x: toTopLeft.x + toTopLeft.width / 2, y: toTopLeft.y + toTopLeft.height / 2 },
      2 - (toTopLeft.x + toTopLeft.width / 2), 2 - (toTopLeft.y + toTopLeft.height / 2));
    const topLeft = await panelBox(page);
    assert.ok(Math.abs(topLeft.x - OVERLAY_INSET) <= 0.5 && Math.abs(topLeft.y - OVERLAY_INSET) <= 0.5,
      `the panel does not stand 16 px from the top left edges: ${JSON.stringify(topLeft)}`);
    const toBottomRight = await name.boundingBox();
    await dragBy(page, { x: toBottomRight.x + toBottomRight.width / 2, y: toBottomRight.y + toBottomRight.height / 2 },
      1278 - (toBottomRight.x + toBottomRight.width / 2), 898 - (toBottomRight.y + toBottomRight.height / 2));
    const bottomRight = await panelBox(page);
    assert.ok(Math.abs(bottomRight.x + bottomRight.width - (1280 - OVERLAY_INSET)) <= 0.5
      && Math.abs(bottomRight.y + bottomRight.height - (900 - OVERLAY_INSET)) <= 0.5,
      `the panel does not stand 16 px from the bottom right edges: ${JSON.stringify(bottomRight)}`);
    assert.equal(await search.count(), 0, 'the space menu opened after a drag to the edge');
    const keptAtEdge = await worker.evaluate(async () => (await chrome.storage.local.get('mineOverlayBounds')).mineOverlayBounds);
    assert.ok(Math.abs(keptAtEdge.left - bottomRight.x) <= 1 && Math.abs(keptAtEdge.top - bottomRight.y) <= 1, JSON.stringify(keptAtEdge));
  } finally {
    await page.close();
    await worker.evaluate(async () => chrome.storage.local.remove(['mineSaveDestination', 'mineKnownVaults', 'mineOverlayBounds']));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// A collection exists only as its page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md,
// К1, К7, К9). The browser folder lists the pages only, not a name an element
// links without one; a Save into a collection whose page was deleted after
// the clipper opened writes nothing, says why under the collection list, and
// a Save again saves the clip without it.
// The picture in the clipper's preview under a pointer resting over the list
// (SPEC_CLIPPER.md, Layout). The browser may not reuse the picture here, so a
// recreated element would ask the site again and stand without height until it
// answers: that was the loop of the recording of 07.11.2026, with the panel's
// height as its other half. The site holds the picture until the first
// measure, so its arrival is measured too.
async function checkPreviewPictureStaysPut(worker) {
  const image = new PNG({ width: 1200, height: 600 });
  image.data.fill(120);
  const bytes = PNG.sync.write(image);
  let pictureRequests = 0;
  let letPictureGo;
  const pictureMayGo = new Promise((resolve) => { letPictureGo = resolve; });
  const server = createServer(async (request, response) => {
    if (new URL(request.url, 'http://127.0.0.1').pathname === '/big.png') {
      pictureRequests += 1;
      await pictureMayGo;
      response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(bytes);
      return;
    }
    // The page holds the picture only as a lazy address: the preview is what asks for it.
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><html><head><meta charset="utf-8"><title>Walton Ford</title>
<meta property="og:type" content="article"></head><body><article><h1>Walton Ford</h1><p>Walton Ford</p>
<p><img class="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" data-src="/big.png" width="1200" height="600" alt=""></p></article></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  // The earlier checks left a moved and resized panel; this one follows its content.
  await worker.evaluate(() => chrome.storage.local.remove('mineOverlayBounds'));
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    const devtools = await context.newCDPSession(page);
    await devtools.send('Network.enable');
    await devtools.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.goto(`${origin}/walton-ford`);
    await worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      if (!tab) throw new Error('No tab for the local page');
      await chrome.tabs.update(tab.id, { active: true });
      await openClipperUi(tab);
    }, page.url());
    await page.getByRole('button', { name: 'Connect Worker collection', exact: true }).waitFor({ state: 'attached', timeout: 15_000 });
    await page.locator('[data-clipper-preview] img').waitFor({ state: 'attached', timeout: 15_000 });
    const row = await page.locator('[data-collection-picker-row]').first().boundingBox();
    await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
    await page.locator('[data-collection-picker-row-active][data-collection-picker-interaction-mode="pointer"]').waitFor({ timeout: 15_000 });

    // Every frame from before the picture until a second after it has come.
    const started = page.evaluate(() => new Promise((resolve) => {
      const shadow = document.querySelector('[data-mine-clipper-overlay]').shadowRoot;
      const preview = shadow.querySelector('[data-clipper-preview]');
      const picture = preview.querySelector('img');
      let recreated = 0;
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of [...record.addedNodes, ...record.removedNodes]) {
            if (node.nodeName === 'IMG' || node.querySelector?.('img')) recreated += 1;
          }
        }
      }).observe(preview, { childList: true, subtree: true });
      const frames = [];
      let shownAt = null;
      const step = () => {
        const now = performance.now();
        const shown = picture.isConnected && picture.naturalHeight > 0;
        if (shown && shownAt === null) shownAt = now;
        frames.push({
          shown,
          panel: shadow.querySelector('[data-mine-clipper-panel]').getBoundingClientRect().height,
          preview: preview.getBoundingClientRect().height,
          search: shadow.querySelector('[data-collection-picker] input').getBoundingClientRect().top,
          save: [...shadow.querySelectorAll('button')].find((button) => /^Save/.test(button.textContent ?? '')).getBoundingClientRect().top,
          hover: shadow.querySelector('[data-collection-picker-row-active]')?.textContent ?? null,
        });
        if (shownAt !== null && now - shownAt > 1_000) resolve({ frames, recreated, picture: preview.querySelector('img') === picture });
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }));
    await page.waitForTimeout(300);
    letPictureGo();
    const { frames, recreated, picture } = await started;
    const arrived = frames.findIndex((frame) => frame.shown);
    assert.ok(arrived > 3, 'the check did not see the picture arrive');
    assert.ok(frames.slice(arrived).every((frame) => frame.shown), 'the picture went away');
    assert.equal(recreated, 0, 'the picture was recreated');
    assert.equal(picture, true, 'the picture is another element');
    assert.equal(pictureRequests, 1, 'the picture was asked for again');
    for (const key of ['panel', 'preview', 'search', 'save', 'hover']) {
      assert.equal(new Set(frames.map((frame) => frame[key])).size, 1, `${key} changed: ${JSON.stringify([...new Set(frames.map((frame) => frame[key]))])}`);
    }
    assert.ok(frames[0].preview >= 270, `the body with a picture stands at its limit: ${frames[0].preview}`);

    // A window lower than the panel: the previews give way, Save stays in the
    // panel with nothing to scroll, the panel stays in the window.
    await page.setViewportSize({ width: 1280, height: 500 });
    await page.waitForFunction((inset) => {
      const panel = document.querySelector('[data-mine-clipper-overlay]')?.shadowRoot?.querySelector('[data-mine-clipper-panel]')?.getBoundingClientRect();
      return panel && panel.bottom <= window.innerHeight - inset + 0.5;
    }, OVERLAY_INSET);
    const low = await page.evaluate(() => {
      const shadow = document.querySelector('[data-mine-clipper-overlay]').shadowRoot;
      const panel = shadow.querySelector('[data-mine-clipper-panel]');
      const save = [...shadow.querySelectorAll('button')].find((button) => /^Save/.test(button.textContent ?? '')).getBoundingClientRect();
      return { saveToPanel: panel.getBoundingClientRect().bottom - save.bottom, scrolls: panel.firstElementChild.scrollHeight - panel.firstElementChild.clientHeight };
    });
    assert.ok(low.saveToPanel > 0, JSON.stringify(low));
    assert.equal(low.scrolls, 0, JSON.stringify(low));
    await devtools.detach();
  } finally {
    letPictureGo();
    await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function checkCollectionsArePages(worker) {
  const listed = await worker.evaluate(async () => {
    const adapter = globalThis.MineStandaloneVault;
    const created = await adapter.createStandaloneChannel('Vanishing');
    if (!created.ok) throw new Error(JSON.stringify(created));
    const folder = await adapter.loadDirectoryHandle();
    const elementFolder = await folder.getDirectoryHandle('Elements');
    const loose = await (await elementFolder.getFileHandle('Loose note.md', { create: true })).createWritable();
    await loose.write('---\nMine Collections:\n  - "[[Pageless]]"\n---\nA note linking a name without a page.\n');
    await loose.close();
    const status = await adapter.getStandaloneStatus();
    await chrome.storage.local.set({ mineSaveDestination: { executor: 'browser', bindingId: status.bindingId } });
    return (await adapter.listStandaloneChannels()).channels.map((channel) => channel.tag);
  });
  assert.ok(listed.includes('Vanishing') && listed.includes('Worker collection'), JSON.stringify(listed));
  assert.ok(!listed.includes('Pageless'), `a name without a page is listed: ${JSON.stringify(listed)}`);

  const elementNames = () => worker.evaluate(async () => {
    const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
    const names = [];
    for await (const name of (await folder.getDirectoryHandle('Elements')).keys()) names.push(name);
    return names.sort();
  });
  const elementsBefore = await elementNames();
  const { popup, source } = await openClipperWindow(worker, {
    metadata: { url: 'https://example.test/vanishing', title: 'Vanishing check',
      description: null, image: null, author: null, ogType: 'article',
      favicon: null, selection: '', detectedType: 'article', isArticle: true },
    article: { title: 'Vanishing check', content: 'A clip whose collection page goes.', byline: null, excerpt: null },
  });
  try {
    await popup.getByRole('button', { name: 'Connect Vanishing', exact: true }).click({ timeout: 15_000 });
    // The page goes after the clipper opened, as a deletion in Finder would.
    await worker.evaluate(async () => {
      const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
      await (await folder.getDirectoryHandle('Collections')).removeEntry('Vanishing.md');
    });
    await popup.getByRole('button', { name: 'Save to 1 collection', exact: true }).click({ timeout: 15_000 });
    const reason = popup.locator('[data-clipper-collection-error]');
    await reason.waitFor({ state: 'visible', timeout: 15_000 });
    assert.ok((await reason.textContent()).includes('“Vanishing”'), await reason.textContent());
    assert.equal(await popup.locator('[data-clipper-save-error]').count(), 0);
    assert.deepEqual(await elementNames(), elementsBefore, 'a refused Save wrote an element');
    // The list is read again without it, and the clip is still open.
    await popup.getByRole('button', { name: 'Connect Vanishing', exact: true }).waitFor({ state: 'detached', timeout: 15_000 });
    await popup.getByRole('button', { name: 'Save', exact: true }).click({ timeout: 15_000 });
    await popup.locator('[data-clipper-saved]').waitFor({ state: 'visible', timeout: 15_000 });
  } catch (error) {
    throw new Error(`Save into a collection without a page: ${await popup.locator('body').innerText()}`, { cause: error });
  } finally {
    await popup.close();
    await source.close();
    await worker.evaluate(async () => chrome.storage.local.remove(['mineSaveDestination']));
  }
  const saved = await worker.evaluate(async () => {
    const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
    const elementFolder = await folder.getDirectoryHandle('Elements');
    return (await (await elementFolder.getFileHandle('Vanishing check.md')).getFile()).text();
  });
  assert.ok(saved.includes('A clip whose collection page goes.'), saved);
  assert.ok(!saved.includes('[[Vanishing]]'), saved);
}

// SPEC_COLLECTION_ORDER.md, КП-Т23: the browser folder lists collections in
// the order of `.mine/collection-order.json`, a collection created there
// stands first, and the folder never writes the file (КП3, КП5, КП15).
async function checkCollectionOrderFile(worker) {
  const result = await worker.evaluate(async () => {
    const adapter = globalThis.MineStandaloneVault;
    const tags = async () => {
      const listed = await adapter.listStandaloneChannels();
      if (!listed.ok) throw new Error(JSON.stringify(listed));
      return listed.channels.map((channel) => channel.tag);
    };
    for (const name of ['Order A', 'Order B']) {
      const created = await adapter.createStandaloneChannel(name);
      if (!created.ok) throw new Error(JSON.stringify(created));
    }
    const withoutFile = await tags();
    const folder = await adapter.loadDirectoryHandle();
    const mine = await folder.getDirectoryHandle('.mine', { create: true });
    const text = `${JSON.stringify({ version: 1, collections: [...withoutFile].reverse()
      .map((name) => ({ name, saved_at: null, placed_at: null })) }, null, 2)}\n`;
    const writable = await (await mine.getFileHandle('collection-order.json', { create: true })).createWritable();
    await writable.write(text);
    await writable.close();
    const before = await (await mine.getFileHandle('collection-order.json')).getFile();
    const byFile = await tags();
    const created = await adapter.createStandaloneChannel('Order newcomer');
    if (!created.ok) throw new Error(JSON.stringify(created));
    const afterCreate = await tags();
    const after = await (await mine.getFileHandle('collection-order.json')).getFile();
    const result = { withoutFile, byFile, afterCreate, text, textAfter: await after.text(),
      modifiedBefore: before.lastModified, modifiedAfter: after.lastModified };
    // Later checks see the folder without the file, as before this one.
    await mine.removeEntry('collection-order.json');
    return result;
  });
  assert.ok(result.withoutFile.length >= 3, JSON.stringify(result.withoutFile));
  assert.deepEqual(result.byFile, [...result.withoutFile].reverse(), 'the list does not follow the order file');
  assert.deepEqual(result.afterCreate, ['Order newcomer', ...result.byFile], 'a new collection is not first');
  assert.equal(result.textAfter, result.text, 'the browser folder changed the order file');
  assert.equal(result.modifiedAfter, result.modifiedBefore, 'the browser folder wrote the order file');
}

// A helper that answers every request the way the real one answers
// get_status about the extension: the build of the installed copy, read from
// its identity file on disk at each request (native_host.rs).
const UPDATE_HELPER = `import { readFileSync } from 'node:fs';
const identityPath = process.argv[2];
let input = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4 && input.length >= 4 + input.readUInt32LE(0)) {
    const length = input.readUInt32LE(0);
    const request = JSON.parse(input.subarray(4, 4 + length).toString('utf8'));
    input = input.subarray(4 + length);
    const installed = JSON.parse(readFileSync(identityPath, 'utf8')).buildId;
    // A helper of this save protocol, as the real one declares itself: one
    // that declares none is a Mine too old for the clipper, whose overlay then
    // asks it again every few seconds and never leaves the worker idle.
    const reply = Buffer.from(JSON.stringify({ _messageId: request._messageId, ok: true, connected: true,
      save_protocols: [2], features: ['save_operation_v1', 'operation_lookup_v1'], extension_build_id: installed }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(reply.length);
    process.stdout.write(Buffer.concat([header, reply]));
  }
});
`;

// A helper that answers get_status as the real one does about this build and
// refuses list_channels the way the real one does when it cannot read the
// collections (native_host.rs, handle_list_channels).
const TRANSPORT_HELPER = `import { readFileSync } from 'node:fs';
const identityPath = process.argv[2];
let input = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4 && input.length >= 4 + input.readUInt32LE(0)) {
    const length = input.readUInt32LE(0);
    const request = JSON.parse(input.subarray(4, 4 + length).toString('utf8'));
    input = input.subarray(4 + length);
    const answer = request.action === 'list_channels'
      ? { ok: false, code: 'collections_unavailable', error: 'Mine could not read the collections of this space.' }
      : { ok: true, connected: true, features: [], extension_build_id: JSON.parse(readFileSync(identityPath, 'utf8')).buildId };
    const reply = Buffer.from(JSON.stringify({ _messageId: request._messageId, ...answer }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(reply.length);
    process.stdout.write(Buffer.concat([header, reply]));
  }
});
`;

// The background passes the replies of a registered helper on as they are: a
// success the check expects is a success, or the check fails with the code
// and reason of the refusal; a refusal keeps the helper's code (Е7.9). Runs in
// its own profile with a disposable helper, never one a person registered.
async function checkNativeHelperReplies() {
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-native-replies-'));
  const profile = join(sandbox, 'profile');
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  let browser;
  try {
    const hostName = readFileSync(join(extension, 'background.js'), 'utf8').match(/const HOST_NAME = "([^"]+)";/)?.[1];
    assert.ok(hostName, 'packaged native host name is unavailable');
    const helper = join(sandbox, 'helper.mjs');
    writeFileSync(helper, TRANSPORT_HELPER);
    const launcher = join(sandbox, 'helper');
    writeFileSync(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(helper)} ${quote(join(extension, 'dist/runtime-identity.json'))} "$@"\n`, { mode: 0o700 });
    mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
    writeFileSync(join(profile, `NativeMessagingHosts/${hostName}.json`), JSON.stringify({
      name: hostName, description: 'Disposable Mine transport acceptance', path: launcher,
      type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`],
    }));
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    if (!browser.serviceWorkers()[0]) await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    const page = await browser.newPage();
    await page.route('**/dist/assets/*', (route) => route.abort());
    await page.goto(`chrome-extension://${extensionId}/dist/index.html`);
    const status = await checkedBackgroundMessage(page, { action: 'nativeMessage', payload: { action: 'get_status' } });
    assert.equal(status.extension_build_id, report.runtimeIdentity.buildId, JSON.stringify(status));
    const refused = await sendBackgroundMessage(page, { action: 'nativeMessage', payload: { action: 'list_channels' } });
    assert.equal(refused.transportError, null);
    assert.equal(refused.response?.ok, false, `the helper's refusal arrived as ${JSON.stringify(refused.response)}`);
    assert.equal(refused.response.code, 'collections_unavailable', JSON.stringify(refused.response));
  } finally {
    await browser?.close();
    // Allocated above for this check only, never a user profile or helper.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// A helper whose processes go the ways an update ends one (SPEC_CLIPPER.md,
// К4, 25.11.2026). Each process counts itself in `countPath`. The first
// answers its first request and ends on reading the second, without an
// answer, as a process that is gone. The second answers its first request
// and refuses the second as a replaced helper does (native_host.rs,
// `host_replaced`), then ends. Every later one answers everything. An answer
// names the process that gave it. The extension's own request to listen for
// `mine clip` comes on each connection at a time of its own
// (SPEC_AGENT_CLIP.md, АК5): it is answered and never counted.
const RECONNECT_HELPER = `import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const [identityPath, countPath] = process.argv.slice(2);
const generation = (existsSync(countPath) ? Number(readFileSync(countPath, 'utf8')) : 0) + 1;
writeFileSync(countPath, String(generation));
let input = Buffer.alloc(0);
let read = 0;
const reply = (answer) => {
  const bytes = Buffer.from(JSON.stringify(answer));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(bytes.length);
  process.stdout.write(Buffer.concat([header, bytes]));
};
process.stdin.on('data', (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4 && input.length >= 4 + input.readUInt32LE(0)) {
    const length = input.readUInt32LE(0);
    const request = JSON.parse(input.subarray(4, 4 + length).toString('utf8'));
    input = input.subarray(4 + length);
    if (request.action === 'agent_listen') {
      reply({ _messageId: request._messageId, ok: true });
      continue;
    }
    read += 1;
    if (generation === 1 && read === 2) process.exit(0);
    if (generation === 2 && read === 2) {
      reply({ _messageId: request._messageId, ok: false, code: 'host_replaced', outcome: 'not_committed', error: 'The Mine helper was updated. Reconnecting.' });
      process.stdout.end(() => process.exit(0));
      return;
    }
    reply({ _messageId: request._messageId, ok: true, connected: true, features: [], generation,
      extension_build_id: JSON.parse(readFileSync(identityPath, 'utf8')).buildId });
  }
});
`;

// The helper goes under the clipper's request (SPEC_CLIPPER.md, К4,
// 25.11.2026): the process ends, or a newer helper replaced it. The request
// goes once more to a new process and gets its answer; the clipper never hears
// «not connected». The journal of the connection names each step, with no
// page or path in it. Runs in its own profile with a disposable helper.
async function checkHelperGoneUnderRequest() {
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-reconnect-'));
  const profile = join(sandbox, 'profile');
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  let browser;
  try {
    const hostName = readFileSync(join(extension, 'background.js'), 'utf8').match(/const HOST_NAME = "([^"]+)";/)?.[1];
    assert.ok(hostName, 'packaged native host name is unavailable');
    const helper = join(sandbox, 'helper.mjs');
    writeFileSync(helper, RECONNECT_HELPER);
    const launcher = join(sandbox, 'helper');
    writeFileSync(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(helper)} ${quote(join(extension, 'dist/runtime-identity.json'))} ${quote(join(sandbox, 'count'))} "$@"\n`, { mode: 0o700 });
    mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
    writeFileSync(join(profile, `NativeMessagingHosts/${hostName}.json`), JSON.stringify({
      name: hostName, description: 'Disposable Mine reconnect acceptance', path: launcher,
      type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`],
    }));
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    const page = await browser.newPage();
    await page.route('**/dist/assets/*', (route) => route.abort());
    await page.goto(`chrome-extension://${extensionId}/dist/index.html`);
    const ask = (action) => checkedBackgroundMessage(page, { action: 'nativeMessage', payload: { action } });

    assert.equal((await ask('get_status')).generation, 1);
    // The first process ends on reading the request: the request goes to the second.
    assert.equal((await ask('list_channels')).generation, 2, 'the request was not sent again after the helper ended');
    // The second is replaced: the request goes to the third.
    assert.equal((await ask('get_status')).generation, 3, 'the request was not sent again after the helper was replaced');
    assert.equal((await ask('list_channels')).generation, 3, 'the next request did not keep the new connection');

    const journal = await pollUntil(async () => {
      const entries = (await worker.evaluate(() => chrome.storage.local.get('mineConnectionJournal'))).mineConnectionJournal ?? [];
      const ofClipper = entries.filter((entry) => entry.action !== 'agent_listen');
      return ofClipper.filter((entry) => entry.event === 'retry_result').length === 2 ? ofClipper : undefined;
    }, 'the journal of the connection did not record both resends');
    const steps = journal.map(({ event, action, code, ok }) => [event, action ?? null, code ?? null, ok ?? null]);
    assert.deepEqual(steps.filter(([event]) => event !== 'connect'), [
      ['disconnect', null, null, null],
      ['retry', 'list_channels', 'native_disconnected', null],
      ['retry_result', 'list_channels', null, true],
      ['host_replaced', null, null, null],
      ['retry', 'get_status', 'host_replaced', null],
      ['retry_result', 'get_status', null, true],
    ], JSON.stringify(journal));
    assert.equal(journal.every((entry) => entry.build === report.runtimeIdentity.buildId && !Number.isNaN(Date.parse(entry.at))), true,
      JSON.stringify(journal));
    assert.equal(JSON.stringify(journal).includes(sandbox), false, 'the journal of the connection names a path');
  } finally {
    await browser?.close();
    // Allocated above for this check only, never a user profile or helper.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// A server of a check, closed with the connections the browser still holds open:
// a socket it opened ahead without a request keeps `close` waiting for minutes.
function closedServer(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

// The file of a picture from the browser (SPEC_CLIPPER.md, «Файл картинки из
// браузера, отказ сайта и причина ошибки», Б1). A local site stands in for
// the picture's server and counts every request; a local server stands in
// for the helper's upload server. The bytes of a picture the tab shows reach
// the upload byte for byte with no new request to the site: the picture
// opened as the tab's document and a picture of a page from the same address.
// A picture the cache does not keep is left to the helper's download, with no
// request from the browser either: this is the path of a helper without
// `browser_files_v1` (SPEC_CLIPPER.md, «Один путь файла со страницы», Б12).
async function checkPictureFileFromBrowser() {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(600 * 1024)]);
  const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), randomBytes(64 * 1024)]);
  const files = {
    '/Harvest.jpg': { type: 'image/jpeg', body: jpeg, cache: 'public, max-age=3600' },
    '/Gallery.png': { type: 'image/png', body: png, cache: 'public, max-age=3600' },
    '/fresh.jpg': { type: 'image/jpeg', body: jpeg, cache: 'no-store' },
    '/elsewhere.jpg': { type: 'image/jpeg', body: jpeg, cache: 'public, max-age=3600' },
  };
  const requests = new Map();
  const site = createServer((request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    requests.set(path, (requests.get(path) ?? 0) + 1);
    if (path === '/gallery.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end('<!doctype html><html><head><meta charset="utf-8"><title>Gallery</title></head><body><img src="/Gallery.png"></body></html>');
      return;
    }
    const file = files[path];
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': file.type, 'content-length': file.body.length, 'cache-control': file.cache })
      .end(file.body);
  });
  const uploads = [];
  const token = randomBytes(16).toString('hex');
  const uploadServer = createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(403).end();
        return;
      }
      const query = new URL(request.url, 'http://127.0.0.1').searchParams;
      uploads.push({ query: Object.fromEntries(query), type: request.headers['content-type'], body: Buffer.concat(parts) });
      const uploadId = randomBytes(16).toString('hex');
      response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ok: true, filename: `pending:${uploadId}`, upload_id: uploadId, size: Buffer.concat(parts).length }));
    });
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => uploadServer.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${site.address().port}`;
  const uploadPort = uploadServer.address().port;
  const transport = await quietTransportPage();
  const tabs = [];
  try {
    const upload = async (pageUrl, pictureUrl) => {
      const tabId = await transport.evaluate(async (address) =>
        (await chrome.tabs.query({})).find((tab) => tab.url === address)?.id ?? null, pageUrl);
      assert.equal(typeof tabId, 'number', `no tab shows ${pageUrl}`);
      const { response, transportError } = await sendBackgroundMessage(transport, {
        action: 'uploadBrowserFile',
        payload: { tabId, url: pictureUrl, port: uploadPort, token, vaultPath: '/smoke-space' },
      });
      assert.equal(transportError, null);
      return response;
    };
    const open = async (path) => {
      const page = await context.newPage();
      tabs.push(page);
      await page.goto(`${origin}${path}`);
      return page;
    };

    await open('/Harvest.jpg');
    assert.equal(requests.get('/Harvest.jpg'), 1);
    const opened = await upload(`${origin}/Harvest.jpg`, `${origin}/Harvest.jpg`);
    assert.equal(opened?.ok, true, `the opened picture was not taken from the browser: ${JSON.stringify(opened)}`);
    assert.equal(requests.get('/Harvest.jpg'), 1, 'the site was asked again for the opened picture');
    assert.equal(uploads.length, 1);
    assert.ok(uploads[0].body.equals(jpeg), 'the uploaded picture differs from the file');
    assert.deepEqual(uploads[0].query, { filename: 'picture.jpg', source: 'browser_file', vault_path: '/smoke-space' });
    assert.equal(uploads[0].type, 'image/jpeg');

    const gallery = await open('/gallery.html');
    await gallery.waitForFunction(() => document.images[0]?.complete && document.images[0].naturalWidth >= 0);
    assert.equal(requests.get('/Gallery.png'), 1);
    const shown = await upload(`${origin}/gallery.html`, `${origin}/Gallery.png`);
    assert.equal(shown?.ok, true, `the picture of the page was not taken from the browser: ${JSON.stringify(shown)}`);
    assert.equal(requests.get('/Gallery.png'), 1, 'the site was asked again for the picture of the page');
    assert.ok(uploads[1].body.equals(png), 'the uploaded picture of the page differs from the file');

    await open('/fresh.jpg');
    const fresh = await upload(`${origin}/fresh.jpg`, `${origin}/fresh.jpg`);
    assert.equal(fresh?.ok, false, 'a picture the cache does not keep was uploaded');
    assert.equal(requests.get('/fresh.jpg'), 1, 'the browser asked the site for a picture it does not keep');

    const elsewhere = await upload(`${origin}/gallery.html`, `${origin}/elsewhere.jpg`);
    assert.deepEqual(elsewhere, { ok: false, reason: 'miss' });
    assert.equal(requests.get('/elsewhere.jpg'), undefined, 'the browser asked the site for a picture of no cache');
    assert.equal(uploads.length, 2, 'a refused picture reached the upload server');
  } finally {
    for (const page of tabs) await page.close();
    await transport.close();
    await closedServer(site);
    await closedServer(uploadServer);
  }
}

// A helper for the route of a file: it answers the status as the real one does
// about this build, the plan from a file the check writes, and writes down each
// discard. The plan itself comes from the save core in the worker; only
// `reachable` is the check's, because the names of this site resolve by a rule
// of the browser (the real helper asks DNS).
const ROUTE_HELPER = `import { appendFileSync, readFileSync } from 'node:fs';
const [identityPath, planPath, discardsPath] = process.argv.slice(2);
let input = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4 && input.length >= 4 + input.readUInt32LE(0)) {
    const length = input.readUInt32LE(0);
    const request = JSON.parse(input.subarray(4, 4 + length).toString('utf8'));
    input = input.subarray(4 + length);
    let answer;
    if (request.action === 'plan_page_files') answer = JSON.parse(readFileSync(planPath, 'utf8'));
    else if (request.action === 'discard_pending_uploads') {
      appendFileSync(discardsPath, JSON.stringify(request) + '\\n');
      answer = { ok: true, discarded: request.upload_ids.length };
    } else answer = { ok: true, connected: true, features: ['browser_files_v1'],
      extension_build_id: JSON.parse(readFileSync(identityPath, 'utf8')).buildId };
    const reply = Buffer.from(JSON.stringify({ _messageId: request._messageId, ...answer }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(reply.length);
    process.stdout.write(Buffer.concat([header, reply]));
  }
});
`;

// The one route of a file (SPEC_CLIPPER.md, «Один путь файла со страницы»): the
// real worker and the real page script against a site on two registrable domains
// that counts every request and writes down its headers. The names resolve to
// this Mac by a rule of the browser. A local server stands in for the upload
// server, a disposable helper for the helper. What the requests carried goes
// into the report: it is the proof for «Что не доказано», item 3.
async function checkPageFileRoute() {
  const SHOP = 'shop.mine-route.test';
  const FILES = 'files.mine-route.test';
  const CDN = 'cdn.elsewhere-route.test';
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-page-files-'));
  const profile = join(sandbox, 'profile');
  const planPath = join(sandbox, 'plan.json');
  const discardsPath = join(sandbox, 'discards.jsonl');
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const jpeg = (mark) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(mark), randomBytes(2048)]);
  const bodies = new Map();
  const bytesOf = (path) => {
    if (!bodies.has(path)) bodies.set(path, jpeg(path));
    return bodies.get(path);
  };
  /** @type {Array<{ host: string, path: string, headers: Record<string, string | string[] | undefined> }>} */
  const seen = [];
  const held = [];
  const waitingFor = new Map();
  const site = createServer((request, response) => {
    const host = (request.headers.host ?? '').split(':')[0];
    const path = new URL(request.url, 'http://local').pathname;
    seen.push({ host, path, headers: request.headers });
    waitingFor.get(path)?.();
    const image = { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600' };
    if (path === '/page.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'session=shop; Path=/; Domain=mine-route.test' })
        .end('<!doctype html><html><head><meta charset="utf-8"><title>Shop</title></head><body><img id="shown" src="/shown.jpg"></body></html>');
    } else if (path === '/folder/page.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'session=shop; Path=/; Domain=example.com' })
        .end('<!doctype html><html><head><meta charset="utf-8"><title>Shop</title></head><body><img id="shown" src="/folder/shown.jpg"></body></html>');
    } else if (path === '/folder/flaky.jpg' && requestsOf(path).length < 3) {
      response.writeHead(503).end();
    } else if (path === '/cookie') {
      response.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'elsewhere=cdn; Path=/' }).end('set');
    } else if (path.startsWith('/limited')) {
      response.writeHead(429, { 'retry-after': '600' }).end();
    } else if (path === '/robot.jpg') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<html>Are you a robot?</html>');
    } else if (path === '/gone.jpg') {
      response.writeHead(404).end();
    } else if (path === '/moved.jpg') {
      response.writeHead(302, { location: `http://${CDN}:${site.address().port}/target.jpg` }).end();
    } else if (path === '/sibling-moved.jpg') {
      response.writeHead(302, { location: `http://${CDN}:${site.address().port}/sibling-target.jpg` }).end();
    } else if (path.startsWith('/held')) {
      held.push(() => response.writeHead(200, { ...image, 'cache-control': 'no-store' }).end(bytesOf(path)));
    } else {
      response.writeHead(200, image).end(bytesOf(path));
    }
  });
  const arrived = (path) => new Promise((resolve) => {
    if (seen.some((entry) => entry.path === path)) resolve();
    else waitingFor.set(path, resolve);
  });
  const uploads = [];
  const token = randomBytes(16).toString('hex');
  const uploadServer = createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(403).end();
        return;
      }
      const uploadId = randomBytes(16).toString('hex');
      uploads.push({ uploadId, query: Object.fromEntries(new URL(request.url, 'http://local').searchParams), type: request.headers['content-type'], body: Buffer.concat(parts) });
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, upload_id: uploadId, size: Buffer.concat(parts).length }));
    });
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => uploadServer.listen(0, '127.0.0.1', resolve));
  const at = (host, path) => `http://${host}:${site.address().port}${path}`;
  const requestsOf = (path) => seen.filter((entry) => entry.path === path);
  let browser;
  try {
    const hostName = readFileSync(join(extension, 'background.js'), 'utf8').match(/const HOST_NAME = "([^"]+)";/)?.[1];
    assert.ok(hostName, 'packaged native host name is unavailable');
    const helper = join(sandbox, 'helper.mjs');
    writeFileSync(helper, ROUTE_HELPER);
    writeFileSync(discardsPath, '');
    const launcher = join(sandbox, 'helper');
    writeFileSync(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(helper)} ${quote(join(extension, 'dist/runtime-identity.json'))} ${quote(planPath)} ${quote(discardsPath)} "$@"\n`, { mode: 0o700 });
    mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
    writeFileSync(join(profile, `NativeMessagingHosts/${hostName}.json`), JSON.stringify({
      name: hostName, description: 'Disposable Mine file route acceptance', path: launcher,
      type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`],
    }));
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
        // The browser folder judges an address by its public suffix (Б13): names
        // reserved for examples, which this rule keeps on this Mac.
        '--host-resolver-rules=MAP *.mine-route.test 127.0.0.1, MAP *.elsewhere-route.test 127.0.0.1, MAP *.example.com 127.0.0.1, MAP *.example.net 127.0.0.1'],
    });
    const firstWorker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    const workerNow = () => browser.serviceWorkers().find((candidate) => candidate.url() === workerUrl) ?? firstWorker;
    const clipper = await browser.newPage();
    await clipper.route('**/dist/assets/*', (route) => route.abort());
    await clipper.goto(`chrome-extension://${extensionId}/dist/index.html`);
    const page = await browser.newPage();
    await page.goto(at(SHOP, '/page.html'));
    await page.waitForFunction(() => document.images[0]?.complete && document.images[0].naturalWidth >= 0);
    const other = await browser.newPage();
    await other.goto(at(CDN, '/cookie'));
    await other.close();
    const pageUrl = at(SHOP, '/page.html');
    const tabId = await clipper.evaluate(async (address) =>
      (await chrome.tabs.query({})).find((tab) => tab.url === address)?.id ?? null, pageUrl);
    assert.equal(typeof tabId, 'number');

    // The plan of the save core in the worker; the check says what DNS would.
    const planned = async (request) => {
      const plan = await workerNow().evaluate((command) => globalThis.MineCore.call(command), { op: 'page_file_plan', ...request });
      const answer = { ok: true, ...plan, files: plan.files.map((file) => ({ ...file, reachable: true })) };
      writeFileSync(planPath, JSON.stringify(answer));
      return answer;
    };
    const start = (request) => ({
      kind: 'start', ...request, tab_id: tabId, upload_port: uploadServer.address().port,
      upload_token: token, vault_path: '/smoke-space',
    });
    // The clipper: `start`, the answer `done`, then `keep` and the port closes.
    const collected = (request) => clipper.evaluate((message) => new Promise((resolve) => {
      const port = chrome.runtime.connect({ name: `mine-page-files:${crypto.randomUUID()}` });
      port.onMessage.addListener((answer) => {
        if (answer.kind !== 'done') return;
        port.postMessage({ kind: 'keep' });
        port.disconnect();
        resolve(answer.browser_files);
      });
      port.onDisconnect.addListener(() => resolve(null));
      port.postMessage(message);
    }), start(request));
    const rules = () => workerNow().evaluate(() => chrome.declarativeNetRequest.getSessionRules());
    const uploadOf = (entry) => uploads.find((upload) => upload.uploadId === entry.upload_id);

    // A file of the page in its cache: no request.
    const shown = at(SHOP, '/shown.jpg');
    assert.equal(requestsOf('/shown.jpg').length, 1);
    const plan = await planned({ document_url: pageUrl, body: `![a](${shown})` });
    assert.equal(plan.files[0].referer, `http://${SHOP}:${site.address().port}/`);
    const [fromCache] = await collected({ document_url: pageUrl, body: `![a](${shown})` });
    assert.equal(fromCache.source, 'cache', JSON.stringify(fromCache));
    assert.equal(requestsOf('/shown.jpg').length, 1, 'the site was asked for a file of the cache');
    assert.ok(uploadOf(fromCache).body.equals(bytesOf('/shown.jpg')), 'the file of the cache differs');
    assert.deepEqual(uploadOf(fromCache).query, { filename: 'picture.jpg', source: 'browser_file', vault_path: '/smoke-space' });
    assert.equal(uploadOf(fromCache).type, 'image/jpeg');

    // A file below the screen: one request of the page, with its Referer and cookie.
    const below = at(SHOP, '/below.jpg');
    await planned({ document_url: pageUrl, body: `![a](${below})` });
    const [fromPage] = await collected({ document_url: pageUrl, body: `![a](${below})` });
    assert.equal(fromPage.source, 'page', JSON.stringify(fromPage));
    assert.equal(requestsOf('/below.jpg').length, 1);
    assert.equal(requestsOf('/below.jpg')[0].headers.referer, pageUrl);
    assert.match(requestsOf('/below.jpg')[0].headers.cookie ?? '', /session=shop/);
    assert.ok(uploadOf(fromPage).body.equals(bytesOf('/below.jpg')));

    // A file of another site: one request from outside, the Referer is the origin,
    // no cookie. The domain of the same site carries the cookie.
    const cross = at(CDN, '/cross.jpg');
    const sibling = at(FILES, '/sibling.jpg');
    const crossPlan = await planned({ document_url: pageUrl, body: `![a](${cross})\n\n![b](${sibling})` });
    assert.deepEqual(crossPlan.files.map((file) => file.cookies), [false, true]);
    const fromOutside = await collected({ document_url: pageUrl, body: `![a](${cross})\n\n![b](${sibling})` });
    assert.deepEqual(fromOutside.map((entry) => entry.source), ['browser', 'browser'], JSON.stringify(fromOutside));
    assert.equal(fromOutside[0].final_url, cross);
    const crossRequest = requestsOf('/cross.jpg');
    assert.equal(crossRequest.length, 1);
    report.pageFileRequestHeaders = crossRequest[0].headers;
    assert.equal(crossRequest[0].headers.referer, `http://${SHOP}:${site.address().port}/`, 'initiatorDomains with the extension id did not match');
    assert.equal(crossRequest[0].headers.cookie, undefined, 'a cookie went to another site');
    const siblingRequest = requestsOf('/sibling.jpg');
    assert.equal(siblingRequest.length, 1);
    assert.equal(siblingRequest[0].headers.referer, `http://${SHOP}:${site.address().port}/`);
    assert.match(siblingRequest[0].headers.cookie ?? '', /session=shop/, 'the domain of the same site got no cookie');
    assert.ok(uploadOf(fromOutside[0]).body.equals(bytesOf('/cross.jpg')));
    assert.deepEqual(await rules(), [], 'a Referer rule outlived its answer');

    // While a rule stands, the request of a tab to the same address keeps its own
    // Referer: the rule names the worker's request only.
    const heldPath = '/held-rule.jpg';
    const heldUrl = at(CDN, heldPath);
    const clipOrigin = `http://clip.mine-route.test:${site.address().port}/`;
    await planned({ document_url: `${clipOrigin}page`, body: `![a](${heldUrl})` });
    const heldCollection = collected({ document_url: `${clipOrigin}page`, body: `![a](${heldUrl})` });
    await arrived(heldPath);
    assert.equal((await rules()).length, 1, 'no rule while the request runs');
    const secondArrived = new Promise((resolve) => {
      const check = setInterval(() => {
        if (requestsOf(heldPath).length >= 2) {
          clearInterval(check);
          resolve();
        }
      }, 20);
    });
    await page.evaluate((address) => { new Image().src = address; }, heldUrl);
    await secondArrived;
    assert.equal(requestsOf(heldPath)[0].headers.referer, clipOrigin);
    assert.equal(requestsOf(heldPath)[1].headers.referer, `http://${SHOP}:${site.address().port}/`, 'the rule changed the request of a tab');
    for (const respond of held.splice(0)) respond();
    assert.equal((await heldCollection)[0].source, 'browser');

    // A 429 names its wait, and closes the host for the next files of this Save;
    // a web page is not the file; a 404 is reported.
    const limited = [at(CDN, '/limited.jpg'), at(CDN, '/limited-next.jpg')];
    const limitedRequest = { document_url: pageUrl, body: limited.map((url) => `![a](${url})`).join('\n\n') };
    const limitedPlan = await planned(limitedRequest);
    writeFileSync(planPath, JSON.stringify({ ...limitedPlan, parallel: 1, per_domain: 1 }));
    const refusals = await collected(limitedRequest);
    assert.deepEqual(refusals, [
      { url: limited[0], status: 429, retry_after: 600 },
      { url: limited[1], failure: 'host_limited', retry_after: 600 },
    ]);
    assert.equal(requestsOf('/limited-next.jpg').length, 0, 'a closed host was asked');
    const failing = [at(FILES, '/robot.jpg'), at(FILES, '/gone.jpg')];
    const failingRequest = { document_url: pageUrl, body: failing.map((url) => `![a](${url})`).join('\n\n') };
    await planned(failingRequest);
    assert.deepEqual(await collected(failingRequest), [
      { url: failing[0], failure: 'not_a_file' },
      { url: failing[1], status: 404 },
    ]);

    // A request of the page redirected to another domain is refused by the
    // browser; the worker asks from outside, and the file costs two requests.
    const moved = at(SHOP, '/moved.jpg');
    await planned({ document_url: pageUrl, body: `![a](${moved})` });
    const [afterRedirect] = await collected({ document_url: pageUrl, body: `![a](${moved})` });
    assert.equal(afterRedirect.source, 'browser', JSON.stringify(afterRedirect));
    assert.equal(afterRedirect.final_url, at(CDN, '/target.jpg'));
    assert.equal(requestsOf('/moved.jpg').length, 2);
    assert.equal(requestsOf('/target.jpg').length, 1);
    report.pageFileRedirectHeaders = requestsOf('/target.jpg')[0].headers;
    assert.equal(requestsOf('/target.jpg')[0].headers.referer, undefined, 'the rule of the first address reached the next hop');
    assert.equal(requestsOf('/target.jpg')[0].headers.cookie, undefined, 'a redirect carried a cookie to another site');

    // A file of the same site that redirects to another: its cookies stay on the
    // site of the clip's page. Where the page's address leads is not the page's
    // to decide with the person's login (Б6).
    const siblingMoved = at(FILES, '/sibling-moved.jpg');
    await planned({ document_url: pageUrl, body: `![a](${siblingMoved})` });
    const [afterSiblingRedirect] = await collected({ document_url: pageUrl, body: `![a](${siblingMoved})` });
    assert.equal(afterSiblingRedirect.source, 'browser', JSON.stringify(afterSiblingRedirect));
    assert.equal(afterSiblingRedirect.final_url, at(CDN, '/sibling-target.jpg'));
    assert.match(requestsOf('/sibling-moved.jpg')[0].headers.cookie ?? '', /session=shop/);
    assert.equal(requestsOf('/sibling-moved.jpg')[1].headers.cookie, undefined);
    assert.equal(requestsOf('/sibling-target.jpg').length, 1);
    assert.equal(requestsOf('/sibling-target.jpg')[0].headers.cookie, undefined, 'a redirect of the same site carried a cookie to another');

    // The clipper closes in the middle: the requests stop and the uploads go.
    const closingPath = '/held-closing.jpg';
    const closingRequest = { document_url: pageUrl, body: `![a](${shown})\n\n![b](${at(CDN, closingPath)})` };
    await planned(closingRequest);
    const uploadsBefore = uploads.length;
    await clipper.evaluate((message) => {
      globalThis.closingPort = chrome.runtime.connect({ name: `mine-page-files:${crypto.randomUUID()}` });
      globalThis.closingPort.postMessage(message);
    }, start(closingRequest));
    await arrived(closingPath);
    const uploadedFirst = uploads.slice(uploadsBefore);
    assert.equal(uploadedFirst.length, 1, 'the file of the cache was not uploaded first');
    await clipper.evaluate(() => globalThis.closingPort.disconnect());
    const discards = () => readFileSync(discardsPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const deadline = Date.now() + 5_000;
    while (discards().length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(discards().map((request) => request.upload_ids), [[uploadedFirst[0].uploadId]]);
    assert.equal(discards()[0].vault_path, '/smoke-space');
    assert.deepEqual(await rules(), [], 'the rule of a stopped request stayed');
    held.splice(0);

    // `done` without `keep`: the clipper closed before its Save, and the uploads go.
    const droppedRequest = { document_url: pageUrl, body: `![a](${below})` };
    await planned(droppedRequest);
    const dropped = await clipper.evaluate((message) => new Promise((resolve) => {
      const port = chrome.runtime.connect({ name: `mine-page-files:${crypto.randomUUID()}` });
      port.onMessage.addListener((answer) => {
        if (answer.kind === 'done') {
          port.disconnect();
          resolve(answer.browser_files);
        }
      });
      port.postMessage(message);
    }), start(droppedRequest));
    const droppedDeadline = Date.now() + 5_000;
    while (discards().length < 2 && Date.now() < droppedDeadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(discards()[1].upload_ids, [dropped[0].upload_id]);

    // The worker restarts in the middle: the port closes, the clipper goes on
    // with what it has, and the new worker takes away the rule of the old one.
    const restartPath = '/held-restart.jpg';
    const restartRequest = { document_url: pageUrl, body: `![a](${at(CDN, restartPath)})` };
    await planned(restartRequest);
    const interrupted = collected(restartRequest);
    await arrived(restartPath);
    assert.equal((await rules()).length, 1);
    await restartWorker(clipper, browser);
    assert.equal(await interrupted, null, 'the port of a collection outlived its worker');
    await pollUntil(async () => ((await rules()).length === 0 ? true : undefined), 'the rule of the old worker to go');
    const afterRestartRequest = { document_url: pageUrl, body: `![a](${cross})` };
    await planned(afterRestartRequest);
    const [afterRestart] = await collected(afterRestartRequest);
    assert.ok(afterRestart.upload_id || afterRestart.status, JSON.stringify(afterRestart));
    assert.deepEqual(await rules(), []);

    // ── The browser folder (Б13): the same route, no helper, the same result. ──
    // Its folder is OPFS: the system folder stays with the live acceptance.
    const FOLDER_SHOP = 'shop.example.com';
    const FOLDER_SIBLING = 'files.example.com';
    const FOLDER_CDN = 'cdn.example.net';
    const folderPage = await browser.newPage();
    const folderPageUrl = at(FOLDER_SHOP, '/folder/page.html');
    await folderPage.goto(folderPageUrl);
    await folderPage.waitForFunction(() => document.images[0]?.complete && document.images[0].naturalWidth >= 0);
    const cdnCookie = await browser.newPage();
    await cdnCookie.goto(at(FOLDER_CDN, '/cookie'));
    await cdnCookie.close();
    const folderTab = await clipper.evaluate(async (address) =>
      (await chrome.tabs.query({})).find((tab) => tab.url === address)?.id ?? null, folderPageUrl);
    assert.equal(typeof folderTab, 'number');

    // A journal of the database's second version, with one medium and its bytes,
    // is read to its end after the upgrade. An earlier build wrote it in the
    // names of save protocol 1, and the clipper of this build resumes it in
    // those of protocol 2 (SPEC_ELEMENT_NAMING.md, ЭН-Т12).
    const oldEntry = await workerNow().evaluate(async () => {
      await new Promise((resolve, reject) => {
        const removal = indexedDB.deleteDatabase('mine-standalone');
        removal.onsuccess = resolve;
        removal.onerror = () => reject(removal.error);
      });
      const earlier = globalThis.MineLegacyNames.toSaveProtocol1;
      const fingerprint = await globalThis.MineCore.call({ op: 'fingerprint', value: JSON.stringify({ kind: 'capture', request: earlier({ frontmatter_type: 'image', title: 'Old' }) }) });
      const bytes = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: 'image/jpeg' });
      const toHex = (buffer) => Array.from(new Uint8Array(buffer), (n) => n.toString(16).padStart(2, '0')).join('');
      const markdown = '---\nsaved_at: 2026-08-31T12:00:00Z\n---\n# Old';
      const digest = async (data) => toHex(await crypto.subtle.digest('SHA-256', data));
      const db = await new Promise((resolve, reject) => {
        const opening = indexedDB.open('mine-standalone', 2);
        opening.onupgradeneeded = () => {
          for (const name of ['vault', 'bindings', 'operations']) opening.result.createObjectStore(name);
        };
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
      });
      const record = earlier({ id: 'old-entry', binding: 'pending', fingerprint, kind: 'capture', phase: 'prepared',
        layout: { elements: 'Elements', media: 'Media', collections: 'Collections' }, newSpace: true,
        slug: 'Elements/Old', frontmatter_type: 'image', markdown, hash: await digest(new TextEncoder().encode(markdown)),
        media: { blob: bytes, extension: 'jpg', hash: await digest(await bytes.arrayBuffer()), path: 'Media/Old.jpg' } });
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['operations'], 'readwrite');
        tx.objectStore('operations').put(record, 'old-entry');
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      const adapter = globalThis.MineStandaloneVault;
      await adapter.storeDirectoryHandle(await navigator.storage.getDirectory());
      const status = await adapter.getStandaloneStatus();
      const upgraded = await new Promise((resolve, reject) => {
        const opening = indexedDB.open('mine-standalone');
        opening.onsuccess = () => {
          const found = { version: opening.result.version, stores: [...opening.result.objectStoreNames].sort() };
          opening.result.close();
          resolve(found);
        };
        opening.onerror = () => reject(opening.error);
      });
      await new Promise((resolve, reject) => {
        const opening = indexedDB.open('mine-standalone');
        opening.onsuccess = () => {
          const tx = opening.result.transaction(['operations'], 'readwrite');
          tx.objectStore('operations').put({ ...record, binding: status.bindingId }, 'old-entry');
          tx.oncomplete = () => { opening.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        opening.onerror = () => reject(opening.error);
      });
      const lookup = await adapter.lookupOperation('old-entry', status.bindingId);
      const reply = await adapter.saveStandaloneElement({ operation_id: 'old-entry', frontmatter_type: 'image', title: 'Old', operation_mode: 'resume' });
      return { status, upgraded, lookup, reply };
    });
    assert.equal(oldEntry.status.permission, 'granted');
    assert.deepEqual(oldEntry.upgraded, { version: 3, stores: ['bindings', 'operations', 'page_files', 'vault'] });
    assert.equal(oldEntry.lookup.resumable, true);
    assert.equal(oldEntry.reply.outcome, 'committed', JSON.stringify(oldEntry.reply));
    const bindingId = oldEntry.status.bindingId;

    const fileBytes = (path) => workerNow().evaluate(async (place) => {
      let directory = await navigator.storage.getDirectory();
      const parts = place.split('/');
      for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part);
      const file = await (await directory.getFileHandle(parts.at(-1))).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    }, path).then((bytes) => Buffer.from(bytes));
    const keptFiles = () => workerNow().evaluate(() => new Promise((resolve, reject) => {
      const opening = indexedDB.open('mine-standalone');
      opening.onsuccess = () => {
        const keys = opening.result.transaction(['page_files']).objectStore('page_files').getAllKeys();
        keys.onsuccess = () => { opening.result.close(); resolve(keys.result); };
        keys.onerror = () => reject(keys.error);
      };
      opening.onerror = () => reject(opening.error);
    }));
    const folderStart = (request) => ({ kind: 'start', executor: 'browser', image_url: null, video_posters: null, ...request,
      document_url: folderPageUrl, tab_id: folderTab, upload_port: null, upload_token: null, vault_path: null });
    const collectedForFolder = (request) => clipper.evaluate((message) => new Promise((resolve) => {
      const port = chrome.runtime.connect({ name: `mine-page-files:${crypto.randomUUID()}` });
      port.onMessage.addListener((answer) => {
        if (answer.kind !== 'done') return;
        port.postMessage({ kind: 'keep' });
        port.disconnect();
        resolve(answer.browser_files);
      });
      port.onDisconnect.addListener(() => resolve(null));
      port.postMessage(message);
    }), folderStart(request));
    const savedOnPort = (payload) => clipper.evaluate((request) => new Promise((resolve) => {
      const port = chrome.runtime.connect({ name: `mine-standalone-save:${crypto.randomUUID()}` });
      port.onMessage.addListener((message) => {
        if (message.kind !== 'done') return;
        port.disconnect();
        resolve(message.response);
      });
      port.onDisconnect.addListener(() => resolve(null));
      port.postMessage({ kind: 'start', payload: request });
    }), payload);
    const clip = (operation, extra) => ({ operation_id: operation, binding_id: bindingId, executor_id: 'browser', frontmatter_type: 'article',
      url: folderPageUrl, tags: [], saved_at: '2026-11-06T12:00:00', ...extra });

    const pictures = {
      shown: at(FOLDER_SHOP, '/folder/shown.jpg'),
      below: at(FOLDER_SHOP, '/folder/below.jpg'),
      cross: at(FOLDER_CDN, '/folder/cross.jpg'),
      sibling: at(FOLDER_SIBLING, '/folder/sibling.jpg'),
      flaky: at(FOLDER_SIBLING, '/folder/flaky.jpg'),
      gone: at(FOLDER_CDN, '/gone.jpg'),
      robot: at(FOLDER_CDN, '/robot.jpg'),
    };
    assert.equal(requestsOf('/folder/shown.jpg').length, 1);
    const folderBody = Object.entries(pictures).map(([name, url]) => `![${name}](${url})`).join('\n\n');
    const entries = await collectedForFolder({ body: folderBody });
    assert.deepEqual(entries.map((entry) => entry.source ?? entry.status ?? entry.failure),
      ['cache', 'page', 'browser', 'browser', 'browser', 404, 'not_a_file'], JSON.stringify(entries));
    assert.equal(requestsOf('/folder/shown.jpg').length, 1, 'the site was asked for a file of the cache');
    assert.equal(requestsOf('/folder/below.jpg').length, 1);
    assert.equal(requestsOf('/folder/below.jpg')[0].headers.referer, folderPageUrl);
    assert.match(requestsOf('/folder/below.jpg')[0].headers.cookie ?? '', /session=shop/);
    const folderOrigin = `http://${FOLDER_SHOP}:${site.address().port}/`;
    assert.equal(requestsOf('/folder/cross.jpg').length, 1);
    assert.equal(requestsOf('/folder/cross.jpg')[0].headers.referer, folderOrigin);
    assert.equal(requestsOf('/folder/cross.jpg')[0].headers.cookie, undefined, 'a cookie went to another site');
    assert.equal(requestsOf('/folder/sibling.jpg')[0].headers.referer, folderOrigin);
    assert.match(requestsOf('/folder/sibling.jpg')[0].headers.cookie ?? '', /session=shop/, 'the domain of the same site got no cookie');
    assert.equal(requestsOf('/folder/flaky.jpg').length, 3, 'a 503 is asked for three times in a browser folder');
    assert.deepEqual(await rules(), [], 'a Referer rule outlived its answer');
    assert.equal((await keptFiles()).length, 5);

    const requestsBefore = seen.length;
    const article = await savedOnPort(clip('folder-article', { title: 'Folder clip', body: folderBody, browser_files: entries }));
    assert.equal(article.outcome, 'committed', JSON.stringify(article));
    assert.equal(seen.length, requestsBefore, 'the Save asked the site again');
    assert.deepEqual(article.remote_media, [
      { url: pictures.gone, kind: 'image', reason: 'download_failed' },
      { url: pictures.robot, kind: 'image', reason: 'download_failed' },
    ]);
    assert.deepEqual(article.media_reasons, [
      { url: pictures.gone, reason: `${FOLDER_CDN} did not give the file (HTTP 404).` },
      { url: pictures.robot, reason: `${FOLDER_CDN} did not give the file: the answer is a web page.` },
    ]);
    for (const [index, name] of ['shown', 'below', 'cross', 'sibling', 'flaky'].entries()) {
      const path = new URL(pictures[name]).pathname;
      assert.ok((await fileBytes(`Media/Folder clip (image ${index + 1}).jpg`)).equals(bytesOf(path)), `the file of ${name} differs`);
    }
    const folderNote = (await fileBytes('Elements/Folder clip.md')).toString('utf8');
    for (const [index, name] of ['shown', 'below', 'cross', 'sibling', 'flaky'].entries()) {
      assert.ok(folderNote.includes(`![[Folder clip (image ${index + 1}).jpg|${name}]]`), folderNote);
      assert.ok(!folderNote.includes(pictures[name]), `${name} stayed a link`);
    }
    assert.ok(folderNote.includes(`![gone](${pictures.gone})`), folderNote);
    assert.deepEqual(await keptFiles(), [], 'the kept files outlived the receipt');
    assert.deepEqual(await savedOnPort(clip('folder-article', { title: 'Folder clip', body: folderBody, browser_files: entries })), article, 'the receipt does not repeat its answer');

    // The picture of a video element is its thumbnail; a link without its preview is saved.
    const preview = at(FOLDER_CDN, '/folder/preview.jpg');
    const previewEntries = await collectedForFolder({ body: '', image_url: preview });
    const video = await savedOnPort(clip('folder-video', { frontmatter_type: 'video', title: 'Folder video', body: '', image_url: preview, browser_files: previewEntries }));
    assert.equal(video.outcome, 'committed', JSON.stringify(video));
    assert.match((await fileBytes('Elements/Folder video.md')).toString('utf8'), /thumbnail: .*Folder video\.jpg/);
    const brokenPreview = at(FOLDER_CDN, '/gone.jpg');
    const brokenEntries = await collectedForFolder({ body: 'Text', image_url: brokenPreview });
    const link = await savedOnPort(clip('folder-link', { frontmatter_type: 'link', title: 'Folder link', body: 'Text', image_url: brokenPreview, browser_files: brokenEntries }));
    assert.equal(link.outcome, 'committed', JSON.stringify(link));
    assert.equal(link.warning, `${FOLDER_CDN} did not give the file (HTTP 404).`);
    // A picture element without its file is not saved, and names why.
    const picture = await savedOnPort(clip('folder-picture', { frontmatter_type: 'image', title: 'Folder picture', body: '', image_url: brokenPreview, browser_files: brokenEntries }));
    assert.equal(picture.terminal_rejected, true, JSON.stringify(picture));
    assert.equal(picture.error, `${FOLDER_CDN} did not give the file (HTTP 404).`);

    // The shipped Save button, not a hand-written request: the clipper window
    // collects on its port, fixes the operation and saves on its own port.
    await workerNow().evaluate(async (binding) => {
      await chrome.storage.local.set({ mineSaveDestination: { executor: 'browser', bindingId: binding } });
    }, bindingId);
    const fromButton = at(FOLDER_CDN, '/folder/from-button.jpg');
    const buttonSource = await browser.newPage();
    await buttonSource.goto('about:blank');
    const buttonOpened = browser.waitForEvent('page', { timeout: 15_000 });
    await workerNow().evaluate(async (post) => {
      const tab = (await chrome.tabs.query({})).filter((candidate) => candidate.url === 'about:blank').at(-1);
      if (!tab) throw new Error('No source tab for the clipper window');
      await openClipperUi(tab, { preloaded: post });
    }, {
      metadata: { url: folderPageUrl, documentUrl: folderPageUrl, title: 'Folder button', description: null, image: null, author: null, ogType: 'article',
        favicon: null, selection: '', detectedType: 'article', isArticle: true },
      article: { title: 'Folder button', content: `Text.\n\n![from the button](${fromButton})`, byline: null, excerpt: null },
    });
    const buttonWindow = await buttonOpened;
    await buttonWindow.waitForURL(/\/dist\/index\.html/, { timeout: 15_000 });
    try {
      await buttonWindow.getByRole('button', { name: 'Save', exact: true }).click({ timeout: 15_000 });
      await buttonWindow.locator('[data-clipper-saved]').waitFor({ state: 'visible', timeout: 15_000 });
    } catch (error) {
      throw new Error(`Save into a browser folder through the button: ${await buttonWindow.locator('body').innerText()}`, { cause: error });
    }
    assert.equal(requestsOf('/folder/from-button.jpg').length, 1);
    const buttonNote = (await fileBytes('Elements/Folder button.md')).toString('utf8');
    assert.ok(buttonNote.includes('![[Folder button (image 1).jpg|from the button]]'), buttonNote);
    assert.ok((await fileBytes('Media/Folder button (image 1).jpg')).equals(bytesOf('/folder/from-button.jpg')));
    assert.deepEqual(await keptFiles(), [], 'the kept files of the button outlived the receipt');
    await buttonWindow.close();
    await buttonSource.close();
    await workerNow().evaluate(async () => chrome.storage.local.remove(['mineSaveDestination']));

    // The clipper closes in the middle of a collection: the requests stop and the
    // kept files go.
    const folderClosing = '/held-folder-closing.jpg';
    await clipper.evaluate((message) => {
      globalThis.folderClosingPort = chrome.runtime.connect({ name: `mine-page-files:${crypto.randomUUID()}` });
      globalThis.folderClosingPort.postMessage(message);
    }, folderStart({ body: `![a](${pictures.shown})\n\n![b](${at(FOLDER_CDN, folderClosing)})` }));
    await arrived(folderClosing);
    await pollUntil(async () => ((await keptFiles()).length === 1 ? true : undefined), 'the file of the cache to be kept');
    await clipper.evaluate(() => globalThis.folderClosingPort.disconnect());
    await pollUntil(async () => ((await keptFiles()).length === 0 ? true : undefined), 'the kept files of a closed clipper to go');
    assert.deepEqual(await rules(), [], 'the rule of a stopped request stayed');
    held.splice(0);

    // The worker stops in the middle of a collection: the port closes, the Save goes
    // with what it has, and an address nothing asked for stays a link.
    const folderRestart = '/held-folder-restart.jpg';
    const interruptedFolder = collectedForFolder({ body: `![a](${at(FOLDER_CDN, folderRestart)})` });
    await arrived(folderRestart);
    await restartWorker(clipper, browser);
    assert.equal(await interruptedFolder, null, 'the port of a collection outlived its worker');
    held.splice(0);
    const unasked = at(FOLDER_CDN, folderRestart);
    const withoutFile = await savedOnPort(clip('folder-unasked', { title: 'Folder unasked', body: `![a](${unasked})` }));
    assert.deepEqual(withoutFile.media_reasons, [{ url: unasked, reason: `${FOLDER_CDN} did not give the file: the browser did not ask for the file.` }]);

    // As the worker starts, a kept file older than a day goes unless a journal entry
    // or a fixed operation of the clipper names it.
    const dayAndMore = 25 * 60 * 60 * 1000;
    await workerNow().evaluate(async (age) => {
      const old = Date.now() - age;
      const blob = new Blob(['bytes']);
      await new Promise((resolve, reject) => {
        const opening = indexedDB.open('mine-standalone');
        opening.onsuccess = () => {
          const tx = opening.result.transaction(['page_files', 'operations'], 'readwrite');
          for (const id of ['orphan', 'in-journal', 'in-clipper']) tx.objectStore('page_files').put({ id, url: 'https://cdn.example.net/x.jpg', blob, size: blob.size, hash: 'x', stored_at: old }, id);
          tx.objectStore('page_files').put({ id: 'young', url: 'https://cdn.example.net/y.jpg', blob, size: blob.size, hash: 'y', stored_at: Date.now() }, 'young');
          tx.objectStore('operations').put({ id: 'open-entry', binding: 'x', fingerprint: 'x', phase: 'media_publishing', uploads: ['in-journal'] }, 'open-entry');
          tx.oncomplete = () => { opening.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        opening.onerror = () => reject(opening.error);
      });
      await chrome.storage.local.set({ 'minePendingSaveOperation:fixed': { payload: { browser_files: [{ url: 'https://cdn.example.net/x.jpg', upload_id: 'in-clipper' }] } } });
    }, dayAndMore);
    await restartWorker(clipper, browser);
    await pollUntil(async () => (!(await keptFiles()).includes('orphan') ? true : undefined), 'an old file nothing names to go');
    assert.deepEqual((await keptFiles()).sort(), ['in-clipper', 'in-journal', 'young']);
    await clipper.evaluate(() => chrome.storage.local.remove('minePendingSaveOperation:fixed'));
    report.browserFolderRoute = 'OPFS-not-OS-folder';
  } finally {
    await browser?.close();
    await closedServer(site);
    await closedServer(uploadServer);
    // Allocated above for this check only, never a user profile or helper.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// Pages on disk and a record past 10 MB (SPEC_DEEP_AUDIT.md, Е3.8, Е3.12,
// Е3.19). The overlay on an HTML page on disk has its stylesheet: the page
// may read it. An SVG page cannot hold the overlay, and the clipper opens as
// its window instead of not at all. Local storage keeps a record past its
// 10 MB quota: the journal of a save keeps the screenshot it sends.
async function checkPagesOnDiskAndLargeRecords(worker) {
  const pages = mkdtempSync(join(tmpdir(), 'mine-clipper-pages-on-disk-'));
  try {
    writeFileSync(join(pages, 'page.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Page on disk</title></head><body><p>A page on disk.</p></body></html>');
    writeFileSync(join(pages, 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="100" height="100" fill="red"/></svg>');
    const open = (name) => worker.evaluate(async (fileName) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url?.startsWith('file://') && candidate.url.endsWith(`/${fileName}`));
      if (!tab) throw new Error(`No tab for ${fileName}`);
      await chrome.tabs.update(tab.id, { active: true });
      return openClipperUi(tab);
    }, name);

    const page = await context.newPage();
    await page.goto(`file://${join(pages, 'page.html')}`);
    assert.equal(await open('page.html'), 'overlay');
    await page.locator('[data-mine-clipper-panel]').waitFor({ state: 'visible', timeout: 15_000 });
    const css = await page.evaluate(() => document.querySelector('[data-mine-clipper-overlay]')?.shadowRoot?.querySelector('style')?.textContent ?? '');
    assert.ok(css.includes('--foreground'), 'the overlay on a page on disk opened without its stylesheet');
    await page.locator('[data-mine-clipper-overlay]').getByRole('button', { name: 'Close', exact: true }).first().click();
    await page.close();

    const drawing = await context.newPage();
    await drawing.goto(`file://${join(pages, 'drawing.svg')}`);
    const clipperWindow = context.waitForEvent('page', { timeout: 15_000 });
    assert.equal(await open('drawing.svg'), 'window');
    const popup = await clipperWindow;
    await popup.waitForURL(/\/dist\/index\.html/, { timeout: 15_000 });
    await popup.close();
    await drawing.close();

    const large = await worker.evaluate(async () => {
      const key = 'mineSmokeLargeRecord';
      try {
        await chrome.storage.local.set({ [key]: 'x'.repeat(11 * 1024 * 1024) });
        return { ok: true, bytes: await chrome.storage.local.getBytesInUse(key) };
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      } finally {
        await chrome.storage.local.remove(key);
      }
    });
    assert.equal(large.ok, true, `local storage refused a record past 10 MB: ${large.error}`);
    assert.ok(large.bytes > 10 * 1024 * 1024);
  } finally {
    rmSync(pages, { recursive: true, force: true });
  }
}

// A feed of X with two posts, in the markup of a list feed as measured on
// 11.10.2026 (extension/lib/xFeed.fixtures.ts), served in place of x.com: the
// page's content script puts the Mine button in each post's header
// (SPEC_CLIPPER.md, «Кнопка Mine в ленте X»). Syndication answers the post a
// button reads, since no feed of the page delivered it (rule 6). It answers
// the way the real service does (checked on x.com and with curl 13.10.2026):
// only to the origin of X's embed widget, so the browser refuses its answer
// to a page of x.com, a content script's request included, on CORS.
const X_POSTS = [{ id: '2001', text: 'Smoke post 2001' }, { id: '2002', text: 'Smoke post 2002' }];
const SYNDICATION_ALLOWED_ORIGIN = 'https://platform.twitter.com';
const X_POST_UNAVAILABLE = "Mine couldn't read this post here. Open the post and save it from its page.";
const X_HEADER_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" class="r-4qtqp9"><g><path d="M3 12c0-1.1.9-2 2-2"></path></g></svg>';

function xElement({ id, text }) {
  const status = `/smokeposter/status/${id}`;
  const name = '<div data-testid="User-Name"><div><a href="/smokeposter" role="link"><span>Smoke Poster</span></a></div>'
    + `<div><a href="/smokeposter" role="link"><span>@smokeposter</span></a><a href="${status}" role="link"><time datetime="2026-10-13T10:00:00.000Z">1h</time></a></div></div>`;
  const grok = '<div class="css-175oi2r r-grok-box"><button aria-label="Grok actions" role="button" class="css-175oi2r r-grok" type="button">'
    + `<div dir="ltr" class="css-146c3p1">${X_HEADER_ICON}</div></button></div>`;
  const caret = '<div class="css-175oi2r r-1awozwy r-6koalj r-18u37iz"><div><div class="css-175oi2r r-18u37iz r-1h0z5md">'
    + '<button aria-label="More" role="button" class="css-175oi2r r-1777fci" data-testid="caret" type="button">'
    + `<div dir="ltr" class="css-146c3p1"><div class="css-175oi2r r-xoduu5"><div class="css-175oi2r r-1niwhzg"></div>${X_HEADER_ICON}</div></div></button></div></div></div>`;
  const header = '<div class="css-175oi2r r-zl2h9q"><div class="css-175oi2r r-k4xj1c r-18u37iz r-1wtj0ep">'
    + `<div class="css-175oi2r r-1d09ksm"><div class="css-175oi2r r-1wbh5a2">${name}</div></div>`
    + `<div class="css-175oi2r r-1kkk96v"><div class="css-175oi2r r-1awozwy r-18u37iz">${grok}${caret}</div></div></div></div>`;
  return `<div data-testid="cellInnerDiv"><div><article role="article" tabindex="0" data-testid="tweet"><div>${header}</div>`
    + `<div data-testid="tweetText"><span>${text}</span></div></article></div></div>`;
}

const X_FEED_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Home / X</title></head>
<body><main>${X_POSTS.map(xElement).join('')}</main></body></html>`;

/// Serve the X feed and the syndication answers inside `browser`: no request
/// leaves the machine.
async function serveXFeed(browser) {
  await browser.route('https://x.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: X_FEED_PAGE }));
  await browser.route('https://cdn.syndication.twimg.com/**', (route) => {
    const headers = { 'access-control-allow-origin': SYNDICATION_ALLOWED_ORIGIN };
    const post = X_POSTS.find(({ id }) => new URL(route.request().url()).searchParams.get('id') === id);
    if (!post) return route.fulfill({ status: 404, headers, body: '' });
    return route.fulfill({ status: 200, contentType: 'application/json', headers,
      body: JSON.stringify({ __typename: 'Tweet', id_str: post.id, text: post.text,
        user: { screen_name: 'smokeposter', name: 'Smoke Poster' }, mediaDetails: [] }) });
  });
}

/// The clip an open overlay keeps for `postUrl`, as background holds it
/// (Р7), or `null` when none comes in time.
function keptClipOf(worker, postUrl) {
  return worker.evaluate(async (url) => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const session = await chrome.storage.session.get(null);
      const kept = Object.entries(session).find(([key, value]) => key.startsWith('mineOpenClip:') && value?.metadata?.url === url)?.[1];
      if (kept) return kept;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  }, postUrl);
}

// The Mine button of an X post no feed of its page delivered (SPEC_CLIPPER.md,
// «Кнопка Mine в ленте X», rule 6, 13.10.2026). The page world's cache is
// there and knows no post, so the post comes from the syndication service,
// which refuses the page of x.com the way the real one does. Background asks
// it by the extension's host permissions, and the clipper opens with the
// post's text, not with the reason it could not be read.
async function checkXPostWithoutPageCache(worker) {
  await serveXFeed(context);
  const feed = await context.newPage();
  try {
    await worker.evaluate(async () => {
      const status = await globalThis.MineStandaloneVault.getStandaloneStatus();
      await chrome.storage.local.set({ mineSaveDestination: { executor: 'browser', bindingId: status.bindingId } });
    });
    await feed.goto('https://x.com/home');
    const buttons = feed.locator('[data-mine-x-post]');
    await pollUntil(async () => (await buttons.count()) === X_POSTS.length || undefined, 'the feed did not get its Mine buttons');
    // The manifest's reader runs on X before any call: the buttons are its
    // (СП1).
    assert.deepEqual(await readerIn(worker, 'https://x.com/home'), { helpers: 'object', alive: true });
    const [post] = X_POSTS;
    assert.equal(await feed.evaluate((id) => globalThis.MineXThreadPage.post(id), post.id), null,
      'a feed of the page delivered the post');
    assert.equal(await feed.evaluate((id) => fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=0`)
      .then(() => 'answered', (error) => error.message), post.id), 'Failed to fetch', 'the service answered the page of x.com');

    await feed.evaluate(() => document.querySelector('[data-mine-x-post] button').click());
    const panel = feed.locator('[data-mine-clipper-panel]');
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    let shown = '';
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !shown.includes(post.text) && !shown.includes(X_POST_UNAVAILABLE)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      shown = await panel.textContent();
    }
    assert.ok(shown.includes(post.text) && !shown.includes(X_POST_UNAVAILABLE),
      `the Mine button did not open the clipper with the post: ${shown}`);
    const clip = await keptClipOf(worker, `https://x.com/smokeposter/status/${post.id}`);
    assert.ok(clip && JSON.stringify(clip).includes(post.text), `the clip lacks the post: ${JSON.stringify(clip).slice(0, 2000)}`);
    await panel.getByRole('button', { name: 'Close', exact: true }).first().click({ timeout: 5_000 });
    await panel.waitFor({ state: 'detached', timeout: 5_000 });
  } finally {
    await feed.close();
    await worker.evaluate(async () => chrome.storage.local.remove(['mineSaveDestination']));
    await context.unroute('https://x.com/**');
    await context.unroute('https://cdn.syndication.twimg.com/**');
  }
}

// A post of X's feed, delivered by the feed response the page reads after the
// extension's reload; the syndication service has no answer for it.
const X_FEED_POST = { id: '2003', text: 'Smoke feed post 2003' };
const X_FEED_RESPONSE = { data: { home: { home_timeline_urt: { instructions: [{ type: 'TimelineAddEntries', entries: [{
  entryId: `tweet-${X_FEED_POST.id}`,
  content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: { result: {
    __typename: 'Tweet', rest_id: X_FEED_POST.id,
    core: { user_results: { result: { rest_id: '77', core: { screen_name: 'smokeposter', name: 'Smoke Poster' } } } },
    legacy: { id_str: X_FEED_POST.id, full_text: X_FEED_POST.text, entities: {} },
  } } } },
}] }] } } } };

// A tab of X open while the extension did not run, the way a tab open before
// its install is: no script of the extension is in it, its page world has no
// post cache (13.10.2026). The reload of the extension puts the content
// scripts of the manifest into it, those of the page world among them
// (SPEC_CLIPPER.md, К4, «Открытые страницы после перезагрузки»): the feeds
// the page reads from then on fill the cache, and the Mine button reads its
// post from there. Runs on a copy in its own profile.
async function checkXPageWorldAfterReload() {
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-x-reload-'));
  const installed = join(sandbox, 'extension');
  const profile = join(sandbox, 'profile');
  let browser;
  try {
    cpSync(extension, installed, { recursive: true });
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${installed}`, `--load-extension=${installed}`],
    });
    let worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    await enableDeveloperMode(browser);
    const settings = await browser.newPage();
    await settings.goto('chrome://extensions');
    const setEnabled = (enabled) => settings.evaluate(async ([id, on]) => {
      await chrome.management.setEnabled(id, on);
      return (await chrome.management.get(id)).enabled;
    }, [extensionId, enabled]);
    assert.equal(await setEnabled(false), false);

    await serveXFeed(browser);
    await browser.route('https://x.com/i/api/graphql/**', (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(X_FEED_RESPONSE) }));
    const feed = await browser.newPage();
    await feed.goto('https://x.com/home');
    const pageState = () => feed.evaluate(() => ({ cache: typeof globalThis.MineXThreadPage?.post,
      buttons: document.querySelectorAll('[data-mine-x-post]').length }));

    const started = browser.waitForEvent('serviceworker', { timeout: 15_000, predicate: (candidate) => candidate.url() === workerUrl });
    started.catch(() => undefined);
    assert.equal(await setEnabled(true), true);
    worker = await started;
    // Turning the extension on puts nothing into the open tab.
    assert.deepEqual(await pageState(), { cache: 'undefined', buttons: 0 });

    const reloaded = browser.waitForEvent('serviceworker', { timeout: 15_000, predicate: (candidate) => candidate.url() === workerUrl });
    reloaded.catch(() => undefined);
    await worker.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 50); });
    worker = await reloaded;
    let state;
    const deadline = Date.now() + 10_000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 100));
      state = await pageState();
    } while (Date.now() < deadline && !(state.cache === 'function' && state.buttons === X_POSTS.length));
    assert.deepEqual(state, { cache: 'function', buttons: X_POSTS.length },
      'the tab of X open before the reload did not get the scripts of the page world and of the content script');

    // X reads the next part of its feed and shows its post.
    await feed.evaluate(() => fetch('/i/api/graphql/smoke/HomeTimeline').then((response) => response.json()));
    await feed.evaluate((html) => document.querySelector('main').insertAdjacentHTML('beforeend', html), xElement(X_FEED_POST));
    await pollUntil(async () => (await pageState()).buttons === X_POSTS.length + 1 || undefined, 'the post of the feed got no Mine button');
    assert.equal((await feed.evaluate((id) => globalThis.MineXThreadPage.post(id), X_FEED_POST.id))?.text, X_FEED_POST.text,
      'the cache of the page world did not read the feed');
    await feed.evaluate((id) => document.querySelector(`article:has(a[href$="/status/${id}"]) [data-mine-x-post] button`).click(), X_FEED_POST.id);
    await feed.locator('[data-mine-clipper-panel]').waitFor({ state: 'visible', timeout: 15_000 });
    // No space is chosen in this profile, so the panel shows no preview; the
    // clip the overlay hands to the worker shows what it opened with (Р7).
    const clip = await keptClipOf(worker, `https://x.com/smokeposter/status/${X_FEED_POST.id}`);
    const kept = JSON.stringify(clip);
    assert.ok(clip && kept.includes(X_FEED_POST.text) && !kept.includes(X_POST_UNAVAILABLE),
      `the Mine button did not open the clipper with the post of the feed: ${kept?.slice(0, 2000)}`);
  } finally {
    await browser?.close();
    // Allocated above for this check only, never a user profile or extension.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

const CORE_COMMAND = { op: 'layout', layout: { elements: '', media: '', collections: '' } };

/// One command through the worker's save core, its refusal as data.
function coreReply(worker) {
  return worker.evaluate(async (command) => {
    try {
      // The fields the command named: a layout written before part Ч8 came
      // back with the old key of the folder of elements too
      // (SPEC_ELEMENT_NAMING.md, ЭН5.1, ЭН6.3).
      const value = await globalThis.MineCore.call(command);
      return { ok: true, value: Object.fromEntries(Object.keys(command.layout).map((key) => [key, value[key]])) };
    } catch (error) {
      return { ok: false, code: error.code ?? null, message: String(error.message ?? error) };
    }
  }, CORE_COMMAND);
}

async function pollUntil(read, label) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out: ${label}`);
}

// A person's browser loads the copy through Load unpacked, which needs
// developer mode; without it the browser does not load an unpacked extension
// that reloads itself again, it disables it (К4).
async function enableDeveloperMode(browser) {
  const settings = await browser.newPage();
  await settings.goto('chrome://extensions');
  assert.equal(await settings.evaluate(async () => {
    await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
    return (await chrome.developerPrivate.getProfileConfiguration()).inDeveloperMode;
  }), true);
  await settings.close();
}

// Turn the copy at `staged` into the next build the way the extension build
// makes one: its own build identity, background and overlay, then its own
// version and worker wrapper (scripts/clipper-extension-payload.mjs). The
// background and the overlay mark the world they run in. `name` tells builds
// made one after another apart. With `newContentScript` the build also adds a
// file to the manifest's content scripts, before content.js, and its
// content.js needs that file: the update of 19.10.2026 added lib/pageTitle.js
// the same way.
function makeNextBuild(staged, { name = 'next', newContentScript = false } = {}) {
  const next = { buildId: createHash('sha256').update(`${report.runtimeIdentity.buildId}:${name}`).digest('hex'), commit: `${name}-commit` };
  writeFileSync(join(staged, 'dist/runtime-identity.json'), `${JSON.stringify(next)}\n`);
  writeFileSync(join(staged, 'dist/build-identity.js'), `globalThis.MineBuildIdentity = Object.freeze(${JSON.stringify(next)});\n`);
  writeFileSync(join(staged, 'background.js'),
    `${readFileSync(join(staged, 'background.js'), 'utf8')}\nglobalThis.MineNextBackground = true;\nglobalThis.__mineSmokeBackgroundBuild = ${JSON.stringify(name)};\n`);
  writeFileSync(join(staged, 'dist/overlay.js'),
    `${readFileSync(join(staged, 'dist/overlay.js'), 'utf8')}\n;globalThis.__mineSmokeOverlayBuild = ${JSON.stringify(next.buildId)};\n`);
  if (newContentScript) {
    const file = `lib/smoke-${name}.js`;
    writeFileSync(join(staged, file), `globalThis.__mineSmokeContentFile = ${JSON.stringify(name)};\n`);
    writeFileSync(join(staged, 'content.js'), `if (globalThis.__mineSmokeContentFile !== ${JSON.stringify(name)}) throw new Error("content.js without the new file of its build");\n`
      + `globalThis.__mineSmokeContentBuild = ${JSON.stringify(name)};\n${readFileSync(join(staged, 'content.js'), 'utf8')}`);
    const stagedManifest = JSON.parse(readFileSync(join(staged, 'manifest.json'), 'utf8'));
    const group = stagedManifest.content_scripts.find((candidate) => candidate.js.includes('content.js'));
    group.js.splice(group.js.indexOf('content.js'), 0, file);
    writeFileSync(join(staged, 'manifest.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`);
  }
  const version = extensionBuildVersion();
  const worker = stampExtensionBuild(staged, version);
  return { ...next, version, workerUrl: `chrome-extension://${extensionId}/${worker}` };
}

/// Replace the copy at `installed` with the next build the way an install
/// does: a new directory renamed into the same path.
function installNextBuild(sandbox, installed, options) {
  const staged = join(sandbox, 'next');
  cpSync(installed, staged, { recursive: true });
  const next = makeNextBuild(staged, options);
  const previous = mkdtempSync(join(sandbox, 'previous-'));
  renameSync(installed, join(previous, 'extension'));
  renameSync(staged, installed);
  return next;
}

/// Register, in `profile`, a disposable helper that reports the build of the
/// copy at `installed` the way the real one does (UPDATE_HELPER).
function registerUpdateHelper(sandbox, profile, installed) {
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const hostName = readFileSync(join(installed, 'background.js'), 'utf8').match(/const HOST_NAME = "([^"]+)";/)?.[1];
  assert.ok(hostName, 'packaged native host name is unavailable');
  const helper = join(sandbox, 'helper.mjs');
  writeFileSync(helper, UPDATE_HELPER);
  const launcher = join(sandbox, 'helper');
  writeFileSync(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(helper)} ${quote(join(installed, 'dist/runtime-identity.json'))} "$@"\n`, { mode: 0o700 });
  mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
  writeFileSync(join(profile, `NativeMessagingHosts/${hostName}.json`), JSON.stringify({
    name: hostName, description: 'Disposable Mine update acceptance', path: launcher,
    type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`],
  }));
}

// Chromium location of an extension added with Load unpacked.
const UNPACKED_LOCATION = 4;

function registeredLocation(profile) {
  for (const name of ['Secure Preferences', 'Preferences']) {
    const path = join(profile, 'Default', name);
    if (!existsSync(path)) continue;
    const location = JSON.parse(readFileSync(path, 'utf8'))?.extensions?.settings?.[extensionId]?.location;
    if (location !== undefined) return location;
  }
  return null;
}

// A browser restart runs the build on disk (SPEC_CLIPPER.md, К4, 13.10.2026).
// Chromium keeps the worker registered across restarts. It registers the
// worker again only when the manifest names another version than the one
// registered, and a new registration at the same script address keeps the old
// script. Each build therefore has its own version and its own worker file.
// The copy is registered as a person's browser holds it, Load unpacked (one
// reload turns the command-line load into that), and the browser restarts
// without any extension switch after the next build replaced the files.
async function checkBrowserRestartRunsBuildOnDisk() {
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-restart-'));
  const installed = join(sandbox, 'extension');
  const profile = join(sandbox, 'profile');
  let browser;
  try {
    cpSync(extension, installed, { recursive: true });
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${installed}`, `--load-extension=${installed}`],
    });
    let worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    await enableDeveloperMode(browser);
    const reloaded = browser.waitForEvent('serviceworker', { timeout: 15_000 });
    reloaded.catch(() => undefined);
    await worker.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 50); });
    worker = await reloaded;
    assert.equal(worker.url(), workerUrl);
    assert.equal(await worker.evaluate(() => globalThis.MineBuildIdentity?.buildId), report.runtimeIdentity.buildId);
    await browser.close();
    browser = undefined;
    assert.equal(registeredLocation(profile), UNPACKED_LOCATION, 'the copy is not registered as Load unpacked registers it');

    // The next build replaces the copy while the browser is closed, the way
    // an install does: a new directory renamed into the same path.
    const staged = join(sandbox, 'next');
    cpSync(installed, staged, { recursive: true });
    const next = makeNextBuild(staged);
    renameSync(installed, join(sandbox, 'previous'));
    renameSync(staged, installed);

    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    });
    worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    const running = await worker.evaluate(() => ({
      build: globalThis.MineBuildIdentity?.buildId ?? null,
      nextBackground: globalThis.MineNextBackground === true,
      version: chrome.runtime.getManifest().version,
    }));
    assert.deepEqual({ url: worker.url(), ...running },
      { url: next.workerUrl, build: next.buildId, nextBackground: true, version: next.version },
      'the restarted browser runs the background of another build than the one on disk');
  } finally {
    await browser?.close();
    // Allocated above for this check only, never a user profile or extension.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// An update replaces the extension files on disk while the browser keeps
// running the worker it loaded, across worker restarts too (SPEC_CLIPPER.md,
// К4, 12.10.2026). The worker compares the build written into its own code
// with the build the helper reports and reloads itself into the new one once
// no clipper is open. Nothing it reads from disk meanwhile is of the new
// build: its save core keeps its own binary, and a clipper opened then is
// opened by the worker of the new build after the reload. The pages open
// before get the content script of the new build, whose buttons replace the
// old ones (13.10.2026). Runs on a copy in its own profile: the checked
// extension, an installed Mine.app among them, is never changed.
async function checkUpdateReloadsWorker() {
  const journal = stageJournal();
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-update-'));
  const installed = join(sandbox, 'extension');
  const profile = join(sandbox, 'profile');
  let browser;
  try {
    cpSync(extension, installed, { recursive: true });
    registerUpdateHelper(sandbox, profile, installed);
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${installed}`, `--load-extension=${installed}`],
    });
    const devtools = await browser.browser().newBrowserCDPSession();
    await journal.follow(browser, devtools);
    let worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    await enableDeveloperMode(browser);
    const oldBuild = report.runtimeIdentity.buildId;
    // The shipped worker carries the build its identity file names.
    assert.equal(await worker.evaluate(() => globalThis.MineBuildIdentity?.buildId), oldBuild);
    const restartWithTransport = async () => {
      const transport = await browser.newPage();
      await transport.route('**/dist/assets/*', (route) => route.abort());
      await transport.goto(`chrome-extension://${extensionId}/dist/index.html`);
      try {
        return await restartWorker(transport, browser);
      } finally {
        await transport.close();
      }
    };

    // An X feed open before the update, with the Mine button of the build
    // that loaded it on each post.
    await serveXFeed(browser);
    const feed = await browser.newPage();
    await feed.goto('https://x.com/home');
    const xButtons = feed.locator('[data-mine-x-post]');
    await pollUntil(async () => (await xButtons.count()) === X_POSTS.length || undefined, 'the feed did not get its Mine buttons');
    await feed.evaluate(() => {
      for (const box of document.querySelectorAll('[data-mine-x-post]')) box.setAttribute('data-smoke-before-update', '');
    });
    // The save core of the running build is read once while the disk holds it.
    assert.deepEqual(await coreReply(worker), { ok: true, value: CORE_COMMAND.layout });

    // Another build replaces the copy the way an install does: a new
    // directory renamed into the same path. Its save core binary is not one,
    // so any read of it fails.
    const staged = join(sandbox, 'next');
    const previous = join(sandbox, 'previous');
    const binary = 'generated/save-core/mine_core_bg.wasm';
    cpSync(installed, staged, { recursive: true });
    const next = makeNextBuild(staged);
    writeFileSync(join(staged, binary), 'not the save core of any build');
    renameSync(installed, previous);
    renameSync(staged, installed);

    // A restarted worker still runs the code the browser loaded, while a file
    // read already answers the new copy: the cause of the 12.10.2026 failure.
    journal.note('next build installed, worker restarts');
    worker = await restartWithTransport();
    const restarted = await worker.evaluate(async () => ({
      running: globalThis.MineBuildIdentity?.buildId,
      nextBackground: globalThis.MineNextBackground === true,
      onDisk: (await (await fetch(chrome.runtime.getURL('dist/runtime-identity.json'))).json()).buildId,
    }));
    assert.deepEqual(restarted, { running: oldBuild, nextBackground: false, onDisk: next.buildId });

    // The glue of the running build gets the binary of its build, kept when
    // it was read, never the one on disk now (13.10.2026).
    assert.deepEqual(await coreReply(worker), { ok: true, value: CORE_COMMAND.layout },
      'the running save core read the binary of another build');
    // Without the kept binary the core refuses the one on disk, and the
    // reload into its build becomes pending.
    await worker.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase('mine-save-core');
      request.onsuccess = resolve;
      request.onblocked = resolve;
      request.onerror = () => reject(request.error);
    }));
    journal.note('kept core removed, worker restarts');
    worker = await restartWithTransport();
    // The close of the page that woke the worker makes it look for a pending
    // update a second later (К4); only the refusal below makes this one
    // pending. An opening later than that look found the worker reloading on
    // its own, or gone (29.11.2026). The check lets the look pass first, so
    // that the opening below is what reloads the worker.
    await waitForReloadCheck(worker);
    journal.note('reload check of the close passed');
    journal.note('core asked');
    const refused = await coreReply(worker);
    assert.equal(refused.code, 'extension_updated', JSON.stringify(refused));
    assert.equal((await worker.evaluate(() => chrome.storage.session.get('mineReloadPending'))).mineReloadPending, next.buildId);
    // The next build gets a working binary for what follows.
    cpSync(join(previous, binary), join(installed, binary));

    // The helper reports the installed build: the update is pending.
    journal.note('helper asked');
    const status = await worker.evaluate(() => sendNativeMessage({ action: 'get_status' }));
    assert.equal(status.extension_build_id, next.buildId, JSON.stringify(status));
    const pending = await pollUntil(async () => (await worker.evaluate(() => chrome.storage.session.get('mineReloadPending'))).mineReloadPending,
      'the old worker did not see the installed build');
    assert.equal(pending, next.buildId);

    // The clipper opened now would read the overlay of the next build: the
    // worker reloads into it first, and the worker of that build, under its
    // own wrapper, opens it.
    const reloaded = browser.waitForEvent('serviceworker', { timeout: 15_000, predicate: (candidate) => candidate.url() === next.workerUrl });
    // A failure below closes the browser under this wait; it reports nothing.
    reloaded.catch(() => undefined);
    journal.note('clipper opens');
    const opening = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://x.com/*' });
      return openClipperUi(tab);
    });
    assert.equal(opening, 'deferred', 'the running worker opened the overlay of another build');
    worker = await reloaded;
    const after = await worker.evaluate(async () => ({
      running: globalThis.MineBuildIdentity?.buildId,
      nextBackground: globalThis.MineNextBackground === true,
      reloadedFor: (await chrome.storage.local.get('mineReloadedFor')).mineReloadedFor,
    }));
    assert.deepEqual(after, { running: next.buildId, nextBackground: true, reloadedFor: next.buildId });
    const panel = feed.locator('[data-mine-clipper-panel]');
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    const pageWorld = () => worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://x.com/*' });
      const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id },
        func: () => ({ overlayBuild: globalThis.__mineSmokeOverlayBuild ?? null, contentScript: typeof globalThis.__mineClipper }) });
      const metadata = await chrome.tabs.sendMessage(tab.id, { action: 'extractMetadata' }).catch((error) => ({ error: String(error) }));
      return { ...answer.result, metadataUrl: metadata?.url ?? metadata?.error ?? null };
    });
    // The overlay of the running build runs beside the content script of the
    // running build, which answers the worker.
    assert.deepEqual(await pageWorld(), { overlayBuild: next.buildId, contentScript: 'object', metadataUrl: 'https://x.com/home' });
    await panel.getByRole('button', { name: 'Close', exact: true }).first().click({ timeout: 5_000 });
    await panel.waitFor({ state: 'detached', timeout: 5_000 });

    // The page's old buttons went with the old content script; the new one
    // put one on each post, and its button opens the clipper with the post.
    assert.equal(await feed.locator('[data-smoke-before-update]').count(), 0, 'the old content script left its buttons');
    assert.deepEqual(await feed.evaluate(() => [...document.querySelectorAll('article[data-testid="tweet"]')]
      .map((article) => article.querySelectorAll('[data-mine-x-post]').length)), X_POSTS.map(() => 1));
    await feed.evaluate(() => document.querySelector('[data-mine-x-post] button').click());
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    // No space is chosen in this profile, so the panel shows no preview; the
    // clip the overlay hands to the worker shows what it opened with (Р7).
    const postUrl = `https://x.com/smokeposter/status/${X_POSTS[0].id}`;
    const clip = await keptClipOf(worker, postUrl);
    assert.ok(clip, `the Mine button did not open the clipper with ${postUrl}`);
    assert.ok(JSON.stringify(clip).includes(X_POSTS[0].text), `the clip of the Mine button lacks the post: ${JSON.stringify(clip).slice(0, 2000)}`);

    // The new worker runs the installed build: the next status changes nothing.
    const again = await worker.evaluate(() => sendNativeMessage({ action: 'get_status' }));
    assert.equal(again.extension_build_id, next.buildId);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await worker.evaluate(() => chrome.storage.session.get('mineReloadPending'))).mineReloadPending, undefined);
  } catch (error) {
    journal.note('failed', error.message.split('\n')[0]);
    // The worker's own journal of reloads, from whichever worker still runs.
    const running = browser?.serviceWorkers().at(-1);
    const connection = await running?.evaluate(async () => (await chrome.storage.local.get('mineConnectionJournal')).mineConnectionJournal ?? [])
      .catch((reason) => [`unreadable: ${reason.message}`]);
    for (const entry of connection ?? []) journal.note('worker journal', JSON.stringify(entry));
    console.error(`checkUpdateReloadsWorker journal:\n${journal.entries.join('\n')}`);
    throw error;
  } finally {
    report.updateReloadJournal = journal.entries;
    await browser?.close();
    // Allocated above for this check only, never a user profile or extension.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// The update waits for the clipper windows and applies once the last one
// closes (SPEC_CLIPPER.md, К4, 25.11.2026). Two clipper windows are open when
// the next build is installed; closing one keeps the old worker, closing the
// other reloads into the new build without anything else asked of the
// extension. The journal records the reload. Runs on a copy in its own
// profile.
async function checkUpdateAfterLastClipperCloses() {
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-close-update-'));
  const installed = join(sandbox, 'extension');
  const profile = join(sandbox, 'profile');
  let browser;
  try {
    cpSync(extension, installed, { recursive: true });
    registerUpdateHelper(sandbox, profile, installed);
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${installed}`, `--load-extension=${installed}`],
    });
    let worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    await enableDeveloperMode(browser);
    const openWindow = async () => {
      const source = await browser.newPage();
      await source.goto('about:blank');
      const opened = browser.waitForEvent('page', { timeout: 15_000 });
      await worker.evaluate(async () => {
        const tab = (await chrome.tabs.query({})).filter((candidate) => candidate.url === 'about:blank').at(-1);
        if (!tab) throw new Error('No source tab for the clipper window');
        await openClipperUi(tab);
      });
      const popup = await opened;
      await popup.waitForURL(/\/dist\/index\.html/, { timeout: 15_000 });
      return popup;
    };
    const first = await openWindow();
    const second = await openWindow();

    const next = installNextBuild(sandbox, installed, { name: 'after-close' });
    const status = await worker.evaluate(() => sendNativeMessage({ action: 'get_status' }));
    assert.equal(status.extension_build_id, next.buildId, JSON.stringify(status));
    await pollUntil(async () => (await worker.evaluate(() => chrome.storage.session.get('mineReloadPending'))).mineReloadPending,
      'the worker did not see the installed build');

    await first.close();
    // Longer than the check after a close and the check of a held reload.
    await new Promise((resolve) => setTimeout(resolve, 6_500));
    assert.equal(await worker.evaluate(() => globalThis.MineBuildIdentity?.buildId), report.runtimeIdentity.buildId,
      'the extension reloaded under an open clipper window');
    assert.equal((await worker.evaluate(() => chrome.storage.session.get('mineReloadPending'))).mineReloadPending, next.buildId);

    const reloaded = browser.waitForEvent('serviceworker', { timeout: 15_000, predicate: (candidate) => candidate.url() === next.workerUrl });
    // A failure below closes the browser under this wait; it reports nothing.
    reloaded.catch(() => undefined);
    await second.close();
    worker = await reloaded.catch((error) => {
      throw new Error('the update did not apply once the last clipper window closed', { cause: error });
    });
    assert.equal(await worker.evaluate(() => globalThis.MineBuildIdentity?.buildId), next.buildId);
    const journal = (await worker.evaluate(() => chrome.storage.local.get('mineConnectionJournal'))).mineConnectionJournal ?? [];
    const reload = journal.find((entry) => entry.event === 'reload');
    assert.ok(reload, `the journal has no reload: ${JSON.stringify(journal)}`);
    assert.deepEqual({ build: reload.build, installed: reload.installed }, { build: report.runtimeIdentity.buildId, installed: next.buildId });
    assert.ok(journal.some((entry) => entry.event === 'reload_held' && entry.reason === 'clipper open'), JSON.stringify(journal));
  } finally {
    await browser?.close();
    // Allocated above for this check only, never a user profile or extension.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

const UPDATE_WAITS_FOR_CLIPPER = 'Mine was updated. Close the open clipper to finish the update, then open Mine again.';

// The browser stops a worker only once nothing has asked it for a while. An
// overlay that has just opened is still asking: each answer it gets brings its
// next request (status, launch, clip, frame, spaces), at most 60 ms apart in
// the journal of 29.11.2026. A worker stopped then is started again at once by
// the next request, under the same target, which never leaves. The check waits
// for a quiet many times that gap, with no helper request and no opening
// under way.
const WORKER_QUIET_MS = 500;
const WORKER_QUIET_DEADLINE_MS = 10_000;

async function waitForWorkerQuiet(worker) {
  await worker.evaluate(() => {
    if (globalThis.__smokeLastAsked === undefined) {
      chrome.runtime.onMessage.addListener(() => {
        globalThis.__smokeLastAsked = Date.now();
        return false;
      });
    }
    globalThis.__smokeLastAsked = Date.now();
  });
  const deadline = Date.now() + WORKER_QUIET_DEADLINE_MS;
  let state;
  while (Date.now() < deadline) {
    state = await worker.evaluate(() => ({ quietMs: Date.now() - globalThis.__smokeLastAsked,
      helperRequests: pendingCallbacks.size, openings: clipperOpeningsByTab.size }));
    if (state.quietMs >= WORKER_QUIET_MS && state.helperRequests === 0 && state.openings === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`the worker was never left alone: ${JSON.stringify(state)}`);
}

/// Wait while the worker has a reload check scheduled (`scheduleReloadCheck`):
/// first for the check an event just scheduled, then for it to have run.
const RELOAD_CHECK_DEADLINE_MS = 5_000;
async function waitForReloadCheck(worker) {
  const scheduled = () => worker.evaluate(() => reloadCheckTimer !== null);
  await pollUntil(async () => (await scheduled()) || undefined, 'the close scheduled no reload check');
  const deadline = Date.now() + RELOAD_CHECK_DEADLINE_MS;
  while (await scheduled()) {
    assert.ok(Date.now() < deadline, 'the reload check never ran');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/// Stop the worker at `url` the way the browser stops an idle one: once
/// nothing asks it.
async function stopWorker(devtools, url, worker) {
  await waitForWorkerQuiet(worker);
  const { targetInfos } = await devtools.send('Target.getTargets');
  const target = targetInfos.find((candidate) => candidate.type === 'service_worker' && candidate.url === url);
  assert.ok(target, `no worker runs at ${url}`);
  assert.equal((await devtools.send('Target.closeTarget', { targetId: target.targetId })).success, true);
  await waitForTargetToClose(devtools, target.targetId);
}

/// What runs in the extension's world of the tab at `url`: the overlay
/// bundle and the marks a build of makeNextBuild leaves there.
function extensionWorldOf(worker, url) {
  return worker.evaluate(async (address) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === address);
    if (!tab) throw new Error(`No tab for ${address}`);
    const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({
      overlay: globalThis.__mineOverlayInstance !== undefined,
      overlayBuild: globalThis.__mineSmokeOverlayBuild ?? null,
      contentFile: globalThis.__mineSmokeContentFile ?? null,
      contentBuild: globalThis.__mineSmokeContentBuild ?? null,
      contentScript: typeof globalThis.__mineClipper,
    }) });
    return frame.result;
  }, url);
}

// The icon after an update (SPEC_CLIPPER.md, К4, «Значок после обновления»,
// 19.10.2026). The update adds a file to the manifest's content scripts and
// changes content.js, as the update of that day added lib/pageTitle.js; the
// background is stopped as after idling, and the icon is clicked for real
// (Extensions.triggerAction). Stage 1: a clip of tab A waits for a page that
// never asks for it; the click on tab B reloads the extension, and the worker
// of the new build opens its overlay beside its own content script and its new
// file, and keeps the clip of A again. Before 19.10.2026 that clip held the
// reload, the reload held the opening, and the icon did nothing. Stage 2: an
// overlay open in tab B holds the next update; the click on tab C puts no
// file of another build into it and says so on the page; once B closes, the
// update applies and the icon opens the overlay of that build. Runs on a copy
// in its own profile.
/// The journal of a check that drives the worker through updates: when each
/// stage began, what the browser said about the worker (its target created,
/// gone, its warnings and errors) and what each page showed (address,
/// visibility, overlay). It is written to the report and printed when the
/// check fails, so that a failure says what ran when.
function stageJournal() {
  const started = Date.now();
  const entries = [];
  const note = (event, detail) => entries.push(`${String(Date.now() - started).padStart(6)} ms ${event}${detail === undefined ? '' : ` ${detail}`}`);
  note('began', new Date(started).toISOString());
  /// Follow the workers of `browser` through `devtools`, from now on.
  const follow = async (browser, devtools) => {
    const shortName = (url) => url.split('/').at(-1);
    const watch = (worker) => {
      note('worker running', shortName(worker.url()));
      worker.on('console', (message) => {
        if (message.type() === 'warning' || message.type() === 'error') note(`worker ${message.type()}`, message.text().slice(0, 300));
      });
    };
    browser.serviceWorkers().forEach(watch);
    browser.on('serviceworker', watch);
    devtools.on('Target.targetCreated', ({ targetInfo }) => {
      if (targetInfo.type === 'service_worker') note('worker target created', `${targetInfo.targetId.slice(0, 8)} ${shortName(targetInfo.url)}`);
    });
    devtools.on('Target.targetDestroyed', ({ targetId }) => note('target gone', targetId.slice(0, 8)));
    await devtools.send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'service_worker' }] });
  };
  /// A stage begins; `pages` are what the person sees now.
  const stage = async (label, pages) => {
    const shown = [];
    for (const [name, page] of Object.entries(pages)) {
      if (page.isClosed()) continue;
      const state = await page.evaluate(() => document.visibilityState).catch((error) => `unreadable: ${error.message.slice(0, 60)}`);
      const overlays = await page.locator('[data-mine-clipper-overlay]').count().catch(() => -1);
      shown.push(`${name}=${page.url().replace(/^https?:\/\/[^/]+/, '')} ${state} overlays:${overlays}`);
    }
    note(`stage: ${label}`, shown.join(', '));
  };
  return { entries, note, follow, stage };
}

async function checkIconClickAfterUpdate() {
  const journal = stageJournal();
  const sandbox = mkdtempSync(join(tmpdir(), 'mine-clipper-icon-update-'));
  const installed = join(sandbox, 'extension');
  const profile = join(sandbox, 'profile');
  const { server, origin } = await startSite();
  let browser;
  try {
    cpSync(extension, installed, { recursive: true });
    registerUpdateHelper(sandbox, profile, installed);
    browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      // Lets the browser's own protocol click the extension's icon.
      args: [`--disable-extensions-except=${installed}`, `--load-extension=${installed}`, '--enable-unsafe-extension-debugging'],
    });
    const devtools = await browser.browser().newBrowserCDPSession();
    await journal.follow(browser, devtools);
    let worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 15_000 });
    journal.note('developer mode');
    await enableDeveloperMode(browser);
    const clickIcon = async (page) => {
      await page.bringToFront();
      const { targetInfos } = await devtools.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      const tab = targetInfos.find((candidate) => candidate.url === page.url());
      assert.ok(tab, `no tab shows ${page.url()}`);
      journal.note('icon clicked', page.url().replace(/^https?:\/\/[^/]+/, ''));
      await devtools.send('Extensions.triggerAction', { id: extensionId, targetId: tab.targetId });
    };
    const runningWorker = (url) => browser.serviceWorkers().find((candidate) => candidate.url() === url);
    const nextWorker = (url) => {
      const started = browser.waitForEvent('serviceworker', { timeout: 15_000, predicate: (candidate) => candidate.url() === url });
      // A failure below closes the browser under this wait; it reports nothing.
      started.catch(() => undefined);
      return started;
    };
    const session = (key) => worker.evaluate(async (name) => (await chrome.storage.session.get(name))[name] ?? null, key);
    const panelOf = (page) => page.locator('[data-mine-clipper-panel]');

    const pageA = await browser.newPage();
    await pageA.goto(`${origin}/a`);
    const pageB = await browser.newPage();
    await pageB.goto(`${origin}/b`);
    const pages = { A: pageA, B: pageB };

    // Stage 1. The overlay of A hands its clip over; A then shows a page
    // where no content script runs, and the clip waits for the next one.
    // The browser hands a click to a worker only once its script has added the
    // listener: a click during the first run of the worker just installed is
    // lost, and the overlay never opens. The check clicked some 200 ms after
    // the install, and a first run that took longer lost the click (a first
    // run held for 1 s lost it every time, 29.11.2026). A person clicks long
    // after the install; the check waits for the worker's script to have run.
    assert.equal(await worker.evaluate(() => globalThis.MineBuildIdentity?.buildId), report.runtimeIdentity.buildId);
    await journal.stage('1: icon on A', pages);
    await clickIcon(pageA);
    await panelOf(pageA).waitFor({ state: 'visible', timeout: 15_000 });
    const tabA = await pollUntil(async () => (await session('mineOpenClipTabs'))?.[0], 'the overlay of A kept no clip');
    await pageA.goto('about:blank');
    const next = installNextBuild(sandbox, installed, { name: 'next', newContentScript: true });
    await journal.stage('1: next build installed, worker stops', pages);
    await stopWorker(devtools, workerUrl, worker);
    const reloaded = nextWorker(next.workerUrl);
    await journal.stage('1: icon on B', pages);
    await clickIcon(pageB);
    worker = await reloaded.catch((error) => {
      throw new Error('the icon clicked after the update did nothing: the reload into the build on disk never came', { cause: error });
    });
    await panelOf(pageB).waitFor({ state: 'visible', timeout: 15_000 });
    assert.deepEqual(await extensionWorldOf(worker, pageB.url()),
      { overlay: true, overlayBuild: next.buildId, contentFile: 'next', contentBuild: 'next', contentScript: 'object' },
    'the overlay of the clicked tab is not of the build on disk, beside its content script and its new file');
    await pollUntil(async () => ((await session('mineOpenClipTabs')) ?? []).includes(tabA) || undefined,
      'the clip of A did not cross the reload');
    assert.equal((await session(`mineOpenClip:${tabA}`))?.version, 1);

    // Stage 2. An overlay is open in B; the next update waits for it.
    const pageC = await browser.newPage();
    await pageC.goto(`${origin}/a?c`);
    pages.C = pageC;
    const third = installNextBuild(sandbox, installed, { name: 'third' });
    await journal.stage('2: third build installed, worker stops', pages);
    await stopWorker(devtools, next.workerUrl, worker);
    await journal.stage('2: icon on C', pages);
    await clickIcon(pageC);
    const notice = pageC.locator('[data-mine-notice]').getByRole('status');
    await notice.waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await notice.textContent(), UPDATE_WAITS_FOR_CLIPPER);
    worker = await pollUntil(async () => runningWorker(next.workerUrl), 'the worker woken by the icon is gone');
    assert.equal(runningWorker(third.workerUrl), undefined, 'the extension reloaded under an open clipper');
    assert.equal(await session('mineReloadPending'), third.buildId);
    const worldOfC = await extensionWorldOf(worker, pageC.url());
    assert.deepEqual({ overlay: worldOfC.overlay, overlayBuild: worldOfC.overlayBuild }, { overlay: false, overlayBuild: null },
      'a file of another build reached the clicked tab');
    assert.equal(await panelOf(pageC).count(), 0);
    assert.equal(await panelOf(pageB).isVisible(), true, 'the open clipper went with the update');

    const afterClose = nextWorker(third.workerUrl);
    await journal.stage('2: overlay of B closes', pages);
    await panelOf(pageB).getByRole('button', { name: 'Close', exact: true }).first().click({ timeout: 5_000 });
    worker = await afterClose.catch((error) => {
      throw new Error('the update did not apply once the clipper closed', { cause: error });
    });
    // The browser hands a click to a worker only once its script has added the
    // listener; a person clicks long after the reload.
    assert.equal(await worker.evaluate(() => globalThis.MineBuildIdentity?.buildId), third.buildId);
    await journal.stage('2: icon on C after the update', pages);
    await clickIcon(pageC);
    await panelOf(pageC).waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal((await extensionWorldOf(worker, pageC.url())).overlayBuild, third.buildId);
  } catch (error) {
    journal.note('failed', error.message.split('\n')[0]);
    console.error(`checkIconClickAfterUpdate journal:\n${journal.entries.join('\n')}`);
    throw error;
  } finally {
    report.iconClickJournal = journal.entries;
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    // Allocated above for this check only, never a user profile or extension.
    rmSync(sandbox, { recursive: true, force: true });
  }
}

try {
  let worker = await launch();
  const results = await worker.evaluate(async (commands) => {
    if (typeof globalThis.MineCore?.call !== 'function') throw new Error('packaged save-core adapter is unavailable');
    const replies = [];
    for (const command of commands) {
      try { replies.push({ ok: true, value: await globalThis.MineCore.call(command) }); }
      catch (error) {
        replies.push({ ok: false, error: { code: error.code, message: error.message,
          ...(typeof error.collection === 'string' ? { collection: error.collection } : {}) } });
      }
    }
    return replies;
  }, fixtures.map(fixture => fixture.command));
  assert.equal(results.length, fixtures.length);
  for (const [index, fixture] of fixtures.entries()) {
    const result = results[index];
    if (fixture.expected !== undefined) assert.deepEqual(result, fixture.expected, fixture.name);
    // An expected refusal is the refusal with its code; anything else must succeed.
    const refusal = fixture.refusal ?? (fixture.expected?.ok === false ? fixture.expected.error.code : null);
    assert.ok(refusal || !(fixture.name.includes('rejected') || fixture.name.startsWith('invalid')), `${fixture.name}: a refusal without its code`);
    if (refusal) {
      assert.equal(result.ok, false, `${fixture.name}: ${JSON.stringify(result)}`);
      assert.equal(result.error?.code, refusal, `${fixture.name}: ${JSON.stringify(result)}`);
    } else assert.equal(result.ok, true, `${fixture.name}: ${JSON.stringify(result)}`);
    if (fixture.markdownIncludes) assert.ok(result.value.markdown.includes(fixture.markdownIncludes), fixture.name);
    if (fixture.markdownEquals !== undefined) assert.equal(result.value.markdown, fixture.markdownEquals, fixture.name);
    for (const text of fixture.markdownExcludes ?? []) assert.ok(!result.value.markdown.includes(text), fixture.name);
  }

  // A real FileSystemDirectoryHandle and Blob pass through the actual IDB
  // adapter. A fully closed/reopened browser must recover the prepared payload
  // without fetching media again or selecting a different folder.
  const prepared = await worker.evaluate(async () => {
    const adapter = globalThis.MineStandaloneVault;
    await adapter.storeDirectoryHandle(await navigator.storage.getDirectory());
    const status = await adapter.getStandaloneStatus();
    const request = { operation_id: 'worker-persisted-image', executor_id: 'browser',
      binding_id: status.bindingId, frontmatter_type: 'image', title: 'Worker image', body: '',
      image_url: 'data:image/png;base64,aW1hZ2UgYnl0ZXM=', saved_at: '2026-08-31T12:00:00Z' };
    const reply = await adapter.saveStandaloneElement(request, {
      afterPrepared() { throw new Error('stop after durable preparation'); },
    });
    return { request, reply, status };
  });
  assert.equal(prepared.status.permission, 'granted');
  assert.equal(prepared.reply.outcome, 'not_committed');
  await context.close();
  context = undefined;
  worker = await launch();
  const recovered = await worker.evaluate(async (request) => {
    const adapter = globalThis.MineStandaloneVault;
    const status = await adapter.getStandaloneStatus();
    const lookup = await adapter.lookupOperation(request.operation_id, request.binding_id);
    // Lookup has initialized WASM already. No media network call may be needed.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('unexpected fetch during recovery'); };
    try {
      const reply = await adapter.saveStandaloneElement({ ...request, operation_mode: 'resume' });
      const duplicate = await adapter.saveStandaloneElement(request);
      const folder = await adapter.loadDirectoryHandle(request.binding_id);
      const elementFolder = await folder.getDirectoryHandle('Elements');
      const media = await folder.getDirectoryHandle('Media');
      const read = async (directory, name) => (await (await directory.getFileHandle(name)).getFile()).text();
      const names = [];
      for await (const name of elementFolder.keys()) names.push(name);
      return { status, lookup, reply, duplicate, names,
        markdown: await read(elementFolder, 'Worker image.md'), media: await read(media, 'Worker image.png') };
    } finally { globalThis.fetch = originalFetch; }
  }, prepared.request);
  assert.equal(recovered.status.bindingId, prepared.request.binding_id);
  assert.equal(recovered.lookup.resumable, true);
  assert.equal(recovered.reply.outcome, 'committed');
  assert.deepEqual(recovered.duplicate, recovered.reply);
  assert.deepEqual(recovered.names, ['Worker image.md']);
  assert.ok(recovered.markdown.includes('[[Worker image.png]]'));
  assert.equal(recovered.media, 'image bytes');
  await context.close();
  context = undefined;
  worker = await launch();
  const persistedReceipt = await worker.evaluate(async (request) => ({
    lookup: await globalThis.MineStandaloneVault.lookupOperation(request.operation_id, request.binding_id),
    repeated: await globalThis.MineStandaloneVault.saveStandaloneElement(request),
  }), prepared.request);
  assert.deepEqual(persistedReceipt.lookup, recovered.reply);
  assert.deepEqual(persistedReceipt.repeated, recovered.reply);

  // Use a quiet extension-origin page for the transport checks. Blocking its
  // React bundle prevents mount effects from waking the worker behind the
  // test's back before standaloneStatus does so explicitly below.
  let transportPage = await quietTransportPage();

  // The shipped listener answers again once its worker restarts. A clip is
  // kept only in an open clipper, so nothing about it outlives the restart
  // (SPEC_CLIPPER_DRAFTS_REMOVAL.md, Ч1).
  worker = await restartWorker(transportPage);

  const setupPageOpened = context.waitForEvent('page');
  const setupReplySent = sendBackgroundMessage(transportPage, {
    action: 'openStandaloneSetup', binding_id: 'worker-smoke-binding',
  });
  const [setupPage, setupTransport] = await Promise.all([setupPageOpened, setupReplySent]);
  assert.equal(setupTransport.transportError, null);
  assert.deepEqual(setupTransport.response, { ok: true });
  await setupPage.waitForLoadState('domcontentloaded');
  const setupUrl = new URL(setupPage.url());
  assert.equal(setupUrl.protocol, 'chrome-extension:');
  assert.equal(setupUrl.host, extensionId);
  assert.equal(setupUrl.pathname, '/dist/index.html');
  assert.equal(setupUrl.searchParams.get('mode'), 'setup');
  assert.equal(setupUrl.searchParams.get('binding_id'), 'worker-smoke-binding');
  await setupPage.close();

  // This profile registers no helper, so the background answers for it: the
  // one refusal expected here, by its code and reason. Any other answer fails
  // (SPEC_DEEP_AUDIT.md, Е7.9); checkNativeHelperReplies checks the replies
  // of a registered helper.
  const nativeTransport = await sendBackgroundMessage(transportPage, {
    action: 'nativeMessage', payload: { action: 'get_status' },
  });
  assert.equal(nativeTransport.transportError, null);
  assert.equal(nativeTransport.response?.ok, false, `a helper answered in a profile without one: ${JSON.stringify(nativeTransport.response)}`);
  assert.equal(nativeTransport.response.code, 'native_disconnected', JSON.stringify(nativeTransport.response));
  assert.match(nativeTransport.response.error, /native messaging host not found/i, JSON.stringify(nativeTransport.response));

  // Exercise the shipped React Save button, not a hand-written save request.
  // Seed the existing preloaded-extraction entry point; request construction,
  // timestamp, pinning, messaging, WASM and file publication remain real.
  await worker.evaluate(async () => {
    const collection = await globalThis.MineStandaloneVault.createStandaloneChannel('Worker collection');
    if (!collection.ok) throw new Error(JSON.stringify(collection));
    const status = await globalThis.MineStandaloneVault.getStandaloneStatus();
    await chrome.storage.local.set({ mineSaveDestination: { executor: 'browser', bindingId: status.bindingId } });
  });
  const { popup, source: popupSource } = await openClipperWindow(worker, {
    metadata: { url: 'https://example.test/worker-ui-article', title: 'Worker UI article',
      description: 'UI capture regression', image: null, author: null, ogType: 'article',
      favicon: null, selection: '', detectedType: 'article', isArticle: true },
    article: { title: 'Worker UI article', content: 'Saved through the real popup button.',
      byline: null, excerpt: 'UI capture regression' },
  });
  try {
    await popup.getByRole('button', { name: 'Connect Worker collection', exact: true }).click({ timeout: 15_000 });
    await popup.getByRole('button', { name: 'Save to 1 collection', exact: true }).click({ timeout: 15_000 });
    await popup.locator('[data-clipper-saved]').waitFor({ state: 'visible', timeout: 15_000 });
  } catch (error) {
    throw new Error(`Packaged popup Save did not commit: ${await popup.locator('body').innerText()}`, { cause: error });
  }
  const uiCapture = await worker.evaluate(async () => {
    const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
    const elementFolder = await folder.getDirectoryHandle('Elements');
    const markdown = await (await (await elementFolder.getFileHandle('Worker UI article.md')).getFile()).text();
    const collections = await folder.getDirectoryHandle('Collections');
    const collectionMarkdown = await (await (await collections.getFileHandle('Worker collection.md')).getFile()).text();
    const channels = await globalThis.MineStandaloneVault.listStandaloneChannels();
    const stored = await chrome.storage.local.get(null);
    return { markdown, collectionMarkdown, channels,
      pending: Object.keys(stored).filter(key => key.startsWith('minePendingSaveOperation:')),
      drafts: Object.keys(stored).filter(key => key.startsWith('mineDurableDraft')) };
  });
  assert.ok(uiCapture.markdown.includes('Saved through the real popup button.'));
  assert.ok(uiCapture.markdown.includes('https://example.test/worker-ui-article'));
  // An element names its collection the way the app does: by the page's name
  // when it is unique (SPEC_AUDIT_FIXES.md, А3.12).
  assert.ok(uiCapture.markdown.includes('[[Worker collection]]'));
  assert.ok(uiCapture.collectionMarkdown.includes('type: channel'));
  assert.ok(uiCapture.channels.channels.some(channel => channel.tag === 'Worker collection' && channel.element_count === 1));
  // The committed save leaves no record, and no draft was ever written (Ч1, Ч4).
  assert.deepEqual(uiCapture.pending, []);
  assert.deepEqual(uiCapture.drafts, []);
  await popup.close();
  await popupSource.close();

  const devtools = await context.newCDPSession(transportPage);
  const { targetInfos } = await devtools.send('Target.getTargets');
  const serviceWorkerTarget = targetInfos.find((target) =>
    target.type === 'service_worker' && target.url === worker.url());
  assert.ok(serviceWorkerTarget, 'packaged service-worker target is unavailable');
  const closeResult = await devtools.send('Target.closeTarget', {
    targetId: serviceWorkerTarget.targetId,
  });
  assert.equal(closeResult.success, true);
  await waitForTargetToClose(devtools, serviceWorkerTarget.targetId);
  const statusTransport = await sendBackgroundMessage(transportPage, { action: 'standaloneStatus' });
  assert.equal(statusTransport.transportError, null);
  assert.equal(typeof statusTransport.response?.configured, 'boolean');
  const restartedTargets = await devtools.send('Target.getTargets');
  const restartedWorkerTarget = restartedTargets.targetInfos.find((target) =>
    target.type === 'service_worker' && target.url === workerUrl);
  assert.ok(restartedWorkerTarget, 'standaloneStatus did not wake the packaged service worker');
  await devtools.detach();
  await transportPage.close();
  await context.close();
  context = undefined;
  worker = await launch();
  const finalCapture = await worker.evaluate(async () => {
    const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
    const elementFolder = await folder.getDirectoryHandle('Elements');
    const collections = await folder.getDirectoryHandle('Collections');
    const read = async (directory, name) => (await (await directory.getFileHandle(name)).getFile()).text();
    const names = [];
    for await (const name of elementFolder.keys()) names.push(name);
    const stored = await chrome.storage.local.get(null);
    return { markdown: await read(elementFolder, 'Worker UI article.md'),
      collectionMarkdown: await read(collections, 'Worker collection.md'), names: names.sort(),
      pending: Object.keys(stored).filter(key => key.startsWith('minePendingSaveOperation:')) };
  });
  assert.equal(finalCapture.markdown, uiCapture.markdown);
  assert.equal(finalCapture.collectionMarkdown, uiCapture.collectionMarkdown);
  assert.deepEqual(finalCapture.names, ['Worker UI article.md', 'Worker image.md']);
  assert.deepEqual(finalCapture.pending, []);
  await checkPageReaderOnDemand(worker);
  await checkKeptClipBackFromHistory(worker);
  await checkOverlayAcrossPages(worker);
  await checkScreenshotForAnyClip(worker);
  await checkCropOnPageHidingEmptyElements(worker);
  await checkClipperOverPageModal(worker);
  await checkHeaderDragBySpaceName(worker);
  await checkPreviewPictureStaysPut(worker);
  await checkCollectionsArePages(worker);
  await checkCollectionOrderFile(worker);
  await checkXPostWithoutPageCache(worker);
  await checkPagesOnDiskAndLargeRecords(worker);
  await checkPictureFileFromBrowser();
  await context.close();
  context = undefined;
  await checkXPageWorldAfterReload();
  await checkNativeHelperReplies();
  await checkHelperGoneUnderRequest();
  await checkPageFileRoute();
  await checkBrowserRestartRunsBuildOnDisk();
  await checkUpdateReloadsWorker();
  await checkIconClickAfterUpdate();
  await checkUpdateAfterLastClipperCloses();
  Object.assign(report, { ok: true, scope: 'chromium-extension-worker-wasm',
    fixtures: fixtures.length, headless: true, temporaryProfile: true,
    persistedHandleBlobReceipt: true, browserRestarts: 3, popupSaveToFile: true,
    popupSelectedCollectionToFile: true, noClipStorageBeforeSave: true, journalClearedAfterSave: true,
    savedFileStableAfterBrowserReopen: true,
    standaloneSetupTransport: true, nativeRefusalWithoutHelper: true, nativeHelperRepliesPassedOn: true, serviceWorkerRestarts: 2,
    overlayLeavesPageWorking: true, overlayClipAcrossNewDocument: true, screenshotOfShownPageForOriginalElement: true,
    screenshotOfShownPageForSaveLinkClip: true, screenshotStaysChosenAfterContent: true,
    cropLayerShownOnPageHidingEmptyElements: true,
    overlayMovedResizedKeptAndFitted: true, overlayResizedByTopLeftCorner: true,
    overlayDraggedBySpaceName: true, spaceMenuOpensOnClickNotDrag: true, openClipClearedAfterSave: true,
    previewPictureStaysPutUnderRestingPointer: true, saveInsidePanelInLowWindow: true,
    collectionsListedAsPagesOnly: true, saveIntoCollectionWithoutPageWritesNothing: true,
    collectionsInOrderFileNewFirstFileUntouched: true,
    browserRestartRunsBuildOnDisk: true, restartedWorkerKeepsLoadedBuild: true, updateOnDiskReloadsWorker: true,
    keptSaveCoreOfRunningBuild: true, saveCoreOfAnotherBuildRefused: true, openingReloadsIntoBuildOnDisk: true,
    overlayOfRunningBuild: true, openPagesGetNewContentScript: true, oldContentScriptButtonsRemoved: true,
    xButtonOfNewContentScriptOpensClipper: true, xPostWithoutPageCacheReadThroughBackground: true,
    pageWorldScriptsPutIntoTabOpenBeforeReload: true,
    iconClickAfterContentScriptUpdateReloads: true, keptClipHoldsNoUpdateAndCrossesReload: true,
    liveClipperHoldsUpdateAndPageSaysSo: true,
    requestSentAgainAfterHelperEnded: true, requestSentAgainAfterHelperReplaced: true, connectionJournalWithoutPaths: true,
    updateAppliesAfterLastClipperWindowCloses: true,
    overlayStyledOnPageOnDisk: true, svgPageOpensClipperWindow: true, localStorageKeepsRecordPast10MB: true,
    pictureFileFromBrowserWithoutRequest: true, pictureOutsideCacheLeftToHelper: true,
    pageFileRouteOnTwoDomains: true,
    filesystem: 'OPFS-not-OS-folder' });
} catch (error) {
  report.error = error.stack ?? String(error);
  throw error;
} finally {
  await context?.close();
  // This path was allocated above for this process, never a user profile.
  rmSync(temporaryProfile, { recursive: true, force: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ok: report.ok, report: reportPath }));
}
