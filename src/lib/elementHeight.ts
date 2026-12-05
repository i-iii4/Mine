// Deterministic element height computation.
//
// This module contains the single source of truth for how tall an element
// will render at a given column width. It is a pure function of the element
// data and pre-computed font metrics — no DOM access, no measurement.
//
// One formula for every element (SPEC_ELEMENT_UNIFIED.md, Е13): the frame's line
// above and below, the shown media, the text part under it. It must agree
// with what FeedElement.tsx renders; if the template changes (padding, line height,
// font size, aspect ratio), the constants below change with it, otherwise
// computed heights drift from rendered ones.
//
// See SPEC_GRID.md for the architectural rationale.

import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";
import { countLines } from "./wordWrap";
import { deriveElementLayoutDescriptor, type ElementLayoutDescriptor, type ElementLayoutMedia } from "./elementLayout";
import {
  CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX,
  CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX,
  EDGE_TEXT_SIDE_PX,
  elementTextStackHeight,
  edgeTextBottom,
  edgeTextTop,
  type ElementTextLine,
} from "./elementTypography";
import { provisionalMediaAspect } from "./elementAspect";
import { ALL_FEED_TEXT_PARTS, type FeedShow, type FeedTextParts } from "./feedDisplay";

export interface FeedPlaybackSurfaceEnvelope {
  topOffsetPx: number;
  heightPx: number;
}

/**
 * The frame's line, 1px on each edge: the element's content box lies 1px in from
 * every edge (DESIGN_SYSTEM.md, «Линия рамки поверх содержимого»).
 */
const ELEMENT_BORDER_HEIGHT = 2;
const ELEMENT_BORDER_TOP = 1;

/**
 * Width inside the frame's line, the width the media and the text part
 * render in: any height derived from a shape uses it, not the column width.
 */
function innerWidth(columnWidth: number): number {
  return Math.max(1, columnWidth - ELEMENT_BORDER_HEIGHT);
}

/**
 * Minimum element height, the only one (SPEC_ELEMENT_UNIFIED.md, Е9).
 *
 * Hover actions are absolutely positioned:
 *   top offset 8px + icon button 32px + safe gap 8px +
 *   bottom action button 32px + bottom offset 8px = 88px
 *
 * With the frame's 1px line on both edges the masonry envelope reserves
 * 90px, so the top-right menu and the bottom row never overlap on hover.
 */
export const ELEMENT_HOVER_ACTION_MIN_HEIGHT = 90;

/** The text part's lines (Д25): the name, the title and the author on 16px
 *  lines, the text on 20px lines. */
const TITLE_LINE_HEIGHT = CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX;
const TEXT_LINE_HEIGHT = CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX;
const AUTHOR_LINE_HEIGHT = CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX;

/** Name and title up to two lines each (`line-clamp-2`; SPEC_ELEMENT_UNIFIED.md,
 *  Е5, Е17). */
const TITLE_MAX_LINES = 2;
/** Text up to three lines under media (`line-clamp-3`), up to eight without
 *  (`line-clamp-8`), SPEC_ELEMENT_UNIFIED.md, Е5. */
const TEXT_MAX_LINES_UNDER_MEDIA = 3;
const TEXT_MAX_LINES_ALONE = 8;
/** Text under media on an element narrower than the feed's column minimum: two
 *  lines (SPEC_NARROW_WINDOW.md, У14). */
const TEXT_MAX_LINES_UNDER_MEDIA_NARROW = 2;

/**
 * The narrowest column the feed lays out by: the masonry fits as many
 * columns of at least this width as it can. A column narrower than it comes
 * only from the feed's two-column minimum (`MASONRY_MIN_COLUMN_COUNT`), and an
 * element that narrow keeps less text under its media (SPEC_NARROW_WINDOW.md,
 * У14).
 */
export const FEED_COLUMN_MIN_WIDTH_PX = 220;

/**
 * Lines the text under an element's title may take (SPEC_ELEMENT_UNIFIED.md, Е5;
 * SPEC_NARROW_WINDOW.md, У14): eight without media; under media three, two
 * on an element narrower than `FEED_COLUMN_MIN_WIDTH_PX`. The render clamps by
 * it and the height reserves by it, so both read the same element width.
 */
