// The glass row in headless Chromium (SPEC_GLASS_ROW.md): the page's row
// over a sidebar list and the production feed (Grid.tsx), with the app's
// markup of the row, the body and the right part (App.tsx) and the app's
// stylesheet. Solid, the surfaces start under the row. Glass, the feed's
// scrolling area and the sidebar's list start at the row's top and their
// first element and row stand where they stood (СР1, СР2); scrolled, the
// feed's elements pass under the row (СР1); the material of each pane is
// the one the specification records (СР6 to СР8); two rows cover the feed
// by two steps (СР4); with Reduce transparency, by the root's mark, and
// with Increase contrast the row is solid (СР11).
//
// The row's look is read from the app itself, not from that fixture: the
// app's pages built for production (scripts/built-app-pages.mjs) in WebKit
// without a window, on the backend's stand-in, with the sidebar open, the
// space switcher, `Find or create...` empty and with a query, the place's
// name, `Grid / Graph`, the view's settings, the selection's commands in a
// second row and the sidebar over the feed. Every element of the row is
// walked: glass, none that spans the row has a fill and the row's line has
// none (СР17); solid, the fills are the chrome's, the sidebar's under a
// query, and the palette's line. Before anything scrolls under the row its picture is
// the same in both looks, pixel for pixel, light and dark; scrolled, the
// pictures differ (СР7).
// Starts and stops its own Vite and its own server of the built pages.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { PNG } from "pngjs";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

const entry = "/glass-row-audit-entry.js";
const route = "/__glass-row-audit";

/** The material the specification records (СР6, СР7), the light theme's:
 *  the least blur, the two steps over it and the tint's wide blur, for one
 *  row and for the two rows. The tint's layer is seen at 1 - min(t, 0.2)
 *  and holds the tint at (1 - t) / that. */
const blurs = (top) => ({ least: top * 0.247, step: top * 0.4347, top: top * 0.866 });
/** A computed blur's radius, and whether the layer saturates too. */
const blurOf = (filter) => ({ radius: Number(/^blur\(([\d.]+)px\)/.exec(filter)?.[1]), saturates: / saturate\(1\.2\)$/.test(filter) });
const sameBlur = (filter, radius, saturates = false) => Math.abs(blurOf(filter).radius - radius) < 0.001 && blurOf(filter).saturates === saturates;
const BLURS = blurs(3.7);
const BLURS_TWO = blurs(4.7);
const WIDE_BLUR = "blur(23px)";
const WIDE_BLUR_TWO = "blur(30px)";
/** The share seen through the row (`--glass-row-through`). */
const THROUGH = 0.392;
const LAYER_SHARE = 1 - Math.min(THROUGH, 0.2);
const TINT = (1 - THROUGH) / LAYER_SHARE;
/** The row's step: its content and its line (`--sidebar-row-height`). */
const ROW_STEP = 40;

