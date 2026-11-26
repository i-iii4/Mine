// A tab's name with an emoji in it, as a person sees it, on the tab bar's
// page built for production (scripts/built-app-pages.mjs) in WebKit without
// a window (DESIGN_SYSTEM.md, «Растворение кромок»; 16.11.2026: the edges'
// dissolve cut the emoji). The backend's stand-in sends the bar its tabs as
// the backend does (`tabbar-state`). For each tab the audit takes the pixels
// of the emoji as the bar draws them, then the same text in the same font at
// the same place with no mask and no clip: every coloured pixel of the
// emoji drawn alone is drawn in the tab, in both themes.
//
// Then the pointer goes over each tab of a row of names in turn, as a person
// moves it (25.11.2026: a name that fit its tab but ran under the close
// button ended in a hard cut there, beside neighbours that dissolved): the
// name's end left visible before the button is dissolved, not drawn at full
// ink as it is with the pointer away.
import { webkit } from "playwright";
import { PNG } from "pngjs";
import { installBackend, painted } from "./app-backend-stand-in.mjs";
import { PAGES, serveBuiltApp } from "./built-app-pages.mjs";

const VIEWPORT = { width: 1000, height: 40 };
/** The tabs: an emoji first, in the middle of a name the bar dissolves at
 *  its end, and a tall pair beside letters that reach low. */
const TABS = [
  { id: 1, place: "🍎 Apples" },
  { id: 2, place: "Reading 📚 list of everything saved before the move to the new library" },
  { id: 3, place: "Йога 🧘‍♀️ g" },
];
/** A pixel of the emoji: a colour, where the bar's text and plates are grey. */
const SATURATION = 60;
/** The names of the hover pass, each a few letters longer: from a name that
 *  ends before the close button's room, through names that fit their tab but
 *  run under the button, to names longer than the tab. */
const HOVER_TABS = [9, 11, 13, 15, 19, 34].map((length, index) => ({
  id: index + 1,
  place: "Структура проекта и рукописи книги".slice(0, length),
}));
/** What the close button takes from the label's end on hover (tabbar.css,
 *  `--fade-text-room`; TAB_CLOSE_ROOM_PX). */
const CLOSE_ROOM = 30;
/** The strip of the label's end left visible before the button, in CSS px:
 *  dissolved over 24px, it keeps at most an eighth of its ink there. */
const END_STRIP = 3;
const DISSOLVED_INK = 0.35;

const failures = [];
function check(ok, label, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}

/** The coloured pixels of `png` in `box` (device pixels): their count and
 *  their rows, top and bottom. */
function emojiInk(png, box) {
  let count = 0;
  let top = Infinity;
  let bottom = -Infinity;
  for (let y = Math.max(0, box.top); y < Math.min(png.height, box.bottom); y += 1) {
    for (let x = Math.max(0, box.left); x < Math.min(png.width, box.right); x += 1) {
      const at = (y * png.width + x) * 4;
      const [r, g, b] = [png.data[at], png.data[at + 1], png.data[at + 2]];
      if (Math.max(r, g, b) - Math.min(r, g, b) < SATURATION) continue;
      count += 1;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { count, top, bottom };
}

/** Sends the bar its tabs as the backend does (`tabbar-state`), the first
 *  one visible. */
function showTabs(page, tabs) {
  return page.evaluate((shown) => window.__auditFire("tabbar-state", {
    window_id: 1,
    tabs: shown.map((tab) => ({ id: tab.id, space_name: "Mine", place: tab.place, element: null, live: true, history: { back: false, forward: false } })),
    active_tab: 1,
    sidebar_shown: true,
    fullscreen: false,
  }), tabs);
}

/** The ink of `png` in the columns `[left, right)` and rows `[top, bottom)`
 *  (device pixels): how far each pixel's brightness lies from the
 *  background's, read in the same column at `backgroundRow`. */
function inkIn(png, { left, right, top, bottom, backgroundRow }) {
  const brightness = (x, y) => {
    const at = (y * png.width + x) * 4;
    return (png.data[at] + png.data[at + 1] + png.data[at + 2]) / 3;
  };
  let ink = 0;
  for (let x = left; x < right; x += 1) {
    const background = brightness(x, backgroundRow);
    for (let y = top; y < bottom; y += 1) ink += Math.abs(brightness(x, y) - background);
  }
  return ink;
}

/** The hover pass: the label's end before the close button, with the
 *  pointer over its tab and with the pointer away. */
async function hoverPass(browser) {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: "light" });
  page.setDefaultTimeout(10_000);
  await page.addInitScript(installBackend, { label: "tabbar", storage: { "mine.motion": "off", theme: "light" } });
  await page.goto(`${app.origin}${PAGES.tabBar}`);
  await page.waitForFunction(() => window.__auditCommands !== undefined && document.getElementById("root")?.childElementCount > 0, null, { timeout: 60_000 });
  await painted(page, 2);
  await showTabs(page, HOVER_TABS);
  await page.waitForFunction((count) => document.querySelectorAll("[data-tab-label]").length === count, HOVER_TABS.length);
  await page.evaluate(() => document.fonts.ready);
  const away = async () => {
    await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2, { steps: 4 });
    await painted(page, 3);
  };
  await away();
  const labels = await page.evaluate(() => [...document.querySelectorAll("[data-tab-label]")].map((label) => {
    const range = document.createRange();
    range.selectNodeContents(label);
    const text = range.getBoundingClientRect();
    const box = label.getBoundingClientRect();
    const tab = label.closest("[role=tab]").getBoundingClientRect();
    return {
      text: label.textContent, overflow: label.getAttribute("data-overflow"),
      left: box.left, right: box.right, top: box.top, bottom: box.bottom, textRight: text.right,
      tab: { x: tab.left + tab.width / 2, y: tab.top + tab.height / 2, top: tab.top },
    };
  }));
  const rest = PNG.sync.read(await page.screenshot());
  let underButton = 0;
  for (const label of labels) {
    const end = label.right - CLOSE_ROOM;
    const name = `hover, «${label.text}» (${label.overflow ?? "fits"})`;
    if (label.textRight <= end + 0.5) {
      console.log(`${name}: ends ${(end - label.textRight).toFixed(1)}px before the close button`);
      continue;
    }
    if (label.textRight <= label.right) underButton += 1;
    await page.mouse.move(label.tab.x, label.tab.y, { steps: 4 });
    await painted(page, 3);
    const hovered = PNG.sync.read(await page.screenshot());
    await away();
    const strip = {
      left: Math.round((end - END_STRIP) * 2), right: Math.round(end * 2),
      top: Math.floor(label.top * 2), bottom: Math.ceil(label.bottom * 2),
      // The tab's own surface above the label, in the same column.
      backgroundRow: Math.round((label.tab.top + 2) * 2),
    };
    const atRest = inkIn(rest, strip);
    const underPointer = inkIn(hovered, strip);
    const share = underPointer / atRest;
    check(atRest > 0, `${name}: the label is drawn at the button's edge with the pointer away`, atRest.toFixed(0));
    check(share <= DISSOLVED_INK, `${name}: with the pointer over the tab its end dissolves before the close button`, `ink ${(share * 100).toFixed(0)}% of the label at rest`);
  }
  check(underButton >= 1, "hover: a name that fits its tab but runs under the close button is among the tabs", String(underButton));
  await page.close();
}

