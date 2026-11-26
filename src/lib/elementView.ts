// How an open element stands, chosen in the Display panel (SPEC_ELEMENT_PEEK.md,
// О1; user's requests of 23.10.2026; a feature of the product by the user's
// decision of 15.11.2026). Full page (the whole right part) or Peek (a window
// over the right part, the feed blurred round it). Kept between launches in
// its own localStorage key; every tab and window re-reads it on
// `settings-changed`. The Display panel and the open element's own buttons
// choose it (О9; user's decision of 30.10.2026). A change applies from the
// next opening, except to the element whose button made it: an open element keeps
// the choice it opened with or made itself. With Peek the right part's width
// decides where it stands (О16).

import { moveLegacyStorageKey } from "./legacyNames";
import { storedChoice } from "./storedChoice";

/** The two views of an open element. */
export type ElementView = "full" | "peek";
export const ELEMENT_VIEWS: readonly ElementView[] = ["full", "peek"];
export const ELEMENT_VIEW_STORAGE_KEY = "mine.detail.elementView";
/** What the Display panel calls each view. */
export const ELEMENT_VIEW_LABELS: Record<ElementView, string> = { full: "Full page", peek: "Peek" };

// The view is read when an element opens; a value kept under the key of the
// version before the renaming moves first (ЭН5.2).
if (typeof window !== "undefined") moveLegacyStorageKey(ELEMENT_VIEW_STORAGE_KEY);
const view = storedChoice<ElementView>(ELEMENT_VIEW_STORAGE_KEY, "full", ELEMENT_VIEWS);

export const getElementView = view.get;
export const setElementView = view.set;
export const reloadElementView = view.reload;
export const useElementView = view.use;

/** What decides the open element's view (О16; user's decisions of 30.10.2026):
 *  the «Element view» it stands by (`chosen`: the one chosen when it opened,
 *  О1, or the one its own button chose since, О9) and whether the right part
 *  holds the window (`areaHolds`, `peekAreaHoldsWindow` in elementPeek.ts),
 *  never the view it stands in now. */
export interface OpenElementViewInputs {
  chosen: ElementView;
  areaHolds: boolean;
}

/** The view the open element stands in: its window while it stands by Peek and
 *  the right part holds the window; full page otherwise, Peek staying the
 *  choice while the right part is too narrow. */
export function openElementView({ chosen, areaHolds }: OpenElementViewInputs): ElementView {
  return chosen === "peek" && areaHolds ? "peek" : "full";
}

/** Whether the full page offers the way to the window (О9): whenever the
 *  right part holds the window, whatever «Element view» the element stands by. */
export function offersPeekCollapse(inputs: OpenElementViewInputs): boolean {
  return inputs.areaHolds && openElementView(inputs) === "full";
}

/** The Peek window's width (SPEC_ELEMENT_PEEK.md, О3; user's request of
 *  24.10.2026). Fit: no wider than the element, narrowed to its content when
 *  the panel goes under it. Fill: the right part less `M` on every side. */
export type PeekWidth = "fit" | "fill";
export const PEEK_WIDTHS: readonly PeekWidth[] = ["fit", "fill"];
export const PEEK_WIDTH_STORAGE_KEY = "mine.detail.peekWidth";
/** What the Display panel calls each width. */
export const PEEK_WIDTH_LABELS: Record<PeekWidth, string> = { fit: "Fit element", fill: "Fill" };

// The window reads it as it lays itself out.
const peekWidth = storedChoice<PeekWidth>(PEEK_WIDTH_STORAGE_KEY, "fit", PEEK_WIDTHS);

export const getPeekWidth = peekWidth.get;
export const setPeekWidth = peekWidth.set;
export const reloadPeekWidth = peekWidth.reload;
export const usePeekWidth = peekWidth.use;
