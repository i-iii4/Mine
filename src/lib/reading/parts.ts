// The article drawn in parts (SPEC_READING_MODE.md, Ч0.7): a long body is
// read and drawn a part at a time, its start in the frame that opens it and
// the rest one part a frame after it, each part's work within half a frame.
// A part is a run of whole top-level Markdown blocks of the body as written,
// read alone: pre-processed, parsed and transformed as the whole body would
// be, its places moved to where it stands in the whole rendered text.
//
// The parts' trees put together equal `readingTree(preprocessWikilinks(body))`
// node for node, places included, and the parts drawn one after another give
// the article the whole body gives. It rests on what `assembleRenderedTree`
// rests on: a top-level Markdown block a blank line has ended owes nothing to
// the lines after it. A part ends only where that holds; a body where it
// cannot be told is one part, read and drawn whole as before (Ч0.5).
// `parts.test.ts` compares the trees and the drawn articles over the
// fixtures and over generated bodies.

import type { Html, Nodes, Root, RootContent } from "mdast";
import type { Point } from "unist";
import type { PluggableList } from "unified";
import {
  keepPreprocessing,
  preprocessWikilinks,
  renderedTextTree,
  sourceOffsetOf,
  TextCache,
  type PreprocessedBody,
  type WikilinkRewrite,
} from "@/lib/markdownWikilinks";
import { endsBeforeFollowing } from "./renderedTree";
import {
  keepReadingTree,
  READING_KEPT_TREE_PLUGINS,
  remarkGivenTree,
  transformReadingTree,
} from "./tree";

/** The work of one part after the first screen, ms: half of a frame of
 *  16,7 ms, the budget of a piece of work between frames
 *  (SPEC_FEED_SCROLL_PERFORMANCE.md, «Порог»). */
export const READING_PART_BUDGET_MS = 8;
/** The size of the first part, and of every part until one was measured,
 *  in characters of the body: a screen of the reading column. The first
 *  3 KB of the opening check's article reach past the bottom of a window
 *  900 px high (1440 × 900, WebKit, 29.11.2026), and take 7 to 8 ms to read
 *  and draw there; a taller view draws more parts before its first frame. A
 *  body no longer is one part. */
export const READING_FIRST_PART_CHARS = 3 * 1024;
/** The smallest and the largest part after a measure, in characters: a part
 *  smaller than a KB costs more in its frame than it reads, and a fast
 *  machine still sees a long body come in a few frames, not in one. */
const READING_PART_MIN_CHARS = 1024;
const READING_PART_MAX_CHARS = 64 * 1024;

/** A line that may define a link or a footnote: `[label]:` at its start,
 *  after the marks of quotes and list items that may hold it. A definition
 *  anywhere is read by references everywhere, so a part read alone would
 *  miss it: a body with such a line is one part. Every definition is on
 *  such a line; a line of another kind (in code) only keeps the body whole. */
const DEFINITION_LINE = /^[ \t>*+\-0-9.)]*\[[^\]]+\]:/m;
/** A run of line endings with a blank line among them: a part ends after
 *  one. A line ending is `\r\n`, or `\r` or `\n` alone: `\r\n` read as two
 *  would make a blank line of none. */
const BLANK_RUN = /(?:\r\n|\r(?!\n)|\n)(?:[ \t]*(?:\r\n|\r(?!\n)|\n))+/g;
/** Spaces, with a blank line among them. */
const BLANK_LINES = /^[ \t]*(?:(?:\r\n|\r(?!\n)|\n)[ \t]*){2,}$/;
const LINE_ENDING = /\r\n|\r|\n/g;

