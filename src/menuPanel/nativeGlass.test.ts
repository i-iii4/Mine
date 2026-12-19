// The glass of a menu in the menu window (SPEC_MENU_WINDOW.md, МО75 to МО79):
// the tint stands on a surface from its first frame that shows, the material
// under it moves by the surface's own animation from the same moment, and it
// never reaches out of the surface.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuPanelGlass } from "@/types";
import { GLASS_ATTRIBUTE, NativeGlass, curveOf } from "./nativeGlass";

interface Asked {
  glass: MenuPanelGlass;
  answer: (placed: boolean) => void;
  fail: (error: unknown) => void;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MENU: Box = { x: 12, y: 12, width: 240, height: 211 };
const SUBMENU: Box = { x: 247, y: 40, width: 240, height: 160 };
const CURVE = "cubic-bezier(0.2, 0, 0, 1)";
const AWAY = { opacity: "0", transform: "translate3d(0px, -8px, 0px) scale3d(0.95, 0.95, 0.95) rotate(0deg)", easing: CURVE };
const STANDS = { opacity: "1", transform: "none", easing: CURVE };
const AWAY_POSE = { opacity: 0, scale: 0.95, x: 0, y: -8 };
const STANDS_POSE = { opacity: 1, scale: 1, x: 0, y: 0 };

/** A CSS animation as the page reads one: jsdom has none. */
class Motion {
  animationName = "enter";
  startTime: number | null = null;
  state: "pending" | "paused" | "finished" = "pending";
  readonly effect;
  constructor(frames: object[], duration = 150) {
    this.effect = { getKeyframes: () => frames, getComputedTiming: () => ({ duration }) };
  }
  pause() {
    this.state = "paused";
  }
  play() {
    this.state = "pending";
  }
  finish() {
    this.state = "finished";
  }
}

const entrance = (duration?: number) => new Motion([AWAY, STANDS], duration);
const exit = (duration?: number) => new Motion([STANDS, AWAY], duration);

let asked: Asked[] = [];
let glass: NativeGlass | null = null;
let frames: ((frame: number) => void)[] = [];
const log = vi.fn();
const shown = vi.fn();

function ask(request: MenuPanelGlass): Promise<boolean> {
  return new Promise((resolve, reject) => {
    asked.push({ glass: request, answer: resolve, fail: reject });
  });
}

/** Let the observers and the promises run. */
async function settle(): Promise<void> {
  for (let step = 0; step < 10; step += 1) await Promise.resolve();
}

/** The page's next frame, at `at` of its timeline. */
async function frame(at: number): Promise<void> {
  const due = frames;
  frames = [];
  for (const run of due) run(at);
  await settle();
}

async function answer(placed = true): Promise<void> {
  asked.at(-1)!.answer(placed);
  await settle();
}

/** A surface in its wrapper, where Radix places it. */
function surface(box: Box, motion: Motion | null = null) {
  const wrapper = document.createElement("div");
  const node = document.createElement("div");
  const place = { ...box };
  const natural = { height: box.height };
  node.setAttribute("data-floating-menu", "action");
  node.setAttribute("data-state", "open");
  wrapper.getBoundingClientRect = () => DOMRect.fromRect(place);
  let playing = motion;
  Object.assign(node, { getAnimations: () => (playing === null ? [] : [playing]) });
  const style = {
    get width() {
      return `${place.width}px`;
    },
    get height() {
      return `${Math.max(natural.height, Number.parseFloat(node.style.minHeight) || 0)}px`;
    },
    borderTopLeftRadius: "3px",
    transformOrigin: "240px 0px",
  };
  styles.set(node, style);
  wrapper.append(node);
  return {
    node,
    place: (next: Partial<Box>) => {
      Object.assign(place, next);
      if (next.height !== undefined) natural.height = next.height;
      wrapper.setAttribute("style", `transform: translate(${place.x}px, ${place.y}px); order: ${natural.height}`);
    },
    close: (leaving: Motion | null) => {
      playing = leaving;
      node.setAttribute("data-state", "closed");
    },
    add: () => document.body.append(wrapper),
    remove: () => wrapper.remove(),
    glass: () => node.getAttribute(GLASS_ATTRIBUTE),
  };
}

const styles = new Map<Element, object>();

type Surface = ReturnType<typeof surface>;

function open(menu: Surface, number = 1): NativeGlass {
  glass ??= new NativeGlass(document, { ask, log });
  menu.add();
  glass.open("tab-a", number, menu.node, shown);
  return glass;
}

/** A menu that stands on the page with its material under it. */
async function standing(motion: Motion | null = null): Promise<Surface> {
  const menu = surface(MENU, motion);
  open(menu);
  await answer();
  await frame(100);
  await answer();
  expect(menu.glass()).toBe("on");
  return menu;
}

beforeEach(() => {
  asked = [];
  frames = [];
  styles.clear();
  log.mockReset();
  shown.mockReset();
  vi.stubGlobal("requestAnimationFrame", (run: (frame: number) => void) => frames.push(run));
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((node, pseudo) => (styles.get(node) as CSSStyleDeclaration | undefined) ?? computed(node, pseudo));
  // The two functions of the menus' keyframes: jsdom has no DOMMatrix.
  vi.stubGlobal("DOMMatrix", class {
    a: number;
    d: number;
    b = 0;
    c = 0;
    e: number;
    f: number;
    constructor(text: string) {
      const [x, y] = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(text)?.slice(1).map(Number) ?? [0, 0];
      const scale = Number(/scale3d\(([\d.]+)/.exec(text)?.[1] ?? 1);
      this.a = scale;
      this.d = scale;
      this.e = x!;
      this.f = y!;
    }
  });
  document.body.innerHTML = "";
  document.documentElement.setAttribute("data-top-row-material", "glass");
  document.documentElement.removeAttribute("data-reduce-transparency");
  document.documentElement.setAttribute("data-theme", "dark");
});

afterEach(() => {
  glass?.dispose();
  glass = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-top-row-material");
  document.documentElement.removeAttribute("data-theme");
});

describe("a menu in the menu window and the material under it come in as one (МО76, МО77)", () => {
  it("holds the entrance at its first frame with the tint on, and asks for the material unseen where the surface will stand", () => {
    const motion = entrance();
    const menu = surface(MENU, motion);
    open(menu);
    // All in the task that drew the menu, before any frame.
    expect(menu.glass()).toBe("on");
    expect(motion.state).toBe("paused");
    expect(asked.map(({ glass }) => glass)).toEqual([
      { source: "tab-a", menu: 1, dark: true, shapes: [{ id: 1, ...MENU, radius: 3, seen: false, motion: null }] },
    ]);
    expect(shown).not.toHaveBeenCalled();
  });

  it("starts the entrance in the frame after the answer, and tells the backend its start, time, curve, ends and origin", async () => {
    const motion = entrance();
    const menu = surface(MENU, motion);
    open(menu);
    await frame(90);
    expect(motion.startTime).toBeNull();
    await answer();
    await frame(100);
    expect(motion.startTime).toBe(100);
    expect(shown.mock.calls).toEqual([[100]]);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.shapes).toEqual([{
      id: 1, ...MENU, radius: 3, seen: true,
      motion: { start: performance.timeOrigin + 100, duration: 150, curve: [0.2, 0, 0, 1], origin: { x: 240, y: 0 }, from: AWAY_POSE, to: STANDS_POSE },
    }]);
    expect(menu.glass()).toBe("on");
  });

  it("asks for a surface only once Radix has placed it in the page's area", async () => {
    // Radix lays a new surface off the page, two heights above its top.
    const menu = surface({ ...MENU, y: -422 }, entrance());
    open(menu);
    expect(asked).toHaveLength(0);
    menu.place({ y: 12 });
    await settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.glass.shapes[0]).toMatchObject(MENU);
  });

  it("stands at once with its material when its entrance moves nothing (Off, a key) or it has none", async () => {
    const instant = entrance(0.01);
    open(surface(MENU, instant));
    await answer();
    await frame(100);
    expect(instant.state).toBe("finished");
    expect(asked[1]!.glass.shapes[0]).toMatchObject({ seen: true, motion: null });
    await answer();
    const submenu = surface(SUBMENU);
    submenu.add();
    await settle();
    // Nothing holds it at a first frame: it is out of sight until then.
    expect(submenu.glass()).toBe("held");
    await answer();
    await frame(120);
    expect(submenu.glass()).toBe("on");
  });

  it("starts nothing while a request is on its way: the word of the start waits for no answer", async () => {
    await standing();
    const motion = entrance();
    const submenu = surface(SUBMENU, motion);
    submenu.add();
    await settle();
    await answer();
    document.documentElement.setAttribute("data-theme", "light");
    await settle();
    await frame(200);
    expect(motion.startTime).toBeNull();
    await answer();
    await frame(216);
    expect(motion.startTime).toBe(216);
    expect(asked.at(-1)!.glass.shapes.map(({ id, seen }) => [id, seen])).toEqual([[1, true], [2, true]]);
  });
});

