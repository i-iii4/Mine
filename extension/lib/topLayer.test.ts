// The layer of a Mine surface over a modal window of the page
// (SPEC_CLIPPER.md, «Клиппер поверх модального окна страницы», М2, М3, М5).
// jsdom has no top layer: the browser's part (showModal, close, `:modal`,
// showPopover, hidePopover, `:popover-open`) is played here by a stack of
// elements in the top layer, the order the browser paints them in. How a real browser paints and hit-tests the layer is checked by
// test:clipper-worker (`checkClipperOverPageModal`).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MineLayer } from "./topLayer.types";
import "./topLayer.js";

const { create, createNotice, pageHasModal } = globalThis.MineTopLayer;

/** The browser's top layer, bottom first. */
let topLayer: Element[] = [];
/** The elements of the top layer that are modal; the others are popovers. */
let modal = new Set<Element>();
const restore: Array<() => void> = [];

function patch<T extends object, K extends keyof T>(target: T, key: K, value: T[K]) {
  const had = Object.prototype.hasOwnProperty.call(target, key);
  const previous = target[key];
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  restore.push(() => {
    if (had) Object.defineProperty(target, key, { value: previous, configurable: true, writable: true });
    else Reflect.deleteProperty(target, key);
  });
}

beforeEach(() => {
  topLayer = [];
  modal = new Set();
  const matches = Element.prototype.matches;
  const querySelector = Document.prototype.querySelector;
  patch(HTMLDialogElement.prototype, "showModal", function showModal(this: HTMLDialogElement) {
    if (this.hasAttribute("open") || !this.isConnected) throw new DOMException("Invalid state", "InvalidStateError");
    this.setAttribute("open", "");
    topLayer.push(this);
    modal.add(this);
  });
  patch(HTMLDialogElement.prototype, "close", function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    topLayer = topLayer.filter((element) => element !== this);
    modal.delete(this);
    setTimeout(() => this.dispatchEvent(new Event("close")), 0);
  });
  patch(HTMLElement.prototype, "showPopover", function showPopover(this: HTMLElement) {
    if (topLayer.includes(this) || !this.isConnected) throw new DOMException("Invalid state", "InvalidStateError");
    topLayer.push(this);
    setTimeout(() => this.dispatchEvent(new Event("toggle")), 0);
  });
  patch(HTMLElement.prototype, "hidePopover", function hidePopover(this: HTMLElement) {
    if (!topLayer.includes(this)) return;
    topLayer = topLayer.filter((element) => element !== this);
    setTimeout(() => this.dispatchEvent(new Event("toggle")), 0);
  });
  patch(Element.prototype, "matches", function (this: Element, selector: string) {
    if (selector === ":modal") return modal.has(this);
    if (selector === ":popover-open") return topLayer.includes(this) && !modal.has(this);
    return matches.call(this, selector);
  });
  patch(Document.prototype, "querySelector", function (this: Document, selector: string) {
    if (selector !== ":modal") return querySelector.call(this, selector);
    return topLayer.find((element) => modal.has(element) && element.getRootNode() === this) ?? null;
  } as Document["querySelector"]);
});

const layers: MineLayer[] = [];

afterEach(() => {
  for (const layer of layers.splice(0)) layer.release();
  while (restore.length) restore.pop()!();
  document.body.replaceChildren();
});

/** A dialog of the page, in the page's document. */
function pageDialog(): HTMLDialogElement {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = "<button>Inside</button>";
  document.body.appendChild(dialog);
  return dialog;
}

/** A surface of Mine: a host with a shadow tree and a button in its layer. */
function surface(make = create) {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "open" });
  const layer = make(shadow);
  layers.push(layer);
  const button = document.createElement("button");
  layer.element.appendChild(button);
  document.body.appendChild(host);
  layer.follow();
  return { host, layer, button };
}

