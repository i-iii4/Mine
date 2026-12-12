import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ElementConnectMenu, ElementHoverMenu, ElementMoreMenu, ElementPointMenu } from "./ElementHoverMenu";
import { ActionFailureNoticeStack } from "./ActionFailureNotices";
import { getElement, startWindowDrag } from "@/lib/commands";
import { useChromeDragGesture } from "@/hooks/useChromeDragGesture";
import { clearActionFailures } from "@/lib/actionFailures";
import { offerEditorTableMenu, withdrawEditorTableMenu } from "@/lib/editorTableMenu";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import type { LightElement } from "@/types";
import { indexedElement, lightElement } from "@/test/elements";

vi.mock("@/lib/commands", () => ({
  getElement: vi.fn(async () => ({ tags: [] })),
  startWindowDrag: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

const writeText = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText }));

function makeElement(): LightElement {
  return lightElement({
    id: 1,
    slug: "alpha-element",
    // A note with an address and no text: the feed shows it as a link.
    element_kind: "link",
    title: "Alpha Title",
    url: "https://example.com",
    media_file: null,
    thumbnail: null,
    saved_at: "2026-04-23T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: "",
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    collections: [],
    feed_playback: null,
  });
}

function dragPastChromeThreshold(node: HTMLElement) {
  fireEvent.pointerDown(node, {
    button: 0,
    pointerId: 1,
    clientX: 10,
    clientY: 10,
  });
  fireEvent.pointerMove(window, {
    pointerId: 1,
    clientX: 18,
    clientY: 10,
  });
  fireEvent.pointerUp(window, {
    pointerId: 1,
    clientX: 18,
    clientY: 10,
  });
  fireEvent.click(node);
}

