import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { open } from "@tauri-apps/plugin-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  addKnownVault, forgetKnownVault, getVaultWriteLayout, listOrphanMedia, listSpaces, spaceFolder, spaceStats, spacesInTabs,
} from "@/lib/commands";
import { ELEMENT_VIEW_STORAGE_KEY, reloadElementView } from "@/lib/elementView";
import type { SpaceEntry } from "@/types";
import { SettingsApp } from "./SettingsApp";
import { reorderedSpaces } from "./useSpaces";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/commands", () => ({
  reportWindowSurface: vi.fn().mockResolvedValue(undefined),
  listSpaces: vi.fn(),
  spacesInTabs: vi.fn(),
  addKnownVault: vi.fn().mockResolvedValue([]),
  forgetKnownVault: vi.fn().mockResolvedValue([]),
  reorderKnownVaults: vi.fn().mockResolvedValue([]),
  spaceFolder: vi.fn(),
  spaceStats: vi.fn(),
  listOrphanMedia: vi.fn().mockResolvedValue({ vault_id: "notes", orphans: [] }),
  promoteOrphanMedia: vi.fn(),
  deleteOrphanMedia: vi.fn(),
  getVaultWriteLayout: vi.fn().mockResolvedValue({ elements: "Elements", media: "Media", collections: "Collections" }),
  setVaultWriteLayout: vi.fn(),
  getUpdateStatus: vi.fn().mockReturnValue(new Promise(() => {})),
}));

const space = (name: string, extra: Partial<SpaceEntry> = {}): SpaceEntry =>
  ({ path: `/Users/me/${name}`, name, vault_id: name, available: true, current: false, ...extra });

const nav = () => screen.getByRole("navigation", { name: "Settings sections" });
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const say = (event: string, payload: unknown) =>
  act(() => void window.dispatchEvent(new CustomEvent(event, { detail: { payload } })));

function renderSettings(section?: string) {
  if (section) window.history.replaceState(null, "", `/settings.html?section=${section}`);
  return render(<TooltipProvider><SettingsApp /></TooltipProvider>);
}

/** The window on the page of the space Work. */
async function renderWork() {
  renderSettings();
  fireEvent.click(await within(nav()).findByRole("button", { name: "Work" }));
}

