import { describe, expect, it, vi } from "vitest";
import type { LightElement } from "@/types";
import { indexedElement, lightElement } from "@/test/elements";
import {
  isDropOnSourceCollection,
  lightElementFromIndexed,
  resolveElementDragElements,
  resolveElementDragSlugs,
  uniqueDragElements,
  uniqueDragSlugs,
  type ElementDragData,
} from "./elementDrag";

function element(slug: string): LightElement {
  return lightElement({
    id: slug.length,
    slug,
    element_kind: "media",
    frontmatter_type: "image",
    title: slug,
    media_file: `${slug}.jpg`,
    width: 100,
    height: 100,
  });
}

describe("element drag helpers", () => {
  it("deduplicates drag slugs while preserving order", () => {
    expect(uniqueDragSlugs(["alpha", "beta", "alpha", "", "gamma"])).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
  });

  it("deduplicates drag elements by slug while preserving order", () => {
    const alpha = element("alpha");
    const beta = element("beta");
    expect(uniqueDragElements([alpha, beta, { ...alpha, id: 99 }])).toEqual([alpha, beta]);
  });

  it("resolves group drag slugs from draggable data before the active id", () => {
    const data: Partial<ElementDragData> = {
      type: "element",
      slug: "alpha",
      dragSlugs: ["alpha", "beta", "alpha"],
    };
    expect(resolveElementDragSlugs("alpha", data)).toEqual(["alpha", "beta"]);
  });

  it("resolves group drag preview elements from draggable data", () => {
    const alpha = element("alpha");
    const beta = element("beta");
    const data: Partial<ElementDragData> = {
      type: "element",
      slug: "alpha",
      element: alpha,
      dragElements: [alpha, beta, alpha],
    };
    expect(resolveElementDragElements("alpha", data, [])).toEqual([alpha, beta]);
  });

  it("knows an element dropped back on the collection whose row it came from", () => {
    const fromAlpha: Partial<ElementDragData> = { type: "element", slug: "alpha", sourceTag: "alpha-tag" };
    expect(isDropOnSourceCollection(fromAlpha, "tag:alpha-tag")).toBe(true);
    expect(isDropOnSourceCollection(fromAlpha, "tag:beta-tag")).toBe(false);
    expect(isDropOnSourceCollection(fromAlpha, "create-channel")).toBe(false);
    // A feed element and an element from Everything name no collection.
    expect(isDropOnSourceCollection({ type: "element", slug: "alpha" }, "tag:alpha-tag")).toBe(false);
    expect(isDropOnSourceCollection(undefined, "tag:alpha-tag")).toBe(false);
  });

  it("gives an element read in full the feed's shape", () => {
    const full = indexedElement({
      id: 5,
      slug: "alpha",
      element_kind: "media",
      frontmatter_type: "image",
      title: "alpha",
      media_file: "alpha.jpg",
      width: 100,
      height: 100,
      tags: ["alpha-tag", "beta-tag"],
    });
    const light = lightElementFromIndexed(full);
    expect(light.collections).toEqual(["alpha-tag", "beta-tag"]);
    expect(light.search_match).toBeNull();
    expect(light.slug).toBe("alpha");
  });

  it("can carry a clear-selection callback for ungrouped drags", () => {
    const clearSelectionOnDragStart = vi.fn();
    const data: Partial<ElementDragData> = {
      type: "element",
      slug: "alpha",
      clearSelectionOnDragStart,
    };
    data.clearSelectionOnDragStart?.();
    expect(clearSelectionOnDragStart).toHaveBeenCalledOnce();
  });
});
