// The words the open element's association headings show (DESIGN_SYSTEM.md,
// «Словарь сущностей (UI-нейминг)»: the entity is an Element on screen).

import { describe, expect, it } from "vitest";
import { authorFeedHint } from "./elementAssociations";

describe("the author heading's hint", () => {
  it("names the author's elements with no old word for them", () => {
    expect(authorFeedHint("Ann")).toBe("All elements by Ann");
    expect(authorFeedHint("Ann")).not.toMatch(/\bcards?\b/i);
  });
});
