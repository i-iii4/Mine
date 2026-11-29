// Menu window (SPEC_MENU_WINDOW.md, МО41, МО42): the feed owns the right click's
// menu it opens in the menu panel. The menu stays open in StrictMode, whose
// mount runs every effect's cleanup once, and closes when the feed unmounts.

import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { MENU_MODE_STORAGE_KEY } from "@/lib/menuMode";
import { resetMenuPanelSourceForTests } from "@/lib/menuPanelSource";
import { MENU_PANEL_TO_SOURCE_EVENT } from "@/lib/menuPanelProtocol";
import { lightElement } from "@/test/elements";
import { Grid } from "./Grid";

class FiringResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element): void {
    const contentRect = { width: 1200, height: 800, top: 0, left: 0, right: 1200, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRectReadOnly;
    this.cb([{ target: el, contentRect } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {}
}

const PROPS = {
  elements: [lightElement({ id: 1, slug: "alpha-element", element_kind: "article", title: "Alpha", body: "Body text" })],
  vaultPath: "/tmp/vault",
  tags: [],
  scrollToTop: 0,
  routeSnapshotReady: true,
  onElementClick: vi.fn(),
  onToggleTag: vi.fn(),
  onCreateAndAssign: vi.fn(),
  onLoadElementTags: vi.fn(async () => new Map<string, string[]>()),
  onBatchSetTag: vi.fn(),
  onCreateAndAssignBatch: vi.fn(),
  onPrepareDeleteSelectedElements: vi.fn(async (slugs: string[]) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })),
  onDeleteSelectedElements: vi.fn(async () => undefined),
  onMergeSelectedElements: vi.fn(),
  onRequestRename: vi.fn(),
  onRequestDelete: vi.fn(),
};

function invokes(name: string) {
  return vi.mocked(invoke).mock.calls.filter(([command]) => command === name).map(([, args]) => args);
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("the feed's right click menu in the menu panel", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", FiringResizeObserver);
    // jsdom does not implement `Element.scrollTo`.
    Element.prototype.scrollTo = vi.fn();
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(command === "menu_panel_close" ? { closed: true, key_returned: true } : null));
    window.localStorage.setItem(MENU_MODE_STORAGE_KEY, "window");
    resetMenuPanelSourceForTests(true);
  });

  afterEach(() => {
    window.localStorage.removeItem(MENU_MODE_STORAGE_KEY);
    resetMenuPanelSourceForTests();
    vi.unstubAllGlobals();
  });

  it("stays open in StrictMode, and closes when the feed unmounts", async () => {
    const { unmount } = render(
      <StrictMode>
        <Grid {...PROPS} />
      </StrictMode>,
    );
    await settle();
    const node = document.querySelector('[data-element-slug="alpha-element"]');
    expect(node).not.toBeNull();
    fireEvent.contextMenu(node as HTMLElement, { clientX: 300, clientY: 200 });
    await settle();
    // Asked for in the click's own handler, at the point of the click.
    expect(invokes("menu_panel_open")).toEqual([
      { request: expect.objectContaining({ menu: 1, opener: { kind: "point" }, anchor: { x: 300, y: 200, width: 0, height: 0 } }) },
    ]);
    // The component that follows the element mounted, and StrictMode ran its
    // effects' cleanups: none of them closed the menu.
    expect(invokes("menu_panel_close")).toEqual([]);
    unmount();
    expect(invokes("menu_panel_close")).toEqual([expect.objectContaining({ menu: 1, reason: "source" })]);
  });

  // SPEC_ELEMENT_STATES.md, С7.8 (user's decision of 16.11.2026): the element a
  // right click opened the menu panel on keeps its hover look while the menu
  // is up, and after it closed until the pointer shows itself off the element.
  it("holds the right-clicked element in its hover look while its menu is up in the panel", async () => {
    render(<Grid {...PROPS} />);
    await settle();
    const node = document.querySelector('[data-element-slug="alpha-element"]') as HTMLElement;
    const frame = () => node.closest("[data-feed-element-frame]") ?? node;
    fireEvent.contextMenu(node, { clientX: 300, clientY: 200 });
    await settle();
    expect(frame()).toHaveAttribute("data-element-lift-pinned");
    // The panel took the pointer: the page hears it leave.
    fireEvent.pointerLeave(document.querySelector("[data-grid-scroll]")!);
    expect(frame()).toHaveAttribute("data-element-lift-pinned");
    act(() => {
      const payload = { menu: 1, seq: 1, body: { kind: "closed", reason: "outside", key_returned: true } };
      window.dispatchEvent(new CustomEvent(MENU_PANEL_TO_SOURCE_EVENT, { detail: { event: MENU_PANEL_TO_SOURCE_EVENT, payload } }));
    });
    await settle();
    expect(frame()).toHaveAttribute("data-element-lift-pinned");
    // The pointer comes back off the element: the look goes.
    fireEvent.pointerOver(document.querySelector("[data-grid-scroll]")!);
    expect(frame()).not.toHaveAttribute("data-element-lift-pinned");
  });
});