const app = await serveBuiltApp({ name: "tab-title-audit" });
let browser;
try {
  browser = await webkit.launch({ headless: true });
  await hoverPass(browser);
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: theme });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installBackend, { label: "tabbar", storage: { "mine.motion": "off", theme } });
    await page.goto(`${app.origin}${PAGES.tabBar}`);
    await page.waitForFunction(() => window.__auditCommands !== undefined && document.getElementById("root")?.childElementCount > 0, null, { timeout: 60_000 });
    await painted(page, 2);
    await showTabs(page, TABS);
    await page.waitForFunction((count) => document.querySelectorAll("[data-tab-label]").length === count, TABS.length);
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
    await painted(page, 3);
    const labels = await page.evaluate(() => [...document.querySelectorAll("[data-tab-label]")].map((label) => {
      const box = label.getBoundingClientRect();
      const style = getComputedStyle(label);
      // WebKit gives no `font` shorthand of a computed style: each part.
      return {
        text: label.textContent, left: box.left, top: box.top, width: box.width, height: box.height,
        line: { top: box.top + parseFloat(style.paddingTop), height: parseFloat(style.lineHeight) },
        font: { family: style.fontFamily, size: style.fontSize, weight: style.fontWeight, style: style.fontStyle },
        letterSpacing: style.letterSpacing, color: style.color,
      };
    }));
    const drawn = PNG.sync.read(await page.screenshot());

    // The same words, in the same font at the same place, with nothing to
    // cut them: the bar hidden, a plain line over it.
    await page.evaluate((lines) => {
      document.getElementById("root").style.visibility = "hidden";
      for (const line of lines) {
        const plain = document.createElement("span");
        plain.textContent = line.text;
        // On the label's own line: its top and its line height.
        plain.style.cssText = `position:fixed;left:${line.left}px;top:${line.line.top}px;height:${line.line.height}px;line-height:${line.line.height}px;`
          + `font-family:${line.font.family};font-size:${line.font.size};font-weight:${line.font.weight};font-style:${line.font.style};`
          + `letter-spacing:${line.letterSpacing};color:${line.color};white-space:pre;overflow:visible;`;
        document.body.append(plain);
      }
    }, labels);
    await painted(page, 2);
    const plain = PNG.sync.read(await page.screenshot());


    for (const label of labels) {
      // The label's box and 6 px round it: ink cut at the box shows as fewer
      // pixels than the plain line's in the same rows.
      const box = {
        left: Math.floor(label.left * 2),
        right: Math.ceil((label.left + Math.min(label.width, 400)) * 2),
        top: Math.floor((label.top - 6) * 2),
        bottom: Math.ceil((label.top + label.height + 6) * 2),
      };
      const inTab = emojiInk(drawn, box);
      const alone = emojiInk(plain, box);
      const name = `${theme}, «${label.text.slice(0, 24)}»`;
      console.log(`${name}: emoji pixels in the tab ${inTab.count} (rows ${inTab.top}–${inTab.bottom}), drawn alone ${alone.count} (rows ${alone.top}–${alone.bottom})`);
      check(alone.count > 50, `${name}: the emoji is drawn in colour`, String(alone.count));
      check(inTab.top <= alone.top + 1 && inTab.bottom >= alone.bottom - 1, `${name}: the emoji's top and bottom are drawn in the tab`, `tab ${inTab.top}–${inTab.bottom}, alone ${alone.top}–${alone.bottom}`);
      check(inTab.count >= alone.count * 0.97, `${name}: the emoji is drawn whole in the tab`, `${inTab.count} of ${alone.count}`);
    }
    check(errors.length === 0, `${theme}: no page errors`, errors.join("; "));
    await page.close();
  }
} finally {
  await browser?.close();
  await app.close();
}

if (failures.length > 0) {
  console.error(`Tab title audit failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  process.exit(1);
}
console.log("Tab title audit passed: every emoji of a tab's name is drawn whole, and a name under the close button dissolves before it.");
