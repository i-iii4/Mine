// The glass of a menu in the menu window (SPEC_MENU_WINDOW.md, МО75 to МО79):
// the page shows a surface's tint only after the backend said the material
// lies under it, and asks the material away from under a surface before it
// lets the surface leave.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuPanelGlass } from "@/types";
import { GLASS_ATTRIBUTE, NativeGlass } from "./nativeGlass";

interface Asked {
  glass: MenuPanelGlass;
  answer: (placed: boolean) => void;
  fail: (error: unknown) => void;
}

let asked: Asked[] = [];
let glass: NativeGlass | null = null;
const log = vi.fn();

function ask(request: MenuPanelGlass): Promise<boolean> {
  return new Promise((resolve, reject) => {
    asked.push({ glass: request, answer: resolve, fail: reject });
  });
}

/** Let the observers and the promises run. */
async function settle(): Promise<void> {
  for (let step = 0; step < 10; step += 1) await Promise.resolve();
}

/** Answer every request on its way, and the ones they bring, with `placed`. */
async function answerAll(placed: boolean): Promise<void> {
  let answered = 0;
  while (answered < asked.length) {
    asked[answered]!.answer(placed);
    answered += 1;
    await settle();
  }
}

function surface(box: { x: number; y: number; width: number; height: number }): HTMLElement {
  const node = document.createElement("div");
  node.setAttribute("data-floating-menu", "action");
  node.setAttribute("data-state", "open");
  node.style.borderTopLeftRadius = "3px";
  node.getBoundingClientRect = () => DOMRect.fromRect(box);
  return node;
}

function start(): NativeGlass {
  glass = new NativeGlass(document, { ask, log });
  glass.open("tab-a", 1);
  return glass;
}

beforeEach(() => {
  asked = [];
  log.mockReset();
  document.body.innerHTML = "";
  document.documentElement.setAttribute("data-top-row-material", "glass");
  document.documentElement.removeAttribute("data-reduce-transparency");
  document.documentElement.setAttribute("data-theme", "dark");
});

afterEach(() => {
  glass?.dispose();
  glass = null;
  document.documentElement.removeAttribute("data-top-row-material");
  document.documentElement.removeAttribute("data-theme");
});

