// The glass menus in headless Chromium (SPEC_GLASS_MENUS.md): the app's own
// menu, its submenu, a menu taller than the page, the space menu with its
// search field and pinned rows, and the note editor's `[[` list, each opened
// as a person opens it, over the page's plain background and over stripes of
// full contrast, in both themes at 2x; and the page's row over its feed.
//
// - Solid, under Reduce transparency (the root's mark): every menu is its
//   layer's colour and line, with no blur (ГМ6).
// - Glass, always otherwise: every menu blurs its backdrop by the material's
//   blur and saturation, and lays its fill at 1 - t, t the share seen through
//   as glassMenu.css holds it (ГМ1 to ГМ3), and its lines, its border and its
//   separators, over the fill at the line's share a (ГМ9). Over the stripes
//   the menu is not the solid one, and no edge of a stripe shows sharp
//   through the menu, its submenu or the tall menu scrolled (ГМ2, ГМ4).
// - Over flat ground, in WebKit: over the plain background the menu's
//   pixels, its border and round corners too, are the solid menu's within
//   one level (ГМ3, ГМ9).
// - The submenu stands beside its menu, not inside it, and no element over
//   a menu is a backdrop root that would leave it nothing to blur (ГМ4).
//   Through the fill t is seen, through a separator t * (1 - a), measured
//   over a black and a white ground; over the page's background the
//   separator is the solid one's line within one level (ГМ9).
// - Increase contrast (the media query) and the menu window's page are
//   solid (ГМ5, ГМ6).
// - The page's row is solid (DESIGN_SYSTEM.md, «Поверхность ряда»), on the app's
//   built page in WebKit: the feed and the sidebar's list start right under
//   the row's line, and the feed scrolled under it changes no pixel of it.
//
// Headless WebKit draws no backdrop blur on its snapshots, so the blur is
// Chromium's; the computed values are the same rules in either engine. Over
// flat ground a blur and a saturation of grey change nothing, and there the
// pixels are WebKit's, the app's engine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright";
import { PNG } from "pngjs";
import { installBackend, painted, spaceElements } from "./app-backend-stand-in.mjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";
import { menuLines } from "./menu-lines.mjs";

const entry = "/glass-menu-audit-entry.js";
const route = "/__glass-menu-audit";

/** The menus' values (glassMenu.css): the share seen through (ГМ1), the blur
 *  and, per theme, the saturation of the system's HUD material (ГМ2). */
const MENU_SHEET = readFileSync(new URL("../src/styles/glassMenu.css", import.meta.url), "utf8");
const THROUGH = Number(/--glass-menu-seen:\s*([\d.]+);/.exec(MENU_SHEET)[1]);
const MENU_BLUR = /--glass-blur:\s*([\d.]+px);/.exec(MENU_SHEET)[1];
const SATURATION = (() => {
  const values = [...MENU_SHEET.matchAll(/--glass-saturation:\s*([\d.]+);/g)].map((match) => match[1]);
  return { light: values[0], dark: values[1] };
})();
/** What the system's material leaves seen of what it blurs, per theme: the
 *  menu window's tint lets through t over it (ГМ5). */
const MATERIAL_SEEN = (() => {
  const values = [...MENU_SHEET.matchAll(/--glass-menu-material-seen:\s*([\d.]+);/g)].map((match) => Number(match[1]));
  return { light: values[0], dark: values[1] };
})();
/** The share a menu's line is laid at over its fill (ГМ9). */
const LINE_SHARE = Number(/--glass-menu-line-share:\s*([\d.]+);/.exec(MENU_SHEET)[1]);
const SCALE = 2;
/** The most the bottom corners of a glass menu are off the solid ones over
 *  the page's background, per theme (ГМ9): as measured in WebKit at
 *  t = 0.12 (29.12.2026). */
