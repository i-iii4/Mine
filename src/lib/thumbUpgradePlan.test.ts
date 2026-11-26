import { describe, expect, it } from "vitest";
import {
  elementThumbKey,
  planThumbUpgrade,
  tilePosterKey,
  type ThumbUpgradeInput,
} from "./thumbUpgradePlan";
import type { TilePosterUpgrade } from "@/lib/commands";

function tile(
  posterName: string,
  mediaPath: string,
  kind: TilePosterUpgrade["kind"] = "video",
): TilePosterUpgrade {
  return { posterName, mediaPath, kind };
}

describe("planThumbUpgrade", () => {
  it("routes an image element to a single image action keyed by slug", () => {
    const input: ThumbUpgradeInput = {
      slug: "sunset",
      mediaPath: "/vault/sunset.webp",
      kind: "image",
    };
    expect(planThumbUpgrade(input)).toEqual([
      { kind: "image", key: elementThumbKey("sunset"), slug: "sunset", mediaPath: "/vault/sunset.webp" },
    ]);
  });

  // Е2.20: the decode hands the media's state back with its picture.
  it("carries the media's state from the request to the action", () => {
    const input: ThumbUpgradeInput = {
      slug: "sunset",
      mediaPath: "/vault/sunset.heic",
      kind: "image",
      revision: "2048:1760000000000000000",
    };
    expect(planThumbUpgrade(input)).toEqual([
      {
        kind: "image",
        key: elementThumbKey("sunset"),
        slug: "sunset",
        mediaPath: "/vault/sunset.heic",
        revision: "2048:1760000000000000000",
      },
    ]);
  });

  it("routes a video element to a single video action keyed by slug", () => {
    const input: ThumbUpgradeInput = {
      slug: "clip",
      mediaPath: "/vault/clip.mp4",
      kind: "video",
    };
    expect(planThumbUpgrade(input)).toEqual([
      { kind: "video", key: elementThumbKey("clip"), slug: "clip", mediaPath: "/vault/clip.mp4" },
    ]);
  });

  it("emits only tile actions when the element media path is empty", () => {
    const posters = [
      tile("a.jpg", "/vault/a.mp4"),
      tile("b.jpg", "/vault/b.avif", "image"),
    ];
    const input: ThumbUpgradeInput = {
      slug: "gallery",
      mediaPath: "",
      kind: "video",
      tilePosters: posters,
    };
    expect(planThumbUpgrade(input)).toEqual([
      { kind: "tile-video", key: tilePosterKey("a.jpg"), slug: "gallery", tile: posters[0] },
      { kind: "tile-image", key: tilePosterKey("b.jpg"), slug: "gallery", tile: posters[1] },
    ]);
  });

  it("emits the element action and every tile action together", () => {
    const posters = [tile("t.jpg", "/vault/t.mp4")];
    const input: ThumbUpgradeInput = {
      slug: "mixed",
      mediaPath: "/vault/mixed.mp4",
      kind: "video",
      tilePosters: posters,
    };
    expect(planThumbUpgrade(input)).toEqual([
      { kind: "video", key: elementThumbKey("mixed"), slug: "mixed", mediaPath: "/vault/mixed.mp4" },
      { kind: "tile-video", key: tilePosterKey("t.jpg"), slug: "mixed", tile: posters[0] },
    ]);
  });

  it("returns no actions when there is neither media nor tiles", () => {
    const input: ThumbUpgradeInput = { slug: "empty", mediaPath: "", kind: "image" };
    expect(planThumbUpgrade(input)).toEqual([]);
  });

  it("derives distinct namespaced keys for element thumbs and tile posters", () => {
    expect(elementThumbKey("x")).toBe("thumb:x");
    expect(tilePosterKey("x")).toBe("tile:x");
    expect(elementThumbKey("x")).not.toBe(tilePosterKey("x"));
  });
});
