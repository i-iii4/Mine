// Where the app's menus are drawn (SPEC_MENU_WINDOW.md, МО33). `window`, the
// default, draws them in the menu panel, a window of its own that may reach
// past the edges of the Mine window; `web` draws them on the page, inside the
// window: the browser checks ask for it by the key, and a menu the panel does
// not take falls back to it. The settings window has no row for it (user's
// decision of 29.12.2026).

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
