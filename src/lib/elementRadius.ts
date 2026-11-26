// Element corner rounding, driven from one place.
//
// Scope is deliberate: the setting rounds element frames, the detail metadata panel
// and images shown in an expanded element, but never media inside a feed element. Thumbnails sit edge
// to edge in the grid, where rounded corners read as noise; a single opened
// image is a standalone object and takes the same corner as the element frame.
//
// `--radius-element` is the only input to both, so the setting overrides that token
// on the root node rather than touching components. `--radius-media`, which
// drives feed-element media, is left at its stylesheet value.

import { moveLegacyStorageKey } from "./legacyNames";

export type ElementRadius = 0 | 4;

export const ELEMENT_RADIUS_STORAGE_KEY = "mine.elementRadius";

/// Available steps. `0` is the design-system default — square elements.
export const ELEMENT_RADIUS_OPTIONS: readonly ElementRadius[] = [0, 4];

const DEFAULT_ELEMENT_RADIUS: ElementRadius = 0;

function isElementRadius(value: number): value is ElementRadius {
  return (ELEMENT_RADIUS_OPTIONS as readonly number[]).includes(value);
}

export function getStoredElementRadius(): ElementRadius {
  if (typeof window === "undefined") return DEFAULT_ELEMENT_RADIUS;
  moveLegacyStorageKey(ELEMENT_RADIUS_STORAGE_KEY);
  const raw = Number(window.localStorage.getItem(ELEMENT_RADIUS_STORAGE_KEY));
  // The rounded step was 3px until 06.10.2026; an element rounded then keeps its
  // rounding at the current step.
  if (raw === 3) return 4;
  return isElementRadius(raw) ? raw : DEFAULT_ELEMENT_RADIUS;
}

export function applyElementRadius(radius: ElementRadius) {
  localStorage.setItem(ELEMENT_RADIUS_STORAGE_KEY, String(radius));
  const root = document.documentElement;
  if (radius === DEFAULT_ELEMENT_RADIUS) {
    // Leave the token to the stylesheet so the default stays a single source.
    root.style.removeProperty("--radius-element");
    return;
  }
  root.style.setProperty("--radius-element", `${radius}px`);
}
