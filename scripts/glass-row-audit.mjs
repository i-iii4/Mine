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
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright";
import { PNG } from "pngjs";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

const entry = "/glass-row-audit-entry.js";
const route = "/__glass-row-audit";

/** The material the specification records (СР6, СР7), the light theme's:
 *  the least blur, the two steps over it and the wide blur, for one row and
 *  for the two rows. The wide blur is seen at 1 - sharp at any t; the
 *  row's parts and lines lay their tints over the material at 1 - t. */
const blurs = (top) => ({ least: top * 0.247, step: top * 0.4347, top: top * 0.866 });
/** A computed blur's radius, and whether the layer saturates too. */
const blurOf = (filter) => ({ radius: Number(/^blur\(([\d.]+)px\)/.exec(filter)?.[1]), saturates: / saturate\(1\.2\)$/.test(filter) });
const sameBlur = (filter, radius, saturates = false) => Math.abs(blurOf(filter).radius - radius) < 0.001 && blurOf(filter).saturates === saturates;
const BLURS = blurs(3.7);
const BLURS_TWO = blurs(4.7);
const WIDE_BLUR = "blur(23px)";
const WIDE_BLUR_TWO = "blur(30px)";
/** The share seen through the row (`--glass-row-through`), the light
 *  theme's, and the share of it under the blur of СР6
 *  (`--glass-row-sharp`), as the stylesheet holds them: the checks hold the
 *  rules the material is worked by, whatever the user tunes them to. */
const SHEET = readFileSync(new URL("../src/styles/glassRow.css", import.meta.url), "utf8");
const THROUGH = Number(/--glass-row-through:\s*([\d.]+);/.exec(SHEET)[1]);
const SHARP = Number(/--glass-row-sharp:\s*([\d.]+);/.exec(SHEET)[1]);
const WIDE_SHARE = 1 - SHARP;
const TINT = 1 - THROUGH;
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
            h("div",{"data-glass-row-pane":"sidebar",className:"flex h-full shrink-0 overflow-hidden",style:{width:280}},
              h("div",{"data-top-row-surface":"","data-audit-sidebar-part":"",className:"flex h-full min-w-0 flex-1 items-center"},
                h("span",{"data-audit-row-text":"",className:"text-muted-foreground"},"Find or create")),
              h("div",{"data-top-row-line":"sidebar-edge",className:"h-full w-px shrink-0"}),
              h("span",{"aria-hidden":"true","data-glass-row-material":""})),
            h("div",{"data-glass-row-pane":"feed","data-top-row-surface":"",className:"relative flex h-full min-w-0 flex-1 items-center"},
              h("span",{"aria-hidden":"true","data-glass-row-material":""}))),
          h("div",{className:"relative flex min-h-0 flex-1"},
            h("aside",{"data-sidebar-panel":"",className:"relative flex shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar",style:{width:280}},
              h("nav",{"data-sidebar-scroll":"",className:"relative flex-1 overflow-y-auto pb-8 px-[var(--sidebar-nav-pad-x)] pt-[var(--sidebar-nav-pad-top)]"},
                Array.from({length:80},(_,index)=>h("div",{key:index,"data-audit-sidebar-row":"",tabIndex:0,style:{height:40}},"Row "+index)))),
            h("main",{"data-below-top-row":"",className:"relative isolate min-h-0 flex-1 overflow-hidden"},
              h("div",{"data-main-below-rows":"",className:"relative h-full"},
                h(FeedScrollAuditGrid),
                h("div",{"data-audit-open-element":"",className:"pointer-events-none absolute inset-x-0 bottom-0",style:{top:"var(--top-row-cover, 0px)"}}))))));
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
      wideShare: style.opacity,
      content: style.content,
      fills: style.backgroundImage,
      fill: style.backgroundColor,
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
    // The row's parts and its line: each fill, and the row's line under it.
    parts: ["[data-audit-sidebar-part]", '[data-glass-row-pane="feed"]', "[data-top-row-line]"].map((selector) => {
      const style = getComputedStyle(one(selector));
      return { selector, fill: style.backgroundColor, under: style.boxShadow };
    }),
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
    rightPart: box(one("[data-main-below-rows]")),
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
  assert.equal(glass.rightPart.top, glass.header.top, "glass: the right part reaches the row's top");
  assert.deepEqual(glass.openElement, solid.openElement, "glass: what stands below the rows by their cover keeps its place");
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
    assert.deepEqual(pane.order, ["-3", "-2", "-1"], `${name}: the least blur, the steps, the wide blur, bottom to top`);
    assert.notEqual(pane.holder, "none", `${name}: the material's element is drawn`);
    assert.equal(pane.wideBlur, WIDE_BLUR, `${name}: the wide blur`);
    assert.ok(Math.abs(Number(pane.wideShare) - WIDE_SHARE) < 0.0005, `${name}: the wide blur is seen at ${WIDE_SHARE}, got ${pane.wideShare}`);
    assert.equal(pane.fills, "none", `${name}: the material paints nothing of its own`);
    assert.equal(alphaOf(pane.fill), 0, `${name}: the material paints nothing of its own`);
    assert.equal(pane.top, "0px", `${name}: the material starts at the row's top`);
    for (const bottom of [pane.bottom, pane.leastBottom, pane.holderBottom]) assert.equal(bottom, "-1px", `${name}: every layer runs through the line's pixel`);
  }
  assert.equal(alphaOf(glass.headerFill), 0, "glass: the row under the material has no fill");
  assert.equal(alphaOf(glass.dividerFill), 0, "glass: the line after the row is drawn by the parts over it");
  for (const part of glass.parts) {
    assert.ok(Math.abs(alphaOf(part.fill) - TINT) < 0.002, `glass: ${part.selector} lays its tint at ${TINT}, got ${part.fill}`);
    const under = /^(.*\)) 0px 1px 0px 0px$/.exec(part.under);
    assert.ok(under && Math.abs(alphaOf(under[1]) - TINT) < 0.002, `glass: ${part.selector} draws the row's line under itself at ${TINT}, got ${part.under}`);
  }
  for (const part of solid.parts) {
    assert.equal(alphaOf(part.fill), 1, `solid: ${part.selector} is its own colour`);
    assert.equal(part.under, "none", `solid: ${part.selector} draws no line under itself`);
  }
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
  assert.equal(two.feedPane.fills, "none", "two rows: the material paints nothing of its own");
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
  assert.deepEqual(reduced.parts, solid.parts, "reduce transparency: the parts and the line are the solid look's");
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
  assert.deepEqual(contrast.parts, solid.parts, "more contrast: the parts and the line are the solid look's");
  assert.equal(contrast.feedScroll.top, contrast.header.top, "more contrast: the layout is the glass row's");
  console.log("PASS more contrast: the row is solid");

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await vite.close();
}

