import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";
import { EditorView, keymap, type KeyBinding } from "@codemirror/view";
import { bindingId, bindingLabel, type CommandBinding } from "@/lib/commandBinding";
import { commandBindings, commandsForContext } from "@/lib/commandRegistry";
import { cellKeymap } from "@/lib/editing/tableEditor";
import {
  beginNoteEdit,
  endNoteEdit,
  noteBodyState,
  noteDownloadProgress,
  reportEditsFlushed,
  reportFocusedEditor,
  reportNoteEdits,
  saveNoteBody,
} from "@/lib/commands";
import {
  clearActionFailures,
  NOTE_EDIT_FAILED_TITLE,
  NOTE_NOT_SAVED_TITLE,
  NOTE_SAVE_FAILED_TITLE,
  useActionFailures,
} from "@/lib/actionFailures";
import { NoteEmbedLookups } from "@/components/reading/NoteEmbed";
import { taskReadOnlyLine } from "@/components/reading/TaskCheckbox";
import { CLOUD_BADGE_DELAY_MS, CLOUD_DOWNLOADING_LABEL } from "@/lib/cloudContent";
import { NOTE_DOWNLOAD_POLL_MS } from "@/lib/noteDownloads";
import { indexedElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import type { IndexedElement, NoteBodyState, NoteSaveError, SavedNoteBody, SaveNoteBodyParams } from "@/types";
import { NoteEditor } from "./NoteEditor";
import {
  NOTE_CHANGED_ON_DISK,
  NOTE_TEXT_KEPT,
  NOTE_WOULD_BE_COLLECTION,
  noteEditableOnArrivalLine,
  noteEditErrorLine,
  noteSaveDisposition,
  noteSaveErrorLine,
  noteSaveInCloudLine,
} from "./noteEditMessages";

vi.mock("@/lib/commands", () => ({
  beginNoteEdit: vi.fn(),
  endNoteEdit: vi.fn(async () => undefined),
  noteBodyState: vi.fn(),
  noteDownloadProgress: vi.fn(),
  reportEditsFlushed: vi.fn(async () => undefined),
  reportNoteEdits: vi.fn(async () => undefined),
  reportFocusedEditor: vi.fn(async () => undefined),
  saveNoteBody: vi.fn(),
  getElement: vi.fn(async () => null),
  resolveNoteLink: vi.fn(async () => null),
  toggleTaskItem: vi.fn(),
}));

vi.mock("@/lib/reading/mermaid", () => ({
  readMermaidLayout: vi.fn(() => ({ fontFamily: "system-ui", fontFamilyMono: "ui-monospace", width: 680 })),
  renderMermaid: vi.fn(() => new Promise(() => undefined)),
}));

const SLUG = "Elements/Note";

beforeAll(() => {
  installCodeMirrorLayoutStubs();
});

function TestImage({ src, alt }: ComponentProps<"img"> & ExtraProps) {
  return <img data-test-image="" src={src} alt={alt} />;
}

function element(body: string, hash: string): IndexedElement {
  return indexedElement({ slug: SLUG, body, body_hash: hash });
}

/** What the note's file holds: the body the session opened on, then each
 *  write's. `note_body_state` reads it, as the backend reads the file. */
let file: NoteBodyState = { body: "", body_hash: "hash-0" };

/** The session opens on `element`, which the file holds. */
function opensOn(element: IndexedElement) {
  file = { body: element.body, body_hash: element.body_hash ?? "" };
  return element;
}

/** A save that answers when the test says. */
function pendingSaves() {
  const calls: Array<{ params: SaveNoteBodyParams; resolve(saved: SavedNoteBody): void; reject(error: NoteSaveError): void }> = [];
  vi.mocked(saveNoteBody).mockImplementation((params) => new Promise<SavedNoteBody>((resolve, reject) => {
    calls.push({ params, resolve, reject });
  }));
  let hashes = 0;
  return {
    calls,
    async answer(index = 0) {
      const call = calls.splice(index, 1)[0];
      if (!call) throw new Error("no save under way");
      hashes += 1;
      file = { body: call.params.body, body_hash: `hash-${hashes}` };
      await act(async () => {
        call.resolve({ element: element(call.params.body, `hash-${hashes}`), split_changed: false, unchanged: false });
      });
    },
    async refuse(error: NoteSaveError) {
      const call = calls.shift();
      if (!call) throw new Error("no save under way");
      await act(async () => {
        call.reject(error);
      });
    },
  };
}

let failures: ReturnType<typeof useActionFailures> = [];
function FailureProbe() {
  failures = useActionFailures();
  return null;
}

/** The editor over a note `begin_note_edit` answers as the test set it;
 *  the tab's notices are read beside it, so they outlive it. */
function renderRefused() {
  render(<FailureProbe />);
  return render(
    <>
      <NoteEditor
        slug={SLUG}
        body="text"
        bodyHash="hash-0"
        fileName="Note.md"
        vaultPath="/vault"
        thumbsRootPath="/thumbs"
        noteEmbeds={new NoteEmbedLookups(SLUG)}
        image={TestImage}
        onOpenNote={vi.fn()}
        onSaved={vi.fn()}
        omittedEmbed={null}
        fallback={<p data-testid="reading">reading</p>}
      />
    </>,
  );
}

function renderEditor(body = "# Title\n\nFirst paragraph.\n", onSaved = vi.fn()) {
  vi.mocked(beginNoteEdit).mockResolvedValue(opensOn(element(body, "hash-0")));
  const result = render(
    <>
      <FailureProbe />
      <NoteEditor
        slug={SLUG}
        body={body}
        bodyHash="hash-0"
        fileName="Note.md"
        vaultPath="/vault"
        thumbsRootPath="/thumbs"
        noteEmbeds={new NoteEmbedLookups(SLUG)}
        image={TestImage}
        onOpenNote={vi.fn()}
        onSaved={onSaved}
        omittedEmbed={null}
        fallback={<p data-testid="reading">reading</p>}
      />
    </>,
  );
  return { ...result, onSaved };
}

async function editorView(): Promise<EditorView> {
  const content = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(".cm-content");
    if (!found) throw new Error("no editor yet");
    return found;
  });
  const view = EditorView.findFromDOM(content);
  if (!view) throw new Error("no view");
  return view;
}

