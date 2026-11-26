import { describe, expect, it } from "vitest";
import { elementChargeFor, graphPhysics } from "./physics";
import type { GraphCanvasNode } from "./contracts";

function element(degree: number): GraphCanvasNode {
  return {
    id: `element-${degree}`, kind: "element", label: "Element", slug: "element",
    collection_ref: null, element_kind: null, frontmatter_type: null,
    thumbnail: null, preview_manifest: null, degree,
  } as GraphCanvasNode;
}

function collection(): GraphCanvasNode {
  return {
    id: "collection:Design", kind: "collection", label: "Design", slug: null,
    collection_ref: "Design", element_kind: null, frontmatter_type: null,
    thumbnail: null, preview_manifest: null, degree: 4,
  } as GraphCanvasNode;
}

describe("elementChargeFor", () => {
  const physics = graphPhysics(500);

  it("gives an unlinked element less repulsion than a linked one", () => {
    // A linked element is pulled back by its collection; an unlinked one has
    // nothing holding it, so equal repulsion pushed it out until the free area
    // of the library read as empty.
    const linked = Math.abs(elementChargeFor(element(3), physics));
    const alone = Math.abs(elementChargeFor(element(0), physics));
    expect(alone).toBeLessThan(linked);
  });

  it("leaves collections on their own charge", () => {
    expect(elementChargeFor(collection(), physics)).toBe(physics.collectionCharge);
  });

  it("keeps repulsion a repulsion", () => {
    // Sign matters: a positive charge would make elements attract and collapse
    // into a single point.
    expect(elementChargeFor(element(0), physics)).toBeLessThan(0);
    expect(elementChargeFor(element(5), physics)).toBeLessThan(0);
  });
});
