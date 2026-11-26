// The old names of an element that the page and the settings window still
// read (SPEC_ELEMENT_NAMING.md, ЭН5.2, ЭН6.1). Before 26.11.2026 the entity
// was a "card" in the code, and two settings of every window were stored
// under keys with that word. A key written by that version may stay in
// localStorage for years, so its reading is never removed (ЭН6.2).

/** The localStorage keys of the version before the renaming, by the key
 *  that replaces each. */
export const LEGACY_STORAGE_KEYS: Readonly<Record<string, string>> = {
  // The corner rounding of elements (`elementRadius.ts`), ЭН5.2.
  "mine.elementRadius": "mine.cardRadius",
  // The view an element opens in, Full page or Peek (`elementView.ts`), ЭН5.2.
  "mine.detail.elementView": "mine.detail.cardView",
};

/**
 * Moves the value of the old key of `key` under `key` (ЭН5.2): when `key`
 * holds nothing and its old key holds a value, the value is written under
 * `key` and the old key is removed. Two windows doing it at once write the
 * same value. Storage that cannot be read or written is left as it is: the
 * setting then reads its default, as without the old key.
 */
export function moveLegacyStorageKey(key: string, storage: Storage = window.localStorage): void {
  const legacy = LEGACY_STORAGE_KEYS[key];
  if (legacy === undefined) return;
  try {
    if (storage.getItem(key) !== null) return;
    const value = storage.getItem(legacy);
    if (value === null) return;
    storage.setItem(key, value);
    storage.removeItem(legacy);
  } catch {
    // Unreadable or unwritable storage (private mode, quota): nothing moves.
  }
}

/** The folder of elements of a space laid out before the renaming
 *  (SPEC_ELEMENT_NAMING.md, ЭН7). The app moves it to `Elements/` once; a
 *  tab saved before the move may still name an element by a path in it, and
 *  the backend finds the element in its new place (ЭН5.4). */
export const LEGACY_ELEMENTS_DIR = "Cards";