// ── The app's own row ───────────────────────────────────────────────────────

/** Every element of the page's rows that paints a share of the row: the rows
 *  (`data-glass-row`), all they hold, the second row with them, and the line
 *  after each. A part of the surface covers the row's height, a line of the
 *  row is as tall and a pixel wide, the line after the row is a pixel tall
 *  across it; a control stands inside the row with room around it and is
 *  content laid over the row, not a share of it. In the glass look the
 *  shares are counted pixel by pixel of the screen: every pixel of the row
 *  and of its line, and of the second row and its line over the feed, is
 *  painted by exactly one part or line (SPEC_GLASS_ROW.md, СР17). */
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
  const alpha = (color) => {
    const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(color);
    if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
    const rgba = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(color);
    return rgba ? Number(rgba[1]) : (color === "transparent" ? 0 : 1);
  };
  const clear = token("transparent");
  const scale = window.devicePixelRatio;
  const painted = [];
  const materials = [];
  const cover = [];
  const rows = [...document.querySelectorAll("[data-glass-row]")].filter((row) => row.getBoundingClientRect().height > 0);
  for (const row of rows) {
    const rowBox = row.getBoundingClientRect();
    const nodes = [row, ...row.querySelectorAll("*")];
    const line = row.nextElementSibling;
    const lineAfter = line?.hasAttribute("data-chrome-divider") === true;
    if (lineAfter) nodes.push(line);
    // The row and its line, after it or, in the element's window's header,
    // inside it; with the second row, that row and its line across the feed.
    const zones = [{ left: rowBox.left, right: rowBox.right, top: rowBox.top, bottom: rowBox.bottom + (lineAfter ? 1 : 0) }];
    const bar = row.querySelector("[data-top-row-bar]");
    const second = bar !== null && getComputedStyle(bar).position === "absolute";
    if (second) {
      const feed = row.querySelector('[data-glass-row-pane="feed"]').getBoundingClientRect();
      zones.push({ left: feed.left, right: rowBox.right, top: rowBox.bottom + 1, bottom: bar.getBoundingClientRect().bottom + 1 });
    }
    const shares = [];
    for (const el of nodes) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);
      const surface = box.height >= rowBox.height - 1 && box.width >= 1;
      const across = box.height <= 1 && box.width >= rowBox.width - 1;
      const isBar = second && el === bar;
      const spans = surface || across || isBar;
      const fills = style.backgroundColor !== clear || style.backgroundImage !== "none";
      if (fills) {
        painted.push({
          el: name(el), fill: style.backgroundColor, image: style.backgroundImage !== "none", spans, line: across,
          upright: surface && box.width <= 1,
          marked: el.hasAttribute("data-top-row-surface") ? el.getAttribute("data-top-row-surface") : null,
          lineMark: el.hasAttribute("data-top-row-line") ? el.getAttribute("data-top-row-line") : null,
          bar: isBar,
        });
      }
      if (!spans) continue;
      const width = (side) => Number.parseFloat(style[`border${side}Width`]);
      const paints = (color) => alpha(color) > 0;
      if (fills && paints(style.backgroundColor)) {
        const inset = style.backgroundClip === "padding-box";
        shares.push({ el: name(el), what: "fill", left: box.left + (inset ? width("Left") : 0), right: box.right - (inset ? width("Right") : 0), top: box.top + (inset ? width("Top") : 0), bottom: box.bottom - (inset ? width("Bottom") : 0) });
      }
      for (const side of ["Top", "Right", "Bottom", "Left"]) {
        if (width(side) === 0 || !paints(style[`border${side}Color`])) continue;
        const edge = { Top: { bottom: box.top + width("Top") }, Bottom: { top: box.bottom - width("Bottom") }, Left: { right: box.left + width("Left") }, Right: { left: box.right - width("Right") } }[side];
        shares.push({ el: name(el), what: `border ${side}`, left: box.left, right: box.right, top: box.top, bottom: box.bottom, ...edge });
      }
      const shadow = /^(.*\)|[a-z]+) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px$/.exec(style.boxShadow);
      if (style.boxShadow !== "none") {
        if (!shadow || Number(shadow[4]) !== 0 || Number(shadow[5]) !== 0) {
          shares.push({ el: name(el), what: `unread shadow ${style.boxShadow}`, left: box.left, right: box.right, top: box.top, bottom: box.bottom });
        } else if (paints(shadow[1])) {
          // A shadow is painted outside its box only: moved straight down,
          // it is the strip under the box.
          const dx = Number(shadow[2]);
          const dy = Number(shadow[3]);
          if (dx !== 0 || dy <= 0) shares.push({ el: name(el), what: `unread shadow ${style.boxShadow}`, left: box.left, right: box.right, top: box.top, bottom: box.bottom });
          else shares.push({ el: name(el), what: "line under", left: box.left, right: box.right, top: box.bottom, bottom: box.bottom + dy });
        }
      }
    }
    // Pixel by pixel of the screen: each edge lands on the device pixel it
    // rounds to, as WebKit snaps a box's edges.
    const px = (value) => Math.round(value * scale);
    for (const zone of zones) {
      const x0 = px(zone.left);
      const y0 = px(zone.top);
      const w = px(zone.right) - x0;
      const h = px(zone.bottom) - y0;
      const count = new Uint8Array(w * h);
      for (const share of shares) {
        const left = Math.max(px(share.left), x0);
        const right = Math.min(px(share.right), x0 + w);
        const top = Math.max(px(share.top), y0);
        const bottom = Math.min(px(share.bottom), y0 + h);
        for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) count[(y - y0) * w + (x - x0)] += 1;
      }
      const holes = [];
      const doubles = [];
      for (let i = 0; i < count.length; i += 1) {
        if (count[i] === 1) continue;
        const at = { x: (x0 + (i % w)) / scale, y: (y0 + Math.floor(i / w)) / scale };
        (count[i] === 0 ? holes : doubles).push(at);
      }
      const owners = (at) => shares.filter((share) => px(share.left) <= at.x * scale && at.x * scale < px(share.right) && px(share.top) <= at.y * scale && at.y * scale < px(share.bottom)).map((share) => `${share.el} ${share.what}`);
      cover.push({
        zone, pixels: count.length, holes: holes.length, doubles: doubles.length,
        firstHole: holes[0] ?? null,
        firstDouble: doubles[0] ? { ...doubles[0], by: owners(doubles[0]) } : null,
      });
    }
    for (const pane of row.querySelectorAll("[data-glass-row-pane]")) {
      if (pane.getBoundingClientRect().width === 0) continue;
      const under = getComputedStyle(pane, "::after");
      const wide = getComputedStyle(pane, "::before");
      materials.push({ pane: pane.getAttribute("data-glass-row-pane"), content: under.content, blur: under.backdropFilter || under.webkitBackdropFilter || "none", paints: wide.backgroundImage !== "none" || wide.backgroundColor !== clear });
    }
  }
  const bar = document.querySelector("[data-top-row-bar]");
  return {
    rows: rows.length,
    topRow: document.querySelector("[data-top-row]")?.getAttribute("data-top-row") ?? null,
    overlay: document.querySelector("[data-sidebar-overlay-panel]") !== null,
    // The second row's line, the shadow under it.
    barLine: bar ? (/^(.*\)|[a-z]+) 0px 1px 0px 0px$/.exec(getComputedStyle(bar).boxShadow)?.[1] ?? getComputedStyle(bar).boxShadow) : null,
    // Where the second row stands against the feed and the window, and
    // whether its commands are cut (SPEC_NARROW_WINDOW.md, У10).
    barPlace: bar && getComputedStyle(bar).position === "absolute" ? (() => {
      const box = bar.getBoundingClientRect();
      const feed = document.querySelector("main[data-below-top-row]").getBoundingClientRect();
      const cut = [...bar.querySelectorAll("[data-top-row-part]")].filter((part) => {
        const own = part.getBoundingClientRect();
        return own.width > 0 && (own.left < Math.max(box.left, 0) - 0.5 || own.right > Math.min(box.right, document.documentElement.clientWidth) + 0.5);
      }).map((part) => part.textContent.trim());
      return { left: box.left, right: box.right, feedLeft: feed.left, windowRight: document.documentElement.clientWidth, cut };
    })() : null,
    chrome: token("var(--chrome)"), sidebar: token("var(--sidebar)"), border: token("var(--border)"), sidebarBorder: token("var(--sidebar-border)"), clear,
    painted, materials, cover,
  };
}

