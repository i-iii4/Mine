import { useRef, useState, type ReactNode } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DndContext } from "@dnd-kit/core";
import { EditorView } from "@codemirror/view";
import { Detail, preloadNoteEditor } from "@/components/Detail";
import { NoteEditingSwitch } from "@/components/editing/noteEditingSwitch";
import { TooltipProvider } from "@/components/ui/tooltip";
import { beginNoteEdit, getElement, listElementAssociations, noteBodyState } from "@/lib/commands";
import { panelOwnsArrowLeft } from "@/lib/detailPanelRows";
import { MENU_MODE_STORAGE_KEY } from "@/lib/menuMode";
import { sidebarRowDomId } from "@/lib/sidebarSearch";
import { indexedElement, lightElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import { useOfferedBarCommands, type OfferedEntry } from "@/lib/barCommands";
import { useDetailPanelRowKeys, type DetailPanelRowKeys } from "./useDetailPanelRowKeys";
import { useSidebarKeyboardFocus } from "./useSidebarKeyboardFocus";

// The real open element, with CodeMirror, and its related lists
// (SPEC_KEYBOARD.md, «Списки элементов открытого элемента», СК1–СК9). jsdom
// lays nothing out: the boxes the keys read are given here, the lists under
// the text or beside them. Real layout, real held keys and the engine's own
// scrolling are the browser check's (`scripts/editing-element-lists.mjs`).

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => undefined), writeHtml: vi.fn(async () => undefined) }));
vi.mock("@/lib/reading/mermaid", () => ({
  readMermaidLayout: vi.fn(() => ({ fontFamily: "system-ui", fontFamilyMono: "ui-monospace", width: 680 })),
  renderMermaid: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("@/lib/commands", () => ({
  reportSourceVideoPointer: vi.fn(async () => undefined),
  getElement: vi.fn(async () => null),
  resolveNoteLink: vi.fn(async () => null),
  toggleTaskItem: vi.fn(),
  beginNoteEdit: vi.fn(),
  endNoteEdit: vi.fn(async () => undefined),
  noteBodyState: vi.fn(),
  reportEditsFlushed: vi.fn(async () => undefined),
  reportNoteEdits: vi.fn(async () => undefined),
  reportFocusedEditor: vi.fn(async () => undefined),
  saveNoteBody: vi.fn(() => new Promise(() => undefined)),
  suggestNoteLinks: vi.fn(async () => []),
  icloudDownloadProgress: vi.fn(async () => ({ status: "unknown", percent: null })),
  listElementAssociations: vi.fn(),
}));

const BODY = "First line of the note.\n\nLast line.";
const RELATED = ["Elements/Related one", "Elements/Related two"];
const AUTHOR = ["Elements/Post one", "Elements/Post two", "Elements/Post three"];
const ROW_COUNT = RELATED.length + AUTHOR.length;
const SOURCE = "https://example.com/source";
const opened = indexedElement({ slug: "Elements/Open", body: BODY, body_hash: "hash-0", related_notes: RELATED, author: "@konstructivizm", url: SOURCE });

// ─── The boxes ──────────────────────────────────────────────────────────────

const ROW_HEIGHT = 40;
const VIEW = { left: 0, top: 0, right: 1200, bottom: 800 };
const layout = {
  place: "below" as "below" | "beside",
  /** Where the first row's top stands in the page. */
  firstRowTop: 420,
};

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
  return { x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top, toJSON: () => ({}) };
}

function rowIndex(node: Element): number {
  return [...document.querySelectorAll("[data-panel-row-key]")].indexOf(node);
}

function buttonIndex(node: Element): number {
  return [...document.querySelectorAll("[data-detail-action-row] button")].indexOf(node);
}

/** The box of a node of the element in the layout the test chose. */
function boxOf(node: Element): DOMRect {
  // Under the text the lists scroll with it; beside it they scroll apart.
  // The panel's buttons stand over its first row, 30 px tall.
  if (node.matches("[data-detail-article-column]")) {
    return layout.place === "below" ? rect(100, layout.firstRowTop - 440, 700, layout.firstRowTop - 80) : rect(100, 40, 700, 400);
  }
  const button = buttonIndex(node);
  if (button >= 0) {
    const top = layout.firstRowTop - 60;
    const left = (layout.place === "below" ? 100 : 760) + button * 150;
    return rect(left, top, left + 140, top + 30);
  }
  if (node.matches("[data-detail-scroll], [data-metadata-scroll]")) return rect(VIEW.left, VIEW.top, VIEW.right, VIEW.bottom);
  const index = node.matches("[data-panel-row-key]") ? rowIndex(node) : -1;
  if (index >= 0) {
    const top = layout.firstRowTop + index * ROW_HEIGHT;
    return layout.place === "below" ? rect(100, top, 700, top + ROW_HEIGHT) : rect(760, top, 1100, top + ROW_HEIGHT);
  }
  return rect(0, 0, 0, 0);
}

const originalRect = HTMLElement.prototype.getBoundingClientRect;

beforeAll(async () => {
  installCodeMirrorLayoutStubs();
  await preloadNoteEditor();
  Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest("[contenteditable='true']") !== null;
    },
  });
  HTMLElement.prototype.getBoundingClientRect = function boundingRect(this: HTMLElement) {
    return boxOf(this);
  };
});

