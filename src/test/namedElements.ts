import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";
import { deriveElementContent } from "@/lib/elementLayout";
import { feedTextParts, type FeedTextParts } from "@/lib/feedDisplay";
import { computeWordWidths } from "@/lib/wordWidths";
import { lightElement } from "./elements";

// The four elements of the user's decision of 05.12.2026 (SPEC_ELEMENT_UNIFIED.md,
// Е17; SPEC_FEED_DISPLAY.md, Д32), each the way the vault holds it.

const picture = (file: string) => JSON.stringify({
  kind: "image", primary_preview_path: `${file}.preview.jpg`, width: 800, height: 600,
  preview_width: 800, preview_height: 600,
  tiles: [{ source_path: file, preview_path: `${file}.preview-1.jpg`, width: 800, height: 600,
    preview_width: 800, preview_height: 600, is_video: false, is_video_poster: false }],
  overflow_count: 0,
});

/** An article whose file name was made from its heading. */
export const articleNamedByHeading = (): LightElement => lightElement({
  id: 11,
  slug: "Elements/The Man Under The City",
  element_kind: "article",
  content_heading: "The Man Under The City",
  display_title: "The Man Under The City",
  body: "# The Man Under The City\n\n**1:04** · The Man Under The City\n**1:53** · A wish from thee, a wish from me.",
  preview_text: "1:04 · The Man Under The City 1:53 · A wish from thee, a wish from me.",
  author: "@ashipwright",
  url: "https://example.com/watch",
  media_urls: "[\"cover.jpg\"]",
  preview_manifest: picture("cover.jpg"),
});

/** An X post without a heading, its file name its first words, cut mid-word. */
export const postNamedByText = (): LightElement => lightElement({
  id: 12,
  slug: "Elements/Every sea king knows the wind that carries a wager for glor",
  element_kind: "article",
  body: "Every sea king knows the wind that carries a wager for glory or fall; there's no way back.",
  preview_text: "Every sea king knows the wind that carries a wager for glory or fall; there's no way back.",
  author: "@seaking",
  url: "https://x.com/seaking/status/1",
  media_urls: "[\"sea.jpg\"]",
  preview_manifest: picture("sea.jpg"),
});

/** A picture alone: no heading, no text, no author. */
export const lonePicture = (): LightElement => lightElement({
  id: 13,
  slug: "Elements/IMG_0042",
  element_kind: "media",
  media_file: "Media/IMG_0042.jpg",
  width: 800,
  height: 600,
  preview_manifest: picture("Media/IMG_0042.jpg"),
});

/** A note whose heading says something else than its file name. */
export const noteWithOtherHeading = (): LightElement => lightElement({
  id: 14,
  slug: "Elements/Notes 2026-12-05",
  element_kind: "article",
  content_heading: "Sunset in Tokyo",
  display_title: "Sunset in Tokyo",
  body: "# Sunset in Tokyo\n\nEvening light over the bay.",
  preview_text: "Evening light over the bay.",
});

export const NAMED_ELEMENTS = [
  ["an article named by its heading", articleNamedByHeading],
  ["a post named by its text", postNamedByText],
  ["a picture alone", lonePicture],
  ["a note whose heading is not its name", noteWithOtherHeading],
] as const;

/** Every choice of the three switches (Д32). */
export const EVERY_TEXT_PARTS: readonly FeedTextParts[] = [false, true].flatMap((name) =>
  [false, true].flatMap((headingAndText) =>
    [false, true].map((author) => feedTextParts({ name, headingAndText, author }))));

/** Every character 6px wide, a space 3px: a font the tests can count. */
export const COUNTED_FONT = {
  wordWidth: (word: string) => word.length * 6,
  spaceWidth: 3,
};

/** The element's words measured in `COUNTED_FONT` by the feed's own code. */
export function countedWordWidths(element: LightElement): WordWidths {
  const { text } = deriveElementContent(element);
  const measurer = {
    font: "",
    measureText: (value: string) => ({ width: value === " " ? COUNTED_FONT.spaceWidth : COUNTED_FONT.wordWidth(value) }),
  };
  return computeWordWidths(measurer, {
    id: element.id,
    title: text.title,
    body: text.text,
    name: text.name,
    headingAfterName: text.titleAfterName,
    previewAfterName: text.textAfterName,
  }, "title", "preview");
}
