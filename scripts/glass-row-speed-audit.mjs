// The glass row costs nothing against the solid one (SPEC_GLASS_ROW.md,
// СР19; user's requirement of 13.12.2026). The app's pages built for
// production in headless Chromium on the Mac's GPU (Metal, as the system
// WebKit draws the row through Core Animation), 2x, solid and glass in turn,
// three pages of each. On each page the actions under which the most
// backdrop work changes every frame: the element's window opening, going to
// the full page and back, closing, and scrolling under its header; the feed
// and the open element scrolled under the page's row. Each action's mean
// frame step in glass stays within the solid one's spread between its pages.
//
// The default headless shell draws on SwiftShader, the GPU emulated on the
// CPU: there every blur is the processor's work, and a cost shows that no
// Mac running Mine pays. The check refuses to measure there. A control page
// lays 24 full-screen blurs of 60 px over the glass page: its frames must be
// slower, or the measurement does not see blur work at all.
// Builds the app's pages itself (scripts/built-app-pages.mjs).
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

/** How far glass may stand over solid's slowest page, ms a frame: a step of
 *  the frame clock is 8.33 ms, and solid's pages differ by up to 0.9 ms. */
const SLACK_MS = 0.25;
/** How much slower the control page must be, ms a frame: 24 full-screen
 *  blurs measured 1.8 ms on an M4 Pro (13.12.2026). */
const CONTROL_MS = 0.6;
const LONG_NOTE = ["# Element 1", ...Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\nA paragraph of the note that wraps over the reading column, long enough to pass under the header as it scrolls: part ${i + 1}.`)].join("\n\n");

const probe = () => {
  const state = { last: 0, gaps: [] };
  window.__speedProbe = state;
  const tick = (now) => {
    if (state.last > 0) state.gaps.push(now - state.last);
    state.last = now;
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
};
const stop = () => {
  cancelAnimationFrame(window.__speedProbe.raf);
  return window.__speedProbe.gaps;
};
const CONTROL = () => {
  document.addEventListener("DOMContentLoaded", () => {
    for (let i = 0; i < 24; i += 1) {
      const layer = document.createElement("div");
      layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;backdrop-filter:blur(60px);-webkit-backdrop-filter:blur(60px)";
      document.body.append(layer);
    }
  });
};

async function wheel(page, x, y, count, step) {
  await page.mouse.move(x, y);
  for (let i = 0; i < count; i += 1) {
    await page.mouse.wheel(0, step);
    await page.waitForTimeout(16);
  }
}

/** One page of one look: every action's frame steps. */
async function measure(browser, origin, look) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, bypassCSP: look === "control" });
  const elements = spaceElements({ count: 120 }).map((element) => (element.slug === "element-1" ? { ...element, body: LONG_NOTE } : element));
  const material = look === "solid" ? "solid" : "glass";
  await page.addInitScript(installBackend, { elements, collections: ["Design"], storage: { "mine.motion": "full", theme: "light", "mine.topRowMaterial": material, "mine.detail.elementView": "peek" } });
  if (look === "control") await page.addInitScript(CONTROL);
  await page.goto(`${origin}${PAGES.tab}`);
  await page.waitForSelector("[data-element-slug]", { timeout: 60_000 });
  await painted(page, 6);
  const steps = {};
  const run = async (name, act) => {
    await page.evaluate(probe);
    await act();
    (steps[name] ??= []).push(...(await page.evaluate(stop)));
    await painted(page, 3);
  };
  await run("the feed scrolled", async () => {
    await wheel(page, 800, 450, 50, 120);
    await wheel(page, 800, 450, 50, -120);
  });
  for (let cycle = 0; cycle < 2; cycle += 1) {
    for (const [name, act] of [
      ["the window opens", () => page.locator('[data-element-slug="element-2"]').first().click()],
      ["the window goes to the full page", () => page.getByRole("button", { name: "Open as full page" }).click()],
      ["the full page goes to the window", () => page.getByRole("button", { name: "Collapse to window" }).click()],
      ["the window closes", () => page.keyboard.press("Escape")],
    ]) {
      await run(name, async () => {
        await act();
        await page.waitForTimeout(700);
      });
    }
  }
  await page.locator('[data-element-slug="element-1"]').first().click();
  await page.waitForSelector("[data-element-peek-surface] [data-detail-scroll] .cm-content", { timeout: 20_000 });
  await page.waitForTimeout(800);
  const surface = await page.locator("[data-element-peek-surface]").boundingBox();
  await run("the window's element scrolled", async () => {
    await wheel(page, surface.x + surface.width / 2, surface.y + surface.height / 2, 50, 120);
    await wheel(page, surface.x + surface.width / 2, surface.y + surface.height / 2, 50, -120);
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  await page.evaluate(() => localStorage.setItem("mine.detail.elementView", "full"));
  await page.reload();
  await page.waitForSelector("[data-element-slug]", { timeout: 60_000 });
  await painted(page, 6);
  await page.locator('[data-element-slug="element-1"]').first().click();
  await page.waitForSelector("[data-detail-root] [data-detail-scroll] .cm-content", { timeout: 20_000 });
  await page.waitForTimeout(800);
  await run("the open element scrolled", async () => {
    await wheel(page, 800, 450, 50, 120);
    await wheel(page, 800, 450, 50, -120);
  });
  await page.close();
  return Object.fromEntries(Object.entries(steps).map(([name, gaps]) => [name, gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length]));
}

const app = await serveBuiltApp({ name: "glass-row-speed" });
// The full Chromium in its new headless mode: no window, the GPU's own
// drawing (the headless shell's default is SwiftShader).
const browser = await chromium.launch({ headless: true, channel: "chromium" });
try {
  const renderer = await (async () => {
    const page = await browser.newPage();
    await page.setContent("<canvas></canvas>");
    const name = await page.evaluate(() => {
      const gl = document.querySelector("canvas").getContext("webgl");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "none";
    });
    await page.close();
    return name;
  })();
  assert.ok(!/SwiftShader|none/i.test(renderer), `the measurement needs the GPU, the page draws on ${renderer}`);
  const pages = { solid: [], glass: [], control: [] };
  for (const look of ["solid", "glass", "control", "glass", "solid", "control", "control", "glass", "solid"]) {
    pages[look].push(await measure(browser, app.origin, look));
  }
  const failures = [];
  for (const name of Object.keys(pages.solid[0])) {
    const of = (look) => pages[look].map((page) => page[name]);
    const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const solid = of("solid");
    const glass = of("glass");
    const line = `${name}: solid ${mean(solid).toFixed(2)} ms (${solid.map((value) => value.toFixed(2)).join(", ")}), glass ${mean(glass).toFixed(2)} ms (${glass.map((value) => value.toFixed(2)).join(", ")})`;
    if (mean(glass) <= Math.max(...solid) + SLACK_MS) console.log(`PASS ${line}`);
    else failures.push(line);
  }
  const motion = ["the window opens", "the window goes to the full page", "the full page goes to the window"];
  const motionMean = (look) => pages[look].flatMap((page) => motion.map((name) => page[name])).reduce((sum, value, _, all) => sum + value / all.length, 0);
  const control = `the control's 24 blurs: glass ${motionMean("glass").toFixed(2)} ms, control ${motionMean("control").toFixed(2)} ms a frame of the window's motion`;
  if (motionMean("control") >= motionMean("glass") + CONTROL_MS) console.log(`PASS ${control}`);
  else failures.push(`${control}: the measurement does not see blur work`);
  console.log(`renderer: ${renderer}`);
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await app.close();
}
