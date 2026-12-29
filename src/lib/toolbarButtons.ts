// The icon buttons of the page's top row (DESIGN_SYSTEM.md, «Иконочные кнопки
// хрома»; user's decision of 29.12.2026): Display, the open element's menu,
// its window toggle and close, in the row and in the element window's header,
// and the selection's clear. Raised: each on a plate with depth. Flat: the
// plate on hover only, as in the tab bar. New Collection's plus is raised in
// both, and the view switch is a pill in both. One value for the app, chosen in
// the settings window; every tab re-reads it on `settings-changed`.

import { storedChoice } from "./storedChoice";

export type ToolbarButtons = "flat" | "raised";
export const TOOLBAR_BUTTONS: readonly ToolbarButtons[] = ["flat", "raised"];
export const TOOLBAR_BUTTONS_STORAGE_KEY = "mine.toolbarButtons";
/** What the settings window calls each look. */
export const TOOLBAR_BUTTONS_LABELS: Record<ToolbarButtons, string> = { flat: "Flat", raised: "Raised" };

const look = storedChoice<ToolbarButtons>(TOOLBAR_BUTTONS_STORAGE_KEY, "raised", TOOLBAR_BUTTONS);

export const getToolbarButtons = look.get;
export const setToolbarButtons = look.set;
export const reloadToolbarButtons = look.reload;
export const useToolbarButtons = look.use;

/** The plate of a button in the row (`Button`, size `chrome-icon`). */
export function useToolbarButtonPlate(): "hover" | "raised" {
  return look.use() === "raised" ? "raised" : "hover";
}
