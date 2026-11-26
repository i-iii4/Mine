import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import type { LightElement } from "@/types";
import { MeasureFeedElement } from "./MeasureFeedElement";
import { lightElement } from "@/test/elements";

function element(overrides: Partial<LightElement> = {}): LightElement {
  return lightElement({
    id: 1,
    slug: "test-element",
    frontmatter_type: "image",
    element_kind: "media",
    title: "Test Element",
    url: null,
    media_file: "media.mp4",
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: 1920,
    height: 1080,
    author: null,
    body: "",
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    ...overrides,
  });
}

describe("MeasureFeedElement", () => {
  it("does not mount an <img> for image previews", () => {
    const { container } = render(
      <MeasureFeedElement
        element={element({ frontmatter_type: "image", media_file: "photo.jpg" })}
        vaultPath="/tmp/vault"
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("video")).toBeNull();
  });

  it("does not mount a <video> for video previews", () => {
    const { container } = render(
      <MeasureFeedElement
        element={element({ frontmatter_type: "video", media_file: "clip.mp4" })}
        vaultPath="/tmp/vault"
        thumbsRootPath="/tmp/thumbs"
      />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("video")).toBeNull();
  });
});
