import { useRef, useState, type ReactNode } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DndContext } from "@dnd-kit/core";
import { EditorView } from "@codemirror/view";
import { Detail, preloadNoteEditor } from "@/components/Detail";
import { NoteEditingSwitch } from "@/components/editing/noteEditingSwitch";
import { TooltipProvider } from "@/components/ui/tooltip";
import { beginNoteEdit, getBlock, listCardAssociations, noteBodyState } from "@/lib/commands";
import { isBesideTextPanelRow } from "@/lib/detailPanelRows";
import { MENU_MODE_STORAGE_KEY } from "@/lib/menuMode";
import { indexedBlock, lightBlock } from "@/test/blocks";
import { sidebarRowDomId } from "@/lib/sidebarSearch";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import { useDetailPanelRowKeys, type DetailPanelRowKeys } from "./useDetailPanelRowKeys";
import { useSidebarKeyboardFocus } from "./useSidebarKeyboardFocus";

// The real open card, with CodeMirror, and its lists of cards
// (SPEC_KEYBOARD.md, «Списки карточек открытой карточки», СК1–СК8). jsdom lays
// nothing out: the boxes the keys read are given here, the list under the text
// or beside it. Real layout, real held keys and the engine's own scrolling are
// the browser check's (`scripts/editing-card-lists.mjs`).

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
  getBlock: vi.fn(async () => null),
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
  listCardAssociations: vi.fn(),
}));

const BODY = "First line of the note.\n\nLast line.";
const RELATED = ["Cards/Related one", "Cards/Related two"];
const AUTHOR = ["Cards/Post one", "Cards/Post two", "Cards/Post three"];
const ROW_COUNT = RELATED.length + AUTHOR.length;
const card = indexedBlock({ slug: "Cards/Open", body: BODY, body_hash: "hash-0", related_notes: RELATED, author: "@konstructivizm" });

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

function rowIndex(element: Element): number {
  return [...document.querySelectorAll("[data-panel-row-key]")].indexOf(element);
}

/** The box of an element of the card in the layout the test chose. */
function boxOf(element: Element): DOMRect {
  if (element.matches("[data-detail-article-column]")) return rect(100, 40, 700, 400);
  if (element.matches("[data-detail-scroll], [data-metadata-scroll]")) return rect(VIEW.left, VIEW.top, VIEW.right, VIEW.bottom);
  const index = element.matches("[data-panel-row-key]") ? rowIndex(element) : -1;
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
  vi.mocked(beginNoteEdit).mockImplementation(async () => card);
  vi.mocked(noteBodyState).mockImplementation(async () => ({ body: BODY, body_hash: "hash-0" }));
  vi.mocked(getBlock).mockImplementation(async (slug: string) => (
    RELATED.includes(slug) ? indexedBlock({ slug, body: `Text of ${slug}.` }) : null
  ));
  vi.mocked(listCardAssociations).mockImplementation(async (slug: string) => ({
    generation: 1,
    slug,
    groups: [{ kind: "author", label: "@konstructivizm", blocks: AUTHOR.map((author, index) => lightBlock({ id: 10 + index, slug: author })) }],
  }));
});

afterEach(() => {
  window.localStorage.removeItem(MENU_MODE_STORAGE_KEY);
});

// ─── The card ───────────────────────────────────────────────────────────────

