// The element's window at the three motion levels in headless WebKit, the engine
// of Mine's window (SPEC_MOTION_LEVELS.md, «Новая браузерная проверка окна
// элемента»): real layout, real compositor animations and real frames, which
// the jsdom tests cannot see. A stand page holds a feed of two elements and the
// real `ElementPeek`; the level is written as `mine.motion` before the page
// loads. Every frame records the transform and the opacity of the window
// (`[data-element-peek-nudge]`, the one element Minimal moves) and of its scrim,
// read after the frame was produced. It checks the rise (ОУ2), the sink for
// each way of closing (ОУ3), the hint's step as the leaving's start with a
// press at rest, in the step and midway through it (ОУ4, rules 1–5), Off
// (ОУ8), Full's growth out of the element and back (О10, п. 1; О11, п. 4), the
// same for an element the top row covers part of, by the page's pixels frame by
// frame (О10, «Элемент под верхним рядом»), the way to the full page and back on the three levels (О17, ОУ7), the
// feed round the window blurred in every frame of that way (О17, пп. 1 and 3), by the scrim's
// computed style in both engines and by the page's pixels, which show the blur
// itself in headless Chromium only: headless WebKit draws no backdrop blur on
// its snapshots; the system's flag with no stored level (НС3) and the level on the root before
// the first render of the three app pages (НС5). With ELEMENT_PEEK_STRIP_DIR set
// it writes contact sheets of the element under the top row there. Starts and
// stops its own Vite.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { PNG } from "pngjs";
import { COLD_START_MS, startAuditVite } from "./audit-vite.mjs";

const VIEWPORT = { width: 1200, height: 800 };
/** ELEMENT_PEEK_MARGIN_PX and ELEMENT_PEEK_CENTER_SCALE (elementPeek.ts): the
 *  leaving's end, 40 px down at 95 %. */
const MARGIN_PX = 40;
const CENTER_SCALE = 0.95;
/** The hint's step, a sixth of the leaving. */
const NUDGE_SHARE = 1 / 6;
/** ELEMENT_PEEK_NUDGE_OFFSET_PX: how far down the step carries the window. */
const NUDGE_PX = MARGIN_PX / 6;
/** ELEMENT_PEEK_SPRING_MS: the window's spring from rest to rest. The step
 *  answers the pointer on it in every mode («Режимы»). */
const SPRING_SETTLE_MS = 367;
/** --motion-surface-enter and --motion-surface-exit: Minimal's window comes
 *  and goes as Поверхность (SPEC_MOTION_LEVELS.md, «Основания значений»). */
const ENTER_MS = 200;
const EXIT_MS = 200;
/** --motion-surface-ease. */
const EASE = [0.2, 0, 0, 1];
/** --motion-move: the way to and from the full page in Minimal (ОУ7). */
const MOVE_MS = 200;
/** How far a box may lie from where it should be, px: the frame's pieces
 *  are written in whole and half pixels. */
const BOX_SLACK_PX = 0.75;
/** ОУ4, rule 1: how far a frame may lie off the line. */
const LINE_TOLERANCE = 0.002;
/** How far the clock a leaving starts on may lie from the frame's: the
 *  press reads the document timeline between frames, and a frame's place is
 *  read as the frame begins, both to a few milliseconds (ОУ4, rule 2). */
const CLOCK_SLACK_MS = 3;
/** The top row of the page with its line, and the window's top at rest, on
 *  that line (О3). */
const TOP_ROW_PX = 40;
const WINDOW_TOP_PX = 39;
/** How much of an element the top row covers in its scenario, px. */
const COVERED_PX = 130;
/** Shades nobody tells apart, of 255. */
const SAME_SHADE = 8;
/** Shades a picture's own thin lines may go between when WebKit draws it anew at
 *  the same place: less than a line moved by a pixel gives. */
const REDRAWN_SHADE = 64;
/** The page that scenario stands in: an odd width puts the window, itself an
 *  odd width, on whole pixels of a display of one pixel a point, so its first
 *  frame can be held against the feed pixel by pixel. */
const ROW_VIEWPORT = { width: 1201, height: 800 };
/** The same page wide enough for the window to stand narrower than the right
 *  part, wide margins of the feed on its both sides, as on a wide display. */
const WIDE_VIEWPORT = { width: 1801, height: 800 };
/** How far past the window's edges its shadow may reach, px: the shadow goes
 *  by the window's share, so what it falls on is not held against the feed. */
const SHADOW_REACH_PX = 32;
const STRIP_DIR = process.env.ELEMENT_PEEK_STRIP_DIR ?? null;

const entry = "/element-peek-motion-audit-entry.js";

