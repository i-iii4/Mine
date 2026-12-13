// The editor blocks the editor draws as widgets (SPEC_EDITING.md, Л6, Л8): code,
// Mermaid, `$$` formulas, callouts, tables, HTML, pictures and note embeds on
// lines of their own, found in the Lezer tree. An editor block is drawn by the reading
// pipeline from its own source, so its lines are cut out whole and the
// markers of the quotes and list items it stands in are taken off each line
// first; a map turns a place in that source back into a document position.

import type { EditorState, Text } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode, Tree } from "@lezer/common";
import { calloutOpener, NODE } from "./syntax";

/** What an editor block widget draws. */
export type EditorBlockKind = "code" | "mermaid" | "math" | "callout" | "table" | "html" | "media";

/** A container an editor block stands in: a blockquote or a list item, with the
 *  column its content starts at. */
export interface EditorBlockContainer {
  kind: "quote" | "item";
  /** For an item: the column of its content, relative to the line's start
   *  after the containers outside it. */
  contentColumn: number;
}

/** An editor block the editor draws as a widget. */
export interface EditorBlock {
  kind: EditorBlockKind;
  /** The start of the editor block's first line. */
  from: number;
  /** The end of the editor block's last line. */
  to: number;
  /** The quotes and list items it stands in, outermost first. */
  containers: readonly EditorBlockContainer[];
  /** Whether it starts the list item it stands in, the item's marker on its
   *  first line. */
  startsItem: boolean;
}

/** An editor block's own source, as the reading pipeline draws it, with the way back
 *  to the document. */
export interface EditorBlockSource {
  text: string;
  /** The document position of offset `offset` of `text`. */
  toDocument(offset: number): number;
}

/** Fenced code in these languages is a diagram (Ч7). */
const MERMAID_LANGUAGE = "mermaid";
/** Tags whose HTML blocks may stand apart from their closing tag, with
 *  Markdown between (CommonMark ends an HTML block at a blank line). */
const HTML_BLOCK_TAG = /<\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])[^>]*?(\/?)>/g;
/** How many following editor blocks an open tag of HTML looks through for its end. */
const HTML_GROUP_LOOKAHEAD = 200;
/** HTML tags that never take a closing tag. */
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** The language of a fenced code block, lower-cased, from its info string. */
function fenceLanguage(node: SyntaxNode, doc: Text): string {
  const info = node.getChild("CodeInfo");
  if (!info) return "";
  return doc.sliceString(info.from, info.to).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
}

/** Whether a paragraph holds only pictures and embeds, with only spaces,
 *  line breaks (a hard one's `\` too) and the markers of its quote between:
 *  the reading mode draws it as media on lines of their own (Р5, Ч11.3,
 *  Ч15). */
export function isMediaParagraph(node: SyntaxNode, doc: Text): boolean {
  let media = 0;
  let position = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const isMedia = child.name === "Image" || child.name === NODE.WikilinkEmbed;
    if (!isMedia && child.name !== "HardBreak" && child.name !== "QuoteMark") return false;
    if (/\S/.test(doc.sliceString(position, child.from))) return false;
    if (isMedia) media += 1;
    position = child.to;
  }
  return media > 0 && !/\S/.test(doc.sliceString(position, node.to));
}

/** The runs of lines of only media in a paragraph that also holds other
 *  lines, each from the start of its first line to the end of its last
 *  (SPEC_READING_MODE.md, Ч15.6): a line of text written right under a
 *  picture joins its paragraph in Markdown, and the picture still stands as
 *  media. A paragraph of only media, or with none, has no run. The reading
 *  pipeline cuts the same lines (`remarkMediaLines.ts`). */
export function mediaLineRuns(node: SyntaxNode, doc: Text): { from: number; to: number }[] {
  const first = doc.lineAt(node.from).number;
  const last = doc.lineAt(node.to).number;
  if (first === last) return [];
  const children: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) children.push(child);
  const runs: { from: number; to: number }[] = [];
  let open: { from: number; to: number } | null = null;
  let textLines = 0;
  for (let number = first; number <= last; number += 1) {
    const line = doc.line(number);
    const from = Math.max(line.from, node.from);
    const to = Math.min(line.to, node.to);
    let media = 0;
    let other = false;
    let position = from;
    for (const child of children) {
      if (child.to <= from || child.from >= to) continue;
      const isMedia = child.name === "Image" || child.name === NODE.WikilinkEmbed;
      if (child.from >= from && /\S/.test(doc.sliceString(position, child.from))) other = true;
      // A hard break ends its line: it takes the line break with it.
      if (child.name === "HardBreak" && child.from >= from) {
        position = Math.max(position, Math.min(child.to, to));
        continue;
      }
      if (child.from < from || child.to > to) other = true;
      else if (isMedia) media += 1;
      else if (child.name !== "QuoteMark") other = true;
      position = Math.max(position, child.to);
    }
    if (!other && /\S/.test(doc.sliceString(position, to))) other = true;
    if (media > 0 && !other) {
      if (open) open.to = line.to;
      else open = { from: line.from, to: line.to };
    } else {
      if (open) runs.push(open);
      open = null;
      textLines += 1;
    }
  }
  if (open) runs.push(open);
  return textLines > 0 ? runs : [];
}

