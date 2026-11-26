import { describe, expect, it } from "vitest";
import { getDisplayTitle, getFileName, getMediaOwnTitle, getNavigationLabel } from "@/lib/displayTitle";

const element = { slug: "Notes/Sunset", fallback_label: "Sunset", content_heading: null, display_title: null, title: null };

describe("the visible title of an element (SPEC_DISPLAY_TITLE.md)", () => {
  it("prefers the body heading, then the display title, then the legacy title", () => {
    expect(getDisplayTitle({ ...element, content_heading: " Heading ", display_title: "Shown", title: "Old" })).toBe("Heading");
    expect(getDisplayTitle({ ...element, display_title: "Shown", title: "Old" })).toBe("Shown");
    expect(getDisplayTitle({ ...element, title: "Old" })).toBe("Old");
    expect(getDisplayTitle(element)).toBeNull();
  });

  it("names the element by its fallback label when it has no title", () => {
    expect(getNavigationLabel(element)).toBe("Sunset");
    expect(getNavigationLabel({ ...element, fallback_label: " " })).toBe("Notes/Sunset");
  });

  it("gives the file name without the folder", () => {
    expect(getFileName({ slug: "Notes/Sunset" })).toBe("Sunset");
    expect(getFileName({ slug: "Sunset" })).toBe("Sunset");
  });

  it("gives a media element only its body heading", () => {
    expect(getMediaOwnTitle({ content_heading: " Photo " })).toBe("Photo");
    expect(getMediaOwnTitle({ content_heading: null })).toBeNull();
  });
});
