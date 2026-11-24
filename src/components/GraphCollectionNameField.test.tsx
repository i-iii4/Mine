import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NAME_REFUSAL_NOTICE_MS, NAME_REFUSED_SHAKE_MS, useNameEdit } from "@/hooks/useNameEdit";
import { SYSTEM_SANS_STACK } from "@/lib/fontChoice";
import { GraphCollectionNameField } from "./GraphCollectionNameField";

// The field on a pill (SPEC_GRAPH_VIEW.md, «Меню коллекции и
// переименование на месте», МК3 and МК4): the graph owns where it stands,
// the field owns the edit.
function Harness({ save }: { save: (typed: string) => Promise<void> }) {
  const [editing, setEditing] = useState(true);
  const edit = useNameEdit({
    current: "Design",
    save,
    reasonOf: (error) => (error instanceof Error ? error.message : String(error)),
    end: () => setEditing(false),
  });
  return (
    <GraphCollectionNameField
      anchorRef={null}
      label="Design"
      editing={editing}
      restWidth={72}
      edit={edit}
    />
  );
}

const field = () => document.querySelector<HTMLInputElement>("[data-graph-collection-name-input]");
const anchor = () => document.querySelector<HTMLElement>("[data-graph-collection-name-anchor]");

describe("GraphCollectionNameField", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens focused with the whole name selected, in the pill's own font", () => {
    render(<Harness save={vi.fn(async () => undefined)} />);

    const input = screen.getByRole("textbox", { name: "Rename collection" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Design");
    expect([(input as HTMLInputElement).selectionStart, (input as HTMLInputElement).selectionEnd]).toEqual([0, 6]);
    expect(input.style.fontFamily).toBe(SYSTEM_SANS_STACK);
    expect(input.className).toContain("rounded-pill");
    expect(input.className).toContain("h-7");
    expect(input.className).toContain("px-3");
  });

  it("saves on Enter and closes, Escape keeps the old name", async () => {
    const save = vi.fn(async () => undefined);
    const { unmount } = render(<Harness save={save} />);

    fireEvent.change(field()!, { target: { value: "Design 2" } });
    await act(async () => {
      fireEvent.keyDown(field()!, { key: "Enter" });
    });
    expect(save).toHaveBeenCalledWith("Design 2");
    expect(field()).toBeNull();
    unmount();

    render(<Harness save={save} />);
    fireEvent.change(field()!, { target: { value: "Other" } });
    fireEvent.keyDown(field()!, { key: "Escape" });
    expect(field()).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("shakes a name refused on Enter and keeps the field; one refused as it was left keeps its reason under the pill a moment", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => {
      throw new Error("Taken");
    });
    render(<Harness save={save} />);

    fireEvent.change(field()!, { target: { value: "Research" } });
    await act(async () => {
      fireEvent.keyDown(field()!, { key: "Enter" });
    });
    expect(field()).toHaveAttribute("data-name-refused");
    expect(field()).toHaveAttribute("readonly");
    await act(async () => {
      vi.advanceTimersByTime(NAME_REFUSED_SHAKE_MS);
    });
    expect(field()).not.toHaveAttribute("data-name-refused");
    expect(field()).toHaveValue("Research");

    await act(async () => {
      fireEvent.blur(field()!);
    });
    await act(async () => {
      vi.advanceTimersByTime(NAME_REFUSED_SHAKE_MS);
    });
    expect(field()).toBeNull();
    // The anchor stays the pill's width, under no pointer, while the reason
    // stands.
    expect(anchor()).toHaveClass("pointer-events-none");
    expect(anchor()!.firstElementChild).toHaveStyle({ width: "72px" });
    expect(document.querySelector("[data-graph-collection-name-notice]")).toHaveTextContent("Taken");
    await act(async () => {
      vi.advanceTimersByTime(NAME_REFUSAL_NOTICE_MS);
    });
    expect(document.querySelector("[data-graph-collection-name-notice]")).toBeNull();
  });
});
