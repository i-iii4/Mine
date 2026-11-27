import { describe, expect, it } from "vitest";

import { MAX_PREVIEW_MISSES, notePreviewLoaded, notePreviewMiss, previewAddress, previewGivenUp } from "./previewMisses";

// SPEC_THUMBNAILS.md, «Предел повторов отсутствующего файла» (26.11.2026).
describe("the failed loads of a preview address", () => {
  it("count one address whatever marks defeat the cache", () => {
    expect(previewAddress("asset://localhost/thumbs/a.jpg?v=3&retry=2")).toBe("asset://localhost/thumbs/a.jpg");
    for (let miss = 1; miss < MAX_PREVIEW_MISSES; miss += 1) {
      notePreviewMiss(`asset://localhost/thumbs/a.jpg?v=${miss}`);
      expect(previewGivenUp("asset://localhost/thumbs/a.jpg")).toBe(false);
    }
    notePreviewMiss("asset://localhost/thumbs/a.jpg?retry=1");
    expect(previewGivenUp("asset://localhost/thumbs/a.jpg?v=9")).toBe(true);
    expect(previewGivenUp("asset://localhost/thumbs/b.jpg")).toBe(false);
  });

  it("forget an address that loaded", () => {
    for (let miss = 0; miss < MAX_PREVIEW_MISSES; miss += 1) notePreviewMiss("asset://localhost/thumbs/c.jpg");
    notePreviewLoaded("asset://localhost/thumbs/c.jpg?v=2");
    expect(previewGivenUp("asset://localhost/thumbs/c.jpg")).toBe(false);
  });
});
