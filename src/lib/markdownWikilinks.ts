// Pre-process Obsidian wikilink syntax into standard markdown before
// handing a body to `react-markdown`. Mine writes inline article media
// as `![[name]]` / `![[name|alt]]` (Phase 18.H.1) because wikilinks
// preserve the filename ↔ URL identity that the percent-encoded
// `![alt](url)` form breaks.
//
// react-markdown + remark-gfm do not understand wikilinks on their own.
// This helper rewrites wikilinks into `![alt](encoded-url)` form just
// before rendering, so the already-installed markdown pipeline does the
// rest. Encoding is isolated to the render boundary; the `.md` file on
// disk stays human-readable in Obsidian and Finder.

import type { Nodes, Root } from "mdast";
import { assembleRenderedTree } from "@/lib/reading/renderedTree";
import { parseReadingSyntax } from "@/lib/reading/syntax";
// The feed decodes local addresses too and must not take this module, which
// holds the reading parser, into the first screen's bundle.
export { decodeLocalMarkdownUrl } from "./markdownUrl";

// Lazy up to the first `]]`, and never across a line break. Barring `]`
// outright looked equivalent — filenames rarely hold one — until the clipper
// saved a tweet whose title was itself a markdown link:
// `[https example.com page…](https t.co abc) (image 1).jpg`. That `]` made the
// pattern fail to match at all, so the embed was left as raw text and the
// article rendered without any of its images. The closing `]]` is the real
// delimiter; the line bound keeps an unclosed link from swallowing the body.
const WIKILINK_EMBED = /!\[\[([^\n]*?)\]\]/g;
const WIKILINK_LINK = /(?<!!)\[\[([^\n]*?)\]\]/g;
const WIKILINK_HREF_PREFIX = "#mine-wikilink:";

export function decodeWikilinkHref(href: string | undefined): string | null {
  if (!href?.startsWith(WIKILINK_HREF_PREFIX)) return null;
  try {
    return decodeURIComponent(href.slice(WIKILINK_HREF_PREFIX.length));
  } catch {
    return null;
  }
}

function encodeMarkdownUrl(name: string): string {
  // Mirror the backend encoder (Phase 18.F.1): space, parens, percent.
  // encodeURI would also percent-encode Cyrillic, which we avoid to
  // keep the rendered URL human-readable for debug/dev-tools. A backslash is
  // encoded too: in a destination it escapes the sign after it, and a name
  // inside `[[…]]` holds no escapes.
  return name
    .replace(/%/g, "%25")
    .replace(/\\/g, "%5C")
    .replace(/ /g, "%20")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

/** One wikilink the pre-processing rewrote: where it stands in the body as
 *  written and where its replacement stands in the rendered Markdown. */
export interface WikilinkRewrite {
  sourceStart: number;
  sourceEnd: number;
  renderedStart: number;
  renderedEnd: number;
}

/** A body with its wikilinks rewritten, and the list of rewrites in order. */
export interface PreprocessedBody {
  text: string;
  rewrites: readonly WikilinkRewrite[];
}

/** Node types whose text the pipeline does not read as Markdown: code, math
 *  and HTML. A wikilink that touches one is left as written (Ч0.2). */
const VERBATIM_NODE_TYPES: ReadonlySet<string> = new Set([
  "code",
  "inlineCode",
  "math",
  "inlineMath",
  "html",
]);

/** The ranges of code, math and HTML of `tree`, ascending. */
function verbatimRanges(tree: Root): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  function visit(node: Nodes) {
    if (VERBATIM_NODE_TYPES.has(node.type)) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) ranges.push([start, end]);
      return;
    }
    if ("children" in node) node.children.forEach(visit);
  }
  visit(tree);
  return ranges.sort((left, right) => left[0] - right[0]);
}

/**
 * The wikilinks of `body` in text, in document order, as the core finds them
 * (`markdown_link::scan_inline`): read from left to right, a wikilink is
 * whole up to its `]]`, and the signs of Markdown inside it are part of its
 * name. A wikilink is left as written only when it starts inside code, math
 * or HTML (Ч0.2); code, math or HTML that starts inside a wikilink taken
 * already is its name and protects nothing after it (SPEC_OBSIDIAN_WIKILINKS.md).
 */
