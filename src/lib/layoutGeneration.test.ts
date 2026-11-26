import { describe, expect, it } from "vitest";
import type { LightElement } from "@/types";
import {
  elementLayoutSignatureHash,
  buildElementLayoutSignature,
  buildFeedSignature,
  buildLayoutGenerationKey,
} from "./layoutGeneration";
import { getMasonryColumnCount, getMasonryColumnWidth } from "./masonryLayout";
import { lightElement } from "@/test/elements";

function makeElement(id: number, overrides: Partial<LightElement> = {}): LightElement {
  return lightElement({
    id,
    slug: `element-${id}`,
    frontmatter_type: "article",
    title: `Element ${id}`,
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: `Body text for element ${id}`,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    ...overrides,
  });
}

function generationKey(elements: LightElement[], parentWidth = 1200): string {
  return buildLayoutGenerationKey({
    elements,
    routeKey: "__all__",
    columnWidth: getMasonryColumnWidth(parentWidth, 220, 32),
    columnCount: getMasonryColumnCount(parentWidth, 220, 32),
  });
}

it("invalidates layout for artifact and tile geometry without source-size changes", () => {
  const manifest = { kind: "image", primary_preview_path: "photo.jpg", width: null,
    height: null, preview_width: 480, preview_height: 640, overflow_count: 0,
    tiles: [{ source_path: "photo.jpg", preview_path: "tile.jpg", preview_width: 480,
      preview_height: 640, is_video: false }] };
  const original = makeElement(1, { preview_manifest: JSON.stringify(manifest) });
  const resized = { ...original, preview_manifest: JSON.stringify({ ...manifest, preview_height: 480 }) };
  const tileResized = { ...original, preview_manifest: JSON.stringify({ ...manifest,
    tiles: [{ ...manifest.tiles[0], preview_height: 480 }] }) };
  expect(generationKey([original])).not.toBe(generationKey([resized]));
  expect(generationKey([original])).not.toBe(generationKey([tileResized]));
});

describe("buildElementLayoutSignature", () => {
  it("changes when preview manifest kind changes", () => {
    const base = makeElement(1, {
      preview_manifest: JSON.stringify({
        kind: "image",
        primary_preview_path: "element-1.jpg",
        width: 480,
        height: 480,
        tiles: [],
        overflow_count: 0,
      }),
    });
    const changed = makeElement(1, {
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "element-1.jpg",
        width: 480,
        height: 480,
        tiles: [
          { source_path: "a.jpg", preview_path: "a.jpg", width: 480, height: 480, is_video: false, is_video_poster: false },
          { source_path: "b.jpg", preview_path: "b.jpg", width: 480, height: 480, is_video: false, is_video_poster: false },
        ],
        overflow_count: 0,
      }),
    });

    expect(buildElementLayoutSignature(base)).not.toBe(buildElementLayoutSignature(changed));
  });

  it("changes when title or body changes", () => {
    const base = makeElement(1);
    expect(buildElementLayoutSignature(base)).not.toBe(
      buildElementLayoutSignature(makeElement(1, { title: "Changed" })),
    );
    expect(buildElementLayoutSignature(base)).not.toBe(
      buildElementLayoutSignature(makeElement(1, { body: "Updated body" })),
    );
  });
});

describe("buildLayoutGenerationKey", () => {
  it("changes when preview manifest tile count changes at same element id", () => {
    const oneTile = makeElement(1, {
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "element-1.jpg",
        width: 480,
        height: 480,
        tiles: [
          { source_path: "a.jpg", preview_path: "a.jpg", width: 480, height: 480, is_video: false, is_video_poster: false },
        ],
        overflow_count: 0,
      }),
    });
    const twoTiles = makeElement(1, {
      preview_manifest: JSON.stringify({
        kind: "composite",
        primary_preview_path: "element-1.jpg",
        width: 480,
        height: 480,
        tiles: [
          { source_path: "a.jpg", preview_path: "a.jpg", width: 480, height: 480, is_video: false, is_video_poster: false },
          { source_path: "b.jpg", preview_path: "b.jpg", width: 480, height: 480, is_video: false, is_video_poster: false },
        ],
        overflow_count: 0,
      }),
    });

    expect(generationKey([oneTile])).not.toBe(generationKey([twoTiles]));
  });

  it("changes when author changes at same element id", () => {
    expect(generationKey([makeElement(1, { author: "A" })])).not.toBe(
      generationKey([makeElement(1, { author: "B" })]),
    );
  });

  it("changes with the presentation, so the cache never serves another one's heights (SPEC_FEED_DISPLAY.md, Д15)", () => {
    const elements = [makeElement(1), makeElement(2)];
    const keyFor = (show: "elements" | "media" | undefined) => buildLayoutGenerationKey({
      elements,
      routeKey: "__all__",
      columnWidth: getMasonryColumnWidth(1200, 220, 32),
      columnCount: getMasonryColumnCount(1200, 220, 32),
      layoutGap: 32,
      show,
    });
    expect(keyFor("media")).not.toBe(keyFor("elements"));
    // Elements is the default presentation: an unset one is the same layout.
    expect(keyFor(undefined)).toBe(keyFor("elements"));
  });
});

