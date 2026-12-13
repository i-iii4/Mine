import { Text } from "@codemirror/state";
import { parseReadingSyntax } from "@/lib/reading/syntax";
import { LIST_OF_IMAGES_BODY, MEDIA_SHAPES_BODY, READING_FIXTURE_BODY } from "@/test/editingFixture";
import { editorBlockSource, collectEditorBlocks, containerPrefixLength, type EditorBlock } from "./editorBlocks";
import { mineMarkdownParser } from "./syntax";

/** The kind of editor block the reading pipeline's tree names each editor node. */
const READING_TYPE: Record<string, string> = {
  Paragraph: "paragraph",
  ATXHeading1: "heading",
  ATXHeading2: "heading",
  ATXHeading3: "heading",
  ATXHeading4: "heading",
  ATXHeading5: "heading",
  ATXHeading6: "heading",
  SetextHeading1: "heading",
  SetextHeading2: "heading",
  BulletList: "list",
  OrderedList: "list",
  Blockquote: "blockquote",
  FencedCode: "code",
  CodeBlock: "code",
  MathBlock: "math",
  Table: "table",
  HTMLBlock: "html",
  CommentBlock: "html",
  HorizontalRule: "thematicBreak",
  FootnoteDefinition: "footnoteDefinition",
  LinkReference: "definition",
};

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split("\n").length;
}

/** The top-level editor blocks of `body` as `kind@line`, by the editor's parser. */
function editorSegments(body: string): string[] {
  const segments: string[] = [];
  for (let node = mineMarkdownParser.parse(body).topNode.firstChild; node; node = node.nextSibling) {
    segments.push(`${READING_TYPE[node.name] ?? node.name}@${lineOf(body, node.from)}`);
  }
  return segments;
}

/** The top-level editor blocks of `body` as `kind@line`, by the reading pipeline. */
function readingSegments(body: string): string[] {
  return parseReadingSyntax(body).children.map((node) => `${node.type}@${lineOf(body, node.position?.start.offset ?? 0)}`);
}

function editorBlocksOfText(body: string): { doc: Text; editorBlocks: EditorBlock[] } {
  const doc = Text.of(body.split("\n"));
  return { doc, editorBlocks: collectEditorBlocks(mineMarkdownParser.parse(body), doc) };
}

function describeEditorBlocks(body: string): string[] {
  const { doc, editorBlocks } = editorBlocksOfText(body);
  return editorBlocks.map((editorBlock) => `${editorBlock.kind}@${doc.lineAt(editorBlock.from).number}-${doc.lineAt(editorBlock.to).number}`);
}

describe("the parity corpus of editor blocks (SPEC_EDITING.md, Л6, Л11.1)", () => {
  it("finds the same editor blocks, of the same kinds, at the same lines as the reading pipeline on the fixture", () => {
    expect(editorSegments(READING_FIXTURE_BODY)).toEqual(readingSegments(READING_FIXTURE_BODY));
  });

  it.each([
    ["setext headings", "Title\n=====\n\nSub\n---\n"],
    ["indented code", "text\n\n    code\n    more\n"],
    ["a table after a paragraph", "para\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"],
    ["math in a quote", "> $$\n> x\n> $$\n"],
    ["a footnote and a link reference", "Text[^a].\n\n[^a]: Note.\n\n[ref]: https://example.com\n"],
    ["HTML around Markdown", "<details>\n<summary>S</summary>\n\nBody **b**.\n\n</details>\n"],
  ])("agrees on %s", (_name, body) => {
    expect(editorSegments(body)).toEqual(readingSegments(body));
  });
});