function wikilinksInText(body: string, verbatim: ReadonlyArray<readonly [number, number]>) {
  const candidates: Array<{ start: number; end: number; embed: boolean; inner: string }> = [];
  for (const match of body.matchAll(WIKILINK_EMBED)) {
    candidates.push({ start: match.index, end: match.index + match[0].length, embed: true, inner: match[1] ?? "" });
  }
  for (const match of body.matchAll(WIKILINK_LINK)) {
    candidates.push({ start: match.index, end: match.index + match[0].length, embed: false, inner: match[1] ?? "" });
  }
  candidates.sort((left, right) => left.start - right.start);
  const found: typeof candidates = [];
  // One walk in document order: `verbatim` is ascending, the wikilinks taken
  // never overlap, and the code, math and HTML started before a candidate
  // are judged before it.
  let takenStart = 0;
  let takenEnd = 0;
  let protectedUntil = 0;
  let next = 0;
  for (const candidate of candidates) {
    for (; next < verbatim.length && verbatim[next]![0] <= candidate.start; next += 1) {
      const [rangeStart, rangeEnd] = verbatim[next]!;
      // One that started inside the last wikilink taken is part of its name:
      // no later wikilink was taken before this range was judged.
      const inName = takenStart <= rangeStart && rangeStart < takenEnd;
      if (!inName) protectedUntil = Math.max(protectedUntil, rangeEnd);
    }
    // Inside the wikilink taken before it, as `[[` inside an embed's name.
    if (candidate.start < takenEnd) continue;
    if (candidate.start < protectedUntil) continue;
    takenStart = candidate.start;
    takenEnd = candidate.end;
    found.push(candidate);
  }
  return found;
}

function embedReplacement(inner: string): string {
  const [rawName, altPart] = inner.split("|", 2);
  const name = (rawName ?? "").trim();
  const alt = (altPart ?? "").trim();
  if (!name) return "";
  return `![${alt}](${encodeMarkdownUrl(name)})`;
}

function linkReplacement(inner: string): string {
  const [rawName, altPart] = inner.split("|", 2);
  const name = (rawName ?? "").trim();
  const alt = (altPart ?? "").trim();
  if (!name) return "";
  const display = alt || name;
  return `[${display}](${wikilinkHref(name)})`;
}

/** The href of a rewritten wikilink to `name`, which the article's link
 *  opens as a note (`decodeWikilinkHref`). */
export function wikilinkHref(name: string): string {
  return `${WIKILINK_HREF_PREFIX}${encodeURIComponent(name)}`;
}

/** Both kinds of wikilink start with it: a body without it has none, and
 *  is not parsed for its code and math only to find so (a table of the
 *  editor drawn in part takes this path on every scroll, SPEC_EDITING.md,
 *  Л9.12). */
const WIKILINK_OPENER = "[[";

/** A body's pre-processing with the tree it parsed, the body's own as
 *  written, kept until the rendered text's tree is made of it
 *  (`parseRenderedBody`); `null` for a body that was not parsed, and once
 *  the tree is taken. */
interface KeptPreprocessing {
  body: string;
  rendered: PreprocessedBody;
  sourceTree: Root | null;
}

function computePreprocessedBody(body: string): KeptPreprocessing {
  if (!body.includes(WIKILINK_OPENER)) return { body, rendered: { text: body, rewrites: [] }, sourceTree: null };
  // One parse with the pipeline's own syntax: it tells where code, math and
  // HTML stand, and the rendered text's tree is made of it (Ч0.5).
  const sourceTree = parseReadingSyntax(body);
  const found = wikilinksInText(body, verbatimRanges(sourceTree)).map(({ start, end, embed, inner }) => ({
    start,
    end,
    replacement: embed ? embedReplacement(inner) : linkReplacement(inner),
  }));

  let text = "";
  let sourceCursor = 0;
  const rewrites: WikilinkRewrite[] = [];
  for (const { start, end, replacement } of found) {
    text += body.slice(sourceCursor, start);
    const renderedStart = text.length;
    text += replacement;
    rewrites.push({ sourceStart: start, sourceEnd: end, renderedStart, renderedEnd: text.length });
    sourceCursor = end;
  }
  text += body.slice(sourceCursor);
  return { body, rendered: { text, rewrites }, sourceTree };
}

/** Texts whose pre-processing and Markdown tree are kept: the open element's
 *  body, the bodies the reading mode's derivations read and the sources of
 *  the editor's widgets come and go together, and one of them must not push
 *  another out (SPEC_EDITING.md, Л14). */
export const PARSED_TEXT_CACHE_LIMIT = 8;

