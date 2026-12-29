import { act, render, screen, waitFor } from "@testing-library/react";
import { listen } from "@tauri-apps/api/event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DropHover, TabBarState, TabBarTab } from "@/types";
import { TabBarApp } from "./TabBarApp";

const webview = vi.hoisted(() => {
  const handlers = new Map<string, Set<(event: { payload: unknown }) => void>>();
  return {
    handlers,
    listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
      return () => set.delete(handler);
    }),
  };
});

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ listen: webview.listen }),
}));

const commands = vi.hoisted(() => ({
  getTabbarBootstrap: vi.fn<() => Promise<TabBarState | null>>(),
  elementDropLands: vi.fn(async () => undefined),
  reportDropSlot: vi.fn(async () => undefined),
  toggleWindowSidebar: vi.fn(async () => undefined),
  startWindowDrag: vi.fn(async () => undefined),
  activateAdjacentTab: vi.fn(async () => undefined),
  activateTab: vi.fn(async () => undefined),
  beginTabDrag: vi.fn(async () => undefined),
  closeOtherTabs: vi.fn(async () => undefined),
  closeTab: vi.fn(async () => undefined),
  closeTabsBeside: vi.fn(async () => undefined),
  moveTab: vi.fn(async () => undefined),
  moveTabToNewWindow: vi.fn(async () => undefined),
  newTab: vi.fn(async () => undefined),
}));

vi.mock("@/lib/commands", () => commands);

/** Deliver `payload` as the backend would to this page's own listeners. */
function emitToPage(event: string, payload: unknown) {
  act(() => {
    for (const handler of webview.handlers.get(event) ?? []) handler({ payload });
  });
}

function tab(id: string, space_name: string, place: string | null, live: boolean): TabBarTab {
  return { id, space_name, place, element: null, live, history: { back: false, forward: false } };
}

function barState(overrides: Partial<TabBarState> = {}): TabBarState {
  return {
    window_id: "w1",
    tabs: [tab("a", "Mine", null, true)],
    active_tab: "a",
    sidebar_shown: true,
    fullscreen: false,
    ...overrides,
  };
}

/** A start answer the test releases when it wants. */
function deferredBootstrap() {
  let resolve: (value: TabBarState | null) => void = () => undefined;
  commands.getTabbarBootstrap.mockImplementation(
    () => new Promise<TabBarState | null>((settle) => {
      resolve = settle;
    }),
  );
  return (value: TabBarState | null) => act(async () => resolve(value));
}

beforeEach(() => {
  webview.handlers.clear();
  webview.listen.mockClear();
  for (const command of Object.values(commands)) command.mockClear();
  commands.getTabbarBootstrap.mockResolvedValue(barState());
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear();
});