afterAll(() => {
  delete (HTMLElement.prototype as { isContentEditable?: boolean }).isContentEditable;
  HTMLElement.prototype.getBoundingClientRect = originalRect;
});

beforeEach(() => {
  layout.place = "below";
  layout.firstRowTop = 420;
  window.localStorage.setItem(MENU_MODE_STORAGE_KEY, "web");
  vi.mocked(beginNoteEdit).mockImplementation(async () => opened);
  vi.mocked(noteBodyState).mockImplementation(async () => ({ body: BODY, body_hash: "hash-0" }));
  vi.mocked(getElement).mockImplementation(async (slug: string) => (
    RELATED.includes(slug) ? indexedElement({ slug, body: `Text of ${slug}.` }) : null
  ));
  vi.mocked(listElementAssociations).mockImplementation(async (slug: string) => ({
    generation: 1,
    slug,
    groups: [{ kind: "author", label: "@konstructivizm", elements: AUTHOR.map((author, index) => lightElement({ id: 10 + index, slug: author })) }],
  }));
});

afterEach(() => {
  window.localStorage.removeItem(MENU_MODE_STORAGE_KEY);
});

// ─── The element ────────────────────────────────────────────────────────────

// What the bottom bar is offered: the element's `Close` and its panel's entries
// (src/lib/barCommands.ts).
const offered: { entries: ReadonlyMap<string, OfferedEntry> } = { entries: new Map() };
function BarProbe() {
  offered.entries = useOfferedBarCommands();
  return null;
}
const offeredIds = () => [...offered.entries.keys()].sort();
const pressEntry = (id: string) => {
  const entry = offered.entries.get(id);
  if (!entry) throw new Error(`no entry ${id}: ${offeredIds().join(", ")}`);
  act(() => entry.run("pointer"));
};

async function open(sizedBy: "window" | "frame") {
  const onClose = vi.fn();
  const onOpenRelatedNote = vi.fn();
  const view = render(
    <TooltipProvider>
      <DndContext>
        <NoteEditingSwitch.Provider value={true}>
          <Detail
            element={opened}
            vaultPath="/vault"
            thumbsRootPath="/thumbs"
            tags={[]}
            sizedBy={sizedBy}
            onClose={onClose}
            onNavigate={vi.fn()}
            onToggleTag={vi.fn()}
            onCreateAndAssign={vi.fn()}
            onTagsChanged={vi.fn()}
            onRequestRename={vi.fn()}
            onRequestDelete={vi.fn()}
            onOpenRelatedNote={onOpenRelatedNote}
            commandsActive
          />
          <BarProbe />
        </NoteEditingSwitch.Provider>
      </DndContext>
    </TooltipProvider>,
  );
  await waitFor(() => {
    expect(view.container.querySelectorAll("[data-panel-row-key] > button")).toHaveLength(ROW_COUNT);
    const content = view.container.querySelector<HTMLElement>(".cm-content");
    if (!content || !EditorView.findFromDOM(content)) throw new Error("no editor yet");
  });
  const editor = () => EditorView.findFromDOM(view.container.querySelector<HTMLElement>(".cm-content")!)!;
  return { ...view, onClose, onOpenRelatedNote, editor };
}

