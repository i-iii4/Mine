import type { FrontmatterType, ElementKind, IndexedElement, LightElement } from "@/types";

// Complete element rows for tests. Every field the backend sends is present
// (src/types/generated.ts), so a test that builds an element states only what it
// checks and still hands components the shape they receive at runtime. The
// neutral values match an element with no heading, no media and nothing measured;
// the fallback label is the slug, which is what the element shows for an element
// without one. The kind follows the type unless the test names it, so an
// image element is never silently an article element.

/** The element kind of an element of this type when nothing else decides it. */
export function elementKindForFrontmatterType(frontmatterType: FrontmatterType): ElementKind {
  switch (frontmatterType) {
    case "article":
      return "article";
    case "link":
      return "link";
    case "channel":
      return "channel";
    case "image":
    case "video":
    case "file":
      return "media";
  }
}

export function lightElement(overrides: Partial<LightElement> = {}): LightElement {
  const slug = overrides.slug ?? "element";
  const frontmatterType = overrides.frontmatter_type ?? "article";
  return {
    id: 1,
    slug,
    frontmatter_type: frontmatterType,
    element_kind: elementKindForFrontmatterType(frontmatterType),
    title: null,
    content_heading: null,
    display_title: null,
    fallback_label: slug,
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: "",
    preview_text: null,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    feed_playback: null,
    collections: [],
    search_match: null,
    ...overrides,
  };
}

export function indexedElement(overrides: Partial<IndexedElement> = {}): IndexedElement {
  const slug = overrides.slug ?? "element";
  const frontmatterType = overrides.frontmatter_type ?? "article";
  return {
    id: 1,
    slug,
    frontmatter_type: frontmatterType,
    element_kind: elementKindForFrontmatterType(frontmatterType),
    title: null,
    content_heading: null,
    display_title: null,
    fallback_label: slug,
    description: null,
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    source: null,
    width: null,
    height: null,
    author: null,
    body: "",
    preview_text: null,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    feed_playback: null,
    thumb_format: null,
    thumb_mtime: 0,
    related_notes: [],
    body_hash: null,
    origin: null,
    index_warning: null,
    tags: [],
    ...overrides,
  };
}
