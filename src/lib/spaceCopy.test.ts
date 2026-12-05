import { beforeEach, describe, expect, it, vi } from "vitest";
import { copyElementsHere, copyElementsToSpace } from "./commands";
import { clearActionFailures, useActionFailures } from "./actionFailures";
import { alreadyThereTitle, copyFailureMessage, copyHere, copyToSpace, copyToSpaceId } from "./spaceCopy";
import { renderHook } from "@testing-library/react";

vi.mock("./commands", () => ({
  copyElementsHere: vi.fn(),
  copyElementsToSpace: vi.fn(),
  listSpaces: vi.fn(async () => []),
}));

const hereMock = vi.mocked(copyElementsHere);
const toSpaceMock = vi.mocked(copyElementsToSpace);

function notices() {
  return renderHook(() => useActionFailures()).result.current;
}

// Copies of elements in another space (SPEC_OUTSIDE_WINDOW.md, «Копия в другое
// пространство»): what the tab says of them.
describe("spaceCopy", () => {
  beforeEach(() => {
    clearActionFailures();
    hereMock.mockReset();
    toSpaceMock.mockReset();
  });

  it("says when the space already holds the elements, and nothing when all were copied", async () => {
    hereMock.mockResolvedValueOnce({ copied: 1, already_there: 2, space_name: "Work" });
    await copyHere("v1", ["a", "b", "c"], "Ideas");
    expect(hereMock).toHaveBeenCalledWith("v1", ["a", "b", "c"], "Ideas");
    expect(notices()).toEqual([
      { kind: "copy-to-space", title: "2 elements already in “Work”", summary: "1 copied.", messages: [] },
    ]);
    toSpaceMock.mockResolvedValueOnce({ copied: 1, already_there: 0, space_name: "Work" });
    await copyToSpace("v2", ["a"]);
    expect(notices()).toEqual([]);
    expect(alreadyThereTitle(1, "Work")).toBe("Already in “Work”");
  });

  it("says why a copy was refused", async () => {
    toSpaceMock.mockRejectedValueOnce({ kind: "in_cloud", names: ["photo.jpg"] });
    await copyToSpace("v2", ["a"]);
    expect(notices()).toEqual([
      {
        kind: "copy-to-space",
        title: "Could not copy the element",
        messages: ["photo.jpg is still in iCloud. Mine asked iCloud for it; copy again once it is here."],
      },
    ]);
    expect(copyFailureMessage({ kind: "collection_not_found", collection: "Ideas" })).toBe("The collection “Ideas” is not in the space.");
    expect(copyToSpaceId("copy-to:v9")).toBe("v9");
    expect(copyToSpaceId("copy-media")).toBeNull();
  });
});
