import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageDrag, type PageDragBegin } from "./pageDrag";

let under: Element[] = [];

function node(attributes: Record<string, string>): HTMLElement {
  const made = document.createElement("div");
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value);
  document.body.append(made);
  return made;
}
const row = (tag: string) => node({ "data-sidebar-row": "", "data-sidebar-row-key": `tag:${tag}` });

function move(x: number, y: number, ...found: Element[]) {
  under = found;
  window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y }));
}

const FEED_DRAG: PageDragBegin = {
  cargo: { kind: "elements", connected: ["Reading"], copy: false },
  press: { x: 500, y: 300 },
  homeSlug: "jacket",
  feedTakes: false,
};

/// SPEC_DRAG_ACTIONS.md, ДП2, ДП11, ДП12.
describe("a drag to a target on this page", () => {
  let drag: PageDrag;

  beforeEach(() => {
    under = [];
    document.elementsFromPoint = () => under;
    drag = new PageDrag();
  });
  afterEach(() => {
    drag.end();
    document.body.innerHTML = "";
  });

  it("has no action within 24 px of the press, and opens a window past it", () => {
    drag.begin(FEED_DRAG);
    move(524, 300);
    expect(drag.shown()).toEqual({ point: { x: 524, y: 300 }, action: null });
    move(525, 300);
    expect(drag.shown()?.action).toBe("open_in_new_window");
    expect(drag.end()).toEqual({ target: { kind: "nowhere" }, action: "open_in_new_window" });
  });

  it("is at its own place over the whole element it was taken by, and again when brought back", () => {
    const jacket = node({ "data-element-slug": "jacket" });
    const other = node({ "data-element-slug": "coat" });
    drag.begin(FEED_DRAG);
    move(700, 300, jacket);
    expect(drag.shown()?.action).toBeNull();
    move(900, 300, other);
    expect(drag.shown()?.action).toBe("open_in_new_window");
    move(700, 300, jacket);
    expect(drag.end()).toEqual({ target: { kind: "home" }, action: null });
  });

  it("is not at its own place where something covers it", () => {
    const jacket = node({ "data-element-slug": "jacket" });
    drag.begin(FEED_DRAG);
    move(700, 300, node({ "data-bottom-action-bar": "" }), jacket);
    expect(drag.shown()?.action).toBe("open_in_new_window");
  });

  it("gives a target the drop at once, however near the press", () => {
    drag.begin(FEED_DRAG);
    move(505, 300, row("Later"));
    expect(drag.end()).toEqual({ target: { kind: "collection", tag: "Later", at: "row" }, action: "connect" });
  });

  it("keeps a thumbnail's own row as its place, and its collection's feed as one that has it", () => {
    const reading = row("Reading");
    drag.begin({ ...FEED_DRAG, homeSlug: undefined, homeRow: "tag:Reading", feedTakes: true });
    move(700, 300, reading);
    expect(drag.shown()?.action).toBeNull();
    // Under a glass top row the list passes under the sidebar's field.
    move(700, 40, node({ "data-sidebar-search-drop": "" }), reading);
    expect(drag.shown()?.action).toBe("new_collection");
    const target = node({ "data-open-collection-drop": "Reading" });
    target.getBoundingClientRect = () => ({ left: 600, top: 0, right: 1200, bottom: 800 }) as DOMRect;
    move(700, 300);
    expect(drag.shown()?.action).toBe("connected");
  });

  it("lets no other element into its own page's feed (ДП3)", () => {
    const target = node({ "data-open-collection-drop": "Later" });
    target.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1200, bottom: 800 }) as DOMRect;
    drag.begin(FEED_DRAG);
    move(700, 300);
    expect(drag.shown()?.action).toBe("open_in_new_window");
  });

  it("looks again when the list moves under a pointer at rest, and when the element is read", () => {
    drag.begin(FEED_DRAG);
    move(100, 300, row("Later"));
    under = [row("Next")];
    window.dispatchEvent(new Event("scroll"));
    drag.carry({ kind: "elements", connected: ["Next"], copy: false });
    expect(drag.end()).toEqual({ target: { kind: "collection", tag: "Next", at: "row" }, action: "connected" });
  });

  it("shows what the backend says of a place elsewhere, and its own again back on the page", () => {
    drag.begin(FEED_DRAG);
    move(700, 300);
    drag.hearPlace({ seq: 1, here: false, action: "open_in_new_tab" });
    expect(drag.shown()?.action).toBe("open_in_new_tab");
    // What this page itself says stays its own.
    expect(drag.ownWord()).toEqual({ action: "open_in_new_window", into: null });
    drag.hearPlace({ seq: 1, here: true, action: null });
    expect(drag.shown()?.action).toBe("open_in_new_window");
  });

  /// ДП23: how what the page draws goes, asked before the drag ends.
  it("goes into the place that takes it, fades where there is none, and goes at once where nothing happens", () => {
    expect(drag.leaving(false)).toBeNull();
    drag.begin(FEED_DRAG);
    move(510, 300);
    expect(drag.leaving(false)).toBeNull();
    const later = row("Later");
    later.getBoundingClientRect = () => new DOMRect(0, 280, 288, 40);
    move(100, 300, later);
    expect(drag.leaving(false)).toEqual({ into: { x: 0, y: 280, width: 288, height: 40 } });
    // It is in that one already.
    move(100, 340, row("Reading"));
    expect(drag.leaving(false)).toEqual({ into: null });
    // A new window is not the page's to draw; a question stands over it.
    move(700, 300);
    expect(drag.leaving(false)).toBeNull();
    expect(drag.leaving(true)).toEqual({ into: null });
    // The bar is over the page.
    drag.hearPlace({ seq: 1, here: false, action: "open_in_new_tabs" });
    expect(drag.leaving(false)).toEqual({ into: { x: 0, y: -40, width: window.innerWidth, height: 40 } });
    expect(drag.leaving(true)).toEqual({ into: null });
    // A place on another window's page is not known here.
    move(100, 300, later);
    drag.hearPlace({ seq: 1, here: false, action: "connect" });
    expect(drag.leaving(false)).toEqual({ into: null });
  });

  it("tells only what changed, and nothing once it is over", () => {
    const heard = vi.fn();
    drag.subscribe(heard);
    drag.begin(FEED_DRAG);
    heard.mockClear();
    move(700, 300);
    window.dispatchEvent(new Event("scroll"));
    expect(heard).toHaveBeenCalledTimes(1);
    drag.end();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(drag.shown()).toBeNull();
    move(800, 300);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(drag.end()).toEqual({ target: { kind: "home" }, action: null });
  });
});
