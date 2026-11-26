import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SearchMatch } from "@/types";
import { renderSearchHighlightedText, searchExcerptText } from "@/lib/searchHighlight";

const match = (excerpt: string, ranges: SearchMatch["ranges"]): SearchMatch => ({
  field: "body",
  kind: "exact",
  excerpt,
  ranges,
  score: 1,
  explanation: null,
});

describe("search highlight (SPEC_SEARCH.md, Match Metadata)", () => {
  it("marks the ranges of a match whose excerpt is the text", () => {
    const { container } = render(<p>{renderSearchHighlightedText("a sunset here", match("a sunset here", [{ start: 2, end: 8 }]))}</p>);
    expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["sunset"]);
    expect(container.textContent).toBe("a sunset here");
  });

  it("draws plain text for another excerpt or no ranges", () => {
    expect(renderSearchHighlightedText("text", match("other", [{ start: 0, end: 2 }]))).toBe("text");
    expect(renderSearchHighlightedText("text", match("text", []))).toBe("text");
    expect(renderSearchHighlightedText("text", null)).toBe("text");
  });

  it("shows the excerpt, or the fallback when it is blank", () => {
    expect(searchExcerptText(match("found", []), "fallback")).toBe("found");
    expect(searchExcerptText(match("  ", []), "fallback")).toBe("fallback");
    expect(searchExcerptText(undefined, "fallback")).toBe("fallback");
  });
});
