import type { LightElement } from "@/types";
import type { FontMetricsCacheIdentity } from "@/types/fontMetrics";
import { createFontMetricsCacheIdentity, getFontHash } from "@/lib/fontMetrics";

// The text an element's words are measured for, read once for the element's row
// (SPEC_GRID.md, «Кэш при элементе и продолжение раскладки»). Two readers
// need it of every new row: the layout signature, whose text part it is, and
// the plan of word widths. A row is a value, an element that changes is a new
// object, so the identity read from an object stays true of it while the font
// is the same.

const identities = new WeakMap<LightElement, FontMetricsCacheIdentity>();

/** The font-metrics identity of the row (`createFontMetricsCacheIdentity`),
 *  kept by the row object under the font it was read for. */
export function elementTextIdentity(element: LightElement): FontMetricsCacheIdentity {
  const held = identities.get(element);
  if (held !== undefined && held.fontHash === getFontHash()) return held;
  const identity = createFontMetricsCacheIdentity(element);
  identities.set(element, identity);
  return identity;
}
