import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LightElement } from "@/types";

const { font } = vi.hoisted(() => ({ font: { hash: "font-a" } }));

// The ledger reads two things of the font metrics: the font's hash and the
// text an element is measured for. Both are stated here, so a test names the
// font and the text itself.
vi.mock("@/lib/fontMetrics", () => ({
  getFontHash: () => font.hash,
  createFontMetricsCacheIdentity: (element: LightElement) => ({
    elementId: element.id,
    fontHash: font.hash,
    textHash: `${element.title}|${element.preview_text}`,
    cacheKey: `${font.hash}:${element.id}:${element.title}|${element.preview_text}`,
    title: element.title ?? "",
    preview: element.preview_text ?? "",
  }),
}));

import { lightElement } from "@/test/elements";
import {
  createWordMetricsLedger,
  planWordMetrics,
  recordWordMetrics,
  type WordMetricsLedger,
} from "./wordMetrics";

function element(id: number, overrides: Partial<LightElement> = {}): LightElement {
  return lightElement({ id, slug: `element-${id}`, title: `Title ${id}`, preview_text: `Text ${id}`, ...overrides });
}

const ids = (elements: readonly LightElement[]) => elements.map((element) => element.id);

/** Plans `elements` and records the widths of every element asked for. */
function measure(ledger: WordMetricsLedger, elements: LightElement[]) {
  const plan = planWordMetrics(ledger, elements);
  recordWordMetrics(ledger, plan, ids(plan.needsCompute));
  return plan;
}

beforeEach(() => {
  font.hash = "font-a";
});

describe("the feed's plan of word widths (SPEC_GRID.md, «Кэш при элементе и продолжение раскладки»)", () => {
  it("asks for every element of a first list, in the feed's order", () => {
    const elements = [element(3), element(1), element(2)];
    const plan = planWordMetrics(createWordMetricsLedger(), elements);
    expect(ids(plan.needsCompute)).toEqual([3, 1, 2]);
    expect(plan.dropped).toEqual([]);
    expect([...plan.cacheKeys.keys()]).toEqual([3, 1, 2]);
  });

  it("asks only for the elements of a page added to the end", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2), element(3)];
    measure(ledger, held);
    const plan = planWordMetrics(ledger, [...held, element(4), element(5)]);
    expect(ids(plan.needsCompute)).toEqual([4, 5]);
    expect(plan.dropped).toEqual([]);
  });

  it("asks for nothing when a row arrives changed with the text it had", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2), element(3)];
    measure(ledger, held);
    const plan = planWordMetrics(ledger, [held[0]!, element(2, { thumbnail: "preview.jpg" }), held[2]!]);
    expect(plan.needsCompute).toEqual([]);
    expect(plan.dropped).toEqual([]);
  });

  it("asks for an element whose text changed and drops the widths held for it", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2), element(3)];
    measure(ledger, held);
    const edited = element(2, { title: "Another title" });
    const plan = planWordMetrics(ledger, [held[0]!, edited, held[2]!]);
    expect(plan.needsCompute).toEqual([edited]);
    expect(plan.dropped).toEqual([2]);
    // Until its widths arrive it is asked for again with every plan.
    const again = planWordMetrics(ledger, [held[0]!, edited, held[2]!, element(4)]);
    expect(ids(again.needsCompute)).toEqual([2, 4]);
    expect(again.dropped).toEqual([]);
  });

  it("keeps asking for the elements not answered yet, in the feed's order", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2), element(3), element(4)];
    const first = planWordMetrics(ledger, held);
    // Only the first two were answered before the list changed.
    recordWordMetrics(ledger, first, [1, 2]);
    const grown = [...held, element(5)];
    const second = planWordMetrics(ledger, grown);
    expect(ids(second.needsCompute)).toEqual([3, 4, 5]);
    // The same list planned again (an effect run twice) asks for the same.
    expect(ids(planWordMetrics(ledger, grown).needsCompute)).toEqual([3, 4, 5]);
    recordWordMetrics(ledger, second, [3, 4, 5]);
    expect(planWordMetrics(ledger, [...grown]).needsCompute).toEqual([]);
  });

  it("drops the widths of an element that left and asks for nothing", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2), element(3)];
    measure(ledger, held);
    const plan = planWordMetrics(ledger, [held[0]!, held[2]!]);
    expect(plan.needsCompute).toEqual([]);
    expect(plan.dropped).toEqual([2]);
    // Back again, it is an element to measure.
    expect(ids(planWordMetrics(ledger, held).needsCompute)).toEqual([2]);
  });

  it("asks for nothing when elements change places", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2), element(3)];
    measure(ledger, held);
    const plan = planWordMetrics(ledger, [held[2]!, held[0]!, held[1]!]);
    expect(plan.needsCompute).toEqual([]);
    expect(plan.dropped).toEqual([]);
  });

  it("takes a row of another element at the same place as an element that left and one that came", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2), element(3)];
    measure(ledger, held);
    const plan = planWordMetrics(ledger, [held[0]!, element(9), held[2]!]);
    expect(ids(plan.needsCompute)).toEqual([9]);
    expect(plan.dropped).toEqual([2]);
  });

  it("asks for every element again under another font", () => {
    const ledger = createWordMetricsLedger();
    const held = [element(1), element(2)];
    measure(ledger, held);
    font.hash = "font-b";
    const plan = planWordMetrics(ledger, [...held, element(3)]);
    expect(ids(plan.needsCompute)).toEqual([1, 2, 3]);
    expect(plan.dropped.sort()).toEqual([1, 2]);
  });

  it("records only the elements of the plan it is given", () => {
    const ledger = createWordMetricsLedger();
    const plan = planWordMetrics(ledger, [element(1)]);
    recordWordMetrics(ledger, plan, [1, 2]);
    expect([...ledger.recorded.keys()]).toEqual([1]);
  });
});
