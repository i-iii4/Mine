// Pure mapping from a search-result LightElement to the overlay list row.
//
// The row names the result by its file name (user's decision of 05.10.2026),
// and the search `title` field is that same name end to end (SPEC_SEARCH.md),
// so a title match's ranges index the row's name.
//
// Encodes the Match Metadata rendering rules (SPEC_SEARCH.md) for the list
// surface:
// - title match    → highlight ranges on the file name, the text stays the
//   normal preview text without a mark;
// - description/body match → the text is the backend excerpt with mark ranges
//   (the note's H1 is body text and matches here);
// - semantic match → the text is the excerpt, no ranges, no fake highlight;
// - author/url match → ranking-only metadata: the text is the normal preview
//   text, the matched metadata never leaks into the rendered row;
// - media element without any text → no text, the row shows the name alone.
//
// The list shows the name and the text on one line (user's decision of
// 06.10.2026, SPEC_SEARCH_OVERLAY.md). A file name is often made from the
// note's own text, so the text's start that repeats the name is cut off and
// the line continues at the first word the name does not already say; a body
// excerpt begins with the note's heading, and a heading that lies whole in
// the name's start is cut with it (05.12.2026). The rule is the feed
// element's too, one function (src/lib/repeatedName.ts). The cut never
// touches the user's data, only what this row shows.

import type { LightElement, SearchMatch } from "@/types";
import { getFileName } from "@/lib/displayTitle";
import { codePointAt, codePointOffsets, splitWords, withoutRepeatedName } from "@/lib/repeatedName";

export interface SearchResultRow {
  /** File name: the row's name and the search `title` field. */
  title: string;
  /** The backend's title match, ranges over `title`. */
  titleMatch: SearchMatch | null;
  /** The note's text for this result, whole: the match excerpt or the
   *  preview text. The micro preview shows it as its text. */
  snippet: string | null;
  snippetMatch: SearchMatch | null;
  /** Highlight on the list row's name: the title match, or the ranges of a
   *  text match that fell inside the fragment the cut moved onto the name. */
  nameMatch: SearchMatch | null;
  /** What the list row shows after the name: `snippet` without the start
   *  that repeats the name. `null` shows the name alone. */
  text: string | null;
  /** `snippetMatch` over `text`: same match, ranges shifted by the cut. */
  textMatch: SearchMatch | null;
}

const SNIPPET_MATCH_FIELDS: ReadonlySet<SearchMatch["field"]> = new Set([
  "description",
  "body",
  "semantic",
]);

/** What the row reads: a search result, or any element without a match (an open
 *  element's related note), whose row shows its preview text. */
export type SearchResultRowSource = Pick<LightElement, "slug" | "preview_text"> & {
  search_match?: SearchMatch | null;
  /** The note's first H1: a body excerpt begins with it. */
  content_heading?: string | null;
};

/** The excerpts cut from the body flattened to plain text, from its start
 *  when the match is near it: they may begin with the note's heading
 *  (SPEC_SEARCH_OVERLAY.md, «Повтор имени в тексте»). `preview_text` has the
 *  heading taken out, a description never had it. */
const HEADING_LEADS_FIELDS: ReadonlySet<SearchMatch["field"]> = new Set(["body", "semantic"]);

export function deriveSearchResultRow(element: SearchResultRowSource): SearchResultRow {
  const title = getFileName(element);
  const match = element.search_match ?? null;

  const titleMatch = match?.field === "title" ? match : null;

  const excerptMatch =
    match && SNIPPET_MATCH_FIELDS.has(match.field) && match.excerpt.trim().length > 0
      ? match
      : null;
  const fallbackPreview = element.preview_text?.trim() ?? "";
  const snippetText = excerptMatch ? excerptMatch.excerpt : fallbackPreview;
  const snippet = snippetText.length > 0 ? snippetText : null;

  const heading = excerptMatch && HEADING_LEADS_FIELDS.has(excerptMatch.field)
    ? element.content_heading?.trim() || null
    : null;
  const line = withoutRepeatedName(title, snippet, { match: excerptMatch, heading });

  return {
    title,
    titleMatch,
    snippet,
    snippetMatch: excerptMatch,
    nameMatch: titleMatch ?? line.nameMatch,
    text: line.text,
    textMatch: line.textMatch,
  };
}

export interface MarkWindow {
  /** The name or the text as shown so its first mark is in view: the name's
   *  head, an ellipsis and the words up to the mark; the text from an
   *  ellipsis and the words just before the mark. */
  text: string;
  /** The marks over `text`. */
  ranges: SearchMatch["ranges"];
}

const NAME_ELLIPSIS = "…";
/** The share of the name's width its head may keep when the middle is skipped. */
const NAME_HEAD_SHARE = 0.4;

/**
 * A long name cut at the line's end can hide its first mark: a title match
 * deep in a name made from a post, or a match the cut carried onto the
 * name's last word. Then the name keeps its head, skips the middle with an
 * ellipsis and shows the words that lead up to the mark, the way Finder
 * shortens a long name. Whole words only, unless a word alone is wider than
 * the room. `null` when there is no mark or it is already in view.
 *
 * `measure` gives a string's width in the name's font, `width` the room the
 * name has on the line.
 */