function type(view: EditorView, at: number, text: string) {
  act(() => {
    view.dispatch({ changes: { from: at, insert: text }, userEvent: "input.type" });
  });
}

/** Where the editor's own listeners hear a backend event (the test setup
 *  bridges page events to window events). */
function emitPage(event: string, payload: unknown) {
  act(() => {
    window.dispatchEvent(new CustomEvent(event, { detail: { event, payload } }));
  });
}

beforeEach(() => {
  vi.mocked(saveNoteBody).mockReset();
  vi.mocked(beginNoteEdit).mockReset();
  vi.mocked(noteBodyState).mockReset();
  vi.mocked(noteBodyState).mockImplementation(async () => file);
  vi.mocked(reportNoteEdits).mockClear();
  vi.mocked(endNoteEdit).mockClear();
  vi.mocked(reportEditsFlushed).mockClear();
  clearActionFailures();
});

describe("NoteEditor (SPEC_EDITING.md, Л2.8, Л3)", () => {
  it("opens the session first and shows the reading article until it opens", async () => {
    let open: (element: IndexedElement) => void = () => undefined;
    vi.mocked(beginNoteEdit).mockImplementation(() => new Promise((resolve) => { open = resolve; }));
    render(
      <NoteEditor
        slug={SLUG}
        body="text"
        bodyHash="hash-0"
        fileName="Note.md"
        vaultPath="/vault"
        thumbsRootPath="/thumbs"
        noteEmbeds={new NoteEmbedLookups(SLUG)}
        image={TestImage}
        onOpenNote={vi.fn()}
        onSaved={vi.fn()}
        omittedEmbed={null}
        fallback={<p data-testid="reading">reading</p>}
      />,
    );
    expect(beginNoteEdit).toHaveBeenCalledWith(SLUG);
    expect(screen.getByTestId("reading")).toBeInTheDocument();
    await act(async () => open(opensOn(element("Text from disk", "hash-disk"))));
    const view = await editorView();
    expect(view.state.doc.toString()).toBe("Text from disk");
    expect(screen.queryByTestId("reading")).toBeNull();
    expect(view.contentDOM).toHaveAttribute("aria-label", "Text of Note.md");
  });

  it("stays in the reading article and says why when the note cannot be edited (Л2.8)", async () => {
    vi.mocked(beginNoteEdit).mockRejectedValue({ kind: "read_only", file_name: "Note.md" });
    await act(async () => {
      renderRefused();
    });
    await waitFor(() => expect(failures).toEqual([{ kind: "note-edit", title: NOTE_EDIT_FAILED_TITLE, messages: [taskReadOnlyLine("Note.md")] }]));
    expect(screen.getByTestId("reading")).toBeInTheDocument();
    expect(document.querySelector(".cm-content")).toBeNull();
  });

  describe("a note whose contents are in iCloud (Л2.8, Х30)", () => {
    const IN_CLOUD = { kind: "in_cloud", file_name: "Note.md" } as const;
    const downloading = (percent: number | null) => ({
      kind: "note-edit",
      title: CLOUD_DOWNLOADING_LABEL,
      messages: [noteEditableOnArrivalLine("Note.md")],
      download: { percent },
    });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      vi.mocked(noteDownloadProgress).mockReset();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function pass(ms: number) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    it("stays in the reading article, says it is downloading with the system's percent, and opens the editor once the note has arrived", async () => {
      vi.mocked(beginNoteEdit)
        .mockRejectedValueOnce(IN_CLOUD)
        .mockResolvedValueOnce(opensOn(element("Text from iCloud", "hash-cloud")));
      const answers = [{ in_icloud: true, percent: null }, { in_icloud: true, percent: 40.4 }, { in_icloud: false, percent: null }];
      vi.mocked(noteDownloadProgress).mockImplementation(async () => answers.shift() ?? { in_icloud: false, percent: null });
      await act(async () => {
        renderRefused();
      });
      expect(screen.getByTestId("reading")).toBeInTheDocument();
      // Quiet first: a note that arrives at once says nothing (Х9).
      await pass(CLOUD_BADGE_DELAY_MS - 1);
      expect(failures).toEqual([]);
      await pass(1);
      expect(failures).toEqual([downloading(null)]);
      // The number only once the system publishes one (Х4).
      await pass(NOTE_DOWNLOAD_POLL_MS);
      expect(failures).toEqual([downloading(40)]);
      await pass(NOTE_DOWNLOAD_POLL_MS);
      expect(beginNoteEdit).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
      const view = await editorView();
      expect(view.state.doc.toString()).toBe("Text from iCloud");
      expect(screen.queryByTestId("reading")).toBeNull();
      expect(failures).toEqual([]);
      expect(noteDownloadProgress).toHaveBeenCalledWith(SLUG);
    });

    it("says nothing about a note that arrives before the notice is due", async () => {
      vi.mocked(beginNoteEdit)
        .mockRejectedValueOnce(IN_CLOUD)
        .mockResolvedValueOnce(opensOn(element("Text", "hash-1")));
      vi.mocked(noteDownloadProgress).mockResolvedValue({ in_icloud: false, percent: null });
      await act(async () => {
        renderRefused();
      });
      await pass(NOTE_DOWNLOAD_POLL_MS);
      expect(beginNoteEdit).toHaveBeenCalledTimes(2);
      await pass(CLOUD_BADGE_DELAY_MS);
      expect(failures).toEqual([]);
    });

    it("turns nothing on and takes the notice away when the element is closed meanwhile", async () => {
      vi.mocked(beginNoteEdit).mockRejectedValue(IN_CLOUD);
      vi.mocked(noteDownloadProgress).mockResolvedValue({ in_icloud: true, percent: 10 });
      let closed: () => void = () => undefined;
      await act(async () => {
        closed = renderRefused().unmount;
      });
      await pass(CLOUD_BADGE_DELAY_MS);
      expect(failures).toEqual([downloading(10)]);
      act(() => closed());
      expect(failures).toEqual([]);
      vi.mocked(noteDownloadProgress).mockResolvedValue({ in_icloud: false, percent: null });
      await pass(NOTE_DOWNLOAD_POLL_MS * 3);
      expect(beginNoteEdit).toHaveBeenCalledTimes(1);
      expect(failures).toEqual([]);
    });

    it("keeps the notice when the note went back to iCloud before the editor could open it", async () => {
      vi.mocked(beginNoteEdit).mockRejectedValue(IN_CLOUD);
      const answers = [{ in_icloud: true, percent: null }, { in_icloud: false, percent: null }];
      vi.mocked(noteDownloadProgress).mockImplementation(async () => answers.shift() ?? { in_icloud: true, percent: null });
      await act(async () => {
        renderRefused();
      });
      await pass(CLOUD_BADGE_DELAY_MS);
      expect(failures).toEqual([downloading(null)]);
      await pass(NOTE_DOWNLOAD_POLL_MS);
      expect(beginNoteEdit).toHaveBeenCalledTimes(2);
      expect(failures).toEqual([downloading(null)]);
      expect(screen.getByTestId("reading")).toBeInTheDocument();
    });

    it("says why when the note that arrived cannot be edited after all", async () => {
      vi.mocked(beginNoteEdit)
        .mockRejectedValueOnce(IN_CLOUD)
        .mockRejectedValueOnce({ kind: "read_only", file_name: "Note.md" });
      vi.mocked(noteDownloadProgress).mockResolvedValueOnce({ in_icloud: true, percent: null }).mockResolvedValue({ in_icloud: false, percent: null });
      await act(async () => {
        renderRefused();
      });
      await pass(CLOUD_BADGE_DELAY_MS);
      expect(failures).toEqual([downloading(null)]);
      await pass(NOTE_DOWNLOAD_POLL_MS);
      expect(failures).toEqual([{ kind: "note-edit", title: NOTE_EDIT_FAILED_TITLE, messages: [taskReadOnlyLine("Note.md")] }]);
    });
  });

  it("writes an edit at once with its base and the whole body (Л3.1, Л3.3)", async () => {
    const saves = pendingSaves();
    const { onSaved } = renderEditor("# Title\r\n\r\nBody\r\n");
    const view = await editorView();
    type(view, view.state.doc.length, "More");
    expect(saves.calls.map((call) => call.params)).toEqual([
      { source_slug: SLUG, base_body_hash: "hash-0", body: "# Title\r\n\r\nBody\r\nMore" },
    ]);
    expect(reportNoteEdits).toHaveBeenLastCalledWith(SLUG, true);
    await saves.answer();
    expect(onSaved).toHaveBeenLastCalledWith(expect.objectContaining({ body_hash: "hash-1" }));
    expect(reportNoteEdits).toHaveBeenLastCalledWith(SLUG, false);
  });

  it("gathers the edits made during a write into one next write with the new base", async () => {
    const saves = pendingSaves();
    renderEditor("Body");
    const view = await editorView();
    type(view, 4, "1");
    type(view, 5, "2");
    type(view, 6, "3");
    expect(saves.calls).toHaveLength(1);
    await saves.answer();
    expect(saves.calls.map((call) => call.params)).toEqual([{ source_slug: SLUG, base_body_hash: "hash-1", body: "Body123" }]);
  });

  it("says a failed write in the tab's notice and takes it away after the next success (Л3.8)", async () => {
    const saves = pendingSaves();
    renderEditor("Body");
    const view = await editorView();
    type(view, 4, "!");
    await saves.refuse({ kind: "read_only", file_name: "Note.md" });
    expect(failures).toEqual([{ kind: "note-save", title: NOTE_SAVE_FAILED_TITLE, messages: [taskReadOnlyLine("Note.md")] }]);
    expect(view.state.doc.toString()).toBe("Body!");
    type(view, 5, "?");
    expect(saves.calls.map((call) => call.params.body)).toEqual(["Body!?"]);
    await saves.answer();
    expect(failures).toEqual([]);
  });

  it("writes what is left and ends the session when it closes (Л3.2, Л3.9)", async () => {
    const saves = pendingSaves();
    const { unmount } = renderEditor("Body");
    const view = await editorView();
    type(view, 4, "!");
    await saves.answer();
    type(view, 5, "?");
    unmount();
    expect(saves.calls.map((call) => call.params.body)).toEqual(["Body!?"]);
    expect(endNoteEdit).not.toHaveBeenCalled();
    await saves.answer();
    await waitFor(() => expect(endNoteEdit).toHaveBeenCalledWith(SLUG));
  });

  it("answers the backend's flush after writing (Л3.9)", async () => {
    const saves = pendingSaves();
    renderEditor("Body");
    const view = await editorView();
    type(view, 4, "!");
    emitPage("flush-edits", { request_id: 7 });
    expect(reportEditsFlushed).not.toHaveBeenCalled();
    await saves.answer();
    await waitFor(() => expect(reportEditsFlushed).toHaveBeenCalledWith(7));
  });

  it("applies the file's new body by itself while nothing is unsaved (Л4.1, Л4.2)", async () => {
    pendingSaves();
    renderEditor("First line\nSecond line");
    const view = await editorView();
    vi.mocked(noteBodyState).mockResolvedValue({ body_hash: "hash-disk", body: "First line\nSecond line, changed" });
    emitPage("note-changed", { slug: SLUG, body_hash: "hash-disk" });
    await waitFor(() => expect(view.state.doc.toString()).toBe("First line\nSecond line, changed"));
    expect(saveNoteBody).not.toHaveBeenCalled();
  });

  it("writes nothing over a file that changed while edits are unsaved (Л4.3)", async () => {
    const saves = pendingSaves();
    renderEditor("Body");
    const view = await editorView();
    type(view, 4, "!");
    vi.mocked(noteBodyState).mockResolvedValue({ body_hash: "hash-disk", body: "Body from Obsidian" });
    emitPage("note-changed", { slug: SLUG, body_hash: "hash-disk" });
    await waitFor(() => expect(noteBodyState).toHaveBeenCalled());
    await saves.refuse({ kind: "stale_body", source_slug: SLUG, disk_body: "Body from Obsidian", disk_body_hash: "hash-disk" });
    type(view, 5, "?");
    expect(saves.calls).toHaveLength(0);
    expect(view.state.doc.toString()).toBe("Body!?");
    // The conflict is said in the tab's notice until the user decides ЛВ2
    // (а): not saved, the text kept, why.
    expect(failures).toEqual([{ kind: "note-save", title: NOTE_NOT_SAVED_TITLE, summary: NOTE_TEXT_KEPT, messages: [NOTE_CHANGED_ON_DISK] }]);
  });
});