describe("SettingsApp", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(listSpaces).mockResolvedValue([
      space("Notes"),
      space("Work", { current: true }),
      space("Old", { available: false }),
    ]);
    vi.mocked(spacesInTabs).mockResolvedValue(["Work"]);
    vi.mocked(spaceFolder).mockImplementation((path) => Promise.resolve(path.replace("/Users/me", "~")));
    vi.mocked(spaceStats).mockResolvedValue({ file_count: 3, markdown_count: 1, media_count: 2, total_bytes: 2048, element_count: 1 });
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.clearAllMocks();
  });

  it.each([
    [undefined, "General"],
    ["shortcuts", "Shortcuts"],
    ["unknown", "General"],
  ])("opens on the page %s asks for and marks its row", async (section, name) => {
    renderSettings(section);
    expect(await heading(name)).toBeInTheDocument();
    expect(within(nav()).getByRole("button", { name })).toHaveAttribute("aria-current", "true");
    expect(within(nav()).getAllByRole("button").filter((row) => row.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("turns an open window to Shortcuts for ⌘/ and ignores anything else", async () => {
    renderSettings();
    say("settings-section", "shortcuts");
    expect(await heading("Shortcuts")).toBeInTheDocument();
    say("settings-section", "unknown");
    expect(await heading("Shortcuts")).toBeInTheDocument();
  });

  it("shows the view an open element's button chose in a tab at once (SPEC_ELEMENT_PEEK.md, О9)", () => {
    renderSettings();
    expect(screen.getByRole("tab", { name: "Full page" })).toHaveAttribute("aria-selected", "true");
    try {
      say("settings-changed", { key: ELEMENT_VIEW_STORAGE_KEY, value: "peek" });
      expect(screen.getByRole("tab", { name: "Peek" })).toHaveAttribute("aria-selected", "true");
    } finally {
      localStorage.clear();
      act(() => reloadElementView());
    }
  });

  it("shows a space's unused files as soon as a tab has it open", async () => {
    vi.mocked(listOrphanMedia).mockResolvedValue({ vault_id: "Notes", orphans: [{ file_name: "a.png", size_bytes: 2048, modified_secs: 0 }] });
    renderSettings();
    fireEvent.click(await within(nav()).findByRole("button", { name: "Notes" }));
    expect(await screen.findByText("1 element · 2 media files · 2 KB")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Elements: Elements" })).toBeInTheDocument();
    expect(screen.getByText("Open this space to see its unused files")).toBeInTheDocument();
    vi.mocked(spacesInTabs).mockResolvedValue(["Work", "Notes"]);
    say("spaces-open-changed", ["Work", "Notes"]);
    expect(await screen.findByRole("checkbox", { name: "Select a.png" })).toBeInTheDocument();
    expect(screen.queryByText("Open this space to see its unused files")).not.toBeInTheDocument();
  });

  it("says why a space is unavailable and offers nothing of its folder", async () => {
    renderSettings();
    fireEvent.click(await within(nav()).findByRole("button", { name: /Old/ }));
    expect(await screen.findByText(/^Folder unavailable/)).toBeInTheDocument();
    expect(getVaultWriteLayout).not.toHaveBeenCalled();
    expect(listOrphanMedia).not.toHaveBeenCalled();
    expect(spaceStats).not.toHaveBeenCalledWith("/Users/me/Old");
  });

  it("goes back and forward through the pages, past a space that left the list", async () => {
    renderSettings();
    const back = () => screen.getByRole("button", { name: "Back" });
    const forward = () => screen.getByRole("button", { name: "Forward" });
    expect(back()).toBeDisabled();
    expect(forward()).toBeDisabled();
    fireEvent.click(await within(nav()).findByRole("button", { name: "Work" }));
    fireEvent.click(within(nav()).getByRole("button", { name: "Shortcuts" }));
    // The page already shown is no new place.
    fireEvent.click(within(nav()).getByRole("button", { name: "Shortcuts" }));
    fireEvent.click(back());
    await heading("Work");
    expect(within(nav()).getByRole("button", { current: true })).toHaveTextContent("Work");
    fireEvent.click(back());
    await heading("General");
    expect(back()).toBeDisabled();
    vi.mocked(listSpaces).mockResolvedValue([space("Notes")]);
    say("spaces-open-changed", []);
    await waitFor(() => expect(within(nav()).queryByRole("button", { name: "Work" })).not.toBeInTheDocument());
    fireEvent.click(forward());
    await heading("Shortcuts");
    expect(forward()).toBeDisabled();
    // Another page drops the ones ahead.
    fireEvent.click(back());
    fireEvent.click(within(nav()).getByRole("button", { name: "Notes" }));
    await heading("Notes");
    expect(forward()).toBeDisabled();
  });

  it("asks before removing a space, then shows the first one left", async () => {
    await renderWork();
    fireEvent.click(await screen.findByRole("button", { name: "Remove from Mine" }));
    expect(forgetKnownVault).not.toHaveBeenCalled();
    vi.mocked(listSpaces).mockResolvedValue([space("Notes")]);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(forgetKnownVault).toHaveBeenCalledWith("/Users/me/Work"));
    expect(await heading("Notes")).toBeInTheDocument();
  });

  it("adds the folder chosen, and nothing when the choice is cancelled", async () => {
    renderSettings();
    vi.mocked(open).mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "Add space" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(addKnownVault).not.toHaveBeenCalled();
    vi.mocked(open).mockResolvedValueOnce("/Users/me/New");
    fireEvent.click(screen.getByRole("button", { name: "Add space" }));
    await waitFor(() => expect(addKnownVault).toHaveBeenCalledWith("/Users/me/New"));
  });

  it("finds a setting, opens its page and holds its row lit until the next press", async () => {
    const seen = vi.fn();
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { seen(this.getAttribute("data-setting")); };
    renderSettings("shortcuts");
    const field = screen.getByRole("combobox", { name: "Search settings" });
    fireEvent.change(field, { target: { value: "dark" } });
    expect(within(nav()).queryByRole("button", { name: "General" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(["Theme"]);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await heading("General")).toBeInTheDocument();
    const row = document.querySelector('[data-setting="theme"]');
    expect(row).toHaveAttribute("data-found");
    expect(seen).toHaveBeenCalledWith("theme");
    // The words stay for the next result; Escape gives the navigation back.
    expect(field).toHaveValue("dark");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(row).not.toHaveAttribute("data-found");
    expect(within(nav()).getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "true");
  });

  it("moves a dragged space to the place it was let go over", () => {
    const list = ["a", "b", "c"].map((name) => space(name));
    expect(reorderedSpaces(list, "/Users/me/a", "/Users/me/c")?.map(({ name }) => name)).toEqual(["b", "c", "a"]);
    expect(reorderedSpaces(list, "/Users/me/a", "/Users/me/a")).toBeNull();
    expect(reorderedSpaces(list, "/Users/me/a", "/Users/me/gone")).toBeNull();
  });
});