/** Mutation records and the close event arrive after the task that caused them. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

function escape(target: EventTarget, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("MineTopLayer: where the layer lies", () => {
  it("is an ordinary open dialog while the page shows no modal window (М2)", () => {
    const { layer } = surface();

    expect(layer.element.hasAttribute("open")).toBe(true);
    expect(layer.element.matches(":modal")).toBe(false);
    expect(layer.element.hasAttribute(globalThis.MineTopLayer.LAYER_ATTRIBUTE)).toBe(true);
  });

  it("opens over a modal window the page shows, and the page does not find it among its own (М2)", () => {
    const page = pageDialog();
    page.showModal();

    const { layer } = surface();

    expect(topLayer).toEqual([page, layer.element]);
    expect(pageHasModal(document)).toBe(true);
    expect(document.querySelector(":modal")).toBe(page);
  });

  it("rises over a modal window the page opens later, and returns to the page when the last one closes (М3)", async () => {
    const first = pageDialog();
    const second = pageDialog();
    const { layer } = surface();

    first.showModal();
    await settled();
    expect(topLayer).toEqual([first, layer.element]);

    second.showModal();
    await settled();
    expect(topLayer).toEqual([first, second, layer.element]);

    second.close();
    await settled();
    expect(topLayer).toEqual([first, layer.element]);

    first.close();
    await settled();
    expect(topLayer).toEqual([]);
    expect(layer.element.hasAttribute("open")).toBe(true);
  });

  it("stands again over the page after its host came back into the document (Р6)", () => {
    const page = pageDialog();
    page.showModal();
    const { host, layer } = surface();

    // Taking a modal dialog out of the document takes it out of the top layer.
    host.remove();
    topLayer = topLayer.filter((element) => element !== layer.element);
    modal.delete(layer.element);
    document.body.appendChild(host);
    layer.place();

    expect(topLayer).toEqual([page, layer.element]);
  });

  it("is placed again when the browser closed it anyway, and its cancel is refused (М5)", async () => {
    pageDialog().showModal();
    const { layer } = surface();
    const cancel = new Event("cancel", { cancelable: true });

    layer.element.dispatchEvent(cancel);
    // The browser closes the layer's dialog itself.
    HTMLDialogElement.prototype.close.call(layer.element);
    await settled();

    expect(cancel.defaultPrevented).toBe(true);
    expect(layer.element.matches(":modal")).toBe(true);
  });

  it("closes and stops following the page once released", async () => {
    const page = pageDialog();
    page.showModal();
    const { layer } = surface();

    layer.release();
    expect(topLayer).toEqual([page]);
    page.close();
    pageDialog().showModal();
    await settled();

    expect(layer.element.matches(":modal")).toBe(false);
    expect(topLayer).not.toContain(layer.element);
  });
});

describe("MineTopLayer: the crop's notice (М7)", () => {
  it("stays out of the top layer while the page shows no modal window", () => {
    const { layer } = surface(createNotice);

    expect(layer.element.getAttribute("popover")).toBe("manual");
    expect(topLayer).toEqual([]);
  });

  it("shows over the page's modal window and leaves that window the page's only modal one", () => {
    const page = pageDialog();
    page.showModal();

    const { layer } = surface(createNotice);

    expect(topLayer).toEqual([page, layer.element]);
    expect(layer.element.matches(":modal")).toBe(false);
    expect(document.querySelector(":modal")).toBe(page);
  });

  it("rises over a modal window the page opens later, and leaves the top layer when the last one closes", async () => {
    const first = pageDialog();
    const second = pageDialog();
    first.showModal();
    const { layer } = surface(createNotice);

    second.showModal();
    await settled();
    expect(topLayer).toEqual([first, second, layer.element]);

    second.close();
    first.close();
    await settled();
    expect(topLayer).toEqual([]);
  });

  it("is hidden and stops following the page once released", async () => {
    const page = pageDialog();
    page.showModal();
    const { layer } = surface(createNotice);

    layer.release();
    pageDialog().showModal();
    await settled();

    expect(topLayer).not.toContain(layer.element);
  });
});

describe("MineTopLayer: Escape (М5)", () => {
  it("over a modal window, keeps Escape from inside the layer from closing anything and from reaching the page", () => {
    pageDialog().showModal();
    const { button } = surface();
    const heard: string[] = [];
    document.addEventListener("keydown", () => heard.push("page"));

    const event = escape(button);

    expect(event.defaultPrevented).toBe(true);
    expect(heard).toEqual([]);
  });

  it("over a modal window, keeps Escape outside the layer from closing it and leaves it to the page", () => {
    pageDialog().showModal();
    surface();
    const heard: string[] = [];
    document.addEventListener("keydown", () => heard.push("page"));

    const event = escape(document.body);

    expect(event.defaultPrevented).toBe(true);
    expect(heard).toEqual(["page"]);
  });

  it("leaves Escape alone in an ordinary layer and while a text is being composed", async () => {
    const { button, layer } = surface();
    const heard: string[] = [];
    document.addEventListener("keydown", () => heard.push("page"));

    const plain = escape(button);
    pageDialog().showModal();
    await settled();
    expect(layer.element.matches(":modal")).toBe(true);
    const composing = escape(document.body, { isComposing: true });

    expect(plain.defaultPrevented).toBe(false);
    expect(composing.defaultPrevented).toBe(false);
    expect(heard).toEqual(["page", "page"]);
  });
});
