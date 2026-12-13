import { parseYoutubeSource } from "@/lib/youtubeSource";
import type { IndexedElement, LightElement, PendingPartRow } from "@/types";

// Complete element rows for tests. Every field the backend sends is present
// (src/types/generated.ts), so a test that builds an element states only what it
// checks and still hands components the shape they receive at runtime. The
// neutral values match an element with no heading, no media and nothing measured;
// the fallback label is the slug, which is what the element shows for an element
// without one. The kind is an article unless the test names it. The parts of
// the earlier form a note does not show yet are the backend's for the row's
// fields (`pendingPartsOf`), unless the test names them.

export function lightElement(overrides: Partial<LightElement> = {}): LightElement {
  const slug = overrides.slug ?? "element";
  const row: LightElement = {
    id: 1,
    slug,
    element_kind: "article",
    title: null,
    content_heading: null,
    display_title: null,
    fallback_label: slug,
    url: null,
    media_file: null,
    media_file_origin: null,
    video_covers: {},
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
  return { ...row, pending_parts: overrides.pending_parts ?? pendingPartsOf(row) };
}

export function indexedElement(overrides: Partial<IndexedElement> = {}): IndexedElement {
  const slug = overrides.slug ?? "element";
  const row: IndexedElement = {
    id: 1,
    slug,
    element_kind: "article",
    title: null,
    content_heading: null,
    display_title: null,
    fallback_label: slug,
    description: null,
    url: null,
    media_file: null,
    media_file_origin: null,
    video_covers: {},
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
  return { ...row, pending_parts: overrides.pending_parts ?? pendingPartsOf(row) };
}

/** The parts of the earlier form a row of `element` carries, by the core's
 *  rule (`note_format::pending_part_places`; SPEC_OPEN_ELEMENT_UNIFIED.md,
 *  ОЭ5) as far as a test's notes need it: the video's line of a YouTube `url`
 *  whose text has no line of it and that has no video of its own, then the
 *  `file` property that no embed of the text names, both at the end of the
 *  line of the heading the text starts with, else at 0. A test of the backend
 *  holds the rule itself; this is what the page receives. */
export function pendingPartsOf(element: Pick<LightElement, "body" | "url" | "media_file" | "media_file_origin" | "element_kind">): PendingPartRow[] {
  if (element.element_kind === "channel") return [];
  // Embeds outside code name media; inside code they are words.
  const body = element.body.replace(/```[\s\S]*?```|`[^`\n]*`/g, "");
  const embeds = [...body.matchAll(/!\[\[([^\]|#]+)[^\]]*\]\]|!\[[^\]]*\]\(<?([^)>\s]+)>?\)/g)]
    .map((match) => decodeURIComponent((match[1] ?? match[2] ?? "").trim()));
  const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const isVideo = (path: string) => /\.(?:mp4|webm|m4v|mov)$/i.test(path);
  const file = element.media_file_origin === "body" ? null : element.media_file;
  const lead = /^[\r\n]*(# [^\r\n]*)/.exec(element.body);
  const at = lead ? lead[0].length : 0;
  const parts: PendingPartRow[] = [];
  const video = parseYoutubeSource(element.url)?.videoId ?? null;
  const hasOwnVideo = (file !== null && isVideo(file)) || embeds.some((source) => !/^https?:/i.test(source) && isVideo(source));
  if (video !== null && !hasOwnVideo && !embeds.some((source) => source.includes(video))) {
    parts.push({ at, kind: "youtube_line", value: video });
  }
  if (file && !embeds.some((source) => baseName(source) === baseName(file))) {
    parts.push({ at, kind: "file", value: file });
  }
  return parts;
}
