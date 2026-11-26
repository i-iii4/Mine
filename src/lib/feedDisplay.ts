// How the feed shows elements: order and presentation (SPEC_FEED_DISPLAY.md).
//
// Shared by the whole feed and every collection, kept between launches in the
// main window. Spacing is the app-wide rhythm and lives in density.ts; the
// Display panel sets order, presentation and spacing.

import { createContext, useSyncExternalStore } from "react";
import type { FeedOrder } from "@/types";

/// The feed's presentation, as code and storage name it; the menu's labels
/// live in one place, `SHOW_CHOICES` in FeedDisplayMenu.tsx
/// (SPEC_FEED_DISPLAY.md, Д10). `elements`: every element shows all its content.
/// `media`: an element with media shows only its media and keeps its text for the
/// lift's caption. `media-only`: the same elements at rest, its text shown
/// nowhere, and no element lifts: hover brings up the top buttons alone (Д31).
/// An element without media stays as in `elements` in every one; each acts on every
/// element alike (SPEC_ELEMENT_UNIFIED.md, Е11).
export type FeedShow = "elements" | "media" | "media-only";

/// Every presentation, for reading a stored one.
const FEED_SHOWS: readonly FeedShow[] = ["elements", "media", "media-only"];

function isFeedShow(value: string | null): value is FeedShow {
  return FEED_SHOWS.some((show) => show === value);
}

export interface FeedDisplay {
  sort: FeedOrder;
  show: FeedShow;
}

export const FEED_SORT_STORAGE_KEY = "mine.feed.sort";
export const FEED_SHOW_STORAGE_KEY = "mine.feed.show";

function readKey(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeKey(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Unwritable storage (private mode, quota): the choice lasts this session.
  }
}

/// An unknown or damaged stored value reads as the default (Д18), and so does
/// the retired `mixed` (SPEC_ELEMENT_UNIFIED.md, Е11). The renaming of 11.11.2026
/// kept the stored values, so a choice made before it reads as it was.
export function readStoredFeedDisplay(): FeedDisplay {
  const sort = readKey(FEED_SORT_STORAGE_KEY) === "oldest" ? "oldest" : "newest";
  const storedShow = readKey(FEED_SHOW_STORAGE_KEY);
  const show: FeedShow = isFeedShow(storedShow) ? storedShow : "elements";
  return { sort, show };
}

let current: FeedDisplay = readStoredFeedDisplay();
const listeners = new Set<() => void>();

function publish(next: FeedDisplay) {
  current = next;
  for (const listener of listeners) listener();
}

export function getFeedDisplay(): FeedDisplay {
  return current;
}

export function setFeedSort(sort: FeedOrder) {
  if (current.sort === sort) return;
  writeKey(FEED_SORT_STORAGE_KEY, sort);
  publish({ ...current, sort });
}

export function setFeedShow(show: FeedShow) {
  if (current.show === show) return;
  writeKey(FEED_SHOW_STORAGE_KEY, show);
  publish({ ...current, show });
}

/// Re-read storage: another tab or window chose (`settings-changed`,
/// SPEC_DEEP_AUDIT.md, Е6.7), or a test changed it underneath the module. The
/// same values publish nothing.
export function reloadFeedDisplay() {
  const next = readStoredFeedDisplay();
  if (next.sort === current.sort && next.show === current.show) return;
  publish(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFeedDisplay(): FeedDisplay {
  return useSyncExternalStore(subscribe, getFeedDisplay, getFeedDisplay);
}

/// The feed's presentation for the elements inside it. An element drawn outside the
/// feed (a hover or search preview, a dragged element) provides the feed's
/// current presentation itself (`StaticElement` in FeedElement.tsx), so it is the same
/// element as in the feed (SPEC_ELEMENT_STATES.md, С10).
export const FeedShowContext = createContext<FeedShow>("elements");

/// The width of the column an element stands in: how much text an element keeps under
/// its media depends on it (SPEC_NARROW_WINDOW.md, У14). The feed provides its
/// column width, an element drawn outside the feed (`StaticElement`) its own width,
/// and the reserved height reads the same number. Null outside both: the element
/// keeps the text of a column at least the feed's minimum wide.
export const ElementColumnWidthContext = createContext<number | null>(null);