/** HTML elements with no end tag. */
const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
/** HTML elements whose content is text up to their own end tag. */
const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext",
]);
/** A comment, a declaration or an instruction, or a start or end tag. */
const HTML_TOKEN = /<!--|<!\[CDATA\[|<[!?]|<(\/?)([A-Za-z][A-Za-z0-9-]*)(?:\s[^>]*?)?(\/?)>/g;

/** One part of a body: where it stands in the body as written, the text the
 *  pipeline reads it as and the remark plugins that hand the pipeline its
 *  tree. */
export interface ReadingPart {
  sourceStart: number;
  sourceEnd: number;
  text: string;
  plugins: PluggableList;
}

/**
 * The HTML elements a part has opened and not closed, read over its HTML in
 * order. The pipeline reads the HTML of the article as one document
 * (`rehype-raw`): an element left open goes on over the Markdown blocks that
 * follow, so a part ends only where none is. A tag the scan cannot follow
 * (an end tag across another element, an unclosed comment or text element)
 * leaves it open to the end of the body.
 */
class OpenHtml {
  private readonly open: string[] = [];
  private stuck = false;

  /** Whether no element is open. */
  get closed(): boolean {
    return !this.stuck && this.open.length === 0;
  }

  read(html: string): void {
    if (this.stuck) return;
    HTML_TOKEN.lastIndex = 0;
    for (let match = HTML_TOKEN.exec(html); match; match = HTML_TOKEN.exec(html)) {
      const [token, slash, rawName, selfClosing] = match;
      if (rawName === undefined) {
        // A comment, CDATA, a declaration or an instruction runs to its end.
        const end = token === "<!--" ? "-->" : token === "<![CDATA[" ? "]]>" : ">";
        const close = html.indexOf(end, HTML_TOKEN.lastIndex);
        if (close === -1) {
          this.stuck = true;
          return;
        }
        HTML_TOKEN.lastIndex = close + end.length;
        continue;
      }
      const name = rawName.toLowerCase();
      if (slash) {
        if (this.open[this.open.length - 1] === name) this.open.pop();
        // An end tag across another element: the reading leaves formatting
        // open that the scan does not follow.
        else if (this.open.includes(name)) this.stuck = true;
        if (this.stuck) return;
        continue;
      }
      if (selfClosing || VOID_ELEMENTS.has(name)) continue;
      if (RAW_TEXT_ELEMENTS.has(name)) {
        const close = html.toLowerCase().indexOf(`</${name}`, HTML_TOKEN.lastIndex);
        if (close === -1) {
          this.stuck = true;
          return;
        }
        HTML_TOKEN.lastIndex = close;
        continue;
      }
      this.open.push(name);
    }
  }
}

/** Every HTML node under `node`, in order. */
function htmlNodes(node: Nodes, found: Html[] = []): Html[] {
  if (node.type === "html") found.push(node);
  else if ("children" in node) for (const child of node.children) htmlNodes(child, found);
  return found;
}

/** The start of the first line after a blank line at or after `from`, or the
 *  end of `body`. */
function boundaryAfter(body: string, from: number): number {
  BLANK_RUN.lastIndex = from;
  const match = BLANK_RUN.exec(body);
  return match ? match.index + match[0].length : body.length;
}

/** The first sign at or after `from` that is no space or line ending. */
function firstSign(body: string, from: number): number {
  let at = from;
  while (at < body.length && /[ \t\r\n]/.test(body.charAt(at))) at += 1;
  return at;
}

/** Moves `nodes` and all under them by `offset` characters and `lines`
 *  lines, each point once: the transforms give new nodes the points of the
 *  nodes they were made of (a callout's title and body), and a point moved
 *  twice would stand twice as far. Columns stay: a part starts a line. */
function movePlaces(nodes: readonly Nodes[], offset: number, lines: number): void {
  const moved = new WeakSet<Point>();
  const movePoint = (point: Point) => {
    if (moved.has(point)) return;
    moved.add(point);
    if (point.offset !== undefined) point.offset += offset;
    point.line += lines;
  };
  const visit = (node: Nodes) => {
    if (node.position) {
      movePoint(node.position.start);
      movePoint(node.position.end);
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
}

function countLines(text: string): number {
  return text.match(LINE_ENDING)?.length ?? 0;
}

/** A part read from the body, before its places are moved. */
interface ReadPart {
  rendered: PreprocessedBody;
  children: RootContent[];
  /** Where the part ends in the body, relative to its start. */
  sourceLength: number;
}

/** Whether `body` may define a link or a footnote, which references
 *  anywhere in it read. */
export function mayDefine(body: string): boolean {
  return DEFINITION_LINE.test(body);
}

/** Whether `body` is drawn in parts: it is longer than one part and nothing
 *  in it is read by the whole document. */
export function drawsInParts(body: string): boolean {
  return body.length > READING_FIRST_PART_CHARS && !mayDefine(body);
}

/**
 * The parts of one body, read when first asked, in order. A body that is
 * not drawn in parts (`drawsInParts`) is one part, read as before
 * (`readingTree`). Once the last part is read and `finish` is called, the
 * whole body's pre-processing and reading tree are kept, made of the parts,
 * and every other reader of the body takes them without reading it again.
 */
export class ReadingParts {
  readonly body: string;
  private readonly inParts: boolean;
  private readonly parts: ReadingPart[] = [];
  /** Where the next part starts in the body as written, its line from 1 and
   *  its place in the rendered text. */
  private cursor = 0;
  private line = 1;
  private rendered = "";
  private readonly rewrites: WikilinkRewrite[] = [];
  private readonly children: RootContent[] = [];
  private targetChars: number;
  /** The parts measured so far: their characters and the ms they took. */
  private measuredChars = 0;
  private measuredMs = 0;
  private finished = false;

  /** `inParts` and `partChars` set what `drawsInParts` and
   *  `READING_FIRST_PART_CHARS` decide: the size of the parts until one is
   *  measured. */
  constructor(body: string, { inParts = drawsInParts(body), partChars = READING_FIRST_PART_CHARS } = {}) {
    this.body = body;
    this.inParts = inParts;
    this.targetChars = partChars;
  }

  /** Whether a part follows the first `count`. */
  hasMore(count: number): boolean {
    return this.parts.length > count || (this.inParts ? this.cursor < this.body.length : this.parts.length === 0);
  }

  /** The part `index`, read when first asked; `null` past the body's end. */
  part(index: number): ReadingPart | null {
    while (this.parts.length <= index && this.hasMore(this.parts.length)) this.readNext();
    return this.parts[index] ?? null;
  }

  /** How many parts reach the place `sourceOffset` of the body: drawn at
   *  once, they show at least what the parts of an earlier body showed. */
  countReaching(sourceOffset: number): number {
    this.part(0);
    let count = 1;
    while (this.endOf(count) < sourceOffset && this.part(count)) count += 1;
    return count;
  }

  /** Where the first `count` parts end in the body as written. */
  endOf(count: number): number {
    return this.parts[Math.min(count, this.parts.length) - 1]?.sourceEnd ?? 0;
  }

  /** The part `index` took `ms` to read and draw: the next part is sized to
   *  take `READING_PART_BUDGET_MS` at the rate of all the parts measured.
   *  One part's rate swings with what it holds (a run of plain paragraphs
   *  reads three times faster than one of pictures and tables), and a part
   *  sized by the one before overshot the budget threefold. */
  measured(index: number, ms: number): void {
    const part = this.parts[index];
    if (!part || ms <= 0) return;
    this.measuredChars += part.sourceEnd - part.sourceStart;
    this.measuredMs += ms;
    const perChar = this.measuredMs / Math.max(1, this.measuredChars);
    this.targetChars = Math.round(
      Math.min(READING_PART_MAX_CHARS, Math.max(READING_PART_MIN_CHARS, READING_PART_BUDGET_MS / perChar)),
    );
  }

  /** Every part is read: keeps the whole body's pre-processing and tree. */
  finish(): void {
    if (this.finished || !this.inParts || this.hasMore(this.parts.length)) return;
    this.finished = true;
    const text = this.rendered;
    keepPreprocessing(this.body, { text, rewrites: this.rewrites }, true);
    const lines = countLines(text);
    const lastLine = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1;
    keepReadingTree(text, {
      type: "root",
      children: this.children,
      position: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: lines + 1, column: text.length - lastLine + 1, offset: text.length },
      },
    });
  }

  private readNext(): void {
    if (!this.inParts) {
      // The whole body, the way the article read it before parts (Ч0.5).
      this.parts.push({
        sourceStart: 0,
        sourceEnd: this.body.length,
        text: preprocessWikilinks(this.body),
        plugins: READING_KEPT_TREE_PLUGINS,
      });
      return;
    }
    const start = this.cursor;
    let end = boundaryAfter(this.body, start + this.targetChars);
    let read = this.readFrom(start, end);
    while (!read) {
      // No place in the run read ends a part: a longer run.
      end = boundaryAfter(this.body, start + 2 * (end - start));
      read = this.readFrom(start, end);
    }
    const { rendered, children, sourceLength } = read;
    movePlaces(children, this.rendered.length, this.line - 1);
    for (const rewrite of rendered.rewrites) {
      this.rewrites.push({
        sourceStart: rewrite.sourceStart + start,
        sourceEnd: rewrite.sourceEnd + start,
        renderedStart: rewrite.renderedStart + this.rendered.length,
        renderedEnd: rewrite.renderedEnd + this.rendered.length,
      });
    }
    const tree: Root = { type: "root", children };
    this.children.push(...children);
    this.parts.push({
      sourceStart: start,
      sourceEnd: start + sourceLength,
      text: rendered.text,
      plugins: [[remarkGivenTree, tree]],
    });
    this.rendered += rendered.text;
    this.line += countLines(this.body.slice(start, start + sourceLength));
    this.cursor = start + sourceLength;
    keepPreprocessing(this.body, { text: this.rendered, rewrites: this.rewrites }, false);
  }

  /**
   * The part that starts at `start` and ends at the latest place up to `end`
   * where a part may end, read from the run `start` to `end`; `null` when no
   * place in the run may end it. A part may end after a top-level
   * Markdown block when no HTML element is open, a blank line follows it,
   * and the Markdown block ends before the one after it
   * (`endsBeforeFollowing`); the body's end ends every part. The
   * Markdown blocks before such a place read the same in the run as in the
   * whole body, so the run is read once and cut there.
   */
  private readFrom(start: number, end: number): ReadPart | null {
    const run = this.body.slice(start, end);
    const { rendered, tree } = renderedTextTree(run);
    transformReadingTree(tree, rendered.text);
    const markdownBlocks = tree.children;
    if (end === this.body.length) return { rendered, children: markdownBlocks, sourceLength: run.length };

    const html = new OpenHtml();
    let cut: { markdownBlocks: number; source: number } | null = null;
    for (let index = 0; index < markdownBlocks.length; index += 1) {
      const markdownBlock = markdownBlocks[index];
      if (!markdownBlock) break;
      for (const node of htmlNodes(markdownBlock)) html.read(node.value);
      if (!html.closed) continue;
      const markdownBlockEnd = markdownBlock.position?.end.offset;
      if (markdownBlockEnd === undefined) return null;
      const following = markdownBlocks[index + 1];
      const followingStart = following?.position?.start.offset;
      // Where the next Markdown block starts in the body, and what parts it
      // from this one.
      let next: number;
      let gap: string;
      if (following) {
        const source = followingStart === undefined ? null : sourceOffsetOf(rendered, followingStart);
        if (followingStart === undefined || source === null) continue;
        next = start + source;
        gap = rendered.text.slice(markdownBlockEnd, followingStart);
      } else {
        next = firstSign(this.body, end);
        gap = rendered.text.slice(markdownBlockEnd) + this.body.slice(end, next);
      }
      if (!BLANK_LINES.test(gap) || !endsBeforeFollowing(markdownBlock, this.body, next)) continue;
      cut = { markdownBlocks: index + 1, source: next - start };
    }
    if (!cut) return null;
    // The part ends at the start of the next Markdown block's line.
    let sourceLength = cut.source;
    while (sourceLength > 0 && !/[\r\n]/.test(run.charAt(sourceLength - 1))) sourceLength -= 1;
    const children = markdownBlocks.slice(0, cut.markdownBlocks);
    let kept = rendered;
    if (sourceLength < run.length) {
      // No rewrite stands across the cut: it is between Markdown blocks.
      const rewrites = rendered.rewrites.filter((rewrite) => rewrite.sourceEnd <= sourceLength);
      const added = rewrites.reduce(
        (sum, rewrite) => sum + (rewrite.renderedEnd - rewrite.renderedStart) - (rewrite.sourceEnd - rewrite.sourceStart),
        0,
      );
      kept = { text: rendered.text.slice(0, sourceLength + added), rewrites };
    }
    // Only spaces after the cut: they end this part, and no part without a
    // Markdown block follows it.
    if (firstSign(this.body, start + sourceLength) === this.body.length) {
      const rest = this.body.slice(start + sourceLength);
      return { rendered: { text: kept.text + rest, rewrites: kept.rewrites }, children, sourceLength: sourceLength + rest.length };
    }
    return { rendered: kept, children, sourceLength };
  }
}

const bodies = new TextCache<ReadingParts>();

/** The parts of `body`, kept with the other texts read (Л14): an article
 *  drawn again reads none of them again. */
export function readingParts(body: string): ReadingParts {
  return bodies.get(body, (text) => new ReadingParts(text));
}