const vite = await startAuditVite([{
  name: "glass-row-audit",
  resolveId(id) { if (id === entry) return `\0${entry}`; },
  load(id) {
    if (id !== `\0${entry}`) return;
    return `import React from "react";
      import {createRoot} from "react-dom/client";
      import {ChromeRow, ChromeShell} from "/src/components/ChromeRow.tsx";
      import {TooltipProvider} from "/src/components/ui/tooltip.tsx";
      import {FeedScrollAuditGrid} from "/src/dev/FeedScrollAuditRoute.tsx";
      import {applyTopRowMaterial, getStoredTopRowMaterial} from "/src/lib/topRowMaterial.ts";
      import "/src/styles/global.css";
      const h=React.createElement;
      applyTopRowMaterial(getStoredTopRowMaterial());
      window.auditMaterial=applyTopRowMaterial;
      // The feed's pictures are the public folder's (feed-scroll-audit.mjs).
      window.__TAURI_INTERNALS__={convertFileSrc:(filePath,protocol="asset")=>{
        const path=filePath.startsWith("//")?filePath.slice(1):filePath;
        return path.startsWith("/feed-scroll-audit/")?path:protocol+"://localhost/"+encodeURIComponent(path);
      }};
      function Fixture(){
        const [rows,setRows]=React.useState("one");
        React.useEffect(()=>{ window.auditRows=setRows; },[]);
        return h(TooltipProvider,null,h(ChromeShell,{topEdge:false,"data-top-row":rows},
          h(ChromeRow,{as:"header",separator:"bottom","data-top-row-surface":"","data-glass-row":""},
            h("div",{"data-glass-row-pane":"sidebar",className:"h-full shrink-0 overflow-hidden border-r border-sidebar-border",style:{width:280}},
              h("span",{"aria-hidden":"true","data-glass-row-material":""}),
              h("span",{"data-audit-row-text":"",className:"text-muted-foreground"},"Find or create")),
            h("div",{"data-glass-row-pane":"feed",className:"relative flex h-full min-w-0 flex-1 items-center"},
              h("span",{"aria-hidden":"true","data-glass-row-material":""}))),
          h("div",{className:"relative flex min-h-0 flex-1"},
            h("aside",{"data-sidebar-panel":"",className:"relative flex shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar",style:{width:280}},
              h("nav",{"data-sidebar-scroll":"",className:"relative flex-1 overflow-y-auto pb-8 px-[var(--sidebar-nav-pad-x)] pt-[var(--sidebar-nav-pad-top)]"},
                Array.from({length:80},(_,index)=>h("div",{key:index,"data-audit-sidebar-row":"",tabIndex:0,style:{height:40}},"Row "+index)))),
            h("main",{"data-below-top-row":"",className:"relative isolate min-h-0 flex-1 overflow-hidden"},
              h("div",{"data-main-below-rows":"",className:"relative h-full"},
                h(FeedScrollAuditGrid),
                h("div",{"data-audit-open-element":"",className:"pointer-events-none absolute inset-0"}))))));
      }
      createRoot(document.getElementById("root")).render(h(Fixture));`;
  },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url !== route) return next();
      res.setHeader("Content-Type", "text/html");
      res.end(await server.transformIndexHtml(req.url, `<html><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`));
    });
  },
}]);

/** Where the row, the surfaces under it and their first parts stand, and
 *  what each pane's material computes to. */
function read() {
  const box = (node) => {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  };
  const one = (selector) => document.querySelector(selector);
  const material = (selector) => {
    const pane = one(selector);
    const holder = pane.querySelector(":scope > [data-glass-row-material]");
    const style = getComputedStyle(pane, "::before");
    const least = getComputedStyle(pane, "::after");
    const step = getComputedStyle(holder, "::before");
    const top = getComputedStyle(holder, "::after");
    const blur = (layer) => layer.backdropFilter || layer.webkitBackdropFilter;
    const fade = (layer) => layer.maskImage || layer.webkitMaskImage;
    return {
      wideBlur: blur(style),
      layerShare: style.opacity,
      content: style.content,
      fills: style.backgroundImage,
      fillSizes: style.backgroundSize,
      top: style.top,
      bottom: style.bottom,
      order: [least.zIndex, getComputedStyle(holder).zIndex, style.zIndex],
      holder: getComputedStyle(holder).display,
      holderBottom: getComputedStyle(holder).bottom,
      least: blur(least),
      leastFade: fade(least),
      leastBottom: least.bottom,
      step: blur(step),
      stepFade: fade(step),
      topBlur: blur(top),
      topFade: fade(top),
    };
  };
  const scroll = one("[data-grid-scroll]");
  const elements = [...document.querySelectorAll('[data-grid-scroll] [data-feed-grid-item-live="true"]')].map(box);
  const nav = one("[data-sidebar-scroll]");
  const text = one("[data-audit-row-text]");
  return {
    header: box(one("header")),
    headerFill: getComputedStyle(one("header")).backgroundColor,
    dividerFill: getComputedStyle(one("header + [data-chrome-divider]")).backgroundColor,
    feedScroll: box(scroll),
    feedScrollTop: scroll.scrollTop,
    feedScrollPadding: getComputedStyle(scroll).scrollPaddingTop,
    firstElementTop: Math.min(...elements.map((r) => r.top)),
    // Drawn under the row: in the row's band and inside the scrolling
    // area, which clips what stands above its top.
    elementsUnderRow: elements.filter((r) => Math.max(r.top, scroll.getBoundingClientRect().top) < Math.min(r.bottom, one("header").getBoundingClientRect().bottom)).length,
    sidebarScroll: box(nav),
    sidebarScrollPadding: getComputedStyle(nav).scrollPaddingTop,
    firstRowTop: box(one("[data-audit-sidebar-row]")).top,
    openElement: box(one("[data-audit-open-element]")),
    feedPane: material('[data-glass-row-pane="feed"]'),
    sidebarPane: material('[data-glass-row-pane="sidebar"]'),
    rowText: getComputedStyle(text).color,
    background: getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
    focused: box(document.activeElement),
  };
}

