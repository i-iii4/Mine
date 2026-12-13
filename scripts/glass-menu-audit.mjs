// The glass menus in headless Chromium (SPEC_GLASS_MENUS.md): the app's own
// menu, its submenu, a menu taller than the page and the note editor's `[[`
// list, each opened as a person opens it, over the page's plain background
// and over stripes of full contrast, in both themes at 2x.
//
// - Solid: every menu is its layer's colour and line, with no blur.
// - Glass: every menu blurs its backdrop by the row's wide blur and
//   saturation, and lays its fill and line at 1 - t, t the row's share seen
//   through as glassRow.css holds it (ГМ1–ГМ3). Over the plain background
//   the menu's pixels are the solid menu's within one level (ГМ3). Over the
//   stripes they are not, and no edge of a stripe shows sharp through the
//   menu, its submenu or the tall menu scrolled (ГМ2, ГМ4).
// - The submenu stands beside its menu, not inside it, and no element over
//   a menu is a backdrop root that would leave it nothing to blur (ГМ4).
// - Reduce transparency (the root's mark), Increase contrast (the media
//   query) and the menu window's page are solid (ГМ5, ГМ6).
//
// Headless WebKit draws no backdrop blur on its snapshots
// (SPEC_GLASS_ROW.md, «Проверки»), so the look is Chromium's; the computed
// values are the same rules in either engine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";

const entry = "/glass-menu-audit-entry.js";
const route = "/__glass-menu-audit";

/** The row's value the menus take (glassRow.css): the share seen through,
 *  per theme. The menus' own (glassMenu.css): the blur and the saturation
 *  of the system's HUD material, per theme (ГМ2). */
const ROW_SHEET = readFileSync(new URL("../src/styles/glassRow.css", import.meta.url), "utf8");
const THROUGH = (() => {
  const values = [...ROW_SHEET.matchAll(/--glass-row-through:\s*([\d.]+);/g)].map((match) => Number(match[1]));
  return { light: values[0], dark: values[1] };
})();
const MENU_SHEET = readFileSync(new URL("../src/styles/glassMenu.css", import.meta.url), "utf8");
const MENU_BLUR = /--glass-menu-blur:\s*([\d.]+px);/.exec(MENU_SHEET)[1];
const SATURATION = (() => {
  const values = [...MENU_SHEET.matchAll(/--glass-menu-saturation:\s*([\d.]+);/g)].map((match) => match[1]);
  return { light: values[0], dark: values[1] };
})();
const SCALE = 2;
/** One level of 255: WebKit and Chromium lay layers in 8 bits. */
const NEAR = 1;
/** The most a step between two neighbouring pixels of a menu's empty row
 *  may be over the stripes, a third of a stripe's edge seen sharp through
 *  the menu, which is t of 255 (25 levels at t = 0.098). Under the wide
 *  blur Chromium's steps are up to 5 levels: its blur of a large radius
 *  works on a smaller copy of the backdrop, and the copy's pixels show. */
const smooth = (through) => Math.round((through * 255) / 3);