/** The kind of widget an editor block node is drawn as, or `null` for lines. */
function editorBlockKind(node: SyntaxNode, doc: Text): EditorBlockKind | null {
  switch (node.name) {
    case "FencedCode":
      return fenceLanguage(node, doc) === MERMAID_LANGUAGE ? "mermaid" : "code";
    case "CodeBlock":
      return "code";
    case NODE.MathBlock:
      return "math";
    case "Table":
      return "table";
    case "HTMLBlock":
      return "html";
    case "Blockquote":
      return calloutOpener(doc.lineAt(node.from).text) ? "callout" : null;
    case "Paragraph":
      return isMediaParagraph(node, doc) ? "media" : null;
    default:
      return null;
  }
}

/** The balance of the tags an editor block of HTML leaves open. */
function openTags(text: string, open: Map<string, number>) {
  for (const match of text.matchAll(HTML_BLOCK_TAG)) {
    const name = (match[1] ?? "").toLowerCase();
    if (VOID_TAGS.has(name) || match[2] === "/") continue;
    const closing = match[0].startsWith("</");
    open.set(name, (open.get(name) ?? 0) + (closing ? -1 : 1));
  }
}

function balanced(open: Map<string, number>): boolean {
  for (const count of open.values()) if (count > 0) return false;
  return true;
}

/** The last sibling an editor block of HTML that opens a tag reaches to: the one
 *  whose HTML closes it, so `<details>`, its Markdown and `</details>` are
 *  drawn as one editor block, as the reading pipeline draws them. */
function htmlGroupEnd(node: SyntaxNode, doc: Text): SyntaxNode {
  const open = new Map<string, number>();
  openTags(doc.sliceString(node.from, node.to), open);
  if (balanced(open)) return node;
  let sibling = node.nextSibling;
  for (let step = 0; sibling && step < HTML_GROUP_LOOKAHEAD; step += 1, sibling = sibling.nextSibling) {
    if (sibling.name === "HTMLBlock") {
      openTags(doc.sliceString(sibling.from, sibling.to), open);
      if (balanced(open)) return sibling;
    }
  }
  // No closing tag: the editor block stands alone, as its own HTML.
  return node;
}

/** The column of a list item's content: after its marker and up to four
 *  spaces, counted from the end of the markers of the containers outside
 *  it. */
function itemContentColumn(item: SyntaxNode, doc: Text, outside: readonly EditorBlockContainer[]): number {
  const mark = item.getChild("ListMark");
  const line = doc.lineAt(item.from);
  const start = containerPrefixLength(line.text, outside);
  if (!mark) return item.from - line.from - start;
  const rest = line.text.slice(mark.to - line.from);
  const spaces = /^[ \t]{0,5}/.exec(rest)?.[0].length ?? 0;
  // A marker followed by five spaces or more starts indented code: one space
  // belongs to the marker (CommonMark).
  return mark.to - line.from - start + (spaces > 4 || spaces === 0 ? 1 : spaces);
}

/** The editor blocks drawn as widgets among the children of `parent`, recursing
 *  into quotes and list items that are not widgets themselves. */
/** Whether the line `node` starts on starts after `to`. */
function startsAfter(node: SyntaxNode, doc: Text, to: number): boolean {
  return node.from > to && doc.lineAt(node.from).from > to;
}