describe("collectEditorBlocks (Л6, Л8)", () => {
  it("finds every editor block the fixture draws as a widget", () => {
    const editorBlocks = describeEditorBlocks(READING_FIXTURE_BODY);
    // Callouts, code, Mermaid, tables, the formula, HTML and the embeds.
    expect(editorBlocks.filter((editorBlock) => editorBlock.startsWith("callout"))).toHaveLength(21);
    expect(editorBlocks.filter((editorBlock) => editorBlock.startsWith("code"))).toHaveLength(7);
    expect(editorBlocks.filter((editorBlock) => editorBlock.startsWith("mermaid"))).toHaveLength(6);
    expect(editorBlocks.filter((editorBlock) => editorBlock.startsWith("table"))).toHaveLength(7);
    expect(editorBlocks).toContain("math@211-213");
    // `<details>`, its Markdown and `</details>` are one editor block.
    expect(editorBlocks).toContain("html@215-220");
    expect(editorBlocks).toContain("media@333-333");
    expect(editorBlocks).toContain("media@335-335");
    expect(editorBlocks).toContain("media@337-337");
    // An embed between words stays in its line.
    expect(editorBlocks).not.toContain("media@339-339");
    // A plain quote is lines, its nested quote too.
    expect(editorBlocks.some((editorBlock) => editorBlock.endsWith("@37-41"))).toBe(false);
  });

  it("finds editor blocks inside list items and quotes, with their containers", () => {
    const body = "- item\n  ```js\n  code\n  ```\n\n> quote\n> | a |\n> |---|\n> | 1 |\n";
    const { editorBlocks } = editorBlocksOfText(body);
    expect(editorBlocks.map((editorBlock) => [editorBlock.kind, editorBlock.containers.map((container) => container.kind)])).toEqual([
      ["code", ["item"]],
      ["table", ["quote"]],
    ]);
  });

  it("collects only the editor blocks of a range", () => {
    const { doc, editorBlocks } = editorBlocksOfText(READING_FIXTURE_BODY);
    const table = editorBlocks.find((editorBlock) => editorBlock.kind === "table");
    if (!table) throw new Error("the fixture has a table");
    const inRange = collectEditorBlocks(mineMarkdownParser.parse(READING_FIXTURE_BODY), doc, table.from, table.to);
    expect(inRange).toEqual([table]);
  });

  it("finds an editor block in a list item or a quote by the start of its line, before its markers (Л5.3)", () => {
    const body = "- над\n- ![[a.png]]\n\n> ![[b.png]]\n\n- над\n  - ![[c.png]]\n\n   ![[d.png]]";
    const { doc, editorBlocks } = editorBlocksOfText(body);
    const tree = mineMarkdownParser.parse(body);
    expect(editorBlocks).toHaveLength(4);
    for (const editorBlock of editorBlocks) {
      // The editor block's own first position, the marker `- ` or `> ` there, and
      // the end of the line above it touch it.
      expect(collectEditorBlocks(tree, doc, editorBlock.from, editorBlock.from)).toEqual([editorBlock]);
      expect(collectEditorBlocks(tree, doc, editorBlock.from - 1, editorBlock.from)).toEqual([editorBlock]);
    }
  });
});

describe("an editor block's source (Л8.1)", () => {
  it("takes the markers of its quotes and the indentation of its list items off every line", () => {
    expect(containerPrefixLength("> > text", [{ kind: "quote", contentColumn: 0 }, { kind: "quote", contentColumn: 0 }])).toBe(4);
    expect(containerPrefixLength("    code", [{ kind: "item", contentColumn: 2 }])).toBe(2);
    expect(containerPrefixLength("\tcode", [{ kind: "item", contentColumn: 2 }])).toBe(1);
    expect(containerPrefixLength("", [{ kind: "item", contentColumn: 2 }])).toBe(0);
  });

  it("maps a place in the source back to the document", () => {
    const body = "> [!note] Title\n> - [ ] task\n> text";
    const { doc, editorBlocks } = editorBlocksOfText(body);
    const [callout] = editorBlocks;
    if (!callout) throw new Error("one callout");
    const outer = editorBlockSource(doc, callout);
    expect(outer.text).toBe(body);
    const nested = "- item\n  ```js\n  let x;\n  ```";
    const nestedEditorBlocks = editorBlocksOfText(nested);
    const [code] = nestedEditorBlocks.editorBlocks;
    if (!code) throw new Error("one code block");
    const source = editorBlockSource(nestedEditorBlocks.doc, code);
    expect(source.text).toBe("```js\nlet x;\n```");
    const letAt = source.text.indexOf("let");
    expect(nested.slice(source.toDocument(letAt), source.toDocument(letAt) + 3)).toBe("let");
  });
});

describe("the limitation of a table in a mixed body (SPEC_EDITING.md, Л9, «Ограничение О1»)", () => {
  // A body of mixed line endings keeps the `\r` before `\n` as a sign of its
  // line (Л0.3). `@lezer/markdown` 1.7.2 takes no table whose header row or
  // delimiter row ends with that sign; the reading mode reads `\r\n` as a
  // line ending and draws the table. This test pins the behaviour: when the
  // parser takes such a table, the limitation and this test go.
  it("does not see a table whose header or delimiter row ends with a lone \\r, which the reading mode draws", () => {
    const delimiterCr = "Абзац.\n\n| a | b |\n|---|---|\r\n| 1 | 2 |\n";
    expect(describeEditorBlocks(delimiterCr)).toEqual([]);
    expect(editorSegments(delimiterCr)).toEqual(["paragraph@1", "paragraph@3"]);
    expect(readingSegments(delimiterCr)).toEqual(["paragraph@1", "table@3"]);
    const headerCr = "Абзац.\n\n| a | b |\r\n|---|---|\n| 1 | 2 |\n";
    expect(describeEditorBlocks(headerCr)).toEqual([]);
    expect(readingSegments(headerCr)).toEqual(["paragraph@1", "table@3"]);
  });

  it("sees the table when only its body rows end with \\r", () => {
    const rowsCr = "Абзац.\r\n\r\n| a | b |\n|---|---|\n| 1 | 2 |\r\n| 3 | 4 |\r\n";
    expect(describeEditorBlocks(rowsCr)).toEqual(["table@3-6"]);
    expect(readingSegments(rowsCr)).toEqual(["paragraph@1", "table@3"]);
  });
});

