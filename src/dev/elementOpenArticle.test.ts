import { describe, expect, it } from "vitest";
import { preprocessWikilinksWithMap } from "@/lib/markdownWikilinks";
import { ELEMENT_OPEN_ARTICLE_END, ELEMENT_OPEN_ARTICLE_TITLE, elementOpenArticle, elementOpenPictureName } from "./elementOpenArticle";

// The article of the element opening check (scripts/element-open-audit.mjs).
describe("elementOpenArticle", () => {
  const bytes = 100 * 1024;
  const body = elementOpenArticle(bytes);

  it("is of the size asked, the same every time", () => {
    const size = new TextEncoder().encode(body).length;
    expect(size).toBeGreaterThanOrEqual(bytes);
    // No more than 2 KB over.
    expect(size).toBeLessThan(bytes + 2048);
    expect(elementOpenArticle(bytes)).toBe(body);
  });

  it("starts with its title and ends with the paragraph the check waits for", () => {
    expect(body.startsWith(`# ${ELEMENT_OPEN_ARTICLE_TITLE}\n\n`)).toBe(true);
    expect(body.endsWith(`\n\n${ELEMENT_OPEN_ARTICLE_END}\n`)).toBe(true);
  });

  it("writes its pictures as the clipper does, a wikilink embed on a line of its own", () => {
    const embeds = body.split("\n").filter((line) => line.startsWith("![["));
    expect(embeds.length).toBeGreaterThan(20);
    expect(embeds[0]).toBe(`![[${elementOpenPictureName(1)}]]`);
    // Every one of them is rewritten for the pipeline.
    expect(preprocessWikilinksWithMap(body).rewrites).toHaveLength(embeds.length);
  });
});
