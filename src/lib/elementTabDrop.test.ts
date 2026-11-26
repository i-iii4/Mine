import { describe, expect, it } from "vitest";
import { CONFIRM_ELEMENT_TABS_FROM } from "@/tabbar/constants";
import { asksBeforeOpening, elementTabsOrder } from "./elementTabDrop";

/// SPEC_TABS.md, В86: elements dragged from a tab's page onto its window's bar.
describe("the tabs of dropped elements", () => {
  it("start with the grabbed element, shown, and follow with the rest in the feed's order", () => {
    const feed = ["a", "b", "c", "d", "e"];
    // А, Б, В selected in the feed's order, В grabbed: В, А, Б.
    expect(elementTabsOrder(["c", "a", "b"], feed, "c")).toEqual(["c", "a", "b"]);
    // The feed puts the grabbed element first in the drag, then the selection.
    expect(elementTabsOrder(["d", "e", "b"], feed, "d")).toEqual(["d", "b", "e"]);
    expect(elementTabsOrder(["c"], feed, "c")).toEqual(["c"]);
  });

  it("keep elements the feed does not hold after the ones it does, in their order", () => {
    expect(elementTabsOrder(["x", "b", "y"], ["a", "b"], "y")).toEqual(["y", "b", "x"]);
  });

  it("open one tab for the grabbed element when the drag names no elements, and one per element", () => {
    expect(elementTabsOrder([], ["a"], "z")).toEqual(["z"]);
    expect(elementTabsOrder(["a", "a", "b"], ["a", "b"], "b")).toEqual(["b", "a"]);
  });

  it("ask first from 15 tabs on, the count Firefox asks at", () => {
    expect(CONFIRM_ELEMENT_TABS_FROM).toBe(15);
    expect(asksBeforeOpening(1)).toBe(false);
    expect(asksBeforeOpening(14)).toBe(false);
    expect(asksBeforeOpening(15)).toBe(true);
    expect(asksBeforeOpening(40)).toBe(true);
  });
});
