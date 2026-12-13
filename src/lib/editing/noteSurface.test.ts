import { describe, expect, it } from "vitest";

import { noteSurface } from "./noteSurface";

// SPEC_EDITING.md, Л1, Л2; SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1: the open element
// asks for the editor for every element, the backend's answer decides.
describe("the surface of the open element's body", () => {
  it("opens the editor once the whole body has come, whatever the element holds", () => {
    expect(noteSurface({ body_hash: "hash-1" })).toEqual({ kind: "editor" });
  });

  it("waits in the reading mode for the whole body (Л2.1)", () => {
    expect(noteSurface({})).toEqual({ kind: "reading", reason: "body_not_read" });
    expect(noteSurface({ body_hash: null })).toEqual({ kind: "reading", reason: "body_not_read" });
    expect(noteSurface({ body_hash: "" })).toEqual({ kind: "reading", reason: "body_not_read" });
  });

  it("stays in the reading mode where a check turned the editor off", () => {
    expect(noteSurface({ body_hash: "hash-0" }, true)).toEqual({ kind: "editor" });
    expect(noteSurface({ body_hash: "hash-0" }, false)).toEqual({ kind: "reading", reason: "editing_off" });
  });
});
