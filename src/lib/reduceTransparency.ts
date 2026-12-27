// «Reduce transparency» of the system's display options on this page
// (SPEC_GLASS_MENUS.md, ГМ6). The system WebKit does not answer the
// `prefers-reduced-transparency` media query, so the backend reads the
// option and tells every page (`commands::display_options`). The page keeps
// it as one mark on the root, which the stylesheet reads beside the media
// query (glassMenu.css).

import { isTauri } from "@tauri-apps/api/core";
import { displayReduceTransparency } from "./commands";
import { listenPage } from "./pageEvents";

/** The root's attribute the stylesheet reads. */
export const REDUCE_TRANSPARENCY_ATTRIBUTE = "data-reduce-transparency";

/** The option as the page last heard it, kept so the page's first frame
 *  has it before the backend answers. It is the system's, not a choice of
 *  the person in Mine. */
export const REDUCE_TRANSPARENCY_STORAGE_KEY = "mine.system.reduceTransparency";

/** The event of the backend and its payload. */
const DISPLAY_OPTIONS_CHANGED = "display-options-changed";
type DisplayOptions = { reduce_transparency: boolean };

function lastHeard(): boolean {
  try {
    return window.localStorage.getItem(REDUCE_TRANSPARENCY_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/** Mark the root, and keep the value for the next page's first frame. */
export function applyReduceTransparency(reduce: boolean): void {
  document.documentElement.toggleAttribute(REDUCE_TRANSPARENCY_ATTRIBUTE, reduce);
  try {
    if (reduce) window.localStorage.setItem(REDUCE_TRANSPARENCY_STORAGE_KEY, "true");
    else window.localStorage.removeItem(REDUCE_TRANSPARENCY_STORAGE_KEY);
  } catch (error) {
    console.error("Failed to keep the reduce transparency option:", error);
  }
}

/** Follow the system's option for the page's life: the last heard value at
 *  once, the backend's answer as it comes, every change after it. Not
 *  awaited before the first render (SPEC_STARTUP_PERFORMANCE.md). */
export function installReduceTransparency(): void {
  document.documentElement.toggleAttribute(REDUCE_TRANSPARENCY_ATTRIBUTE, lastHeard());
  if (!isTauri()) return;
  // A change heard while the first answer is on its way is the newer one.
  let heardChange = false;
  listenPage<DisplayOptions>(DISPLAY_OPTIONS_CHANGED, (event) => {
    heardChange = true;
    applyReduceTransparency(event.payload.reduce_transparency);
  }).catch((error: unknown) => {
    console.error("Failed to follow the display options:", error);
  });
  displayReduceTransparency()
    .then((reduce) => {
      if (!heardChange) applyReduceTransparency(reduce);
    })
    .catch((error: unknown) => {
      console.error("Failed to read the reduce transparency option:", error);
    });
}