describe("the Edit menu in the editor (SPEC_EDITING.md, Л12)", () => {
  async function settleFocus() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  beforeEach(() => {
    vi.mocked(reportFocusedEditor).mockClear();
  });

  it("tells the backend its focus and what its history can do, and nothing once the focus leaves", async () => {
    const saves = pendingSaves();
    const { unmount } = renderEditor("Body");
    const view = await editorView();
    act(() => view.focus());
    await settleFocus();
    expect(reportFocusedEditor).toHaveBeenLastCalledWith({ can_undo: false, can_redo: false });
    type(view, 4, "!");
    expect(reportFocusedEditor).toHaveBeenLastCalledWith({ can_undo: true, can_redo: false });
    await saves.answer();
    act(() => view.contentDOM.blur());
    await settleFocus();
    expect(reportFocusedEditor).toHaveBeenLastCalledWith(null);
    unmount();
    expect(reportFocusedEditor).toHaveBeenLastCalledWith(null);
  });

  it("undoes, redoes and selects all by the menu's commands, which the system's undo never reached", async () => {
    const saves = pendingSaves();
    renderEditor("Body");
    const view = await editorView();
    act(() => view.focus());
    await settleFocus();
    type(view, 4, "!");
    await saves.answer();
    emitPage("edit-menu-command", "undo");
    expect(view.state.doc.toString()).toBe("Body");
    expect(reportFocusedEditor).toHaveBeenLastCalledWith({ can_undo: false, can_redo: true });
    await saves.answer();
    emitPage("edit-menu-command", "redo");
    expect(view.state.doc.toString()).toBe("Body!");
    await saves.answer();
    emitPage("edit-menu-command", "select_all");
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(view.state.doc.length);
    // Each step of the menu was written like any edit (Л3.1).
    expect(saveNoteBody).toHaveBeenCalledTimes(3);
  });
});

