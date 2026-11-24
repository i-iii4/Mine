import { describe, expect, it } from "vitest";
import { boxWithin, firstVisibleRowIndex, panelRowCameIntoView, panelRowsPlace, type PanelBox } from "./detailPanelRows";

// SPEC_KEYBOARD.md, «Списки карточек открытой карточки», СК2 and СК4.

function box(left: number, top: number, right: number, bottom: number): PanelBox {
  return { left, top, right, bottom };
}

const TEXT = box(100, 50, 700, 400);

describe("where the card's list stands against its text (СК2)", () => {
  it("is beside the text when its first row starts where the text ends across", () => {
    expect(panelRowsPlace(TEXT, box(740, 100, 1040, 140))).toBe("beside");
  });

  it("is beside a short text even though its rows stand lower than the text's end", () => {
    expect(panelRowsPlace(box(100, 50, 700, 90), box(740, 300, 1040, 340))).toBe("beside");
  });

  it("is under the text when its first row starts where the text ends down", () => {
    expect(panelRowsPlace(TEXT, box(100, 430, 700, 470))).toBe("below");
  });

  it("counts an edge a fraction of a pixel off as touching", () => {
    expect(panelRowsPlace(TEXT, box(100, 399.5, 700, 439.5))).toBe("below");
    expect(panelRowsPlace(TEXT, box(699.5, 100, 999.5, 140))).toBe("beside");
  });

  it("is neither when the row overlaps the text", () => {
    expect(panelRowsPlace(TEXT, box(300, 200, 600, 240))).toBeNull();
  });
});

describe("the first visible row (СК4)", () => {
  const VIEW = box(0, 0, 400, 200);
  const rows = (tops: number[]) => tops.map((top) => box(0, top, 400, top + 40));

  it("is the first row seen whole", () => {
    expect(firstVisibleRowIndex(rows([-60, -20, 20, 60]), VIEW)).toBe(2);
  });

  it("is the first row seen in part when none is seen whole", () => {
    expect(firstVisibleRowIndex([box(0, -20, 400, 300), box(0, 300, 400, 600)], VIEW)).toBe(0);
    expect(firstVisibleRowIndex([box(0, -400, 400, -100), box(0, 150, 400, 260)], VIEW)).toBe(1);
  });

  it("is the first row when no row is seen at all", () => {
    expect(firstVisibleRowIndex(rows([300, 340]), VIEW)).toBe(0);
  });

  it("whole means inside the view, edges a fraction off included", () => {
    expect(boxWithin(box(0, -0.5, 400, 39.5), VIEW)).toBe(true);
    expect(boxWithin(box(0, 170, 400, 210), VIEW)).toBe(false);
  });
});

describe("a row coming into view from below (СК4, СК6)", () => {
  it("has come in once its bottom is no lower than the view's, a fraction of a pixel included", () => {
    expect(panelRowCameIntoView(12)).toBe(false);
    expect(panelRowCameIntoView(0.75)).toBe(true);
    expect(panelRowCameIntoView(0)).toBe(true);
    expect(panelRowCameIntoView(-300)).toBe(true);
  });
});