describe("a menu in the menu window and the material under it leave as one (МО77)", () => {
  it("keeps the tint, starts the leaving in the next frame and tells the backend, and asks the material away once the surface is gone", async () => {
    const menu = await standing();
    const motion = exit();
    const before = asked.length;
    menu.close(motion);
    await settle();
    expect([menu.glass(), motion.state]).toEqual(["on", "paused"]);
    await frame(300);
    expect(motion.startTime).toBe(300);
    expect(menu.glass()).toBe("on");
    expect(asked).toHaveLength(before + 1);
    expect(asked.at(-1)!.glass.shapes).toMatchObject([{ id: 1, ...MENU, motion: { start: performance.timeOrigin + 300, from: STANDS_POSE, to: AWAY_POSE } }]);
    await answer();
    menu.remove();
    await settle();
    expect(asked.at(-1)!.glass.shapes).toEqual([]);
  });

  it("leaves from where it stood, whatever Radix writes on its wrapper meanwhile", async () => {
    const menu = await standing();
    const wrapper = menu.node.parentElement!;
    wrapper.style.transform = "translate(12px, 12px)";
    menu.close(exit());
    await settle();
    wrapper.style.transform = "translate(4px, 12px)";
    expect(wrapper.hasAttribute("data-menu-leaving")).toBe(true);
    expect(wrapper.style.getPropertyValue("--menu-leaving-place")).toBe("translate(12px, 12px)");
    const before = asked.length;
    await settle();
    expect(asked).toHaveLength(before);
  });

  it("goes at once with its material when the leaving moves nothing", async () => {
    const menu = await standing();
    const motion = exit(0.01);
    menu.close(motion);
    await settle();
    expect(motion.state).toBe("finished");
    expect(asked.at(-1)!.glass.shapes).toEqual([]);
  });

  it("never shows a menu closed before it was seen", async () => {
    const menu = surface(MENU, entrance());
    open(menu);
    const motion = exit();
    menu.close(motion);
    await settle();
    expect([menu.glass(), motion.state]).toEqual(["held", "finished"]);
    await answer();
    await frame(100);
    expect(asked.at(-1)!.glass.shapes).toEqual([]);
    expect(shown).not.toHaveBeenCalled();
  });
});

