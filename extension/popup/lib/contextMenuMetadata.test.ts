import { describe, expect, it, vi } from "vitest";

import { applySaveImageContextMenu, applyXPostToPicture } from "./contextMenuMetadata";
import type { PageMetadata } from "./messaging";

function meta(overrides: Partial<PageMetadata> = {}): PageMetadata {
  return {
    url: "https://x.com/previous/status/123",
    title: "Previous tweet",
    description: "",
    image: null,
    author: null,
    ogType: null,
    favicon: null,
    selection: "",
    detectedType: "article",
    isArticle: true,
    ...overrides,
  };
}

describe("context menu metadata overrides", () => {
  it("uses the selected image URL as Source for Save image", () => {
    const metadata = meta();

    applySaveImageContextMenu(
      { srcUrl: "https://pbs.twimg.com/media/image.jpg?format=jpg&name=large" },
      metadata,
    );

    expect(metadata.detectedType).toBe("image");
    expect(metadata.imageToSave).toBe("https://pbs.twimg.com/media/image.jpg?format=jpg&name=large");
    expect(metadata.url).toBe("https://pbs.twimg.com/media/image.jpg?format=jpg&name=large");
  });

  it("clears stale page Source for non-durable image URLs", () => {
    const metadata = meta();

    applySaveImageContextMenu({ srcUrl: "blob:https://x.com/local-image" }, metadata);

    expect(metadata.detectedType).toBe("image");
    expect(metadata.imageToSave).toBe("blob:https://x.com/local-image");
    expect(metadata.url).toBe("");
  });
});

describe("a picture of an X post (SPEC_CLIPPER.md, «Имя картинки из поста X»)", () => {
  const post = "https://x.com/edo_lunardi/status/2126687407684673678";

  it("takes the post's name and author in place of the page's", async () => {
    const metadata = meta({ url: post, title: "Главная / X", author: null, detectedType: "image" });
    const readPostName = vi.fn(async () => "Studio, the app I run my business on");
    await applyXPostToPicture(metadata, readPostName);
    expect(readPostName).toHaveBeenCalledWith(post);
    expect(metadata).toMatchObject({ title: "Studio, the app I run my business on", author: "@edo_lunardi", url: post });
  });

  it("is named @author when the page does not show the post or does not answer", async () => {
    const hidden = meta({ url: post, title: "Главная / X", detectedType: "image" });
    await applyXPostToPicture(hidden, async () => null);
    expect(hidden.title).toBe("@edo_lunardi");
    const silent = meta({ url: post, title: "Главная / X", detectedType: "image" });
    await applyXPostToPicture(silent, async () => { throw new Error("no page"); });
    expect(silent).toMatchObject({ title: "@edo_lunardi", author: "@edo_lunardi" });
  });

  it("keeps the page's name and author for a picture that is no post's", async () => {
    const readPostName = vi.fn(async () => "never asked");
    for (const url of ["https://pbs.twimg.com/profile_banners/1/2/1500x500", "https://shop.example/product", ""]) {
      const metadata = meta({ url, title: "Page title", author: "Page author", detectedType: "image" });
      await applyXPostToPicture(metadata, readPostName);
      expect(metadata).toMatchObject({ url, title: "Page title", author: "Page author" });
    }
    expect(readPostName).not.toHaveBeenCalled();
  });
});
