// The probe of the frame cost in the debug copy (SPEC_GLASS_ROW.md, СР19):
// it names the action by what the page shows,
// counts the steps, marks the look, and does nothing until the dev server
// answers.
import {
  frameStats,
  gestureAction,
  installFrameCostProbe,
  pageLook,
  readPageState,
  scrollAction,
  type FrameCostController,
  type PageState,
} from "./frameCostProbe";

const state = (over: Partial<PageState>): PageState => ({ peek: "none", fullPage: false, menus: 0, motion: "", animating: false, ...over });

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-top-row-material");
  document.documentElement.removeAttribute("data-reduce-transparency");
  vi.restoreAllMocks();
});

it("counts the steps against the page's own step", () => {
  expect(frameStats([])).toEqual({ frames: 0, meanMs: 0, maxMs: 0, longFrames: 0, nominalMs: 0 });
  const stats = frameStats([16.7, 16.6, 16.7, 16.7, 33.4, 16.7, 16.6, 16.7, 16.7, 50.1]);
  expect(stats.frames).toBe(10);
  expect(stats.nominalMs).toBe(16.6);
  expect(stats.maxMs).toBe(50.1);
  expect(stats.longFrames).toBe(2);
  expect(stats.meanMs).toBe(21.69);
});

it("takes no catch-up step after a held frame for the page's own step", () => {
  // The menu's opening of 14.12.2026: one held frame, two steps WebKit ran
  // early after it, and the page's ordinary steps.
  const stats = frameStats([56, 5, 6, ...Array.from({ length: 16 }, () => 16.6)]);
  expect(stats.nominalMs).toBe(16.6);
  expect(stats.longFrames).toBe(1);
});

it("counts held steps long by the page's own step where they are most of a record", () => {
  // Three held steps of four: half the median is itself held, and the
  // record's own estimate would call the page's step 40 ms.
  expect(frameStats([16.6, 40, 40, 40]).longFrames).toBe(0);
  const stats = frameStats([16.6, 40, 40, 40], 16.6);
  expect(stats.nominalMs).toBe(16.6);
  expect(stats.longFrames).toBe(3);
  // The page's step never makes a record's ordinary steps long.
  expect(frameStats(Array.from({ length: 20 }, () => 16.6), 16.6).longFrames).toBe(0);
});

it("names the gesture's action by the first change it made", () => {
  expect(gestureAction(state({}), state({ peek: "window" }))).toBe("element-window-open");
  expect(gestureAction(state({ peek: "window" }), state({}))).toBe("element-window-close");
  expect(gestureAction(state({ peek: "window" }), state({ peek: "full" }))).toBe("element-window-to-full");
  expect(gestureAction(state({ fullPage: true }), state({ peek: "window", fullPage: true }))).toBe("element-full-to-window");
  expect(gestureAction(state({ fullPage: true }), state({ peek: "full", fullPage: true }))).toBe("element-full-to-window");
  expect(gestureAction(state({}), state({ menus: 1 }))).toBe("menu-open-page");
  expect(gestureAction(state({ menus: 1 }), state({}))).toBeNull();
  expect(gestureAction(state({}), state({ motion: "x" }))).toBeNull();
});

it("names the scroll by its area", () => {
  document.body.innerHTML = `
    <div data-grid-scroll><i id="feed"></i></div>
    <div data-sidebar-scroll><i id="sidebar"></i></div>
    <div data-detail-scroll><i id="page"></i></div>
    <div data-element-peek data-element-peek-stance="window"><div data-element-peek-surface><div data-detail-scroll><i id="window"></i></div></div></div>
    <div data-element-peek data-element-full-page><div data-element-peek-surface><div data-detail-scroll><i id="full"></i></div></div></div>
    <div><i id="other"></i></div>`;
  const at = (id: string) => scrollAction(document.getElementById(id) as Element);
  expect(at("feed")).toBe("feed-scroll");
  expect(at("sidebar")).toBe("sidebar-scroll");
  expect(at("page")).toBe("element-scroll");
  expect(at("window")).toBe("element-window-scroll");
  // The window standing as the full page scrolls as the open element.
  expect(at("full")).toBe("element-scroll");
  expect(at("other")).toBeNull();
});

it("marks the glass only where the page draws it", () => {
  expect(pageLook(document)).toBe("solid");
  document.documentElement.setAttribute("data-top-row-material", "glass");
  expect(pageLook(document)).toBe("glass");
  document.documentElement.setAttribute("data-reduce-transparency", "");
  expect(pageLook(document)).toBe("solid");
});

it("reads the window's stance, the full page and the menus", () => {
  document.body.innerHTML = `
    <div data-element-peek-stance="window"><div data-element-peek-surface style="transform: scale(0.5)"><div data-detail-scroll></div></div></div>
    <div data-floating-menu data-menu-glass="on"></div>`;
  const read = readPageState(document);
  expect(read.peek).toBe("window");
  expect(read.fullPage).toBe(false);
  expect(read.menus).toBe(1);
  expect(read.motion).toContain("scale(0.5)");
  document.body.insertAdjacentHTML("beforeend", "<div data-detail-scroll></div>");
  expect(readPageState(document).fullPage).toBe(true);
});

