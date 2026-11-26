import type { LightElement } from "@/types";
import { elementTextIdentity } from "@/lib/elementTextIdentity";
import { getFontHash } from "@/lib/fontMetrics";
import { listGrowth } from "./feedIndex";

// Which elements of the feed wait for the widths of their words (SPEC_GRID.md,
// «Кэш при элементе и продолжение раскладки»).
//
// An element is measured again only when it is new to the feed or the text the
// worker measures changed. The plan for a new list looks only at the elements
// that are new objects: an element that did not change stays the same object
// (`reconcileElements`), so what was decided for it stands. The whole list is
// read only when elements left it or changed places, and under a new font.

/// The text an element's widths are measured for, kept by the element's row.
function cacheKeyOf(element: LightElement): string {
  return elementTextIdentity(element).cacheKey;
}

/// What the feed knows of its elements' word widths between two lists.
export interface WordMetricsLedger {
  /// The list the ledger was last planned for.
  elements: readonly LightElement[];
  /// The font the ledger was last planned under.
  fontHash: string | null;
  /// The text the widths held for an element were measured for, by element id.
  recorded: Map<number, string>;
  /// Places in `elements` of the elements asked for and not answered yet, in order.
  waiting: number[];
}

export function createWordMetricsLedger(): WordMetricsLedger {
  return { elements: [], fontHash: null, recorded: new Map(), waiting: [] };
}

export interface WordMetricsPlan {
  /// The elements to measure, in the feed's order.
  needsCompute: LightElement[];
  /// The text each of them is measured for, by element id.
  cacheKeys: Map<number, string>;
  /// Elements whose held widths no longer apply: the element left the feed or its
  /// text changed.
  dropped: number[];
}

/// The places of `elements` to measure when `elements` is the ledger's list with
/// elements replaced in place and elements added at its end; null when elements left
/// the list or changed places.
function planGrownList(
  ledger: WordMetricsLedger,
  elements: readonly LightElement[],
  fontHash: string,
  dropped: number[],
): number[] | null {
  const growth = ledger.fontHash === fontHash ? listGrowth(ledger.elements, elements) : null;
  if (growth === null) return null;
  const fresh = [...growth.replaced];
  for (let index = growth.from; index < elements.length; index += 1) fresh.push(index);

  const replaced = new Set(fresh);
  const waiting = ledger.waiting.filter((index) => {
    if (replaced.has(index)) return false;
    const element = elements[index]!;
    return ledger.recorded.get(element.id) !== cacheKeyOf(element);
  });
  for (const index of fresh) {
    const element = elements[index]!;
    const held = ledger.recorded.get(element.id);
    if (held === cacheKeyOf(element)) continue;
    if (held !== undefined) {
      ledger.recorded.delete(element.id);
      dropped.push(element.id);
    }
    waiting.push(index);
  }
  return waiting.sort((a, b) => a - b);
}

/// The places of `elements` to measure, read from every element of the list.
function planWholeList(
  ledger: WordMetricsLedger,
  elements: readonly LightElement[],
  dropped: number[],
): number[] {
  const waiting: number[] = [];
  const current = new Map<number, string>();
  elements.forEach((element, index) => {
    const cacheKey = cacheKeyOf(element);
    current.set(element.id, cacheKey);
    if (ledger.recorded.get(element.id) !== cacheKey) waiting.push(index);
  });
  for (const [id, cacheKey] of [...ledger.recorded]) {
    if (current.get(id) !== cacheKey) {
      ledger.recorded.delete(id);
      dropped.push(id);
    }
  }
  return waiting;
}

/// What to measure for `elements`, and which held widths to drop. Moves the
/// ledger to `elements`.
export function planWordMetrics(
  ledger: WordMetricsLedger,
  elements: readonly LightElement[],
): WordMetricsPlan {
  const fontHash = getFontHash();
  const dropped: number[] = [];
  const waiting = planGrownList(ledger, elements, fontHash, dropped)
    ?? planWholeList(ledger, elements, dropped);
  ledger.elements = elements;
  ledger.fontHash = fontHash;
  ledger.waiting = waiting;
  const needsCompute = waiting.map((index) => elements[index]!);
  return {
    needsCompute,
    cacheKeys: new Map(needsCompute.map((element) => [element.id, cacheKeyOf(element)])),
    dropped,
  };
}

/// The widths of the elements `ids` of `plan` arrived: the ledger holds them for
/// the text they were asked for.
export function recordWordMetrics(
  ledger: WordMetricsLedger,
  plan: WordMetricsPlan,
  ids: Iterable<number>,
): void {
  for (const id of ids) {
    const cacheKey = plan.cacheKeys.get(id);
    if (cacheKey !== undefined) ledger.recorded.set(id, cacheKey);
  }
}
