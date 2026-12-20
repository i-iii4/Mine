import { useState } from "react";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  useBarCommands,
  useKeyboardPlace,
  useOfferedBarCommands,
  type BarOffers,
  type KeyboardPlace,
  type OfferedEntry,
} from "./barCommands";
import { markSidebarKeyboardHeld } from "./sidebarKeyboardFocus";

const seen: { entries: ReadonlyMap<string, OfferedEntry>; place: KeyboardPlace | null; renders: number } = {
  entries: new Map(),
  place: null,
  renders: 0,
};
function Bar() {
  seen.entries = useOfferedBarCommands();
  seen.place = useKeyboardPlace();
  seen.renders += 1;
  return null;
}
function Owner({ offers }: { offers: BarOffers }) {
  useBarCommands(offers);
  return null;
}

describe("the bottom bar's offered commands", () => {
  it("shows an owner's entries while it is mounted and takes them away with it, whatever its parent passes", () => {
    const run = vi.fn();
    const view = render(<><Owner offers={{ "close-element": { run }, navigate: {}, other: null }} /><Bar /></>);
    expect([...seen.entries.keys()].sort()).toEqual(["close-element", "navigate"]);
    expect(seen.entries.get("navigate")?.pressable).toBe(false);
    act(() => seen.entries.get("close-element")!.run("pointer"));
    expect(run).toHaveBeenCalledWith("pointer");
    view.rerender(<Bar />);
    expect(seen.entries.size).toBe(0);
  });

  it("presses the owner's latest act without offering anew, so the owner's render does not loop through the bar", () => {
    let setCount: (next: number) => void = () => {};
    const acts: number[] = [];
    function Counting() {
      const [count, set] = useState(0);
      setCount = set;
      useBarCommands({ "open-focused": { run: () => acts.push(count) } });
      return null;
    }
    render(<><Counting /><Bar /></>);
    const before = seen.renders;
    act(() => setCount(5));
    expect(seen.renders).toBe(before);
    act(() => seen.entries.get("open-focused")!.run("key"));
    expect(acts).toEqual([5]);
  });

  it("names an entry by its command and by the name the state gives it", () => {
    render(<><Owner offers={{ "element-menu": { run: () => {}, command: "batch-menu" }, "related-open": { run: () => {}, name: "Source" } }} /><Bar /></>);
    expect(seen.entries.get("element-menu")).toMatchObject({ command: "batch-menu", name: null });
    expect(seen.entries.get("related-open")).toMatchObject({ command: "related-open", name: "Source" });
  });
});

describe("where the keyboard stands", () => {
  it("holds still while the focus goes over to a pressed entry: between the two events it is nowhere", async () => {
    document.body.innerHTML = '<button id="from"></button><div data-bottom-action-bar><button id="entry"></button></div>';
    const from = document.querySelector<HTMLElement>("#from")!;
    const entry = document.querySelector<HTMLElement>("#entry")!;
    const { container } = render(<Bar />);
    act(() => from.focus());
    expect(seen.place?.target).toBe(from);
    const before = seen.renders;
    // A browser runs microtasks between `focusout` and `focusin` of one move,
    // the body holding the focus meanwhile; jsdom does not, so the move is
    // given in its steps.
    const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
    await act(async () => { from.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: entry })); });
    active.mockReturnValue(entry);
    await act(async () => { entry.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: from })); });
    active.mockRestore();
    expect(seen.place?.target).toBe(from);
    expect(seen.renders).toBe(before);
    container.remove();
  });

  it("follows the focus, keeps the place before a press on the bar, and hears the sidebar take the keyboard", () => {
    const field = document.createElement("input");
    const bar = document.createElement("div");
    bar.setAttribute("data-bottom-action-bar", "");
    const entry = document.createElement("button");
    bar.append(entry);
    document.body.append(field, bar);
    try {
      render(<Bar />);
      act(() => field.focus());
      expect(seen.place?.target).toBe(field);
      act(() => entry.focus());
      expect(seen.place?.target).toBe(field);
      act(() => markSidebarKeyboardHeld(true));
      expect(seen.place?.sidebarHolds).toBe(true);
      act(() => markSidebarKeyboardHeld(false));
      expect(seen.place?.sidebarHolds).toBe(false);
    } finally {
      field.remove();
      bar.remove();
    }
  });
});
