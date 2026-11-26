import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LightElement } from "@/types";

const { font, reads } = vi.hoisted(() => ({ font: { hash: "font-a" }, reads: { count: 0 } }));

vi.mock("@/lib/fontMetrics", () => ({
  getFontHash: () => font.hash,
  createFontMetricsCacheIdentity: (element: LightElement) => {
    reads.count += 1;
    return {
      elementId: element.id,
      fontHash: font.hash,
      textHash: `${element.title}|${element.preview_text}`,
      cacheKey: `${font.hash}:${element.id}:${element.title}|${element.preview_text}`,
      title: element.title ?? "",
      preview: element.preview_text ?? "",
    };
  },
}));

import { lightElement } from "@/test/elements";
import { elementTextIdentity } from "./elementTextIdentity";

beforeEach(() => {
  font.hash = "font-a";
  reads.count = 0;
});

// SPEC_GRID.md, «Кэш при элементе и продолжение раскладки».
describe("elementTextIdentity", () => {
  it("reads a row's text once under one font", () => {
    const element = lightElement({ id: 1, title: "Title", preview_text: "Text" });
    const identity = elementTextIdentity(element);
    expect(elementTextIdentity(element)).toBe(identity);
    expect(reads.count).toBe(1);
    expect(identity.cacheKey).toBe("font-a:1:Title|Text");
  });

  it("reads a changed row anew and leaves the row it replaced as it was", () => {
    const element = lightElement({ id: 1, title: "Title", preview_text: "Text" });
    const before = elementTextIdentity(element);
    const changed = { ...element, preview_text: "Other text" };
    expect(elementTextIdentity(changed).textHash).toBe("Title|Other text");
    expect(elementTextIdentity(element)).toBe(before);
    expect(reads.count).toBe(2);
  });

  it("reads the same row again under another font", () => {
    const element = lightElement({ id: 1, title: "Title", preview_text: "Text" });
    elementTextIdentity(element);
    font.hash = "font-b";
    expect(elementTextIdentity(element).cacheKey).toBe("font-b:1:Title|Text");
    expect(elementTextIdentity(element).fontHash).toBe("font-b");
    expect(reads.count).toBe(2);
  });
});
