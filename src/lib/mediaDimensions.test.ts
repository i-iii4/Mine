import { describe, expect, it } from "vitest";
import { getMediaAspectRatio, getMediaDimensionsMap, parseMediaDimensions } from "@/lib/mediaDimensions";

describe("media dimensions of an element", () => {
  it("keeps only positive pairs of numbers", () => {
    const element = { media_dimensions: '{"photo.jpg":[1920,1080],"bad.png":[0,10],"text":"x"}' };
    expect(parseMediaDimensions(element)).toEqual({ "photo.jpg": [1920, 1080] });
    expect(getMediaDimensionsMap(element)).toEqual({ "photo.jpg": [1920, 1080] });
  });

  it("reads nothing from an empty, malformed or useless value", () => {
    expect(parseMediaDimensions({ media_dimensions: null })).toBeNull();
    expect(parseMediaDimensions({ media_dimensions: "{" })).toBeNull();
    expect(parseMediaDimensions({ media_dimensions: '{"a.png":[0,0]}' })).toBeNull();
  });

  it("gives the ratio of a known file and the fallback otherwise", () => {
    const element = { media_dimensions: '{"photo.jpg":[1920,1080]}' };
    expect(getMediaAspectRatio(element, "photo.jpg", "1 / 1")).toBe("1920 / 1080");
    expect(getMediaAspectRatio(element, "other.jpg", "1 / 1")).toBe("1 / 1");
    expect(getMediaAspectRatio(element, null, "16 / 9")).toBe("16 / 9");
  });
});