describe("a menu in the menu window that changes while it is open (МО77)", () => {
  it("lets the material shrink first: the surface keeps its height and its tint until the answer", async () => {
    const menu = await standing();
    menu.place({ height: 100 });
    await settle();
    expect([menu.node.style.minHeight, menu.glass()]).toEqual(["211px", "on"]);
    expect(asked.at(-1)!.glass.shapes).toMatchObject([{ ...MENU, height: 100, seen: true }]);
    const before = asked.length;
    await answer();
    expect([menu.node.style.minHeight, menu.glass()]).toEqual(["", "on"]);
    expect(asked).toHaveLength(before);
  });

  it("shrinks the material of a menu above its button to the bottom edge it stands on", async () => {
    const menu = await standing();
    menu.node.setAttribute("data-side", "top");
    menu.place({ height: 100 });
    await settle();
    expect(asked.at(-1)!.glass.shapes).toMatchObject([{ y: 123, height: 100 }]);
  });

  it("grows the material after the frame that drew the surface larger", async () => {
    const menu = await standing();
    const before = asked.length;
    menu.place({ height: 260 });
    await settle();
    expect(asked).toHaveLength(before);
    await frame(400);
    expect(asked).toHaveLength(before);
    await frame(416);
    expect(asked.at(-1)!.glass.shapes).toMatchObject([{ ...MENU, height: 260 }]);
    expect(menu.glass()).toBe("on");
  });

  it("moves the material inside what it and the moved surface share, then to its place", async () => {
    const menu = await standing();
    menu.place({ y: 40 });
    await settle();
    expect(asked.at(-1)!.glass.shapes).toMatchObject([{ y: 40, height: 183 }]);
    expect(menu.glass()).toBe("on");
    await answer();
    await frame(400);
    await frame(416);
    expect(asked.at(-1)!.glass.shapes).toMatchObject([{ y: 40, height: 211 }]);
  });

  it("keeps the order of the page: one request on its way, what changed meanwhile in the next", async () => {
    const menu = surface(MENU, entrance());
    open(menu);
    menu.place({ height: 180 });
    surface(SUBMENU, entrance()).add();
    await settle();
    expect(asked).toHaveLength(1);
    await answer();
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.shapes.map(({ id, height, seen }) => [id, height, seen])).toEqual([[1, 180, false], [2, 160, false]]);
  });

  it("asks again in the other appearance when the page's theme changes", async () => {
    await standing();
    document.documentElement.setAttribute("data-theme", "light");
    await settle();
    expect(asked.at(-1)!.glass.dark).toBe(false);
  });
});

