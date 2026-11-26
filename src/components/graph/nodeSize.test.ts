import { describe, expect, it } from "vitest";
import { graphNodeScreenSize, graphZoomBounds, overlapBeginsAtZoom } from "./nodeSize";
import { ELEMENT_GRAPH_SIZE, GRAPH_NODE_MAX_PX, GRAPH_NODE_MIN_PX } from "./contracts";

describe("graphNodeScreenSize", () => {
  it("is the element's graph size scaled by the camera", () => {
    // Everything else follows from this: an element and a link length share one
    // coordinate system, so their ratio holds without any formula maintaining
    // it.
    expect(graphNodeScreenSize(1)).toBe(ELEMENT_GRAPH_SIZE);
    expect(graphNodeScreenSize(2)).toBe(ELEMENT_GRAPH_SIZE * 2);
    expect(graphNodeScreenSize(1.5) / graphNodeScreenSize(1)).toBeCloseTo(1.5, 5);
  });

  it("stops at the bounds rather than degenerating or swallowing the view", () => {
    expect(graphNodeScreenSize(100)).toBe(GRAPH_NODE_MAX_PX);
    expect(graphNodeScreenSize(0.01)).toBe(GRAPH_NODE_MIN_PX);
  });

  it("treats a nonsense zoom as one", () => {
    expect(graphNodeScreenSize(0)).toBe(ELEMENT_GRAPH_SIZE);
    expect(graphNodeScreenSize(Number.NaN)).toBe(ELEMENT_GRAPH_SIZE);
  });
});

describe("graphZoomBounds", () => {
  it("caps approaching where one element would fill the view", () => {
    expect(graphNodeScreenSize(graphZoomBounds().max)).toBeCloseTo(GRAPH_NODE_MAX_PX, 5);
  });

  it("leaves zooming out open, so a whole library still fits on screen", () => {
    // Past the point where elements stop shrinking they begin to overlap. That is
    // the accepted trade: the alternative is a large graph that can only be
    // panned.
    const bounds = graphZoomBounds();
    expect(bounds.min).toBeLessThan(overlapBeginsAtZoom());
    expect(graphNodeScreenSize(bounds.min)).toBe(GRAPH_NODE_MIN_PX);
  });

  it("names where the overlap begins", () => {
    const zoom = overlapBeginsAtZoom();
    expect(graphNodeScreenSize(zoom)).toBeCloseTo(GRAPH_NODE_MIN_PX, 5);
    // Just above it the element is still scaling with the camera.
    expect(graphNodeScreenSize(zoom * 1.5)).toBeGreaterThan(GRAPH_NODE_MIN_PX);
  });
});