// SPEC_GRID.md, «Кэш при элементе и продолжение раскладки».
describe("buildFeedSignature", () => {
  const list = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => makeElement(from + index, { preview_text: `Text ${from + index}` }));

  it("is the same whether folded anew or continued from another list's", () => {
    const base = list(1, 60);
    const held = buildFeedSignature(base);
    const changed = makeElement(20, { title: "Changed" });
    const lists: LightElement[][] = [
      [...base, ...list(100, 25)],
      base.map((element) => (element.id === 20 ? changed : element)),
      base.filter((element) => element.id !== 7),
      [base[3]!, ...base.slice(0, 3), ...base.slice(4)],
      base.slice(0, 10),
      [],
      list(500, 5),
    ];
    for (const elements of lists) {
      const continued = buildFeedSignature(elements, held);
      const anew = buildFeedSignature(elements);
      expect(continued.hash).toBe(anew.hash);
      expect(continued.elements).toBe(elements);
      expect([...continued.element1]).toEqual([...anew.element1]);
      expect([...continued.element2]).toEqual([...anew.element2]);
      expect([...continued.fold1]).toEqual([...anew.fold1]);
      expect([...continued.fold2]).toEqual([...anew.fold2]);
      // A signature continued twice is still the list's own.
      expect(buildFeedSignature(base, continued).hash).toBe(held.hash);
    }
  });

  it("is the signature it was given for a list of the same elements", () => {
    const base = list(1, 30);
    const held = buildFeedSignature(base);
    expect(buildFeedSignature([...base], held)).toBe(held);
  });

  it("differs when an element changes, leaves, arrives or changes places", () => {
    const base = list(1, 30);
    const hash = buildFeedSignature(base).hash;
    const others = [
      base.map((element) => (element.id === 5 ? makeElement(5, { preview_text: "Other text" }) : element)),
      base.slice(1),
      [...base, makeElement(99)],
      [base[1]!, base[0]!, ...base.slice(2)],
    ];
    for (const elements of others) expect(buildFeedSignature(elements).hash).not.toBe(hash);
  });

  it("hashes a row once, and a changed row anew", () => {
    const element = makeElement(1);
    expect(elementLayoutSignatureHash(element)).toBe(elementLayoutSignatureHash(element));
    expect(elementLayoutSignatureHash({ ...element })).toEqual(elementLayoutSignatureHash(element));
    expect(elementLayoutSignatureHash({ ...element, author: "Someone" })).not.toEqual(elementLayoutSignatureHash(element));
  });

  it("tells apart two rows whose neighbouring fields share their letters", () => {
    const first = makeElement(1, { title: "ab", author: "c" });
    const second = makeElement(1, { title: "a", author: "bc" });
    expect(buildElementLayoutSignature(first)).not.toBe(buildElementLayoutSignature(second));
  });
});

describe("the generation key and the list's signature", () => {
  const elements = [makeElement(1), makeElement(2), makeElement(3)];
  const keyAt = (parentWidth: number, signature?: ReturnType<typeof buildFeedSignature>) => buildLayoutGenerationKey({
    elements,
    signature,
    routeKey: "__all__",
    columnWidth: getMasonryColumnWidth(parentWidth, 220, 32),
    columnCount: getMasonryColumnCount(parentWidth, 220, 32),
  });

  it("is the same with the signature handed in and computed", () => {
    expect(keyAt(1200, buildFeedSignature(elements))).toBe(keyAt(1200));
  });

  it("keeps the elements' part for another width: only the columns' part changes", () => {
    const signature = buildFeedSignature(elements);
    const wide = keyAt(1200, signature).split("|");
    const narrow = keyAt(700, signature).split("|");
    const part = (key: string[], name: string) => key.find((field) => field.startsWith(`${name}=`));
    expect(part(narrow, "sig")).toBe(part(wide, "sig"));
    expect(part(narrow, "sig")).toBe(`sig=${signature.hash}`);
    expect(part(narrow, "cw")).not.toBe(part(wide, "cw"));
  });
});
