// The frame cost of the glass in the debug copy (SPEC_GLASS_ROW.md, СР19).
// Only the debug build loads this module
// (`import.meta.env.DEV` in the page's entry), and it starts only when the
// dev server running under `cargo tauri dev` answers its greeting
// (scripts/frame-cost-dev-server.mjs): a page under the browser checks' own
// Vite never measures.
//
// While the person uses the app, each action the glass could slow is one
// record: the element's window opening and closing, going to the full page
// and back, a menu opening, the feed, the open element, the element in its
// window and the sidebar's list scrolling. A record holds the page's
// rendering steps over the action (`requestAnimationFrame`) and the look it
// ran in; the dev server adds the GPU time the window server, the app and
// WebKit's GPU processes spent over the same span, and writes the line to
// the dev server's output.
//
// What the steps see and what they do not (SPEC_GLASS_ROW.md, СР19): WebKit
// paces the page by the app's display link and holds the next step only
// while the app has not taken the last commit; the blur itself is drawn
// after that, by Core Animation, which the page does not wait for. So the
// steps show the page's own work and the app's main thread, and the GPU
// time shows the blur.
//
// Nothing here changes what the page shows or does: it reads attributes and
// inline styles, listens passively and asks for frames only while an action
// is measured.

/** An action measured. */
export type FrameCostAction =
  | "element-window-open"
  | "element-window-close"
  | "element-window-to-full"
  | "element-full-to-window"
  /** A menu opening in the menu window, recorded by that window's page. */
  | "menu-open"
  /** A menu opening on the tab's page: the `Web` mode, or the menu window
   *  refusing it (SPEC_MENU_WINDOW.md, МО67). */
  | "menu-open-page"
  | "feed-scroll"
  | "element-scroll"
  | "element-window-scroll"
  | "sidebar-scroll";

/** The page's look: the glass drawn, or the solid row. */
export type FrameCostLook = "glass" | "solid";

/** Which page measures. */
export type FrameCostPage = "tab" | "menu-window";

export interface FrameStats {
  /** Rendering steps measured: intervals between frames. */
  frames: number;
  meanMs: number;
  maxMs: number;
  /** Steps longer than one and a half of the page's own step. */
  longFrames: number;
  /** The page's own step: the shortest tenth of the intervals, of those at
   *  least half the median. After a held frame WebKit runs the next steps
   *  early, 3 to 10 ms apart; those are no step of the page's, and in a short
   *  record two of them made a step of 5 ms, so that every ordinary step
   *  counted long (the menu's opening, 14.12.2026: 17 of 19). */
  nominalMs: number;
}

export interface FrameCostRecord extends FrameStats {
  page: FrameCostPage;
  action: FrameCostAction;
  look: FrameCostLook;
  motion: string;
  theme: string;
  /** The page's size in CSS px and the screen's scale. */
  width: number;
  height: number;
  scale: number;
  durationMs: number;
}

/** What the page shows, read in a frame: enough to tell an action and
 *  whether it still moves. */
export interface PageState {
  /** The element's window: none, at its place or on its way to the full
   *  page. */
  peek: "none" | "window" | "full";
  /** An element open on the full page, outside the window. */
  fullPage: boolean;
  /** Menu surfaces on the page. */
  menus: number;
  /** The inline styles the window's motion writes every frame, and the
   *  animations and glass states of the menus: changes while anything moves. */
  motion: string;
  /** A menu's animation or transition runs: the page still moves, though
   *  nothing it reads changes. */
  animating: boolean;
}

const EVENT = "mine:frame-cost";
/** A gesture that changed nothing within this time is not an action. */
const NOTHING_WITHIN_MS = 700;
/** An action ends once nothing changed for this long. */
const SETTLE_MS = 120;
/** A scroll ends once no scroll event came for this long. */
const SCROLL_SETTLE_MS = 160;
/** No record runs longer. */
const LONGEST_MS = 4000;
/** The page's state is read every this many frames. */
const STATE_EVERY = 3;

