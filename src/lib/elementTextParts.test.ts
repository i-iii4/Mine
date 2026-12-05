// The parts of an element's text and its name (SPEC_ELEMENT_UNIFIED.md, Е17;
// SPEC_FEED_DISPLAY.md, Д32; user's decision of 05.12.2026).
import { describe, expect, it } from "vitest";
import { deriveElementLayoutDescriptor } from "./elementLayout";
import { computeElementHeight } from "./elementHeight";
import { elementHasExactDeterministicHeight } from "./gridLayoutReadiness";
import { ALL_FEED_TEXT_PARTS, feedTextParts, type FeedTextParts } from "./feedDisplay";
import {
  EVERY_TEXT_PARTS,
  NAMED_ELEMENTS,
  articleNamedByHeading,
  countedWordWidths,
  lonePicture,
  noteWithOtherHeading,
  postNamedByText,
} from "@/test/namedElements";
import type { LightElement } from "@/types";

const WITHOUT_NAME = feedTextParts({ name: false, headingAndText: true, author: true });
const NOTHING = feedTextParts({ name: false, headingAndText: false, author: false });

/** What the element's text part shows, top to bottom, its empty parts left out. */
function shown(element: LightElement, parts: FeedTextParts = ALL_FEED_TEXT_PARTS): Record<string, string> {
  const { name, title, text, author } = deriveElementLayoutDescriptor(element, "elements", parts).text;
  return Object.fromEntries(Object.entries({ name, title, text, author }).filter(([, value]) => value !== ""));
}

describe("the four elements of the user's decision, every part on", () => {
  it("names an article by its file name, and does not show the heading that repeats it", () => {
    expect(shown(articleNamedByHeading())).toEqual({
      name: "The Man Under The City",
      text: "1:04 · The Man Under The City 1:53 · A wish from thee, a wish from me.",
      author: "@ashipwright",
    });
  });

  it("goes on with a post's text at the first word its name does not say", () => {
    expect(shown(postNamedByText())).toEqual({
      name: "Every sea king knows the wind that carries a wager for glor",
      text: "or fall; there's no way back.",
      author: "@seaking",
    });
  });

  it("gives a picture alone its name, under its picture", () => {
    expect(shown(lonePicture())).toEqual({ name: "IMG_0042" });
    const descriptor = deriveElementLayoutDescriptor(lonePicture(), "elements");
    expect(descriptor.textUnderMedia).toBe(true);
    // Text on Hover keeps the name for the lift's caption.
    expect(deriveElementLayoutDescriptor(lonePicture(), "media").textShown).toBe("on-lift");
  });

  it("shows a heading that is not the name under the name", () => {
    expect(shown(noteWithOtherHeading())).toEqual({
      name: "Notes 2026-12-05",
      title: "Sunset in Tokyo",
      text: "Evening light over the bay.",
    });
  });
});

describe("the four elements without the name: as before 05.12.2026", () => {
  it.each([
    [articleNamedByHeading, { title: "The Man Under The City", text: "1:04 · The Man Under The City 1:53 · A wish from thee, a wish from me.", author: "@ashipwright" }],
    [postNamedByText, { text: "Every sea king knows the wind that carries a wager for glory or fall; there's no way back.", author: "@seaking" }],
    [lonePicture, {}],
    [noteWithOtherHeading, { title: "Sunset in Tokyo", text: "Evening light over the bay." }],
  ] as const)("%#: the heading in the first line, the text whole", (make, expected) => {
    expect(shown(make(), WITHOUT_NAME)).toEqual(expected);
  });

  it("leaves a picture its media alone, its media ending the element", () => {
    const descriptor = deriveElementLayoutDescriptor(lonePicture(), "elements", WITHOUT_NAME);
    expect(descriptor.mode).toBe("content");
    expect(descriptor.textUnderMedia).toBe(false);
  });
});

