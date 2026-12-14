// The run of the frame cost in the debug copy (SPEC_GLASS_ROW.md, СР19):
// the copy goes through the actions the glass could slow by itself, in the
// glass and in the solid look, at the command `bun run frame-cost:run`
// (scripts/frame-cost-run.mjs). Only the debug build loads it: the probe
// imports it when the dev server asks (frameCostProbe.ts).
//
// It acts through the app's own paths alone: the press a person's button
// makes is dispatched to the very element, so the app's own handlers answer
// it, and the scrollable areas are scrolled frame by frame. No system input,
// no window of its own. It changes no data: it opens, scrolls and closes, and
// opens a menu without choosing in it. The look is switched by the app's own
// setting and given back, with the windows, the menus and the scroll
// positions, whether the run ends or fails at any step.

import { invoke } from "@tauri-apps/api/core";
import { getName } from "@tauri-apps/api/app";
import { appLogDir } from "@tauri-apps/api/path";
import { pageLook, readPageState, type FrameCostAction, type FrameCostController, type FrameCostLook, RUN_MARK_KEY } from "./frameCostProbe";
import { menuMode } from "@/lib/menuMode";
import { getElementView } from "@/lib/elementView";
import { REDUCE_TRANSPARENCY_ATTRIBUTE } from "@/lib/reduceTransparency";
import {
  applyTopRowMaterial,
  chooseTopRowMaterial,
  getStoredTopRowMaterial,
  parseTopRowMaterial,
  topRowGlassSupported,
  type TopRowMaterial,
} from "@/lib/topRowMaterial";

const EVENT = "mine:frame-cost";

/** The looks in the order the run takes them. Each look stands once at the
 *  ends and once in the middle, so both have the same mean place in time: a
 *  drift that grows or falls evenly over the run (the copy warming up, the
 *  machine's load) adds the same to both and does not decide the
 *  comparison. */
export const LOOK_ORDER: readonly FrameCostLook[] = ["glass", "solid", "solid", "glass"];

/** Rounds of the actions in each look's turn: two turns of three give each
 *  action six records in a look, over FEWEST (frame-cost-report.mjs). */
export const ROUNDS_PER_TURN = 3;

/** The pause between two actions, as a person's. */
export const PAUSE_MS = 500;

/** After the look changes, before the first action: the new look's layers
 *  are made and drawn once, which no action should carry. */
const LOOK_SETTLE_MS = 1000;

/** How far an area scrolls in one action, and how long each way takes. */
const SCROLL_PX = 600;
const SCROLL_WAY_MS = 400;
/** An area that scrolls less than this cannot show its scrolling. */
const SCROLL_LEAST_PX = 200;
/** An element whose open view scrolls less than this is not used. */
const ELEMENT_SCROLL_LEAST_PX = 300;
/** Elements of the feed tried before the run says none suits. */
const CANDIDATES = 8;
/** How long a state the run waits for may take. */
const WAIT_MS = 4000;
/** How long an opened element's text may take to lay out. */
const CONTENT_WAIT_MS = 5000;

export interface RunMeta {
  /** The debug copy's log (tauri-plugin-log, «LogDir»): the dev server
   *  reads the menu window's step times from it. */
  logFile: string | null;
  theme: string;
  motion: string;
  width: number;
  height: number;
  scale: number;
  menus: string;
  elementView: string;
}

export interface Exclusion {
  action: FrameCostAction;
  reason: string;
}

class RunStopped extends Error {}

interface Running {
  runId: string;
  aborted: boolean;
}

let running: Running | null = null;

interface RunMark {
  runId: string;
  material: TopRowMaterial;
  /** The run took the app's activity and owes it back. */
  focus?: boolean;
}

function writeMark(mark: RunMark | null): void {
  try {
    if (mark) window.sessionStorage.setItem(RUN_MARK_KEY, JSON.stringify(mark));
    else window.sessionStorage.removeItem(RUN_MARK_KEY);
  } catch {
    // Without the session storage a reload cut short gives nothing back; the
    // run's own end still does.
  }
}

function readMark(): RunMark | null {
  try {
    const raw = window.sessionStorage.getItem(RUN_MARK_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const runId = "runId" in value && typeof value.runId === "string" ? value.runId : "";
    const material = "material" in value && typeof value.material === "string" ? parseTopRowMaterial(value.material) : "solid";
    const focus = "focus" in value && value.focus === true;
    return { runId, material, focus };
  } catch {
    return null;
  }
}

function runIdOf(data: unknown): string | null {
  return typeof data === "object" && data !== null && "runId" in data && typeof data.runId === "string" ? data.runId : null;
}

// ── What the page shows ─────────────────────────────────────────────────────

const PEEK = "[data-element-peek-stance]";
const FULL_ROW = "[data-secondary-detail-top-menu]";

function gridScroll(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-grid-scroll]");
}