describe("ElementHoverMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearActionFailures();
    vi.mocked(getElement).mockResolvedValue(indexedElement({ slug: "alpha-element" }));
  });

  /// SPEC_DEEP_AUDIT.md, Е6.12: the menu shows the element's collections the
  /// feed knows from its first frame; the read of the file only refreshes
  /// them, and a read that fails leaves them; before, the menu showed no
  /// membership until the read answered, and a failed read was unhandled.
  it.each([["answers late", () => new Promise<never>(() => {})], ["fails", () => Promise.reject(new Error("index is locked"))]])(
    "shows the element's collections the feed knows while the read %s",
    async (_case, read) => {
      vi.mocked(getElement).mockImplementation(read as typeof getElement);
      render(
        <ElementMoreMenu
          element={{ ...makeElement(), collections: ["alpha"] }}
          vaultPath="/vault"
          tags={[{ tag: "alpha", count: 1 }]}
          currentTag="alpha"
          onToggleTag={vi.fn()}
          onCreateAndAssign={vi.fn()}
          onRequestRename={vi.fn()}
          onRequestDelete={vi.fn()}
          openRequestSequence={1}
        />,
      );

      expect(await screen.findByText("Disconnect from “alpha”")).toBeInTheDocument();
      await waitFor(() => expect(getElement).toHaveBeenCalledWith("alpha-element"));
      expect(screen.getByText("Disconnect from “alpha”")).toBeInTheDocument();
    },
  );

  /// Е6.12: the right-click menu, the same.
  it("shows the element's collections the feed knows in the right-click menu while the read answers late", async () => {
    vi.mocked(getElement).mockImplementation(() => new Promise<never>(() => {}));
    render(
      <ElementPointMenu
        element={{ ...makeElement(), collections: ["alpha"] }}
        x={120}
        y={80}
        openRequestSequence={1}
        vaultPath="/vault"
        tags={[{ tag: "alpha", count: 1 }]}
        currentTag="alpha"
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );

    expect(await screen.findByText("Disconnect from “alpha”")).toBeInTheDocument();
  });

  /// Decision of 14.10.2026: Source, Reveal in Finder and Copy Path that
  /// fail write to the log; the tab shows no notice.
  it.each([
    ["Source", "Could not open the link"],
    ["Reveal in Finder", "Could not reveal in Finder"],
    ["Copy Path", "Could not copy the path"],
    ["Copy Link", "Could not copy the link"],
  ])("logs when %s failed and shows nothing", async (item, title) => {
    vi.mocked(invoke).mockClear();
    vi.mocked(openUrl).mockRejectedValueOnce(new Error("no browser"));
    vi.mocked(revealItemInDir).mockRejectedValueOnce(new Error("no browser"));
    writeText.mockRejectedValueOnce(new Error("no browser"));
    render(
      <>
        <ElementMoreMenu
          element={makeElement()}
          vaultPath="/vault"
          tags={[]}
          onToggleTag={vi.fn()}
          onCreateAndAssign={vi.fn()}
          onRequestRename={vi.fn()}
          onRequestDelete={vi.fn()}
          openRequestSequence={1}
        />
        <ActionFailureNoticeStack />
      </>,
    );

    fireEvent.click(await screen.findByText(item));

    await waitFor(() => {
      const lines = vi.mocked(invoke).mock.calls
        .filter(([command]) => command === "plugin:log|log")
        .map(([, args]) => String((args as { message: string }).message));
      expect(lines.some((line) => line.startsWith(title) && line.endsWith(": no browser"))).toBe(true);
    });
    expect(screen.queryByText(title)).toBeNull();
    expect(screen.queryByText("no browser")).toBeNull();
  });

  it("opens the overflow menu from a keyboard action request", async () => {
    const { container, rerender } = render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={1}
      />,
    );

    expect(await screen.findByText("Rename…")).toBeInTheDocument();
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("opacity-0");
    expect(container.querySelector("[data-element-hover-bottom-actions]")).toHaveClass("opacity-0");

    rerender(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={2}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText("Rename…")).not.toBeInTheDocument();
    });
  });

  const HOVER_LAYERS = [
    "[data-element-hover-overlay]",
    "[data-element-hover-more-action]",
  ];
  // The bottom row moves with the element's lift, so its layer comes from the
  // lift's own 3D transform in global.css rather than from `transform-gpu`,
  // which the lift transform would override (SPEC_ELEMENT_STATES.md, С8).
  const BOTTOM_ROW = "[data-element-hover-bottom-actions]";

  it("lifts every hover layer onto its own compositing layer over video", () => {
    const { container } = render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        videoUnderneath
      />,
    );

    // WKWebView promotes <video> into its own compositing layer, and a plain
    // positioned sibling loses to it in paint order despite the higher
    // z-index — the ⋯ button drew underneath feed videos. transform-gpu forces
    // a compositing layer per hover surface so z-order is honoured again.
    for (const selector of HOVER_LAYERS) {
      expect(container.querySelector(selector), selector).toHaveClass("transform-gpu");
    }
    expect(container.querySelector(BOTTOM_ROW)).toHaveAttribute("data-element-lift-gpu");
  });

  it("asks for no layer of its own without video underneath", () => {
    const { container } = render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );

    // A layer per hover surface on every element cost four times the memory and
    // five times the rendering load at rest (measured 20.08.2026). An element
    // without video has no paint-order fight to win, so it asks for nothing.
    for (const selector of HOVER_LAYERS) {
      expect(container.querySelector(selector), selector).not.toHaveClass("transform-gpu");
    }
    expect(container.querySelector(BOTTOM_ROW)).not.toHaveAttribute("data-element-lift-gpu");
  });

  it("has no row of collections on an element that does not lift: its plus alone at the bottom right (SPEC_FEED_DISPLAY.md, Д31)", () => {
    const { container } = render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        lifts={false}
        keyboardLift
      />,
    );

    expect(container.querySelector(BOTTOM_ROW)).toBeNull();
    expect(container.querySelector("[data-element-lift]")).toBeNull();
    // Connect stands alone at the bottom right, hidden from the keyboard's
    // element like the top buttons (user's decision of 12.11.2026).
    const plus = container.querySelector("[data-element-hover-connect-action]");
    expect(plus).toHaveClass("bottom-2", "right-2", "group-hover:opacity-100", "opacity-0");
    expect(within(plus as HTMLElement).getByRole("button", { name: "Connect" })).toBeInTheDocument();
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("group-hover:opacity-100");
    expect(screen.getByRole("button", { name: "Element actions" })).toBeInTheDocument();
  });

  it("reports when a pointer menu holds the bottom row, the element lift's pin", async () => {
    const onActionsPinnedChange = vi.fn();
    render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        onActionsPinnedChange={onActionsPinnedChange}
      />,
    );

    expect(onActionsPinnedChange).toHaveBeenLastCalledWith(false);
    fireEvent.pointerDown(screen.getByRole("button", { name: /Connect/ }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    await waitFor(() => expect(onActionsPinnedChange).toHaveBeenLastCalledWith(true));
  });

  // DESIGN_SYSTEM.md, «Ширина» (11.10.2026): the element's menu has the action
  // width; the collections under its search field have the search width,
  // from the menu's Connect and from the plus alike.
  it("gives the element menu the action width and its Connect list the search width", async () => {
    render(
      <ElementMoreMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openRequestSequence={1}
      />,
    );

    const connect = (await screen.findByText("Connect")).closest<HTMLElement>("[role='menuitem']")!;
    expect(document.querySelector("[data-slot='dropdown-menu-content']")).toHaveAttribute(
      "data-floating-menu",
      "action",
    );
    connect.focus();
    fireEvent.keyDown(connect, { key: "ArrowRight" });
    await screen.findByPlaceholderText("Search collections...");
    expect(document.querySelector("[data-slot='dropdown-menu-sub-content']")).toHaveAttribute(
      "data-floating-menu",
      "search",
    );
  });

  it("gives the plus's collection list the search width", async () => {
    render(
      <ElementConnectMenu
        element={makeElement()}
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
      />,
    );

    fireEvent.pointerDown(screen.getByRole("button", { name: "Connect" }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    await screen.findByPlaceholderText("Search collections...");
    expect(document.querySelector("[data-slot='dropdown-menu-content']")).toHaveAttribute(
      "data-floating-menu",
      "search",
    );
  });

  // A collection's name can be any length; the row cuts it with an ellipsis
  // at the menu's width instead of wrapping.
  it("cuts a long collection name in Disconnect with an ellipsis", async () => {
    const name = "a collection whose name is far longer than the menu";
    vi.mocked(getElement).mockResolvedValueOnce(indexedElement({ slug: "alpha-element", tags: [name] }));
    render(
      <ElementMoreMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        currentTag={name}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openRequestSequence={1}
      />,
    );

    const label = await screen.findByText(`Disconnect from “${name}”`);
    expect(label).toHaveClass("min-w-0", "truncate");
    expect(label.parentElement).toHaveAttribute("role", "menuitem");
  });

  it("copies the element path through the native clipboard, not the web API", async () => {
    // navigator.clipboard rejects once Radix closes the menu and focus leaves
    // the document, and the rejection was swallowed — the button did nothing.
    const webClipboard = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webClipboard },
    });

    render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={1}
      />,
    );

    fireEvent.click(await screen.findByText("Copy Path"));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("/vault/alpha-element.md");
    });
    expect(webClipboard).not.toHaveBeenCalled();
  });

  it("copies the element's link right after Source, and has no Copy Link without one", async () => {
    const { unmount } = render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={1}
      />,
    );

    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent?.trim());
    expect(items.indexOf("Copy Link")).toBe(items.indexOf("Source") + 1);
    // A line of its own between the collections and the link, and between
    // the link and the file (user's decision of 12.11.2026).
    const sequence = () => Array.from(screen.getByRole("menu").querySelectorAll("[role='menuitem'], [role='separator']"))
      .map((node) => (node.getAttribute("role") === "separator" ? "—" : node.textContent?.trim()));
    expect(sequence().slice(0, 7)).toEqual(["Connect", "—", "Source", "Copy Link", "—", "Reveal in Finder", "Copy Path"]);
    fireEvent.click(screen.getByText("Copy Link"));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("https://example.com");
    });
    unmount();

    render(
      <ElementHoverMenu
        element={{ ...makeElement(), url: null }}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={1}
      />,
    );
    expect(await screen.findByText("Copy Path")).toBeInTheDocument();
    expect(screen.queryByText("Copy Link")).toBeNull();
    // No link group, and no second line where it would stand.
    expect(sequence().slice(0, 4)).toEqual(["Connect", "—", "Reveal in Finder", "Copy Path"]);
  });

  it("shows Rename in the overflow menu", async () => {
    const onRequestRename = vi.fn();

    render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={onRequestRename}
        onRequestDelete={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Element actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);

    const renameItem = await screen.findByText("Rename…");
    fireEvent.click(renameItem);

    await waitFor(() => {
      expect(onRequestRename).toHaveBeenCalledWith(expect.objectContaining({ slug: "alpha-element" }));
    });
  });

  it("uses conservative overflow menu icons and Disconnect terminology", async () => {
    vi.mocked(getElement).mockResolvedValueOnce(indexedElement({ slug: "alpha-element", tags: ["design"] }));

    render(
      <ElementMoreMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        currentTag="design"
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openRequestSequence={1}
      />,
    );

    const connectItem = await screen.findByText("Connect");
    const sourceItem = await screen.findByText("Source");
    const revealItem = await screen.findByText("Reveal in Finder");
    const copyItem = await screen.findByText("Copy Path");
    const renameItem = await screen.findByText("Rename…");
    const disconnectItem = await screen.findByText('Disconnect from “design”');
    const deleteItem = await screen.findByText("Delete");

    expect(screen.queryByText(/Remove from/)).not.toBeInTheDocument();

    expect(connectItem.closest("[role='menuitem']")?.querySelector("svg")).toBeTruthy();
    expect(sourceItem.closest("[role='menuitem']")?.querySelector("svg")).toBeTruthy();
    // Disconnect (Unlink) and Delete (Trash2) now carry real icons.
    expect(disconnectItem.closest("[role='menuitem']")?.querySelector("svg")).toBeTruthy();
    expect(deleteItem.closest("[role='menuitem']")?.querySelector("svg")).toBeTruthy();
    for (const item of [revealItem, copyItem, renameItem]) {
      const menuItem = item.closest("[role='menuitem']");
      expect(menuItem?.querySelector("[data-menu-icon-slot]")).toBeTruthy();
      expect(menuItem?.querySelector("svg")).toBeNull();
    }
  });

  it("opens the same element actions from a point anchor without a contextmenu event", async () => {
    render(
      <ElementPointMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        x={144}
        y={188}
        openRequestSequence={1}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );

    expect(await screen.findByText("Connect")).toBeInTheDocument();
    expect(await screen.findByText("Rename…")).toBeInTheDocument();
    expect(document.querySelector("[data-element-point-menu-anchor]")).toHaveStyle({
      left: "144px",
      top: "188px",
    });
  });

  it("captures the first outside click on ElementPointMenu before it reaches the app", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onAppPointerEnter = vi.fn();
    const onAppClick = vi.fn();

    render(
      <>
        <button type="button" onPointerEnter={onAppPointerEnter} onClick={onAppClick}>
          App control
        </button>
        <ElementPointMenu
          element={makeElement()}
          vaultPath="/vault"
          tags={[]}
          x={144}
          y={188}
          openRequestSequence={1}
          onToggleTag={vi.fn()}
          onCreateAndAssign={vi.fn()}
          onRequestRename={vi.fn()}
          onRequestDelete={vi.fn()}
          onOpenChange={onOpenChange}
        />
      </>,
    );

    expect(await screen.findByText("Connect")).toBeInTheDocument();
    // No layer covers the window: the app still answers the hover.
    await user.hover(screen.getByText("App control"));
    expect(onAppPointerEnter).toHaveBeenCalled();

    await user.click(screen.getByText("App control"));

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(screen.queryByText("Connect")).not.toBeInTheDocument();
    });
    expect(onAppClick).not.toHaveBeenCalled();
  });

  it("keeps the element held by the menu it opened while the pointer goes elsewhere", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <>
        <button type="button">Elsewhere</button>
        <ElementHoverMenu
          element={makeElement()}
          vaultPath="/vault"
          tags={[]}
          onToggleTag={vi.fn()}
          onCreateAndAssign={vi.fn()}
          onRequestRename={vi.fn()}
          onRequestDelete={vi.fn()}
        />
      </>,
    );

    await user.click(screen.getByRole("button", { name: "Element actions" }));
    expect(await screen.findByText("Rename…")).toBeInTheDocument();
    await user.hover(screen.getByText("Elsewhere"));

    // A pointer-opened menu holds the element's buttons and its bottom row,
    // which carries the lift (SPEC_ELEMENT_STATES.md, С8).
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("pointer-events-auto", "opacity-100");
    expect(container.querySelector("[data-element-hover-bottom-actions]")).toHaveClass("pointer-events-auto", "opacity-100");
    expect(screen.getByText("Rename…")).toBeInTheDocument();
  });

  it("closes the overflow menu from Command-K inside the menu surface", async () => {
    render(
      <ElementMoreMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openRequestSequence={1}
      />,
    );

    const renameItem = await screen.findByText("Rename…");
    fireEvent.keyDown(renameItem, { key: "k", metaKey: true });

    await waitFor(() => {
      expect(screen.queryByText("Rename…")).not.toBeInTheDocument();
    });
  });

  it("opens ElementMoreMenu in a row that drags the window on the click, and not after a drag (В88)", async () => {
    // The row owns the gesture; the trigger only waits for its click.
    function Row() {
      const windowDrag = useChromeDragGesture();
      return (
        <div {...windowDrag}>
          <ElementMoreMenu
            element={makeElement()}
            vaultPath="/vault"
            tags={[]}
            onToggleTag={vi.fn()}
            onCreateAndAssign={vi.fn()}
            onRequestRename={vi.fn()}
            onRequestDelete={vi.fn()}
            topChromeInteraction
          />
        </div>
      );
    }
    render(<Row />);

    const trigger = screen.getByRole("button");
    dragPastChromeThreshold(trigger);

    expect(startWindowDrag).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Rename…")).not.toBeInTheDocument();

    fireEvent.pointerDown(trigger, {
      button: 0,
      pointerId: 2,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerUp(window, {
      pointerId: 2,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.click(trigger);

    expect(await screen.findByText("Rename…")).toBeInTheDocument();
  });

  it("can disable CSS hover affordances while keeping programmatic menu requests", async () => {
    const { container } = render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={1}
        hoverEnabled={false}
      />,
    );

    expect(await screen.findByText("Rename…")).toBeInTheDocument();
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("opacity-0");
    expect(container.querySelector("[data-element-hover-more-action]")).toHaveClass("pointer-events-none");
    expect(container.querySelector("[data-element-hover-more-action]")).not.toHaveClass("group-hover:opacity-100");
    expect(container.querySelector("[data-element-hover-bottom-actions]")).toHaveClass("opacity-0");
    expect(container.querySelector("[data-element-hover-bottom-actions]")).toHaveClass("pointer-events-none");
    expect(container.querySelector("[data-element-hover-bottom-actions]")).not.toHaveClass("group-hover:opacity-100");
  });

  // WebKit draws the ring on any button a script focuses when no click focused
  // something before it, and on the focused button at any key after that
  // (DESIGN_SYSTEM.md, «Своя рамка фокуса у каждого элемента»).
  describe.each(["Element actions", "Connect"])("the focus after the menu of its %s button", (label) => {
    const renderElement = () => render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );
    const closeWithEscape = async () => {
      fireEvent.keyDown(document.querySelector("[data-radix-menu-content]")!, { key: "Escape" });
      await waitFor(() => expect(document.querySelector("[data-radix-menu-content]")).toBeNull());
      // The menu hands the focus over one task after it is gone.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    const press = async (trigger: HTMLElement) => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.pointerUp(trigger, { button: 0 });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    const expectOpen = async () => {
      await waitFor(() => expect(document.querySelector('[data-radix-menu-content][data-state="open"]')).not.toBeNull());
    };

    it("goes back to no button after a press opened it", async () => {
      renderElement();
      const trigger = screen.getByRole("button", { name: label, hidden: true });
      await press(trigger);
      await expectOpen();
      await closeWithEscape();
      expect(trigger).not.toHaveFocus();
      expect(document.activeElement).toBe(document.body);
    });

    it("goes back to the button after a key opened it, press before it or not", async () => {
      renderElement();
      const trigger = screen.getByRole("button", { name: label, hidden: true });
      await press(trigger);
      await expectOpen();
      await closeWithEscape();
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      await expectOpen();
      await closeWithEscape();
      expect(trigger).toHaveFocus();
    });
  });

  // SPEC_ELEMENT_STATES.md, С7.8: WebKit gives `:hover` to the element only once the
  // surface is gone, with `pointerover` alone.
  describe("a menu closing under the pointer", () => {
    const renderElement = () => {
      const onActionsPinnedChange = vi.fn();
      render(
        <ElementHoverMenu
          element={makeElement()}
          vaultPath="/vault"
          tags={[]}
          onToggleTag={vi.fn()}
          onCreateAndAssign={vi.fn()}
          onRequestRename={vi.fn()}
          onRequestDelete={vi.fn()}
          onActionsPinnedChange={onActionsPinnedChange}
        />,
      );
      return onActionsPinnedChange;
    };
    const openAndClose = async () => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Element actions", hidden: true }), { button: 0, ctrlKey: false });
      await waitFor(() => expect(document.querySelector('[data-radix-menu-content][data-state="open"]')).not.toBeNull());
      fireEvent.keyDown(document.querySelector("[data-radix-menu-content]")!, { key: "Escape" });
      await waitFor(() => expect(document.querySelector("[data-radix-menu-content]")).toBeNull());
    };

    it("keeps the element held until the pointer's first event off the menu", async () => {
      const onActionsPinnedChange = renderElement();
      const query = document.querySelector.bind(document);
      const pointerOnMenu = vi.spyOn(document, "querySelector").mockImplementation((selector: string) =>
        selector.endsWith(":hover") ? document.body : query(selector));
      await openAndClose();
      pointerOnMenu.mockRestore();
      expect(onActionsPinnedChange).toHaveBeenLastCalledWith(true);
      fireEvent.pointerOver(document.body);
      expect(onActionsPinnedChange).toHaveBeenLastCalledWith(false);
    });

    it("lets the element go at once when the pointer stands elsewhere", async () => {
      const onActionsPinnedChange = renderElement();
      await openAndClose();
      expect(onActionsPinnedChange).toHaveBeenLastCalledWith(false);
    });
  });

  it("reports keyboard-opened overflow menu state separately from pointer menus", async () => {
    const onKeyboardMoreMenuOpenChange = vi.fn();
    const { rerender } = render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={1}
        onKeyboardMoreMenuOpenChange={onKeyboardMoreMenuOpenChange}
      />,
    );

    expect(await screen.findByText("Rename…")).toBeInTheDocument();
    expect(onKeyboardMoreMenuOpenChange).toHaveBeenCalledWith(true);

    rerender(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        openMoreMenuRequestSequence={2}
        onKeyboardMoreMenuOpenChange={onKeyboardMoreMenuOpenChange}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText("Rename…")).not.toBeInTheDocument();
    });
    expect(onKeyboardMoreMenuOpenChange).toHaveBeenLastCalledWith(false);
  });
  it("shows the Table submenu of the table active in the element's editor and runs its commands (SPEC_EDITING.md, Л9.8)", async () => {
    const run = vi.fn();
    offerEditorTableMenu({
      slug: "alpha-element",
      commands: [
        { id: "insert-row-below", label: "Insert Row Below", destructive: false, separatorBefore: false },
        { id: "delete-row", label: "Delete Row", destructive: true, separatorBefore: true },
      ],
      run,
    });
    render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Element actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    const submenu = await screen.findByText("Table");
    await userEvent.setup().hover(submenu);
    fireEvent.keyDown(submenu, { key: "ArrowRight" });
    fireEvent.click(await screen.findByText("Insert Row Below"));
    expect(run).toHaveBeenCalledWith("insert-row-below");
    withdrawEditorTableMenu("alpha-element");
  });

  it("has no Table submenu for an element whose editor has no active table", async () => {
    offerEditorTableMenu({ slug: "another-element", commands: [{ id: "clear-row", label: "Clear Row", destructive: false, separatorBefore: false }], run: vi.fn() });
    render(
      <ElementHoverMenu
        element={makeElement()}
        vaultPath="/vault"
        tags={[]}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Element actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    await screen.findByText("Rename…");
    expect(screen.queryByText("Table")).not.toBeInTheDocument();
    withdrawEditorTableMenu("another-element");
  });
});
