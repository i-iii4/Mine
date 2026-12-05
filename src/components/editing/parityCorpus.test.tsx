import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DndContext } from "@dnd-kit/core";
import { EditorView } from "@codemirror/view";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Detail, preloadNoteEditor } from "@/components/Detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { beginNoteEdit, getElement, noteBodyState, resolveNoteLink, saveNoteBody, toggleTaskItem } from "@/lib/commands";
import { revealField } from "@/lib/editing/reveal";
import { observeNoteIntents, type NoteInteractionIntent, type NoteSurface } from "@/lib/reading/intents";
import { indexedElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import { READING_FIXTURE_BODY } from "@/test/editingFixture";
import type { IndexedElement, SaveNoteBodyParams } from "@/types";
import { NoteEditingSwitch } from "./noteEditingSwitch";

// The parity corpus (SPEC_EDITING.md, Л11.1; Local MD, SPEC_SURFACE_PARITY):
// the same note in the open element's reading mode and in its editor, the same
// real pointer and key events on each kind of node, and the intent each
// surface decided for them, heard as the shared decision makes it. Where the
// two differ, the difference is named below with its rule.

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
  resolveNoteLink: vi.fn(),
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
  prepareDeleteMediaAsset: vi.fn(),
  icloudDownloadProgress: vi.fn(async () => ({ status: "unknown", percent: null })),
  youtubePlayerUrl: vi.fn(),
  startSourceVideoDownload: vi.fn(async () => null),
  cancelSourceVideoDownload: vi.fn(async () => null),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
}));

const SLUG = "Elements/Проверка просмотрщика";
const EMBED_SLUG = "Elements/Пример заметки";

/** A part of the fixture, as it stands in it: the corpus is the fixture's,
 *  cut to what jsdom's editor draws at once (it lays nothing out). */
function piece(text: string): string {
  if (!READING_FIXTURE_BODY.includes(text)) throw new Error(`the fixture lost “${text.slice(0, 40)}”`);
  return text;
}

const FIRST_PARAGRAPH = READING_FIXTURE_BODY.split("\n").find((line) => line.startsWith("Короткий абзац")) ?? "";
/** A picture of the body: the fixture has none, its form is Р5's. */
const PICTURE = "![[Образец.png]]";

/** The corpus in two notes: jsdom's editor draws only the first screen it
 *  estimates, so each note is short enough to be drawn whole. */
const CORPUS_PARTS = [
  [
    piece(FIRST_PARAGRAPH),
    piece("- [ ] Невыполненная задача\n- [x] Выполненная задача"),
    piece("> [!note] Заметка\n> Выноска Obsidian типа note."),
    piece("```\nplain text code block\n    with indentation\n```"),
    piece("```mermaid\nflowchart LR\n  A[[Подпрограмма]] --> B\n```"),
    piece("[^1]: Текст сноски с [ссылкой](https://example.com)."),
  ].join("\n\n"),
  [
    piece("$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$"),
    piece("<details>\n<summary>Раскрывающийся блок HTML</summary>\n\nСкрытое содержимое с **разметкой**.\n\n</details>"),
    piece("| Ключ | Значение |\n|---|---|\n| a | 1 |\n| b | 2 |"),
    piece("![[Пример заметки]]"),
    PICTURE,
    "Последний абзац.",
  ].join("\n\n"),
];
const [FIRST_PART = "", SECOND_PART = ""] = CORPUS_PARTS;

const EMBEDDED: IndexedElement = indexedElement({
  slug: EMBED_SLUG,
  display_title: "Пример заметки",
  body: "Текст примера заметки.",
  preview_text: "Текст примера заметки.",
  body_hash: "hash-embed",
});

beforeAll(async () => {
  installCodeMirrorLayoutStubs();
  // The editor's part of the bundle is loaded before an element opens, as the
  // element's window loads it (SPEC_ELEMENT_PEEK.md, О12): the editor then comes
  // when its session opens, not after the module's import, whose time
  // depends on how busy the machine is.
  await preloadNoteEditor();
});

beforeEach(() => {
  vi.mocked(resolveNoteLink).mockImplementation(async (_source, target) => (target.split("#")[0] === "Пример заметки" ? EMBED_SLUG : null));
  vi.mocked(getElement).mockImplementation(async (slug) => (slug === EMBED_SLUG ? EMBEDDED : null));
  vi.mocked(toggleTaskItem).mockImplementation(async () => indexedElement({ slug: SLUG, body: FIRST_PART, body_hash: "hash-0" }));
  // The file holds the body the session opened on, then each write's;
  // `note_body_state` reads it, as the backend reads the file.
  let file = { body: openedBody, body_hash: "hash-0" };
  vi.mocked(beginNoteEdit).mockImplementation(async () => {
    file = { body: openedBody, body_hash: "hash-0" };
    return indexedElement({ slug: SLUG, ...file });
  });
  vi.mocked(saveNoteBody).mockImplementation(async (params: SaveNoteBodyParams) => {
    file = { body: params.body, body_hash: "hash-1" };
    return { element: indexedElement({ slug: SLUG, ...file }), split_changed: false, unchanged: false };
  });
  vi.mocked(noteBodyState).mockImplementation(async () => file);
  vi.mocked(openUrl).mockClear();
});

