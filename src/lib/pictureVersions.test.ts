import { describe, expect, it } from "vitest";
import { elementSlugOfPreviewPath, previewAssetUrl, thumbnailLevelUrl, thumbnailUrl } from "@/lib/assets";
import { elementPicturesVersion, noteSpaceShown } from "@/lib/pictureVersions";

// SPEC_THUMBNAILS.md, «Адрес картинки»: the address of every picture of an
// element moves once its pictures were written again, and no address names two
// versions of a file within a page.

const announce = (slug: string) => {
  window.dispatchEvent(new CustomEvent("thumb:updated", { detail: { payload: { slug, is_text: false } } }));
};

describe("the version of an element's pictures", () => {
  it("leaves the addresses as they were until the pictures change", () => {
    expect(elementPicturesVersion("Elements/Gallery")).toBe("");
    expect(thumbnailUrl("/thumbs", "Elements/Gallery")).toBe("asset://localhost//thumbs/Elements/Gallery.jpg");
  });

  it("moves every address of the element on thumb:updated, and only of that element", () => {
    const before = [
      thumbnailUrl("/thumbs", "Elements/Gallery"),
      thumbnailLevelUrl("/thumbs", "Elements/Gallery", "micro"),
      previewAssetUrl("/thumbs", "Elements/Gallery.jpg"),
      previewAssetUrl("/thumbs", "Elements/Gallery.preview-1.jpg"),
      previewAssetUrl("/thumbs", "Elements/Gallery.preview-4.jpg"),
    ];
    const other = previewAssetUrl("/thumbs", "Elements/Other.preview-1.jpg");

    announce("Elements/Gallery");

    const after = [
      thumbnailUrl("/thumbs", "Elements/Gallery"),
      thumbnailLevelUrl("/thumbs", "Elements/Gallery", "micro"),
      previewAssetUrl("/thumbs", "Elements/Gallery.jpg"),
      previewAssetUrl("/thumbs", "Elements/Gallery.preview-1.jpg"),
      previewAssetUrl("/thumbs", "Elements/Gallery.preview-4.jpg"),
    ];
    after.forEach((address, index) => {
      const previous = before[index] ?? "";
      expect(address).not.toBe(previous);
      expect(address.startsWith(previous)).toBe(true);
    });
    expect(previewAssetUrl("/thumbs", "Elements/Other.preview-1.jpg")).toBe(other);

    announce("Elements/Gallery");
    expect(previewAssetUrl("/thumbs", "Elements/Gallery.preview-1.jpg")).not.toBe(after[3]);
  });

  it("moves every address when the page comes back to a space it showed before", () => {
    noteSpaceShown("/spaces/A/thumbs");
    const first = previewAssetUrl("/spaces/A/thumbs", "Elements/Gallery.preview-2.jpg");
    noteSpaceShown("/spaces/A/thumbs");
    expect(previewAssetUrl("/spaces/A/thumbs", "Elements/Gallery.preview-2.jpg")).toBe(first);

    noteSpaceShown("/spaces/B/thumbs");
    noteSpaceShown("/spaces/A/thumbs");

    expect(previewAssetUrl("/spaces/A/thumbs", "Elements/Gallery.preview-2.jpg")).not.toBe(first);
  });

  it("finds the element of a preview by the name the backend gives it", () => {
    expect(elementSlugOfPreviewPath("Elements/Gallery.jpg")).toBe("Elements/Gallery");
    expect(elementSlugOfPreviewPath("Elements/Gallery.preview-12.jpg")).toBe("Elements/Gallery");
    expect(elementSlugOfPreviewPath("Elements/What does it mean, maybe. Yes.jpg")).toBe("Elements/What does it mean, maybe. Yes");
  });
});