export function elementTextMaxLines(underMedia: boolean, columnWidth: number): number {
  if (!underMedia) return TEXT_MAX_LINES_ALONE;
  return columnWidth < FEED_COLUMN_MIN_WIDTH_PX
    ? TEXT_MAX_LINES_UNDER_MEDIA_NARROW
    : TEXT_MAX_LINES_UNDER_MEDIA;
}

/**
 * Height of a media slot across the frame's inner width at the shape the
 * descriptor gives it: one picture, one video or a whole gallery alike. A
 * shape not measured yet takes the provisional envelope.
 */
function mediaHeight(iw: number, media: ElementLayoutMedia): number {
  const shape = media.aspectRatio ?? provisionalMediaAspect(media.declaredAspectRatio);
  return Math.round(iw / Math.max(shape, 0.01));
}

/** Width the text part's lines wrap at: inside its 8px sides (Д25). */
function textWidth(iw: number): number {
  return Math.max(1, iw - EDGE_TEXT_SIDE_PX * 2);
}

/**
 * The lines the text part paints, top to bottom, with their heights, or none
 * when the presentation keeps the text for the lift's caption. Known word
 * widths give the exact line count; without them the element reserves the worst
 * clamped geometry, so visible elements never overlap while font metrics load.
 */
function textPartLines(
  descriptor: ElementLayoutDescriptor,
  columnWidth: number,
  wordWidths: WordWidths | null,
): Array<{ line: ElementTextLine; height: number }> {
  if (descriptor.textShown !== "always") return [];
  const { name, title, text, author, afterName } = descriptor.text;
  const width = textWidth(innerWidth(columnWidth));
  const textMax = elementTextMaxLines(descriptor.media !== null, columnWidth);
  // A line in the title font: the name, or the title (Е17).
  const titleFontLines = (shown: string, words: number[] | undefined, noSpaceBefore: boolean[] | undefined) =>
    !shown
      ? 0
      : wordWidths && words && noSpaceBefore
        ? Math.min(TITLE_MAX_LINES, Math.max(1, countLines(words, wordWidths.titleSpace, width, noSpaceBefore)))
        : TITLE_MAX_LINES;
  const nameLines = titleFontLines(name, wordWidths?.name, wordWidths?.nameNoSpaceBefore);
  const titleLines = afterName
    ? titleFontLines(title, wordWidths?.headingAfterName, wordWidths?.headingAfterNameNoSpaceBefore)
    : titleFontLines(title, wordWidths?.title, wordWidths?.titleNoSpaceBefore);
  const previewWords = afterName ? wordWidths?.previewAfterName : wordWidths?.preview;
  const previewNoSpaceBefore = afterName ? wordWidths?.previewAfterNameNoSpaceBefore : wordWidths?.previewNoSpaceBefore;
  const textLines = !text
    ? 0
    : wordWidths && previewWords && previewNoSpaceBefore
      ? Math.min(
          textMax,
          Math.max(0, countLines(previewWords, wordWidths.previewSpace, width, previewNoSpaceBefore)),
        )
      : textMax;

  const lines: Array<{ line: ElementTextLine; height: number }> = [];
  if (nameLines > 0) lines.push({ line: "title", height: nameLines * TITLE_LINE_HEIGHT });
  if (titleLines > 0) lines.push({ line: "title", height: titleLines * TITLE_LINE_HEIGHT });
  if (textLines > 0) lines.push({ line: "preview", height: textLines * TEXT_LINE_HEIGHT });
  if (author) lines.push({ line: "author", height: AUTHOR_LINE_HEIGHT });
  return lines;
}

/**
 * Returns the geometry of the autoplay-relevant video surface inside the
 * outer element envelope. Grid uses this to arbitrate single active autoplay
 * by the visible media surface, not by the visible fraction of the whole
 * element (which is wrong for elements with long text stacks under the video).
 */