let stopObserving: (() => void) | null = null;
afterEach(() => {
  stopObserving?.();
  stopObserving = null;
});

interface Surface {
  container: HTMLElement;
  onOpenRelatedNote: ReturnType<typeof vi.fn>;
  onOpenImagePreview: ReturnType<typeof vi.fn>;
  /** The intents decided for the events of the last `act`, in order. */
  decided: Array<{ surface: NoteSurface; intent: NoteInteractionIntent }>;
  view: EditorView | null;
}

/** The body the editor's session opens with: the note last opened. */
let openedBody = FIRST_PART;

async function open(surface: NoteSurface, body: string): Promise<Surface> {
  openedBody = body;
  const decided: Surface["decided"] = [];
  stopObserving = observeNoteIntents((interaction, intent) => decided.push({ surface: interaction.surface, intent }));
  const onOpenRelatedNote = vi.fn();
  const onOpenImagePreview = vi.fn();
  const element = indexedElement({ slug: SLUG, body, body_hash: "hash-0", display_title: "Проверка просмотрщика" });
  const { container } = render(
    <TooltipProvider>
      <DndContext>
        <NoteEditingSwitch.Provider value={surface === "editing"}>
          <Detail
            element={element}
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
            onOpenRelatedNote={onOpenRelatedNote}
            onOpenImagePreview={onOpenImagePreview}
          />
        </NoteEditingSwitch.Provider>
      </DndContext>
    </TooltipProvider>,
  );
  let view: EditorView | null = null;
  if (surface === "editing") {
    // The session opens on the backend's answer: the editor stands once
    // those promises have settled.
    await act(async () => {});
    const content = container.querySelector<HTMLElement>(".cm-content");
    view = content ? EditorView.findFromDOM(content) : null;
    if (!view) throw new Error("no editor once the session opened");
  }
  // The embeds have answered and drawn their elements.
  if (body.includes("![[Пример заметки]]")) {
    await waitFor(() => expect(container.querySelector("[data-note-embed-open]")).not.toBeNull());
  }
  return { container, onOpenRelatedNote, onOpenImagePreview, decided, view };
}

/** A press and a click of the pointer, as a person makes them. */
async function click(node: Element, modifiers: { metaKey?: boolean } = {}) {
  const init = { bubbles: true, cancelable: true, button: 0, ...modifiers };
  await act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "mouse" }));
    node.dispatchEvent(new MouseEvent("mousedown", init));
    node.dispatchEvent(new PointerEvent("pointerup", { ...init, pointerType: "mouse" }));
    node.dispatchEvent(new MouseEvent("mouseup", init));
    // A link the browser would follow stays on this page.
    const stay = (event: Event) => event.preventDefault();
    window.addEventListener("click", stay, { once: true });
    node.dispatchEvent(new MouseEvent("click", init));
    window.removeEventListener("click", stay);
  });
}

async function press(node: Element, key: string) {
  await act(async () => {
    node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    node.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
  });
}

/** The first intent the surface itself decided for the last events. */
function firstDecided(on: Surface, surface: NoteSurface): NoteInteractionIntent["kind"] | "none" {
  return on.decided.find((entry) => entry.surface === surface)?.intent.kind ?? "none";
}

function must<T extends Element>(node: T | null | undefined, what: string): T {
  if (!node) throw new Error(`no ${what}`);
  return node;
}

/** Where each kind of node stands on each surface: in the editor, the
 *  drawn text outside widgets, or the widget of the editor block. */