const BOTTOM_CORNERS = { light: 9, dark: 3 };
/** One level of 255: WebKit and Chromium lay layers in 8 bits. */
const NEAR = 1;
/** The most a step between two neighbouring pixels of a menu's empty row
 *  may be over the stripes, a third of a stripe's edge seen sharp through
 *  the menu, which is t of 255 (31 levels at t = 0.12). Under the wide
 *  blur Chromium's steps are up to 5 levels: its blur of a large radius
 *  works on a smaller copy of the backdrop, and the copy's pixels show. */
const SMOOTH = Math.round((THROUGH * 255) / 3);

const vite = await startAuditVite([{
  name: "glass-menu-audit",
  resolveId(id) { if (id === entry) return `\0${entry}`; },
  load(id) {
    if (id !== `\0${entry}`) return;
    return `import React from "react";
      import {createRoot} from "react-dom/client";
      import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem,DropdownMenuSeparator,DropdownMenuSub,DropdownMenuSubTrigger,DropdownMenuSubContent} from "/src/components/ui/dropdown-menu.tsx";
      import {SpaceList} from "/src/components/SpaceList.tsx";
      import "/src/styles/global.css";
      import "/src/styles/glassMenu.css";
      import "/src/styles/editor.css";
      const h=React.createElement;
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
      const none=()=>undefined;
      function Spaces(){
        return h(DropdownMenu,null,
          h(DropdownMenuTrigger,{"data-audit-trigger":"spaces",className:"h-8 px-3 bg-chrome"},"spaces"),
          h(DropdownMenuContent,{"data-audit-menu":"spaces",align:"start",widthRole:"list",className:"p-0"},
            h(SpaceList,{spaces:[{path:"/one",name:"One",tab:false},{path:"/two",name:"Two",tab:false}],unavailable:[],tabs:false,open:true,onSwitch:none,onReveal:none,onRequestForget:none,onRevealCurrent:none,onCopyCurrentPath:none,onAddSpace:none})));
      }
      function Fixture(){
        return h("div",{"data-audit-ground":"",className:"relative h-screen w-screen bg-background"},
          h("div",{style:{position:"absolute",left:40,top:40}},h(Menu,{name:"plain",rows:5,sub:true})),
          h("div",{"data-audit-stripes":"",style:{position:"absolute",left:600,top:0,right:0,bottom:0,background:STRIPES}}),
          h("div",{style:{position:"absolute",left:620,top:40}},h(Menu,{name:"stripes",rows:5,sub:true})),
          h("div",{style:{position:"absolute",left:900,top:40}},h(Menu,{name:"tall",rows:60,sub:false})),
          h("div",{style:{position:"absolute",left:620,top:400}},h(Spaces)),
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
 *  first of its ancestors that would be a backdrop root over it;
 *  `lines` are the lines drawn inside it. */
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
      radius: parseFloat(style.borderTopLeftRadius),
      line: style.borderTopColor,
      lines: window.__menuLines(node),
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

/** The largest difference of one channel between two shots of a menu's
 *  border box, in its body and in its corners apart: a square of the
 *  corner's radius at each corner holds the pixels its curve smooths. */
function differenceByPart(a, b, radius) {
  const corner = Math.ceil(radius * SCALE);
  const most = { body: 0, top: 0, bottom: 0 };
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const atCorner = (x < corner || x >= a.width - corner) && (y < corner || y >= a.height - corner);
      const part = !atCorner ? "body" : y < corner ? "top" : "bottom";
      const at = (y * a.width + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) most[part] = Math.max(most[part], Math.abs(a.data[at + channel] - b.data[at + channel]));
    }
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

/** Every line drawn inside `menu` is the menu's own line, laid at `share`. */
function holdLines(where, name, menu, share) {
  for (const { by, color } of menu.lines) {
    check(color === menu.line && Math.abs(alphaOf(color) - share) < 0.002, `${where}: a line inside ${name} is the menu's line, laid at ${share}`, `${color}, the menu's ${menu.line}: ${by}`);
  }
}

/** A page's ways: let two frames pass; close every menu; open a menu, and
 *  its submenu, as a person does: a press on the button, the pointer onto
 *  the submenu's row. */
function controls(page) {
  const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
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
  return { settle, closeAll, open };
}

/** The menus of `page` solid, by the root's mark of Reduce transparency, or
 *  glass, as they are without it. */
const wear = (page, material) => page.evaluate((solid) => document.documentElement.toggleAttribute("data-reduce-transparency", solid), material === "solid");

/** The fixture in `engine`, in `theme`, the motion off: the menus land at
 *  once, and what is measured is the menu at rest. */
async function fixture(engine, theme) {
  const page = await engine.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: SCALE });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.addInitScript(`window.__menuLines = ${menuLines};`);
  await page.goto(`${vite.origin}${route}`, { waitUntil: "domcontentloaded", timeout: COLD_START_MS });
  await page.waitForSelector("[data-audit-trigger]", { timeout: COLD_START_MS });
  await page.evaluate((name) => document.documentElement.setAttribute("data-theme", name), theme);
  await page.evaluate(() => document.documentElement.setAttribute("data-motion", "off"));
  return { page, errors };
}

let browser;
let flat;
let app;
try {
  browser = await chromium.launch({ headless: true });
  for (const theme of ["light", "dark"]) {
    const { page, errors } = await fixture(browser, theme);
    const { settle, closeAll, open } = controls(page);
    const tint = 1 - THROUGH;

    let solidShots = null;
    for (const material of ["solid", "glass"]) {
      await wear(page, material);
      await settle();
      const where = `${theme} ${material}`;

      await open("stripes", true);
      const read = await page.evaluate(readMenus);
      for (const name of ["stripes", "stripes submenu", "link menu"]) {
        const menu = read[name];
        check(menu !== undefined, `${where}: ${name} is on the page`);
        if (!menu) continue;
        holdLines(where, name, menu, material === "solid" ? 1 : LINE_SHARE);
        if (material === "solid") {
          check(alphaOf(menu.fill) === 1 && alphaOf(menu.line) === 1, `${where}: ${name} is its layer's colour and line`, `${menu.fill} ${menu.line}`);
          check(menu.backdrop === "none", `${where}: ${name} blurs nothing`, menu.backdrop);
        } else {
          check(Math.abs(alphaOf(menu.fill) - tint) < 0.002 && Math.abs(alphaOf(menu.line) - LINE_SHARE) < 0.002, `${where}: ${name} lays its fill at ${tint.toFixed(3)} and its line at ${LINE_SHARE}`, `${menu.fill} ${menu.line}`);
          check(menu.backdrop === `blur(${MENU_BLUR}) saturate(${SATURATION[theme]})`, `${where}: ${name} blurs its backdrop by the menu's material`, menu.backdrop);
        }
        check(menu.backdropRoot === null, `${where}: nothing over ${name} is a backdrop root`, String(menu.backdropRoot));
      }
      check(read.stripes.lines.length === 1, `${where}: the menu's one separator is found`, JSON.stringify(read.stripes.lines));
      check(read["stripes submenu"]?.insideMenu === false, `${where}: the submenu stands beside its menu, not inside it`);

      // Over the stripes: glass lets them through blurred, in the menu and
      // in its submenu.
      for (const name of ["stripes", "stripes submenu"]) {
        const box = read[name].box;
        const step = largestStep(await pixels(page, emptyRow(box)), 0);
        if (material === "glass") check(step <= SMOOTH, `${where}: no stripe shows sharp through ${name}`, `step ${step}`);
        else check(step <= NEAR, `${where}: ${name} hides the stripes`, `step ${step}`);
      }
      const stripesShot = await pixels(page, inside(read.stripes.box));

      // The line under a search field, the one over the pinned rows and the
      // one that sets `Add space` apart are the menu's too.
      await open("spaces", false);
      const { spaces } = await page.evaluate(readMenus);
      holdLines(where, "the space menu", spaces, material === "solid" ? 1 : LINE_SHARE);
      check(spaces.lines.length === 3, `${where}: the space menu's three lines are found`, JSON.stringify(spaces.lines));

      // A menu taller than the page scrolls inside; its backdrop stays put.
      await open("tall", false);
      await page.mouse.move(20, 0);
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
      check(tallStep <= (material === "glass" ? SMOOTH : NEAR), `${where}: no stripe shows sharp through the scrolled tall menu`, `step ${tallStep}`);
      await page.keyboard.press("Escape");

      if (material === "solid") {
        solidShots = { stripes: stripesShot };
      } else {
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
    check(shots.every((shot) => shot.step <= (1 - shot.opacity) * 255 + SMOOTH), `${theme} glass: no frame of the entrance shows the stripes sharper than its fade does`, JSON.stringify(shots));

    // Solid too: the media query of Increase contrast, the menu window's
    // page while the backend draws no surface.
    for (const [label, set, unset] of [
      ["Increase contrast", () => page.emulateMedia({ contrast: "more" }), () => page.emulateMedia({ contrast: null })],
      ["the menu window's page", () => page.evaluate(() => document.documentElement.setAttribute("data-menu-panel", "")), () => page.evaluate(() => document.documentElement.removeAttribute("data-menu-panel"))],
    ]) {
      await set();
      await open("stripes", true);
      const read = await page.evaluate(readMenus);
      for (const name of ["stripes", "stripes submenu", "link menu"]) {
        check(alphaOf(read[name].fill) === 1 && alphaOf(read[name].line) === 1 && read[name].lines.every(({ color }) => alphaOf(color) === 1) && read[name].backdrop === "none", `${theme} glass, ${label}: ${name} is solid, its lines too`, `${read[name].fill} ${JSON.stringify(read[name].lines)} ${read[name].backdrop}`);
      }
      await page.keyboard.press("Escape");
      await unset();
    }

    // The menu window's page, its surfaces drawn by the backend over the
    // system's material (ГМ5): the tint and the line it reads for them, and
    // none of its own, nor a shadow or a backdrop; the separators, content,
    // keep the line.
    await page.evaluate(() => document.documentElement.setAttribute("data-menu-panel", ""));
    await open("stripes", true);
    const marked = async (mark) => {
      await page.evaluate((value) => {
        for (const surface of document.querySelectorAll("[data-floating-menu]")) surface.setAttribute("data-menu-glass", value);
      }, mark);
      await settle();
      return page.evaluate(readMenus);
    };
    const laid = await marked("read");
    const drawn = await marked("on");
    const shadows = await page.evaluate(() => Array.from(document.querySelectorAll("[data-floating-menu]")).map((surface) => getComputedStyle(surface).boxShadow));
    check(shadows.length > 0 && shadows.every((shadow) => shadow === "none"), `${theme} glass, the menu window's page: a surface of the backend's has no shadow on the page`, JSON.stringify(shadows));
    // The material lets through `seen`, the tint t / seen of it: t in all.
    const panelTint = 1 - THROUGH / MATERIAL_SEEN[theme];
    for (const name of ["stripes", "stripes submenu"]) {
      const menu = laid[name];
      check(alphaOf(drawn[name].fill) === 0 && alphaOf(drawn[name].line) === 0 && JSON.stringify(drawn[name].lines) === JSON.stringify(menu.lines), `${theme} glass, the menu window's page: ${name} is painted by the backend, its lines by the page`, `${drawn[name].fill} ${drawn[name].line} ${JSON.stringify(drawn[name].lines)}`);
      check(Math.abs(alphaOf(menu.fill) - panelTint) < 0.003 && Math.abs(alphaOf(menu.line) - LINE_SHARE) < 0.002 && menu.backdrop === "none", `${theme} glass, the menu window's page over the material: ${name} reads its tint at ${panelTint.toFixed(3)}, its line at ${LINE_SHARE}, and draws no backdrop`, `${menu.fill} ${menu.line} ${menu.backdrop}`);
      holdLines(`${theme} glass, the menu window's page over the material`, name, menu, LINE_SHARE);
    }
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.documentElement.removeAttribute("data-menu-panel"));
    await page.close();
  }
  // Over flat ground, in WebKit (the header says why).
  flat = await webkit.launch({ headless: true });
  for (const theme of ["light", "dark"]) {
    const { page, errors } = await fixture(flat, theme);
    const { settle, open } = controls(page);
    const shots = {};
    for (const material of ["solid", "glass"]) {
      await wear(page, material);
      await settle();
      const where = `${theme} ${material}, WebKit`;

      // Over the plain background: the glass menu is the solid one.
      await open("plain", true);
      const plainRead = await page.evaluate(readMenus);
      // The surfaces alone: the rows, their text and highlight are the
      // menu's content, which the glass leaves as it is. The separators
      // stay: they are the menu's lines (ГМ9). The menu's button goes too:
      // on the app's page the blur of 30 px reaches it, and then the menu
      // is over more than the page's background.
      await page.addStyleTag({ content: "[data-floating-menu] > :not([role='separator']), [data-audit-trigger] { visibility: hidden; }" });
      const plainShots = [];
      // The submenu overlaps the menu's edge, and a glass submenu over the
      // menu lets the menu's line show through it, not the page's
      // background: each is read with the other hidden.
      // The whole box: the border and the round corners are read too.
      await page.addStyleTag({ content: "[data-audit-submenu] { visibility: hidden; }" });
      plainShots.push(await pixels(page, plainRead.plain.box));
      await page.evaluate(() => document.head.lastElementChild.remove());
      await page.addStyleTag({ content: "[data-audit-menu] { visibility: hidden; }" });
      plainShots.push(await pixels(page, plainRead["plain submenu"].box));
      await page.evaluate(() => document.head.lastElementChild.remove());
      await page.evaluate(() => document.head.lastElementChild.remove());

      // The separator's own pixel and the fill's beside the menu's top,
      // over the page's background and over a black and a white ground:
      // what the ground moves them by is the share seen through (ГМ9).
      await open("plain", false);
      await page.addStyleTag({ content: "[data-floating-menu] > :not([role='separator']), [data-audit-trigger] { visibility: hidden; }" });
      const spots = await page.evaluate(() => {
        const menu = document.querySelector('[data-audit-menu="plain"]').getBoundingClientRect();
        const line = document.querySelector('[data-audit-menu="plain"] [role="separator"]').getBoundingClientRect();
        return { line: { x: line.x + line.width / 2, y: line.y + line.height / 2 }, fill: { x: menu.x + menu.width / 2, y: menu.y + 2 } };
      });
      const pixelAt = async (point) => Array.from((await pixels(page, { x: point.x, y: point.y, width: 1 / SCALE, height: 1 / SCALE })).data.subarray(0, 3));
      const grounds = {};
      for (const ground of ["page", "#000", "#fff"]) {
        await page.evaluate((value) => { document.querySelector("[data-audit-ground]").style.background = value === "page" ? "" : value; }, ground);
        await settle();
        grounds[ground] = { line: await pixelAt(spots.line), fill: await pixelAt(spots.fill) };
      }
      await page.evaluate(() => { document.querySelector("[data-audit-ground]").style.background = ""; document.head.lastElementChild.remove(); });
      shots[material] = { plain: plainShots, grounds };

      if (material === "glass") {
        // In a corner's smoothing the line lies over the menu mixed with
        // what is under it, not over the menu's own colour, and comes out
        // off the solid line by coverage * (1 - a) * (under - menu) (ГМ9):
        // the top corners stay within that, over the page's background,
        // which the solid shot shows at its corner, the menu at its middle.
        // At the bottom corners the shadow lies under the curve, and they
        // are held to what was measured.
        const solidShot = shots.solid.plain[0];
        const ground = solidShot.data[0];
        const menuColour = solidShot.data[(Math.floor(solidShot.height / 2) * solidShot.width + 4) * 4];
        const topLimit = Math.ceil((1 - LINE_SHARE) * Math.abs(ground - menuColour));
        plainShots.forEach((shot, index) => {
          const name = index === 0 ? "the menu" : "the submenu";
          const most = differenceByPart(shot, shots.solid.plain[index], plainRead.plain.radius);
          console.log(`${where}: ${name} off the solid one: body ${most.body}, top corners ${most.top}, bottom corners ${most.bottom}`);
          check(most.body <= NEAR, `${where}: over the page's background ${name}, its border and separator, is the solid one`, `most ${most.body}`);
          check(most.top <= topLimit, `${where}: ${name}'s top corners are off the solid ones by no more than ${topLimit}`, `most ${most.top}`);
          check(most.bottom <= BOTTOM_CORNERS[theme], `${where}: ${name}'s bottom corners are off the solid ones by no more than ${BOTTOM_CORNERS[theme]}`, `most ${most.bottom}`);
        });
        const line = Math.max(...grounds.page.line.map((value, channel) => Math.abs(value - shots.solid.grounds.page.line[channel])));
        check(line <= NEAR, `${where}: over the page's background the separator is the solid one's line`, `glass ${grounds.page.line} solid ${shots.solid.grounds.page.line}`);
        for (const part of ["fill", "line"]) {
          const want = part === "line" ? THROUGH * (1 - LINE_SHARE) : THROUGH;
          const seen = grounds["#fff"][part].map((value, channel) => (value - grounds["#000"][part][channel]) / 255);
          check(seen.every((value) => Math.abs(value - want) <= 2 / 255), `${where}: through the ${part === "line" ? "separator" : "fill"} ${want.toFixed(4)} is seen`, `seen ${seen.map((value) => value.toFixed(4)).join(" ")}`);
        }
      }
      check(errors.length === 0, `${where}: no page error`, errors.join("; "));
    }
    await page.close();
  }

  // The page's row over its feed.
  app = await serveBuiltApp({ name: "glass-menu-audit" });
  for (const theme of ["light", "dark"]) {
    const page = await flat.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: SCALE });
    await page.addInitScript(installBackend, { elements: spaceElements(), collections: ["Web"], storage: { theme, "mine.motion": "off" } });
    await page.goto(`${app.origin}${PAGES.tab}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-feed-grid-item-slug] [data-element-slug]");
    await painted(page);
    const where = `${theme}, the page's row`;
    const boxes = await page.evaluate(() => {
      const of = (selector) => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return { x, y, width, height };
      };
      return { row: of("header.chrome-row"), feed: of("[data-grid-scroll]"), list: of("[data-sidebar-scroll]") };
    });
    // The row and its line, a pixel tall.
    const row = { ...boxes.row, height: boxes.row.height + 1 };
    check(boxes.feed.y === row.y + row.height, `${where}: the feed starts right under the row's line`, JSON.stringify(boxes));
    check(boxes.list.y >= row.y + row.height, `${where}: the sidebar's list starts under the row's line`, JSON.stringify(boxes));
    const before = await pixels(page, row);
    const scrolled = await page.evaluate(() => {
      const feed = document.querySelector("[data-grid-scroll]");
      feed.scrollTop = 220;
      return feed.scrollTop;
    });
    await painted(page, 4);
    check(scrolled > 0, `${where}: the feed scrolls`);
    const differs = largestDifference(before, await pixels(page, row));
    check(differs === 0, `${where}: nothing of the feed is seen through it`, `most ${differs}`);
    await page.close();
  }

  assert.deepEqual(failures, []);
  console.log("PASS the glass menus");
} finally {
  await browser?.close();
  await flat?.close();
  await app?.close();
  await vite.close();
}