const root = () => document.querySelector<HTMLElement>("[data-detail-root] [data-detail-scroll]")!;
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-panel-row-key] > button")];
const focusedRow = () => rows().indexOf(document.activeElement as HTMLElement);
const buttons = () => [...document.querySelectorAll<HTMLElement>("[data-detail-action-row] button")];
const focusedButton = () => {
  const index = buttons().indexOf(document.activeElement as HTMLElement);
  return index < 0 ? null : buttons()[index]!.textContent?.trim() ?? null;
};

function key(init: KeyboardEventInit, target: Element = document.activeElement ?? document.body, type: "keydown" | "keyup" = "keydown") {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}

/** One press of `name`: down, then up before any repeat. */
function press(name: string) {
  const down = key({ key: name });
  key({ key: name }, document.activeElement ?? document.body, "keyup");
  return down;
}

/** A hold of `name`: down, `repeats` repeats, then up. The events each key
 *  sent, the first one included. */
function hold(name: string, repeats: number) {
  const events = [key({ key: name })];
  for (let index = 0; index < repeats; index += 1) events.push(key({ key: name, repeat: true }));
  key({ key: name }, document.activeElement ?? document.body, "keyup");
  return events;
}

function caretAt(view: EditorView, at: number) {
  act(() => {
    view.dispatch({ selection: { anchor: at }, userEvent: "select" });
    view.focus();
  });
}

/** The root's focus as the engines give it: the page's selection stays in the
 *  editor's text, where the caret stood. jsdom moves the selection with the
 *  focus, so the root's `focus` puts it back in the text. */
function rootFocusKeepsCaretInText(view: EditorView) {
  const node = root();
  node.focus = function focusLikeAnEngine(options?: FocusOptions) {
    HTMLElement.prototype.focus.call(node, options);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    const range = document.createRange();
    range.setStart(view.contentDOM, 0);
    range.collapse(true);
    selection.addRange(range);
  };
}
const caretLeftInText = (view: EditorView) => {
  const anchor = document.getSelection()?.anchorNode ?? null;
  return anchor !== null && view.contentDOM.contains(anchor);
};

/** From the root onto the first row: ↓ onto the left button, ↓ again onto
 *  the first row (СК4, СК10). */
function rootToFirstRow() {
  act(() => root().focus());
  press("ArrowDown");
  press("ArrowDown");
}