describe("the material under a menu in the menu window", () => {
  it("comes under a surface that came in, and the surface shows its tint only after the answer (МО76)", async () => {
    start();
    const menu = surface({ x: 12, y: 12, width: 240, height: 211 });
    document.body.append(menu);
    await settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.glass).toEqual({
      source: "tab-a",
      menu: 1,
      dark: true,
      shapes: [{ x: 12, y: 12, width: 240, height: 211, radius: 3 }],
    });
    // Solid while the material is on its way.
    expect(menu.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    asked[0]!.answer(true);
    await settle();
    expect(menu.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
  });

  it("asks for a surface only once Radix has placed it in the page's area, where it then stands (МО75)", async () => {
    start();
    // Radix lays a new surface off the page, two heights above its top,
    // until it has placed it.
    let box = { x: 0, y: -422, width: 240, height: 211 };
    const menu = surface(box);
    menu.getBoundingClientRect = () => DOMRect.fromRect(box);
    document.body.append(menu);
    await settle();
    expect(asked).toHaveLength(0);
    box = { x: 12, y: 12, width: 240, height: 211 };
    menu.setAttribute("style", "border-top-left-radius: 3px; transform: translate(12px, 12px)");
    await settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.glass.shapes).toEqual([{ x: 12, y: 12, width: 240, height: 211, radius: 3 }]);
  });

  it("holds a closed surface solid until the material under it is gone, then lets it leave (МО77)", async () => {
    start();
    const menu = surface({ x: 12, y: 12, width: 240, height: 211 });
    const submenu = surface({ x: 247, y: 40, width: 240, height: 160 });
    document.body.append(menu, submenu);
    await settle();
    await answerAll(true);
    expect(submenu.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
    const before = asked.length;
    submenu.setAttribute("data-state", "closed");
    await settle();
    // In the same turn as the closing: solid, its leaving held.
    expect(submenu.getAttribute(GLASS_ATTRIBUTE)).toBe("leaving");
    expect(asked).toHaveLength(before + 1);
    expect(asked[before]!.glass.shapes).toEqual([{ x: 12, y: 12, width: 240, height: 211, radius: 3 }]);
    asked[before]!.answer(true);
    await settle();
    expect(submenu.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    expect(menu.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
  });

  it("lets a closed surface go even when the backend's answer fails, and logs it", async () => {
    start();
    const menu = surface({ x: 12, y: 12, width: 240, height: 211 });
    document.body.append(menu);
    await settle();
    asked[0]!.answer(true);
    await settle();
    menu.setAttribute("data-state", "closed");
    await settle();
    asked[1]!.fail(new Error("no backend"));
    await settle();
    expect(menu.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    expect(log).toHaveBeenCalledOnce();
  });

  it("turns a surface that changed its size solid at once and back at the next answer (МО77)", async () => {
    start();
    let box = { x: 12, y: 12, width: 300, height: 200 };
    const list = surface(box);
    list.getBoundingClientRect = () => DOMRect.fromRect(box);
    document.body.append(list);
    await settle();
    asked[0]!.answer(true);
    await settle();
    box = { x: 12, y: 12, width: 300, height: 120 };
    // What a change of the list's size makes the observers hear.
    list.setAttribute("style", "border-top-left-radius: 3px; height: 120px");
    await settle();
    expect(list.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.shapes[0]!.height).toBe(120);
    asked[1]!.answer(true);
    await settle();
    expect(list.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
  });

  it("asks one request at a time: what changes meanwhile goes in the next, and only its answer shows the tint", async () => {
    start();
    const menu = surface({ x: 12, y: 12, width: 240, height: 211 });
    document.body.append(menu);
    await settle();
    const submenu = surface({ x: 247, y: 40, width: 240, height: 160 });
    document.body.append(submenu);
    await settle();
    expect(asked).toHaveLength(1);
    asked[0]!.answer(true);
    await settle();
    expect(menu.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.shapes).toHaveLength(2);
    asked[1]!.answer(true);
    await settle();
    expect(menu.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
    expect(submenu.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
  });

  it("keeps the menu solid for the rest of its opening once the material is refused (МО79)", async () => {
    const controller = start();
    const menu = surface({ x: 12, y: 12, width: 240, height: 211 });
    document.body.append(menu);
    await settle();
    asked[0]!.answer(false);
    await settle();
    expect(menu.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    document.body.append(surface({ x: 247, y: 40, width: 240, height: 160 }));
    await settle();
    expect(asked).toHaveLength(1);
    // The next menu asks again.
    document.body.innerHTML = "";
    controller.open("tab-a", 2);
    document.body.append(surface({ x: 12, y: 12, width: 240, height: 211 }));
    await settle();
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.menu).toBe(2);
  });

  it("never asks in the solid look or under Reduce transparency, and takes the material away when either comes (ГМ6)", async () => {
    document.documentElement.removeAttribute("data-top-row-material");
    start();
    document.body.append(surface({ x: 12, y: 12, width: 240, height: 211 }));
    await settle();
    expect(asked).toHaveLength(0);
    document.body.innerHTML = "";
    document.documentElement.setAttribute("data-top-row-material", "glass");
    glass!.open("tab-a", 2);
    const menu = surface({ x: 12, y: 12, width: 240, height: 211 });
    document.body.append(menu);
    await settle();
    asked[0]!.answer(true);
    await settle();
    expect(menu.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
    document.documentElement.setAttribute("data-reduce-transparency", "");
    await settle();
    expect(menu.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.shapes).toEqual([]);
  });

  it("asks again in the other appearance when the page's theme changes", async () => {
    start();
    document.body.append(surface({ x: 12, y: 12, width: 240, height: 211 }));
    await settle();
    asked[0]!.answer(true);
    await settle();
    document.documentElement.setAttribute("data-theme", "light");
    await settle();
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.dark).toBe(false);
  });

  it("ignores the answer about a menu that closed: a later menu's surfaces stay solid until their own", async () => {
    const controller = start();
    document.body.append(surface({ x: 12, y: 12, width: 240, height: 211 }));
    await settle();
    document.body.innerHTML = "";
    controller.open("tab-a", 2);
    const next = surface({ x: 12, y: 12, width: 240, height: 211 });
    document.body.append(next);
    await settle();
    asked[0]!.answer(true);
    await settle();
    expect(next.hasAttribute(GLASS_ATTRIBUTE)).toBe(false);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.glass.menu).toBe(2);
    asked[1]!.answer(true);
    await settle();
    expect(next.getAttribute(GLASS_ATTRIBUTE)).toBe("on");
  });
});