export function windowNameAroundMark(
  name: string,
  ranges: SearchMatch["ranges"],
  width: number,
  measure: (text: string) => number,
): MarkWindow | null {
  const chars = Array.from(name);
  const mark = ranges
    .filter((range) => range.start >= 0 && range.end > range.start && range.end <= chars.length)
    .sort((a, b) => a.start - b.start)[0];
  if (!mark || width <= 0) return null;

  const slice = (from: number, to: number) => chars.slice(from, to).join("");
  const ellipsis = measure(NAME_ELLIPSIS);
  // The line truncates past the mark with its own ellipsis.
  const after = mark.end < chars.length ? ellipsis : 0;
  if (measure(name) <= width) return null;
  if (measure(slice(0, mark.end)) + after <= width) return null;

  const offsets = codePointOffsets(name);
  const words = splitWords(name).map((word) => ({
    start: codePointAt(offsets, word.start),
    end: codePointAt(offsets, word.end),
  }));
  const fits = (headEnd: number, tailStart: number) =>
    measure(slice(0, headEnd)) + ellipsis + measure(slice(tailStart, mark.end)) + after <= width;
  // The earliest word start after the head that still shows the mark.
  const tailFor = (headEnd: number): number | null => {
    for (const word of words) {
      if (word.start <= headEnd) continue;
      if (word.start > mark.start) break;
      if (fits(headEnd, word.start)) return word.start;
    }
    return fits(headEnd, mark.start) ? mark.start : null;
  };

  let headEnd = 0;
  for (const word of words) {
    if (word.end > mark.start || measure(slice(0, word.end)) > width * NAME_HEAD_SHARE) break;
    headEnd = word.end;
  }
  let tailStart = tailFor(headEnd);
  if (tailStart === null) {
    headEnd = 0;
    tailStart = tailFor(0);
  }
  // The mark alone is wider than the room: nothing to skip that would help.
  if (tailStart === null || tailStart <= headEnd) return null;

  // Every mark starts at or after the first one, so inside the tail.
  const shift = tailStart - headEnd - 1;
  return {
    text: `${slice(0, headEnd)}${NAME_ELLIPSIS}${slice(tailStart, chars.length)}`,
    ranges: ranges
      .filter((range) => range.start >= tailStart && range.end <= chars.length)
      .map((range) => ({ start: range.start - shift, end: range.end - shift })),
  };
}

/** The share of the text's room the words before the mark may take, so the
 *  mark is followed by some of what it says. */
const TEXT_LEAD_SHARE = 0.4;
/** Kept with the word they open when the text is cut before it. */
const WORD_OPENER = /[\p{Ps}\p{Pi}"'#@]/u;

/**
 * The text after the name is cut at the line's end, and the backend's excerpt
 * starts up to 90 characters before its match, so its first mark often falls
 * past the cut (user's report of 07.10.2026). Then the text starts at the
 * words just before the mark, after an ellipsis. When the rest of the text
 * from some word on fits the room whole, it starts at the earliest such word;
 * otherwise the words before the mark take at most `TEXT_LEAD_SHARE` of the
 * room, the mark and what follows it the rest, and the line's own ellipsis
 * cuts the end. Whole words, an opening bracket or quote kept with its word.
 * `null` when there is no mark, it is already in view, or the mark alone is
 * wider than the room.
 *
 * `measure` gives a string's width in the text's font, `width` the room the
 * text has on the line.
 */
export function windowTextAroundMark(
  text: string,
  ranges: SearchMatch["ranges"],
  width: number,
  measure: (text: string) => number,
): MarkWindow | null {
  const chars = Array.from(text);
  const mark = ranges
    .filter((range) => range.start >= 0 && range.end > range.start && range.end <= chars.length)
    .sort((a, b) => a.start - b.start)[0];
  if (!mark || width <= 0) return null;

  const slice = (from: number, to: number) => chars.slice(from, to).join("");
  const ellipsis = measure(NAME_ELLIPSIS);
  const after = mark.end < chars.length ? ellipsis : 0;
  if (measure(text) <= width) return null;
  if (measure(slice(0, mark.end)) + after <= width) return null;
  if (ellipsis + measure(slice(mark.start, mark.end)) + after > width) return null;

  const offsets = codePointOffsets(text);
  const starts = splitWords(text)
    .map((word) => {
      let start = codePointAt(offsets, word.start);
      while (start > 0 && WORD_OPENER.test(chars[start - 1]!)) start -= 1;
      return start;
    })
    .filter((start) => start > 0 && start < mark.start);
  // A short end leaves room: the earliest start from which the rest fits whole
  // fills the line with the words before the mark.
  const wholeRest = (start: number) => ellipsis + measure(slice(start, chars.length)) <= width;
  const fits = (start: number) =>
    ellipsis + measure(slice(start, mark.start)) <= width * TEXT_LEAD_SHARE
    && ellipsis + measure(slice(start, mark.end)) + after <= width;
  const start = starts.find(wholeRest) ?? starts.find(fits) ?? mark.start;

  const shift = start - 1;
  return {
    text: `${NAME_ELLIPSIS}${slice(start, chars.length)}`,
    ranges: ranges
      .filter((range) => range.start >= start && range.end <= chars.length)
      .map((range) => ({ start: range.start - shift, end: range.end - shift })),
  };
}