describe("the editor's keys (SPEC_EDITING.md, Л12)", () => {
  /** A CodeMirror key name as on macOS, where `Mod` is ⌘: `Shift-Mod-z`,
   *  `Ctrl-Alt-h`, `Mod-[`. */
  function chordOf(name: string): CommandBinding {
    const parts = name.split("-");
    let key = parts.pop() ?? "";
    // A minus as the key itself: `Mod--` splits into an empty last part.
    if (key === "" && parts.length > 0) {
      parts.pop();
      key = "-";
    }
    const chord: CommandBinding = { key: key.length === 1 ? key.toLowerCase() : key };
    for (const modifier of parts) {
      if (/^(mod|cmd|meta|m)$/i.test(modifier)) chord.meta = true;
      else if (/^(ctrl|control|c)$/i.test(modifier)) chord.ctrl = true;
      else if (/^(alt|a)$/i.test(modifier)) chord.alt = true;
      else if (/^(shift|s)$/i.test(modifier)) chord.shift = true;
      else throw new Error(`a modifier CodeMirror does not name: ${modifier} in ${name}`);
    }
    return chord;
  }

  /** Every chord a binding answers to on macOS: its key, and the same key
   *  with ⇧ when it carries a command for that too. A sequence of keys is
   *  taken by its first one. */
  function chordsOf(binding: KeyBinding): CommandBinding[] {
    const name = (binding.mac ?? binding.key)?.split(" ")[0];
    if (!name) return [];
    const chord = chordOf(name);
    return binding.shift ? [chord, { ...chord, shift: true }] : [chord];
  }

  it("takes no chord a command of Mine answers to in the open element", async () => {
    renderEditor("# Title\n\n- item\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    const view = await editorView();
    const keys = [...view.state.facet(keymap).flat(), ...cellKeymap(view)];
    // The commands active while the keyboard is in the open element. The
    // structural keys (arrows, Enter, Escape, Tab) are the editor's own
    // language by the table of Л12: it takes them first and hands on what it
    // does not use.
    const mine = new Map<string, string>();
    for (const command of [...commandsForContext("global"), ...commandsForContext("element")]) {
      if (command.fixed === "structural") continue;
      for (const chord of commandBindings(command)) mine.set(bindingId(chord), command.id);
    }
    expect(mine.size).toBeGreaterThan(0);
    const taken = keys
      .flatMap(chordsOf)
      .filter((chord) => mine.has(bindingId(chord)))
      .map((chord) => `${bindingLabel(chord)} (${mine.get(bindingId(chord))})`);
    expect(taken).toEqual([]);
  });
});

describe("NoteEditor's accessibility (SPEC_EDITING.md, Л16)", () => {
  function editorWith(fileName: string) {
    return (
      <NoteEditor
        slug={SLUG}
        body="- [ ] Задача из списка\n\nАбзац."
        bodyHash="hash-0"
        fileName={fileName}
        vaultPath="/vault"
        thumbsRootPath="/thumbs"
        noteEmbeds={new NoteEmbedLookups(SLUG)}
        image={TestImage}
        onOpenNote={vi.fn()}
        onSaved={vi.fn()}
        omittedEmbed={null}
        fallback={<p data-testid="reading">reading</p>}
      />
    );
  }

  it("is a multiline text box labelled by the note's file, and the label follows a rename", async () => {
    vi.mocked(beginNoteEdit).mockResolvedValue(opensOn(element("- [ ] Задача из списка\n\nАбзац.", "hash-0")));
    const { rerender } = render(editorWith("Note.md"));
    const view = await editorView();
    expect(view.contentDOM).toHaveAttribute("role", "textbox");
    expect(view.contentDOM).toHaveAttribute("aria-multiline", "true");
    expect(screen.getByRole("textbox", { name: "Text of Note.md" })).toBe(view.contentDOM);
    rerender(editorWith("Renamed note.md"));
    await waitFor(() => expect(view.contentDOM).toHaveAttribute("aria-label", "Text of Renamed note.md"));
  });

  it("labels a task's box by the task's text (Ч12.7)", async () => {
    vi.mocked(beginNoteEdit).mockResolvedValue(opensOn(element("- [ ] Задача из списка\n\nАбзац.", "hash-0")));
    render(editorWith("Note.md"));
    await editorView();
    const box = await screen.findByRole("checkbox");
    const label = document.getElementById(box.getAttribute("aria-labelledby") ?? "");
    expect(label?.textContent?.trim()).toBe("Задача из списка");
  });

  it("gives Tab to the text, and after an Escape with nothing to close lets Tab move the focus (CodeMirror's rule)", async () => {
    vi.mocked(beginNoteEdit).mockResolvedValue(opensOn(element("- [ ] Задача из списка\n\nАбзац.", "hash-0")));
    pendingSaves();
    render(editorWith("Note.md"));
    const view = await editorView();
    const paragraph = view.state.doc.length;
    act(() => {
      view.dispatch({ selection: { anchor: paragraph }, userEvent: "select" });
      view.focus();
    });
    const press = (key: string, keyCode: number) => {
      const event = new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true });
      act(() => {
        view.contentDOM.dispatchEvent(event);
      });
      return event;
    };
    const tab = press("Tab", 9);
    expect(tab.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("- [ ] Задача из списка\n\nАбзац.\t");
    press("Escape", 27);
    const leaving = press("Tab", 9);
    expect(leaving.defaultPrevented).toBe(false);
    expect(view.state.doc.toString()).toBe("- [ ] Задача из списка\n\nАбзац.\t");
  });
});