const STAND_PAGE = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {ElementPeek,ElementPeekArea} from '/src/components/ElementPeek.tsx';
  import {ChromeRow,ChromeShell} from '/src/components/ChromeRow.tsx';
  import {installMotionLevel} from '/src/lib/motion.ts';
  import {listenPeekInput} from '/src/lib/elementPeekSource.ts';
  import {lastPeekInput, peekOpeningFrom} from '/src/lib/elementPeek.ts';
  import '/src/styles/global.css';
  installMotionLevel();
  listenPeekInput();
  const h=React.createElement;
  const SLUGS=['One','Two'];
  let sequence=0;
  function Stand(){
    const areaRef=React.useRef(null);
    const [state,setState]=React.useState({element:null,view:'peek',opening:null,exit:'return',place:'one'});
    const open=(slug)=>{
      sequence+=1;
      setState((s)=>({...s,element:{slug,id:sequence},opening:{sequence,slug,from:peekOpeningFrom(lastPeekInput(),slug,performance.now()),restored:false},exit:'return'}));
    };
    const close=()=>setState((s)=>({...s,element:null,exit:'return'}));
    // The stand's commands commit in the task that calls them, as the app's
    // press of a collection or of ⤢ does: React renders a discrete event's
    // update before the event's task ends. Called from the audit's script,
    // outside any event, React would render it in a task of its own, and a
    // frame could come between: the frame after the trigger's mark would
    // show the page as it was before it, and the audit would read that
    // frame as the motion's first.
    window.__switchPlace=()=>flushSync(()=>setState((s)=>({...s,element:null,exit:'switch',place:s.place==='one'?'two':'one'})));
    window.__hideElements=()=>{for(const frame of document.querySelectorAll('[data-feed-element-frame]'))frame.style.display='none';};
    // The page's side of the way to the full page and back (App.tsx, О17):
    // the element's view changes, and the window, the element's one holder,
    // goes by its edges and stands as the full page.
    window.__expand=()=>flushSync(()=>setState((s)=>({...s,view:'full'})));
    window.__collapse=()=>flushSync(()=>setState((s)=>({...s,view:'peek'})));
    const content=(element)=>h('div',{'data-detail-root':'',style:{padding:24,height:'100%',boxSizing:'border-box',background:'white'}},
      h('button',{id:'close',onClick:close,style:{width:32,height:32}},'×'),
      h('h1',{style:{fontSize:24}},element.slug),
      h('p',null,'The element in its window.'));
    return h('div',{style:{display:'flex',height:'100vh',background:'#eef2f7'}},
      h('main',{ref:areaRef,style:{position:'relative',flex:'1',minWidth:0,overflow:'hidden'}},
        h('div',{'data-grid-scroll':'',id:'feed','data-place':state.place,style:{position:'absolute',inset:0}},
          SLUGS.map((slug,index)=>h('div',{key:slug,'data-feed-element-frame':'','data-element-slug':slug,id:'element-'+index,onClick:()=>open(slug),
            style:{position:'absolute',left:80+index*300,top:220,width:240,height:180,borderRadius:4,background:'#c9d6ea',border:'1px solid #9fb1c9'}},slug))),
        h(ElementPeek,{element:state.element,view:state.view,opening:state.opening,exit:state.exit,placeReady:true,areaRef,onClose:close,onReopen:(element)=>open(element.slug)},
          (element)=>content(element))));
  }
  // The page as the app lays it out: the top row, the feed under it in its own
  // scroll, the window's area over both. An element with a picture and its text,
  // and one with a gallery.
  const picture=(name)=>'/__element-peek-motion-audit/'+name+'.png';
  const TILES=['a','b','c','d'];
  const cover={position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover',display:'block'};
  function RowStand(){
    const areaRef=React.useRef(null);
    const mainRef=React.useRef(null);
    const [top,setTop]=React.useState(null);
    const [state,setState]=React.useState({element:null,view:'peek',seen:'peek',opening:null});
    // As the page does it (App.tsx, О17): the view changes at once, and the
    // right part's box with the frame that is seen.
    window.__expand=()=>flushSync(()=>setState((s)=>({...s,view:'full'})));
    window.__collapse=()=>flushSync(()=>setState((s)=>({...s,view:'peek'})));
    const handOver=(to)=>setState((s)=>({...s,seen:to==='full'?'full':'peek'}));
    const open=(slug)=>{
      sequence+=1;
      setState({view:'peek',seen:'peek',element:{slug,id:sequence},opening:{sequence,slug,from:peekOpeningFrom(lastPeekInput(),slug,performance.now()),restored:false}});
    };
    const close=()=>setState((s)=>({...s,element:null}));
    const element=(slug,left,media)=>h('div',{'data-feed-element-frame':'','data-element-slug':slug,id:slug,onClick:()=>open(slug),
      style:{position:'absolute',left,top:200,width:280,height:400,borderRadius:4,overflow:'hidden',background:'var(--card)'}},
      h('div',{'data-element-media-clip':'',style:{position:'absolute',left:1,top:1,width:278,height:320,overflow:'hidden'}},media),
      h('div',{style:{position:'absolute',left:1,top:321}},h('div',{'data-element-lift':'text',style:{width:278,height:78,padding:12,boxSizing:'border-box'}},slug+' under the top row')),
      h('div',{style:{position:'absolute',inset:0,border:'1px solid var(--border)',borderRadius:4}}));
    const frame=(name)=>h('div',{key:name,'data-detail-image':'','data-detail-media-source':name,style:{position:'relative',width:278,height:400,margin:'0 0 16px'}},h('img',{src:picture(name),style:cover}));
    const content=(element)=>h('div',{'data-detail-root':'',style:{height:'100%',overflow:'hidden',background:'var(--background)'}},
      h('div',{style:{height:39,display:'flex',justifyContent:'space-between',alignItems:'center',padding:'0 8px',background:'var(--chrome)',borderBottom:'1px solid var(--border)'}},
        element.slug,h('button',{id:'close',onClick:close},'×')),
      h('div',{'data-detail-article-column':'',style:{width:480,margin:'24px 0 0 300px'}},
        element.slug==='Gallery'?TILES.map(frame):frame('photo'),h('p',null,'The element in its window.')));
    return h(ChromeShell,{topEdge:false,className:'relative'},
      h(ChromeRow,{as:'header',separator:'bottom',ref:setTop,'data-top-row-surface':'',style:{paddingLeft:16}},'Everything'),
      h('main',{ref:mainRef,className:'relative isolate min-h-0 flex-1 overflow-hidden'},
        h('div',{'data-grid-scroll':'',id:'feed',className:'relative h-full overflow-y-auto'},
          h('div',{style:{position:'relative',height:2000}},
            element('Picture',120,h('img',{src:picture('photo'),style:cover})),
            element('Gallery',460,h('div',{style:{position:'absolute',inset:0,display:'grid',gridTemplateColumns:'1fr 1fr',gridTemplateRows:'1fr 1fr',gap:1,background:'var(--border)'}},
              TILES.map((name)=>h('div',{key:name,'data-element-media-tile':'','data-element-media-source':name,style:{position:'relative',overflow:'hidden'}},h('img',{src:picture(name),style:cover})))))))),
      top&&h(ElementPeekArea,{areaRef,top,sides:mainRef,onWidth:()=>undefined,fullPage:state.seen==='full'},
        h(ElementPeek,{element:state.element,view:state.view,opening:state.opening,exit:'return',placeReady:true,areaRef,onHandOver:handOver,onClose:close,onReopen:(element)=>open(element.slug)},
          (element)=>content(element))));
  }
  createRoot(document.getElementById('root')).render(h(location.search==='?stand=row'?RowStand:Stand));
`;

/** Hand stepping of the page's frames from `hold` on: the page's
 *  `requestAnimationFrame` and its clock stand still until the next `step`,
 *  while the display goes on painting, so every frame can be photographed. */
function installFrames() {
  const raf = window.requestAnimationFrame.bind(window);
  const caf = window.cancelAnimationFrame.bind(window);
  const clock = performance.now.bind(performance);
  let held = false;
  let now = 0;
  let id = 0;
  let queue = new Map();
  window.__hold = () => {
    held = true;
    now = clock();
  };
  window.__step = (ms) => {
    now += ms;
    const due = [...queue.values()];
    queue = new Map();
    for (const callback of due) callback(now);
  };
  window.requestAnimationFrame = (callback) => {
    if (!held) return raf(callback);
    id += 1;
    queue.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (handle) => {
    if (held) queue.delete(handle);
    else caf(handle);
  };
  performance.now = () => (held ? now : clock());
}

/** A picture of its own hue with a lattice on it: a colour nothing else on the
 *  stand has. Twice the element's width, so the element draws it, cropped, on whole
 *  pixels. */
function pictureFile(name) {
  const [width, height] = [556, 800];
  const hue = { photo: [214, 0, 142], a: [214, 90, 0], b: [0, 120, 214], c: [90, 160, 0], d: [130, 40, 200] }[name];
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const colour = x % 100 < 6 || y % 100 < 6 ? [250, 250, 250] : hue;
      png.data.set([...colour, 255], at);
    }
  }
  return PNG.sync.write(png, { deflateLevel: 1 });
}

/** How many pixels of the rows from `from` to `to` two screenshots show apart
 *  by more than `shade`, and the topmost such row of all, null with none. */
function apart(first, second, from, to, shade = SAME_SHADE) {
  const [a, b] = [PNG.sync.read(first), PNG.sync.read(second)];
  let count = 0;
  let top = null;
  for (let y = from; y < Math.min(to, a.height); y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const at = (y * a.width + x) * 4;
      if (![0, 1, 2].some((part) => Math.abs(a.data[at + part] - b.data[at + part]) > shade)) continue;
      count += 1;
      top ??= y;
    }
  }
  return { count, top };
}

/** How many pixels outside `box` two screenshots show apart, of how many
 *  there are. */
function apartOutside(first, second, box) {
  const [a, b] = [PNG.sync.read(first), PNG.sync.read(second)];
  let count = 0;
  let all = 0;
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      if (x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height) continue;
      all += 1;
      const at = (y * a.width + x) * 4;
      if ([0, 1, 2].some((part) => Math.abs(a.data[at + part] - b.data[at + part]) > SAME_SHADE)) count += 1;
    }
  }
  return { count, all };
}

/** A contact sheet of labelled frames, written by the browser itself. */
async function writeStrip(browser, name, cells) {
  if (!STRIP_DIR) return;
  mkdirSync(STRIP_DIR, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1640, height: 1000 } });
  await page.setContent(`<!doctype html><style>
    body{margin:8px;background:#111;color:#eee;font:12px/1.2 -apple-system,sans-serif;display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
    figure{margin:0}img{width:100%;display:block;border:1px solid #444}figcaption{padding:2px 0}
  </style>${cells.map(({ label, shot }) => `<figure><img src="data:image/png;base64,${shot.toString("base64")}"><figcaption>${label}</figcaption></figure>`).join("")}`);
  await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
  const path = join(STRIP_DIR, name);
  writeFileSync(path, await page.screenshot({ fullPage: true }));
  await page.close();
  console.log(`STRIP: ${path}`);
}

/** Records every frame from now on: the window's place and opacity, the
 *  scrim's opacity, the surface's box, the content's opacity, and whether the
 *  element in the feed shows. Read after the frame is produced, so it is what
 *  the frame showed. Each frame has its place in the record, `index`; a
 *  click or a trigger is marked with the number of frames recorded before
 *  it, so a frame is after it when its `index` is not below the mark. Not
 *  the time: WebKit gives performance.now() to the millisecond, and a frame
 *  drawn just before a trigger can carry the trigger's own time. */
function installRecorder() {
  window.__frames = [];
  window.__clicks = [];
  window.__recording = false;
  const read = () => {
    const nudge = document.querySelector("[data-element-peek-nudge]");
    const scrim = document.querySelector("[data-element-peek-scrim]");
    const surface = document.querySelector("[data-element-peek-surface]");
    const content = document.querySelector("[data-element-peek-content]");
    const anchor = document.querySelector("[data-element-peek-window]");
    const tile = document.querySelector("#element-0");
    const boxOf = (element) => {
      const box = element.getBoundingClientRect();
      return { x: box.left, y: box.top, width: box.width, height: box.height };
    };
    const root = document.querySelector("[data-element-peek-content] [data-detail-root]");
    // The element is one on the way (О17, п. 5): how many the page holds, and
    // whether it is the one it held when the way was asked for.
    const one = { roots: document.querySelectorAll("[data-detail-root]").length, sameRoot: window.__root ? root === window.__root : null };
    if (document.querySelector("[data-element-full-page]")) return { present: false, fullPage: root ? boxOf(root) : null, ...one };
    if (!nudge || !scrim || !surface || !anchor) return { present: false, fullPage: null, ...one };
    const weight = (selector) => {
      const element = anchor.querySelector(selector);
      return element ? Number(getComputedStyle(element).opacity) : null;
    };
    const style = getComputedStyle(nudge);
    const matrix = /^matrix\(([^)]+)\)$/.exec(style.transform);
    const values = matrix ? matrix[1].split(",").map(Number) : [1, 0, 0, 1, 0, 0];
    const box = surface.getBoundingClientRect();
    return {
      present: true,
      scale: values[0],
      scaleY: values[3],
      shear: Math.abs(values[1]) + Math.abs(values[2]),
      y: values[5],
      x: values[4],
      opacity: Number(style.opacity) * Number(getComputedStyle(anchor).opacity),
      scrim: Number(getComputedStyle(scrim).opacity),
      content: content ? Number(getComputedStyle(content).opacity) : 1,
      surface: { x: box.left, y: box.top, width: box.width, height: box.height },
      elementShown: tile ? getComputedStyle(tile).visibility !== "hidden" && !tile.hasAttribute("data-element-peek-hidden") : false,
      preparing: document.querySelector("[data-element-peek-preparing]") !== null,
      // The way to and from the full page (О17): the frame's line, shadow
      // and the window's corner by their shares, the element's box, the full
      // page's box while it shows.
      line: weight('[data-peek-piece="lineTop"]'),
      shadow: weight('[data-peek-piece="shadow"]'),
      corner: weight('[data-peek-piece="cornerTopLeft"] [data-peek-weight="window"]'),
      contentBox: root ? boxOf(root) : null,
      area: boxOf(document.querySelector("main")),
      fullPage: null,
      ...one,
    };
  };
  // A frame's time on the clock the animations run by, the document
  // timeline's: the motion's own "time gone by" (ОУ4, rule 2). The window's
  // place and opacity, run by the compositor in Minimal, are read in the
  // frame itself; the surface's box, which Full's spring writes in its own
  // frame callback, once the frame's callbacks have all run.
  const loop = () => {
    const frameTime = document.timeline.currentTime;
    if (window.__recording) {
      const record = { index: window.__frames.length, at: performance.now(), frameTime, ...read() };
      window.__frames.push(record);
      setTimeout(() => {
        record.painted = { at: record.at, frameTime: record.frameTime, ...read() };
      }, 0);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  window.addEventListener("click", () => window.__clicks.push(window.__frames.length), true);
  window.__read = read;
}

/** E at a share of the time, as CSS evaluates cubic-bezier(). */
function ease(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const [x1, y1, x2, y2] = EASE;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  let low = 0;
  let high = 1;
  let u = t;
  for (let index = 0; index < 60; index += 1) {
    const x = ((ax * u + bx) * u + cx) * u;
    if (Math.abs(x - t) < 1e-9) break;
    if (x < t) low = u;
    else high = u;
    u = (low + high) / 2;
  }
  return ((ay * u + by) * u + cy) * u;
}

const share = (frame) => frame.y / MARGIN_PX;
const lineError = (frame) => Math.abs(frame.y / MARGIN_PX - (1 - frame.scale) / (1 - CENTER_SCALE));

function near(actual, expected, message, within) {
  assert(Math.abs(actual - expected) <= within, `${message}: ${actual} against ${expected}`);
}

const passed = (message) => console.log(`PASS: ${message}`);

const vite = await startAuditVite([{
  name: "element-peek-motion-audit",
  resolveId(id) { if (id === entry) return `\0${entry}`; return undefined; },
  load(id) { if (id === `\0${entry}`) return STAND_PAGE; return undefined; },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (!req.url.startsWith("/__element-peek-motion-audit")) return next();
      const picture = /\/(\w+)\.png$/.exec(req.url);
      if (picture) {
        res.setHeader("Content-Type", "image/png");
        res.end(pictureFile(picture[1]));
        return undefined;
      }
      res.setHeader("Content-Type", "text/html");
      res.end(await server.transformIndexHtml(req.url, `<html><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`));
      return undefined;
    });
  },
}]);

let browser;
let blurring;
try {
  browser = await webkit.launch({ headless: true });
  blurring = await chromium.launch({ headless: true });

  /** A fresh stand at `level` (null: no stored level). */
  const fresh = async ({ level, reducedMotion = "no-preference", stand = "", ready = "#element-0", viewport = stand === "" ? VIEWPORT : ROW_VIEWPORT, engine = browser }) => {
    const page = await engine.newPage({ viewport, reducedMotion });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript((stored) => {
      if (stored === null) window.localStorage.removeItem("mine.motion");
      else window.localStorage.setItem("mine.motion", stored);
    }, level);
    await page.addInitScript(stand === "" ? installRecorder : installFrames);
    await page.goto(new URL(`/__element-peek-motion-audit${stand}`, vite.origin).href, { timeout: COLD_START_MS });
    await page.waitForSelector(ready, { timeout: COLD_START_MS });
    await page.waitForTimeout(300);
    return { page, errors };
  };

  const record = (page) => page.evaluate(() => {
    window.__frames = [];
    window.__clicks = [];
    window.__recording = true;
  });
  const recorded = async (page) => {
    const frames = await page.evaluate(() => {
      window.__recording = false;
      return window.__frames;
    });
    const clicks = await page.evaluate(() => window.__clicks);
    return { frames, clicks };
  };
  const frames = (page, count) => page.evaluate((wanted) => new Promise((resolve) => {
    let left = wanted;
    const next = () => {
      left -= 1;
      if (left <= 0) setTimeout(resolve, 0);
      else requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
  }), count);
  const level = (page) => page.evaluate(() => document.documentElement.getAttribute("data-motion"));

  /** Opens the first element with a click and lets the window come to rest. */
  const openToRest = async (page) => {
    await page.click("#element-0");
    await page.waitForSelector("[data-element-peek]:not([data-element-peek-preparing])");
    await frames(page, 30);
  };

  /** The frames of a leaving, from the last one before the click to the
   *  last with the window, and the one after. */
  const leaving = ({ frames: all, clicks }) => {
    const click = clicks.at(-1);
    assert(click !== undefined, "a click was heard");
    const before = all.filter((frame) => frame.index < click && frame.present).at(-1);
    const after = all.filter((frame) => frame.index >= click);
    const withWindow = after.filter((frame) => frame.present);
    const gone = after.find((frame, index) => !frame.present && index > 0);
    return { before, after, withWindow, gone };
  };

  /** ОУ4 rules 1–4 on a leaving that began with a press. */
  const checkLeavingLine = (name, run) => {
    const { before, withWindow, gone } = leaving(run);
    assert(before, `${name}: a frame before the press`);
    assert(withWindow.length >= 3, `${name}: the leaving has frames (${withWindow.length})`);
    // Rule 1: every frame on the line, both axes alike.
    for (const frame of [before, ...withWindow]) {
      assert(lineError(frame) <= LINE_TOLERANCE, `${name}: off the line by ${lineError(frame)} at y ${frame.y}, scale ${frame.scale}`);
      near(frame.scale, frame.scaleY, `${name}: one scale on both axes`, 1e-6);
      near(frame.shear, 0, `${name}: no shear`, 1e-6);
    }
    // Rule 2: no jump back, no jump ahead of the curve.
    const first = withWindow[0];
    const start = share(before);
    assert(share(first) >= start - 1e-4, `${name}: the first frame after the press went back from ${start} to ${share(first)}`);
    const elapsed = first.frameTime - before.frameTime;
    const most = start + (1 - start) * ease((elapsed + CLOCK_SLACK_MS) / EXIT_MS);
    assert(share(first) <= most, `${name}: the first frame after the press ${share(first)} ahead of the curve's ${most} after ${elapsed} ms`);
    // Rule 3: down in every frame until the end, faster than before the press.
    for (let index = 1; index < withWindow.length; index += 1) {
      const previous = withWindow[index - 1];
      const frame = withWindow[index];
      if (share(previous) < 1 - 1e-4) assert(share(frame) > share(previous), `${name}: frame ${index} stopped or turned at ${share(frame)}`);
    }
    // Rule 4: the last frame with the window at the end, faded out; then none.
    const last = withWindow.at(-1);
    near(share(last), 1, `${name}: the last frame at 40 px`, 1e-3);
    near(last.scale, CENTER_SCALE, `${name}: the last frame at 95 %`, 1e-4);
    near(last.opacity, 0, `${name}: the last frame faded out`, 1e-3);
    near(last.scrim, 0, `${name}: the scrim faded out`, 1e-3);
    assert(gone, `${name}: the window left the page`);
    return { before, first, last, elapsed };
  };

  // ── НС3: the system's flag with no stored level is Minimal ──
  {
    const { page, errors } = await fresh({ level: null, reducedMotion: "reduce" });
    assert.equal(await level(page), "minimal", "Reduce motion with no stored level");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await frames(page, 2);
    assert.equal(await level(page), "full", "the system's flag followed on the fly");
    await page.close();
    const stored = await fresh({ level: "full", reducedMotion: "reduce" });
    assert.equal(await level(stored.page), "full", "a stored level outranks the system's flag");
    await stored.page.close();
    assert.deepEqual(errors, [], "page errors");
    passed("the system's flag chooses Minimal with no stored level, on the fly; a stored level stays");
  }

  // ── ОУ2: Minimal's rise ──
  {
    const { page, errors } = await fresh({ level: "minimal" });
    assert.equal(await level(page), "minimal", "the stored level");
    await record(page);
    await page.click("#element-0");
    await frames(page, 30);
    const run = await recorded(page);
    // Read once the frame's callbacks ran: the rise starts in one of them.
    const shown = run.frames.map((frame) => frame.painted).filter((frame) => frame?.present && !frame.preparing);
    assert(shown.length > 5, "the window showed");
    const moving = shown.filter((frame) => frame.opacity < 1 - 1e-4 || frame.y > 1e-3);
    const first = shown[0];
    assert(first.y <= MARGIN_PX / 6 + 1e-3 && first.y >= 0, `the rise starts at most 6.67 px low: ${first.y}`);
    assert(first.scale >= CENTER_SCALE - 1e-4, `the rise starts at 95 % or more: ${first.scale}`);
    for (const frame of shown) {
      near(frame.content, 1, "the content shows from the first frame", 1e-4);
      assert(frame.elementShown, "the element in the feed stays in view");
      near(frame.scale, frame.scaleY, "one scale on both axes", 1e-6);
      near(frame.scrim, frame.opacity, "the scrim at the window's opacity", 0.02);
      // On the rise's own line: 6.67 px at 95 % to its place.
      const t = frame.y / (MARGIN_PX / 6);
      near(frame.scale, 1 - (1 - CENTER_SCALE) * t, "the rise's shift and scale together", 0.002);
    }
    for (let index = 1; index < shown.length; index += 1) {
      assert(shown[index].y <= shown[index - 1].y + 1e-4, "it only rises");
      assert(shown[index].opacity >= shown[index - 1].opacity - 1e-4, "it only shows");
    }
    const rest = shown.find((frame) => frame.opacity >= 1 - 1e-4 && frame.y <= 1e-3);
    assert(rest, "it came to rest");
    const took = rest.frameTime - first.frameTime;
    near(took, ENTER_MS, "the rise lasts Поверхность's 200 ms", 2 * (1000 / 60) + 1);
    assert(moving.length >= 4, `the rise has frames of its own (${moving.length})`);
    assert.deepEqual(errors, [], "page errors");
    passed(`Minimal rises from ${first.y.toFixed(2)} px and ${first.scale.toFixed(4)} to its place in ${Math.round(took)} ms, content shown, the element in view`);

    // ── ОУ3: the sink, by its × ──
    await record(page);
    await frames(page, 3);
    await page.click("#close");
    await frames(page, 20);
    const byClose = checkLeavingLine("× at rest", await recorded(page));
    passed(`× sinks from rest to 40 px and 95 % on the line, ${Math.round(byClose.last.frameTime - byClose.before.frameTime)} ms to the last frame, first frame ${share(byClose.first).toFixed(3)} after ${Math.round(byClose.elapsed)} ms`);
    await page.close();
  }

  // ── ОУ3: the sink by a press on the scrim's side, by a change of place, with no element on screen ──
  for (const [name, close] of [
    ["a press on the scrim's side", (page) => page.mouse.click(12, 500)],
    ["a change of collection", (page) => page.evaluate(() => {
      window.__clicks.push(window.__frames.length);
      window.__switchPlace();
    })],
    ["an element gone from the screen", async (page) => {
      await page.evaluate(() => window.__hideElements());
      await page.click("#close");
    }],
  ]) {
    const { page, errors } = await fresh({ level: "minimal" });
    await openToRest(page);
    await record(page);
    await frames(page, 3);
    await close(page);
    await frames(page, 20);
    const run = await recorded(page);
    const { last } = checkLeavingLine(name, run);
    assert(last, name);
    assert.deepEqual(errors, [], `${name}: page errors`);
    passed(`Minimal sinks the same way on ${name}`);
    await page.close();
  }

  // ── ОУ4: the hint's step is the leaving's start ──
  for (const [name, wait] of [
    ["at rest", null],
    ["in the step", "settled"],
    ["midway through the step", 45],
  ]) {
    const { page, errors } = await fresh({ level: "minimal" });
    await openToRest(page);
    await record(page);
    await frames(page, 3);
    // Midway, while the step still grows: the press is sent from the page in
    // the first frame the step's spring has carried the window `wait` percent
    // of the step, watched from before the pointer comes, as a press there
    // would come. The step answers the pointer on the window's spring in
    // every mode («Режимы»), so it is read from the window's own transform.
    const pressedMidway = typeof wait === "number" ? page.evaluate(({ percent, stepPx }) => new Promise((resolve) => {
      const watch = () => {
        const nudge = document.querySelector("[data-element-peek-nudge]");
        const moved = Number(/translateY\(([\d.]+)px\)/.exec(nudge?.style.transform ?? "")?.[1] ?? 0);
        if (moved < (stepPx * percent) / 100) {
          requestAnimationFrame(watch);
          return;
        }
        setTimeout(() => {
          document.querySelector("[data-element-peek-scrim]").dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 606, clientY: 26, detail: 1 }));
          resolve(moved);
        }, 2);
      };
      requestAnimationFrame(watch);
    }), { percent: wait, stepPx: NUDGE_PX }) : null;
    if (wait !== null) {
      // A slow pointer that comes to rest on the band over the window.
      await page.mouse.move(600, 26);
      for (let step = 0; step < 6; step += 1) {
        await page.mouse.move(600 + step, 26);
        await page.waitForTimeout(16);
      }
      if (wait === "settled") {
        await page.waitForSelector("[data-element-peek-hint][data-shown]");
        // The window's spring settles in 367 ms.
        await page.waitForTimeout(SPRING_SETTLE_MS + 80);
      }
    }
    if (pressedMidway) await pressedMidway;
    else await page.mouse.click(wait === null ? 600 : 606, 26);
    await frames(page, 20);
    const run = await recorded(page);
    const { before, first, elapsed } = checkLeavingLine(name, run);
    if (wait === "settled") near(share(before), NUDGE_SHARE, "in the step: a sixth of the leaving", 2e-3);
    if (wait === null) near(share(before), 0, "at rest: at its place", 1e-4);
    if (typeof wait === "number") {
      assert(share(before) > 1e-3 && share(before) < NUDGE_SHARE - 1e-3, `midway: between its place and the step (${share(before)})`);
      // The step was still on its way down in the last frame before the press.
      const stepFrames = run.frames.filter((frame) => frame.present && frame.index < run.clicks.at(-1));
      const previous = stepFrames.at(-2);
      const stepSpeed = (share(before) - share(previous)) / (before.frameTime - previous.frameTime);
      const leavingSpeed = (share(first) - share(before)) / (first.frameTime - before.frameTime);
      assert(stepSpeed > 0, "midway: the step was growing");
      assert(leavingSpeed >= stepSpeed, `rule 3: the leaving ${leavingSpeed} slower than the step ${stepSpeed}`);
    }
    // The steps of each frame, for the record.
    const shares = [before, ...leaving(run).withWindow].map((frame) => share(frame).toFixed(3)).join(" → ");
    assert.deepEqual(errors, [], `${name}: page errors`);
    passed(`a press ${name} goes on down the line with no jump (${Math.round(elapsed)} ms frame): ${shares}`);
    await page.close();
  }

  // ── ОУ8: Off, at once both ways ──
  {
    const { page, errors } = await fresh({ level: "off" });
    await record(page);
    await page.click("#element-0");
    await frames(page, 3);
    const opened = await recorded(page);
    const firstAfter = opened.frames.find((frame) => frame.index >= opened.clicks[0]);
    assert(firstAfter?.present, "Off: the window in the first frame after the press");
    near(firstAfter.opacity, 1, "Off: whole at once", 1e-4);
    near(firstAfter.scrim, 1, "Off: the scrim at once", 1e-4);
    near(firstAfter.y, 0, "Off: at its place", 1e-4);
    assert(firstAfter.elementShown, "Off: the element stays in view");
    await record(page);
    await page.click("#close");
    await frames(page, 3);
    const closed = await recorded(page);
    const afterClose = closed.frames.find((frame) => frame.index >= closed.clicks[0]);
    assert(afterClose && !afterClose.present, "Off: no window in the first frame after the press");
    assert.deepEqual(errors, [], "Off: page errors");
    passed("Off stands the window in the press's frame and takes it off in the next press's frame");
    await page.close();
  }

  // ── Full: the growth starts on the element and the closing ends on it ──
  {
    const { page, errors } = await fresh({ level: "full" });
    const tileBox = await page.evaluate(() => {
      const box = document.querySelector("#element-0").getBoundingClientRect();
      return { x: box.left, y: box.top, width: box.width, height: box.height };
    });
    await record(page);
    await page.click("#element-0");
    await frames(page, 40);
    const opened = await recorded(page);
    // Full's spring writes in its own frame callback: read once they ran.
    const moving = opened.frames.map((frame) => frame.painted).filter((frame) => frame?.present && !frame.preparing);
    const first = moving[0];
    for (const side of ["x", "y", "width", "height"]) near(first.surface[side], tileBox[side], `Full: the first frame on the element (${side})`, 1.5);
    assert(!first.elementShown, "Full: the element hidden while the window stands for it (О14)");
    await record(page);
    await page.click("#close");
    await frames(page, 40);
    const closed = await recorded(page);
    const last = closed.frames.filter((frame) => frame.index >= closed.clicks[0]).map((frame) => frame.painted).filter((frame) => frame?.present).at(-1);
    for (const side of ["x", "y", "width", "height"]) near(last.surface[side], tileBox[side], `Full: the last frame on the element (${side})`, 1.5);
    assert.deepEqual(errors, [], "Full: page errors");
    passed("Full grows out of its element and lands back on it as before");
    await page.close();
  }

  // ── О10, О11: an element the top row covers part of comes out from under the
  //    row and goes back under it ──
  for (const slug of ["Picture", "Gallery"]) {
    const { page, errors } = await fresh({ level: "full", stand: "?stand=row", ready: "#Gallery" });
    const cells = [];
    const failures = [];
    /** What the page shows, and what it shows with no window: they differ where
     *  the window is drawn, whatever its colour and however it is cut. */
    const seen = async () => {
      const shot = await page.screenshot();
      await page.evaluate(() => document.querySelector("[data-element-peek-window]")?.style.setProperty("display", "none"));
      const without = await page.screenshot();
      await page.evaluate(() => document.querySelector("[data-element-peek-window]")?.style.removeProperty("display"));
      return { shot, top: apart(shot, without, 0, ROW_VIEWPORT.height).top };
    };
    const stage = () => page.evaluate(() => {
      const window = document.querySelector("[data-element-peek]");
      return {
        present: window !== null,
        moving: window?.querySelector("[data-element-peek-surface][data-moving]") != null && !window.hasAttribute("data-element-peek-preparing"),
        elementShown: document.querySelector("[data-element-peek-hidden]") === null,
      };
    });
    const step = () => page.evaluate((ms) => window.__step(ms), 1000 / 60);
    /** The frames of a movement, from its first to its last, each checked as
     *  it is drawn; `turn` presses the scrim at the frame of its number. */
    const movement = async (name, turn = null) => {
      const shots = [];
      for (let index = 0; index < 80; index += 1) {
        await step();
        const { present, moving, elementShown } = await stage();
        if (!moving) {
          if (shots.length > 0 || !present) break;
          continue;
        }
        // The element shown again under the window that lies on it: the same
        // picture twice.
        if (elementShown) continue;
        const { shot, top } = await seen();
        shots.push(shot);
        cells.push({ label: `${name}, frame ${shots.length}`, shot });
        if (top !== WINDOW_TOP_PX && top !== TOP_ROW_PX) failures.push(`${slug}, ${name}, frame ${shots.length}: the window's upper edge at ${top} px`);
        if (shots.length === turn) await page.mouse.click(12, 500);
      }
      assert(shots.length > 5, `${slug}, ${name}: it has frames (${shots.length})`);
      return shots;
    };
    const sameAsFeed = (shot, name) => {
      const inRow = apart(before, shot, 0, TOP_ROW_PX).count;
      const inFeed = apart(before, shot, TOP_ROW_PX, ROW_VIEWPORT.height, REDRAWN_SHADE).count;
      if (inRow > 0) failures.push(`${slug}, ${name}: ${inRow} pixels of the top row are not the feed's`);
      if (inFeed > elementPixels * 0.02) failures.push(`${slug}, ${name}: ${inFeed} of the element's ${elementPixels} pixels are not the feed's`);
    };
    await page.evaluate((top) => { document.querySelector("#feed").scrollTop = top; }, 200 + COVERED_PX);
    const box = await page.locator(`#${slug}`).boundingBox();
    near(box.y, TOP_ROW_PX - COVERED_PX, `${slug}: the top row covers the element's top`, 0.5);
    const elementPixels = box.width * (box.height - COVERED_PX);
    await frames(page, 3);
    const before = await page.screenshot();
    cells.push({ label: "the feed before the press", shot: before });
    const press = () => page.mouse.click(box.x + 60, TOP_ROW_PX + 60);
    await page.evaluate(() => window.__hold());

    await press();
    const opening = await movement("opening");
    sameAsFeed(opening[0], "the opening's first frame");
    // At rest, the frame's pieces gone: the window as its last frame left it.
    for (let index = 0; index < 6; index += 1) await step();
    const rest = await page.screenshot();
    cells.push({ label: "at rest", shot: rest });
    const landed = apart(opening.at(-1), rest, 0, TOP_ROW_PX).count;
    if (landed > 0) failures.push(`${slug}: ${landed} pixels of the top row change as the window comes to rest`);

    await page.click("#close");
    const closing = await movement("closing");
    sameAsFeed(closing.at(-1), "the closing's last frame");
    await writeStrip(browser, `element-under-the-row-${slug.toLowerCase()}.png`, cells);
    assert.deepEqual(failures, [], `${slug}: ${failures.length} frames differ from what a person should see`);
    assert(!(await stage()).present, `${slug}: the window left the page`);
    assert.equal(apart(before, await page.screenshot(), 0, ROW_VIEWPORT.height).count, 0, `${slug}: the feed as it was`);

    if (slug === "Picture") {
      // Turned round on its way out: the same edge all the way back.
      await press();
      const turned = await movement("turned round", 6);
      sameAsFeed(turned.at(-1), "the last frame of a turned opening");
      assert.deepEqual(failures, [], "the opening turned round");

      // Wholly under the row by the time the window closes: it has no place on
      // screen, and the window leaves as a dialog does (О11).
      await press();
      await movement("opening again");
      await page.evaluate(() => { document.querySelector("#feed").scrollTop = 200 + 400; });
      await page.click("#close");
      for (let index = 0; index < 4; index += 1) {
        await step();
        assert(!(await stage()).moving, "an element wholly under the top row takes no window back");
      }
      await page.waitForSelector("[data-element-peek]", { state: "detached" });
      assert.deepEqual(failures, [], "the opening before the element went under the row");
    }
    assert.deepEqual(errors, [], `${slug}: page errors`);
    passed(`Full: the ${slug.toLowerCase()} element ${COVERED_PX} px under the top row comes out from under it (${opening.length} frames) and goes back (${closing.length}), nothing drawn over the row`);
    await page.close();
  }

  // ── О17, ОУ7: the way to the full page and back ──
  /** The right part with the window's line a pixel past each edge: where
   *  the window's frame ends on the way to the full page. */
  const fullRect = (frame) => ({ x: frame.area.x - 1, y: frame.area.y - 1, width: frame.area.width + 2, height: frame.area.height + 2 });
  const boxNear = (actual, expected, message) => {
    assert(actual, `${message}: a box`);
    for (const side of ["x", "y", "width", "height"]) near(actual[side], expected[side], `${message} (${side})`, BOX_SLACK_PX);
  };
  const holds = (outer, inner) => outer.x <= inner.x + BOX_SLACK_PX && outer.y <= inner.y + BOX_SLACK_PX
    && outer.x + outer.width >= inner.x + inner.width - BOX_SLACK_PX && outer.y + outer.height >= inner.y + inner.height - BOX_SLACK_PX;
  /** The window's share, 1 at its place and 0 at the full page, by its width. */
  const windowShare = (frame, place) => {
    const full = fullRect(frame).width;
    return (full - frame.surface.width) / (full - place.width);
  };
  const shownWindow = (frame) => frame.present && !frame.preparing && frame.opacity > 1 - 1e-3;
  /** The frames from the trigger on, read once the frame's callbacks ran. */
  const fromTrigger = (run) => {
    const mark = run.clicks.at(-1);
    return run.frames.filter((frame) => frame.index >= mark).map((frame) => frame.painted).filter(Boolean);
  };
  const FRAME_MS = 1000 / 60;
  /** How far the way may go in its first frame, as a share: the window's
   *  spring from rest moves 7 % in a frame, the move curve less. The frame's
   *  box is read once the frame's callbacks ran, the first step included. */
  const FIRST_STEP_SHARE = 0.1;
  /** ELEMENT_PEEK_SPRING_MS (elementPeek.ts): the window's spring from rest to rest. */
  const SPRING_MS = 367;
  for (const motionName of ["full", "minimal"]) {
    const { page, errors } = await fresh({ level: motionName });
    await openToRest(page);
    const place = (await page.evaluate(() => window.__read())).surface;

    // Out to the full page.
    await record(page);
    await frames(page, 3);
    await page.evaluate(() => {
      window.__root = document.querySelector("[data-detail-root]");
      window.__clicks.push(window.__frames.length);
      window.__expand();
    });
    await frames(page, motionName === "full" ? 45 : 25);
    const out = fromTrigger(await recorded(page));
    const outWindow = out.filter((frame) => frame.present);
    assert(outWindow.length >= 4, `${motionName}: the way to the full page has frames (${outWindow.length})`);
    // No jump at the start: the first frame within a frame's step of the
    // window's place, the top edge and the sides alike.
    const firstOut = outWindow[0];
    assert(windowShare(firstOut, place) >= 1 - FIRST_STEP_SHARE, `${motionName}: the first frame ${windowShare(firstOut, place)} of the way from the window's place`);
    assert(holds(firstOut.surface, place), `${motionName}: the first frame holds the window's place`);
    for (const [index, frame] of out.entries()) {
      assert(shownWindow(frame) || frame.fullPage, `${motionName}: frame ${index} shows neither the window nor the full page`);
      assert(frame.roots === 1 && frame.sameRoot === true, `${motionName}: the one element the window held, in frame ${index} (${frame.roots} elements, the same: ${frame.sameRoot})`);
      if (!frame.present) continue;
      near(frame.opacity, 1, `${motionName}: the window does not fade (frame ${index})`, 1e-3);
      near(frame.y, 0, `${motionName}: the window does not move down (frame ${index})`, 1e-3);
      assert(frame.fullPage === null, `${motionName}: the full page unseen while the window goes (frame ${index})`);
      const p = windowShare(frame, place);
      for (const part of ["line", "shadow", "corner"]) near(frame[part], p, `${motionName}: the ${part} by the window's share (frame ${index})`, 0.02);
    }
    for (let index = 1; index < outWindow.length; index += 1) {
      assert(holds(outWindow[index].surface, outWindow[index - 1].surface), `${motionName}: the edges only go out (frame ${index})`);
    }
    const lastOut = outWindow.at(-1);
    boxNear(lastOut.surface, fullRect(lastOut), `${motionName}: the last frame on the right part's edges`);
    boxNear(lastOut.contentBox, lastOut.area, `${motionName}: the element in the last frame where the full page stands`);
    const handed = out[out.indexOf(lastOut) + 1];
    assert(handed && !handed.present && handed.fullPage, `${motionName}: the full page in the frame after the window's last`);
    boxNear(handed.fullPage, lastOut.contentBox, `${motionName}: the full page where the window's last frame held the element`);
    const outMs = lastOut.frameTime - outWindow[0].frameTime;
    if (motionName === "minimal") near(outMs, MOVE_MS, "Minimal: the way to the full page lasts Перемещение's 200 ms", 2 * FRAME_MS + 1);
    else near(outMs, SPRING_MS, "Full: the way to the full page on the window's spring", 3 * FRAME_MS + 1);
    passed(`${motionName}: the window goes to the full page in ${Math.round(outMs)} ms, not fading, not moving down, line, shadow and corner by its share; its last frame is the full page's first`);

    // Back from the full page to the window.
    await record(page);
    await frames(page, 3);
    await page.evaluate(() => {
      window.__root = document.querySelector("[data-detail-root]");
      window.__clicks.push(window.__frames.length);
      window.__collapse();
    });
    await frames(page, motionName === "full" ? 45 : 25);
    const back = fromTrigger(await recorded(page));
    const backWindow = back.filter(shownWindow);
    assert(backWindow.length >= 4, `${motionName}: the way back has frames (${backWindow.length})`);
    for (const [index, frame] of back.entries()) {
      assert(shownWindow(frame) || frame.fullPage, `${motionName}: frame ${index} of the way back shows neither`);
      assert(frame.roots === 1 && frame.sameRoot === true, `${motionName}: the one element the full page held, in frame ${index} of the way back (${frame.roots} elements, the same: ${frame.sameRoot})`);
      if (shownWindow(frame)) assert(frame.fullPage === null, `${motionName}: the full page gone once the window shows (frame ${index})`);
    }
    const firstBack = backWindow[0];
    assert(windowShare(firstBack, place) <= FIRST_STEP_SHARE, `${motionName}: the first frame back ${windowShare(firstBack, place)} of the way from the full page`);
    assert(holds(fullRect(firstBack), firstBack.surface), `${motionName}: the first frame back within the full page's place`);
    for (let index = 1; index < backWindow.length; index += 1) {
      assert(holds(backWindow[index - 1].surface, backWindow[index].surface), `${motionName}: the edges only come in (frame ${index})`);
      near(backWindow[index].y, 0, `${motionName}: the window does not move down on the way back (frame ${index})`, 1e-3);
    }
    // Landed: the frame the way ends on its place exactly, the spring's
    // settling or the move's end (a spring is within the slack long before).
    const LANDED_PX = 0.05;
    const landed = backWindow.find((frame) => Math.abs(frame.surface.width - place.width) <= LANDED_PX && Math.abs(frame.surface.y - place.y) <= LANDED_PX);
    assert(landed, `${motionName}: the window lands on its place`);
    boxNear(backWindow.at(-1).surface, place, `${motionName}: the window at its place at rest`);
    near(backWindow.at(-1).scrim, 1, `${motionName}: the scrim back`, 1e-3);
    const backMs = landed.frameTime - firstBack.frameTime;
    if (motionName === "minimal") near(backMs, MOVE_MS, "Minimal: the way back lasts Перемещение's 200 ms", 2 * FRAME_MS + 1);
    else near(backMs, SPRING_MS, "Full: the way back on the window's spring", 3 * FRAME_MS + 1);
    assert.deepEqual(errors, [], `${motionName}: page errors`);
    passed(`${motionName}: the full page gives the element back, the window's first frame on the full page's place, at its place in ${Math.round(backMs)} ms`);
    await page.close();
  }
  {
    const { page, errors } = await fresh({ level: "off" });
    await openToRest(page);
    const place = (await page.evaluate(() => window.__read())).surface;
    await record(page);
    await page.evaluate(() => {
      window.__root = document.querySelector("[data-detail-root]");
      window.__clicks.push(window.__frames.length);
      window.__expand();
    });
    await frames(page, 3);
    const out = fromTrigger(await recorded(page));
    assert(out[0] && !out[0].present && out[0].fullPage, "Off: the full page in the first frame, no window");
    assert(out.every((frame) => frame.roots === 1 && frame.sameRoot === true), "Off: the one element the window held stands as the full page");
    await record(page);
    await page.evaluate(() => {
      window.__root = document.querySelector("[data-detail-root]");
      window.__clicks.push(window.__frames.length);
      window.__collapse();
    });
    await frames(page, 3);
    const back = fromTrigger(await recorded(page));
    assert(back[0] && shownWindow(back[0]) && back[0].fullPage === null, "Off: the window in the first frame, no full page");
    assert(back.every((frame) => frame.roots === 1 && frame.sameRoot === true), "Off: the one element the full page held stands in the window");
    boxNear(back[0].surface, place, "Off: the window at its place at once");
    assert.deepEqual(errors, [], "Off: page errors");
    passed("Off: the full page and the window each stand in one frame");
    await page.close();
  }

  // ── О17, пп. 1 and 3: the feed round the window stays blurred all the way to
  //    the full page and back, while any of it shows ──
  for (const [engineName, engine] of [["WebKit", browser], ["Chromium", blurring]]) for (const motionName of ["full", "minimal"]) {
    const where = `${engineName}, ${motionName}`;
    const { page, errors } = await fresh({ level: motionName, stand: "?stand=row", ready: "#Gallery", viewport: WIDE_VIEWPORT, engine });
    const failures = [];
    const cells = [];
    // The fine lines of the gallery's pictures stand on both sides of the
    // window; the element the window grows out of, hidden for its time (О14),
    // stands under it, so the feed in sight never changes of itself.
    await page.evaluate(() => {
      const gallery = document.querySelector("#Gallery");
      const twin = gallery.cloneNode(true);
      twin.removeAttribute("id");
      twin.removeAttribute("data-element-slug");
      gallery.after(twin);
      gallery.style.left = "0px";
      twin.style.left = `${document.querySelector("#feed").clientWidth - 280}px`;
      document.querySelector("#Picture").style.left = "760px";
    });
    await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
    await frames(page, 3);
    const sharp = await page.screenshot();
    await page.click("#Picture");
    await page.waitForSelector("[data-element-peek]:not([data-element-peek-preparing])");
    await frames(page, 45);
    await page.evaluate(() => window.__hold());
    const rest = await page.screenshot();
    /** The window's surface, null once the element stands as the full page,
     *  and what keeps its scrim from blurring the whole right part. */
    const read = () => page.evaluate(() => {
      if (document.querySelector("[data-element-full-page]")) return null;
      const boxOf = (selector) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return { x: box.left, y: box.top, width: box.width, height: box.height };
      };
      const faults = [];
      const scrim = document.querySelector("[data-element-peek-scrim]");
      const backdrop = getComputedStyle(scrim).backdropFilter;
      if (!/blur\([1-9]/.test(backdrop)) faults.push(`backdrop-filter ${backdrop}`);
      if (JSON.stringify(boxOf("[data-element-peek-scrim]")) !== JSON.stringify(boxOf("[data-element-peek-area]"))) faults.push("not over the whole right part");
      for (let node = scrim; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const name = node === scrim ? "the scrim" : "a box round it";
        if (Number(style.opacity) !== 1) faults.push(`${name} at opacity ${Number(style.opacity).toFixed(2)}`);
        if (style.visibility !== "visible") faults.push(`${name} ${style.visibility}`);
        if (node !== scrim && (style.filter !== "none" || style.maskImage !== "none" || style.clipPath !== "none")) faults.push("a box round it leaves it no feed to blur");
      }
      return { box: boxOf("[data-element-peek-surface]"), faults };
    });
    const withShadow = (rect) => ({
      x: rect.x - SHADOW_REACH_PX, y: rect.y - SHADOW_REACH_PX, width: rect.width + 2 * SHADOW_REACH_PX, height: rect.height + 2 * SHADOW_REACH_PX,
    });
    const { box: place, faults: atRest } = await read();
    assert.deepEqual(atRest, [], `${where}: the scrim at rest`);
    assert(place.x > 3 * SHADOW_REACH_PX, `${where}: the feed shows on the window's sides (${place.x} px)`);
    // The pixels tell a feed under the scrim from one without it.
    const blurred = apartOutside(sharp, rest, withShadow(place));
    assert(blurred.count > blurred.all * 0.1, `${where}: the scrim shows in a screenshot (${blurred.count} of ${blurred.all} pixels)`);
    /** The frames of a way, each held against the feed blurred at rest where
     *  neither the window nor its shadow has reached it. */
    const way = async (name, start) => {
      await page.evaluate((command) => window[command](), start);
      let seen = 0;
      for (let index = 1; index <= 40; index += 1) {
        await page.evaluate((ms) => window.__step(ms), 1000 / 60);
        const state = await read();
        if (state === null) break;
        const shot = await page.screenshot();
        const { count, all } = apartOutside(shot, rest, withShadow(state.box));
        cells.push({ label: `${name}, frame ${index}: ${count} of ${all}`, shot });
        if (all > 0) seen += 1;
        if (count > 0) failures.push(`${name}, frame ${index}: ${count} of ${all} pixels`);
        for (const fault of state.faults) failures.push(`${name}, frame ${index}: ${fault}`);
        if (start === "__collapse" && Math.abs(state.box.width - place.width) < 0.05) break;
      }
      assert(seen >= 4, `${where}, ${name}: frames with the feed in sight (${seen})`);
      return seen;
    };
    const out = await way("to the full page", "__expand");
    for (let index = 0; index < 6; index += 1) await page.evaluate((ms) => window.__step(ms), 1000 / 60);
    assert.equal(await read(), null, `${where}: the element stands as the full page`);
    const back = await way("back to the window", "__collapse");
    await writeStrip(browser, `blur-round-the-window-${engineName.toLowerCase()}-${motionName}.png`, cells);
    assert.deepEqual(failures, [], `${where}: the feed round the window is not blurred as at rest`);
    assert.deepEqual(errors, [], `${where}: page errors`);
    passed(`${where}: the feed round the window stays blurred as at rest in every frame that shows it, ${out} to the full page and ${back} back`);
    await page.close();
  }

  // ── НС5: the level on the root before the first render of the app's pages ──
  for (const path of ["/", "/settings.html", "/tabbar.html"]) {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript(() => {
      window.localStorage.setItem("mine.motion", "off");
      window.__levelAtFirstRender = undefined;
      const watch = new MutationObserver(() => {
        const root = document.getElementById("root");
        if (root && root.childNodes.length > 0 && window.__levelAtFirstRender === undefined) {
          window.__levelAtFirstRender = document.documentElement.getAttribute("data-motion");
          watch.disconnect();
        }
      });
      watch.observe(document, { childList: true, subtree: true });
    });
    await page.goto(new URL(path, vite.origin).href, { timeout: COLD_START_MS });
    await page.waitForFunction(() => window.__levelAtFirstRender !== undefined, null, { timeout: COLD_START_MS });
    assert.equal(await page.evaluate(() => window.__levelAtFirstRender), "off", `${path}: the level on the root at the first render`);
    passed(`${path}: the stored level stands on the root before the first render`);
    await page.close();
  }
} finally {
  await browser?.close();
  await blurring?.close();
  await vite.close();
}