async function open(sizedBy: "window" | "frame") {
  const onClose = vi.fn();
  const onOpenRelatedNote = vi.fn();
  const view = render(
    <TooltipProvider>
      <DndContext>
        <NoteEditingSwitch.Provider value={true}>
          <Detail
            block={card}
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
          />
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

function key(init: KeyboardEventInit, target: Element = document.activeElement ?? document.body) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function caretAt(view: EditorView, at: number) {
  act(() => {
    view.dispatch({ selection: { anchor: at }, userEvent: "select" });
    view.focus();
  });
}

describe.each(["window", "frame"] as const)("the open card sized by its %s: the list under the text", (sizedBy) => {
  it("↓ at the text's very end puts the focus on the first row, and ↑ there gives the caret back at the end (СК3, СК5)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    const event = key({ key: "ArrowDown" });
    expect(event.defaultPrevented).toBe(true);
    expect(focusedRow()).toBe(0);
    key({ key: "ArrowUp" });
    expect(document.activeElement).toBe(editor().contentDOM);
    expect(editor().state.selection.main.head).toBe(BODY.length);
  });

  it("↓ short of the end and → at the end stay the caret's (СК2, СК3)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), 3);
    key({ key: "ArrowDown" });
    expect(document.activeElement).toBe(editor().contentDOM);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowRight" });
    expect(document.activeElement).toBe(editor().contentDOM);
  });

  it("a repeat of ↓ at the end does not cross (СК6)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    const event = key({ key: "ArrowDown", repeat: true });
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(editor().contentDOM);
  });

  it("↓ walks every row of both blocks and stops on the last; held ↑ stops on the first (СК5, СК6)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowDown" });
    for (let index = 1; index < ROW_COUNT; index += 1) {
      key({ key: "ArrowDown", repeat: true });
      expect(focusedRow()).toBe(index);
    }
    key({ key: "ArrowDown" });
    expect(focusedRow()).toBe(ROW_COUNT - 1);
    for (let press = 0; press < ROW_COUNT + 2; press += 1) key({ key: "ArrowUp", repeat: true });
    expect(focusedRow()).toBe(0);
  });

  it("↓ on the root scrolls as before while the first row is below the card's view, and crosses once it came into view (СК4)", async () => {
    await open(sizedBy);
    layout.firstRowTop = 900;
    act(() => root().focus());
    const scrolls = key({ key: "ArrowDown" });
    expect(scrolls.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(root());
    layout.firstRowTop = 700;
    const held = key({ key: "ArrowDown", repeat: true });
    expect(held.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(root());
    key({ key: "ArrowDown" });
    expect(focusedRow()).toBe(0);
    key({ key: "ArrowUp" });
    expect(document.activeElement).toBe(root());
  });

  it("the card's scroll that carries the first row past the view's bottom is held where the row came into view (СК6)", async () => {
    await open(sizedBy);
    layout.firstRowTop = 900;
    act(() => root().focus());
    key({ key: "ArrowDown" });
    root().scrollTop = 500;
    layout.firstRowTop = 700.25;
    act(() => { root().dispatchEvent(new Event("scroll")); });
    // The row ends 59.75 px above the view's bottom: the scroll goes back 59.
    expect(root().scrollTop).toBe(441);
  });

  it("Enter opens the row's card once, held or not (СК5, СК6)", async () => {
    const { editor, onOpenRelatedNote } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowDown" });
    key({ key: "ArrowDown" });
    key({ key: "Enter" });
    key({ key: "Enter", repeat: true });
    expect(onOpenRelatedNote).toHaveBeenCalledTimes(1);
    expect(onOpenRelatedNote).toHaveBeenCalledWith(RELATED[1]);
  });

  it("⌘K opens the row's own menu, not the card's, and Escape gives the focus back to the row (СК5)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowDown" });
    key({ key: "ArrowDown" });
    const row = rows()[1]!;
    key({ key: "k", metaKey: true });
    const trigger = await waitFor(() => {
      const found = row.closest("[data-panel-row-key]")!.querySelector<HTMLElement>("[aria-label='Element actions'][aria-expanded='true']");
      if (!found) throw new Error("the row's menu is not open");
      return found;
    });
    expect(trigger).toBeTruthy();
    expect(document.querySelectorAll("[role='menu']")).toHaveLength(1);
    const menu = document.querySelector<HTMLElement>("[role='menu']")!;
    key({ key: "Escape" }, menu);
    await waitFor(() => expect(document.querySelector("[role='menu']")).toBeNull());
    expect(document.activeElement).toBe(row);
  });

  it("Escape on a row goes to the card's root, and the next Escape closes the card (СК5, Л16)", async () => {
    const { editor, onClose } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowDown" });
    key({ key: "Escape" });
    expect(document.activeElement).toBe(root());
    expect(onClose).not.toHaveBeenCalled();
    key({ key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a row reached by Tab goes back to the root, not to the text (СК5)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowDown" });
    act(() => root().focus());
    act(() => rows()[0]!.focus());
    key({ key: "ArrowUp" });
    expect(document.activeElement).toBe(root());
  });

  it("← on a row of the list under the text is not the list's: the sidebar's rule М9 takes it", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowDown" });
    const event = key({ key: "ArrowLeft" });
    expect(event.defaultPrevented).toBe(false);
    expect(isBesideTextPanelRow(document.activeElement)).toBe(false);
  });
});

describe.each(["window", "frame"] as const)("the open card sized by its %s: the list beside the text", (sizedBy) => {
  beforeEach(() => {
    layout.place = "beside";
  });

  it("→ at the text's very end puts the focus on the first row seen whole, ← gives the caret back (СК3, СК5)", async () => {
    const { editor } = await open(sizedBy);
    layout.firstRowTop = -60;
    caretAt(editor(), BODY.length);
    key({ key: "ArrowRight" });
    expect(focusedRow()).toBe(2);
    expect(isBesideTextPanelRow(document.activeElement)).toBe(true);
    key({ key: "ArrowLeft", repeat: true });
    expect(focusedRow()).toBe(2);
    key({ key: "ArrowLeft" });
    expect(document.activeElement).toBe(editor().contentDOM);
    expect(editor().state.selection.main.head).toBe(BODY.length);
  });

  it("↓ at the end stays the caret's, → on the root crosses at once (СК2, СК4)", async () => {
    const { editor } = await open(sizedBy);
    caretAt(editor(), BODY.length);
    key({ key: "ArrowDown" });
    expect(document.activeElement).toBe(editor().contentDOM);
    act(() => root().focus());
    expect(key({ key: "ArrowDown" }).defaultPrevented).toBe(false);
    key({ key: "ArrowRight" });
    expect(focusedRow()).toBe(0);
    key({ key: "ArrowUp" });
    expect(focusedRow()).toBe(0);
    key({ key: "ArrowLeft" });
    expect(document.activeElement).toBe(root());
  });
});

// The sidebar's ← (М9) listens in the same phase of the window; in the app its
// listener stands before the card's. On a row of the list beside the text ← is
// the list's way back (СК5), never the sidebar's.

const SIDEBAR_ROWS = ["all", "tag:alpha"];
const sidebarFocus: { rowKey: string | null } = { rowKey: null };

function SidebarFirst({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const focus = useSidebarKeyboardFocus({
    rows: SIDEBAR_ROWS,
    currentRowKey: "tag:alpha",
    feedOnScreen: true,
    cardOpen: true,
    sidebarShown: true,
    openedForKeyboard: opened,
    setOpenedForKeyboard: setOpened,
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

describe("the sidebar's ← beside the card's lists (М9, СК5)", () => {
  it("on a row of the list beside the text ← goes back to the root and the sidebar takes nothing", async () => {
    layout.place = "beside";
    const view = render(
      <SidebarFirst>
        <TooltipProvider>
          <DndContext>
            <NoteEditingSwitch.Provider value={true}>
              <Detail
                block={card}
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
  hookSeen.keys = useDetailPanelRowKeys(sections);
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