const vite = await startAuditVite([{
  name: "glass-menu-audit",
  resolveId(id) { if (id === entry) return `\0${entry}`; },
  load(id) {
    if (id !== `\0${entry}`) return;
    return `import React from "react";
      import {createRoot} from "react-dom/client";
      import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem,DropdownMenuSeparator,DropdownMenuSub,DropdownMenuSubTrigger,DropdownMenuSubContent} from "/src/components/ui/dropdown-menu.tsx";
      import {applyTopRowMaterial} from "/src/lib/topRowMaterial.ts";
      import "/src/styles/global.css";
      import "/src/styles/editor.css";
      const h=React.createElement;
      window.auditMaterial=applyTopRowMaterial;
      const STRIPES="repeating-linear-gradient(90deg,#000 0 20px,#fff 20px 40px,#e00 40px 60px,#0b0 60px 80px)";
      function Menu({name,rows,sub}){
        return h(DropdownMenu,null,
          h(DropdownMenuTrigger,{"data-audit-trigger":name,className:"h-8 px-3 bg-chrome"},name),
          h(DropdownMenuContent,{"data-audit-menu":name,align:"start"},
            Array.from({length:rows},(_,index)=>h(DropdownMenuItem,{key:index},"Row "+index)),
            sub&&h(DropdownMenuSeparator),
            sub&&h(DropdownMenuSub,null,
              h(DropdownMenuSubTrigger,{"data-audit-sub-trigger":name},"More"),
              h(DropdownMenuSubContent,{"data-audit-submenu":name},
                Array.from({length:4},(_,index)=>h(DropdownMenuItem,{key:index},"Inner "+index))))));
      }
      function Fixture(){
        return h("div",{className:"relative h-screen w-screen bg-background"},
          h("div",{style:{position:"absolute",left:40,top:40}},h(Menu,{name:"plain",rows:5,sub:true})),
          h("div",{"data-audit-stripes":"",style:{position:"absolute",left:600,top:0,right:0,bottom:0,background:STRIPES}}),
          h("div",{style:{position:"absolute",left:620,top:40}},h(Menu,{name:"stripes",rows:5,sub:true})),
          h("div",{style:{position:"absolute",left:900,top:40}},h(Menu,{name:"tall",rows:60,sub:false})),
          h("div",{className:"mine-note-editor",style:{position:"absolute",left:300,top:420}},
            h("div",{"data-audit-link-menu":"",className:"cm-tooltip cm-tooltip-autocomplete mine-link-menu","data-floating-menu":"search",style:{position:"relative",height:100}})));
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

/** The alpha of a computed colour: its last number after a slash or in
 *  `rgba()`; 1 when it names none. */
function alphaOf(color) {
  const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(color);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(color);
  return rgba ? Number(rgba[1]) : 1;
}

/** Each menu surface on the page: its box, fill, line, backdrop, and the
 *  first of its ancestors that would be a backdrop root over it. */
function readMenus() {
  const out = {};
  for (const node of document.querySelectorAll("[data-floating-menu]")) {
    const name = node.getAttribute("data-audit-menu") ?? (node.hasAttribute("data-audit-submenu") ? `${node.getAttribute("data-audit-submenu")} submenu` : "link menu");
    const style = getComputedStyle(node);
    let root = null;
    for (let up = node.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const s = getComputedStyle(up);
      const backdrop = s.backdropFilter ?? s.webkitBackdropFilter;
      if ((backdrop && backdrop !== "none") || s.filter !== "none" || Number(s.opacity) < 1 || s.maskImage !== "none" || s.clipPath !== "none" || s.mixBlendMode !== "normal") {
        root = up.getAttribute("data-slot") ?? up.tagName;
        break;
      }
    }
    const r = node.getBoundingClientRect();
    out[name] = {
      box: { x: r.left, y: r.top, width: r.width, height: r.height },
      fill: style.backgroundColor,
      line: style.borderTopColor,
      backdrop: style.backdropFilter ?? style.webkitBackdropFilter,
      backdropRoot: root,
      insideMenu: node.parentElement?.closest("[data-floating-menu]") !== null,
      scrollTop: node.scrollTop,
      scrolls: node.scrollHeight > node.clientHeight,
    };
  }
  return out;
}

/** The pixels of a box of the page, at the page's scale, cut from a shot of
 *  the whole page: a shot clipped to the box draws a backdrop blur with
 *  nothing outside the box to blur, and shows the page under it sharp. */
async function pixels(page, box, { moving = false } = {}) {
  const whole = PNG.sync.read(await page.screenshot(moving ? {} : { animations: "disabled" }));
  const x0 = Math.round(box.x * SCALE);
  const y0 = Math.round(box.y * SCALE);
  const cut = new PNG({ width: Math.round(box.width * SCALE), height: Math.round(box.height * SCALE) });
  for (let y = 0; y < cut.height; y += 1) {
    const from = ((y0 + y) * whole.width + x0) * 4;
    whole.data.copy(cut.data, y * cut.width * 4, from, from + cut.width * 4);
  }
  return cut;
}

/** The largest difference of one channel between two shots of one box. */
function largestDifference(a, b) {
  let most = 0;
  for (let index = 0; index < a.data.length; index += 4) {
    for (let channel = 0; channel < 3; channel += 1) most = Math.max(most, Math.abs(a.data[index + channel] - b.data[index + channel]));
  }
  return most;
}

/** The largest step between neighbouring pixels along one row of a shot. */
function largestStep(png, row) {
  let most = 0;
  for (let x = 1; x < png.width; x += 1) {
    const at = (row * png.width + x) * 4;
    for (let channel = 0; channel < 3; channel += 1) most = Math.max(most, Math.abs(png.data[at + channel] - png.data[at - 4 + channel]));
  }
  return most;
}

/** The menu's empty row inside its line, 2 px under its top edge: the
 *  surface's padding, with no text and no highlight. */
const emptyRow = (box) => ({ x: box.x + 6, y: box.y + 2, width: box.width - 12, height: 1 });
/** The menu inside its line: no shadow, no line. */
const inside = (box) => ({ x: box.x + 1, y: box.y + 1, width: box.width - 2, height: box.height - 2 });

const failures = [];
function check(ok, message, detail = "") {
  if (ok) console.log(`PASS ${message}`);
  else {
    console.log(`FAIL ${message}${detail ? `: ${detail}` : ""}`);
    failures.push(message);
  }
}

let browser;
try {
  browser = await chromium.launch({ headless: true });
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: SCALE });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(`${vite.origin}${route}`, { waitUntil: "domcontentloaded", timeout: COLD_START_MS });
    await page.waitForSelector("[data-audit-trigger]", { timeout: COLD_START_MS });
    await page.evaluate((name) => document.documentElement.setAttribute("data-theme", name), theme);
    // The menus land at once: what is measured is the menu at rest.
    await page.evaluate(() => document.documentElement.setAttribute("data-motion", "off"));
    const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const through = THROUGH[theme];
    const tint = 1 - through;

    /** Opens a menu and its submenu as a person does: a press on the
     *  button, the arrow into the submenu's row and right into it. */
    const closeAll = async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("[data-audit-menu], [data-audit-submenu]"));
    };
    const open = async (name, withSubmenu) => {
      await closeAll();
      await page.click(`[data-audit-trigger="${name}"]`);
      await page.waitForSelector(`[data-audit-menu="${name}"]`);
      if (withSubmenu) {
        await page.hover(`[data-audit-sub-trigger="${name}"]`);
        await page.waitForSelector(`[data-audit-submenu="${name}"]`);
      }
      await settle();
    };

    let solidShots = null;
    for (const material of ["solid", "glass"]) {
      await page.evaluate((value) => window.auditMaterial(value), material);
      await settle();
      const where = `${theme} ${material}`;

      await open("stripes", true);
      const read = await page.evaluate(readMenus);
      for (const name of ["stripes", "stripes submenu", "link menu"]) {
        const menu = read[name];
        check(menu !== undefined, `${where}: ${name} is on the page`);
        if (!menu) continue;
        if (material === "solid") {
          check(alphaOf(menu.fill) === 1 && alphaOf(menu.line) === 1, `${where}: ${name} is its layer's colour and line`, `${menu.fill} ${menu.line}`);
          check(menu.backdrop === "none", `${where}: ${name} blurs nothing`, menu.backdrop);
        } else {
          check(Math.abs(alphaOf(menu.fill) - tint) < 0.002 && Math.abs(alphaOf(menu.line) - tint) < 0.002, `${where}: ${name} lays its fill and line at ${tint.toFixed(3)}`, `${menu.fill} ${menu.line}`);
          check(menu.backdrop === `blur(${MENU_BLUR}) saturate(${SATURATION[theme]})`, `${where}: ${name} blurs its backdrop by the menu's material`, menu.backdrop);
        }
        check(menu.backdropRoot === null, `${where}: nothing over ${name} is a backdrop root`, String(menu.backdropRoot));
      }
      check(read["stripes submenu"]?.insideMenu === false, `${where}: the submenu stands beside its menu, not inside it`);

      // Over the stripes: glass lets them through blurred, in the menu and
      // in its submenu.
      for (const name of ["stripes", "stripes submenu"]) {
        const box = read[name].box;
        const step = largestStep(await pixels(page, emptyRow(box)), 0);
        if (material === "glass") check(step <= smooth(through), `${where}: no stripe shows sharp through ${name}`, `step ${step}`);
        else check(step <= NEAR, `${where}: ${name} hides the stripes`, `step ${step}`);
      }
      const stripesShot = await pixels(page, inside(read.stripes.box));

      // Over the plain background: the glass menu is the solid one.
      await open("plain", true);
      const plainRead = await page.evaluate(readMenus);
      // The surfaces alone: the rows, their text and highlight are the
      // menu's content, which the glass leaves as it is, and a glyph's edge
      // over a layer that blurs is smoothed a level or two otherwise. The
      // menu's button goes too: the blur of 30 px reaches it, and then the
      // menu is over more than the page's background.
      await page.addStyleTag({ content: "[data-floating-menu] > *, [data-audit-trigger] { visibility: hidden; }" });
      const plainShots = [];
      // The submenu overlaps the menu's edge, and a glass submenu over the
      // menu lets the menu show through it, not the page's background: the
      // menu is read with the submenu hidden.
      await page.addStyleTag({ content: "[data-audit-submenu] { visibility: hidden; }" });
      plainShots.push(await pixels(page, inside(plainRead.plain.box)));
      await page.evaluate(() => document.head.lastElementChild.remove());
      plainShots.push(await pixels(page, inside(plainRead["plain submenu"].box)));
      await page.evaluate(() => document.head.lastElementChild.remove());

      // A menu taller than the page scrolls inside; its backdrop stays put.
      await open("tall", false);
      await page.mouse.move(plainRead.plain.box.x, 0);
      const tall = await page.evaluate(readMenus);
      check(tall.tall.scrolls, `${where}: the tall menu scrolls inside`);
      const tallBox = tall.tall.box;
      await page.mouse.move(tallBox.x + tallBox.width / 2, tallBox.y + tallBox.height / 2);
      await page.mouse.wheel(0, 600);
      await page.waitForFunction(() => document.querySelector('[data-audit-menu="tall"]').scrollTop > 0);
      // Off the menu, so no row stands highlighted where the shot is taken.
      await page.mouse.move(tallBox.x - 20, tallBox.y + tallBox.height / 2);
      await settle();
      const scrolled = await page.evaluate(readMenus);
      check(scrolled.tall.box.y === tallBox.y && scrolled.tall.box.height === tallBox.height, `${where}: the tall menu keeps its place while it scrolls`);
      // Right of the rows' short names, half way down the menu.
      const tallStep = largestStep(await pixels(page, { x: tallBox.x + tallBox.width * 0.6, y: tallBox.y + tallBox.height / 2, width: tallBox.width * 0.4 - 8, height: 1 }), 0);
      check(tallStep <= (material === "glass" ? smooth(through) : NEAR), `${where}: no stripe shows sharp through the scrolled tall menu`, `step ${tallStep}`);
      await page.keyboard.press("Escape");

      if (material === "solid") {
        solidShots = { stripes: stripesShot, plain: plainShots };
      } else {
        plainShots.forEach((shot, index) => {
          const most = largestDifference(shot, solidShots.plain[index]);
          check(most <= NEAR, `${where}: over the page's background ${index === 0 ? "the menu" : "the submenu"} is the solid one`, `most ${most}`);
        });
        const differs = largestDifference(stripesShot, solidShots.stripes);
        check(differs > 3, `${where}: over the stripes the menu lets them through`, `most ${differs}`);
      }
      check(errors.length === 0, `${where}: no page error`, errors.join("; "));
    }

    // The menu's entrance at the Full level, slowed twentyfold. While it
    // fades in, the page shows through it sharp at 1 - opacity, as through
    // the solid menu; the glass adds no sharp stripe to that in any shot:
    // the blur comes with the menu's first frame (ГМ7).
    await page.evaluate(() => document.documentElement.removeAttribute("data-motion"));
    await closeAll();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Animation.enable");
    await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.05 });
    await page.click('[data-audit-trigger="stripes"]');
    const shots = [];
    for (let index = 0; index < 6; index += 1) {
      const box = await page.evaluate(() => {
        const r = document.querySelector('[data-audit-menu="stripes"]').getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height, opacity: Number(getComputedStyle(document.querySelector('[data-audit-menu="stripes"]')).opacity) };
      });
      shots.push({ step: largestStep(await pixels(page, emptyRow(box), { moving: true }), 0), opacity: box.opacity });
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
    await page.evaluate(() => document.documentElement.setAttribute("data-motion", "off"));
    await closeAll();
    const moving = shots.filter((shot) => shot.opacity < 1);
    check(moving.length >= 2, `${theme} glass: the entrance is caught in motion`, JSON.stringify(shots));
    check(shots.every((shot) => shot.step <= (1 - shot.opacity) * 255 + smooth(through)), `${theme} glass: no frame of the entrance shows the stripes sharper than its fade does`, JSON.stringify(shots));

    // Glass, but solid: the root's mark of Reduce transparency, the media
    // query of Increase contrast, the menu window's page.
    for (const [label, set, unset] of [
      ["Reduce transparency", () => page.evaluate(() => document.documentElement.setAttribute("data-reduce-transparency", "")), () => page.evaluate(() => document.documentElement.removeAttribute("data-reduce-transparency"))],
      ["Increase contrast", () => page.emulateMedia({ contrast: "more" }), () => page.emulateMedia({ contrast: null })],
      ["the menu window's page", () => page.evaluate(() => document.documentElement.setAttribute("data-menu-panel", "")), () => page.evaluate(() => document.documentElement.removeAttribute("data-menu-panel"))],
    ]) {
      await set();
      await open("stripes", true);
      const read = await page.evaluate(readMenus);
      for (const name of ["stripes", "stripes submenu", "link menu"]) {
        check(alphaOf(read[name].fill) === 1 && alphaOf(read[name].line) === 1 && read[name].backdrop === "none", `${theme} glass, ${label}: ${name} is solid`, `${read[name].fill} ${read[name].backdrop}`);
      }
      await page.keyboard.press("Escape");
      await unset();
    }

    // The menu window's page with the system's material under its surfaces
    // (ГМ5): the tint on the surface, no backdrop of its own.
    await page.evaluate(() => document.documentElement.setAttribute("data-menu-panel", ""));
    await open("stripes", true);
    await page.evaluate(() => {
      for (const surface of document.querySelectorAll("[data-floating-menu]")) surface.setAttribute("data-menu-glass", "on");
    });
    await settle();
    const laid = await page.evaluate(readMenus);
    for (const name of ["stripes", "stripes submenu"]) {
      const menu = laid[name];
      check(Math.abs(alphaOf(menu.fill) - tint) < 0.002 && Math.abs(alphaOf(menu.line) - tint) < 0.002 && menu.backdrop === "none", `${theme} glass, the menu window's page over the material: ${name} lays its tint and draws no backdrop`, `${menu.fill} ${menu.line} ${menu.backdrop}`);
    }
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.documentElement.removeAttribute("data-menu-panel"));
    await page.close();
  }
  assert.deepEqual(failures, []);
  console.log("PASS the glass menus");
} finally {
  await browser?.close();
  await vite.close();
}