describe("pictures in lists, paragraphs and quotes (SPEC_READING_MODE.md, Ч15; SPEC_EDITING.md, Л8.6)", () => {
  it("draws every picture of the clipper's list as a widget that starts its item", () => {
    const { doc, editorBlocks } = editorBlocksOfText(LIST_OF_IMAGES_BODY);
    const items = editorBlocks.filter((editorBlock) => editorBlock.kind === "media" && editorBlock.containers.length === 1 && editorBlock.containers[0]?.kind === "item");
    expect(items).toHaveLength(20);
    expect(items.every((editorBlock) => editorBlock.startsItem)).toBe(true);
    expect(items.map((editorBlock) => doc.lineAt(editorBlock.from).number)).toEqual(Array.from({ length: 20 }, (_, index) => index + 3));
  });

  it("takes pictures parted by hard line breaks and by the lines of their quote as one paragraph of pictures", () => {
    expect(describeEditorBlocks("![[a.png]]  \n![[b.png]]\\\n![[c.png]]")).toEqual(["media@1-3"]);
    expect(describeEditorBlocks("> ![[a.png]]\n> ![[b.png]]")).toEqual(["media@1-2"]);
    // A picture in a line with words stays among them (Ч15.3); a line of
    // only pictures stands as pictures by the lines of text of its paragraph
    // (Ч15.6).
    expect(describeEditorBlocks("![[a.png]] and words")).toEqual([]);
    expect(describeEditorBlocks("![[a.png]]\n![[b.png]] and words")).toEqual(["media@1-1"]);
    expect(describeEditorBlocks("> ![[a.png]]\n> words")).toEqual(["media@1-1"]);
  });

  it("keeps a picture's line a picture when a line of text is written right under it or right over it (Ч15.6)", () => {
    expect(describeEditorBlocks("![[a.png]]\n")).toEqual(["media@1-1"]);
    expect(describeEditorBlocks("![[a.png]]\nH")).toEqual(["media@1-1"]);
    expect(describeEditorBlocks("H\n![[a.png]]")).toEqual(["media@2-2"]);
    expect(describeEditorBlocks("one\n![[a.png]]\n![[b.png]]  \ntwo")).toEqual(["media@2-3"]);
    // An item of a list keeps its own rules (Ч15.1).
    expect(describeEditorBlocks("- ![[a.png]]\n  words")).toEqual([]);
  });

  it("says an editor block starts its item only on the item's first line", () => {
    const { editorBlocks } = editorBlocksOfText("- ![[a.png]]\n\n  ![[b.png]]\n1. ![[c.png]]\n- text\n  ```js\n  x\n  ```");
    expect(editorBlocks.map((editorBlock) => [editorBlock.kind, editorBlock.startsItem])).toEqual([
      ["media", true],
      ["media", false],
      ["media", true],
      ["code", false],
    ]);
    expect(editorBlocksOfText("![[a.png]]").editorBlocks.map((editorBlock) => editorBlock.startsItem)).toEqual([false]);
  });

  it("finds the same pictures on the shapes note as the reading mode's paragraphs and items of pictures", () => {
    const { editorBlocks } = editorBlocksOfText(MEDIA_SHAPES_BODY);
    // Shapes 1 to 21 and 23 and the note embed stand on rows of their own;
    // 22 among words.
    const media = editorBlocks.filter((editorBlock) => editorBlock.kind === "media");
    expect(media.map((editorBlock) => MEDIA_SHAPES_BODY.slice(editorBlock.from, editorBlock.to).match(/shape \d+|Пример заметки/g)?.join(" "))).toEqual([
      "shape 1", "shape 2", "shape 3", "shape 4", "shape 5", "shape 6", "shape 7", "shape 8", "shape 9",
      "shape 10", "shape 11", "shape 12 shape 13", "shape 14 shape 15 shape 16", "shape 17 shape 18",
      "shape 19", "shape 20", "shape 23", "Пример заметки", "shape 21",
    ]);
  });
});