/** Records this long or longer teach the page its own step: in them the
 *  ordinary steps outnumber the held ones. */
export const STEP_TEACHER_FRAMES = 20;
/** How many of the last such records the page's step is taken from. */
const STEP_TEACHERS_KEPT = 25;

/**
 * The steps of `gaps`, intervals between frames in ms. `pageStepMs` is the
 * page's own step learned from its earlier records: in a record where most
 * steps are held, half the median is itself a held step, and the record's
 * own estimate would count none of them long.
 */
export function frameStats(gaps: readonly number[], pageStepMs: number | null = null): FrameStats {
  if (gaps.length === 0) return { frames: 0, meanMs: 0, maxMs: 0, longFrames: 0, nominalMs: 0 };
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
  const steady = sorted.filter((gap) => gap >= median / 2);
  const ownMs = steady[Math.floor((steady.length - 1) * 0.1)] ?? 0;
  const nominalMs = pageStepMs !== null && pageStepMs > 0 ? Math.min(ownMs, pageStepMs) : ownMs;
  const maxMs = sorted[sorted.length - 1] ?? 0;
  const sum = gaps.reduce((total, gap) => total + gap, 0);
  return {
    frames: gaps.length,
    meanMs: round(sum / gaps.length),
    maxMs: round(maxMs),
    longFrames: gaps.filter((gap) => gap > nominalMs * 1.5).length,
    nominalMs: round(nominalMs),
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The action a gesture made, from what the page showed before it to the
 *  first change after it; null when the change is none of the measured. */
export function gestureAction(before: PageState, after: PageState): FrameCostAction | null {
  if (before.peek !== after.peek) {
    // From the full page the window comes back over the element that stood
    // there (SPEC_ELEMENT_PEEK.md, О17).
    if (before.peek === "none" && before.fullPage && after.peek !== "none") return "element-full-to-window";
    if (before.peek === "none" && after.peek === "window") return "element-window-open";
    if (before.peek === "window" && after.peek === "none") return "element-window-close";
    if (before.peek === "window" && after.peek === "full") return "element-window-to-full";
    if (before.peek === "full" && after.peek === "window") return "element-full-to-window";
    return null;
  }
  // The tab's page sees only the menus drawn on it; a menu in the menu
  // window is that window's page's record.
  if (after.menus > before.menus) return "menu-open-page";
  return null;
}

/** The scroll an area makes, by the area. */
export function scrollAction(target: Element): FrameCostAction | null {
  if (target.closest("[data-grid-scroll]")) return "feed-scroll";
  if (target.closest("[data-sidebar-scroll]")) return "sidebar-scroll";
  if (target.closest("[data-detail-scroll]")) {
    // The full view is the element's window standing as the full page
    // (ElementPeek.tsx, `data-element-full-page`): its scroll is the open
    // element's, though it runs inside the window's surface.
    if (target.closest("[data-element-full-page]")) return "element-scroll";
    return target.closest("[data-element-peek-surface]") ? "element-window-scroll" : "element-scroll";
  }
  return null;
}

/** The look the page draws: the glass, unless the system's Reduce
 *  transparency or Increase contrast keeps it solid (glassRow.css, СР11). */
export function pageLook(doc: Document): FrameCostLook {
  const root = doc.documentElement;
  if (root.getAttribute("data-top-row-material") !== "glass") return "solid";
  if (root.hasAttribute("data-reduce-transparency")) return "solid";
  const view = doc.defaultView;
  if (view && typeof view.matchMedia === "function"
    && view.matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)").matches) return "solid";
  return "glass";
}

export function readPageState(doc: Document): PageState {
  const peekRoot = doc.querySelector("[data-element-peek-stance]");
  const stance = peekRoot?.getAttribute("data-element-peek-stance");
  const peek = stance === "window" || stance === "full" ? stance : "none";
  const fullPage = [...doc.querySelectorAll("[data-detail-scroll]")].some((node) => !node.closest("[data-element-peek-stance]"));
  const menus = doc.querySelectorAll("[data-floating-menu]");
  const parts: string[] = [];
  if (peekRoot) {
    for (const selector of ["[data-element-peek-scrim]", "[data-element-peek-window]", "[data-element-peek-surface]", "[data-element-peek-content]"]) {
      const node = peekRoot.querySelector<HTMLElement>(selector);
      if (node) parts.push(node.style.transform, node.style.opacity, node.className.length.toString());
    }
  }
  let animating = false;
  for (const menu of menus) {
    const animations = typeof menu.getAnimations === "function" ? menu.getAnimations() : [];
    if (animations.some((animation) => animation.playState === "running")) animating = true;
    parts.push(String(animations.length), menu.getAttribute("data-menu-glass") ?? "", menu.getAttribute("data-state") ?? "");
  }
  return { peek, fullPage, menus: menus.length, motion: parts.join("|"), animating };
}

function sameState(a: PageState, b: PageState): boolean {
  return a.peek === b.peek && a.fullPage === b.fullPage && a.menus === b.menus && a.motion === b.motion;
}

export interface Hot {
  send: (event: string, data?: unknown) => void;
  on: (event: string, listener: (data: unknown) => void) => void;
}

/** How a scripted action ends (frameCostRun.ts). */
export interface MeasureOptions {
  /** The action changes what the page shows: it ends once that change is
   *  quiet. Without it the action ends when `run` resolves: a scroll the
   *  run drives itself. */
  expectChange: boolean;
}

/** What the probe gives the run in the debug copy (frameCostRun.ts). */
export interface FrameCostController {
  /** Measures `run` as `action`: the record, or null when an action that
   *  should change the page changed nothing in time. */
  measure: (action: FrameCostAction, run: () => unknown, options: MeasureOptions) => Promise<FrameCostRecord | null>;
  /** Holds the probe's own reading of the person's input while the run
   *  acts: its presses and scrolls are measured by `measure` alone. */
  setAutoPaused: (paused: boolean) => void;
  send: (event: string, data: unknown) => void;
}

interface Session {
  id: string;
  /** A person's press or key, a person's scroll, or an action of the run. */
  kind: "gesture" | "scroll" | "scripted";
  action: FrameCostAction | null;
  before: PageState;
  last: PageState;
  startedAt: number;
  lastChangeAt: number;
  lastFrameAt: number;
  frameIndex: number;
  gaps: number[];
  look: FrameCostLook;
  raf: number;
  /** Scripted: the page changed since the start. */
  changed: boolean;
  /** Scripted: the run's part is done, at this time; null while it runs. */
  doneAt: number | null;
  expectChange: boolean;
  settle: ((record: FrameCostRecord | null) => void) | null;
}

export const RUN_MARK_KEY = "mine.frameCostRun";

/** What answers the run's events on the tab page (frameCostRun.ts). */
export interface RunHandlers {
  ask: (controller: FrameCostController, data: unknown) => void;
  go: (controller: FrameCostController, data: unknown) => void;
  abort: () => void;
  recover: (controller: FrameCostController) => void;
}

/** The run's code, loaded only when a run is asked for or was cut short. */
const loadedRun: RunHandlers = {
  ask: (controller, data) => void import("./frameCostRun").then((run) => run.answerRunAsk(controller, data)),
  go: (controller, data) => void import("./frameCostRun").then((run) => run.runScenario(controller, data)),
  abort: () => void import("./frameCostRun").then((run) => run.abortRun()),
  recover: (controller) => void import("./frameCostRun").then((run) => run.recoverInterruptedRun(controller)),
};

/**
 * Starts the probe on this page once the dev server says it measures.
 * Returns the function that stops it.
 */
export function installFrameCostProbe(
  page: FrameCostPage,
  hot: Hot | undefined = import.meta.hot,
  runHandlers: RunHandlers = loadedRun,
): () => void {
  if (!hot) return () => {};
  const doc = document;
  const view = window;
  let session: Session | null = null;
  let counter = 0;
  let stopped = false;
  let started = false;
  let autoPaused = false;
  /** The page's own step: the median of its longer records' own steps
   *  (`frameStats`), the last ones kept. */
  let pageStepMs: number | null = null;
  const taught: number[] = [];
  const removers: Array<() => void> = [];

  const finish = (current: Session, now: number, failed = false) => {
    view.cancelAnimationFrame(current.raf);
    session = null;
    if (failed || !current.action || current.gaps.length < 2) {
      hot.send(`${EVENT}:drop`, { id: current.id });
      current.settle?.(null);
      return;
    }
    const root = doc.documentElement;
    const record: FrameCostRecord = {
      page,
      action: current.action,
      look: current.look,
      motion: root.getAttribute("data-motion") ?? "",
      theme: root.getAttribute("data-theme") ?? "system",
      width: view.innerWidth,
      height: view.innerHeight,
      scale: view.devicePixelRatio,
      durationMs: Math.round(now - current.startedAt),
      ...frameStats(current.gaps, pageStepMs),
    };
    if (current.gaps.length >= STEP_TEACHER_FRAMES && record.nominalMs > 0) {
      taught.push(record.nominalMs);
      if (taught.length > STEP_TEACHERS_KEPT) taught.shift();
      const sorted = [...taught].sort((a, b) => a - b);
      pageStepMs = sorted[Math.floor((sorted.length - 1) / 2)] ?? null;
    }
    hot.send(`${EVENT}:end`, { id: current.id, record });
    current.settle?.(record);
  };

  const tick = (now: number) => {
    const current = session;
    if (!current) return;
    if (current.lastFrameAt > 0) current.gaps.push(now - current.lastFrameAt);
    current.lastFrameAt = now;
    current.frameIndex += 1;
    const reads = current.kind === "gesture" || (current.kind === "scripted" && current.expectChange);
    if (reads && current.frameIndex % STATE_EVERY === 0) {
      const state = readPageState(doc);
      if (!sameState(state, current.last) || state.animating) {
        current.lastChangeAt = now;
        if (!current.action) current.action = gestureAction(current.before, state);
        current.last = state;
      }
      if (!sameState(state, current.before)) current.changed = true;
    }
    const quietFor = now - current.lastChangeAt;
    let over = now - current.startedAt > LONGEST_MS;
    let failed = over && current.kind === "scripted";
    if (current.kind === "scroll") over ||= quietFor > SCROLL_SETTLE_MS;
    if (current.kind === "gesture") {
      over ||= current.action ? quietFor > SETTLE_MS : now - current.startedAt > NOTHING_WITHIN_MS;
    }
    if (current.kind === "scripted" && current.doneAt !== null) {
      if (!current.expectChange) over = true;
      else if (current.changed && quietFor > SETTLE_MS) over = true;
      else if (!current.changed && now - current.doneAt > NOTHING_WITHIN_MS) {
        over = true;
        failed = true;
      }
    }
    if (over) {
      finish(current, now, failed);
      return;
    }
    current.raf = view.requestAnimationFrame(tick);
  };

  const begin = (kind: Session["kind"], action: FrameCostAction | null, expectChange = true): Session => {
    const now = view.performance.now();
    if (session) finish(session, now);
    counter += 1;
    const state = readPageState(doc);
    const current: Session = {
      id: `${page}-${Date.now().toString(36)}-${counter}`,
      kind,
      action,
      before: state,
      last: state,
      startedAt: now,
      lastChangeAt: now,
      lastFrameAt: 0,
      frameIndex: 0,
      gaps: [],
      look: pageLook(doc),
      raf: 0,
      changed: false,
      doneAt: null,
      expectChange,
      settle: null,
    };
    session = current;
    hot.send(`${EVENT}:begin`, { id: current.id });
    current.raf = view.requestAnimationFrame(tick);
    return current;
  };

  const controller: FrameCostController = {
    measure: (action, run, { expectChange }) => new Promise((resolve, reject) => {
      const current = begin("scripted", action, expectChange);
      current.settle = resolve;
      // The action runs in this task, as a person's press does in its own:
      // the frame the measurement starts on comes before its first change.
      Promise.resolve()
        .then(run)
        .then(() => {
          current.doneAt = view.performance.now();
        }, (error: unknown) => {
          if (session === current) {
            view.cancelAnimationFrame(current.raf);
            session = null;
            hot.send(`${EVENT}:drop`, { id: current.id });
          }
          reject(error instanceof Error ? error : new Error(String(error)));
        });
    }),
    setAutoPaused: (paused) => {
      autoPaused = paused;
      // A person's action measured when the run starts is not the run's.
      const current = session;
      if (paused && current && current.kind !== "scripted") {
        view.cancelAnimationFrame(current.raf);
        session = null;
        hot.send(`${EVENT}:drop`, { id: current.id });
      }
    },
    send: (event, data) => hot.send(event, data),
  };

  const onGesture = (event: Event) => {
    if (autoPaused) return;
    if (event instanceof KeyboardEvent) {
      const target = event.target;
      const typing = target instanceof HTMLElement
        && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      if (typing && event.key !== "Escape" && !event.metaKey) return;
      if (event.repeat) return;
    }
    if (session?.kind === "gesture" && !session.action) {
      // A second press before the first changed anything: one gesture.
      return;
    }
    begin("gesture", null);
  };

  const onScroll = (event: Event) => {
    if (autoPaused) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const current = session;
    if (current) {
      if (current.kind === "scroll") current.lastChangeAt = view.performance.now();
      return;
    }
    const action = scrollAction(target);
    if (action) begin("scroll", action);
  };

  const start = () => {
    if (started || stopped) return;
    started = true;
    if (page === "tab") {
      doc.addEventListener("pointerdown", onGesture, { capture: true, passive: true });
      doc.addEventListener("keydown", onGesture, { capture: true, passive: true });
      doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
      removers.push(() => {
        doc.removeEventListener("pointerdown", onGesture, { capture: true });
        doc.removeEventListener("keydown", onGesture, { capture: true });
        doc.removeEventListener("scroll", onScroll, { capture: true });
      });
      // The run the terminal asks for (scripts/frame-cost-run.mjs); a run a
      // reload cut short gives the look back on the next load.
      hot.on(`${EVENT}:run-ask`, (data) => runHandlers.ask(controller, data));
      hot.on(`${EVENT}:run-go`, (data) => runHandlers.go(controller, data));
      hot.on(`${EVENT}:run-abort`, () => runHandlers.abort());
      if (readRunMark() !== null) runHandlers.recover(controller);
    } else {
      // The menu window: the press that opens a menu is on another page, so
      // a surface coming is the start. The page holds only the menus.
      let menus = doc.querySelectorAll("[data-floating-menu]").length;
      const observer = new MutationObserver(() => {
        const now = doc.querySelectorAll("[data-floating-menu]").length;
        if (now > menus && !session) begin("gesture", "menu-open");
        menus = now;
      });
      observer.observe(doc.body, { childList: true, subtree: true });
      removers.push(() => observer.disconnect());
    }
  };

  hot.on(`${EVENT}:on`, start);
  hot.send(`${EVENT}:hello`, { page });

  return () => {
    stopped = true;
    if (session) view.cancelAnimationFrame(session.raf);
    session = null;
    for (const remove of removers.splice(0)) remove();
  };
}

/** The mark a run leaves while it holds the page (frameCostRun.ts). */
export function readRunMark(): string | null {
  try {
    return window.sessionStorage.getItem(RUN_MARK_KEY);
  } catch {
    return null;
  }
}
