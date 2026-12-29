// The chrome's menus off a button with the menu mode Window
// (SPEC_MENU_WINDOW.md, Г2, Г3): the Display panels and the logo's menu go
// to the menu panel with their one description, and a choice made there
// comes back to the setting's owner.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { getFeedDisplay, reloadFeedDisplay } from "@/lib/feedDisplay";
import { getGraphCollectionEntry } from "@/lib/graphCollectionEntry";
import { getGraphPreferences, reloadGraphPreferences } from "@/lib/graphPreferences";
import { MENU_MODE_STORAGE_KEY } from "@/lib/menuMode";
import { MENU_PANEL_TO_SOURCE_EVENT } from "@/lib/menuPanelProtocol";
import { resetMenuPanelSourceForTests } from "@/lib/menuPanelSource";
import type { MenuAction, MenuPanelToSource, MenuSpec } from "@/types";
import { FeedDisplayMenu } from "./FeedDisplayMenu";
import { GraphDisplayMenu } from "./GraphDisplayMenu";

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

interface OpenRequest {
  opener: unknown;
  spec: MenuSpec;
  size: { width: number; height: number };
  by_key: boolean;
}

/** A press that lets go where it began: the trigger opens on its click
 *  (SPEC_TABS.md, В88). */
function pressAndRelease(button: HTMLElement) {
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  fireEvent.click(button);
}

function opens(): OpenRequest[] {
  return vi.mocked(invoke).mock.calls.filter(([command]) => command === "menu_panel_open")
    .map(([, args]) => (args as { request: OpenRequest }).request);
}

function updates(): MenuSpec[] {
  return vi.mocked(invoke).mock.calls.filter(([command]) => command === "menu_panel_update")
    .map(([, args]) => (args as { spec: MenuSpec }).spec);
}

function toSource(menu: number, seq: number, body: MenuPanelToSource) {
  act(() => {
    const payload = { menu, seq, body };
    window.dispatchEvent(new CustomEvent(MENU_PANEL_TO_SOURCE_EVENT, { detail: { event: MENU_PANEL_TO_SOURCE_EVENT, payload } }));
  });
}

function choice(request: number, action: MenuAction) {
  toSource(1, request, { kind: "action", request, action });
}

function ids(spec: MenuSpec): string[] {
  return spec.entries.map((entry) => ("id" in entry ? entry.id : entry.kind));
}

function valueOf(spec: MenuSpec, id: string): string | boolean | null {
  const entry = spec.entries.find((candidate) => "id" in candidate && candidate.id === id);
  return entry?.kind === "radio" ? entry.value : entry?.kind === "checkbox" ? entry.checked : null;
}

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation((command) =>
    Promise.resolve(command === "menu_panel_close" ? { closed: true, key_returned: true } : null));
  window.localStorage.setItem(MENU_MODE_STORAGE_KEY, "window");
  resetMenuPanelSourceForTests(true);
});

afterEach(() => {
  window.localStorage.clear();
  resetMenuPanelSourceForTests();
  act(() => {
    reloadFeedDisplay();
    reloadGraphPreferences();
  });
});

describe("the feed's Display panel in the menu panel", () => {
  it("asks the panel for its groups off the button", async () => {
    render(<FeedDisplayMenu />);
    const button = screen.getByRole("button", { name: "Display options" });
    pressAndRelease(button);
    expect(opens()).toHaveLength(1);
    expect(opens()[0]?.opener).toEqual({ kind: "plate" });
    expect(ids(opens()[0]!.spec)).toEqual([
      "caption", "show", "separator",
      "caption", "text.name", "text.headingAndText", "text.author", "separator",
      "caption", "sort",
    ]);
    // Two rows, three and two, three captions, two separators.
    expect(opens()[0]?.size).toEqual({ width: 160, height: 10 + (2 + 3 + 2) * 32 + 3 * 28 + 2 * 9 });
    await waitFor(() => expect(button.getAttribute("data-state")).toBe("open"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("applies the panel's choices at once and sends the panel the menu anew each time", async () => {
    render(<FeedDisplayMenu />);
    pressAndRelease(screen.getByRole("button", { name: "Display options" }));
    await waitFor(() => expect(opens()).toHaveLength(1));

    choice(1, { kind: "choose", id: "sort", value: "oldest" });
    await waitFor(() => expect(getFeedDisplay().sort).toBe("oldest"));
    await waitFor(() => expect(valueOf(updates().at(-1)!, "sort")).toBe("oldest"));

    choice(2, { kind: "choose", id: "show", value: "media" });
    await waitFor(() => expect(getFeedDisplay().show).toBe("media"));

    choice(3, { kind: "check", id: "text.author", checked: false });
    await waitFor(() => expect(getFeedDisplay().text.author).toBe(false));
    await waitFor(() => expect(valueOf(updates().at(-1)!, "text.author")).toBe(false));

    // A value the group does not offer changes nothing.
    choice(4, { kind: "choose", id: "sort", value: "random" });
    await act(async () => {});
    expect(getFeedDisplay().sort).toBe("oldest");
    // No choice closed the menu.
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "menu_panel_close")).toBe(false);
  });
});

describe("the graph's Display panel in the menu panel", () => {
  it("asks the panel for its switches, and applies one", async () => {
    render(<GraphDisplayMenu />);
    pressAndRelease(screen.getByRole("button", { name: "Display options" }));
    expect(opens()).toHaveLength(1);
    expect(ids(opens()[0]!.spec)).toEqual(["caption", "links.include_wikilinks", "links.include_related_notes", "separator", "caption", "collection-entry"]);
    expect(valueOf(opens()[0]!.spec, "links.include_wikilinks")).toBe(true);

    choice(1, { kind: "check", id: "links.include_wikilinks", checked: false });
    await waitFor(() => expect(getGraphPreferences().include_wikilinks).toBe(false));
    await waitFor(() => expect(valueOf(updates().at(-1)!, "links.include_wikilinks")).toBe(false));
    expect(getGraphPreferences().include_related_notes).toBe(true);

    expect(valueOf(updates().at(-1)!, "collection-entry")).toBe("center");
    choice(2, { kind: "choose", id: "collection-entry", value: "pan" });
    await waitFor(() => expect(getGraphCollectionEntry()).toBe("pan"));
    await waitFor(() => expect(valueOf(updates().at(-1)!, "collection-entry")).toBe("pan"));
  });
});