describe("tab bar page", () => {
  it("shows the chrome row before the window's state and the tabs after it", async () => {
    const answer = deferredBootstrap();
    const { container } = render(<TabBarApp />);

    expect(container.querySelector("[data-tab-bar-pending] [data-traffic-light-reserve]")).not.toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();

    await answer(barState());
    expect(screen.getByRole("tab", { name: /Mine/ })).toHaveAttribute("aria-selected", "true");
  });

  it("subscribes through its own page only (В22)", async () => {
    render(<TabBarApp />);
    await screen.findByRole("tab");

    const events = webview.listen.mock.calls.map(([event]) => event);
    expect(events).toEqual(
      expect.arrayContaining(["tabbar-state", "tabbar-drop-hover", "settings-changed"]),
    );
    // Whether the sidebar is shown comes in the bar's state (47.3b).
    expect(events).not.toContain("window-sidebar-changed");
    expect(listen).not.toHaveBeenCalled();
  });

  it("follows the state the backend sends", async () => {
    render(<TabBarApp />);
    await screen.findByRole("tab");

    emitToPage("tabbar-state", barState({
      tabs: [
        tab("a", "Mine", null, true),
        tab("b", "Archive", "Posters", false),
      ],
      active_tab: "b",
    }));

    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: /Posters/ })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps a state the backend sent over an older start answer", async () => {
    const answer = deferredBootstrap();
    render(<TabBarApp />);

    emitToPage("tabbar-state", barState({ tabs: [tab("n", "Newer", null, true)], active_tab: "n" }));
    await answer(barState());

    expect(screen.getByRole("tab", { name: /Newer/ })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Mine/ })).toBeNull();
  });

  it("follows whether the visible tab's sidebar is shown, beside the feed or over it (В56, 47.3b)", async () => {
    render(<TabBarApp />);
    await screen.findByRole("button", { name: "Hide Sidebar" });

    emitToPage("tabbar-state", barState({ sidebar_shown: false }));
    expect(screen.getByRole("button", { name: "Show Sidebar" })).toHaveAttribute("aria-pressed", "false");

    emitToPage("tabbar-state", barState({ sidebar_shown: true }));
    expect(screen.getByRole("button", { name: "Hide Sidebar" })).toHaveAttribute("aria-pressed", "true");
  });

  it("reports where a tab from another window would land (В63)", async () => {
    render(<TabBarApp />);
    await screen.findByRole("tab");

    const hover: DropHover = { x: 5, item: { kind: "tab", tab_id: "x" } };
    emitToPage("tabbar-drop-hover", hover);
    expect(commands.reportDropSlot).toHaveBeenCalledWith(0);
  });

  /// В86: elements of the visible tab held over the bar, let go, and landing.
  it("lands dropped elements where their placeholder stood, in the state that brings their tabs", async () => {
    const { container } = render(<TabBarApp />);
    await screen.findByRole("tab");
    const placeholder = () => container.querySelector("[data-tab-element-placeholder]");
    const elements = (x: number | null, dropped = false): DropHover => ({
      x,
      item: { kind: "elements", title: "Jacket", dropped },
    });

    emitToPage("tabbar-drop-hover", elements(5));
    expect(placeholder()).toHaveTextContent("Jacket");
    expect(placeholder()).toHaveAttribute("data-tab-element-placeholder", "0");
    // Elements over the bar report no slot until they are let go.
    expect(commands.reportDropSlot).not.toHaveBeenCalled();

    emitToPage("tabbar-drop-hover", elements(5, true));
    expect(commands.reportDropSlot).toHaveBeenCalledTimes(1);
    expect(commands.reportDropSlot).toHaveBeenCalledWith(0);
    // The room stays until the tabs come.
    expect(placeholder()).not.toBeNull();
    // A report of the pointer that reached the backend after the drop
    // changes nothing.
    emitToPage("tabbar-drop-hover", elements(300));
    expect(placeholder()).toHaveAttribute("data-tab-element-placeholder", "0");

    emitToPage("tabbar-state", barState({
      tabs: [tab("n", "Mine", null, true), tab("a", "Mine", null, true)],
      active_tab: "n",
    }));
    expect(placeholder()).toBeNull();
    expect(screen.getAllByRole("tab").map((node) => node.dataset.tabId)).toEqual(["n", "a"]);
    for (const node of screen.getAllByRole("tab")) {
      expect(node.style.transform).toBe("");
      expect(node.style.transition).toBe("");
    }

    // The end of the drop; the slot is not reported again.
    emitToPage("tabbar-drop-hover", elements(null));
    expect(placeholder()).toBeNull();
    expect(commands.reportDropSlot).toHaveBeenCalledTimes(1);
  });

  it("takes the theme the settings window chooses", async () => {
    render(<TabBarApp />);
    await screen.findByRole("tab");

    emitToPage("settings-changed", { key: "theme", value: "dark" });
    await waitFor(() => expect(document.documentElement).toHaveAttribute("data-theme", "dark"));

    emitToPage("settings-changed", { key: "theme", value: "system" });
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });

  it("stops listening when it goes", async () => {
    const { unmount } = render(<TabBarApp />);
    await screen.findByRole("tab");
    unmount();
    for (const handlers of webview.handlers.values()) expect(handlers.size).toBe(0);
  });
});
