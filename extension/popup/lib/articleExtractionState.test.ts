import { describe, expect, it } from "vitest";
import {
  articleExtractionStateForResult,
  buildLinkBody,
  contentModeNeedsArticleExtraction,
  emptyContentMessage,
} from "./articleExtractionState";
import type { ArticleData, PageMetadata } from "./messaging";

function meta(overrides: Partial<PageMetadata> = {}): PageMetadata {
  return {
    url: "https://example.com/",
    title: "Example",
    description: "",
    image: null,
    author: null,
    ogType: null,
    favicon: null,
    selection: "",
    detectedType: "link",
    isArticle: false,
    ...overrides,
  };
}

function article(overrides: Partial<ArticleData> = {}): ArticleData {
  return {
    title: "Example",
    content: "",
    byline: null,
    excerpt: "",
    ...overrides,
  };
}

describe("article extraction state", () => {
  it("manual Content on a link-detected page still requires extraction", () => {
    expect(contentModeNeedsArticleExtraction(meta({ detectedType: "link" }))).toBe(true);
  });

  it("non-video selected text does not require article extraction", () => {
    expect(contentModeNeedsArticleExtraction(meta({ selection: "quoted paragraph" }))).toBe(false);
  });

  it("video content ignores selection and still requires transcript extraction", () => {
    expect(contentModeNeedsArticleExtraction(meta({
      detectedType: "video",
      selection: "highlighted page text",
    }))).toBe(true);
  });

  it("classifies non-empty article text as ready", () => {
    expect(articleExtractionStateForResult(article({ content: "full article" }))).toBe("ready");
    expect(articleExtractionStateForResult(article({ content: "   " }))).toBe("empty");
    expect(articleExtractionStateForResult(article({
      content: "",
      embeddedVideos: [{ src: "https://example.com/v.mp4", poster: null, title: "Preview" }],
    }))).toBe("empty");
  });

  it("classifies media-only X status clips as ready", () => {
    const mediaOnlyTweet = article({
      content: "",
      embeddedVideos: [{ src: "https://video.twimg.com/v.mp4", poster: null, title: "Preview" }],
    });

    expect(articleExtractionStateForResult(
      mediaOnlyTweet,
      meta({ url: "https://x.com/AwkSilenceGames/status/2061150566542156267" }),
    )).toBe("ready");
  });

  it("builds the Link body H1 required by the clipper storage contract", () => {
    expect(buildLinkBody("  Braun Design  ")).toBe("# Braun Design");
    expect(buildLinkBody("   ")).toBe("");
  });

  it("writes no Link heading from a title of separators alone", () => {
    expect(buildLinkBody("-")).toBe("");
    expect(buildLinkBody(" – | – ")).toBe("");
    expect(buildLinkBody("Parachute Wide Track Pants - Navy")).toBe("# Parachute Wide Track Pants - Navy");
  });

  it("returns mode-specific empty extraction messages", () => {
    expect(emptyContentMessage(meta(), "empty")).toContain("No article text");
    expect(emptyContentMessage(meta({ detectedType: "video" }), "empty")).toContain("No transcript");
    expect(emptyContentMessage(meta(), "failed")).toContain("failed");
  });

  it("says on an X post page that no path read the post (SPEC_CLIPPER.md, «Новая версия веб-приложения X»)", () => {
    for (const url of ["https://x.com/GasprArt/status/2103621844733714547", "https://pro.x.com/a/status/1", "https://twitter.com/a/status/1"]) {
      expect(emptyContentMessage(meta({ url }), "empty")).toBe("Mine couldn't read this post. Save it as Screenshot or Link.");
    }
    expect(emptyContentMessage(meta({ url: "https://x.com/home" }), "empty")).toContain("No article text");
    expect(emptyContentMessage(meta({ url: "https://x.com/a/status/1" }), "failed")).toContain("failed");
  });

  it("names why a post brought from an X feed could not be read (SPEC_CLIPPER.md, «Кнопка Mine в ленте X», rule 7)", () => {
    const reason = "Mine couldn't read this post here. Open the post and save it from its page.";
    const article: ArticleData = { title: "", content: "", byline: null, excerpt: "", unavailableReason: reason };
    expect(emptyContentMessage(meta(), "empty", article)).toBe(reason);
    expect(emptyContentMessage(meta(), "failed", article)).toBe(reason);
  });
});
