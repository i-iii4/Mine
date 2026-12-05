import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DndContext, type DragStartEvent } from "@dnd-kit/core";
import { EditorView } from "@codemirror/view";
import { Detail, preloadNoteEditor } from "@/components/Detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { beginNoteEdit, getElement, noteBodyState, resolveNoteLink, saveNoteBody } from "@/lib/commands";
import { computeBodyHash } from "@/lib/editing/bodyHash";
import { getActiveMineTextSelectionDragPayload } from "@/lib/textSelectionDrag";
import { indexedElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import type { IndexedElement, SaveNoteBodyParams } from "@/types";
import { NoteEditingSwitch } from "./noteEditingSwitch";

// The open element with the editor mounted (SPEC_EDITING.md, Л11, row 50.23):
// what the reading mode offers around the note goes on working while the
// note is edited: text selection extraction, the media of the body with
// their actions, drag and ⤢, the right panel and its previews, the jump to
// an editor block, and the column the article stands in.

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => undefined) }));

vi.mock("@/lib/reading/mermaid", () => ({
  readMermaidLayout: vi.fn(() => ({ fontFamily: "system-ui", fontFamilyMono: "ui-monospace", width: 680 })),
  renderMermaid: vi.fn(() => new Promise(() => undefined)),
}));

vi.mock("@/lib/commands", () => ({
  armMediaFileDrag: vi.fn(async () => undefined),
  reportSourceVideoPointer: vi.fn(async () => undefined),
  getElement: vi.fn(),
  resolveNoteLink: vi.fn(async () => null),
  toggleTaskItem: vi.fn(),
  beginNoteEdit: vi.fn(),
  endNoteEdit: vi.fn(async () => undefined),
  noteBodyState: vi.fn(),
  reportEditsFlushed: vi.fn(async () => undefined),
  reportNoteEdits: vi.fn(async () => undefined),
  reportFocusedEditor: vi.fn(async () => undefined),
  saveNoteBody: vi.fn(),
  suggestNoteLinks: vi.fn(async () => []),
  copyMediaAssetToClipboard: vi.fn(),
  prepareDeleteMediaAsset: vi.fn(async () => ({ media_ref: "photo.png", media_kind: "image", canvases: [], referenced_by: [] })),
  icloudDownloadProgress: vi.fn(async () => ({ status: "unknown", percent: null })),
  youtubePlayerUrl: vi.fn(),
  startSourceVideoDownload: vi.fn(async () => null),
  cancelSourceVideoDownload: vi.fn(async () => null),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
}));

const SLUG = "Elements/Open";
const RELATED = "Elements/Related";

beforeAll(async () => {
  installCodeMirrorLayoutStubs();
  // The editor's part of the bundle is loaded before an element opens, as the
  // element's window loads it (SPEC_ELEMENT_PEEK.md, О12): the editor then comes
  // when its session opens, not after the module's import, whose time
  // depends on how busy the machine is.
  await preloadNoteEditor();
});

/** The file of the open note: writes land in it, the element read after a
 *  write carries the related notes its links give. */
let disk = { body: "", hash: "hash-0" };

function elementOf(body: string, hash: string, related: string[] = []): IndexedElement {
  return indexedElement({ slug: SLUG, body, body_hash: hash, display_title: "Open", related_notes: related });
}

