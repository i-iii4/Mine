import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { elementOpenArticle } from "@/dev/elementOpenArticle";
import {
  markdownSourceOffset,
  preprocessWikilinksWithMap,
  renderedTextTree,
  sourceOffsetOf,
} from "@/lib/markdownWikilinks";
import { readingMdast } from "@/test/readingPipeline";
import { drawsInParts, mayDefine, READING_FIRST_PART_CHARS, ReadingParts, type ReadingPart } from "./parts";
import { readingTree } from "./tree";

// SPEC_READING_MODE.md, Ч0.7: a long body read in parts gives, put together,
// the rendered text, the rewrites and the reading tree the whole body gives,
// node for node and place for place, wherever the parts end.

function fixture(name: string): string {
  return readFileSync(`scripts/fixtures/${name}`, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
}

/** Every part of `body`, read with parts of about `partChars`, whatever its
 *  length: in parts unless it may define something (Ч0.7). */
function readAll(body: string, partChars: number): { parts: ReadingParts; read: ReadingPart[] } {
  const parts = new ReadingParts(body, { inParts: !mayDefine(body), partChars });
  const read: ReadingPart[] = [];
  for (let part = parts.part(0); part; part = parts.part(read.length)) read.push(part);
  return { parts, read };
}

/** What the whole body gives, made anew: its rendered text, its rewrites
 *  and the tree the pipeline's own plugins make of the text. */
function whole(body: string) {
  const { rendered } = renderedTextTree(body);
  return { rendered, tree: readingMdast(rendered.text) };
}

/** Reads `body` in parts, puts them together and compares them with the
 *  whole body; how many parts it took. */
function expectPartsMakeWhole(body: string, partChars: number): number {
  const { parts, read } = readAll(body, partChars);
  expect(read.map((part) => body.slice(part.sourceStart, part.sourceEnd)).join("")).toBe(body);
  read.forEach((part, index) => expect(part.sourceStart).toBe(read[index - 1]?.sourceEnd ?? 0));
  parts.finish();
  const expected = whole(body);
  // The parts put together are kept as the whole body's.
  const kept = preprocessWikilinksWithMap(body);
  expect(kept.text).toBe(expected.rendered.text);
  expect(kept.rewrites).toEqual(expected.rendered.rewrites);
  expect(read.map((part) => part.text).join("")).toBe(expected.rendered.text);
  expect(readingTree(kept.text)).toEqual(expected.tree);
  return read.length;
}

/** Markdown blocks of every kind, with and without wikilinks, those that
 *  run past a blank line among them. */
const MARKDOWN_BLOCKS = [
  "Plain paragraph with **bold** and `code`.",
  "A paragraph with [[link]] and [[other|label]] in it.",
  "![[picture one.jpg]]",
  "![[clip (1).mp4|caption]] trailing text",
  "# Heading with [[link]]",
  "## Plain heading",
  "- item [[a]]\n- item b\n  - nested ![[c.png]]",
  "- loose item\n\n- second loose item [[l]]",
  "1. first\n2. second [[x]]",
  "- [ ] task [[t]]\n- [x] done",
  "> quote [[q]]\n> more",
  "> [!warning] Title\n> body [[w]]",
  "| a | b |\n| --- | --- |\n| [[x]] | ![[y.png]] |",
  "```js\nconst a = \"[[not a link]]\";\n\nconst b = 2;\n```",
  "```\nan unclosed fence [[u]]",
  "    indented [[code]]\n\n    more indented code",
  "$$\n[[1,2],[3,4]]\n\n$$",
  "Formula $[[1]]$ and ==mark [[m]]== and ~~gone [[g]]~~.",
  "<div>\n[[in html]]\n</div>",
  "<details>\n<summary>More</summary>",
  "</details>",
  "<b>bold over paragraphs",
  "still bold</b> [[after]]",
  "<span>an open span",
  "<!-- a comment\n\nover lines -->",
  "<kbd>[[k]]</kbd> inline html",
  "---",
  "Setext [[s]]\n===",
  "www.example.com [[after]] https://example.com/[[x]]",
  "Text with a hard break  \nand [[second]] line",
  "  two spaces in [[i]]",
  "* starts like an item",
  "10. ordered",
];

/** The same numbers every run (mulberry32). */
function numbers(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

describe("an article read in parts (SPEC_READING_MODE.md, Ч0.7)", () => {
  it("draws a body in parts only when it is longer than one part and defines nothing", () => {
    const paragraph = "A paragraph of plain text that goes on. ".repeat(10);
    const long = Array.from({ length: 20 }, () => paragraph).join("\n\n");
    expect(long.length).toBeGreaterThan(READING_FIRST_PART_CHARS);
    expect(drawsInParts(long)).toBe(true);
    expect(drawsInParts(paragraph)).toBe(false);
    expect(drawsInParts(`${long}\n\n[ref]: https://example.com`)).toBe(false);
    expect(drawsInParts(`${long}\n\n[^1]: A note.`)).toBe(false);
    expect(drawsInParts(`${long}\n\n> - [ref]: https://example.com`)).toBe(false);
  });

  it("reads a short body as one part, the whole pipeline's", () => {
    const body = "# Title\n\nShort [[note]].";
    const parts = new ReadingParts(body);
    expect(parts.part(0)).toMatchObject({ sourceStart: 0, sourceEnd: body.length, text: preprocessWikilinksWithMap(body).text });
    expect(parts.part(1)).toBeNull();
    expect(parts.hasMore(1)).toBe(false);
  });

  it("reads the opening check's article in parts that make the whole body", () => {
    const body = elementOpenArticle(100 * 1024);
    expect(drawsInParts(body)).toBe(true);
    expect(expectPartsMakeWhole(body, READING_FIRST_PART_CHARS)).toBeGreaterThan(20);
  });

  it.each(["reading-mode.md", "list-of-images.md", "media-shapes.md", "editing-tables.md"])(
    "reads the fixture %s in parts of any size that make the whole body, or as one part when it defines something",
    (name) => {
      const body = fixture(name);
      for (const partChars of [1, 200, 1500]) {
        const count = expectPartsMakeWhole(body, partChars);
        if (mayDefine(body)) expect(count).toBe(1);
      }
    },
  );

  // Bodies put together from Markdown blocks of every kind, parted by one line ending or
  // by blank lines, read with parts as small as a Markdown block: wherever a part ends,
  // the parts make the whole body.
  it("reads generated bodies in parts that make the whole body", () => {
    const next = numbers(11);
    let split = 0;
    const BODIES = 600;
    for (let index = 0; index < BODIES; index += 1) {
      const count = 2 + Math.floor(next() * 10);
      let body = "";
      for (let position = 0; position < count; position += 1) {
        const markdownBlock = MARKDOWN_BLOCKS[Math.floor(next() * MARKDOWN_BLOCKS.length)] ?? "";
        const separator = position === 0 ? "" : next() < 0.75 ? "\n\n" : next() < 0.5 ? "\n" : "\n\n\n";
        body += separator + markdownBlock;
      }
      if (next() < 0.5) body += "\n";
      if (next() < 0.1) body = body.replace(/\n/g, "\r\n");
      if (expectPartsMakeWhole(body, 1) > 1) split += 1;
    }
    // Most bodies are read in more than one part.
    expect(split).toBeGreaterThan(BODIES / 2);
  });

  // Each case: the body, and two texts the same part holds.
  it.each([
    ["an HTML element open over Markdown blocks", "<details>\n<summary>More</summary>\n\nInside.\n\nStill inside.\n\n</details>\n\nAfter.\n\nMore after.", "<details>", "</details>"],
    ["formatting open over paragraphs", "<b>bold\n\nstill bold</b>\n\nPlain.", "<b>", "</b>"],
    ["a fence with blank lines in it", "Before.\n\n```\na\n\nb\n\nc\n```\n\nAfter.", "```\na", "c\n```"],
    ["a list with a loose item after a blank line", "- one\n\n- two\n\n- three\n\nAfter.", "- one", "- three"],
    ["indented code after a blank line", "Before.\n\n    code\n\n    more code\n\nAfter.", "    code", "    more code"],
    ["an unclosed comment", "Before.\n\n<!-- open\n\nnever closed\n\nstill in it", "<!-- open", "still in it"],
  ])("ends no part inside %s", (_what, body, opening, closing) => {
    const { read } = readAll(body, 1);
    const holder = read.find((part) => body.slice(part.sourceStart, part.sourceEnd).includes(opening));
    expect(holder && body.slice(holder.sourceStart, holder.sourceEnd)).toContain(closing);
    expect(read.length).toBeGreaterThan(1);
    expectPartsMakeWhole(body, 1);
  });

  it("ends the last part at the body's end when only spaces follow its last Markdown block", () => {
    const body = `${"A paragraph of plain text that goes on. ".repeat(20)}\n\nThe last paragraph.\n\n   \n  `;
    const { read } = readAll(body, 1);
    const last = read[read.length - 1];
    expect(last?.sourceEnd).toBe(body.length);
    expect(body.slice(last?.sourceStart)).toMatch(/^The last paragraph\./);
    expectPartsMakeWhole(body, 1);
  });

  it("maps a place of the parts read so far back to the body before the rest is read", () => {
    const body = elementOpenArticle(40 * 1024);
    const parts = new ReadingParts(body, { inParts: true, partChars: 2048 });
    const first = parts.part(0);
    const second = parts.part(1);
    if (!first || !second) throw new Error("the body is read in parts");
    expect(parts.hasMore(2)).toBe(true);
    const { rendered } = renderedTextTree(body);
    const drawnText = first.text.length + second.text.length;
    for (const offset of [0, Math.floor(drawnText / 3), drawnText - 1, drawnText]) {
      expect(markdownSourceOffset(body, offset)).toBe(sourceOffsetOf(rendered, offset));
    }
  });

  it("draws a new body at once as far as the old one was drawn", () => {
    const body = elementOpenArticle(30 * 1024);
    const before = new ReadingParts(body, { inParts: true, partChars: 2048 });
    before.part(4);
    const after = new ReadingParts(body.replace("The article ends here.", "The article ends now."), { inParts: true, partChars: 2048 });
    const count = after.countReaching(before.endOf(5));
    expect(after.endOf(count)).toBeGreaterThanOrEqual(before.endOf(5));
    expect(after.endOf(count - 1)).toBeLessThan(before.endOf(5));
  });

  it("sizes the next part by the rate of the parts measured", () => {
    const body = elementOpenArticle(100 * 1024);
    const parts = new ReadingParts(body, { inParts: true, partChars: 4096 });
    const first = parts.part(0);
    if (!first) throw new Error("the body is read in parts");
    // 1 ms a KB: 8 ms is 8 KB.
    parts.measured(0, (first.sourceEnd - first.sourceStart) / 1024);
    const second = parts.part(1);
    if (!second) throw new Error("the body is read in parts");
    expect(second.sourceEnd - second.sourceStart).toBeGreaterThan(7 * 1024);
    expect(second.sourceEnd - second.sourceStart).toBeLessThan(10 * 1024);
  });
});