/** The alpha of a computed colour: its last number after a slash or in
 *  `rgba()`; 1 when it names none. */
function alphaOf(color) {
  const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(color);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(color);
  return rgba ? Number(rgba[1]) : 1;
}

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${vite.origin}${route}`, { waitUntil: "domcontentloaded", timeout: COLD_START_MS });
  await page.waitForSelector('[data-grid-scroll] [data-feed-grid-item-live="true"]', { timeout: COLD_START_MS });
  const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settle();

  // Solid: the surfaces start under the row and its line.
  const solid = await page.evaluate(read);
  assert.equal(solid.header.bottom - solid.header.top, ROW_STEP - 1, "solid: the row is its step without the line");
  assert.equal(solid.feedScroll.top, solid.header.bottom + 1, "solid: the feed starts under the row's line");
  assert.equal(solid.sidebarScroll.top, solid.header.bottom + 1, "solid: the sidebar's list starts under the row's line");
  assert.equal(solid.feedPane.content, "none", "solid: the row draws no material");
  assert.equal(alphaOf(solid.dividerFill), 1, "solid: the row's line is the divider");
  assert.equal(alphaOf(solid.headerFill), 1, "solid: the row has its fill");
  console.log("PASS solid: the feed and the sidebar's list start under the row");

  // Glass: the surfaces reach the row's top; their first parts stay.
  await page.evaluate(() => window.auditMaterial("glass"));
  await settle();
  const glass = await page.evaluate(read);
  assert.deepEqual(glass.header, solid.header, "glass: the row keeps its place and height");
  assert.equal(glass.feedScroll.top, glass.header.top, "glass: the feed's scrolling area starts at the row's top");
  assert.equal(glass.feedScroll.bottom, solid.feedScroll.bottom, "glass: the feed keeps its bottom");
  assert.equal(glass.sidebarScroll.top, glass.header.top, "glass: the sidebar's list starts at the row's top");
  assert.equal(glass.sidebarScroll.bottom, solid.sidebarScroll.bottom, "glass: the sidebar's list keeps its bottom");
  assert.equal(glass.firstElementTop, solid.firstElementTop, "glass: the first elements stand where they stood");
  assert.equal(glass.firstRowTop, solid.firstRowTop, "glass: the sidebar's first row stands where it stood");
  assert.equal(glass.feedScrollPadding, `${ROW_STEP}px`, "glass: the feed scrolls a target to under the row");
  assert.equal(glass.sidebarScrollPadding, `${ROW_STEP}px`, "glass: the list scrolls a target to under the row");
  assert.deepEqual(glass.openElement, solid.openElement, "glass: what else stands in the right part keeps its place");
  assert.equal(glass.elementsUnderRow, 0, "glass at the top: nothing stands under the row");
  console.log("PASS glass at the top: the surfaces reach the row's top, their first parts stay");

  // The material of both panes is the specification's.
  /** How many of a gradient's stops stand at a share over nothing. */
  const fadeEnds = (fade) => {
    const shares = [...fade.matchAll(/rgba?\(0, 0, 0(?:, ([\d.]+))?\)/g)].map((match) => (match[1] === undefined ? 1 : Number(match[1])));
    return { first: shares[0], last: shares.at(-1), falls: shares.every((share, i) => i === 0 || share <= shares[i - 1]) };
  };
  for (const [name, pane] of [["feed", glass.feedPane], ["sidebar", glass.sidebarPane]]) {
    assert.ok(sameBlur(pane.least, BLURS.least, true), `${name}: the least blur, got ${pane.least}`);
    assert.equal(pane.leastFade, "none", `${name}: the least blur covers the whole material, nothing stays sharp`);
    assert.ok(sameBlur(pane.step, BLURS.step), `${name}: the first step of blur, got ${pane.step}`);
    assert.ok(sameBlur(pane.topBlur, BLURS.top), `${name}: the second step of blur, got ${pane.topBlur}`);
    assert.ok(Math.abs(Math.hypot(blurOf(pane.least).radius, blurOf(pane.step).radius, blurOf(pane.topBlur).radius) - 3.7) < 0.005, `${name}: the three blurs add up to the radius at the row's top`);
    for (const [step, fade] of [["first", pane.stepFade], ["second", pane.topFade]]) {
      assert.match(fade, /^linear-gradient\(/, `${name}: the ${step} step fades by one gradient`);
      assert.deepEqual(fadeEnds(fade), { first: 1, last: 0, falls: true }, `${name}: the ${step} step is whole at the top and gone at the lower edge`);
    }
    assert.deepEqual(pane.order, ["-3", "-2", "-1"], `${name}: the least blur, the steps, the tint, bottom to top`);
    assert.notEqual(pane.holder, "none", `${name}: the material's element is drawn`);
    assert.equal(pane.wideBlur, WIDE_BLUR, `${name}: the wide blur`);
    assert.ok(Math.abs(Number(pane.layerShare) - LAYER_SHARE) < 0.0005, `${name}: the tint's layer is seen at ${LAYER_SHARE}, got ${pane.layerShare}`);
    const fills = [...pane.fills.matchAll(/linear-gradient\((.*?)\)(?=, linear-gradient|$)/g)].map((match) => match[1]);
    assert.equal(fills.length, 2, `${name}: the line's pixel and the tint, got ${pane.fills}`);
    for (const fill of fills) assert.ok(Math.abs(alphaOf(fill.split("), ")[0] + ")") - TINT) < 0.002, `${name}: the tint and the line stand at ${TINT}, got ${fill}`);
    assert.match(pane.fillSizes, /^100% 1px, /, `${name}: the line is the material's last pixel`);
    assert.equal(pane.top, "0px", `${name}: the material starts at the row's top`);
    for (const bottom of [pane.bottom, pane.leastBottom, pane.holderBottom]) assert.equal(bottom, "-1px", `${name}: every layer runs through the line's pixel`);
  }
  assert.equal(alphaOf(glass.headerFill), 0, "glass: the row has no fill of its own");
  assert.equal(alphaOf(glass.dividerFill), 0, "glass: the row's line is the material's");
  assert.equal(solid.feedPane.holder, "none", "solid: the material's element is not drawn");
  console.log(`PASS material: blurs of ${BLURS.least.toFixed(2)}, ${BLURS.step.toFixed(2)} and ${BLURS.top.toFixed(2)} px under ${WIDE_BLUR}, ${THROUGH} seen through in both panes`);

  // Scrolled: the feed's elements pass under the row.
  await page.evaluate(() => { document.querySelector("[data-grid-scroll]").scrollTop = 620; });
  await settle();
  await settle();
  const scrolled = await page.evaluate(read);
  assert.ok(scrolled.elementsUnderRow > 0, "glass scrolled: elements stand under the row");
  console.log(`PASS glass scrolled: ${scrolled.elementsUnderRow} elements stand under the row`);
  await page.evaluate(() => window.auditMaterial("solid"));
  await settle();
  await settle();
  const solidScrolled = await page.evaluate(read);
  assert.equal(solidScrolled.feedScrollTop, scrolled.feedScrollTop, "back to solid: the scroll keeps its place");
  assert.equal(solidScrolled.elementsUnderRow, 0, "solid scrolled: nothing stands under the row");
  await page.evaluate(() => window.auditMaterial("glass"));
  await settle();

  // A row of the sidebar brought into view by focus stands below the row.
  await page.evaluate(() => {
    const nav = document.querySelector("[data-sidebar-scroll]");
    nav.scrollTop = 1200;
    document.querySelectorAll("[data-audit-sidebar-row]")[20].focus();
  });
  await settle();
  const focused = await page.evaluate(read);
  assert.ok(focused.focused.top >= focused.header.bottom + 1, `focus: the focused row stands below the row, at ${focused.focused.top}`);
  console.log("PASS focus: a row brought into view stands below the row");

  // Two rows cover the feed by two steps; the sidebar's list by one.
  await page.evaluate(() => {
    document.querySelector("[data-grid-scroll]").scrollTop = 0;
    document.querySelector("[data-sidebar-scroll]").scrollTop = 0;
    window.auditRows("two");
  });
  await settle();
  await settle();
  const two = await page.evaluate(read);
  assert.equal(two.feedScroll.top, two.header.top, "two rows: the feed's scrolling area starts at the row's top");
  assert.equal(two.firstElementTop, glass.firstElementTop + ROW_STEP, "two rows: the first elements stand under the second row");
  assert.equal(two.feedScrollPadding, `${ROW_STEP * 2}px`, "two rows: the feed's cover is two steps");
  assert.equal(two.firstRowTop, glass.firstRowTop, "two rows: the sidebar's list keeps one step");
  await page.evaluate(() => window.auditRows("one"));
  assert.equal(two.feedPane.bottom, `${-1 - ROW_STEP}px`, "two rows: the feed's material runs through the second row");
  assert.ok(sameBlur(two.feedPane.least, BLURS_TWO.least, true) && sameBlur(two.feedPane.step, BLURS_TWO.step) && sameBlur(two.feedPane.topBlur, BLURS_TWO.top), "two rows: the blurs of a zone of two rows");
  assert.notEqual(two.feedPane.topFade, glass.feedPane.topFade, "two rows: the curve of a zone of two rows");
  assert.equal(two.feedPane.leastBottom, `${-1 - ROW_STEP}px`, "two rows: every layer runs through the second row");
  assert.equal(two.feedPane.holderBottom, `${-1 - ROW_STEP}px`, "two rows: every layer runs through the second row");
  assert.equal(two.feedPane.fills.match(/linear-gradient/g).length, 4, "two rows: two lines and the tint of two rows");
  assert.equal(two.feedPane.wideBlur, WIDE_BLUR_TWO, "two rows: the wide blur of a zone of two rows");
  assert.equal(two.sidebarPane.bottom, "-1px", "two rows: the sidebar's material keeps one row");
  console.log("PASS two rows: the feed is covered by two steps under one material");

  // Reduce transparency, as the backend's reading marks the root: the row
  // is solid, the content still passes under it.
  await page.evaluate(() => document.documentElement.setAttribute("data-reduce-transparency", ""));
  await settle();
  const reduced = await page.evaluate(read);
  assert.equal(reduced.feedPane.content, "none", "reduce transparency: no material over the feed");
  assert.equal(reduced.sidebarPane.content, "none", "reduce transparency: no material over the sidebar");
  assert.equal(reduced.headerFill, solid.headerFill, "reduce transparency: the row's fill is the solid look's");
  assert.equal(reduced.dividerFill, solid.dividerFill, "reduce transparency: the row's line is the solid look's");
  assert.equal(reduced.feedScroll.top, reduced.header.top, "reduce transparency: the layout is the glass row's");
  await page.evaluate(() => document.documentElement.removeAttribute("data-reduce-transparency"));
  await settle();
  assert.equal(reduced.feedPane.holder, "none", "reduce transparency: no steps of blur");
  assert.equal((await page.evaluate(read)).feedPane.holder === "none", false, "reduce transparency off: the glass is back");
  console.log("PASS reduce transparency: the row is solid by the root's mark");

  // Increase contrast: the row is solid, the content still passes under it.
  await page.emulateMedia({ contrast: "more" });
  await settle();
  const contrast = await page.evaluate(read);
  assert.equal(contrast.feedPane.content, "none", "more contrast: no material over the feed");
  assert.equal(contrast.sidebarPane.content, "none", "more contrast: no material over the sidebar");
  assert.equal(contrast.feedPane.holder, "none", "more contrast: no steps of blur");
  assert.equal(contrast.headerFill, solid.headerFill, "more contrast: the row's fill is the solid look's");
  assert.equal(contrast.dividerFill, solid.dividerFill, "more contrast: the row's line is the solid look's");
  assert.equal(contrast.feedScroll.top, contrast.header.top, "more contrast: the layout is the glass row's");
  console.log("PASS more contrast: the row is solid");

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await vite.close();
}

