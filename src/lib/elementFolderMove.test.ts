import { describe, expect, it } from "vitest";

import { followElementFolder, followElementFolderSet } from "./elementFolderMove";

// The prefixes the backend sends (SPEC_ELEMENT_NAMING.md, ЭН7.4, step 6);
// the old one is spelled by the module of old names on the Rust side.
const move = { from: "Old/", to: "Elements/" };

describe("the folder of elements moved", () => {
  it("moves a slug in the folder and leaves any other", () => {
    expect(followElementFolder("Old/Sub/Note", move)).toBe("Elements/Sub/Note");
    expect(followElementFolder("Collections/Art", move)).toBe("Collections/Art");
    expect(followElementFolder("Older/Note", move)).toBe("Older/Note");
  });

  it("gives the same set back when nothing in it moved", () => {
    const untouched = new Set(["Collections/Art", "Note"]);
    expect(followElementFolderSet(untouched, move)).toBe(untouched);
    expect([...followElementFolderSet(new Set(["Old/A", "Note"]), move)]).toEqual(["Elements/A", "Note"]);
  });
});
