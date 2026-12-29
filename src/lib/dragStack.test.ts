import { describe, expect, it } from "vitest";
import { DRAG_STACK_LAYERS, dragStackLayerBottom, dragViewBottom } from "./dragStack";

/** A stack 240 px wide of elements this tall, the front one first; jsdom lays
 *  nothing out. */
function stack(heights: number[]): HTMLElement {
  const sized = (node: HTMLElement, height: number) => {
    Object.defineProperties(node, { offsetWidth: { value: 240 }, offsetHeight: { value: height } });
    return node;
  };
  const view = sized(document.createElement("div"), heights[0]!);
  heights.forEach((height, index) => {
    const layer = document.createElement("div");
    layer.dataset.feedDragStackLayer = "";
    layer.dataset.feedDragStackLayerIndex = String(index);
    const node = sized(document.createElement("div"), height);
    node.dataset.feedDragStackElement = "";
    layer.append(node);
    view.append(layer);
  });
  return view;
}

/// SPEC_DRAG_ACTIONS.md, ДП8: the caption stands under the whole stack.
describe("where a stack ends", () => {
  it("is the lowest edge of its elements, the front one's when it reaches the lowest", () => {
    expect(dragViewBottom(stack([300, 100, 100]))).toBe(300);
    // 100 px in front, 300 px behind: 6 px higher, turned about the front's middle.
    expect(dragViewBottom(stack([100, 300, 80]))).toBeCloseTo(295.9, 0);
    expect(dragViewBottom(document.createElement("div"))).toBe(0);
  });

  it("follows each layer as the page draws it, corner by corner", () => {
    const front = { width: 240, height: 120 };
    for (const [layer, { y, rotate }] of DRAG_STACK_LAYERS.entries()) {
      // The lower corners, 260 px down, turned about the front one's middle.
      const turn = (rotate * Math.PI) / 180;
      const corners = [0, 240].map((corner) => 60 + y + (corner - 120) * Math.sin(turn) + (260 - 60) * Math.cos(turn));
      expect(dragStackLayerBottom(layer, 260, front)).toBeCloseTo(Math.max(...corners), 5);
    }
  });
});