// ── The app's own row ───────────────────────────────────────────────────────

/** Every element of the page's rows that paints something of its own: the
 *  rows (`data-glass-row`), all they hold, the second row with them, and the
 *  line after each. `spans` marks what covers the row's height, a part of its
 *  surface, and the line across its width; a control stands inside the row
 *  with room around it, and an upright line is the row's content. */
function rowPaint() {
  const name = (el) => `${el.tagName.toLowerCase()}${[...el.attributes].filter((a) => a.name.startsWith("data-")).map((a) => `[${a.name}${a.value ? `=${a.value}` : ""}]`).join("")}`.slice(0, 160);
  const token = (value) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = value;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  };
  const clear = token("transparent");
  const painted = [];
  const materials = [];
  const rows = [...document.querySelectorAll("[data-glass-row]")].filter((row) => row.getBoundingClientRect().height > 0);
  for (const row of rows) {
    const rowBox = row.getBoundingClientRect();
    const nodes = [row, ...row.querySelectorAll("*")];
    const line = row.nextElementSibling;
    if (line?.hasAttribute("data-chrome-divider")) nodes.push(line);
    for (const el of nodes) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.backgroundColor === clear && style.backgroundImage === "none") continue;
      const surface = box.height >= rowBox.height - 1 && box.width > 1;
      const across = box.height <= 1 && box.width >= rowBox.width - 1;
      painted.push({ el: name(el), fill: style.backgroundColor, image: style.backgroundImage !== "none", spans: surface || across, line: across, marked: el.hasAttribute("data-top-row-surface") ? el.getAttribute("data-top-row-surface") : null, bar: el.hasAttribute("data-top-row-bar") });
    }
    for (const pane of row.querySelectorAll("[data-glass-row-pane]")) {
      if (pane.getBoundingClientRect().width === 0) continue;
      const under = getComputedStyle(pane, "::after");
      materials.push({ pane: pane.getAttribute("data-glass-row-pane"), content: under.content, blur: under.backdropFilter || under.webkitBackdropFilter || "none" });
    }
  }
  const bar = document.querySelector("[data-top-row-bar]");
  return {
    rows: rows.length,
    topRow: document.querySelector("[data-top-row]")?.getAttribute("data-top-row") ?? null,
    overlay: document.querySelector("[data-sidebar-overlay-panel]") !== null,
    barLine: bar ? getComputedStyle(bar).borderBottomColor : null,
    chrome: token("var(--chrome)"), sidebar: token("var(--sidebar)"), border: token("var(--border)"), clear,
    painted, materials,
  };
}

