import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dismissEditRecovery, EDIT_RECOVERY_CHANGED_EVENT, listEditRecovery } from "@/lib/editRecovery";
import { revealInFinder } from "@/lib/systemActions";
import type { KeptEdits } from "@/types";
import { EDIT_RECOVERY_TITLE, EditRecoveryNotice, editRecoveryLine } from "./EditRecoveryNotice";

// SPEC_EDITING.md, Л3.10 (ЛВ2 (в)): when the space opens, its lead tab names
// the copies of text that did not reach their notes, with Reveal in Finder;
// the cross stops naming them and removes nothing.

vi.mock("@/lib/editRecovery", () => ({
  EDIT_RECOVERY_CHANGED_EVENT: "edit-recovery-changed",
  listEditRecovery: vi.fn(),
  dismissEditRecovery: vi.fn(async () => undefined),
}));

vi.mock("@/lib/systemActions", () => ({
  revealInFinder: vi.fn(),
}));

const NEWEST: KeptEdits = {
  copy: "Plan (edits from Mine 2026-11-29 14.03.12).md",
  note: "Elements/Plan.md",
  kept_at: "2026-11-29T14:03:12",
  path: "/data/vaults/space/edit-recovery/Plan (edits from Mine 2026-11-29 14.03.12).md",
};
const OLDER: KeptEdits = {
  copy: "Ideas (edits from Mine 2026-11-28 09.00.00).md",
  note: "Elements/Ideas.md",
  kept_at: "2026-11-28T09:00:00",
  path: "/data/vaults/space/edit-recovery/Ideas (edits from Mine 2026-11-28 09.00.00).md",
};

beforeEach(() => {
  vi.mocked(listEditRecovery).mockReset();
  vi.mocked(dismissEditRecovery).mockClear();
  vi.mocked(revealInFinder).mockClear();
});

describe("the notice of unsaved text (Л3.10)", () => {
  it("names the copy left by the last run when the space opens, and reveals it in Finder", async () => {
    vi.mocked(listEditRecovery).mockResolvedValue([NEWEST]);
    render(<EditRecoveryNotice />);
    expect(await screen.findByText(EDIT_RECOVERY_TITLE)).toBeInTheDocument();
    expect(screen.getByText(editRecoveryLine(["Elements/Plan.md"]))).toBeInTheDocument();
    expect(editRecoveryLine(["Elements/Plan.md"])).toBe("Your edits to “Plan.md” did not reach the file. Mine kept a copy.");
    fireEvent.click(screen.getByRole("button", { name: "Reveal in Finder" }));
    expect(revealInFinder).toHaveBeenCalledWith(NEWEST.path);
    // Revealing is not closing: the person closes the notice once they took the text.
    expect(screen.getByText(EDIT_RECOVERY_TITLE)).toBeInTheDocument();
  });

  it("counts several copies, reveals the newest and closes for all of them", async () => {
    vi.mocked(listEditRecovery).mockResolvedValue([NEWEST, OLDER]);
    render(<EditRecoveryNotice />);
    expect(await screen.findByText(editRecoveryLine([NEWEST.note, OLDER.note]))).toBeInTheDocument();
    expect(editRecoveryLine([NEWEST.note, OLDER.note])).toBe("Your edits to 2 notes did not reach their files. Mine kept copies.");
    fireEvent.click(screen.getByRole("button", { name: "Reveal in Finder" }));
    expect(revealInFinder).toHaveBeenCalledWith(NEWEST.path);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismissEditRecovery).toHaveBeenCalledWith([NEWEST.copy, OLDER.copy]);
    expect(screen.queryByText(EDIT_RECOVERY_TITLE)).not.toBeInTheDocument();
  });

  it("shows nothing without copies, and lists again when a session ends with one", async () => {
    vi.mocked(listEditRecovery).mockResolvedValueOnce([]).mockResolvedValueOnce([NEWEST]);
    render(<EditRecoveryNotice />);
    await waitFor(() => expect(listEditRecovery).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(EDIT_RECOVERY_TITLE)).not.toBeInTheDocument();
    // The page listens once its subscription took hold.
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.dispatchEvent(new CustomEvent(EDIT_RECOVERY_CHANGED_EVENT, { detail: { event: EDIT_RECOVERY_CHANGED_EVENT, payload: null } }));
    });
    expect(await screen.findByText(EDIT_RECOVERY_TITLE)).toBeInTheDocument();
  });
});
