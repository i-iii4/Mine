// Where a click opens what it names: here, in a new tab of this window, or
// in a new window. Mine's tabs follow a browser's, where ⌘-click opens a new
// tab and ⇧⌘-click a new window; ⇧-click selects (SPEC_TABS.md, В82; user's
// decision of 02.12.2026).

import { createContext } from "react";
import type { IndexedElement, LightElement } from "@/types";

/** Where a click opens an element, a collection or a note. */
export type OpenPlace = "here" | "tab" | "window";

/** The place the modifiers of a click ask for. */
export function openPlaceOf(event: { metaKey: boolean; shiftKey: boolean }): OpenPlace {
  if (!event.metaKey) return "here";
  return event.shiftKey ? "window" : "tab";
}

/** Open an element in a new tab of this window, or with `newWindow` in a new
 *  window: the tab's `openPlaceElsewhere` (App.tsx). None outside a tab's
 *  page, where there is no tab to open: the menus then offer no such item. */
export type OpenElementElsewhere = (element: LightElement | IndexedElement, newWindow: boolean) => void;

export const OpenElementElsewhereContext = createContext<OpenElementElsewhere | null>(null);

/** Open the elements `slugs`, a tab each in this window, or with `newWindow`
 *  in one new window, after `Open N tabs?` from 15 tabs (SPEC_TABS.md, В86,
 *  п. 6): the selection's `Open in New Tab` and `Open in New Window`. */
export type OpenElementsElsewhere = (slugs: readonly string[], newWindow: boolean) => void;

export const OpenElementsElsewhereContext = createContext<OpenElementsElsewhere | null>(null);
