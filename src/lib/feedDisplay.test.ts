import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_FEED_TEXT_PARTS,
  FEED_SHOW_STORAGE_KEY,
  FEED_SORT_STORAGE_KEY,
  FEED_TEXT_STORAGE_KEY,
  feedTextParts,
  getFeedDisplay,
  isFeedDisplayKey,
  reloadFeedDisplay,
  setFeedShow,
  setFeedSort,
  setFeedTextPart,
  showFeedDisplayOf,
} from "./feedDisplay";

const text = ALL_FEED_TEXT_PARTS;

describe("feed display options (SPEC_FEED_DISPLAY.md, Д18)", () => {
  afterEach(() => {
    window.localStorage.clear();
    showFeedDisplayOf(null);
  });

  it("starts newest first, in Elements", () => {
    window.localStorage.clear();
    reloadFeedDisplay();
    expect(getFeedDisplay()).toEqual({ sort: "newest", show: "elements", text });
  });

  it("reads the retired Mixed as Elements (SPEC_ELEMENT_UNIFIED.md, Е11)", () => {
    window.localStorage.setItem(FEED_SHOW_STORAGE_KEY, "mixed");
    reloadFeedDisplay();
    expect(getFeedDisplay()).toEqual({ sort: "newest", show: "elements", text });
  });

  it("keeps the choice for the next launch", () => {
    setFeedSort("oldest");
    setFeedShow("media");
    expect(window.localStorage.getItem(FEED_SORT_STORAGE_KEY)).toBe("oldest");
    expect(window.localStorage.getItem(FEED_SHOW_STORAGE_KEY)).toBe("media");

    // A new launch reads storage afresh.
    reloadFeedDisplay();
    expect(getFeedDisplay()).toEqual({ sort: "oldest", show: "media", text });
  });

  it("reads a choice stored before the renaming of 11.11.2026 as it was (Д10, Д18)", () => {
    window.localStorage.setItem(FEED_SHOW_STORAGE_KEY, "elements");
    reloadFeedDisplay();
    expect(getFeedDisplay().show).toBe("elements");
    window.localStorage.setItem(FEED_SHOW_STORAGE_KEY, "media");
    reloadFeedDisplay();
    expect(getFeedDisplay().show).toBe("media");
  });

  it("reads the retired `media-only` as `media`, the same at rest (Д31)", () => {
    window.localStorage.setItem(FEED_SHOW_STORAGE_KEY, "media-only");
    reloadFeedDisplay();
    expect(getFeedDisplay()).toEqual({ sort: "newest", show: "media", text });
  });

  it("keeps each space's own choices, another space's untouched", () => {
    showFeedDisplayOf("materials");
    setFeedSort("oldest");
    setFeedShow("media");
    setFeedTextPart("author", false);

    showFeedDisplayOf("work");
    expect(getFeedDisplay()).toEqual({ sort: "newest", show: "elements", text });
    setFeedTextPart("name", false);

    showFeedDisplayOf("materials");
    expect(getFeedDisplay()).toEqual({
      sort: "oldest", show: "media", text: feedTextParts({ name: true, headingAndText: true, author: false }),
    });
  });

  it("shows a space with no choice of its own as the whole app was shown before", () => {
    window.localStorage.setItem(FEED_SORT_STORAGE_KEY, "oldest");
    window.localStorage.setItem(FEED_SHOW_STORAGE_KEY, "media");
    showFeedDisplayOf("materials");
    expect(getFeedDisplay()).toEqual({ sort: "oldest", show: "media", text });

    // Its own choice parts it from the shared one, which stays for the others.
    setFeedShow("elements");
    showFeedDisplayOf("work");
    expect(getFeedDisplay().show).toBe("media");
    showFeedDisplayOf("materials");
    expect(getFeedDisplay()).toEqual({ sort: "oldest", show: "elements", text });
  });

  it("knows a feed choice's key, of any space", () => {
    expect(["mine.feed.sort", "mine.feed.show:materials", "mine.feed.text:work"].every(isFeedDisplayKey)).toBe(true);
    expect(["mine.feed.media", "mine.feed.sorted", "theme"].some(isFeedDisplayKey)).toBe(false);
  });

  it("ignores the retired media placement a launch may still find (Д19)", () => {
    window.localStorage.setItem("mine.feed.media", "inset");
    reloadFeedDisplay();
    expect(getFeedDisplay()).toEqual({ sort: "newest", show: "elements", text });
  });

  it("reads a damaged value as the default", () => {
    window.localStorage.setItem(FEED_SORT_STORAGE_KEY, "sideways");
    window.localStorage.setItem(FEED_SHOW_STORAGE_KEY, "{broken");
    reloadFeedDisplay();
    expect(getFeedDisplay()).toEqual({ sort: "newest", show: "elements", text });
  });

  it("shows every part of an element's text by default (Д32)", () => {
    expect(getFeedDisplay().text).toBe(ALL_FEED_TEXT_PARTS);
    expect(ALL_FEED_TEXT_PARTS).toMatchObject({ name: true, headingAndText: true, author: true });
  });

  it("keeps each text part's switch for the next launch, in one key (Д32)", () => {
    setFeedTextPart("name", false);
    setFeedTextPart("author", false);
    expect(JSON.parse(window.localStorage.getItem(FEED_TEXT_STORAGE_KEY) ?? "null"))
      .toEqual({ name: false, heading_and_text: true, author: false });
    reloadFeedDisplay();
    // One object per combination: the parts compare by identity.
    expect(getFeedDisplay().text).toBe(feedTextParts({ name: false, headingAndText: true, author: false }));
  });

  it("reads a damaged or partial value of the text parts as shown (Д32)", () => {
    window.localStorage.setItem(FEED_TEXT_STORAGE_KEY, "{broken");
    reloadFeedDisplay();
    expect(getFeedDisplay().text).toBe(ALL_FEED_TEXT_PARTS);
    window.localStorage.setItem(FEED_TEXT_STORAGE_KEY, JSON.stringify({ author: false, name: "no" }));
    reloadFeedDisplay();
    expect(getFeedDisplay().text).toBe(feedTextParts({ name: true, headingAndText: true, author: false }));
  });
});
