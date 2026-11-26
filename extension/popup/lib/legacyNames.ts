// The old names of an element that the clipper still reads and, for a helper
// or a worker of an earlier build, still writes (SPEC_ELEMENT_NAMING.md,
// ЭН5.3, ЭН6.1). Before 26.11.2026 an element was a "block" on the wire of
// the clipper: the Save was `save_block`, the type of a capture `block_type`
// and the count of a collection `block_count`. That is save protocol 1.
// Protocol 2 differs from it only by these names.
//
// The popup and the overlay import this module; the background worker gets
// the same module as `dist/legacy-names.js` (scripts/build-extension.mjs),
// `globalThis.MineLegacyNames`. This is the only code of the clipper that
// names the old words.

/** Whether the transition term of ЭН6.3 lasts: the reflection of
 *  `TRANSITION_OPEN` in mine-core/src/legacy_names.rs (its test compares
 *  them). While it is `true`, the clipper chooses protocol 1 with a helper
 *  that declares no other, and the worker's folder executor still takes it.
 *  Part Ч8 removes it with protocol 1. */
export const TRANSITION_OPEN = true;

/** The folder of elements of a space laid out before the renaming, and the
 *  key of `.mine/layout.json` that names the folder of elements in a layout
 *  an earlier Mine or extension wrote (ЭН5.1, ЭН7). The save core reads both
 *  in the browser folder too; the tests of the folder executor build such a
 *  space with them. */
export const LEGACY_ELEMENTS_DIR = "Cards";
export const LEGACY_LAYOUT_ELEMENTS_KEY = "cards";

/** Save protocol 1, the protocol of the old names. */
export const SAVE_PROTOCOL_1 = 1;

/** The save protocol of this build. */
export const SAVE_PROTOCOL_2 = 2;

/** The Save action of protocol 1, by the action of protocol 2 (ЭН5.3). The
 *  same table as `SAVE_PROTOCOL_1_ACTIONS` in mine-core/src/legacy_names.rs. */
export const SAVE_PROTOCOL_1_ACTIONS: Readonly<Record<string, string>> = {
  save_element: "save_block",
};

/** The fields of protocol 1, by the field of protocol 2 that replaces each
 *  (ЭН5.3): the type of a capture in a Save request, in the record of the
 *  Save journal of `chrome.storage.local` and of the folder executor's
 *  journal, and the count of a collection in a collection list. The same
 *  table as `SAVE_PROTOCOL_1_KEYS` in mine-core/src/legacy_names.rs. */
export const SAVE_PROTOCOL_1_KEYS: Readonly<Record<string, string>> = {
  frontmatter_type: "block_type",
  element_count: "block_count",
};

/** Whether `action` is a Save, in either protocol. */
export function isSaveAction(action: unknown): boolean {
  return action === "save_element" || (TRANSITION_OPEN && action === SAVE_PROTOCOL_1_ACTIONS.save_element);
}

/** Whether `table` has its own entry `key`. */
function has(table: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(table, key);
}

function reversed(table: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(table).map(([key, value]) => [value, key]));
}

/** Whether `value` is an object of JSON, which a name of the protocol may
 *  be a key of; a `Blob` or a handle is not. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** `value` with each key of `keys` renamed at any depth; a key that is
 *  already there under the new name keeps its value, as in Rust. */
function renamedKeys(value: unknown, keys: Readonly<Record<string, string>>): unknown {
  if (Array.isArray(value)) return value.map((item) => renamedKeys(item, keys));
  if (!isPlainRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const name = has(keys, key) ? keys[key]! : key;
    if (name !== key && has(value, name)) continue;
    result[name] = renamedKeys(item, keys);
  }
  return result;
}

/** The top fields that name the protocol: `action` and `save_protocol`. */
function renamedTop(value: unknown, actions: Readonly<Record<string, string>>, from: number, to: number): unknown {
  if (!isPlainRecord(value)) return value;
  const result = { ...value };
  if (typeof result.action === "string" && has(actions, result.action)) result.action = actions[result.action];
  if (result.save_protocol === from) result.save_protocol = to;
  return result;
}

/** A request, journal record or answer of protocol 1 in the names of
 *  protocol 2. A value already in protocol 2 comes back equal. */
export function fromSaveProtocol1<T>(value: T): T {
  return renamedTop(renamedKeys(value, reversed(SAVE_PROTOCOL_1_KEYS)), reversed(SAVE_PROTOCOL_1_ACTIONS),
    SAVE_PROTOCOL_1, SAVE_PROTOCOL_2) as T;
}

/** A request or record of protocol 2 in the names of protocol 1: for a
 *  helper or worker that speaks only protocol 1, and for the fingerprint of
 *  a journal record an earlier build made. */
export function toSaveProtocol1<T>(value: T): T {
  return renamedTop(renamedKeys(value, SAVE_PROTOCOL_1_KEYS), SAVE_PROTOCOL_1_ACTIONS,
    SAVE_PROTOCOL_2, SAVE_PROTOCOL_1) as T;
}

/** Whether `value` holds a name of protocol 1: a request an earlier build
 *  journaled, which speaks protocol 1 whether or not it names it. */
export function hasSaveProtocol1Names(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSaveProtocol1Names);
  if (!isPlainRecord(value)) return false;
  if (value.action === SAVE_PROTOCOL_1_ACTIONS.save_element) return true;
  return Object.entries(value).some(([key, item]) =>
    Object.values(SAVE_PROTOCOL_1_KEYS).includes(key) || hasSaveProtocol1Names(item));
}

/** `value` in the names of `protocol`. */
export function inSaveProtocol<T>(value: T, protocol: number): T {
  return protocol === SAVE_PROTOCOL_1 ? toSaveProtocol1(value) : fromSaveProtocol1(value);
}

/** The module as the worker's scripts see it: `standaloneVault.js` and
 *  `background.js` read the old names through it. */
const workerNames = Object.freeze({
  TRANSITION_OPEN, SAVE_PROTOCOL_1, SAVE_PROTOCOL_2,
  isSaveAction, fromSaveProtocol1, toSaveProtocol1, inSaveProtocol, hasSaveProtocol1Names,
});

declare global {
  var MineLegacyNames: typeof workerNames;
}

globalThis.MineLegacyNames = workerNames;
