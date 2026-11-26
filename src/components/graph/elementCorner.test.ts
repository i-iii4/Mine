import { describe, expect, it } from "vitest";
import { elementCornerRadius } from "./canvas";
import {
  ELEMENT_THUMBNAIL_SIZE,
  GRAPH_ELEMENT_RADIUS_MAX_PX,
  GRAPH_NODE_MAX_PX,
} from "./contracts";

describe("elementCornerRadius", () => {
  it("leaves an element at the floor size perfectly square", () => {
    // A radius here is three physical pixels on a retina screen: it reads as a
    // blurred edge, not as rounding.
    expect(elementCornerRadius(ELEMENT_THUMBNAIL_SIZE)).toBe(0);
    expect(elementCornerRadius(ELEMENT_THUMBNAIL_SIZE - 10)).toBe(0);
  });

  it("rounds an element at the ceiling to the radius the design system gives elements", () => {
    // --radius-1, not --radius-2: a fully approached element must not be rounder
    // than an element anywhere else in the interface.
    expect(elementCornerRadius(GRAPH_NODE_MAX_PX)).toBe(GRAPH_ELEMENT_RADIUS_MAX_PX);
  });

  it("appears and disappears continuously, never at a step", () => {
    // Measured across the whole range: the largest change between neighbouring
    // sizes must stay small, or the corner would pop somewhere along the way.
    let previous = elementCornerRadius(ELEMENT_THUMBNAIL_SIZE);
    let largestStep = 0;
    for (let size = ELEMENT_THUMBNAIL_SIZE; size <= GRAPH_NODE_MAX_PX; size += 1) {
      const radius = elementCornerRadius(size);
      largestStep = Math.max(largestStep, Math.abs(radius - previous));
      previous = radius;
    }
    expect(largestStep).toBeLessThan(0.2);
  });

  it("grows with the element", () => {
    expect(elementCornerRadius(40)).toBeLessThan(elementCornerRadius(60));
    expect(elementCornerRadius(60)).toBeLessThan(elementCornerRadius(90));
  });

  it("never exceeds the radius the rest of the interface uses", () => {
    expect(elementCornerRadius(1000)).toBe(GRAPH_ELEMENT_RADIUS_MAX_PX);
  });
});
