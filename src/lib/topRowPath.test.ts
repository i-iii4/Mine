import { describe, expect, it } from "vitest";
import { topRowElement, topRowShowsPlace, type TopRowElementView, type TopRowSidebar } from "./topRowPath";

describe("topRowShowsPlace (DESIGN_SYSTEM.md, «Одно название в ряду»; 11.11.2026)", () => {
  it.each<{ sidebar: TopRowSidebar; element: TopRowElementView; shown: boolean }>([
    // No element: the place's name, the sidebar beside the feed or hidden.
    { sidebar: "beside", element: "none", shown: true },
    { sidebar: "hidden", element: "none", shown: true },
    // Full page: the element's name takes the place's room wherever the sidebar
    // stands (SPEC_NARROW_WINDOW.md, У15).
    { sidebar: "beside", element: "full", shown: false },
    { sidebar: "hidden", element: "full", shown: false },
    // The element's window: the row under its scrim is as with no element beside
    // the open sidebar, and names nothing with the sidebar hidden
    // (SPEC_ELEMENT_PEEK.md, О5).
    { sidebar: "beside", element: "window", shown: true },
    { sidebar: "hidden", element: "window", shown: false },
  ])("sidebar $sidebar, element $element: the place shown $shown", ({ shown, ...state }) => {
    expect(topRowShowsPlace(state)).toBe(shown);
  });
});

describe("topRowElement (SPEC_ELEMENT_PEEK.md, О5)", () => {
  it("leaves the element's name out of the row while the element stands in its window", () => {
    expect(topRowElement("element", "peek")).toBeNull();
  });

  it("shows the element full page, and nothing with no element", () => {
    expect(topRowElement("element", "full")).toBe("element");
    expect(topRowElement(null, "full")).toBeNull();
  });
});