describe.each(["window", "frame"] as const)("the open element sized by its %s: the panel under the text", (sizedBy) => {
  it("a single ↓ at the text's very end puts the focus on the left button as the key goes up, ↑ there gives the caret back (СК3, СК6, СК10)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    const down = key({ key: "ArrowDown" });
    expect(down.defaultPrevented).toBe(true);
    expect(focusedButton()).toBeNull();
    key({ key: "ArrowDown" }, document.activeElement!, "keyup");
    expect(focusedButton()).toBe("Source");
    press("ArrowUp");
    expect(document.activeElement).toBe(editor().contentDOM);
    expect(editor().state.selection.main.head).toBe(BODY.length);
  });

  it("↓ short of the end and → at the end stay the caret's (СК2, СК3)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), 3);
    press("ArrowDown");
    expect(document.activeElement).toBe(editor().contentDOM);
    caretAt(editor(), BODY.length);
    press("ArrowRight");
    expect(document.activeElement).toBe(editor().contentDOM);
  });

  it("↓ held from the text's end hands the hold to the root, which scrolls, and the caret is back at the end as the key goes up (СК6)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    rootFocusKeepsCaretInText(editor());
    const first = key({ key: "ArrowDown" });
    expect(first.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(root());
    expect(caretLeftInText(editor())).toBe(false);
    const repeats = [key({ key: "ArrowDown", repeat: true }), key({ key: "ArrowDown", repeat: true })];
    expect(repeats.some((event) => event.defaultPrevented)).toBe(false);
    key({ key: "ArrowDown" }, root(), "keyup");
    expect(document.activeElement).toBe(editor().contentDOM);
    expect(editor().state.selection.main.head).toBe(BODY.length);
    expect(focusedButton()).toBeNull();
    expect(focusedRow()).toBe(-1);
  });

  it("a hold begun inside the text that reaches its end or its start goes on as the page's scroll, the caret kept there (СК6)", async () => {
    const { editor } = await open(sizedBy);
    for (const [name, at, caretAfter] of [["ArrowDown", BODY.length, BODY.length], ["ArrowUp", 0, 0]] as const) {
      caretAt(editor(), at);
      const handed = key({ key: name, repeat: true });
      expect(handed.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(root());
      expect(key({ key: name, repeat: true }).defaultPrevented).toBe(false);
      key({ key: name }, root(), "keyup");
      expect(document.activeElement).toBe(editor().contentDOM);
      expect(editor().state.selection.main.head).toBe(caretAfter);
    }
    // Inside the text a repeat is the caret's: the editor keeps the focus.
    caretAt(editor(), 3);
    key({ key: "ArrowDown", repeat: true });
    expect(document.activeElement).toBe(editor().contentDOM);
  });

  it("a single ↓ on the root puts the focus on the left button wherever the page stands; a held ↓ scrolls and keeps the root (СК4, СК6)", async () => {
    await open(sizedBy);
    for (const firstRowTop of [1400, 420, -300]) {
      layout.firstRowTop = firstRowTop;
      act(() => root().focus());
      const down = press("ArrowDown");
      expect(down.defaultPrevented).toBe(true);
      expect(focusedButton()).toBe("Source");
    }
    act(() => root().focus());
    const events = hold("ArrowDown", 3);
    expect(events[0]!.defaultPrevented).toBe(true);
    expect(events.slice(1).every((event) => !event.defaultPrevented)).toBe(true);
    expect(document.activeElement).toBe(root());
  });

  it("a ↓ waiting on the root is dropped by another key or by the window's blur (СК6)", async () => {
    await open(sizedBy);
    act(() => root().focus());
    key({ key: "ArrowDown" });
    key({ key: "Shift" });
    key({ key: "ArrowDown" }, root(), "keyup");
    expect(document.activeElement).toBe(root());
    key({ key: "ArrowDown" });
    act(() => { window.dispatchEvent(new Event("blur")); });
    key({ key: "ArrowDown" }, root(), "keyup");
    expect(document.activeElement).toBe(root());
  });

  it("↑ on the root and a held ↑ are the page's scroll (СК4)", async () => {
    await open(sizedBy);
    act(() => root().focus());
    expect(hold("ArrowUp", 3).some((event) => event.defaultPrevented)).toBe(false);
  });

  it("← and → walk the buttons, ↓ goes down to the first row, ↑ from it back to the button it came from (СК10)", async () => {
    await open(sizedBy);
    act(() => root().focus());
    press("ArrowDown");
    expect(focusedButton()).toBe("Source");
    expect(press("ArrowRight").defaultPrevented).toBe(true);
    expect(focusedButton()).toBe("Connect");
    press("ArrowRight");
    expect(focusedButton()).toBe("Connect");
    press("ArrowDown");
    expect(focusedRow()).toBe(0);
    press("ArrowUp");
    expect(focusedButton()).toBe("Connect");
    press("ArrowLeft");
    expect(focusedButton()).toBe("Source");
    // ← off the left button under the text is the sidebar's (М9).
    expect(press("ArrowLeft").defaultPrevented).toBe(false);
    expect(panelOwnsArrowLeft(buttons()[0]!)).toBe(false);
    expect(panelOwnsArrowLeft(buttons()[1]!)).toBe(true);
    press("ArrowUp");
    expect(document.activeElement).toBe(root());
  });

  it("a row reached otherwise goes up to the left button (СК10)", async () => {
    await open(sizedBy);
    act(() => rows()[0]!.focus());
    press("ArrowUp");
    expect(focusedButton()).toBe("Source");
  });

  it("Enter on Source opens the source once, held or not; Enter on Connect opens its menu, which gives the focus back to Connect (СК10)", async () => {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    vi.mocked(openUrl).mockClear();
    await open(sizedBy);
    act(() => root().focus());
    press("ArrowDown");
    // Enter is the button's own: the listener lets a new press through.
    const enter = key({ key: "Enter" });
    expect(enter.defaultPrevented).toBe(false);
    act(() => buttons()[0]!.click());
    expect(key({ key: "Enter", repeat: true }).defaultPrevented).toBe(true);
    expect(vi.mocked(openUrl)).toHaveBeenCalledWith(SOURCE);
    press("ArrowRight");
    act(() => {
      buttons()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    const menu = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[role='menu']");
      if (!found) throw new Error("the Connect menu is not open");
      return found;
    });
    key({ key: "Escape" }, document.activeElement ?? menu);
    await waitFor(() => expect(document.querySelector("[role='menu']")).toBeNull());
    expect(focusedButton()).toBe("Connect");
  });

  it("↓ walks every row of both lists and stops on the last; held ↑ stops on the first (СК5, СК6)", async () => {
    await open(sizedBy);
    rootToFirstRow();
    for (let index = 1; index < ROW_COUNT; index += 1) {
      key({ key: "ArrowDown", repeat: true });
      expect(focusedRow()).toBe(index);
    }
    press("ArrowDown");
    expect(focusedRow()).toBe(ROW_COUNT - 1);
    for (let count = 0; count < ROW_COUNT + 2; count += 1) key({ key: "ArrowUp", repeat: true });
    expect(focusedRow()).toBe(0);
    press("ArrowUp");
    expect(focusedButton()).toBe("Source");
    press("ArrowUp");
    expect(document.activeElement).toBe(root());
  });

  it("Enter opens the row's element once, held or not (СК5, СК6)", async () => {
    const { onOpenRelatedNote } = await open(sizedBy);
    rootToFirstRow();
    press("ArrowDown");
    key({ key: "Enter" });
    key({ key: "Enter", repeat: true });
    expect(onOpenRelatedNote).toHaveBeenCalledTimes(1);
    expect(onOpenRelatedNote).toHaveBeenCalledWith(RELATED[1], "here");
    // ⌘↵ and ⇧⌘↵ do as ⌘-click and ⇧⌘-click do (SPEC_KEYBOARD.md).
    key({ key: "Enter", metaKey: true });
    expect(onOpenRelatedNote).toHaveBeenLastCalledWith(RELATED[1], "tab");
    key({ key: "Enter", metaKey: true, shiftKey: true });
    expect(onOpenRelatedNote).toHaveBeenLastCalledWith(RELATED[1], "window");
  });

  it("⌘K opens the row's own menu, not the element's, and Escape gives the focus back to the row (СК5)", async () => {
    await open(sizedBy);
    rootToFirstRow();
    press("ArrowDown");
    const row = rows()[1]!;
    key({ key: "k", metaKey: true });
    await waitFor(() => {
      const found = row.closest("[data-panel-row-key]")!.querySelector("[aria-label='Element actions'][aria-expanded='true']");
      if (!found) throw new Error("the row's menu is not open");
    });
    expect(document.querySelectorAll("[role='menu']")).toHaveLength(1);
    const menu = document.querySelector<HTMLElement>("[role='menu']")!;
    key({ key: "Escape" }, menu);
    await waitFor(() => expect(document.querySelector("[role='menu']")).toBeNull());
    expect(document.activeElement).toBe(row);
  });

  it("Escape on a button or a row goes to the element's root, and the next Escape closes the element (СК5, СК10, Л16)", async () => {
    const { onClose } = await open(sizedBy);
    act(() => root().focus());
    press("ArrowDown");
    key({ key: "Escape" });
    expect(document.activeElement).toBe(root());
    rootToFirstRow();
    key({ key: "Escape" });
    expect(document.activeElement).toBe(root());
    expect(onClose).not.toHaveBeenCalled();
    key({ key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape from the text leaves it whole: the focus on the root and no caret left in the text for the engine's arrows and typing (Л16, СК4)", async () => {
    const { editor, onClose } = await open(sizedBy);
    caretAt(editor(), 3);
    rootFocusKeepsCaretInText(editor());
    key({ key: "Escape" });
    expect(document.activeElement).toBe(root());
    expect(caretLeftInText(editor())).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    // The editor keeps the caret's place for the way back.
    expect(editor().state.selection.main.head).toBe(3);
  });

  it("Escape on a button reached from the text's end leaves no caret in the text (СК5, СК10)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    press("ArrowDown");
    expect(focusedButton()).toBe("Source");
    rootFocusKeepsCaretInText(editor());
    key({ key: "Escape" });
    expect(document.activeElement).toBe(root());
    expect(caretLeftInText(editor())).toBe(false);
  });

  it("a button reached by Tab goes back to the root, not to the text (СК5)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    press("ArrowDown");
    act(() => root().focus());
    act(() => buttons()[0]!.focus());
    press("ArrowUp");
    expect(document.activeElement).toBe(root());
  });

  it("← on a row under the text is not the panel's: the sidebar's rule М9 takes it", async () => {
    await open(sizedBy);
    rootToFirstRow();
    const event = key({ key: "ArrowLeft" });
    expect(event.defaultPrevented).toBe(false);
    expect(panelOwnsArrowLeft(document.activeElement)).toBe(false);
  });

  it("offers the bottom bar exactly the entries whose keys act where the keyboard stands, and they press what the keys do (СК9, СК10)", async () => {
    const { editor, onOpenRelatedNote, onClose } = await open(sizedBy);
    act(() => root().focus());
    expect(offeredIds()).toEqual(["close-element", "element-to-related-below"]);
    // Mid-text ↓ moves the caret and Escape leaves the text: neither entry stands.
    caretAt(editor(), 3);
    await waitFor(() => expect(offeredIds()).toEqual([]));
    // At the very end ↓ crosses: the entry stands.
    caretAt(editor(), BODY.length);
    await waitFor(() => expect(offeredIds()).toEqual(["element-to-related-below"]));
    pressEntry("element-to-related-below");
    expect(focusedButton()).toBe("Source");
    expect(offeredIds()).toEqual(["related-back", "related-buttons-navigate", "related-open", "related-to-list"]);
    expect(offered.entries.get("related-open")?.name).toBe("Source");
    pressEntry("related-to-list");
    expect(focusedRow()).toBe(0);
    expect(offeredIds()).toEqual(["related-back", "related-menu", "related-navigate", "related-open"]);
    expect(offered.entries.get("related-menu")?.command).toBe("open-menu");
    press("ArrowDown");
    pressEntry("related-open");
    expect(onOpenRelatedNote).toHaveBeenCalledWith(RELATED[1], "here");
    pressEntry("related-back");
    expect(document.activeElement).toBe(root());
    expect(offeredIds()).toEqual(["close-element", "element-to-related-below"]);
    pressEntry("close-element");
    expect(onClose).toHaveBeenCalledWith({ byKey: false });
  });

  it("takes every entry away when the element stops being the open one and when it goes, by the hook's own cleanup", async () => {
    const view = await open(sizedBy);
    act(() => root().focus());
    expect(offeredIds()).toEqual(["close-element", "element-to-related-below"]);
    view.rerender(
      <TooltipProvider>
        <DndContext>
          <NoteEditingSwitch.Provider value={true}>
            <Detail
              element={opened}
              vaultPath="/vault"
              thumbsRootPath="/thumbs"
              tags={[]}
              sizedBy={sizedBy}
              isClosing
              onClose={view.onClose}
              onNavigate={vi.fn()}
              onToggleTag={vi.fn()}
              onCreateAndAssign={vi.fn()}
              onTagsChanged={vi.fn()}
              onRequestRename={vi.fn()}
              onRequestDelete={vi.fn()}
              onOpenRelatedNote={view.onOpenRelatedNote}
              commandsActive={false}
            />
            <BarProbe />
          </NoteEditingSwitch.Provider>
        </DndContext>
      </TooltipProvider>,
    );
    expect(offeredIds()).toEqual([]);
    // Its keys go with its entries.
    expect(press("ArrowDown").defaultPrevented).toBe(false);
    expect(key({ key: "Escape" }).defaultPrevented).toBe(false);
    expect(view.onClose).not.toHaveBeenCalled();
    view.unmount();
    expect(offered.entries.size).toBe(0);
  });
});

