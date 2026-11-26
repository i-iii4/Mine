import { describe, expect, it } from "vitest";
import type { LightElement } from "@/types";
import { lightElement } from "@/test/elements";
import { feedElementIds, indexFeed, listGrowth, type FeedIndex } from "./feedIndex";

const row = (id: number, overrides: Partial<LightElement> = {}): LightElement =>
  lightElement({ id, slug: `element-${id}`, ...overrides });

/** The index holds exactly the elements of the list. */
function expectIndexOf(index: FeedIndex, list: LightElement[]): void {
  expect(index.elements).toBe(list);
  expect([...index.ids].sort((a, b) => a - b)).toEqual(list.map((element) => element.id).sort((a, b) => a - b));
  expect(index.bySlug.size).toBe(list.length);
  for (const element of list) expect(index.bySlug.get(element.slug)).toBe(element);
}

// SPEC_GRID.md, «Кэш при элементе и продолжение раскладки».
describe("listGrowth", () => {
  const held = [row(1), row(2), row(3)];

  it("names the rows replaced in place and where the added rows start", () => {
    expect(listGrowth(held, [...held])).toEqual({ replaced: [], from: 3 });
    expect(listGrowth(held, [...held, row(4)])).toEqual({ replaced: [], from: 3 });
    expect(listGrowth(held, [held[0]!, row(2, { title: "Edited" }), held[2]!, row(4)])).toEqual({ replaced: [1], from: 3 });
    expect(listGrowth([], held)).toEqual({ replaced: [], from: 0 });
  });

  it("is null when an element left, changed places or gave its place to another element", () => {
    expect(listGrowth(held, held.slice(0, 2))).toBeNull();
    expect(listGrowth(held, [held[1]!, held[0]!, held[2]!])).toBeNull();
    expect(listGrowth(held, [held[0]!, row(9), held[2]!])).toBeNull();
  });
});

describe("indexFeed", () => {
  const held = [row(1), row(2), row(3)];
  const first = indexFeed(held);

  it("indexes a first list", () => {
    expectIndexOf(first, held);
    expectIndexOf(indexFeed(held, null), held);
  });

  it("keeps the set and the map for a list of the same rows", () => {
    const again = [...held];
    const index = indexFeed(again, first);
    expectIndexOf(index, again);
    expect(index.ids).toBe(first.ids);
    expect(index.bySlug).toBe(first.bySlug);
  });

  it("adds a page and leaves the index before as it was", () => {
    const grown = [...held, row(4), row(5)];
    const index = indexFeed(grown, first);
    expectIndexOf(index, grown);
    expect(index.ids).not.toBe(first.ids);
    expectIndexOf(first, held);
  });

  it("keeps the ids and maps the new row when a row is replaced in place", () => {
    const edited = row(2, { title: "Edited" });
    const next = [held[0]!, edited, held[2]!];
    const index = indexFeed(next, first);
    expectIndexOf(index, next);
    expect(index.ids).toBe(first.ids);
    expect(first.bySlug.get("element-2")).toBe(held[1]);
  });

  it("forgets the slug a renamed element had", () => {
    const renamed = row(2, { slug: "element-2-renamed" });
    const next = [held[0]!, renamed, held[2]!];
    const index = indexFeed(next, first);
    expectIndexOf(index, next);
    expect(index.bySlug.has("element-2")).toBe(false);
  });

  it("gives two elements that exchange their slugs each its own", () => {
    const next = [row(1, { slug: "element-2" }), row(2, { slug: "element-1" }), held[2]!];
    expectIndexOf(indexFeed(next, first), next);
  });

  it("indexes anew when elements left or changed places", () => {
    for (const next of [held.slice(1), [held[2]!, held[0]!, held[1]!], [row(7), row(8)]]) {
      expectIndexOf(indexFeed(next, first), next);
    }
  });

  it("adds page after page, each index reading its own list", () => {
    const base = [row(11), row(12)];
    const firstIndex = indexFeed(base);
    const second = [...base, row(13)];
    const third = [...second, row(14), row(15)];
    const secondIndex = indexFeed(second, firstIndex);
    const thirdIndex = indexFeed(third, secondIndex);
    expectIndexOf(firstIndex, base);
    expectIndexOf(secondIndex, second);
    expectIndexOf(thirdIndex, third);
    expect(secondIndex.ids.has(14)).toBe(false);
    expect(secondIndex.bySlug.get("element-14")).toBeUndefined();
    expect([...secondIndex.bySlug.keys()]).toEqual(["element-11", "element-12", "element-13"]);
    const seen: number[] = [];
    secondIndex.ids.forEach((id) => seen.push(id));
    expect(seen).toEqual([11, 12, 13]);
  });

  it("grows another list out of an index whose rows went on without it", () => {
    const base = [row(21), row(22)];
    const baseIndex = indexFeed(base);
    const one = [...base, row(23)];
    const other = [...base, row(24)];
    const oneIndex = indexFeed(one, baseIndex);
    const otherIndex = indexFeed(other, baseIndex);
    expectIndexOf(oneIndex, one);
    expectIndexOf(otherIndex, other);
    expect(otherIndex.ids.has(23)).toBe(false);
    expect(oneIndex.ids.has(24)).toBe(false);
  });

  it("indexes a page that repeats a held element whole, and leaves the rows as they were", () => {
    const base = [row(31), row(32)];
    const baseIndex = indexFeed(base);
    const repeated = [...base, row(33), row(31, { slug: "element-31-again" })];
    const index = indexFeed(repeated, baseIndex);
    expect(index.ids.has(33)).toBe(true);
    expect(index.bySlug.get("element-31-again")).toBe(repeated[3]);
    expectIndexOf(baseIndex, base);
    const next = [...base, row(34)];
    expectIndexOf(indexFeed(next, baseIndex), next);
  });

  it("gives the feed's own ids of a list it indexed, and reads the others", () => {
    const list = [row(41), row(42)];
    const index = indexFeed(list);
    expect(feedElementIds(list)).toBe(index.ids);
    expect([...feedElementIds([row(43)])]).toEqual([43]);
  });
});

