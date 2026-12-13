// The places the window is dragged by, as the native side asks for them
// (SPEC_TABS.md, В88, «Окно без фокуса»). A page never hears the press that
// makes its window active (В85), so `useChromeDragGesture` cannot see it. The
// native side sees that press (src-tauri/src/tabs/native.rs, `first_press`)
// and knows nothing of the page's nodes: it evaluates the global below at the
// pointer, and a yes moves the window. Every place registers here through
// `useChromeDragGesture`, so a place made later is asked the same way.

declare global {
  interface Window {
    /** The name is repeated in `WINDOW_DRAG_QUESTION` in tabs/native.rs;
     *  windowDragPlaces.test.ts compares the two. */
    __MINE_WINDOW_DRAG_PLACE_AT__?: (x: number, y: number) => boolean;
  }
}

/** What a place's rule reads of a press: a pointer event, or the point the
 *  native side asks about with the node the page finds there. */
export interface WindowDragPress {
  target: EventTarget | null;
  clientX: number;
  clientY: number;
}

/** Narrows a place: a press this refuses does not move the window. */
export type WindowDragRule = (press: WindowDragPress) => boolean;

/** The attribute a place's node carries: the key of its rule here. */
export const WINDOW_DRAG_PLACE_ATTRIBUTE = "data-window-drag-place";

/** Where a press types or selects text: it never moves the window. */
export const TEXT_ENTRY_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  ".cm-editor",
].join(", ");

/** The node of the place the press landed on, or null when it landed outside
 *  it in the document: React hands a place the events of what its children
 *  portal elsewhere (a menu, a tooltip). */
export function nodeInPlace(target: EventTarget | null, place: HTMLElement): Element | null {
  return target instanceof Element && place.contains(target) ? target : null;
}

/** Whether `node`, or something between it and the place, matches. */
export function matchesWithin(node: Element, place: HTMLElement, selector: string): boolean {
  const found = node.closest(selector);
  return found !== null && place.contains(found);
}

/** Whether a press on `place` may move the window: it landed inside the
 *  place, outside a field or an editor, where the place's own rule lets it.
 *  One rule for the press a page hears and for the one it is asked about. */
export function pressMovesWindow(place: HTMLElement, press: WindowDragPress, rule?: WindowDragRule): boolean {
  const node = nodeInPlace(press.target, place);
  if (node === null) return false;
  if (matchesWithin(node, place, TEXT_ENTRY_SELECTOR)) return false;
  return rule?.(press) ?? true;
}

/** The rules of the places this page shows now, by the key on their nodes. */
const rules = new Map<string, WindowDragRule>();

/** Whether the point of the viewport, in CSS pixels, lies on a place the
 *  window is dragged by. Every place around the node there is tried, as
 *  every one of them hears a press on it. */
export function windowDragPlaceAt(x: number, y: number): boolean {
  const target = document.elementFromPoint(x, y);
  const press: WindowDragPress = { target, clientX: x, clientY: y };
  const selector = `[${WINDOW_DRAG_PLACE_ATTRIBUTE}]`;
  for (let place = target?.closest(selector) ?? null; place; place = place.parentElement?.closest(selector) ?? null) {
    const rule = rules.get(place.getAttribute(WINDOW_DRAG_PLACE_ATTRIBUTE) ?? "");
    if (rule && place instanceof HTMLElement && pressMovesWindow(place, press, rule)) return true;
  }
  return false;
}

/** Enter a place under `key` with its rule, and let the native side ask this
 *  page. Returns what removes the place. */
export function registerWindowDragPlace(key: string, rule: WindowDragRule): () => void {
  rules.set(key, rule);
  window.__MINE_WINDOW_DRAG_PLACE_AT__ = windowDragPlaceAt;
  return () => {
    if (rules.get(key) === rule) rules.delete(key);
  };
}