export function computeFeedPlaybackSurfaceEnvelope(
  element: LightElement,
  columnWidth: number,
  show: FeedShow = "elements",
  parts: FeedTextParts = ALL_FEED_TEXT_PARTS,
): FeedPlaybackSurfaceEnvelope | null {
  const descriptor = deriveElementLayoutDescriptor(element, show, parts);
  const media = descriptor.media;
  if (!media || media.paint.kind !== "video") return null;
  const iw = innerWidth(columnWidth);
  const height = mediaHeight(iw, media);
  return {
    topOffsetPx: ELEMENT_BORDER_TOP,
    // Media without a text part under it fills the element, which is never
    // shorter than the hover minimum.
    heightPx: descriptor.textUnderMedia
      ? height
      : Math.max(ELEMENT_HOVER_ACTION_MIN_HEIGHT - ELEMENT_BORDER_HEIGHT, height),
  };
}

/**
 * Compute the exact rendered height of an element at a given column width
 * (SPEC_ELEMENT_UNIFIED.md, Е13): the frame's line above and below, the shown
 * media across the inner width, the text part under it with its gaps read
 * from letter to letter (Д25), and never less than the hover minimum. An element
 * without content is the frame at that minimum (Е8).
 *
 * Same inputs always produce the same output, with no DOM access: suitable
 * for use in useMemo, in workers, and in unit tests without jsdom. The
 * height last computed for a row is kept by the row (`ElementHeightMemo`).
 *
 * @param element       Element metadata from LightElement.
 * @param columnWidth Column width in pixels (derived from layout engine).
 * @param wordWidths  Pre-computed word widths for this element, or null if
 *                    not yet computed. When null, reserves the worst clamped
 *                    geometry so the element envelope remains overlap-safe while
 *                    exact metrics are still loading.
 * @param show        The feed's presentation (SPEC_FEED_DISPLAY.md, Д10).
 * @param parts       The parts of the text the feed shows (Д32).
 * @returns Integer pixel height, always positive.
 */
export function computeElementHeight(
  element: LightElement,
  columnWidth: number,
  wordWidths: WordWidths | null,
  show: FeedShow = "elements",
  parts: FeedTextParts = ALL_FEED_TEXT_PARTS,
): number {
  const held = heightMemos.get(element);
  if (
    held !== undefined
    && held.columnWidth === columnWidth
    && held.wordWidths === wordWidths
    && held.show === show
    && held.parts === parts
  ) {
    return held.height;
  }
  const height = elementHeight(element, columnWidth, wordWidths, show, parts);
  if (held === undefined) {
    heightMemos.set(element, { columnWidth, wordWidths, show, parts, height });
  } else {
    held.columnWidth = columnWidth;
    held.wordWidths = wordWidths;
    held.show = show;
    held.parts = parts;
    held.height = height;
  }
  return height;
}

/// The last height computed for an element's row, kept by the row (SPEC_GRID.md,
/// «Кэш при элементе и продолжение раскладки»): a row is a value, and a set
/// of word widths is one too, a new measure being a new object. Another
/// column width, presentation, choice of text parts or set of widths computes the height anew and
/// takes the place of the one held.
interface ElementHeightMemo {
  columnWidth: number;
  wordWidths: WordWidths | null;
  show: FeedShow;
  parts: FeedTextParts;
  height: number;
}

const heightMemos = new WeakMap<LightElement, ElementHeightMemo>();

function elementHeight(
  element: LightElement,
  columnWidth: number,
  wordWidths: WordWidths | null,
  show: FeedShow,
  parts: FeedTextParts,
): number {
  const descriptor = deriveElementLayoutDescriptor(element, show, parts);
  const iw = innerWidth(columnWidth);
  const media = descriptor.media ? mediaHeight(iw, descriptor.media) : 0;
  const lines = textPartLines(descriptor, columnWidth, wordWidths);
  const first = lines[0];
  const last = lines[lines.length - 1];
  const text = first && last
    ? edgeTextTop(first.line) + elementTextStackHeight(lines) + edgeTextBottom(last.line)
    : 0;
  return Math.max(ELEMENT_HOVER_ACTION_MIN_HEIGHT, ELEMENT_BORDER_HEIGHT + media + text);
}
