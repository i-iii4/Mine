import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActionFailureNotices } from "./ActionFailureNotices";

// SPEC_EDITING.md, Л2.8; SPEC_CLOUD_STORAGE.md, Х30: a note iCloud is bringing
// down is a state of the file, not a failure.

describe("the notices of the tab's actions", () => {
  it("shows a failure with its error in the destructive tone and a cross", () => {
    render(<ActionFailureNotices failures={[{ kind: "note-edit", title: "Could not edit the note", messages: ["“Note.md” is read-only."] }]} />);
    expect(screen.getByText("“Note.md” is read-only.")).toHaveClass("text-destructive");
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("shows a download in the quiet tone of the Keep Downloaded advice, with the percent and no cross", () => {
    render(
      <ActionFailureNotices
        failures={[{ kind: "note-edit", title: "Downloading from iCloud", messages: ["“Note.md” becomes editable when it arrives."], download: { percent: 41 } }]}
      />,
    );
    const line = screen.getByText("“Note.md” becomes editable when it arrives.");
    expect(line).toHaveClass("text-muted-foreground");
    expect(line).not.toHaveClass("text-destructive");
    expect(line).not.toHaveAttribute("data-action-failure-notice");
    expect(screen.getByText("41%")).toHaveClass("tabular-nums");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows no number while the system publishes none (Х4)", () => {
    const { container } = render(
      <ActionFailureNotices
        failures={[{ kind: "note-edit", title: "Downloading from iCloud", messages: ["“Note.md” becomes editable when it arrives."], download: { percent: null } }]}
      />,
    );
    expect(container.querySelector("[data-action-download-percent]")).toBeNull();
    expect(container.textContent).not.toMatch(/%/);
  });
});