describe("a menu in the menu window without the material (МО78, МО79)", () => {
  it.each([
    ["the backend refused it", (): void => asked[0]!.answer(false)],
    ["the request did not reach the backend", (): void => asked[0]!.fail(new Error("gone"))],
  ])("comes in solid from its first frame that shows when %s, and asks no more in this opening", async (_, refuse) => {
    const motion = entrance();
    const menu = surface(MENU, motion);
    open(menu);
    refuse();
    await settle();
    expect([menu.glass(), motion.state]).toEqual([null, "pending"]);
    await frame(100);
    expect(shown.mock.calls).toEqual([[100]]);
    const submenu = surface(SUBMENU, entrance());
    submenu.add();
    await settle();
    expect([submenu.glass(), asked.length]).toEqual([null, 1]);
    // The next menu asks again.
    menu.remove();
    submenu.remove();
    open(surface(MENU, entrance()), 2);
    expect(asked.at(-1)!.glass.menu).toBe(2);
    expect(asked).toHaveLength(2);
  });

  it("logs a request that did not reach the backend", async () => {
    open(surface(MENU));
    asked[0]!.fail(new Error("gone"));
    await settle();
    expect(log).toHaveBeenCalledWith("Menu panel: the glass of menu 1 of tab-a did not reach the backend", expect.any(Error));
  });

  it("comes in solid, its material asked away, when its motion cannot be read", async () => {
    const motion = new Motion([{ ...AWAY, easing: "steps(4)" }, STANDS]);
    const menu = surface(MENU, motion);
    open(menu);
    await answer();
    await frame(100);
    expect([menu.glass(), motion.state]).toEqual([null, "pending"]);
    expect(log).toHaveBeenCalledOnce();
    expect(asked.at(-1)!.glass.shapes).toEqual([]);
    expect(() => curveOf("ease")).toThrow();
  });

  it("stays unseen and unreported while no answer comes: the backend's deadline for the first frame ends it (МО40)", async () => {
    const motion = entrance();
    open(surface(MENU, motion));
    for (const at of [100, 116, 133]) await frame(at);
    expect(motion.state).toBe("paused");
    expect(shown).not.toHaveBeenCalled();
  });

  it("never asks in the solid look, and takes the material away when Reduce transparency comes (ГМ6)", async () => {
    document.documentElement.removeAttribute("data-top-row-material");
    const motion = entrance();
    const solid = surface(MENU, motion);
    open(solid);
    await frame(100);
    expect([asked.length, solid.glass(), motion.state, shown.mock.calls.length]).toEqual([0, null, "pending", 1]);
    solid.remove();
    glass!.dispose();
    glass = null;
    document.documentElement.setAttribute("data-top-row-material", "glass");
    const menu = await standing();
    document.documentElement.setAttribute("data-reduce-transparency", "");
    await settle();
    expect(menu.glass()).toBeNull();
    expect(asked.at(-1)!.glass.shapes).toEqual([]);
    await answer();
    // Back: the material comes under the solid menu first.
    document.documentElement.removeAttribute("data-reduce-transparency");
    await settle();
    expect(menu.glass()).toBeNull();
    await answer();
    expect(menu.glass()).toBe("on");
  });

  it("ignores the answer about a menu that closed: a later menu waits for its own", async () => {
    const first = surface(MENU, entrance());
    open(first);
    first.remove();
    const motion = entrance();
    open(surface(MENU, motion), 2);
    expect(asked).toHaveLength(1);
    await answer();
    await frame(100);
    expect(motion.state).toBe("paused");
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.menu).toBe(2);
    await answer();
    await frame(116);
    expect(motion.startTime).toBe(116);
  });
});
