import { describe, expect, it } from "vitest";
import { openPlaceOf } from "./openPlace";

// ⌘-click opens a new tab and ⇧⌘-click a new window, as in a browser; ⇧ alone
// is the selection's (SPEC_TABS.md, В82; user's decision of 02.12.2026).
describe("openPlaceOf", () => {
  it("reads the place a click asks for from its modifiers", () => {
    expect(openPlaceOf({ metaKey: false, shiftKey: false })).toBe("here");
    expect(openPlaceOf({ metaKey: false, shiftKey: true })).toBe("here");
    expect(openPlaceOf({ metaKey: true, shiftKey: false })).toBe("tab");
    expect(openPlaceOf({ metaKey: true, shiftKey: true })).toBe("window");
  });
});