beforeEach(() => {
  vi.mocked(beginNoteEdit).mockImplementation(async () => elementOf(disk.body, disk.hash));
  vi.mocked(noteBodyState).mockImplementation(async () => ({ body: disk.body, body_hash: disk.hash }));
  let writes = 0;
  vi.mocked(saveNoteBody).mockImplementation(async (params: SaveNoteBodyParams) => {
    writes += 1;
    disk = { body: params.body, hash: `hash-${writes}` };
    return { element: elementOf(params.body, disk.hash, params.body.includes("[[Related]]") ? [RELATED] : []), split_changed: false, unchanged: false };
  });
  vi.mocked(getElement).mockImplementation(async (slug) => (slug === RELATED
    ? indexedElement({ slug: RELATED, display_title: "Related", body: "Body of the related note", preview_text: "Body of the related note", body_hash: "hash-r" })
    : null));
  vi.mocked(resolveNoteLink).mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

function renderOpenElement(body: string, extra: Partial<Parameters<typeof Detail>[0]> = {}, editing = true) {
  disk = { body, hash: "hash-0" };
  const onDragStart = vi.fn((_event: DragStartEvent) => undefined);
  const onOpenImagePreview = vi.fn();
  const onTextSelectionDrop = vi.fn();
  const result = render(
    <TooltipProvider>
      <DndContext onDragStart={onDragStart}>
        <NoteEditingSwitch.Provider value={editing}>
          <Detail
            element={elementOf(body, "hash-0")}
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
            onOpenImagePreview={onOpenImagePreview}
            onTextSelectionDrop={onTextSelectionDrop}
            onTextSelectionDelete={vi.fn()}
            {...extra}
          />
        </NoteEditingSwitch.Provider>
      </DndContext>
    </TooltipProvider>,
  );
  return { ...result, onDragStart, onOpenImagePreview, onTextSelectionDrop };
}

async function editorOf(container: HTMLElement): Promise<EditorView> {
  // The session opens on the backend's answer: the editor stands once those
  // promises have settled.
  await act(async () => {});
  const content = container.querySelector<HTMLElement>(".cm-content");
  const view = content ? EditorView.findFromDOM(content) : null;
  if (!view) throw new Error("no editor once the session opened");
  return view;
}

describe("Escape from the note's text (SPEC_EDITING.md, Л12, Л16)", () => {
  // jsdom has no `isContentEditable`; the browser's answer is whether the
  // node or an ancestor is editable, which Detail reads to leave a key to
  // the text.
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
      configurable: true,
      get(this: HTMLElement) {
        return this.closest("[contenteditable='true']") !== null;
      },
    });
  });
  afterAll(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "isContentEditable");
  });

  it("takes the focus to the element's root at the first Escape and closes the element at the second", async () => {
    const onClose = vi.fn();
    const { container } = renderOpenElement("# Open\n\nText.\n", { onClose });
    const view = await editorOf(container);
    act(() => view.focus());
    const root = must(container.querySelector<HTMLElement>("[data-detail-scroll]"), "the element's root");
    expect(view.contentDOM.isContentEditable).toBe(true);

    fireEvent.keyDown(view.contentDOM, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(root);

    fireEvent.keyDown(root, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith({ byKey: true });
  });
});

