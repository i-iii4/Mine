export const CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX = 20;

/**
 * Element title typography, shared by every surface that shows an element's title:
 * feed elements and the read-only hover and search previews.
 * The title has the size and weight of the element text and differs from it by
 * color alone (DESIGN_SYSTEM.md, «Цвет текста»: hierarchy through brightness,
 * not through size). Callers add only layout utilities (`truncate`,
 * `line-clamp-*`); a weight utility here would break the font-metrics contract
 * below.
 */
export const CONTENT_ELEMENT_TITLE_CLASSES = "text-sm text-foreground";

/**
 * Weight the font-metrics pipeline measures element titles with. It is the
 * weight the render paints: `CONTENT_ELEMENT_TITLE_CLASSES` sets none, so a title
 * inherits the regular body weight, and word wrap computed from these widths
 * matches the rendered lines.
 */
export const CONTENT_ELEMENT_TITLE_FONT_WEIGHT = 400;

/** Element text size: `text-sm` in the theme. */
export const CONTENT_ELEMENT_FONT_SIZE_PX = 12;

/** Line box of an element's single-line text: titles, authors, domains. */
export const CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX = 16;

/** The kinds of line a post element's text stack holds, top to bottom. */
export type ElementTextLine = "title" | "preview" | "author";

const LINE_HEIGHT_PX: Record<ElementTextLine, number> = {
  title: CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX,
  preview: CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX,
  author: CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX,
};

/**
 * The air a line box adds above and below its letters: half of what its line
 * height exceeds the type size. A gap the eye reads runs from letter to
 * letter, so it is the box gap plus the half-leading on both sides.
 */
export function halfLeading(line: ElementTextLine): number {
  return (LINE_HEIGHT_PX[line] - CONTENT_ELEMENT_FONT_SIZE_PX) / 2;
}

/**
 * The vertical gaps of a post element's text read as 14px from letter to letter:
 * from the media to the first line, between the title, the text and the
 * author, and from the last line to the frame's bottom edge
 * (SPEC_FEED_DISPLAY.md, Д25). Lines inside a paragraph sit 8px apart, so the
 * larger gap keeps the groups apart. The boxes are spaced by the gap less the
 * half-leading of the lines that meet there.
 */
export const EDGE_VISUAL_GAP_PX = 14;

/** Box gap between two adjacent lines of a post element's text stack. */
export function elementTextGap(above: ElementTextLine, below: ElementTextLine): number {
  return EDGE_VISUAL_GAP_PX - halfLeading(above) - halfLeading(below);
}

/** Box space from the media (or the frame's top edge) to the stack's first line. */
export function edgeTextTop(first: ElementTextLine): number {
  return EDGE_VISUAL_GAP_PX - halfLeading(first);
}

/** Box space from the stack's last line to the frame's bottom edge. */
export function edgeTextBottom(last: ElementTextLine): number {
  return EDGE_VISUAL_GAP_PX - halfLeading(last);
}

/** The text's inset at the frame's sides, tighter than the vertical gaps
 *  because the media above runs to the edges. */
export const EDGE_TEXT_SIDE_PX = 8;

/** Height of a text stack: its lines and the gaps between them. */
export function elementTextStackHeight(
  lines: ReadonlyArray<{ line: ElementTextLine; height: number }>,
): number {
  let height = 0;
  lines.forEach(({ line, height: lineBox }, index) => {
    height += lineBox;
    const previous = lines[index - 1];
    if (previous) height += elementTextGap(previous.line, line);
  });
  return height;
}