function sidebarScroll(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-sidebar-scroll]");
}

function detailScroll(where: "window" | "full"): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>("[data-detail-scroll]")];
  return all.find((node) => (where === "window") === (node.closest(PEEK) !== null)) ?? null;
}

function menuTrigger(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`${FULL_ROW} button[aria-label="Element actions"]`);
}

/** The room an area has to scroll. */
function room(node: HTMLElement): number {
  return node.scrollHeight - node.clientHeight;
}

/** The element is on screen and nothing lies over its middle: what a person
 *  could press. */
function pressable(node: Element): boolean {
  const box = node.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return false;
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
  const top = document.elementFromPoint(x, y);
  return top !== null && (top === node || node.contains(top));
}

/** What the app shows besides the feed: an element open or a menu. */
function somethingOpen(): boolean {
  const state = readPageState(document);
  const trigger = document.querySelector('button[aria-label="Element actions"][data-state="open"]');
  return state.peek !== "none" || state.fullPage || state.menus > 0 || trigger !== null;
}

/** Why the run cannot measure honestly now; empty when it can. */
export function refusals(doc: Document = document): string[] {
  const reasons: string[] = [];
  const root = doc.documentElement;
  if (doc.visibilityState !== "visible") reasons.push("окно отладочной копии не на экране: свёрнуто, закрыто другими окнами или на другом рабочем столе");
  const media = (query: string) => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  if (root.hasAttribute(REDUCE_TRANSPARENCY_ATTRIBUTE) || media("(prefers-reduced-transparency: reduce)")) {
    reasons.push("в системе включено «Уменьшить прозрачность»: стекло не рисуется");
  }
  if (media("(prefers-contrast: more)")) reasons.push("в системе включено «Увеличить контраст»: стекло не рисуется");
  if (!topRowGlassSupported()) reasons.push("WebKit этой копии не рисует размытие");
  if (!gridScroll()) reasons.push("лента не показана: замер начинается с ленты");
  else if (somethingOpen()) reasons.push("открыт элемент или меню: замер начинается с ленты, где ничего не открыто");
  else if (!doc.querySelector("[data-feed-grid-item-slug] [data-element-slug]")) reasons.push("в ленте нет элементов");
  return reasons;
}

/** Where the debug copy writes its log: its log folder and its name. */
async function logFile(): Promise<string | null> {
  try {
    const [folder, name] = await Promise.all([appLogDir(), getName()]);
    return typeof folder === "string" && typeof name === "string" && folder && name ? `${folder.replace(/\/$/, "")}/${name}.log` : null;
  } catch {
    return null;
  }
}

function meta(log: string | null = null): RunMeta {
  const root = document.documentElement;
  return {
    logFile: log,
    theme: root.getAttribute("data-theme") ?? "system",
    motion: root.getAttribute("data-motion") ?? "",
    width: window.innerWidth,
    height: window.innerHeight,
    scale: window.devicePixelRatio,
    menus: menuMode(),
    elementView: getElementView(),
  };
}

// ── Acting ──────────────────────────────────────────────────────────────────

function checkRunning(): void {
  if (running?.aborted) throw new RunStopped("прогон прерван из терминала");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms)).then(checkRunning);
}

function frame(): Promise<number> {
  return new Promise((resolve) => window.requestAnimationFrame(resolve));
}

async function waitFor(what: string, ready: () => boolean, ms = WAIT_MS): Promise<void> {
  const until = performance.now() + ms;
  while (!ready()) {
    checkRunning();
    if (performance.now() > until) throw new Error(`не дождался: ${what}`);
    await frame();
  }
}

/**
 * A person's press of `target` with the main button: the pointer's and the
 * mouse's events in the order WebKit sends them, at the target's middle, to
 * the target itself, so the app's handlers answer it as they answer a hand.
 * The mouse's own events are left out when the pointer's press is taken, as
 * WebKit does.
 */