/** The most the row's picture at rest may differ between the looks, in
 *  levels of 255 of a channel. */
const REST_LEVELS = 1;

/** A collection whose name fills the half of the row a place may take. */
const LONG_PLACE = "A collection with a name long enough to take its half of the row";

const app = await serveBuiltApp({ name: "glass-row-audit" });
let appBrowser;
try {
  appBrowser = await webkit.launch({ headless: true });
  const failures = [];
  const check = (ok, label, detail = "") => {
    if (!ok) failures.push(`${label}${detail ? ` (${detail})` : ""}`);
  };
  // The row before anything scrolls under it, and after: its picture in the
  // two looks, light and dark, the sidebar open beside the feed.
  for (const theme of ["light", "dark"]) {
    const pictures = {};
    for (const material of ["solid", "glass"]) {
      const page = await appBrowser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
      page.setDefaultTimeout(10_000);
      await page.addInitScript(installBackend, {
        elements: spaceElements(),
        collections: ["Design"],
        storage: { "mine.motion": "off", theme, "mine.topRowMaterial": material },
      });
      await page.goto(`${app.origin}${PAGES.tab}`);
      await page.waitForSelector("[data-element-slug]", { timeout: 60_000 });
      await painted(page, 4);
      const rowBox = await page.evaluate(() => {
        const row = document.querySelector("[data-glass-row]").getBoundingClientRect();
        return { x: 0, y: row.top, width: row.width, height: row.height + 1 };
      });
      const shot = async () => PNG.sync.read(await page.screenshot({ clip: rowBox }));
      const rest = await shot();
      await page.evaluate(() => {
        document.querySelector("[data-grid-scroll]").scrollTop = 300;
        document.querySelector("[data-sidebar-scroll]").scrollTop = 20;
      });
      await painted(page, 4);
      pictures[material] = { rest, scrolled: await shot() };
      await page.close();
    }
    const differ = (a, b) => {
      let pixels = 0;
      let most = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
        if (d > 0) pixels += 1;
        most = Math.max(most, d);
      }
      return { pixels, most, of: a.data.length / 4 };
    };
    const rest = differ(pictures.solid.rest, pictures.glass.rest);
    const scrolled = differ(pictures.solid.scrolled, pictures.glass.scrolled);
    // One level of 255 at most: the engine lays one layer over another in 8
    // bits, and a tint laid over a plain colour comes out a level off for
    // about half of the pairs of colours (SPEC_GLASS_ROW.md, СР7).
    check(rest.most <= REST_LEVELS, `${theme}: before anything scrolls under the row the two looks are one picture within ${REST_LEVELS} level`, JSON.stringify(rest));
    check(scrolled.most > 8 * REST_LEVELS, `${theme}: scrolled, the looks differ by far more than at rest`, JSON.stringify(scrolled));
    check(scrolled.pixels > 0, `${theme}: with content under the row the glass shows it`, JSON.stringify(scrolled));
    const solidMoved = differ(pictures.solid.rest, pictures.solid.scrolled);
    check(solidMoved.pixels === 0, `${theme}: the solid row shows nothing of what scrolls under it`, JSON.stringify(solidMoved));
    console.log(`${theme}: at rest ${rest.pixels} of ${rest.of} pixels differ (most ${rest.most}); scrolled ${scrolled.pixels} differ (most ${scrolled.most})`);
  }

  for (const material of ["solid", "glass"]) {
    const page = await appBrowser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installBackend, {
      elements: spaceElements().map((element) => ({ ...element, tags: ["Inbox", LONG_PLACE], collections: ["Inbox", LONG_PLACE] })),
      collections: ["Design", LONG_PLACE],
      storage: { "mine.motion": "off", theme: "light", "mine.topRowMaterial": material },
    });
    await page.goto(`${app.origin}${PAGES.tab}`);
    await page.waitForSelector("[data-element-slug]", { timeout: 60_000 });
    await painted(page, 4);
    const field = () => page.getByRole("textbox", { name: "Find or create collection" });

    /** One state of the row, read and held to the look's rule. */
    const state = async (label, { query = false, rows = 1, two = false, overlay = false } = {}) => {
      await painted(page, 4);
      const read = await page.evaluate(rowPaint);
      const where = `${material}, ${label}`;
      check(read.rows === rows, `${where}: ${rows} row(s) on the page`, String(read.rows));
      check((read.topRow === "two") === two, `${where}: the selection's commands ${two ? "stand in a second row" : "stand in the row"}`, String(read.topRow));
      check(read.overlay === overlay, `${where}: the sidebar ${overlay ? "lies over the feed" : "stands beside the feed"}`);
      const spanning = read.painted.filter((entry) => entry.spans);
      if (material === "glass") {
        check(spanning.length === 0, `${where}: no part of the row has a fill or a line of its own`, JSON.stringify(spanning));
        check(read.materials.length > 0 && read.materials.every((entry) => entry.content !== "none" && entry.blur !== "none"), `${where}: every pane draws the material`, JSON.stringify(read.materials));
        if (two) check(read.barLine === read.clear, `${where}: the second row has no line of its own`, String(read.barLine));
      } else {
        const expected = (entry) => (entry.line ? read.border : entry.marked === "sidebar" ? read.sidebar : read.chrome);
        check(spanning.every((entry) => !entry.image && entry.fill === expected(entry) && (entry.line || entry.bar || entry.marked !== null)),
          `${where}: every fill is the row's one value`, JSON.stringify(spanning));
        const search = read.painted.filter((entry) => entry.el.includes("data-sidebar-top-search-surface"));
        check(search.length === 1 && search.every((entry) => entry.fill === (query ? read.sidebar : read.chrome)),
          `${where}: Find or create is ${query ? "the sidebar's surface" : "chrome"}`, JSON.stringify(search));
        check(spanning.filter((entry) => entry.line).length === rows, `${where}: each row ends with the palette's line`);
        check(read.materials.every((entry) => entry.content === "none"), `${where}: no material is drawn`);
        if (two) check(read.barLine === read.border && spanning.some((entry) => entry.bar), `${where}: the second row is chrome with the palette's line`, String(read.barLine));
      }
      return read;
    };

    await state("the sidebar beside the feed");
    await field().fill("De");
    await state("Find or create with a query", { query: true });
    await field().fill("");

    // A part with a fill of its own, past the row's one value: the walk
    // finds it, in either look.
    await page.evaluate(() => {
      const part = document.createElement("div");
      part.setAttribute("data-audit-stray-part", "");
      part.style.cssText = "position:absolute;inset:0;background-color:var(--chrome)";
      document.querySelector('[data-glass-row] [data-glass-row-pane="feed"]').append(part);
    });
    const stray = await page.evaluate(rowPaint);
    check(stray.painted.some((entry) => entry.spans && entry.el.includes("data-audit-stray-part") && entry.marked === null),
      `${material}: a part painted past the row's value is found`);
    await page.evaluate(() => document.querySelector("[data-audit-stray-part]").remove());

    // The selection's commands in a second row: a place whose name takes
    // its half of the row, in a window that keeps the sidebar beside the feed.
    await page.locator(`[data-sidebar-row][data-sidebar-row-key="tag:${LONG_PLACE}"]`).first().click();
    await page.waitForSelector("[data-element-slug]");
    await painted(page, 4);
    await page.locator("[data-element-slug]").first().click({ modifiers: ["Meta"] });
    await page.locator("[data-element-slug]").nth(1).click({ modifiers: ["Meta"] });
    await page.setViewportSize({ width: 700, height: 760 });
    await page.waitForFunction(() => document.querySelector("[data-top-row]")?.getAttribute("data-top-row") === "two");
    await state("the selection's commands in a second row", { two: true });

    // The sidebar over the feed, its row in its panel.
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 520, height: 760 });
    await page.waitForFunction(() => document.querySelector("[data-app-top-sidebar-segment]") === null);
    await page.keyboard.press("Meta+Shift+F");
    await page.waitForSelector("[data-sidebar-overlay-panel] [data-glass-row]");
    await state("the sidebar over the feed", { rows: 2, overlay: true });
    await page.keyboard.type("De");
    await state("the sidebar over the feed, a query", { rows: 2, overlay: true, query: true });

    check(errors.length === 0, `${material}: no page error`, errors.join("; "));
    await page.close();
    if (failures.length === 0) console.log(`PASS the app's row, ${material}: every part takes the row's one fill in each state`);
  }
  assert.deepEqual(failures, []);
} finally {
  await appBrowser?.close();
  await app.close();
}
