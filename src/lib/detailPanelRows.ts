// The open card's lists of cards for the keyboard (SPEC_KEYBOARD.md, «Списки
// карточек открытой карточки»): Related notes and the association blocks are
// one list of rows from top to bottom (СК1), under the text or beside it by
// where the list actually stands (СК2), and the keys that walk it show a row
// just enough, at once (СК5, СК7).

import { scrollSidebarRowIntoView } from "@/lib/sidebarKeyboardFocus";

/** Where the list stands against the card's text (СК2). */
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

/** A row of a list: the item a click opens (`CardRow`'s button), never a
 *  placeholder whose card is not read or is gone (СК1). */
const PANEL_ROW_ITEM = "[data-panel-row-key] > button";
/** The part of the card a row scrolls in: the panel's column beside the text,
 *  with its own scroll, or the card itself under the text. */
const PANEL_ROW_SCROLLER = "[data-metadata-scroll], [data-detail-scroll]";

/** Beside the text when the first row starts no further left than the text
 *  ends; else under it when the row starts no higher than the text ends;
 *  neither, nothing crosses (СК2). Beside goes first: beside a short text the
 *  rows stand lower than its end too. */
export function panelRowsPlace(text: PanelBox, firstRow: PanelBox): PanelRowsPlace | null {
  if (firstRow.left >= text.right - EDGE_SLACK_PX) return "beside";
  if (firstRow.top >= text.bottom - EDGE_SLACK_PX) return "below";
  return null;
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

/** Whether `element` is a row's item. */
export function isPanelRowItem(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(PANEL_ROW_ITEM);
}

/** The row an item stands in: its key and its light are there. */
function rowOf(item: HTMLElement): HTMLElement {
  return item.closest<HTMLElement>("[data-panel-row-key]") ?? item;
}

/** The key of the row an item stands in. */
export function panelRowKeyOf(item: HTMLElement): string | null {
  return rowOf(item).dataset.panelRowKey ?? null;
}

/** Where the open card `detail` has its list, by its first row (СК2). */
export function panelRowsPlaceIn(detail: Element, firstItem: HTMLElement): PanelRowsPlace | null {
  const text = detail.querySelector("[data-detail-article-column]");
  if (!text) return null;
  return panelRowsPlace(text.getBoundingClientRect(), rowOf(firstItem).getBoundingClientRect());
}

function scrollerOf(item: HTMLElement): HTMLElement | null {
  return item.closest<HTMLElement>(PANEL_ROW_SCROLLER);
}

/** How far the item's row ends below the part of the card it scrolls in, px:
 *  more than 0 while it is not yet seen whole from above, 0 or less once its
 *  bottom has come into view. Null outside such a part. */
export function panelRowPastView(item: HTMLElement): number | null {
  const scroller = scrollerOf(item);
  if (!scroller) return null;
  return rowOf(item).getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
}

/** Whether a row ending `past` px below its view has come into view (СК4). */
export function panelRowCameIntoView(past: number): boolean {
  return past <= EDGE_SLACK_PX;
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

/** Whether `element` is a row of a list beside the open card's text: there ←
 *  leaves the list back where the focus came from, not into the sidebar
 *  (SPEC_KEYBOARD.md, М9, СК5). */
export function isBesideTextPanelRow(element: Element | null): boolean {
  if (!isPanelRowItem(element)) return false;
  const detail = element.closest("[data-detail-root]");
  const first = detail ? panelRowItems(detail)[0] : undefined;
  return detail !== null && first !== undefined && panelRowsPlaceIn(detail, first) === "beside";
}