/** The most the row's picture at rest may differ between the looks, in
 *  levels of 255 of a channel. */
const REST_LEVELS = 1;

/** A collection whose name fills the half of the row a place may take. */
const LONG_PLACE = "A collection with a name long enough to take its half of the row";

/** Elements of a space whose place fills its half of the row; the first a
 *  note long enough to scroll under the rows when it is open. */
const LONG_NOTE = ["# Element 1", ...Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\nA paragraph of the note, long enough to wrap over the reading column and to pass under the rows when the note scrolls: part ${i + 1}.`)].join("\n\n");
const longPlaceElements = () => spaceElements().map((element) => ({
  ...element,
  tags: ["Inbox", LONG_PLACE],
  collections: ["Inbox", LONG_PLACE],
  ...(element.slug === "element-1" ? { body: LONG_NOTE, preview_text: "A long note" } : {}),
}));

/** The sidebar's width as a drag or a collapse writes it in one frame:
 *  on the root and on every node laid out by it (sidebarWidth.ts). */
function setSidebarWidth(value) {
  document.documentElement.style.setProperty("--sidebar-width", value);
  for (const node of document.querySelectorAll("[style*='--sidebar-width']")) node.style.setProperty("--sidebar-width", value);
}

/** Pixels of two pictures of one size that differ, and by how much at most;
 *  with `inside`, only the pixels for which it is true (x, y in pixels of
 *  the picture). */
function differ(a, b, inside = null) {
  let pixels = 0;
  let most = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (inside && !inside((i / 4) % a.width, Math.floor(i / 4 / a.width))) continue;
    const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
    if (d > 0) pixels += 1;
    most = Math.max(most, d);
  }
  return { pixels, most, of: a.data.length / 4 };
}

const app = await serveBuiltApp({ name: "glass-row-audit" });
let appBrowser;
try {
  appBrowser = await webkit.launch({ headless: true });
  const failures = [];
  const check = (ok, label, detail = "") => {
    if (!ok) failures.push(`${label}${detail ? ` (${detail})` : ""}`);
  };

  // WebKit without a window may open no more than 69 pages in one browser:
  // on 13.12.2026, with the screen locked, the 70th never started loading,
  // about:blank too, while the same day before it opened over 90. The check
  // opens about a hundred, so it starts a new browser every 30 pages.
  const PAGES_PER_BROWSER = 30;
  let pagesOpened = 0;
  /** A page of the app in one look, theme and scale, brought to a state. */
  const open = async ({ material, theme, scale, width = 1200, opening = false, label = "" }) => {
    if (pagesOpened > 0 && pagesOpened % PAGES_PER_BROWSER === 0) {
      await appBrowser.close();
      appBrowser = await webkit.launch({ headless: true });
    }
    pagesOpened += 1;
    const page = await appBrowser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: scale });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installBackend, {
      elements: longPlaceElements(),
      collections: ["Design", LONG_PLACE],
      storage: { "mine.motion": "off", theme, "mine.topRowMaterial": material, ...(STATE_STORAGE[label] ?? {}) },
      // While the space opens: the backend never answers its opening.
      relayed: opening ? ["open_vault"] : [],
    });
    if (opening) {
      await page.addInitScript(() => { window.__auditRelay = () => new Promise(() => {}); });
      await page.goto(`${app.origin}${PAGES.tab}`);
      await page.waitForSelector("[data-glass-row]");
    } else {
      await page.goto(`${app.origin}${PAGES.tab}`);
      await page.waitForSelector("[data-element-slug]", { timeout: 60_000 });
    }
    await painted(page, 4);
    return { page, errors };
  };
  const field = (page) => page.getByRole("textbox", { name: "Find or create collection" });
  /** What a state stores before its page loads: the element's view. */
  const STATE_STORAGE = { "an element in its window": { "mine.detail.elementView": "peek" } };

  /** The open element: its first element pressed, the editor holding the
   *  note. */
  const openElement = async (page) => {
    await page.locator('[data-element-slug="element-1"]').first().click();
    await page.waitForSelector("[data-detail-root] [data-detail-scroll] .cm-content", { timeout: 20_000 });
    await painted(page, 6);
  };
  /** The states of the row, each brought about on a page already open. */
  const STATES = [
    ["the sidebar beside the feed", async () => {}],
    ["Find or create with a query", async (page) => { await field(page).fill("De"); }],
    ["a drag's width between pixels", async (page) => { await page.evaluate(setSidebarWidth, "263.37px"); }],
    ["the sidebar collapsed", async (page) => {
      await page.keyboard.press("Meta+Control+s");
      await page.waitForFunction(() => document.querySelector("[data-app-top-sidebar-segment]")?.getBoundingClientRect().width === 0);
    }],
    ["the selection's commands in a second row", async (page) => {
      await page.locator(`[data-sidebar-row][data-sidebar-row-key="tag:${LONG_PLACE}"]`).first().click();
      await page.waitForSelector("[data-element-slug]");
      await painted(page, 4);
      await page.locator("[data-element-slug]").first().click({ modifiers: ["Meta"] });
      await page.locator("[data-element-slug]").nth(1).click({ modifiers: ["Meta"] });
      await page.setViewportSize({ width: 700, height: 760 });
      await page.waitForFunction(() => document.querySelector("[data-top-row]")?.getAttribute("data-top-row") === "two");
    }],
    ["the sidebar over the feed", async (page) => {
      await page.setViewportSize({ width: 520, height: 760 });
      await page.waitForFunction(() => document.querySelector("[data-app-top-sidebar-segment]") === null);
      await page.keyboard.press("Meta+Shift+F");
      await page.waitForSelector("[data-sidebar-overlay-panel] [data-glass-row]");
    }],
    ["the sidebar over the feed, a query", async (page) => {
      await page.setViewportSize({ width: 520, height: 760 });
      await page.waitForFunction(() => document.querySelector("[data-app-top-sidebar-segment]") === null);
      await page.keyboard.press("Meta+Shift+F");
      await page.waitForSelector("[data-sidebar-overlay-panel] [data-glass-row]");
      await page.keyboard.type("De");
    }],
    // The right part's other surfaces (SPEC_GLASS_ROW.md, СР3).
    ["an element open full page", openElement],
    ["an element in its window", async (page) => {
      await openElement(page);
      await page.waitForSelector("[data-element-peek-plate]");
    }],
    ["the graph", async (page) => {
      await page.getByRole("tab", { name: "Graph" }).click();
      await page.waitForSelector("[data-graph-view]");
      await painted(page, 6);
    }],
  ];

  /** What lies under the rows at rest (SPEC_GLASS_ROW.md, СР3, СР7): the
   *  place under every part and line of a row that is seen (no scrim over
   *  it), with the rows hidden, against the surface the part's tint is
   *  worked for (`--glass-row-under`, else its pane's colour). The tint
   *  gives the row its own colour over that surface and over no other. */
  const underRows = async (page) => {
    const targets = await page.evaluate(() => {
      const color = (host) => {
        const probe = document.createElement("span");
        probe.style.cssText = "position:absolute;width:0;height:0;background-color:var(--glass-row-under, var(--glass-row-pane-color))";
        host.append(probe);
        const value = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d");
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const list = [];
      for (const row of document.querySelectorAll("[data-glass-row]")) {
        for (const el of row.querySelectorAll("[data-glass-row-pane] :is([data-top-row-surface], [data-top-row-line]), [data-glass-row-pane]:is([data-top-row-surface], [data-top-row-line])")) {
          const box = el.getBoundingClientRect();
          if (box.width < 1 || box.height < 1) continue;
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          if (!hit || !row.contains(hit)) continue;
          // The rounded corners of what clips the row (the element's window):
          // a pixel there is outside the part, which paints nothing on it.
          const corners = [];
          for (let node = el.parentElement; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            const radius = Number.parseFloat(style.borderTopLeftRadius) || 0;
            if (style.overflow === "visible" || radius === 0) continue;
            const clip = node.getBoundingClientRect();
            for (const [x, y] of [[clip.left, clip.top], [clip.right - radius, clip.top], [clip.left, clip.bottom - radius], [clip.right - radius, clip.bottom - radius]]) corners.push([x, y, radius]);
          }
          list.push({ el: el.outerHTML.slice(0, 90), left: box.left, right: box.right, top: box.top, bottom: box.bottom + 1, expected: color(el), corners });
        }
      }
      for (const node of document.querySelectorAll("[data-glass-row], [data-top-row-bar]")) node.style.setProperty("visibility", "hidden", "important");
      return list;
    });
    await painted(page, 3);
    const shot = PNG.sync.read(await page.screenshot());
    await page.evaluate(() => {
      for (const node of document.querySelectorAll("[data-glass-row], [data-top-row-bar]")) node.style.removeProperty("visibility");
    });
    await painted(page, 2);
    const scale = shot.width / (await page.evaluate(() => document.documentElement.clientWidth));
    let most = 0;
    let worst = null;
    for (const target of targets) {
      for (let y = Math.round(target.top * scale); y < Math.round(target.bottom * scale); y += 1) {
        for (let x = Math.round(target.left * scale); x < Math.round(target.right * scale); x += 1) {
          if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) continue;
          if (target.corners.some(([left, top, size]) => x >= Math.floor(left * scale) && x < Math.ceil((left + size) * scale) && y >= Math.floor(top * scale) && y < Math.ceil((top + size) * scale))) continue;
          const i = (y * shot.width + x) * 4;
          const d = Math.max(...[0, 1, 2].map((c) => Math.abs(shot.data[i + c] - target.expected[c])));
          if (d > most) {
            most = d;
            worst = { el: target.el, expected: target.expected, got: [...shot.data.slice(i, i + 3)], x: x / scale, y: y / scale };
          }
        }
      }
    }
    return { targets: targets.length, most, worst };
  };

  /** The rows themselves on the screen, a test of a pixel of a picture at
   *  `scale` from the page's top left: every row and its line, the second
   *  row and its line, and nothing round them, a scrim over the feed beside
   *  the element's window included. */
  const rowsOnly = async (page, scale) => {
    const boxes = await page.evaluate(() => {
      const list = [];
      for (const row of document.querySelectorAll("[data-glass-row]")) {
        const box = row.getBoundingClientRect();
        if (box.height === 0) continue;
        const after = row.nextElementSibling?.hasAttribute("data-chrome-divider") ? 1 : 0;
        list.push([box.left, box.top, box.right, box.bottom + after]);
      }
      const bar = document.querySelector("[data-top-row-bar]");
      if (bar && getComputedStyle(bar).position === "absolute") {
        const box = bar.getBoundingClientRect();
        list.push([box.left, box.top, box.right, box.bottom + 1]);
      }
      return list;
    });
    const rects = boxes.map((box) => box.map((value) => Math.round(value * scale)));
    return (x, y) => rects.some(([left, top, right, bottom]) => x >= left && x < right && y >= top && y < bottom);
  };

  /** The rows' region on the screen: every row, its line and the second row. */
  const rowsClip = (page) => page.evaluate(() => {
    let bottom = 0;
    for (const row of document.querySelectorAll("[data-glass-row]")) {
      const box = row.getBoundingClientRect();
      if (box.height > 0) bottom = Math.max(bottom, box.bottom + 1);
    }
    const bar = document.querySelector("[data-top-row-bar]");
    if (bar && getComputedStyle(bar).position === "absolute") bottom = Math.max(bottom, bar.getBoundingClientRect().bottom + 1);
    return { x: 0, y: 0, width: document.documentElement.clientWidth, height: Math.ceil(bottom) };
  });

  // Before anything scrolls under the row its picture is the same in both
  // looks, in every state, light and dark, at 1x and 2x; the opening row too.
  for (const theme of ["light", "dark"]) {
    for (const scale of [1, 2]) {
      for (const [label, reach] of [["the space opening", null], ...STATES]) {
        const pictures = {};
        for (const material of ["solid", "glass"]) {
          const { page, errors } = await open({ material, theme, scale, opening: reach === null, label });
          if (reach) await reach(page);
          await painted(page, 4);
          pictures[material] = PNG.sync.read(await page.screenshot({ clip: await rowsClip(page) }));
          pictures.inside = await rowsOnly(page, scale);
          if (material === "glass") {
            const under = await underRows(page);
            check(under.most <= 1, `${theme} ${scale}x, ${label}: under every part and line of the rows lies the surface its tint is worked for`, JSON.stringify(under));
          }
          check(errors.length === 0, `${theme} ${scale}x, ${label}, ${material}: no page error`, errors.join("; "));
          await page.close();
        }
        const same = pictures.solid.width === pictures.glass.width && pictures.solid.height === pictures.glass.height;
        check(same, `${theme} ${scale}x, ${label}: the rows take the same place in both looks`);
        if (!same) continue;
        const rest = differ(pictures.solid, pictures.glass, pictures.inside);
        // One level of 255 at most: the engine lays one layer over another in
        // 8 bits, and a tint laid over a plain colour comes out a level off for
        // about half of the pairs of colours (SPEC_GLASS_ROW.md, СР7).
        check(rest.most <= REST_LEVELS, `${theme} ${scale}x, ${label}: before anything scrolls under the row the two looks are one picture within ${REST_LEVELS} level`, JSON.stringify(rest));
        console.log(`${theme} ${scale}x, ${label}: at rest ${rest.pixels} of ${rest.of} pixels differ (most ${rest.most})`);
      }
    }
  }

  // Scrolled, the glass shows what passes under the row; the solid row does
  // not: the feed and the sidebar's list, the open element full page and in
  // its window. Over the open element the feed is never seen: scrolled or
  // not, the glass row's picture does not change with the feed's scroll.
  const SCROLLED = [
    ["the feed", null, ["[data-grid-scroll]", "[data-sidebar-scroll]"]],
    ["an element open full page", openElement, ["[data-detail-root] [data-detail-scroll]"]],
    ["an element in its window", async (page) => { await openElement(page); await page.waitForSelector("[data-element-peek-plate]"); }, ["[data-element-peek] [data-detail-scroll]"]],
  ];
  for (const theme of ["light", "dark"]) {
    for (const [label, reach, areas] of SCROLLED) {
      const pictures = {};
      for (const material of ["solid", "glass"]) {
        const { page } = await open({ material, theme, scale: 2, label });
        if (reach) await reach(page);
        await painted(page, 4);
        const clip = await rowsClip(page);
        const rest = PNG.sync.read(await page.screenshot({ clip }));
        let feedMoved = null;
        if (label === "an element open full page") {
          // The feed under the open element moves: the row shows none of it.
          await page.evaluate(() => { document.querySelector("[data-grid-scroll]").scrollTop = 300; });
          await painted(page, 4);
          feedMoved = differ(rest, PNG.sync.read(await page.screenshot({ clip })));
        }
        const moved = await page.evaluate((selectors) => selectors.map((selector) => {
          const area = document.querySelector(selector);
          area.scrollTop = selector === "[data-sidebar-scroll]" ? 20 : 300;
          return area.scrollTop;
        }), areas);
        await painted(page, 4);
        pictures[material] = { rest, feedMoved, moved, scrolled: PNG.sync.read(await page.screenshot({ clip })) };
        await page.close();
      }
      const where = `${theme}, ${label}`;
      check(pictures.glass.moved[0] > 0, `${where}: the area scrolls`, JSON.stringify(pictures.glass.moved));
      const scrolled = differ(pictures.solid.scrolled, pictures.glass.scrolled);
      check(scrolled.most > 2 * REST_LEVELS, `${where}: scrolled, the looks differ by more than at rest`, JSON.stringify(scrolled));
      const glassMoved = differ(pictures.glass.rest, pictures.glass.scrolled);
      check(glassMoved.pixels > 0, `${where}: with content under the row the glass shows it`, JSON.stringify(glassMoved));
      const solidMoved = differ(pictures.solid.rest, pictures.solid.scrolled);
      check(solidMoved.pixels === 0, `${where}: the solid row shows nothing of what scrolls under it`, JSON.stringify(solidMoved));
      if (pictures.glass.feedMoved) {
        check(pictures.glass.feedMoved.pixels === 0, `${where}: the feed under the open element is not seen through the row`, JSON.stringify(pictures.glass.feedMoved));
      }
      console.log(`${where}: scrolled ${scrolled.pixels} pixels differ from solid (most ${scrolled.most})`);
    }
  }

  // Every element of the rows in every state, held to the look's rule.
  for (const material of ["solid", "glass"]) {
    // The shares are counted at both scales the screen may have; the solid
    // look's values do not depend on the scale.
    for (const scale of material === "glass" ? [1, 2] : [1]) {
      for (const [label, reach] of [["the space opening", null], ...STATES]) {
        const { page, errors } = await open({ material, theme: "light", scale, opening: reach === null, label });
        if (reach) await reach(page);
        await painted(page, 4);
        const read = await page.evaluate(rowPaint);
        const where = `${material} ${scale}x, ${label}`;
        const two = label.includes("second row");
        const overlay = label.includes("over the feed");
        const query = label.includes("query");
        const rows = overlay || label.includes("its window") ? 2 : 1;
        check(read.rows === rows, `${where}: ${rows} row(s) on the page`, String(read.rows));
        check((read.topRow === "two") === two, `${where}: the selection's commands ${two ? "stand in a second row" : "stand in the row"}`, String(read.topRow));
        if (two) {
          const place = read.barPlace;
          check(place !== null && Math.abs(place.left - place.feedLeft) < 0.5 && Math.abs(place.right - place.windowRight) < 0.5 && place.cut.length === 0,
            `${where}: the second row runs from the feed's left edge to the window's right edge, its commands whole`, JSON.stringify(place));
        }
        check(read.overlay === overlay, `${where}: the sidebar ${overlay ? "lies over the feed" : "stands beside the feed"}`);
        const spanning = read.painted.filter((entry) => entry.spans);
        // A share of the row is a part, a line of the row, the second row or
        // the line after the row; nothing else spans it.
        check(spanning.every((entry) => entry.marked !== null || entry.lineMark !== null || entry.bar || entry.line),
          `${where}: every share of the row is a marked part or line`, JSON.stringify(spanning.filter((entry) => entry.marked === null && entry.lineMark === null && !entry.bar && !entry.line)));
        if (material === "glass") {
          for (const zone of read.cover) {
            check(zone.holes === 0 && zone.doubles === 0, `${where}: every pixel of the row and its line is painted by one part or line`, JSON.stringify(zone));
          }
          check(spanning.every((entry) => entry.line ? alphaOf(entry.fill) === 0 : Math.abs(alphaOf(entry.fill) - (1 - THROUGH)) < 0.002),
            `${where}: every part and line lays its tint at ${1 - THROUGH}, the line after the row is drawn by them`, JSON.stringify(spanning.map((entry) => [entry.el, entry.fill])));
          check(read.materials.length > 0 && read.materials.every((entry) => entry.content !== "none" && entry.blur !== "none" && !entry.paints), `${where}: every pane draws the material, which paints nothing`, JSON.stringify(read.materials));
          if (two) check(alphaOf(read.barLine) > 0 && alphaOf(read.barLine) < 1, `${where}: the second row's line is tinted as the row's lines`, String(read.barLine));
        } else {
          const expected = (entry) => (entry.line ? read.border
            : entry.lineMark === "sidebar-edge" ? read.sidebarBorder
              : entry.lineMark !== null ? read.border
                : entry.marked === "sidebar" ? read.sidebar : read.chrome);
          check(spanning.every((entry) => !entry.image && entry.fill === expected(entry)),
            `${where}: every fill and line is the row's one value`, JSON.stringify(spanning));
          const search = read.painted.filter((entry) => entry.el.includes("data-sidebar-top-search-surface"));
          if (label !== "the space opening" && label !== "the sidebar collapsed") {
            check(search.length === 1 && search.every((entry) => entry.fill === (query ? read.sidebar : read.chrome)),
              `${where}: Find or create is ${query ? "the sidebar's surface" : "chrome"}`, JSON.stringify(search));
          }
          check(spanning.filter((entry) => entry.line).length === rows, `${where}: each row ends with the palette's line`);
          check(read.materials.every((entry) => entry.content === "none"), `${where}: no material is drawn`);
          if (two) check(read.barLine === read.border && spanning.some((entry) => entry.bar), `${where}: the second row is chrome with the palette's line`, String(read.barLine));
        }
        if (label === "the sidebar beside the feed") {
          // A part and a line with fills of their own, past the row's values:
          // the walk finds each, in either look.
          for (const [stray, css] of [["part", "position:absolute;inset:0;background-color:var(--chrome)"], ["line", "position:absolute;top:0;bottom:0;left:40%;width:1px;background-color:var(--border)"]]) {
            await page.evaluate(([kind, text]) => {
              const node = document.createElement("div");
              node.setAttribute("data-audit-stray", kind);
              node.style.cssText = text;
              document.querySelector('[data-glass-row] [data-glass-row-pane="feed"]').append(node);
            }, [stray, css]);
            const strayRead = await page.evaluate(rowPaint);
            const found = strayRead.painted.some((entry) => entry.spans && entry.el.includes("data-audit-stray") && entry.marked === null && entry.lineMark === null)
              && (material === "solid" || strayRead.cover.some((zone) => zone.doubles > 0));
            check(found, `${material} ${scale}x: a ${stray} painted past the row's values is found`);
            await page.evaluate(() => document.querySelector("[data-audit-stray]").remove());
          }
        }
        check(errors.length === 0, `${where}: no page error`, errors.join("; "));
        await page.close();
      }
    }
    if (failures.length === 0) console.log(`PASS the app's row, ${material}: every part and line takes the row's values in each state`);
  }
  assert.deepEqual(failures, []);
} finally {
  await appBrowser?.close();
  await app.close();
}