describe("every choice of the switches (Д32)", () => {
  it.each(NAMED_ELEMENTS)("shows of %s exactly the parts switched on", (_kind, make) => {
    const all = shown(make());
    const without = shown(make(), WITHOUT_NAME);
    for (const parts of EVERY_TEXT_PARTS) {
      const got = shown(make(), parts);
      expect(Object.hasOwn(got, "name")).toBe(parts.name);
      if (!parts.headingAndText) {
        expect(got.title).toBeUndefined();
        expect(got.text).toBeUndefined();
      } else {
        // With the name the heading and the text are those cut after it.
        const source = parts.name ? all : without;
        expect(got.title).toBe(source.title);
        expect(got.text).toBe(source.text);
      }
      expect(got.author).toBe(parts.author ? all.author : undefined);
    }
  });

  it("leaves an element without media and with nothing switched on without content (Е8)", () => {
    expect(deriveElementLayoutDescriptor(noteWithOtherHeading(), "elements", NOTHING).mode).toBe("empty");
    const picture = deriveElementLayoutDescriptor(lonePicture(), "elements", NOTHING);
    expect(picture.mode).toBe("content");
    expect(picture.textUnderMedia).toBe(false);
  });

  it("keeps one descriptor per presentation and choice", () => {
    const element = noteWithOtherHeading();
    for (const parts of EVERY_TEXT_PARTS) {
      expect(deriveElementLayoutDescriptor(element, "elements", parts))
        .toBe(deriveElementLayoutDescriptor(element, "elements", feedTextParts({ ...parts })));
    }
  });
});

describe("the height of the name's line (Д25, Д32)", () => {
  const COLUMN = 320;

  it("is one 16px line under a picture, 12px over it and 12px under it, for a short name", () => {
    const picture = lonePicture();
    const widths = countedWordWidths(picture);
    expect(computeElementHeight(picture, COLUMN, widths, "elements", ALL_FEED_TEXT_PARTS)
      - computeElementHeight(picture, COLUMN, widths, "elements", WITHOUT_NAME)).toBe(12 + 16 + 12);
  });

  it("adds the 10px gap between the name and the heading under it (Д25)", () => {
    const note = { ...noteWithOtherHeading(), author: "Ann", preview_text: "Evening light over the bay. ".repeat(6).trim() };
    const widths = countedWordWidths(note);
    const headingOnly = feedTextParts({ name: false, headingAndText: true, author: true });
    expect(computeElementHeight(note, COLUMN, widths, "elements", ALL_FEED_TEXT_PARTS)
      - computeElementHeight(note, COLUMN, widths, "elements", headingOnly)).toBe(16 + 10);
  });

  it("takes two lines at most for a long name, as the title did (Е5)", () => {
    const post = postNamedByText();
    const widths = countedWordWidths(post);
    const nameOnly = feedTextParts({ name: true, headingAndText: false, author: false });
    // At 180px the name's 59 characters take more than three lines of 162px:
    // two are kept, 12px over them and 12px under them, letter to letter 14.
    expect(computeElementHeight(post, 180, widths, "elements", nameOnly)
      - computeElementHeight(post, 180, widths, "elements", NOTHING)).toBe(12 + 2 * 16 + 12);
  });

  it("needs the word widths of a picture alone once its name is shown", () => {
    const picture = lonePicture();
    expect(elementHasExactDeterministicHeight(picture, new Map(), "elements", WITHOUT_NAME)).toBe(true);
    expect(elementHasExactDeterministicHeight(picture, new Map(), "elements", ALL_FEED_TEXT_PARTS)).toBe(false);
    expect(elementHasExactDeterministicHeight(picture, new Map(), "media", ALL_FEED_TEXT_PARTS)).toBe(true);
  });

  it("is the same in Text on Hover and Media Only for an element with media", () => {
    const article = articleNamedByHeading();
    const widths = countedWordWidths(article);
    for (const parts of EVERY_TEXT_PARTS) {
      expect(computeElementHeight(article, COLUMN, widths, "media", parts))
        .toBe(computeElementHeight(article, COLUMN, widths, "media-only", parts));
    }
  });
});

describe("a post whose name skipped its quoted post's author line (user's report of 05.12.2026)", () => {
  const post = (): LightElement => ({
    ...postNamedByText(),
    slug: "Elements/UI so clean even my deadlines look good ⚡ Invoices so clean clients pay early",
    body: "UI so clean even my deadlines look good ⚡",
    preview_text: "UI so clean even my deadlines look good ⚡ Edo @edo_lunardi Invoices so clean clients pay early 🫧",
    author: "@edo_lunardi",
  });

  it("does not repeat the name, under the media and in the lift's caption alike", () => {
    for (const show of ["elements", "media"] as const) {
      const { name, text } = deriveElementLayoutDescriptor(post(), show).text;
      expect(name).toBe("UI so clean even my deadlines look good ⚡ Invoices so clean clients pay early");
      expect(text).toBe("🫧");
    }
  });
});

