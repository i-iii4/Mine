import { describe, expect, it } from "vitest";
import {
  MAX_ELEMENT_ASPECT,
  MIN_ELEMENT_ASPECT,
  PROVISIONAL_MEDIA_ASPECT,
  elementAspectCrops,
  clampElementAspect,
  provisionalMediaAspect,
} from "./elementAspect";

describe("provisionalMediaAspect", () => {
  it("takes the shape the row declares, clamped, and the provisional one without it", () => {
    expect(provisionalMediaAspect(600 / 900)).toBe(600 / 900);
    expect(provisionalMediaAspect(10)).toBe(MAX_ELEMENT_ASPECT);
    expect(provisionalMediaAspect(0.1)).toBe(MIN_ELEMENT_ASPECT);
    expect(provisionalMediaAspect(null)).toBe(PROVISIONAL_MEDIA_ASPECT);
  });
});

describe("clampElementAspect", () => {
  it("leaves ordinary photographic shapes untouched", () => {
    // The two shapes that prompted this contract: a portrait clip and a
    // landscape screenshot, both of which used to arrive cropped.
    expect(clampElementAspect(1265 / 1600)).toBeCloseTo(1265 / 1600);
    expect(clampElementAspect(3000 / 2146)).toBeCloseTo(3000 / 2146);
    expect(clampElementAspect(1)).toBe(1);
  });

  it("holds the range boundaries exactly", () => {
    expect(clampElementAspect(MIN_ELEMENT_ASPECT)).toBe(MIN_ELEMENT_ASPECT);
    expect(clampElementAspect(MAX_ELEMENT_ASPECT)).toBe(MAX_ELEMENT_ASPECT);
  });

  it("clamps panoramas and scrolls to the range", () => {
    expect(clampElementAspect(20)).toBe(MAX_ELEMENT_ASPECT);
    expect(clampElementAspect(0.05)).toBe(MIN_ELEMENT_ASPECT);
  });

  it("treats a nonsensical ratio as square rather than propagating it", () => {
    expect(clampElementAspect(0)).toBe(1);
    expect(clampElementAspect(-3)).toBe(1);
    expect(clampElementAspect(Number.NaN)).toBe(1);
    expect(clampElementAspect(Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe("elementAspectCrops", () => {
  it("reports no crop inside the range", () => {
    expect(elementAspectCrops(1265 / 1600)).toBe(false);
    expect(elementAspectCrops(3000 / 2146)).toBe(false);
    expect(elementAspectCrops(MIN_ELEMENT_ASPECT)).toBe(false);
    expect(elementAspectCrops(MAX_ELEMENT_ASPECT)).toBe(false);
  });

  it("reports a crop only outside the range", () => {
    expect(elementAspectCrops(MAX_ELEMENT_ASPECT + 0.01)).toBe(true);
    expect(elementAspectCrops(MIN_ELEMENT_ASPECT - 0.01)).toBe(true);
  });
});
