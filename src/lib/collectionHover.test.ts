import { beforeEach, describe, expect, it } from "vitest";
import {
  applySelectionMembership,
  getElementSelectionSummary,
  isElementLitByCollection,
  isRowConnectedToHoveredElement,
  resetCollectionHover,
  setCollectionMemberships,
  setHoveredElement,
  setHoveredCollectionRow,
  setSelectedElements,
} from "./collectionHover";

describe("collection hover", () => {
  beforeEach(() => {
    resetCollectionHover();
    setCollectionMemberships([
      { element_id: 1, tag: "Аниме" },
      { element_id: 1, tag: "Интерфейсы" },
      { element_id: 2, tag: "Аниме" },
    ]);
  });

  it("lights exactly the elements of the chosen collection, and none for Everything", () => {
    setHoveredCollectionRow("tag:Аниме");
    expect([1, 2, 3].map(isElementLitByCollection)).toEqual([true, true, false]);
    setHoveredCollectionRow("tag:Интерфейсы");
    expect([1, 2, 3].map(isElementLitByCollection)).toEqual([true, false, false]);
    // Everything holds every element: lighting the whole feed would say nothing.
    setHoveredCollectionRow("all");
    expect([1, 2, 3].map(isElementLitByCollection)).toEqual([false, false, false]);
    setHoveredCollectionRow(null);
    expect([1, 2, 3].map(isElementLitByCollection)).toEqual([false, false, false]);
  });

  it("ignores rows that are not collections", () => {
    setHoveredCollectionRow("create");
    expect(isElementLitByCollection(1)).toBe(false);
  });

  it("shows the chosen element's collections and Everything as connected", () => {
    setHoveredElement(1);
    expect(["all", "tag:Аниме", "tag:Интерфейсы", "tag:Другое"].map(isRowConnectedToHoveredElement))
      .toEqual([true, true, true, false]);
    setHoveredElement(2);
    expect(isRowConnectedToHoveredElement("tag:Интерфейсы")).toBe(false);
    setHoveredElement(null);
    expect(isRowConnectedToHoveredElement("all")).toBe(false);
  });

  it("follows the memberships of the latest snapshot", () => {
    setHoveredCollectionRow("tag:Интерфейсы");
    setCollectionMemberships([{ element_id: 2, tag: "Интерфейсы" }]);
    expect([1, 2].map(isElementLitByCollection)).toEqual([false, true]);
  });
});

describe("feed selection summary (SPEC_ELEMENT_STATES.md, С6)", () => {
  beforeEach(() => {
    resetCollectionHover();
    setCollectionMemberships([
      { element_id: 1, tag: "Аниме" },
      { element_id: 2, tag: "Аниме" },
      { element_id: 2, tag: "Интерфейсы" },
    ]);
  });

  it("counts the selected elements each collection holds", () => {
    expect(getElementSelectionSummary()).toBeNull();
    setSelectedElements([{ id: 1, slug: "one" }, { id: 2, slug: "two" }]);
    const summary = getElementSelectionSummary()!;
    expect(summary.total).toBe(2);
    expect(summary.slugs).toEqual(["one", "two"]);
    expect(summary.connectedByTag.get("Аниме")).toBe(2);
    expect(summary.connectedByTag.get("Интерфейсы")).toBe(1);
    expect(summary.connectedByTag.get("Музыка")).toBeUndefined();
  });

  it("keeps the same summary object until the selection or memberships change", () => {
    setSelectedElements([{ id: 1, slug: "one" }]);
    const first = getElementSelectionSummary();
    setSelectedElements([{ id: 1, slug: "one" }]);
    expect(getElementSelectionSummary()).toBe(first);
    setCollectionMemberships([{ element_id: 1, tag: "Музыка" }]);
    expect(getElementSelectionSummary()).not.toBe(first);
    expect(getElementSelectionSummary()!.connectedByTag.get("Музыка")).toBe(1);
  });

  it("applies a connect or disconnect to every selected element at once", () => {
    setSelectedElements([{ id: 1, slug: "one" }, { id: 2, slug: "two" }]);
    applySelectionMembership("Интерфейсы", true);
    expect(getElementSelectionSummary()!.connectedByTag.get("Интерфейсы")).toBe(2);
    setHoveredCollectionRow("tag:Интерфейсы");
    expect(isElementLitByCollection(1)).toBe(true);
    applySelectionMembership("Интерфейсы", false);
    expect(getElementSelectionSummary()!.connectedByTag.get("Интерфейсы")).toBeUndefined();
    expect(isElementLitByCollection(2)).toBe(false);
  });

  it("ends with an empty selection", () => {
    setSelectedElements([{ id: 1, slug: "one" }]);
    setSelectedElements([]);
    expect(getElementSelectionSummary()).toBeNull();
  });
});
