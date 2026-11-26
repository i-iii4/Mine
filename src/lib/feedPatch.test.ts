import { describe, expect, it } from "vitest";
import { applyFeedPatch, feedPatchEnd } from "./feedPatch";
import { lightElement } from "@/test/elements";
import type { FeedPatchRow, LightElement } from "@/types";

function element(id: number): LightElement {
  return lightElement({ id, slug: `element-${id}` });
}

function row(id: number, after: number | null, title = "new"): FeedPatchRow {
  return { element: lightElement({ id, slug: `element-${id}`, title }), after };
}

const ids = (list: LightElement[] | null) => list?.map((element) => element.id) ?? null;

describe("feedPatchEnd", () => {
  it("is no element when the list holds the whole feed", () => {
    expect(feedPatchEnd([element(1), element(2)], new Set([2]), false)).toBeNull();
    expect(feedPatchEnd([], new Set(), false)).toBeNull();
  });

  it("is the last element of the list that is not named", () => {
    expect(feedPatchEnd([element(1), element(2), element(3)], new Set([3]), true)).toBe(2);
    expect(feedPatchEnd([element(1), element(2), element(3)], new Set([9]), true)).toBe(3);
  });

  it("cannot be told when the feed has more and every element is named", () => {
    expect(feedPatchEnd([element(1), element(2)], new Set([1, 2]), true)).toBeUndefined();
    expect(feedPatchEnd([], new Set(), true)).toBeUndefined();
  });
});

describe("applyFeedPatch", () => {
  const list = [element(1), element(2), element(3), element(4)];

  it("replaces a named element where it stands", () => {
    const next = applyFeedPatch(list, new Set([2]), [row(2, 1)]);
    expect(ids(next)).toEqual([1, 2, 3, 4]);
    expect(next?.[1]?.title).toBe("new");
    // The elements that were not named are the same objects.
    expect(next?.[0]).toBe(list[0]);
    expect(next?.[2]).toBe(list[2]);
  });

  it("removes a named element the answer does not hold", () => {
    expect(ids(applyFeedPatch(list, new Set([2, 4]), []))).toEqual([1, 3]);
  });

  it("puts a new element before every kept element", () => {
    expect(ids(applyFeedPatch(list, new Set([9]), [row(9, null)]))).toEqual([9, 1, 2, 3, 4]);
  });

  it("moves a named element to the place the answer names", () => {
    expect(ids(applyFeedPatch(list, new Set([1]), [row(1, 3)]))).toEqual([2, 3, 1, 4]);
  });

  it("keeps the order of rows that stand after one element", () => {
    const next = applyFeedPatch(list, new Set([2, 3, 8]), [row(8, null), row(3, 1), row(2, 1), row(7, 4)]);
    expect(ids(next)).toEqual([8, 1, 3, 2, 4, 7]);
  });

  it("fills an empty list", () => {
    expect(ids(applyFeedPatch([], new Set([5, 6]), [row(5, null), row(6, null)]))).toEqual([5, 6]);
  });

  it("refuses a row that names an element the list does not hold", () => {
    expect(applyFeedPatch(list, new Set([9]), [row(9, 77)])).toBeNull();
    // The element it names is itself named, so it is not a kept element.
    expect(applyFeedPatch(list, new Set([2, 9]), [row(9, 2)])).toBeNull();
  });
});
