import { followNoteRename, holdNoteForEditing, isNoteHeldForEditing, noteMissingFromIndex } from "./noteEditSessions";

describe("the editor's holds of notes (SPEC_EDITING.md, Л4.8, Л4.9)", () => {
  it("follows a rename, tells the session the new name and answers for it", () => {
    const renamed = vi.fn();
    const hold = holdNoteForEditing("Elements/Old", { renamed, missing: vi.fn() });
    expect(isNoteHeldForEditing("Elements/Old")).toBe(true);
    followNoteRename("Elements/Old", "Elements/New");
    expect(renamed).toHaveBeenCalledWith("Elements/New");
    expect(hold.slug).toBe("Elements/New");
    expect(isNoteHeldForEditing("Elements/Old")).toBe(false);
    expect(isNoteHeldForEditing("Elements/New")).toBe(true);
    hold.release();
    expect(isNoteHeldForEditing("Elements/New")).toBe(false);
  });

  it("tells only the sessions of a note that left the index, and forgets released ones", () => {
    const missing = vi.fn();
    const other = vi.fn();
    const hold = holdNoteForEditing("Elements/Gone", { renamed: vi.fn(), missing });
    const kept = holdNoteForEditing("Elements/Kept", { renamed: vi.fn(), missing: other });
    noteMissingFromIndex("Elements/Gone");
    expect(missing).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    hold.release();
    hold.release();
    noteMissingFromIndex("Elements/Gone");
    expect(missing).toHaveBeenCalledTimes(1);
    kept.release();
  });

  it("ignores a rename of a note nobody holds and a rename to itself", () => {
    const renamed = vi.fn();
    const hold = holdNoteForEditing("Elements/A", { renamed, missing: vi.fn() });
    followNoteRename("Elements/B", "Elements/C");
    followNoteRename("Elements/A", "Elements/A");
    expect(renamed).not.toHaveBeenCalled();
    hold.release();
  });
});