it("measures nothing until the dev server answers, then records a menu opening", () => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const sent: Array<{ event: string; data: unknown }> = [];
  const listeners = new Map<string, (data: unknown) => void>();
  const hot = {
    send: (event: string, data?: unknown) => sent.push({ event, data }),
    on: (event: string, listener: (data: unknown) => void) => listeners.set(event, listener),
  };
  const stop = installFrameCostProbe("tab", hot);
  expect(sent.map((message) => message.event)).toEqual(["mine:frame-cost:hello"]);

  document.dispatchEvent(new Event("pointerdown"));
  expect(frames).toHaveLength(0);

  listeners.get("mine:frame-cost:on")?.({});
  document.documentElement.setAttribute("data-top-row-material", "glass");
  document.dispatchEvent(new Event("pointerdown"));
  expect(sent.at(-1)?.event).toBe("mine:frame-cost:begin");

  let now = 0;
  const step = () => {
    now += 16.7;
    const callback = frames.shift();
    callback?.(now);
  };
  step();
  step();
  document.body.insertAdjacentHTML("beforeend", "<div data-floating-menu></div>");
  for (let i = 0; i < 20 && frames.length > 0; i += 1) step();

  const end = sent.at(-1);
  expect(end?.event).toBe("mine:frame-cost:end");
  expect(end?.data).toMatchObject({ record: { page: "tab", action: "menu-open-page", look: "glass" } });
  stop();
});

/** A probe under a fake hot channel, answered by the dev server, with frames
 *  the test steps by hand and the run's controller in hand. */
function probeUnderTest() {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  let now = 0;
  vi.spyOn(window.performance, "now").mockImplementation(() => now);
  const sent: Array<{ event: string; data: unknown }> = [];
  const listeners = new Map<string, (data: unknown) => void>();
  const hot = {
    send: (event: string, data?: unknown) => sent.push({ event, data }),
    on: (event: string, listener: (data: unknown) => void) => listeners.set(event, listener),
  };
  let held: FrameCostController | null = null;
  const stop = installFrameCostProbe("tab", hot, {
    ask: () => {},
    go: (given) => {
      held = given;
    },
    abort: () => {},
    recover: () => {},
  });
  listeners.get("mine:frame-cost:on")?.({});
  listeners.get("mine:frame-cost:run-go")?.({ runId: "run-1" });
  if (!held) throw new Error("the run was not handed the controller");
  const controller: FrameCostController = held;
  const step = (ms = 16.7) => {
    now += ms;
    frames.shift()?.(now);
  };
  return { frames, sent, stop, step, controller };
}

/** Lets the promise jobs queued so far run. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

it("measures the run's scripted action until the change it made is quiet", async () => {
  const probe = probeUnderTest();
  const measured = probe.controller.measure("menu-open", () => {
    document.body.insertAdjacentHTML("beforeend", "<div data-floating-menu></div>");
  }, { expectChange: true });
  await settle();
  for (let i = 0; i < 30 && probe.frames.length > 0; i += 1) probe.step();
  expect(await measured).toMatchObject({ page: "tab", action: "menu-open", width: window.innerWidth, scale: window.devicePixelRatio });
  probe.stop();
});

it("gives nothing for a scripted action that changed nothing", async () => {
  const probe = probeUnderTest();
  const measured = probe.controller.measure("element-window-open", () => undefined, { expectChange: true });
  await settle();
  for (let i = 0; i < 80 && probe.frames.length > 0; i += 1) probe.step();
  expect(await measured).toBeNull();
  expect(probe.sent.at(-1)?.event).toBe("mine:frame-cost:drop");
  probe.stop();
});

it("ends a scripted scroll when the run's part ends", async () => {
  const probe = probeUnderTest();
  let release = () => {};
  const measured = probe.controller.measure("feed-scroll", () => new Promise<void>((resolve) => {
    release = resolve;
  }), { expectChange: false });
  await settle();
  for (let i = 0; i < 5; i += 1) probe.step();
  release();
  await settle();
  probe.step();
  expect(await measured).toMatchObject({ action: "feed-scroll", frames: 5 });
  probe.stop();
});

it("reads no press of the person while the run acts, and drops the one it was reading", () => {
  const probe = probeUnderTest();
  document.dispatchEvent(new Event("pointerdown"));
  expect(probe.sent.at(-1)?.event).toBe("mine:frame-cost:begin");
  probe.controller.setAutoPaused(true);
  expect(probe.sent.at(-1)?.event).toBe("mine:frame-cost:drop");
  const before = probe.sent.length;
  document.dispatchEvent(new Event("pointerdown"));
  expect(probe.sent).toHaveLength(before);
  probe.controller.setAutoPaused(false);
  document.dispatchEvent(new Event("pointerdown"));
  expect(probe.sent.at(-1)?.event).toBe("mine:frame-cost:begin");
  probe.stop();
});
