import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getCommandOverrides, setCommandOverrides } from "@/lib/commandRegistry";
import { ShortcutsPage } from "./ShortcutsPage";

const saveMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));

vi.mock("@/lib/commands", () => ({
  listShortcutOverrides: vi.fn().mockResolvedValue({}),
  saveShortcutOverrides: saveMock,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

const row = (command: string) =>
  document.querySelector(`[data-shortcut-row="${command}"]`) as HTMLElement;

const shortcut = (command: string) => within(row(command)).getByRole("button", {
  name: /^(Change|Press new) shortcut for/i,
});

describe("ShortcutsPage", () => {
  beforeEach(() => {
    setCommandOverrides({});
    saveMock.mockReset().mockResolvedValue(null);
  });

  it("shows a group for every place with a command to show, and no empty one", () => {
    render(<ShortcutsPage />);
    const groups = [...document.querySelectorAll("[data-shortcuts-group]")];
    expect(groups.map((group) => group.getAttribute("data-shortcuts-group"))).toEqual(["global", "element"]);
    for (const group of groups) expect(group.querySelector("[data-shortcut-row]")).toBeInTheDocument();
  });

  it("shows the key that opens a menu once, for every place it works in", () => {
    render(<ShortcutsPage />);
    const menus = [...document.querySelectorAll("[data-shortcut-row]")].filter((each) => each.textContent?.includes("⌘K"));
    expect(menus.map((each) => each.getAttribute("data-shortcut-row"))).toEqual(["open-menu"]);
    expect(menus[0]).toHaveTextContent("Open menu");
  });

  it("hides structural keys and uses the binding itself as the editor control", () => {
    render(<ShortcutsPage />);
    expect(row("navigate")).toBeNull();
    expect(row("toggle-view")).toBeNull();
    expect(shortcut("find-elements")).toHaveTextContent("⌘F");
    expect(within(row("find-elements")).queryByText("Change")).not.toBeInTheDocument();
  });

  it("lists the chords macOS owns as references that cannot be changed", () => {
    // SPEC_TABS.md, В57: the tab commands show their fixed chords.
    render(<ShortcutsPage />);
    const references = (command: string) =>
      [...row(command).querySelectorAll("[data-shortcut-reference]")].map((chip) => chip.textContent);

    expect(references("new-tab")).toEqual(["⌘T"]);
    expect(references("new-window")).toEqual(["⌘N"]);
    expect(references("close-tab")).toEqual(["⌘W"]);
    expect(references("close-window")).toEqual(["⇧⌘W"]);
    expect(references("next-tab")).toEqual(["⇧⌘]", "⌃⇥"]);
    expect(references("previous-tab")).toEqual(["⇧⌘[", "⌃⇧⇥"]);
    expect(references("select-tab")).toEqual(["⌘1…⌘8"]);
    expect(references("select-last-tab")).toEqual(["⌘9"]);
    expect(references("settings")).toEqual(["⌘,"]);

    for (const command of ["new-tab", "next-tab", "select-tab", "settings"]) {
      expect(row(command)).toHaveAttribute("data-shortcut-fixed");
      expect(within(row(command)).queryByRole("button")).toBeNull();
    }
    expect(within(row("new-tab")).getByText("New Tab")).toBeInTheDocument();
    // The keystroke-reference body: the unpressable frame, no fill, no hover,
    // and the secondary step, since the chord works.
  });

  it("lists the editable commands of a group before the fixed ones", () => {
    render(<ShortcutsPage />);
    const global = document.querySelector('[data-shortcuts-group="global"]')!;
    const rows = [...global.querySelectorAll("[data-shortcut-row]")];
    const firstFixed = rows.findIndex((node) => node.hasAttribute("data-shortcut-fixed"));
    expect(firstFixed).toBeGreaterThan(0);
    expect(rows.slice(firstFixed).every((node) => node.hasAttribute("data-shortcut-fixed"))).toBe(true);
  });

  it("refuses a tab chord when recording another command", () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("copy-path"));
    fireEvent.keyDown(shortcut("copy-path"), { key: "1", code: "Digit1", metaKey: true });
    expect(within(row("copy-path")).getByRole("alert")).toHaveTextContent("macOS");

    // A US layout reports ⇧⌘[ as "{"; the physical bracket is what counts.
    fireEvent.keyDown(shortcut("copy-path"), {
      key: "{", code: "BracketLeft", metaKey: true, shiftKey: true,
    });
    expect(within(row("copy-path")).getByRole("alert")).toHaveTextContent("macOS");
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("records a bracket by its physical key whatever the layout prints", async () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("copy-path"));
    // ⌥[ prints a quote mark on a US Mac layout.
    fireEvent.keyDown(shortcut("copy-path"), {
      key: "“", code: "BracketLeft", metaKey: true, altKey: true,
    });
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({
      "copy-path": { key: "[", meta: true, shift: false, alt: true, ctrl: false },
    }));
  });

  it("records a valid combination in the same row and saves it immediately", async () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("find-elements"));
    expect(shortcut("find-elements")).toHaveFocus();
    expect(shortcut("find-elements")).toHaveAttribute("aria-pressed", "true");
    expect(shortcut("find-elements")).toHaveTextContent("Press keys");
    expect(row("find-elements").querySelector("[data-shortcut-editor]")).toBeNull();

    fireEvent.keyDown(shortcut("find-elements"), {
      key: "e", code: "KeyE", metaKey: true, altKey: true,
    });

    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({
      "find-elements": { key: "e", meta: true, shift: false, alt: true, ctrl: false },
    }));
    await waitFor(() => expect(shortcut("find-elements")).toHaveTextContent("⌥⌘E"));
    expect(shortcut("find-elements")).toHaveFocus();
    expect(shortcut("find-elements")).toHaveAttribute("aria-pressed", "false");
  });

  it("shows the owner of a conflicting shortcut without changing either command", () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("copy-path"));
    fireEvent.keyDown(shortcut("copy-path"), { key: "k", code: "KeyK", metaKey: true });

    expect(within(row("copy-path")).getByRole("alert")).toHaveTextContent("Open menu");
    expect(shortcut("copy-path")).toHaveAttribute("aria-pressed", "true");
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("rejects bare and system keys beside the active command", () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("copy-path"));
    fireEvent.keyDown(shortcut("copy-path"), { key: "j", code: "KeyJ" });
    expect(within(row("copy-path")).getByRole("alert")).toHaveTextContent("Add ⌘");

    fireEvent.keyDown(shortcut("copy-path"), { key: "q", code: "KeyQ", metaKey: true });
    expect(within(row("copy-path")).getByRole("alert")).toHaveTextContent("macOS");
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("does not dispatch a recorded key to the surrounding settings surface", () => {
    const onKeyDown = vi.fn();
    render(<div onKeyDown={onKeyDown}><ShortcutsPage /></div>);
    fireEvent.click(shortcut("copy-path"));
    fireEvent.keyDown(shortcut("copy-path"), { key: "Meta", code: "MetaLeft", metaKey: true });
    fireEvent.keyDown(shortcut("copy-path"), { key: "q", code: "KeyQ", metaKey: true });
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("cancels with Escape or on focus loss, and lets Tab navigate", () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("copy-path"));
    fireEvent.keyDown(shortcut("copy-path"), { key: "Escape" });
    expect(shortcut("copy-path")).toHaveTextContent("⌘L");

    fireEvent.click(shortcut("copy-path"));
    expect(fireEvent.keyDown(shortcut("copy-path"), { key: "Tab" })).toBe(true);
    fireEvent.blur(shortcut("copy-path"));
    expect(shortcut("copy-path")).toHaveAttribute("aria-pressed", "false");
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("edits only one command at a time", () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("find-elements"));
    fireEvent.click(shortcut("copy-path"));
    expect(shortcut("find-elements")).toHaveAttribute("aria-pressed", "false");
    expect(shortcut("copy-path")).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the old binding and editing focus when persistence fails", async () => {
    saveMock.mockRejectedValueOnce(new Error("disk unavailable"));
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("find-elements"));
    fireEvent.keyDown(shortcut("find-elements"), { key: "e", code: "KeyE", metaKey: true });

    await waitFor(() => expect(within(row("find-elements")).getByRole("alert"))
      .toHaveTextContent("Could not save"));
    expect(getCommandOverrides()).toEqual({});
    expect(shortcut("find-elements")).toHaveFocus();
    expect(shortcut("find-elements")).toHaveAttribute("aria-pressed", "true");
  });

  it("restores one default or all defaults without showing reset on unchanged rows", async () => {
    setCommandOverrides({ "find-elements": { key: "e", meta: true, alt: true } });
    render(<ShortcutsPage />);

    expect(within(row("copy-path")).queryByRole("button", { name: /Reset shortcut/ })).toBeNull();
    const resetButton = within(row("find-elements")).getByRole("button", {
      name: "Reset shortcut for Find elements",
    });
    const actions = row("find-elements").querySelector("[data-shortcut-actions]");
    expect(actions?.children).toHaveLength(2);
    expect(actions?.children[0]).toBe(resetButton);
    expect(actions?.children[1]).toBe(shortcut("find-elements"));
    expect(actions).not.toContainElement(within(row("find-elements")).getByText("Find elements"));
    // Not on a plate, as the shortcuts are.
    expect(resetButton).toHaveAttribute("data-size", "chrome-icon");
    expect(screen.getByRole("button", { name: "Reset all" })).toHaveAttribute("data-size", "xs");
    fireEvent.click(resetButton);
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({}));

    act(() => setCommandOverrides({ "copy-path": { key: "p", meta: true, alt: true } }));
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    await waitFor(() => expect(saveMock).toHaveBeenLastCalledWith({}));
  });

  it("removes a customization when the default combination is entered again", async () => {
    setCommandOverrides({ "find-elements": { key: "e", meta: true, alt: true } });
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("find-elements"));
    fireEvent.keyDown(shortcut("find-elements"), { key: "f", code: "KeyF", metaKey: true });
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({}));
    expect(within(row("find-elements")).queryByRole("button", { name: /Reset shortcut/ })).toBeNull();
  });

  it("records the physical digit for a shifted number key", async () => {
    render(<ShortcutsPage />);
    fireEvent.click(shortcut("copy-path"));
    fireEvent.keyDown(shortcut("copy-path"), {
      key: "!", code: "Digit1", metaKey: true, shiftKey: true,
    });
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({
      "copy-path": { key: "1", meta: true, shift: true, alt: false, ctrl: false },
    }));
  });
});
