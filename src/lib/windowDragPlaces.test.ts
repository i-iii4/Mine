import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pressMovesWindow,
  registerWindowDragPlace,
  WINDOW_DRAG_PLACE_ATTRIBUTE,
  windowDragPlaceAt,
} from "./windowDragPlaces";

/** A place under `key` in `parent`, with a button, a field and empty room. */
function place(key: string, parent: Element = document.body): HTMLElement {
  const node = document.createElement("div");
  node.setAttribute(WINDOW_DRAG_PLACE_ATTRIBUTE, key);
  node.innerHTML = "<span data-part='room'>room</span><button type='button'>Act</button><input />";
  parent.append(node);
  return node;
}

function part(node: Element, selector: string): Element {
  const found = node.querySelector(selector);
  if (found === null) throw new Error(`no ${selector} in the place`);
  return found;
}

/** The page finds `node` at any point. */
function pointerOver(node: Element | null): void {
  document.elementFromPoint = vi.fn(() => node);
}

const removals: (() => void)[] = [];

function register(key: string, rule: Parameters<typeof registerWindowDragPlace>[1] = () => true): void {
  removals.push(registerWindowDragPlace(key, rule));
}

afterEach(() => {
  for (const remove of removals.splice(0)) remove();
  document.body.replaceChildren();
  delete window.__MINE_WINDOW_DRAG_PLACE_AT__;
  Reflect.deleteProperty(document, "elementFromPoint");
});

describe("pressMovesWindow", () => {
  it("lets a press on the place's room or its control move the window", () => {
    const node = place("a");
    expect(pressMovesWindow(node, { target: part(node, "[data-part='room']"), clientX: 1, clientY: 1 })).toBe(true);
    expect(pressMovesWindow(node, { target: part(node, "button"), clientX: 1, clientY: 1 })).toBe(true);
    expect(pressMovesWindow(node, { target: node, clientX: 1, clientY: 1 })).toBe(true);
  });

  it("never lets a press in a field move the window", () => {
    const node = place("a");
    expect(pressMovesWindow(node, { target: part(node, "input"), clientX: 1, clientY: 1 })).toBe(false);
  });

  it("refuses a press outside the place and one the place's rule refuses", () => {
    const node = place("a");
    const outside = document.createElement("div");
    document.body.append(outside);
    expect(pressMovesWindow(node, { target: outside, clientX: 1, clientY: 1 })).toBe(false);
    expect(pressMovesWindow(node, { target: null, clientX: 1, clientY: 1 })).toBe(false);
    const rule = vi.fn(() => false);
    const press = { target: node, clientX: 7, clientY: 9 };
    expect(pressMovesWindow(node, press, rule)).toBe(false);
    expect(rule).toHaveBeenCalledWith(press);
  });
});

describe("windowDragPlaceAt, what the native side asks (В88, окно без фокуса)", () => {
  it("answers yes on a registered place's room and on its button", () => {
    const node = place("a");
    register("a");
    pointerOver(part(node, "[data-part='room']"));
    expect(windowDragPlaceAt(120, 80)).toBe(true);
    expect(document.elementFromPoint).toHaveBeenCalledWith(120, 80);
    pointerOver(part(node, "button"));
    expect(windowDragPlaceAt(120, 80)).toBe(true);
  });

  it("answers no in a field, off every place and over nothing", () => {
    const node = place("a");
    register("a");
    pointerOver(part(node, "input"));
    expect(windowDragPlaceAt(1, 1)).toBe(false);
    const feed = document.createElement("div");
    document.body.append(feed);
    pointerOver(feed);
    expect(windowDragPlaceAt(1, 1)).toBe(false);
    pointerOver(null);
    expect(windowDragPlaceAt(1, 1)).toBe(false);
  });

  it("hands the place's rule the point and the node, and follows it", () => {
    const node = place("a");
    const rule = vi.fn(({ clientY }: { clientY: number }) => clientY < 50);
    register("a", rule);
    const room = part(node, "[data-part='room']");
    pointerOver(room);
    expect(windowDragPlaceAt(10, 20)).toBe(true);
    expect(windowDragPlaceAt(10, 70)).toBe(false);
    expect(rule).toHaveBeenLastCalledWith({ target: room, clientX: 10, clientY: 70 });
  });

  it("tries every place around the node, as each of them hears a press", () => {
    const outer = place("outer");
    const inner = place("inner", outer);
    register("outer");
    register("inner", () => false);
    pointerOver(part(inner, "[data-part='room']"));
    expect(windowDragPlaceAt(1, 1)).toBe(true);
  });

  it("forgets a place that was removed and ignores a node whose place is not registered", () => {
    const node = place("a");
    const remove = registerWindowDragPlace("a", () => true);
    pointerOver(node);
    expect(windowDragPlaceAt(1, 1)).toBe(true);
    remove();
    expect(windowDragPlaceAt(1, 1)).toBe(false);
  });

  it("answers the native side under the name its question uses", () => {
    register("a");
    expect(window.__MINE_WINDOW_DRAG_PLACE_AT__).toBe(windowDragPlaceAt);
    const native = readFileSync("src-tauri/src/tabs/native.rs", "utf8");
    expect(native).toContain('const WINDOW_DRAG_QUESTION: &str = "__MINE_WINDOW_DRAG_PLACE_AT__";');
  });
});
