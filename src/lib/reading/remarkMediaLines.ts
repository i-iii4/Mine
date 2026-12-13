// A line of only media stands as media (SPEC_READING_MODE.md, Ч15.6;
// SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ3). Markdown joins a line of text written
// right under a picture, or right over it, to the picture's paragraph, so the
// first letter typed on the empty line under a picture made the picture a
// picture among words: it lost its row of its own and its 20 px. Here a
// paragraph outside a list item is cut at its lines of only media (pictures,
// videos, YouTube lines, note embeds, with spaces and line breaks): each run
// of such lines becomes a paragraph of media only, each run of other lines a
// paragraph of text. A picture in a line with words stays in it (Ч15.3). The
// editor cuts the same lines (`editorBlocks.ts`, `mediaLineRuns`).

import type { Nodes, Paragraph, PhrasingContent, Root } from "mdast";
import type { Point, Position } from "unist";
import type { VFile } from "vfile";

/** A line of a paragraph: its nodes, and whether it holds only media. */
interface ParagraphLine {
  nodes: PhrasingContent[];
}

function isMedia(node: PhrasingContent): boolean {
  return node.type === "image" || node.type === "noteEmbed";
}

/** Whether a line holds media and nothing else but spaces and line breaks. */
function isMediaLine(line: ParagraphLine): boolean {
  let media = false;
  for (const node of line.nodes) {
    if (isMedia(node)) media = true;
    else if (node.type === "break") continue;
    else if (node.type === "text" && !/\S/.test(node.value)) continue;
    else return false;
  }
  return media;
}

/** The point `offset` characters after `point` along `text`, which has no
 *  line break before that place but the ones it counts. */
function pointAfter(point: Point, text: string, offset: number): Point {
  const before = text.slice(0, offset);
  const breaks = before.split("\n").length - 1;
  const column = breaks === 0 ? point.column + offset : offset - before.lastIndexOf("\n");
  return { line: point.line + breaks, column, offset: (point.offset ?? 0) + offset };
}

/** The piece `[from, to)` of a text node, placed when the source holds the
 *  node's value as written (no escape or entity changed it). */
function textPiece(value: string, from: number, to: number, position: Position | undefined, exact: boolean): PhrasingContent {
  const piece = value.slice(from, to);
  if (!position || !exact) return { type: "text", value: piece };
  return {
    type: "text",
    value: piece,
    position: { start: pointAfter(position.start, value, from), end: pointAfter(position.start, value, to) },
  };
}

/** The lines of a paragraph: a soft break inside a text node and a hard
 *  break end a line. */
function paragraphLines(paragraph: Paragraph, source: string): ParagraphLine[] {
  const lines: ParagraphLine[] = [{ nodes: [] }];
  const current = () => lines[lines.length - 1]!;
  for (const node of paragraph.children) {
    if (node.type === "text" && node.value.includes("\n")) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const exact = start !== undefined && end !== undefined && source.slice(start, end) === node.value;
      let from = 0;
      for (let at = node.value.indexOf("\n"); at !== -1; at = node.value.indexOf("\n", from)) {
        if (at > from) current().nodes.push(textPiece(node.value, from, at, node.position, exact));
        lines.push({ nodes: [] });
        from = at + 1;
      }
      if (from < node.value.length) current().nodes.push(textPiece(node.value, from, node.value.length, node.position, exact));
      continue;
    }
    current().nodes.push(node);
    if (node.type === "break") lines.push({ nodes: [] });
  }
  return lines.filter((line) => line.nodes.length > 0);
}

/** A paragraph of `lines`, their soft breaks kept between them, placed from
 *  its first node to its last when both are placed. */
function paragraphOf(lines: readonly ParagraphLine[]): Paragraph {
  const children: PhrasingContent[] = [];
  lines.forEach((line, index) => {
    const previous = children[children.length - 1];
    if (index > 0 && previous?.type !== "break") children.push({ type: "text", value: "\n" });
    children.push(...line.nodes);
  });
  const start = children[0]?.position?.start;
  const end = children[children.length - 1]?.position?.end;
  return { type: "paragraph", children, ...(start && end ? { position: { start, end } } : {}) };
}

/** The paragraphs a paragraph is cut into at its runs of lines of only
 *  media, or `null` when it is one such run or has none. */
export function cutAtMediaLines(paragraph: Paragraph, source: string): Paragraph[] | null {
  if (!paragraph.children.some(isMedia)) return null;
  const lines = paragraphLines(paragraph, source);
  const runs: { media: boolean; lines: ParagraphLine[] }[] = [];
  for (const line of lines) {
    const media = isMediaLine(line);
    const last = runs[runs.length - 1];
    if (last && last.media === media) last.lines.push(line);
    else runs.push({ media, lines: [line] });
  }
  if (runs.length < 2 || !runs.some((run) => run.media)) return null;
  return runs.map((run) => paragraphOf(run.lines));
}

function transform(node: Nodes, source: string) {
  if (!("children" in node) || node.type === "listItem") return;
  const children = node.children as Nodes[];
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!;
    if (child.type === "paragraph") {
      const cut = cutAtMediaLines(child, source);
      if (cut) {
        children.splice(index, 1, ...cut);
        index += cut.length - 1;
      }
      continue;
    }
    transform(child, source);
  }
}

/** The remark plugin of lines of only media. */
export function remarkMediaLines() {
  return (tree: Root, file: VFile) => {
    transform(tree, String(file.value ?? ""));
  };
}