function collectIn(
  parent: SyntaxNode,
  doc: Text,
  from: number,
  to: number,
  containers: readonly EditorBlockContainer[],
  editorBlocks: EditorBlock[],
) {
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.to < from) continue;
    // An editor block starts at the start of its line, before the markers of its
    // quotes and items and its indentation, where its node does not.
    if (startsAfter(node, doc, to)) break;
    const kind = editorBlockKind(node, doc);
    if (kind) {
      const end = kind === "html" ? htmlGroupEnd(node, doc) : node;
      const start = doc.lineAt(node.from).from;
      const startsItem = parent.name === "ListItem" && doc.lineAt(parent.from).from === start;
      editorBlocks.push({ kind, from: start, to: doc.lineAt(end.to).to, containers, startsItem });
      if (end !== node) node = end;
      continue;
    }
    // Lines of only media among lines of text stand as media; whatever
    // stands in a list item keeps the item's own rules (Ч15.1, Ч15.6).
    if (node.name === "Paragraph" && !containers.some((container) => container.kind === "item")) {
      for (const run of mediaLineRuns(node, doc)) editorBlocks.push({ kind: "media", from: run.from, to: run.to, containers, startsItem: false });
      continue;
    }
    if (node.name === "Blockquote") {
      collectIn(node, doc, from, to, [...containers, { kind: "quote", contentColumn: 0 }], editorBlocks);
    } else if (node.name === "BulletList" || node.name === "OrderedList") {
      for (let item = node.firstChild; item; item = item.nextSibling) {
        if (item.name !== "ListItem" || item.to < from || startsAfter(item, doc, to)) continue;
        collectIn(item, doc, from, to, [...containers, { kind: "item", contentColumn: itemContentColumn(item, doc, containers) }], editorBlocks);
      }
    }
  }
}

/** The editor blocks drawn as widgets that touch `[from, to]` of `doc`, by `tree`,
 *  in document order. */
export function collectEditorBlocks(tree: Tree, doc: Text, from = 0, to = doc.length): EditorBlock[] {
  const editorBlocks: EditorBlock[] = [];
  collectIn(tree.topNode, doc, from, to, [], editorBlocks);
  return editorBlocks;
}

/** The editor blocks of `state` that touch `[from, to]`. */
export function editorBlocksOf(state: EditorState, from = 0, to = state.doc.length): EditorBlock[] {
  return collectEditorBlocks(syntaxTree(state), state.doc, from, to);
}

/** The editor block of `state` whose lines hold `pos`, if any. */
export function editorBlockAt(state: EditorState, pos: number): EditorBlock | null {
  return editorBlocksOf(state, pos, pos).find((editorBlock) => editorBlock.from <= pos && pos <= editorBlock.to) ?? null;
}

/** How much of `text`, a line inside `containers`, their markers take: the
 *  quote markers and the indentation of list items. */
export function containerPrefixLength(text: string, containers: readonly EditorBlockContainer[]): number {
  let position = 0;
  for (const container of containers) {
    if (container.kind === "quote") {
      const match = /^[ \t]{0,3}>[ \t]?/.exec(text.slice(position));
      if (!match) return position;
      position += match[0].length;
    } else {
      let column = 0;
      while (position < text.length && column < container.contentColumn) {
        const code = text.charCodeAt(position);
        if (code !== 32 && code !== 9) break;
        column += code === 9 ? 4 - (column % 4) : 1;
        position += 1;
      }
    }
  }
  return position;
}

/** The source of `editorBlock` as the reading pipeline draws it: its lines with
 *  the markers of its containers taken off, joined by `\n`. */
export function editorBlockSource(doc: Text, editorBlock: EditorBlock): EditorBlockSource {
  const first = doc.lineAt(editorBlock.from).number;
  const last = doc.lineAt(editorBlock.to).number;
  const starts: number[] = [];
  const documentStarts: number[] = [];
  const lines: string[] = [];
  let offset = 0;
  for (let number = first; number <= last; number += 1) {
    const line = doc.line(number);
    // The first line of an editor block in a list item starts after its marker,
    // which the item's own column already counts.
    const prefix = number === first && editorBlock.containers.length > 0
      ? firstLinePrefix(line.text, editorBlock)
      : containerPrefixLength(line.text, editorBlock.containers);
    const text = line.text.slice(prefix);
    starts.push(offset);
    documentStarts.push(line.from + prefix);
    lines.push(text);
    offset += text.length + 1;
  }
  return {
    text: lines.join("\n"),
    toDocument(position: number) {
      // The last line starting at or before `position`, found by halves: a
      // long table asks this for each of its lines (Л9.12).
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if ((starts[middle] ?? 0) <= position) low = middle;
        else high = middle - 1;
      }
      return (documentStarts[low] ?? editorBlock.from) + position - (starts[low] ?? 0);
    },
  };
}

/** On the line an editor block starts on inside a list item, the item's marker may
 *  stand before it (`- ```js`): everything up to the editor block's content goes. */
function firstLinePrefix(text: string, editorBlock: EditorBlock): number {
  const prefix = containerPrefixLength(text, editorBlock.containers);
  if (editorBlock.containers[editorBlock.containers.length - 1]?.kind !== "item") return prefix;
  const marker = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(text.slice(prefix));
  return marker ? prefix + marker[0].length : prefix;
}
