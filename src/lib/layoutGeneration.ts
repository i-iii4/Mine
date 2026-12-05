import type { LightElement } from "@/types";
import { parsePreviewManifest } from "@/lib/elementLayout";
import { elementTextIdentity } from "@/lib/elementTextIdentity";

export type LayoutGenerationKey = string;
export type ElementLayoutSignature = string;

/** The two 32-bit halves of a hash. */
type HashPair = readonly [number, number];

const HASH_SEED: HashPair = [0x811c9dc5, 0x9e3779b1];
const HASH_PRIME_1 = 0x01000193;
const HASH_PRIME_2 = 0x85ebca6b;

function hashPair(input: string): HashPair {
  let h1 = HASH_SEED[0];
  let h2 = HASH_SEED[1];
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, HASH_PRIME_1) >>> 0;
    h2 ^= code;
    h2 = Math.imul(h2, HASH_PRIME_2) >>> 0;
  }
  return [h1, h2];
}

function hashText(h1: number, h2: number): string {
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/** Between two parts of a signature: no part holds it. */
const PART_END = "\u0000";

function previewManifestSignature(element: LightElement): string {
  const manifest = parsePreviewManifest(element);
  if (!manifest) return "none";
  return [
    manifest.kind,
    manifest.tiles.length,
    manifest.overflowCount,
    manifest.width ?? "na",
    manifest.height ?? "na",
    manifest.primaryPreviewPath ? "1" : "0",
    manifest.previewWidth ?? "na",
    manifest.previewHeight ?? "na",
    ...manifest.tiles.map((tile) => [
      tile.previewWidth ?? "na", tile.previewHeight ?? "na",
      tile.isVideo, tile.isVideoPoster,
    ].join(":")),
  ].join(":");
}

export function buildElementLayoutSignature(element: LightElement): ElementLayoutSignature {
  // The parts as they are, each ended by a sign none of them holds: the
  // signature is hashed whole, once (`elementLayoutSignatureHash`). The element's
  // title and text enter by the hash of the text its words are measured for
  // (`elementTextIdentity`): the layout reads them through those words alone,
  // and the row's text is then read once for the signature and the measure.
  return [
    `id=${element.id}`,
    `kind=${element.element_kind}`,
    `text=${elementTextIdentity(element).textHash}`,
    `author=${element.author ?? ""}`,
    `url=${element.url ?? ""}`,
    `thumb=${element.thumbnail ?? ""}`,
    `file=${element.media_file ?? ""}`,
    `first=${element.first_image ?? ""}`,
    `urls=${element.media_urls ?? ""}`,
    `dims=${element.media_dimensions ?? ""}`,
    // The row's declared size shapes the envelope of an unmeasured media slot
    // (SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Пропорция конверта из заметки»).
    `size=${element.width ?? ""}x${element.height ?? ""}`,
    `preview=${previewManifestSignature(element)}`,
  ].join(PART_END);
}

/// The hash of a row's layout signature, kept by the row (SPEC_GRID.md, «Кэш
/// при элементе и продолжение раскладки»): a row is a value, an element that
/// changes is a new object, so the signature of an object is computed once.
const signatureHashes = new WeakMap<LightElement, HashPair>();

export function elementLayoutSignatureHash(element: LightElement): HashPair {
  let hash = signatureHashes.get(element);
  if (hash === undefined) {
    hash = hashPair(buildElementLayoutSignature(element));
    signatureHashes.set(element, hash);
  }
  return hash;
}

/**
 * Reads of each row of a page that has arrived what the feed reads of a new
 * row: its content, preview manifest, text identity and signature hash, all
 * kept by the row object. Called in the task the page arrives in, before the
 * list holds the page: the feed's change of list then finds them read and
 * does not read 200 new rows in the same piece of work as the rest of the
 * list (SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты»,
 * 26.11.2026). Reading a row twice reads it once.
 */
export function prepareArrivingElements(rows: readonly LightElement[]): void {
  for (const row of rows) elementLayoutSignatureHash(row);
}

/**
 * The elements' layout signatures folded into one hash in the list's order, with
 * the fold after every element kept: the signature of a list that agrees with
 * this one up to some element goes on from there (`buildFeedSignature`). It
 * depends on the elements alone, not on the width or the presentation they are
 * laid out at.
 */
export interface FeedSignature {
  /** The list the signature is of. */
  readonly elements: readonly LightElement[];
  /** Each element's signature hash, by halves. */
  readonly element1: Uint32Array;
  readonly element2: Uint32Array;
  /** The fold of the first `i` elements at `i`, by halves. */
  readonly fold1: Uint32Array;
  readonly fold2: Uint32Array;
  /** The hash of the whole list, as the generation key writes it. */
  readonly hash: string;
}

/**
 * The signature of `elements`. Given the signature of another list, the elements
 * that are the same objects at the same places are not hashed again, and the
 * fold starts at the first element that differs: a page added to the end folds
 * its own elements alone. The result is the same whatever `previous` is.
 */
export function buildFeedSignature(
  elements: readonly LightElement[],
  previous?: FeedSignature | null,
): FeedSignature {
  const count = elements.length;
  const held = previous?.elements ?? [];
  const shared = Math.min(count, held.length);
  let start = 0;
  while (start < shared && held[start] === elements[start]) start += 1;
  if (previous && start === count && held.length === count) return previous;

  const element1 = new Uint32Array(count);
  const element2 = new Uint32Array(count);
  const fold1 = new Uint32Array(count + 1);
  const fold2 = new Uint32Array(count + 1);
  fold1[0] = HASH_SEED[0];
  fold2[0] = HASH_SEED[1];
  if (previous && start > 0) {
    element1.set(previous.element1.subarray(0, start));
    element2.set(previous.element2.subarray(0, start));
    fold1.set(previous.fold1.subarray(0, start + 1));
    fold2.set(previous.fold2.subarray(0, start + 1));
  }
  for (let index = start; index < count; index += 1) {
    const element = elements[index]!;
    if (previous && index < shared && held[index] === element) {
      element1[index] = previous.element1[index]!;
      element2[index] = previous.element2[index]!;
    } else {
      const hash = elementLayoutSignatureHash(element);
      element1[index] = hash[0];
      element2[index] = hash[1];
    }
    fold1[index + 1] = Math.imul(fold1[index]! ^ element1[index]!, HASH_PRIME_1);
    fold2[index + 1] = Math.imul(fold2[index]! ^ element2[index]!, HASH_PRIME_2);
  }
  return { elements, element1, element2, fold1, fold2, hash: hashText(fold1[count]!, fold2[count]!) };
}

/**
 * The view a feed is laid out in: the route (a collection or a search with its
 * order), the exact column geometry, the gap and the presentation. Every element
 * is laid out anew when it changes; the elements themselves are not in it.
 */
export interface LayoutView {
  routeKey?: string;
  /**
   * Exact masonry column width the layout is computed at. The masonry layout
   * is a pure function of (columnWidth, columnCount, gap, element heights), so
   * keying on the exact column geometry — not the raw parent width — keeps the
   * module-level layout cache alive across sub-column-width resizes (sidebar
   * drag, scrollbar gutter) while never serving a layout built for a different
   * column width.
   */
  columnWidth: number;
  /** Column count the layout is computed at. */
  columnCount: number;
  /** Element gap the layout was computed with (design variants change it). */
  layoutGap?: number;
  /** Element presentation (SPEC_FEED_DISPLAY.md): each has its own heights. */
  show?: string;
  /** The text parts shown, `FeedTextParts.key` (Д32): each choice has its
   *  own heights. */
  textParts?: string;
}

export function buildLayoutViewKey({ routeKey, columnWidth, columnCount, layoutGap, show, textParts }: LayoutView): string {
  return [
    routeKey ?? "__all__",
    `cw=${Math.round(columnWidth)}`,
    `cc=${columnCount}`,
    `gap=${layoutGap ?? 32}`,
    `show=${show ?? "elements"}`,
    `text=${textParts ?? "nha"}`,
  ].join("|");
}

/**
 * Whether `next` is the list of `previous` with elements added to its end: every
 * element of `previous` is in `next` at its place with the same layout signature.
 * The masonry layout of an element depends on the elements before it alone, so such
 * elements keep their places.
 */
export function feedSignatureExtends(previous: FeedSignature, next: FeedSignature): boolean {
  const count = previous.elements.length;
  if (next.elements.length < count) return false;
  return next.fold1[count] === previous.fold1[count] && next.fold2[count] === previous.fold2[count];
}

export function buildLayoutGenerationKey({
  elements,
  signature,
  ...view
}: LayoutView & {
  elements: readonly LightElement[];
  /** The signature of `elements`, when the caller holds it; computed otherwise. */
  signature?: FeedSignature;
}): LayoutGenerationKey {
  return [
    buildLayoutViewKey(view),
    `n=${elements.length}`,
    `sig=${(signature ?? buildFeedSignature(elements)).hash}`,
  ].join("|");
}