/** A small cache of what a text gave, the latest last; a text is looked up by
 *  its value, as a body arrives anew with every read of its element. */
export class TextCache<Value> {
  private readonly entries = new Map<string, Value>();

  /** What `text` gave, made by `compute` when it is not kept. */
  get(text: string, compute: (text: string) => Value): Value {
    const found = this.peek(text);
    if (found !== undefined) return found;
    const value = compute(text);
    this.set(text, value);
    return value;
  }

  /** What `text` gave, when it is kept. */
  peek(text: string): Value | undefined {
    const found = this.entries.get(text);
    if (found === undefined) return undefined;
    this.entries.delete(text);
    this.entries.set(text, found);
    return found;
  }

  /** Keeps `value` for `text`, the oldest texts going when there are too many. */
  set(text: string, value: Value): void {
    this.entries.delete(text);
    this.entries.set(text, value);
    while (this.entries.size > PARSED_TEXT_CACHE_LIMIT) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

// The body is drawn, measured and mapped back many times: the selection
// handle asks for offsets on every change of the selection, and the body
// parses once.
const preprocessed = new TextCache<KeptPreprocessing>();
// The same pre-processings by the text they rendered: the pipeline is given
// the rendered text and asks for the tree made with it.
const preprocessedByText = new TextCache<KeptPreprocessing>();

function keptPreprocessing(body: string): KeptPreprocessing {
  return preprocessed.get(body, (written) => {
    const kept = computePreprocessedBody(written);
    if (kept.sourceTree) preprocessedByText.set(kept.rendered.text, kept);
    return kept;
  });
}

/**
 * The rendered text of `text`, a part of a body or a whole one, with its
 * rewrites and its syntax tree, made anew and kept nowhere: one parse, as
 * `preprocessWikilinks` and `parseRenderedBody` make them together. The
 * article drawn in parts reads each part this way (SPEC_READING_MODE.md,
 * Ч0.7).
 */
export function renderedTextTree(text: string): { rendered: PreprocessedBody; tree: Root } {
  const { rendered, sourceTree } = computePreprocessedBody(text);
  if (!sourceTree) return { rendered, tree: parseReadingSyntax(rendered.text) };
  return {
    rendered,
    tree: assembleRenderedTree(sourceTree, text, rendered.text, rendered.rewrites) ?? parseReadingSyntax(rendered.text),
  };
}

/** The pre-processing of the start of a body drawn so far in parts, by the
 *  body: positions in it map back without the whole body's (Ч0.7). */
const partialPreprocessed = new TextCache<PreprocessedBody>();

/**
 * Keeps the pre-processing of `body` that its parts gave: `rendered` is the
 * rendered text of the body's start and the rewrites in it, or of the whole
 * body once `whole`. A whole one is kept as `preprocessWikilinksWithMap`
 * would give it, and the body is not pre-processed again (Ч0.7).
 */
export function keepPreprocessing(body: string, rendered: PreprocessedBody, whole: boolean): void {
  if (whole) {
    preprocessed.set(body, { body, rendered, sourceTree: null });
    return;
  }
  partialPreprocessed.set(body, rendered);
}

/** The rewrites that map `renderedOffset` of `body`: the whole body's when
 *  kept, else those of the start drawn in parts when it reaches the offset,
 *  else the whole body's, made now. */
function rewritesCovering(body: string, renderedOffset: number): PreprocessedBody {
  const whole = preprocessed.peek(body);
  if (whole) return whole.rendered;
  const partial = partialPreprocessed.peek(body);
  if (partial && renderedOffset <= partial.text.length) return partial;
  return preprocessWikilinksWithMap(body);
}

/**
 * The syntax tree of `processedBody`, a body after `preprocessWikilinks`, as
 * the reading pipeline parses it, before its transforms (Ч0.5). The body is
 * parsed once on its way to the page: where the pre-processing's own parse
 * of the body as written is kept, the tree is made of it, the Markdown blocks that
 * hold a rewritten wikilink read again and the rest moved to their places in
 * the rendered text (`assembleRenderedTree`); otherwise, and where that
 * cannot be told to give the same tree, the rendered text is parsed. The
 * kept parse is used up: a second call parses.
 */
export function parseRenderedBody(processedBody: string): Root {
  const kept = preprocessedByText.peek(processedBody);
  const source = kept?.sourceTree;
  if (!kept || !source) return parseReadingSyntax(processedBody);
  kept.sourceTree = null;
  const { text, rewrites } = kept.rendered;
  return assembleRenderedTree(source, kept.body, text, rewrites) ?? parseReadingSyntax(processedBody);
}

/**
 * Rewrite Obsidian wikilinks in a markdown body into standard
 * `![alt](url)` / `[alt](url)` form so `react-markdown` can parse them, with
 * the list of rewrites that maps positions back (Ч0.2).
 *
 * Wikilink embed:
 *   `![[name]]`        -> `![](name)` (alt empty)
 *   `![[name|alt]]`    -> `![alt](name)`
 *
 * Wikilink link (no leading !):
 *   `[[name]]`         -> `[name](name)`
 *   `[[name|alt]]`     -> `[alt](name)`
 *
 * URLs are percent-encoded (space, parens, %) so the downstream
 * markdown parser does not truncate on filenames containing those
 * characters. A wikilink inside code (a fenced code block, an indented code block, code in a
 * line), math (`$…$`, `$$…$$`) or HTML stays as written: Mermaid's `A[[Sub]]`,
 * the matrix `$[[1,2],[3,4]]$` and a `[[x]]` in an example reach their Markdown block
 * as they are.
 */
export function preprocessWikilinksWithMap(body: string): PreprocessedBody {
  return keptPreprocessing(body).rendered;
}

/** The rendered Markdown of `body` (`preprocessWikilinksWithMap`). */
export function preprocessWikilinks(body: string): string {
  return preprocessWikilinksWithMap(body).text;
}

/** Map a renderer UTF-16 position back to a UTF-16 position of the original
 * Markdown, by the list of rewrites the pre-processing made. Only unchanged
 * spans and replacement boundaries are addressable: the start of a rewritten
 * wikilink maps to the start of the wikilink. A position inside rewritten
 * syntax is not guessed.
 */
export function markdownSourceOffset(body: string, renderedOffset: number): number | null {
  if (!Number.isInteger(renderedOffset) || renderedOffset < 0) return null;
  return sourceOffsetOf(rewritesCovering(body, renderedOffset), renderedOffset);
}

/** `renderedOffset` of a pre-processing's rendered text mapped back to its
 *  body as written (`markdownSourceOffset`). */
export function sourceOffsetOf({ text, rewrites }: PreprocessedBody, renderedOffset: number): number | null {
  if (!Number.isInteger(renderedOffset) || renderedOffset < 0 || renderedOffset > text.length) return null;
  let delta = 0;
  for (const rewrite of rewrites) {
    if (renderedOffset <= rewrite.renderedStart) return renderedOffset - (rewrite.renderedStart - rewrite.sourceStart);
    if (renderedOffset < rewrite.renderedEnd) return null;
    delta = rewrite.sourceEnd - rewrite.renderedEnd;
  }
  return renderedOffset + delta;
}

/** Map renderer UTF-16 positions back to original Markdown UTF-8 boundaries
 * (`markdownSourceOffset`), the offsets the core addresses a body by.
 */
export function markdownSourceByteOffset(body: string, renderedOffset: number): number | null {
  const offset = markdownSourceOffset(body, renderedOffset);
  return offset === null ? null : new TextEncoder().encode(body.slice(0, offset)).length;
}

const IMAGE_OPENER = "![";

/**
 * The clicked image's place in its element, as Remove names it to the core: how
 * many `![` precede the image's own `![` in the original body
 * (SPEC_AUDIT_FIXES.md, Г1.4). `renderedOffset` is where react-markdown's
 * image node starts in `preprocessWikilinks(body)`; a rewritten `![[name]]`
 * maps back to its own `!`.
 *
 * Counting openers needs no Markdown reading of its own, so it cannot
 * disagree with the core's about titles, angle brackets, parentheses in a
 * name or spellings of one file: the core finds the same `![` and removes the
 * reference that starts there. `null` when the offset maps to no `![`.
 */
export function inlineMediaOccurrenceIndex(body: string, renderedOffset: number): number | null {
  const sourceOffset = markdownSourceOffset(body, renderedOffset);
  if (sourceOffset === null || !body.startsWith(IMAGE_OPENER, sourceOffset)) {
    return null;
  }
  let count = 0;
  for (
    let index = body.indexOf(IMAGE_OPENER);
    index !== -1 && index < sourceOffset;
    index = body.indexOf(IMAGE_OPENER, index + IMAGE_OPENER.length)
  ) {
    count += 1;
  }
  return count;
}
