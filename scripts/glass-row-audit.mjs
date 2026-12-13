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
// Starts and stops its own Vite.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";

const entry = "/glass-row-audit-entry.js";
const route = "/__glass-row-audit";

/** The material the specification records (СР6, СР7, СР8). */
// The light theme's numbers (СР6 to СР8); the line's share is divided by the
// layer's, which is seen at LAYER_SHARE.
const BLUR = "blur(3.7px) saturate(1.2)";
const BLUR_TWO = "blur(4.7px) saturate(1.2)";
const WIDE_BLUR = "blur(23px)";
const WIDE_BLUR_TWO = "blur(30px)";
const LAYER_SHARE = 0.8;
const TINT = 0.76;
const LINE_ALPHA = 0.1 / LAYER_SHARE;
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
          h(ChromeRow,{as:"header",separator:"bottom",className:"bg-chrome","data-glass-row":""},
            h("div",{"data-glass-row-pane":"sidebar",className:"h-full shrink-0 overflow-hidden border-r border-sidebar-border",style:{width:280}},
              h("span",{"data-audit-row-text":"",className:"text-muted-foreground"},"Find or create")),
            h("div",{"data-glass-row-pane":"feed",className:"relative flex h-full min-w-0 flex-1 items-center"})),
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
    const style = getComputedStyle(one(selector), "::before");
    const under = getComputedStyle(one(selector), "::after");
    return {
      wideBlur: style.backdropFilter || style.webkitBackdropFilter,
      layerShare: style.opacity,
      underOrder: under.zIndex,
      fade: under.maskImage || under.webkitMaskImage,
      content: style.content,
      blur: under.backdropFilter || under.webkitBackdropFilter,
      fill: style.backgroundColor,
      line: style.borderBottomColor,
      lineWidth: style.borderBottomWidth,
      top: style.top,
      bottom: style.bottom,
    };
  };
  const scroll = one("[data-grid-scroll]");
  const elements = [...document.querySelectorAll('[data-grid-scroll] [data-feed-grid-item-live="true"]')].map(box);
  const nav = one("[data-sidebar-scroll]");
  const text = one("[data-audit-row-text]");
  return {
    header: box(one("header")),
    headerFill: getComputedStyle(one("header")).backgroundColor,
    dividerShown: getComputedStyle(one("header + [data-chrome-divider]")).visibility,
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
  assert.equal(solid.dividerShown, "visible", "solid: the row's line is the divider");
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
  for (const [name, pane] of [["feed", glass.feedPane], ["sidebar", glass.sidebarPane]]) {
    assert.equal(pane.blur, BLUR, `${name}: the blur`);
    assert.ok(Math.abs(alphaOf(pane.fill) - TINT) < 0.0005, `${name}: the tint is ${TINT}, got ${pane.fill}`);
    assert.equal(pane.wideBlur, WIDE_BLUR, `${name}: the wide blur`);
    assert.equal(Number(pane.layerShare), LAYER_SHARE, `${name}: the share of the pane colour's layer`);
    assert.equal(pane.underOrder, "-2", `${name}: the fading blur lies under the pane colour's layer`);
    assert.match(pane.fade, /^linear-gradient\(/, `${name}: the blur fades by one gradient`);
    assert.ok(Number.parseFloat(pane.lineWidth) > 0 && Number.parseFloat(pane.lineWidth) <= 1, `${name}: the line is a hairline at the lower edge, got ${pane.lineWidth}`);
    assert.ok(Math.abs(alphaOf(pane.line) - LINE_ALPHA) < 0.0005, `${name}: the line is ${LINE_ALPHA}, got ${pane.line}`);
    assert.equal(pane.top, "0px", `${name}: the material starts at the row's top`);
    assert.equal(pane.bottom, "-1px", `${name}: the material runs through the line's pixel`);
  }
  assert.equal(alphaOf(glass.headerFill), 0, "glass: the row has no fill of its own");
  assert.equal(glass.dividerShown, "hidden", "glass: the divider is not drawn");
  console.log(`PASS material: ${BLUR} under ${WIDE_BLUR}, tint ${TINT} at ${LAYER_SHARE}, line ${LINE_ALPHA} in both panes`);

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
  assert.equal(two.feedPane.blur, BLUR_TWO, "two rows: the blur of a zone of two rows");
  assert.equal(two.feedPane.wideBlur, WIDE_BLUR_TWO, "two rows: the wide blur of a zone of two rows");
  assert.equal(two.sidebarPane.bottom, "-1px", "two rows: the sidebar's material keeps one row");
  console.log("PASS two rows: the feed is covered by two steps under one material");

  // Reduce transparency, as the backend's reading marks the root: the row
  // is solid, the content still passes under it.
  await page.evaluate(() => document.documentElement.setAttribute("data-reduce-transparency", ""));
  await settle();
  const reduced = await page.evaluate(read);
  assert.equal(reduced.feedPane.blur, "none", "reduce transparency: no blur");
  assert.equal(reduced.feedPane.wideBlur, "none", "reduce transparency: no wide blur");
  assert.equal(alphaOf(reduced.feedPane.fill), 1, "reduce transparency: the fill is opaque");
  assert.equal(Number(reduced.feedPane.layerShare), 1, "reduce transparency: the fill is seen whole");
  assert.equal(reduced.sidebarPane.blur, "none", "reduce transparency: no blur over the sidebar");
  assert.equal(alphaOf(reduced.sidebarPane.fill), 1, "reduce transparency: the sidebar's fill is opaque");
  assert.equal(reduced.feedScroll.top, reduced.header.top, "reduce transparency: the layout is the glass row's");
  await page.evaluate(() => document.documentElement.removeAttribute("data-reduce-transparency"));
  await settle();
  assert.equal((await page.evaluate(read)).feedPane.blur, BLUR, "reduce transparency off: the glass is back");
  console.log("PASS reduce transparency: the row is solid by the root's mark");

  // Increase contrast: the row is solid, the content still passes under it.
  await page.emulateMedia({ contrast: "more" });
  await settle();
  const contrast = await page.evaluate(read);
  assert.equal(contrast.feedPane.blur, "none", "more contrast: no blur");
  assert.equal(contrast.feedPane.wideBlur, "none", "more contrast: no wide blur");
  assert.equal(alphaOf(contrast.feedPane.fill), 1, "more contrast: the fill is opaque");
  assert.equal(contrast.sidebarPane.blur, "none", "more contrast: no blur over the sidebar");
  assert.equal(alphaOf(contrast.sidebarPane.fill), 1, "more contrast: the sidebar's fill is opaque");
  assert.equal(contrast.feedScroll.top, contrast.header.top, "more contrast: the layout is the glass row's");
  console.log("PASS more contrast: the row is solid");

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await vite.close();
}
