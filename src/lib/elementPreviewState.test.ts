import { describe, expect, it } from "vitest";
import { elementPreviewState } from "./elementPreviewState";

describe("elementPreviewState (SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Элемент без превью»)", () => {
  const plain = { content_in_cloud: false, preview_unreadable: false };

  it("takes an element without a preview as waiting for it while the preview pass runs", () => {
    expect(elementPreviewState(plain, true)).toBe("pending");
  });

  it("takes the same element as missing once no pass is running", () => {
    expect(elementPreviewState(plain, false)).toBe("missing");
    expect(elementPreviewState({}, false)).toBe("missing");
  });

  it("keeps a broken preview file unreadable whatever the pass is doing", () => {
    const unreadable = { ...plain, preview_unreadable: true };
    expect(elementPreviewState(unreadable, true)).toBe("unreadable");
    expect(elementPreviewState(unreadable, false)).toBe("unreadable");
  });

  it("keeps content held by iCloud pending whatever the pass is doing (SPEC_CLOUD_STORAGE.md, Х6)", () => {
    const inCloud = { ...plain, content_in_cloud: true };
    expect(elementPreviewState(inCloud, true)).toBe("pending");
    expect(elementPreviewState(inCloud, false)).toBe("pending");
  });
});
