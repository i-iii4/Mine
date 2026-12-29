import { afterEach, describe, expect, it } from "vitest";
import { act } from "@testing-library/react";
import { ELEMENT_VIEW_STORAGE_KEY, getElementView, offersPeekCollapse, openElementView, reloadElementView, setElementView } from "./elementView";
import { peekAreaHoldsWindow } from "./elementPeek";

/// SPEC_ELEMENT_PEEK.md, О1: the open element's view.
describe("elementView", () => {
  afterEach(() => {
    localStorage.removeItem(ELEMENT_VIEW_STORAGE_KEY);
    act(() => reloadElementView());
  });

  it("is Full Page until Peek is chosen, and keeps the choice", () => {
    expect(getElementView()).toBe("full");
    setElementView("peek");
    expect(localStorage.getItem(ELEMENT_VIEW_STORAGE_KEY)).toBe("peek");
    expect(getElementView()).toBe("peek");
  });

  it("re-reads a choice another tab stored and drops an unknown one", () => {
    localStorage.setItem(ELEMENT_VIEW_STORAGE_KEY, "peek");
    reloadElementView();
    expect(getElementView()).toBe("peek");
    localStorage.setItem(ELEMENT_VIEW_STORAGE_KEY, "sideways");
    reloadElementView();
    expect(getElementView()).toBe("full");
  });

  // О9, О16 (user's decisions of 30.10.2026).
  describe("the open element's view", () => {
    const peek = { chosen: "peek" as const, areaHolds: true };

    it("stands an element by Peek in its window while the right part holds it, full page while it does not", () => {
      expect(openElementView(peek)).toBe("peek");
      expect(openElementView({ ...peek, areaHolds: false })).toBe("full");
    });

    it("stands an element by Full page full page at any width", () => {
      expect(openElementView({ chosen: "full", areaHolds: true })).toBe("full");
      expect(openElementView({ chosen: "full", areaHolds: false })).toBe("full");
    });

    it("decides by the right part's width the same with the sidebar beside the feed and over it", () => {
      // Beside the feed the right part is the window less the sidebar; over
      // it (a narrow window, У1) it is the whole window.
      const beside = (window: number, sidebar: number) => openElementView({ ...peek, areaHolds: peekAreaHoldsWindow(window - sidebar) });
      const over = (window: number) => openElementView({ ...peek, areaHolds: peekAreaHoldsWindow(window) });
      expect(beside(829, 360)).toBe("full");
      expect(beside(830, 360)).toBe("full");
      expect(beside(831, 360)).toBe("peek");
      expect(over(469)).toBe("full");
      expect(over(470)).toBe("full");
      expect(over(471)).toBe("peek");
    });

    it("offers the way to the window full page whenever the right part holds it, whatever «Open elements in»", () => {
      expect(offersPeekCollapse({ chosen: "full", areaHolds: true })).toBe(true);
      expect(offersPeekCollapse({ chosen: "full", areaHolds: false })).toBe(false);
      // Peek too narrow for the window: full page, and no way to a window
      // there is no room for.
      expect(offersPeekCollapse({ chosen: "peek", areaHolds: false })).toBe(false);
      // In its window there is no full page to offer it from.
      expect(offersPeekCollapse(peek)).toBe(false);
    });
  });
});