describe("the open element with the editor mounted (SPEC_EDITING.md, Л11)", () => {
  it("offers the selection's action bar without Delete Text, with the exact range of the body (Л11.2)", async () => {
    const body = "Alpha **beta** gamma\r\n\r\nSecond line.";
    const { container } = renderOpenElement(body);
    const view = await editorOf(container);
    const from = view.state.doc.toString().indexOf("**beta**");
    act(() => view.dispatch({ selection: { anchor: from, head: from + "**beta**".length }, userEvent: "select" }));
    const grip = await screen.findByRole("button", { name: "Drag selected text to a collection" });
    const bar = grip.closest<HTMLElement>("[data-text-selection-action-bar]");
    if (!bar) throw new Error("no action bar");
    expect(within(bar).getByRole("button", { name: "Create Element" })).toBeInTheDocument();
    expect(within(bar).queryByRole("button", { name: "Delete Text" })).toBeNull();
    fireEvent.pointerDown(grip, { button: 0 });
    const start = new TextEncoder().encode(body.slice(0, body.indexOf("**beta**"))).length;
    expect(getActiveMineTextSelectionDragPayload()).toEqual({
      type: "text_selection",
      sourceSlug: SLUG,
      selectedText: "**beta**",
      firstMarkdownBlockStart: start,
      firstMarkdownBlockEnd: start + "**beta**".length,
      sourceBodyHash: computeBodyHash(body),
      sourceRange: { start, end: start + "**beta**".length },
    });
    fireEvent.pointerUp(window);
    // An edit after the selection names the body as it is now.
    act(() => view.dispatch({ changes: { from: 0, insert: "¡" }, selection: { anchor: from + 1, head: from + 1 + 8 }, userEvent: "input.type" }));
    await waitFor(() => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Drag selected text to a collection" }), { button: 0 });
      expect(getActiveMineTextSelectionDragPayload()?.sourceBodyHash).toBe(computeBodyHash(`¡${body}`));
    });
    fireEvent.pointerUp(window);
    // Collapsing the selection takes the bar away.
    act(() => view.dispatch({ selection: { anchor: 0 }, userEvent: "select" }));
    await waitFor(() => expect(document.querySelector("[data-text-selection-action-bar]")).toBeNull());
  });

  it("keeps the body's picture with ⤢, its menus and its drag (Л11.3)", async () => {
    const { container, onOpenImagePreview, onDragStart } = renderOpenElement("Text.\n\n![[photo.png]]\n\nEnd.");
    await editorOf(container);
    const frame = await waitFor(() => {
      const found = container.querySelector<HTMLElement>("[data-editor-block='media'] [data-detail-media-action-frame]");
      if (!found) throw new Error("no picture yet");
      return found;
    });
    // ⤢ opens the viewer.
    fireEvent.click(within(frame).getByRole("button", { name: "Expand image" }));
    expect(onOpenImagePreview).toHaveBeenCalledWith(expect.objectContaining({ mediaRef: "photo.png" }));
    // The ellipsis and a right click open the media's menu.
    expect(frame.querySelector("[data-detail-media-more-button]")).not.toBeNull();
    const image = must(frame.querySelector("img"), "image");
    fireEvent.contextMenu(image, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("Create Element")).toBeInTheDocument();
    expect(within(menu).getByText("Rename Media...")).toBeInTheDocument();
    expect(within(menu).getByText("Delete Media")).toBeInTheDocument();
    fireEvent.click(within(menu).getByText("Delete Media"));
    expect(await screen.findByRole("alertdialog", { name: "Delete media file?" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    // The picture drags onto a collection as when reading (SPEC_INLINE_MEDIA_EXTRACTION.md).
    expect(frame).toHaveAttribute("data-detail-inline-media-drag", "true");
    fireEvent.pointerDown(frame, { button: 0, isPrimary: true, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { button: 0, isPrimary: true, clientX: 40, clientY: 10 });
    await waitFor(() => expect(onDragStart).toHaveBeenCalled());
    const started = onDragStart.mock.calls[0]?.[0];
    expect(started?.active.data.current).toEqual(expect.objectContaining({ type: "media_asset" }));
    fireEvent.pointerUp(document, { button: 0, isPrimary: true });
  });

  it("removes the chosen one of two pictures of the same file, counted from the document when asked (Л11.3, Л14)", async () => {
    const onRemoveMediaAssetFromElement = vi.fn(async () => undefined);
    const { container } = renderOpenElement("![[photo.png]]\n\nMiddle.\n\n![[photo.png]]", { onRemoveMediaAssetFromElement });
    const view = await editorOf(container);
    // Text typed before the pictures after they were drawn: the count is
    // taken when Remove asks, from the document as it is then.
    act(() => view.dispatch({ changes: { from: 0, insert: "![[other.png]] " }, userEvent: "input.type" }));
    const triggers = await waitFor(() => {
      const found = [...container.querySelectorAll<HTMLElement>("[data-editor-block='media'] [data-detail-media-more-button]")];
      if (found.length < 1) throw new Error("no pictures yet");
      return found;
    });
    const last = must(triggers.at(-1), "the last picture's menu");
    fireEvent.pointerDown(last, { button: 0, ctrlKey: false });
    fireEvent.click(last);
    fireEvent.click(within(await screen.findByRole("menu")).getByText("Remove from Element"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove from Element" }));
    await waitFor(() => expect(onRemoveMediaAssetFromElement).toHaveBeenCalledWith(expect.objectContaining({ media_ref: "photo.png", occurrence_index: 2 })));
  });

  it("brings a link written in the text to the panel after the write, its preview on hover (Л11.6)", async () => {
    const { container } = renderOpenElement("Start.");
    const view = await editorOf(container);
    expect(screen.queryByText("Related notes")).toBeNull();
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: " [[Related]]" }, userEvent: "input.type" }));
    // The row: the note's name and the start of its text.
    const row = await screen.findByRole("button", { name: /^Related/ });
    expect(screen.getByText("Related notes")).toBeInTheDocument();
    // The pointer's own movement, then its rest: the window's shared rule
    // (SPEC_ELEMENT_STATES.md, С7.11), on the real clock its engine reads.
    fireEvent.pointerMove(row, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(row, { clientX: 101, clientY: 100 });
    await waitFor(() => {
      expect(document.querySelector("[data-related-note-hover-preview]")).not.toBeNull();
    }, { timeout: 2000 });
  });

  it("scrolls to the editor block its link names (Л11.8)", async () => {
    const body = `${Array.from({ length: 40 }, (_, index) => `Line ${index}.`).join("\n\n")}\n\nThe place. ^here\n\nAfter.`;
    const scrolled = vi.spyOn(EditorView, "scrollIntoView");
    const { container } = renderOpenElement(body, { scrollAnchor: "^here" });
    const view = await editorOf(container);
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith(view.state.doc.toString().indexOf("The place."), { y: "center" }));
    scrolled.mockRestore();
  });

  it("stands in the column the article stands in (Р1 to Р4, Л11.7)", async () => {
    const reading = renderOpenElement("Text.", {}, false);
    const article = must(reading.container.querySelector("[data-article-body]"), "article");
    const readingChain = classChain(article.parentElement);
    reading.unmount();
    const editing = renderOpenElement("Text.");
    await editorOf(editing.container);
    const editor = must(editing.container.querySelector("[data-note-editor]"), "editor");
    expect(classChain(editor.parentElement)).toEqual(readingChain);
  });
});

function must<T extends Element>(node: T | null | undefined, what: string): T {
  if (!node) throw new Error(`no ${what}`);
  return node;
}

/** The classes of a node and of every node above it. */
function classChain(start: Element | null): string[] {
  const chain: string[] = [];
  for (let node = start; node; node = node.parentElement) chain.push(node.className);
  return chain;
}
