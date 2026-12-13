// The material of the page's row under the tab bar (SPEC_GLASS_ROW.md).
// `solid`, the default, is the row on its own fill over a line, the content
// starting under it. `glass` lets the feed and the sidebar's list scroll
// under the row and blurs them there, as the scroll edge effect of macOS
// does under a toolbar. The setting `Blur content under the top row` of the
// settings window's Appearance section chooses it for every tab.

import { broadcastSettingsChange } from "./settingsChanged";

export type TopRowMaterial = "solid" | "glass";

export const TOP_ROW_MATERIAL_STORAGE_KEY = "mine.topRowMaterial";

/** The root's attribute the stylesheet reads (glassRow.css). */
export const TOP_ROW_MATERIAL_ATTRIBUTE = "data-top-row-material";

/** The material with no choice stored: the key absent, or a value outside
 *  the list. */
export const DEFAULT_TOP_ROW_MATERIAL: TopRowMaterial = "solid";

export function parseTopRowMaterial(raw: string | null): TopRowMaterial {
  return raw === "glass" ? "glass" : DEFAULT_TOP_ROW_MATERIAL;
}

/** Whether this WebKit can draw the glass row: the blur of what lies under
 *  an element. Without it the setting is unavailable and the row stays
 *  solid (SPEC_GLASS_ROW.md, СР14). */
export function topRowGlassSupported(): boolean {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") return false;
  return CSS.supports("backdrop-filter", "blur(1px)")
    || CSS.supports("-webkit-backdrop-filter", "blur(1px)");
}

export function getStoredTopRowMaterial(): TopRowMaterial {
  try {
    return parseTopRowMaterial(window.localStorage.getItem(TOP_ROW_MATERIAL_STORAGE_KEY));
  } catch {
    return DEFAULT_TOP_ROW_MATERIAL;
  }
}

const listeners = new Set<() => void>();

/** Hear the material change on this page: what measures itself under the
 *  row measures again (Grid.tsx). */
export function subscribeTopRowMaterial(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The material this page draws: the chosen one where it can be drawn. */
export function appliedTopRowMaterial(): TopRowMaterial {
  return document.documentElement.getAttribute(TOP_ROW_MATERIAL_ATTRIBUTE) === "glass"
    ? "glass"
    : "solid";
}

/** Draw the page's row in `material`. Glass without the blur stays solid. */
export function applyTopRowMaterial(material: TopRowMaterial): void {
  const root = document.documentElement;
  const next: TopRowMaterial = material === "glass" && topRowGlassSupported() ? "glass" : "solid";
  if (appliedTopRowMaterial() === next) return;
  // The default leaves no attribute, so the stylesheet's own rules stand.
  if (next === "glass") root.setAttribute(TOP_ROW_MATERIAL_ATTRIBUTE, "glass");
  else root.removeAttribute(TOP_ROW_MATERIAL_ATTRIBUTE);
  for (const listener of listeners) listener();
}

/** Store `material` and tell every page. The default is stored as no key. */
export function chooseTopRowMaterial(material: TopRowMaterial): void {
  try {
    if (material === DEFAULT_TOP_ROW_MATERIAL) window.localStorage.removeItem(TOP_ROW_MATERIAL_STORAGE_KEY);
    else window.localStorage.setItem(TOP_ROW_MATERIAL_STORAGE_KEY, material);
  } catch (error) {
    console.error("Failed to store the top row material:", error);
  }
  broadcastSettingsChange(TOP_ROW_MATERIAL_STORAGE_KEY);
}

/** The top inset of a surface under the rows (SPEC_GLASS_ROW.md, СР3;
 *  glassRow.css, «What lies under the row»): the height of the rows that
 *  lie over it, 0 in the row's usual look. A scrolling area pads its top by
 *  it and keeps it as its scroll padding; what does not scroll stands below
 *  it. */
export const TOP_ROW_COVER = "var(--top-row-cover, 0px)";

/** The rows' cover over `node`, px, as its style resolves it. */
export function readTopRowCover(node: Element): number {
  return Number.parseFloat(window.getComputedStyle(node).getPropertyValue("--top-row-cover")) || 0;
}
