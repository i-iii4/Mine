import type { Paragraph, Root } from "mdast";
import { describe, expect, it } from "vitest";
import { cutAtMediaLines } from "./remarkMediaLines";
import { readingTree } from "./tree";

// SPEC_READING_MODE.md, Ч15.6: a paragraph is cut at its lines of only media.
function kindsOf(body: string): string[] {
  return (readingTree(body) as Root).children.map((node) => {
    if (node.type !== "paragraph") return node.type;
    const media = (node as Paragraph).children.every((child) => child.type === "image" || child.type === "noteEmbed" || child.type === "break" || (child.type === "text" && !/\S/.test(child.value)));
    return media ? "media" : "text";
  });
}

function placesOf(body: string): Array<[number | undefined, number | undefined]> {
  return readingTree(body).children.map((node) => [node.position?.start.offset, node.position?.end.offset]);
}

describe("lines of only media (Ч15.6)", () => {
  it("cuts a paragraph at its lines of only media", () => {
    expect(kindsOf("![](a.png)\nH")).toEqual(["media", "text"]);
    expect(kindsOf("H\n![](a.png)")).toEqual(["text", "media"]);
    expect(kindsOf("one\n![](a.png)\n![](Note)  \ntwo")).toEqual(["text", "media", "text"]);
    expect(kindsOf("> one\n> ![](a.png)")).toEqual(["blockquote"]);
  });

  it("leaves a paragraph of only media, of only text, a picture among words and an item of a list", () => {
    expect(kindsOf("![](a.png)\n![](b.png)")).toEqual(["media"]);
    expect(kindsOf("one\ntwo")).toEqual(["text"]);
    expect(kindsOf("![](a.png) and words\nmore")).toEqual(["text"]);
    expect(kindsOf("- ![](a.png)\n  words")).toEqual(["list"]);
  });

  it("places each paragraph at its own lines of the text", () => {
    const body = "one\n![](a.png)\ntwo";
    expect(placesOf(body)).toEqual([[0, 3], [4, 14], [15, 18]]);
    // A line whose text the source writes otherwise (an escape) keeps no place
    // of its own, and the rest still stand at theirs.
    expect(placesOf("a\\*b\n![](a.png)")).toEqual([[undefined, undefined], [5, 15]]);
  });

  it("leaves a paragraph of one run whole", () => {
    const paragraph = (body: string) => {
      const [node] = readingTree(body).children;
      if (node?.type !== "paragraph") throw new Error("a paragraph");
      return node;
    };
    // `readingTree` has cut it already; the runs left are one each.
    expect(cutAtMediaLines(paragraph("![](a.png)\n![](b.png)"), "![](a.png)\n![](b.png)")).toBeNull();
    expect(cutAtMediaLines(paragraph("one\ntwo"), "one\ntwo")).toBeNull();
  });
});
