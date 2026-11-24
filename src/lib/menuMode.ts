// Where the app's menus are drawn (SPEC_MENU_WINDOW.md, МО33). `window`, the
// default, draws them in the menu panel, a window of its own that may reach
// past the edges of the Mine window; `web` draws them on the page, inside the
// window. The setting `Menus beyond window edges` of the settings window's
// Appearance section chooses it for the whole app (SPEC_SETTINGS_WINDOW.md,
// «Appearance»; decision of 24.11.2026).

import { broadcastSettingsChange } from "./settingsChanged";

export type MenuMode = "web" | "window";

export const MENU_MODE_STORAGE_KEY = "mine.menus";

/** The mode with no choice stored: the key absent, or a value outside the
 *  list. */
export const DEFAULT_MENU_MODE: MenuMode = "window";

export function parseMenuMode(raw: string | null): MenuMode {
  return raw === "web" ? "web" : DEFAULT_MENU_MODE;
}

/** The chosen place of the menus. Read at each opening: a choice made in
 *  another page reaches this one's storage with `settings-changed`. */
export function menuMode(): MenuMode {
  try {
    return parseMenuMode(window.localStorage.getItem(MENU_MODE_STORAGE_KEY));
  } catch {
    return DEFAULT_MENU_MODE;
  }
}

/** Store `mode` and tell every page. The default is stored as no key. */
export function chooseMenuMode(mode: MenuMode): void {
  try {
    if (mode === DEFAULT_MENU_MODE) window.localStorage.removeItem(MENU_MODE_STORAGE_KEY);
    else window.localStorage.setItem(MENU_MODE_STORAGE_KEY, mode);
  } catch (error) {
    console.error("Failed to store the menu mode:", error);
  }
  broadcastSettingsChange(MENU_MODE_STORAGE_KEY);
}