export function press(target: HTMLElement): void {
  const box = target.getBoundingClientRect();
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    screenX: window.screenX + box.left + box.width / 2,
    screenY: window.screenY + box.top + box.height / 2,
    button: 0,
  };
  const pointer = { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1 };
  const mouseFollows = target.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1, pressure: 0.5 }));
  if (mouseFollows) target.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1, detail: 1 }));
  target.dispatchEvent(new PointerEvent("pointerup", { ...pointer, buttons: 0, pressure: 0 }));
  if (mouseFollows) target.dispatchEvent(new MouseEvent("mouseup", { ...at, buttons: 0, detail: 1 }));
  target.dispatchEvent(new MouseEvent("click", { ...at, buttons: 0, detail: 1 }));
}

function pressVisible(what: string, target: HTMLElement | null): void {
  if (!target) throw new Error(`нет на странице: ${what}`);
  if (!pressable(target)) throw new Error(`закрыто другим или вне окна: ${what}`);
  press(target);
}

/** Scrolls `node` by `by` and back, frame by frame, with the ease of a
 *  hand's scroll that starts and stops. */
async function scrollThereAndBack(node: HTMLElement, by: number): Promise<void> {
  const from = node.scrollTop;
  const way = async (start: number, end: number) => {
    const began = await frame();
    for (;;) {
      const now = await frame();
      const t = Math.min(1, (now - began) / SCROLL_WAY_MS);
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      node.scrollTo({ top: start + (end - start) * eased, behavior: "instant" });
      if (t >= 1) break;
    }
  };
  await way(from, from + by);
  await way(from + by, from);
  await frame();
}

/** The scroll of an area there and back, measured, or why it cannot be. */
async function measureScroll(
  controller: FrameCostController,
  action: FrameCostAction,
  node: HTMLElement | null,
  missing: string,
  exclude: (action: FrameCostAction, reason: string) => void,
): Promise<void> {
  if (!node || node.getClientRects().length === 0) {
    exclude(action, missing);
    return;
  }
  const free = room(node);
  if (free < SCROLL_LEAST_PX) {
    exclude(action, `прокручивать нечего: запас ${Math.round(free)} пикс., нужно от ${SCROLL_LEAST_PX}`);
    return;
  }
  const down = node.scrollHeight - node.clientHeight - node.scrollTop;
  const by = down >= SCROLL_LEAST_PX ? Math.min(SCROLL_PX, down) : -Math.min(SCROLL_PX, node.scrollTop);
  const record = await controller.measure(action, () => scrollThereAndBack(node, by), { expectChange: false });
  if (!record) throw new Error(`замер не записан: ${action}`);
  await sleep(PAUSE_MS);
}

/** Measures an action that changes the page; fails when nothing changed. */
async function measureChange(controller: FrameCostController, action: FrameCostAction, run: () => void): Promise<void> {
  const record = await controller.measure(action, run, { expectChange: true });
  if (!record) throw new Error(`действие ничего не изменило: ${action}`);
  await sleep(PAUSE_MS);
}