describe.each(["window", "frame"] as const)("the open element sized by its %s: the panel beside the text", (sizedBy) => {
  beforeEach(() => {
    layout.place = "beside";
  });

  it("→ at the text's very end puts the focus on the left button, ← from it gives the caret back (СК3, СК5, СК10)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowRight" });
    expect(focusedButton()).toBe("Source");
    expect(panelOwnsArrowLeft(document.activeElement)).toBe(true);
    key({ key: "ArrowRight" });
    expect(focusedButton()).toBe("Connect");
    key({ key: "ArrowLeft" });
    expect(focusedButton()).toBe("Source");
    key({ key: "ArrowLeft", repeat: true });
    expect(focusedButton()).toBe("Source");
    key({ key: "ArrowLeft" });
    expect(document.activeElement).toBe(editor().contentDOM);
    expect(editor().state.selection.main.head).toBe(BODY.length);
    await waitFor(() => expect(offeredIds()).toEqual(["element-to-related-beside"]));
  });

  it("↑ on the buttons does nothing, ← from any row goes back, ↓ on the root scrolls as before (СК2, СК4, СК10)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    press("ArrowDown");
    expect(document.activeElement).toBe(editor().contentDOM);
    expect(editor().state.selection.main.head).toBe(BODY.length);
    act(() => root().focus());
    expect(press("ArrowDown").defaultPrevented).toBe(false);
    key({ key: "ArrowRight" });
    expect(focusedButton()).toBe("Source");
    press("ArrowUp");
    expect(focusedButton()).toBe("Source");
    press("ArrowDown");
    press("ArrowDown");
    expect(focusedRow()).toBe(1);
    key({ key: "ArrowLeft" });
    expect(document.activeElement).toBe(root());
  });
});

