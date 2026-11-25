// The open element's panel for the keyboard (SPEC_KEYBOARD.md, «Списки
// элементов открытого элемента»): the buttons under the metadata first
// (`Source`, `Connect`, СК10), then Related notes and the association lists as
// one list of rows from top to bottom (СК1), under the text or beside it by
// where the panel actually stands (СК2); the keys that walk it show an item
// just enough, at once (СК5, СК7).

import { scrollSidebarRowIntoView } from "@/lib/sidebarKeyboardFocus";

/** Where the list stands against the element's text (СК2). */
export type PanelRowsPlace = "below" | "beside";

/** The edges of a box in the page, as `getBoundingClientRect` gives them. */
export interface PanelBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Layout lands boxes on fractions of a pixel: an edge this close counts as
 *  touching. */
const EDGE_SLACK_PX = 1;

/** A row of a list: the item a click opens (the row's button), never a
 *  placeholder whose element is not read or is gone (СК1). */
const PANEL_ROW_ITEM = "[data-panel-row-key] > button";
/** The buttons under the panel's metadata, from left to right (СК10). */
const PANEL_BUTTON = "[data-detail-action-row] button";
/** The part of the element a row scrolls in: the panel's column beside the
 *  text, with its own scroll, or the element itself under the text. */
const PANEL_ROW_SCROLLER = "[data-metadata-scroll], [data-detail-scroll]";

/** Beside the text when the first row starts no further left than the text
 *  ends; else under it when the row starts no higher than the text ends;
 *  neither, nothing crosses (СК2). Beside goes first: beside a short text the
 *  rows stand lower than its end too. */
export function panelRowsPlace(text: PanelBox, firstRow: PanelBox): PanelRowsPlace | null {
  // A box of no size is not laid out: it stands nowhere.
  if (!laidOut(text) || !laidOut(firstRow)) return null;
  if (firstRow.left >= text.right - EDGE_SLACK_PX) return "beside";
  if (firstRow.top >= text.bottom - EDGE_SLACK_PX) return "below";
  return null;
}

function laidOut(box: PanelBox): boolean {
  return box.right > box.left && box.bottom > box.top;
}

/** Whether `inner` stands whole inside `outer`. */
export function boxWithin(inner: PanelBox, outer: PanelBox): boolean {
  return inner.top >= outer.top - EDGE_SLACK_PX
    && inner.bottom <= outer.bottom + EDGE_SLACK_PX
    && inner.left >= outer.left - EDGE_SLACK_PX
    && inner.right <= outer.right + EDGE_SLACK_PX;
}

/** The first row seen whole in `view`; else the first row seen in part; else
 *  the first row (СК4). Rows go from top to bottom. */
export function firstVisibleRowIndex(rows: readonly PanelBox[], view: PanelBox): number {
  const whole = rows.findIndex((row) => boxWithin(row, view));
  if (whole >= 0) return whole;
  const part = rows.findIndex((row) => row.bottom > view.top && row.top < view.bottom);
  return Math.max(0, part);
}

/** The rows of the lists inside `container`, from top to bottom. */
export function panelRowItems(container: ParentNode): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(PANEL_ROW_ITEM)];
}

/** The buttons under the metadata inside `container`, from left to right. */
export function panelButtons(container: ParentNode): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(PANEL_BUTTON)];
}

/** Whether `node` is one of the buttons under the metadata. */
export function isPanelButton(node: Element | null): node is HTMLElement {
  return node instanceof HTMLElement && node.matches(PANEL_BUTTON);
}

/** Whether `node` is a row's item. */
export function isPanelRowItem(node: Element | null): node is HTMLElement {
  return node instanceof HTMLElement && node.matches(PANEL_ROW_ITEM);
}

/** The row an item stands in: its key and its light are there. A button is
 *  its own box. */
function rowOf(item: HTMLElement): HTMLElement {
  return item.closest<HTMLElement>("[data-panel-row-key]") ?? item;
}

/** The key of the row an item stands in. */
export function panelRowKeyOf(item: HTMLElement): string | null {
  return rowOf(item).dataset.panelRowKey ?? null;
}

/** Where the open element `detail` has its panel, by its first item: the
 *  left button, or the first row (СК2). */
export function panelRowsPlaceIn(detail: Element, firstItem: HTMLElement): PanelRowsPlace | null {
  const text = detail.querySelector("[data-detail-article-column]");
  if (!text) return null;
  return panelRowsPlace(text.getBoundingClientRect(), rowOf(firstItem).getBoundingClientRect());
}

function scrollerOf(item: HTMLElement): HTMLElement | null {
  return item.closest<HTMLElement>(PANEL_ROW_SCROLLER);
}

/** The first visible row of `items` (СК4). */
export function firstVisiblePanelRow(items: readonly HTMLElement[]): HTMLElement | undefined {
  const first = items[0];
  const scroller = first ? scrollerOf(first) : null;
  if (!first || !scroller) return first;
  const view = scroller.getBoundingClientRect();
  return items[firstVisibleRowIndex(items.map((item) => rowOf(item).getBoundingClientRect()), view)];
}

/** Put the keyboard on a row: focus without the browser's own scroll, and the
 *  part it scrolls in moved just enough to show the row, at once (СК5, СК7). */
export function focusPanelRow(item: HTMLElement): void {
  item.focus({ preventScroll: true });
  const scroller = scrollerOf(item);
  if (scroller) scrollSidebarRowIntoView(scroller, rowOf(item), "instant");
}

/** Whether ← on `node` is the panel's: on any button or row of the panel
 *  beside the open element's text, where ← walks the buttons or leaves the
 *  panel back where the focus came from, and on a button under the text that
 *  has a button on its left. Elsewhere ← goes into the sidebar
 *  (SPEC_KEYBOARD.md, М9, СК5, СК10). */
export function panelOwnsArrowLeft(node: Element | null): boolean {
  if (!isPanelRowItem(node) && !isPanelButton(node)) return false;
  const detail = node.closest("[data-detail-root]");
  if (!detail) return false;
  const buttons = panelButtons(detail);
  const first = buttons[0] ?? panelRowItems(detail)[0];
  if (first !== undefined && panelRowsPlaceIn(detail, first) === "beside") return true;
  return isPanelButton(node) && buttons.indexOf(node) > 0;
}
