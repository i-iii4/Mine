// How the feed shows elements: order, presentation and the parts of an element's
// text (SPEC_FEED_DISPLAY.md).
//
// Shared by the whole feed and every collection of a space, and each space's
// own (Д18): the page names its space as it opens (`showFeedDisplayOf`), and
// the choices are kept between launches under the space's identity. The
// Display panel sets them. Spacing is the app-wide rhythm and lives in
// density.ts.

import { createContext, useSyncExternalStore } from "react";
import type { FeedOrder } from "@/types";

/// The feed's presentation, as code and storage name it; the menu's labels
/// live in one place, `SHOW_CHOICES` in FeedDisplayMenu.tsx
/// (SPEC_FEED_DISPLAY.md, Д10). `elements`: every element shows all its content.
/// `media`: an element with media shows only its media and keeps its text for the
/// lift's caption. An element without media stays as in `elements` in both; each
/// acts on every element alike (SPEC_ELEMENT_UNIFIED.md, Е11).
export type FeedShow = "elements" | "media";

/// The parts of an element's text the feed shows (SPEC_FEED_DISPLAY.md, Д32;
/// SPEC_ELEMENT_UNIFIED.md, Е17): its file name, its heading and text as one
/// part, its author. `show` decides when the text part is seen, these what it
/// is made of. One object per combination (`feedTextParts`), so a value
/// compares by identity and names its combination by `key`.
export interface FeedTextParts {
  readonly name: boolean;
  readonly headingAndText: boolean;
  readonly author: boolean;
  /** The combination's name in memo keys: `n`, `h`, `a` for each part shown. */
  readonly key: string;
}

/// A part's switch, as the Display panel and storage name it.
export type FeedTextPart = "name" | "headingAndText" | "author";

const TEXT_PARTS = new Map<string, FeedTextParts>();

/// The one object of this combination of parts.
export function feedTextParts(parts: { name: boolean; headingAndText: boolean; author: boolean }): FeedTextParts {
  const key = `${parts.name ? "n" : ""}${parts.headingAndText ? "h" : ""}${parts.author ? "a" : ""}`;
  let held = TEXT_PARTS.get(key);
  if (held === undefined) {
    held = Object.freeze({ name: parts.name, headingAndText: parts.headingAndText, author: parts.author, key });
    TEXT_PARTS.set(key, held);
  }
  return held;
}

/// Every part shown: the default (Д32).
export const ALL_FEED_TEXT_PARTS: FeedTextParts = feedTextParts({ name: true, headingAndText: true, author: true });

export interface FeedDisplay {
  sort: FeedOrder;
  show: FeedShow;
  text: FeedTextParts;
}

export const FEED_SORT_STORAGE_KEY = "mine.feed.sort";
export const FEED_SHOW_STORAGE_KEY = "mine.feed.show";
export const FEED_TEXT_STORAGE_KEY = "mine.feed.text";
const FEED_STORAGE_KEYS: readonly string[] = [FEED_SORT_STORAGE_KEY, FEED_SHOW_STORAGE_KEY, FEED_TEXT_STORAGE_KEY];

/// The space on this page, by its identity (`vault_id`), which outlives a move
/// or a renaming of its folder; null until the page has opened one.
let space: string | null = null;

export function feedDisplaySpace(): string | null {
  return space;
}

/// Where the space on this page keeps the choice `key` (Д18).
export function feedDisplayKey(key: string): string {
  return space === null ? key : `${key}:${space}`;
}

/// Whether `key` holds a feed choice, of any space (`settings-changed`).
export function isFeedDisplayKey(key: string): boolean {
  return FEED_STORAGE_KEYS.some((own) => key === own || key.startsWith(`${own}:`));
}

/// A space with no choice of its own reads the one the whole app shared until
/// 29.12.2026, kept under the bare key (Д18).
function readKey(key: string): string | null {
  try {
    return window.localStorage.getItem(feedDisplayKey(key)) ?? window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeKey(key: string, value: string) {
  try {
    window.localStorage.setItem(feedDisplayKey(key), value);
  } catch {
    // Unwritable storage (private mode, quota): the choice lasts this session.
  }
}

/// The stored parts as JSON, `{"name":…,"heading_and_text":…,"author":…}`; a
/// missing, damaged or partial value shows what it does not say (Д32).
function readStoredTextParts(): FeedTextParts {
  const raw = readKey(FEED_TEXT_STORAGE_KEY);
  if (raw === null) return ALL_FEED_TEXT_PARTS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return ALL_FEED_TEXT_PARTS;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return ALL_FEED_TEXT_PARTS;
  const stored = value as Record<string, unknown>;
  const flag = (field: string): boolean => {
    const shown = stored[field];
    return typeof shown === "boolean" ? shown : true;
  };
  return feedTextParts({ name: flag("name"), headingAndText: flag("heading_and_text"), author: flag("author") });
}

function storedTextParts(parts: FeedTextParts): string {
  return JSON.stringify({ name: parts.name, heading_and_text: parts.headingAndText, author: parts.author });
}

/// An unknown or damaged stored value reads as the default (Д18), and so does
/// the retired `mixed` (SPEC_ELEMENT_UNIFIED.md, Е11). The retired `media-only`
/// reads as `media`, which looks the same at rest (Д31). The renamings of
/// 11.11.2026 and 29.12.2026 kept the stored values.
export function readStoredFeedDisplay(): FeedDisplay {
  const sort = readKey(FEED_SORT_STORAGE_KEY) === "oldest" ? "oldest" : "newest";
  const storedShow = readKey(FEED_SHOW_STORAGE_KEY);
  const show: FeedShow = storedShow === "media" || storedShow === "media-only" ? "media" : "elements";
  return { sort, show, text: readStoredTextParts() };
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

/// Switch one part of an element's text on or off (Д32).
export function setFeedTextPart(part: FeedTextPart, shown: boolean) {
  if (current.text[part] === shown) return;
  const text = feedTextParts({ ...current.text, [part]: shown });
  writeKey(FEED_TEXT_STORAGE_KEY, storedTextParts(text));
  publish({ ...current, text });
}

/// Re-read storage: another tab or window chose (`settings-changed`,
/// SPEC_DEEP_AUDIT.md, Е6.7), or a test changed it underneath the module. The
/// same values publish nothing.
export function reloadFeedDisplay() {
  const next = readStoredFeedDisplay();
  if (next.sort === current.sort && next.show === current.show && next.text === current.text) return;
  publish(next);
}

/// The page shows the space `vaultId` now: its own choices from here on (Д18).
/// Called as the space opens, before its first element is read or drawn.
export function showFeedDisplayOf(vaultId: string | null) {
  space = vaultId;
  reloadFeedDisplay();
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

/// The parts of an element's text the feed shows, provided as `FeedShowContext`
/// is: by the feed for its elements, by an element drawn outside it for itself
/// (Д32).
export const FeedTextPartsContext = createContext<FeedTextParts>(ALL_FEED_TEXT_PARTS);

/// The width of the column an element stands in: how much text an element keeps under
/// its media depends on it (SPEC_NARROW_WINDOW.md, У14). The feed provides its
/// column width, an element drawn outside the feed (`StaticElement`) its own width,
/// and the reserved height reads the same number. Null outside both: the element
/// keeps the text of a column at least the feed's minimum wide.
export const ElementColumnWidthContext = createContext<number | null>(null);