// The sidebar's ← (М9) listens in the same phase of the window; in the app its
// listener stands before the element's. On a row of the lists beside the text
// ← is the lists' way back (СК5), never the sidebar's.

const SIDEBAR_ROWS = ["all", "tag:alpha"];
const sidebarFocus: { rowKey: string | null } = { rowKey: null };

function SidebarFirst({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState("");
  const [shownForKeys, setShownForKeys] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const focus = useSidebarKeyboardFocus({
    rows: SIDEBAR_ROWS,
    currentRowKey: "tag:alpha",
    feedOnScreen: true,
    elementOpen: true,
    sidebarShown: true,
    openedForKeyboard: shownForKeys,
    overFeed: false,
    setOpenedForKeyboard: setShownForKeys,
    filterQuery: query,
    setFilterQuery: setQuery,
    filterFieldRef: fieldRef,
    moveRow: () => false,
  });
  sidebarFocus.rowKey = focus.rowKey;
  return (
    <>
      <input ref={fieldRef} aria-label="The filter" value={query} onChange={(event) => setQuery(event.target.value)} />
      <nav data-sidebar-scroll="">
        {SIDEBAR_ROWS.map((rowKey) => (
          <div key={rowKey} id={sidebarRowDomId(rowKey)}>
            <a data-sidebar-row-body="" href="#row">{rowKey}</a>
          </div>
        ))}
      </nav>
      {children}
    </>
  );
}

describe("the sidebar's ← beside the element's panel (М9, СК5, СК10)", () => {
  it("on a button or a row of the panel beside the text ← goes back to the root and the sidebar takes nothing", async () => {
    layout.place = "beside";
    const view = render(
      <SidebarFirst>
        <TooltipProvider>
          <DndContext>
            <NoteEditingSwitch.Provider value={true}>
              <Detail
                element={opened}
                vaultPath="/vault"
                thumbsRootPath="/thumbs"
                tags={[]}
                onClose={vi.fn()}
                onNavigate={vi.fn()}
                onToggleTag={vi.fn()}
                onCreateAndAssign={vi.fn()}
                onTagsChanged={vi.fn()}
                onRequestRename={vi.fn()}
                onRequestDelete={vi.fn()}
                onOpenRelatedNote={vi.fn()}
              />
            </NoteEditingSwitch.Provider>
          </DndContext>
        </TooltipProvider>
      </SidebarFirst>,
    );
    await waitFor(() => expect(view.container.querySelectorAll("[data-panel-row-key] > button")).toHaveLength(ROW_COUNT));
    act(() => root().focus());
    key({ key: "ArrowRight" });
    expect(focusedButton()).toBe("Source");
    key({ key: "ArrowLeft" });
    expect(sidebarFocus.rowKey).toBeNull();
    expect(document.activeElement).toBe(root());
    key({ key: "ArrowRight" });
    key({ key: "ArrowDown" });
    expect(focusedRow()).toBe(0);
    key({ key: "ArrowLeft" });
    expect(sidebarFocus.rowKey).toBeNull();
    expect(document.activeElement).toBe(root());
    key({ key: "ArrowLeft" });
    expect(sidebarFocus.rowKey).toBe("tag:alpha");
  });
});

// What the hook gives the panel's rows: the row in focus and ⌘K's request, and
// the focus back on the row as the menu ⌘K opened closes (СК5).

const hookSeen: { keys: DetailPanelRowKeys | null } = { keys: null };

function PanelOnly() {
  const sections = useRef<HTMLDivElement>(null);
  hookSeen.keys = useDetailPanelRowKeys(sections, true);
  return (
    <div data-detail-root="">
      <div data-detail-scroll="" tabIndex={-1}>
        <div data-detail-article-column="">Text</div>
      </div>
      <div ref={sections}>
        <div data-panel-row-key="related:0:a"><button type="button">a</button></div>
        <div data-panel-row-key="related:1:b"><button type="button">b</button></div>
      </div>
    </div>
  );
}

describe("the rows' state for the panel (СК5)", () => {
  it("names the row in focus, counts ⌘K on it and gives it the focus back as its menu closes", () => {
    render(<PanelOnly />);
    const [first, second] = [...document.querySelectorAll<HTMLElement>("[data-panel-row-key] > button")];
    act(() => second!.focus());
    expect(hookSeen.keys?.focusedRowKey).toBe("related:1:b");
    act(() => hookSeen.keys?.rowMenuClosed("related:1:b"));
    act(() => first!.focus());
    act(() => hookSeen.keys?.rowMenuClosed("related:1:b"));
    expect(document.activeElement).toBe(first);
    act(() => second!.focus());
    key({ key: "k", metaKey: true });
    key({ key: "k", metaKey: true, repeat: true });
    expect(hookSeen.keys?.menuRequest).toEqual({ rowKey: "related:1:b", sequence: 1 });
    act(() => second!.blur());
    expect(hookSeen.keys?.focusedRowKey).toBeNull();
    act(() => hookSeen.keys?.rowMenuClosed("related:1:b"));
    expect(document.activeElement).toBe(second);
  });
});
