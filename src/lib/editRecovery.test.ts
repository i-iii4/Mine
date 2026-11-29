import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { discardUnsavedEdits, dismissEditRecovery, keepUnsavedEdits, listEditRecovery } from "./editRecovery";

// SPEC_EDITING.md, Л3.10: the wrappers name the commands of
// `commands/edit_recovery.rs` with their arguments as Tauri takes them.

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
}));

beforeEach(() => {
  vi.mocked(invoke).mockClear();
});

describe("the commands of the copies of unsaved text (Л3.10)", () => {
  it("call the backend's commands by their names", async () => {
    await keepUnsavedEdits({ slug: "Elements/Plan", body: "text", reason: "conflict", copy: null });
    await discardUnsavedEdits("Elements/Plan", "Plan copy.md");
    await listEditRecovery();
    await dismissEditRecovery(["Plan copy.md"]);
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["keep_unsaved_edits", { params: { slug: "Elements/Plan", body: "text", reason: "conflict", copy: null } }],
      ["discard_unsaved_edits", { slug: "Elements/Plan", copy: "Plan copy.md" }],
      ["list_edit_recovery"],
      ["dismiss_edit_recovery", { copies: ["Plan copy.md"] }],
    ]);
  });
});