const FIND: Record<string, Record<NoteSurface, (root: HTMLElement) => Element | null>> = {
  "note link": {
    reading: (root) => [...root.querySelectorAll("[data-article-body] a")].find((a) => a.textContent === "Пример заметки") ?? null,
    editing: (root) => [...root.querySelectorAll(".cm-content a")].find((a) => a.textContent === "Пример заметки" && !a.closest(".cm-md-editor-block")) ?? null,
  },
  "external link": {
    reading: (root) => [...root.querySelectorAll("[data-article-body] a")].find((a) => a.textContent === "внешней ссылкой") ?? null,
    editing: (root) => [...root.querySelectorAll(".cm-content a")].find((a) => a.textContent === "внешней ссылкой") ?? null,
  },
  footnote: {
    reading: (root) => root.querySelector("[data-article-body] sup a"),
    editing: (root) => root.querySelector(".cm-md-footnote a"),
  },
  task: {
    reading: (root) => root.querySelector("[data-article-body] [data-task-checkbox]"),
    editing: (root) => root.querySelector(".cm-md-inline-task [data-task-checkbox]"),
  },
  embed: {
    reading: (root) => root.querySelector("[data-article-body] [data-note-embed-open]"),
    editing: (root) => root.querySelector("[data-editor-block] [data-note-embed-open]"),
  },
  picture: {
    reading: (root) => root.querySelector("[data-article-body] [data-detail-media-action-frame] img"),
    editing: (root) => root.querySelector("[data-editor-block] [data-detail-media-action-frame] img"),
  },
  code: {
    reading: (root) => root.querySelector("[data-article-body] [data-code-block]"),
    editing: (root) => root.querySelector("[data-editor-block='code'] [data-code-block]"),
  },
  mermaid: {
    reading: (root) => root.querySelector("[data-article-body] [data-mermaid]"),
    editing: (root) => root.querySelector("[data-editor-block='mermaid'] [data-mermaid]"),
  },
  formula: {
    reading: (root) => root.querySelector("[data-article-body] [data-math-display], [data-article-body] [data-math-source]"),
    editing: (root) => root.querySelector("[data-editor-block='math'] .mine-article"),
  },
  callout: {
    reading: (root) => root.querySelector("[data-article-body] [data-callout]"),
    editing: (root) => root.querySelector("[data-editor-block='callout'] [data-callout]"),
  },
  html: {
    reading: (root) => root.querySelector("[data-article-body] [data-html-details] p"),
    editing: (root) => root.querySelector("[data-editor-block='html'] [data-html-details]"),
  },
  table: {
    reading: (root) => root.querySelector("[data-article-body] td"),
    editing: (root) => root.querySelector("[data-editor-block='table'] td"),
  },
  text: {
    reading: (root) => [...root.querySelectorAll("[data-article-body] p")].find((p) => p.textContent === "Последний абзац.") ?? null,
    editing: (root) => [...root.querySelectorAll(".cm-line")].find((line) => line.textContent === "Последний абзац.") ?? null,
  },
};

type Expected = NoteInteractionIntent["kind"] | "none";

/** The corpus: a node, an event, and what each surface decides. Rows
 *  whose two columns differ are the named differences of the rules. */
const CORPUS_ROWS: Array<{ part: keyof typeof FIND; event: "click" | "command-click"; reading: Expected; editing: Expected; rule?: string }> = [
  { part: "note link", event: "click", reading: "OpenNote", editing: "OpenNote" },
  { part: "note link", event: "command-click", reading: "OpenNote", editing: "OpenNote" },
  { part: "external link", event: "click", reading: "OpenExternal", editing: "OpenExternal" },
  { part: "footnote", event: "click", reading: "JumpToAnchor", editing: "JumpToAnchor" },
  { part: "task", event: "click", reading: "ToggleTask", editing: "ToggleTask" },
  { part: "embed", event: "command-click", reading: "OpenEmbed", editing: "OpenEmbed" },
  { part: "picture", event: "command-click", reading: "OpenImagePreview", editing: "OpenImagePreview" },
  // A click opens a picture and an embed in the editor too; their source is
  // the caret's (Л5.3, the user's decision of 27.10.2026).
  { part: "embed", event: "click", reading: "OpenEmbed", editing: "OpenEmbed" },
  { part: "picture", event: "click", reading: "OpenImagePreview", editing: "OpenImagePreview" },
  // Л5.3, Л11.1: code, a diagram, a formula, a callout and HTML show their
  // source at a click, which only the editor has.
  { part: "code", event: "click", reading: "none", editing: "RevealEditorBlock", rule: "RevealEditorBlock" },
  { part: "mermaid", event: "click", reading: "none", editing: "RevealEditorBlock", rule: "RevealEditorBlock" },
  { part: "formula", event: "click", reading: "none", editing: "RevealEditorBlock", rule: "RevealEditorBlock" },
  { part: "callout", event: "click", reading: "none", editing: "RevealEditorBlock", rule: "RevealEditorBlock" },
  { part: "html", event: "click", reading: "none", editing: "RevealEditorBlock", rule: "RevealEditorBlock" },
  // Л9.2: a table opens a cell, which only the editor has.
  { part: "table", event: "click", reading: "none", editing: "EnterTableCell", rule: "EnterTableCell" },
  // Text takes the caret in the editor: CodeMirror places it, nothing is
  // decided (PlaceCaret); the reading mode does nothing.
  { part: "text", event: "click", reading: "none", editing: "none", rule: "PlaceCaret" },
];