describe("what a failure means and says (Л2.8, Л3.8, Л4.3, Л4.9)", () => {
  it("stops at a conflict and a note that is gone, and tries passing failures again", () => {
    expect(noteSaveDisposition({ kind: "stale_body", source_slug: SLUG, disk_body: "", disk_body_hash: "h" })).toBe("conflict");
    expect(noteSaveDisposition({ kind: "changed", source_slug: SLUG })).toBe("conflict");
    expect(noteSaveDisposition({ kind: "source_not_found", source_slug: SLUG })).toBe("stop");
    expect(noteSaveDisposition({ kind: "not_an_element", source_slug: SLUG })).toBe("stop");
    expect(noteSaveDisposition({ kind: "in_cloud", file_name: "Note.md" })).toBe("retry");
    expect(noteSaveDisposition({ kind: "read_only", file_name: "Note.md" })).toBe("retry");
    expect(noteSaveDisposition({ kind: "no_vault" })).toBe("retry");
    expect(noteSaveDisposition({ kind: "internal", message: "x" })).toBe("retry");
  });

  it("says the lines of the task box's notices, and nothing for a collection page", () => {
    expect(noteEditErrorLine({ kind: "not_an_element", source_slug: SLUG })).toBeNull();
    expect(noteEditErrorLine({ kind: "read_only", file_name: "Note.md" })).toBe(taskReadOnlyLine("Note.md"));
    expect(noteEditErrorLine({ kind: "in_cloud", file_name: "Note.md" })).toBe(noteEditableOnArrivalLine("Note.md"));
    expect(noteSaveErrorLine({ kind: "in_cloud", file_name: "Note.md" })).toBe(noteSaveInCloudLine("Note.md"));
    expect(noteSaveErrorLine({ kind: "not_an_element", source_slug: SLUG })).toBe(NOTE_WOULD_BE_COLLECTION);
  });
});