function tileOf(slug: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-feed-grid-item-slug="${CSS.escape(slug)}"] [data-element-slug]`);
}

const isWindow = () => readPageState(document).peek === "window" && detailScroll("window") !== null;
const isFull = () => {
  const state = readPageState(document);
  return state.peek === "none" && state.fullPage;
};
const isFeed = () => {
  const state = readPageState(document);
  return state.peek === "none" && !state.fullPage;
};

/** Closes what is open back to the feed, unmeasured. */
async function closeToFeed(): Promise<void> {
  const trigger = document.querySelector<HTMLElement>('button[aria-label="Element actions"][data-state="open"]');
  if (trigger) {
    press(trigger);
    await waitFor("меню закрылось", () => trigger.getAttribute("data-state") !== "open", 1500).catch(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
      await waitFor("меню закрылось", () => trigger.getAttribute("data-state") !== "open", 1500);
    });
  }
  if (readPageState(document).peek !== "none") {
    await waitFor("окно элемента встало", () => readPageState(document).peek !== "full", WAIT_MS).catch(() => undefined);
    const close = document.querySelector<HTMLElement>(`${PEEK} button[aria-label="Close"]`);
    if (close) press(close);
    await waitFor("окно элемента закрылось", () => readPageState(document).peek === "none");
  }
  if (readPageState(document).fullPage) {
    const close = document.querySelector<HTMLElement>(`${FULL_ROW} button[aria-label="Close"]`);
    if (close) press(close);
    await waitFor("элемент закрылся", isFeed);
  }
}

/** The first element on screen whose open view scrolls enough. Opened and
 *  closed unmeasured, before any look changes. */
async function pickElement(): Promise<string> {
  const tiles = [...document.querySelectorAll<HTMLElement>("[data-feed-grid-item-slug]")]
    .filter((item) => {
      const frameNode = item.querySelector("[data-element-slug]");
      return frameNode !== null && pressable(frameNode);
    })
    .slice(0, CANDIDATES);
  for (const item of tiles) {
    const slug = item.getAttribute("data-feed-grid-item-slug") ?? "";
    pressVisible("элемент в ленте", tileOf(slug));
    await waitFor("элемент открылся", () => isWindow() || isFull());
    // The element's text comes after its view: the editor loads and lays
    // it out.
    const enough = await waitFor("текст элемента", () => {
      const node = detailScroll(isWindow() ? "window" : "full");
      return node !== null && room(node) >= ELEMENT_SCROLL_LEAST_PX;
    }, CONTENT_WAIT_MS).then(() => true, (error: unknown) => {
      if (error instanceof RunStopped) throw error;
      return false;
    });
    await closeToFeed();
    await sleep(PAUSE_MS);
    if (enough) return slug;
  }
  throw new Error(`в ленте нет подходящего элемента: ни у одного из ${tiles.length} видимых открытый вид не прокручивается на ${ELEMENT_SCROLL_LEAST_PX} пикс.`);
}

/** Switches the look by the app's own setting and waits until the page
 *  draws it. */
async function showLook(look: FrameCostLook): Promise<void> {
  chooseTopRowMaterial(look);
  applyTopRowMaterial(look);
  await waitFor(`вид «${look === "glass" ? "стекло" : "сплошной"}»`, () => pageLook(document) === look);
}

/** One round of the actions over the element `slug`, from the feed back to
 *  the feed. */
async function round(
  controller: FrameCostController,
  slug: string,
  exclude: (action: FrameCostAction, reason: string) => void,
): Promise<void> {
  await measureScroll(controller, "feed-scroll", gridScroll(), "лента не показана", exclude);
  await measureScroll(controller, "sidebar-scroll", sidebarScroll(), "боковая панель скрыта", exclude);

  const tile = tileOf(slug);
  if (getElementView() === "peek") {
    await measureChange(controller, "element-window-open", () => pressVisible("элемент в ленте", tile));
    if (!isWindow()) {
      exclude("element-window-open", "окно элемента не помещается в окне копии: элемент открылся полной страницей");
    }
  } else {
    exclude("element-window-open", "в настройках вид элемента «Полная страница»: из ленты элемент открывается полной страницей, окно открывается только из неё");
    pressVisible("элемент в ленте", tile);
    await waitFor("элемент открылся", () => isWindow() || isFull());
    await sleep(PAUSE_MS);
  }

  if (isFull()) {
    const collapse = document.querySelector<HTMLElement>("[data-secondary-detail-collapse]");
    if (!collapse) {
      // The window does not fit: the full page alone.
      for (const action of ["element-window-open", "element-window-close", "element-window-to-full", "element-full-to-window", "element-window-scroll"] as const) {
        exclude(action, "окно элемента не помещается в окне копии: путь к окну не предлагается");
      }
      await measureScroll(controller, "element-scroll", detailScroll("full"), "у элемента нет прокрутки", exclude);
      await menuOpenAndClose(controller, exclude);
      await closeToFeed();
      await sleep(PAUSE_MS);
      return;
    }
    await measureChange(controller, "element-full-to-window", () => pressVisible("кнопка «окном»", collapse));
    await waitFor("окно элемента", isWindow);
  }

  await measureScroll(controller, "element-window-scroll", detailScroll("window"), "у элемента нет прокрутки", exclude);
  await measureChange(controller, "element-window-to-full", () => {
    pressVisible("кнопка «полной страницей»", document.querySelector<HTMLElement>(`${PEEK} [data-element-peek-expand]`));
  });
  await waitFor("полная страница", isFull);
  await measureScroll(controller, "element-scroll", detailScroll("full"), "у элемента нет прокрутки", exclude);
  await menuOpenAndClose(controller, exclude);
  await measureChange(controller, "element-full-to-window", () => {
    pressVisible("кнопка «окном»", document.querySelector<HTMLElement>("[data-secondary-detail-collapse]"));
  });
  await waitFor("окно элемента", isWindow);
  await measureChange(controller, "element-window-close", () => {
    pressVisible("кнопка закрытия окна", document.querySelector<HTMLElement>(`${PEEK} button[aria-label="Close"]`));
  });
  await waitFor("лента", isFeed);
}

/** The element's menu from the full page's row: opened by the press a
 *  person makes, closed by a second press. In the menu window the opening
 *  is measured by that window's own page; on the page, here. */
async function menuOpenAndClose(
  controller: FrameCostController,
  exclude: (action: FrameCostAction, reason: string) => void,
): Promise<void> {
  const trigger = menuTrigger();
  if (!trigger) {
    exclude("menu-open", "у открытого элемента нет кнопки меню");
    exclude("menu-open-page", "у открытого элемента нет кнопки меню");
    return;
  }
  // The press a person makes on the button: the button's own handler asks
  // the backend for the menu window, or opens the menu on the page. On the
  // page the opening shows here and is measured here; in the menu window
  // this page sees nothing change and the window's own page records it
  // (frameCostProbe.ts, «menu-window»).
  const onPage = await controller.measure("menu-open-page", () => pressVisible("кнопка меню элемента", trigger), { expectChange: true });
  if (menuMode() !== "window") {
    exclude("menu-open", "в настройках меню открываются на странице («Web»), окна меню нет");
  } else if (onPage !== null) {
    exclude("menu-open", await whyOnPage());
  }
  await waitFor("меню открылось", () => trigger.getAttribute("data-state") === "open");
  await sleep(PAUSE_MS);
  press(trigger);
  await waitFor("меню закрылось", () => trigger.getAttribute("data-state") !== "open");
  await sleep(PAUSE_MS);
}

// ── The app's activity ─────────────────────────────────────────────────────

/** The backend's answer about the app's activity
 *  (src-tauri/src/commands/frame_cost.rs). */
export interface FocusState {
  active: boolean;
  held: boolean;
  given_back: boolean;
}

/** How long the system may take to make the copy the active app. */
const ACTIVATION_MS = 2000;

async function focus(request: "take" | "state" | "give_back"): Promise<FocusState | null> {
  try {
    const answer = await invoke<unknown>("frame_cost_focus", { request });
    if (typeof answer !== "object" || answer === null || !("active" in answer) || typeof answer.active !== "boolean") return null;
    return {
      active: answer.active,
      held: "held" in answer && answer.held === true,
      given_back: "given_back" in answer && answer.given_back === true,
    };
  } catch {
    return null;
  }
}

/** Makes the copy the active app with its own window's focus, as a person's
 *  click on it does: the menu window takes menus only then (МО61). Why it
 *  did not, or null. */
async function takeFocus(): Promise<string | null> {
  const taken = await focus("take");
  if (!taken) return "копия не может стать активной: бэкенд копии не знает команды `frame_cost_focus` (собран до неё) или отказал";
  let state = taken;
  const until = performance.now() + ACTIVATION_MS;
  while (!state.active && performance.now() < until) {
    await sleep(100);
    state = (await focus("state")) ?? state;
  }
  return state.active ? null : `macOS не сделал копию активной за ${ACTIVATION_MS / 1000} с`;
}

/** Why the menu opened on the page though the menus are set to the menu
 *  window. */
async function whyOnPage(): Promise<string> {
  const state = await focus("state");
  if (state && !state.active) return "копия перестала быть активным приложением, и окно меню не принимает меню (МО61): меню открылось на странице";
  return "окно меню отказало, и меню открылось на странице (причина в журнале копии, строка `menu panel`)";
}

// ── The run ─────────────────────────────────────────────────────────────────

/** The answer to the dev server's question who can run: this page, when it
 *  is the one on screen and nothing keeps the measurement from being
 *  honest. */
export async function answerRunAsk(controller: FrameCostController, data: unknown): Promise<void> {
  const runId = runIdOf(data);
  if (!runId) return;
  const reasons = running ? ["прогон уже идёт"] : refusals();
  controller.send(`${EVENT}:run-answer`, { runId, ready: reasons.length === 0, reasons, meta: meta(await logFile()) });
}

export function abortRun(): void {
  if (running) running.aborted = true;
}

export async function runScenario(controller: FrameCostController, data: unknown): Promise<void> {
  const runId = runIdOf(data);
  if (!runId) return;
  const say = (line: string) => controller.send(`${EVENT}:run-progress`, { runId, line });
  if (running) {
    controller.send(`${EVENT}:run-done`, { runId, ok: false, refused: ["прогон уже идёт"], excluded: [], restored: [] });
    return;
  }
  const reasons = refusals();
  if (reasons.length > 0) {
    controller.send(`${EVENT}:run-done`, { runId, ok: false, refused: reasons, excluded: [], restored: [] });
    return;
  }
  const current: Running = { runId, aborted: false };
  running = current;
  const material = getStoredTopRowMaterial();
  const feedTop = gridScroll()?.scrollTop ?? 0;
  const sidebarTop = sidebarScroll()?.scrollTop ?? 0;
  writeMark({ runId, material, focus: true });
  controller.setAutoPaused(true);

  const excluded = new Map<string, Exclusion>();
  const exclude = (action: FrameCostAction, reason: string) => {
    const key = `${action}\n${reason}`;
    if (!excluded.has(key)) {
      excluded.set(key, { action, reason });
      say(`исключено ${action}: ${reason}`);
    }
  };
  let error: string | null = null;
  const startedAt = performance.now();
  try {
    // The copy is the active app for the run, as for a person using it.
    const notActive = await takeFocus();
    controller.send(`${EVENT}:run-start`, { runId, meta: meta(await logFile()), order: LOOK_ORDER, rounds: ROUNDS_PER_TURN });
    // The start line went out before the page took the activity: the
    // outcome is said here, by the page that knows it.
    say(notActive ?? "копия стала активным приложением");
    if (notActive !== null && menuMode() === "window") {
      exclude("menu-open", `${notActive}, а окно меню принимает меню только у активного приложения (МО61)`);
    }
    say("выбираю элемент: открываю и закрываю элементы ленты без замера");
    const slug = await pickElement();
    say(`элемент выбран`);
    for (const [turn, look] of LOOK_ORDER.entries()) {
      await showLook(look);
      await sleep(LOOK_SETTLE_MS);
      for (let n = 1; n <= ROUNDS_PER_TURN; n += 1) {
        say(`вид «${look === "glass" ? "стекло" : "сплошной"}», заход ${turn + 1} из ${LOOK_ORDER.length}, круг ${n} из ${ROUNDS_PER_TURN}`);
        await round(controller, slug, exclude);
      }
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  // Give everything back, whatever happened above.
  const problems: string[] = [];
  current.aborted = false;
  try {
    await closeToFeed();
  } catch (caught) {
    problems.push(`не закрылось: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
  try {
    chooseTopRowMaterial(material);
    applyTopRowMaterial(material);
    await waitFor("вид вернулся", () => getStoredTopRowMaterial() === material);
  } catch (caught) {
    problems.push(`вид не вернулся: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
  for (const [what, node, top] of [["лента", gridScroll(), feedTop], ["боковая панель", sidebarScroll(), sidebarTop]] as const) {
    if (!node) continue;
    node.scrollTo({ top, behavior: "instant" });
    await frame();
    if (Math.abs(node.scrollTop - top) > 1) problems.push(`${what}: прокрутка ${Math.round(node.scrollTop)} вместо ${Math.round(top)}`);
  }
  if (!isFeed()) problems.push("на экране не лента");
  const focusNote = describeFocusBack(await focus("give_back"));
  controller.setAutoPaused(false);
  writeMark(null);
  running = null;
  controller.send(`${EVENT}:run-done`, {
    runId,
    ok: error === null && problems.length === 0,
    error,
    refused: [],
    excluded: [...excluded.values()],
    restored: problems,
    material,
    focusNote,
    seconds: Math.round((performance.now() - startedAt) / 1000),
  });
}

/** What became of the app's activity after the run, for the person. */
export function describeFocusBack(back: FocusState | null): string {
  if (back === null) return "Бэкенд копии не ответил о фокусе: если копия стала активной, фокус остался у неё.";
  if (back.given_back) return "Фокус возвращён приложению, которое было активно до прогона.";
  if (!back.active) return "Фокус уже у другого приложения: копию сделали неактивной во время прогона.";
  return "Фокус остаётся у копии: до прогона активным было само приложение, или macOS не дал вернуть фокус.";
}

/** A reload cut a run short: give the look back. The open element and the
 *  scroll do not outlive the reload. */
export function recoverInterruptedRun(controller: FrameCostController): void {
  const mark = readMark();
  if (!mark) return;
  chooseTopRowMaterial(mark.material);
  applyTopRowMaterial(mark.material);
  if (mark.focus) void focus("give_back");
  writeMark(null);
  controller.send(`${EVENT}:run-progress`, { runId: mark.runId, line: `страница перезагрузилась посреди прогона: вид возвращён${mark.focus ? ", фокус возвращается приложению, которое было активно до прогона" : ""}` });
}