describe("the parity corpus of the open element (SPEC_EDITING.md, Л11.1)", () => {
  it("decides the same intent on both surfaces for the same events, the named rules apart", async () => {
    const results: Record<NoteSurface, Map<number, string>> = { reading: new Map(), editing: new Map() };
    for (const surface of ["reading", "editing"] as const) {
      for (const body of CORPUS_PARTS) {
        const on = await open(surface, body);
        for (const [index, row] of CORPUS_ROWS.entries()) {
          const target = FIND[row.part]?.[surface](on.container);
          if (!target || results[surface].has(index)) continue;
          on.decided.length = 0;
          await click(target, { metaKey: row.event === "command-click" });
          results[surface].set(index, `${row.part} ${row.event}: ${firstDecided(on, surface)}`);
          // Each row starts from an element that shows its text, nothing chosen.
          if (on.view) {
            const view = on.view;
            act(() => view.dispatch({ selection: { anchor: 0 } }));
            await press(view.contentDOM, "Escape");
          }
        }
        stopObserving?.();
        stopObserving = null;
        cleanup();
      }
    }
    const inOrder = (found: Map<number, string>) => CORPUS_ROWS.map((_row, index) => found.get(index) ?? "not found");
    expect(inOrder(results.reading)).toEqual(CORPUS_ROWS.map((row) => `${row.part} ${row.event}: ${row.reading}`));
    expect(inOrder(results.editing)).toEqual(CORPUS_ROWS.map((row) => `${row.part} ${row.event}: ${row.editing}`));
    // Every difference is named by its rule.
    for (const row of CORPUS_ROWS) {
      if (row.reading !== row.editing) expect(row.rule).toBeDefined();
    }
  });

  it("carries the shared intents out on both surfaces", async () => {
    const reading = await open("reading", SECOND_PART);
    await click(must(FIND.picture?.reading(reading.container), "picture"));
    expect(reading.onOpenImagePreview).toHaveBeenCalledTimes(1);
    await click(must(FIND.embed?.reading(reading.container), "embed"));
    expect(reading.onOpenRelatedNote).toHaveBeenCalledWith(EMBED_SLUG, "here");
    stopObserving?.();
    cleanup();
    const readingFirst = await open("reading", FIRST_PART);
    await click(must(FIND["note link"]?.reading(readingFirst.container), "note link"));
    await waitFor(() => expect(readingFirst.onOpenRelatedNote).toHaveBeenCalledWith(EMBED_SLUG, "here"));
    await click(must(FIND.task?.reading(readingFirst.container), "task"));
    await waitFor(() => expect(toggleTaskItem).toHaveBeenCalled());
    stopObserving?.();
    cleanup();

    const editing = await open("editing", FIRST_PART);
    const view = editing.view;
    if (!view) throw new Error("no editor");
    await click(must(FIND["note link"]?.editing(editing.container), "note link"));
    await waitFor(() => expect(editing.onOpenRelatedNote).toHaveBeenCalledWith(EMBED_SLUG, "here"));
    await click(must(FIND["external link"]?.editing(editing.container), "external link"));
    expect(openUrl).toHaveBeenCalledWith("https://example.com");
    // A task's box changes its one sign in the document, as an edit.
    const before = view.state.doc.toString();
    await click(must(FIND.task?.editing(editing.container), "task"));
    expect(view.state.doc.toString()).toBe(before.replace("- [ ] Невыполненная", "- [x] Невыполненная"));
    await waitFor(() => expect(saveNoteBody).toHaveBeenCalled());
    // A click on code shows its source.
    await click(must(FIND.code?.editing(editing.container), "code"));
    expect(view.state.field(revealField).editorBlocks.length).toBe(1);
    stopObserving?.();
    cleanup();

    const editingSecond = await open("editing", SECOND_PART);
    const secondView = editingSecond.view;
    if (!secondView) throw new Error("no editor");
    const caret = secondView.state.selection.main.head;
    // A click opens the picture and the embed and leaves the caret, so no
    // source shows behind the preview (Л5.3).
    await click(must(FIND.picture?.editing(editingSecond.container), "picture"));
    expect(editingSecond.onOpenImagePreview).toHaveBeenCalledTimes(1);
    expect(secondView.state.selection.main.head).toBe(caret);
    expect(secondView.state.field(revealField).pictures).toEqual([]);
    await click(must(FIND.embed?.editing(editingSecond.container), "embed"));
    expect(editingSecond.onOpenRelatedNote).toHaveBeenLastCalledWith(EMBED_SLUG, "here");
    await click(must(FIND.picture?.editing(editingSecond.container), "picture"), { metaKey: true });
    expect(editingSecond.onOpenImagePreview).toHaveBeenCalledTimes(2);
    await click(must(FIND.embed?.editing(editingSecond.container), "embed"), { metaKey: true });
    expect(editingSecond.onOpenRelatedNote).toHaveBeenCalledTimes(2);
  });
});
