import type { LightElement } from "@/types";

type DisplayTitleElement = Pick<
  LightElement,
  "slug" | "fallback_label" | "content_heading" | "display_title" | "title"
>;

export function getFallbackLabel(element: DisplayTitleElement): string {
  return element.fallback_label?.trim() || element.slug;
}

export function getDisplayTitle(element: DisplayTitleElement): string | null {
  const contentHeading = element.content_heading?.trim();
  if (contentHeading) {
    return contentHeading;
  }
  const displayTitle = element.display_title?.trim();
  if (displayTitle) {
    return displayTitle;
  }
  const legacyTitle = element.title?.trim();
  return legacyTitle || null;
}

/**
 * The element's file name: its slug without the folder (a slug never carries
 * `.md`), the name a rename changes. Search names a result by it (user's
 * decision of 05.10.2026, SPEC_SEARCH.md): the backend's `title` match field
 * is this very text, so its ranges index it.
 */
export function getFileName(element: Pick<LightElement, "slug">): string {
  return element.slug.slice(element.slug.lastIndexOf("/") + 1) || element.slug;
}

export function getNavigationLabel(element: DisplayTitleElement): string {
  return getDisplayTitle(element) ?? getFallbackLabel(element);
}

/**
 * A media element's title: only a real heading, the first `# …` in its note's
 * body (SPEC_DISPLAY_TITLE.md). A legacy `frontmatter.title` (the clipper
 * once wrote the page's title onto image clips) and the file's name do not
 * stand in for it: the open element does not show them over its content
 * either (user's decision of 02.10.2026). The feed shows the file's name on
 * its own line, as every element's (05.12.2026, SPEC_ELEMENT_UNIFIED.md, Е17).
 */
export function getMediaOwnTitle(element: Pick<LightElement, "content_heading">): string | null {
  return element.content_heading?.trim() || null;
}

