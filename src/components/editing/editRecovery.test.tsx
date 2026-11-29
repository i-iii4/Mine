import { act, render, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";
import { EditorView } from "@codemirror/view";
import { beginNoteEdit, endNoteEdit, noteBodyState, saveNoteBody } from "@/lib/commands";
import { clearActionFailures, useActionFailures } from "@/lib/actionFailures";
import { logWarning } from "@/lib/appLog";
import { discardUnsavedEdits, keepUnsavedEdits } from "@/lib/editRecovery";
import { EDIT_KEEP_WAIT_MS } from "@/lib/editing/recoveryKeeper";
import { NoteEmbedLookups } from "@/components/reading/NoteEmbed";
import { indexedElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import type { NoteBodyState, NoteEditError, NoteSaveError, SavedNoteBody } from "@/types";
import { NoteEditor } from "./NoteEditor";
import { noteConflictLogLine, noteEditTroubleLog, noteGoneLogLine, noteSaveFailedLogLine } from "./noteEditLog";

// SPEC_EDITING.md, Л3.10 (ЛВ2 (в), decided by the user 29.11.2026): the text
// the file did not take is kept in a copy while the session lives, so a crash
// leaves it; a session that ends without its text in the file leaves the copy;
// written text leaves none; a conflict and a deleted note write a line to the
// log without the note's text.

vi.mock("@/lib/commands", () => ({
  beginNoteEdit: vi.fn(),
  endNoteEdit: vi.fn(async () => undefined),
  noteBodyState: vi.fn(),
  reportEditsFlushed: vi.fn(async () => undefined),
  reportNoteEdits: vi.fn(async () => undefined),
  reportFocusedEditor: vi.fn(async () => undefined),
  saveNoteBody: vi.fn(),
  suggestNoteLinks: vi.fn(async () => []),
  getElement: vi.fn(async () => null),
  resolveNoteLink: vi.fn(async () => null),
  toggleTaskItem: vi.fn(),
}));

vi.mock("@/lib/editRecovery", () => ({
  keepUnsavedEdits: vi.fn(async () => "Note (edits from Mine 2026-11-29 14.03.12).md"),
  discardUnsavedEdits: vi.fn(async () => undefined),
}));

vi.mock("@/lib/appLog", () => ({
  logFailure: vi.fn(),
  logInfo: vi.fn(),
  logWarning: vi.fn(),
}));

vi.mock("@/lib/reading/mermaid", () => ({
  readMermaidLayout: vi.fn(() => ({ fontFamily: "system-ui", fontFamilyMono: "ui-monospace", width: 680 })),
  renderMermaid: vi.fn(() => new Promise(() => undefined)),
}));

const SLUG = "Elements/Note";
const COPY = "Note (edits from Mine 2026-11-29 14.03.12).md";
/** Words of the note that no log line may carry. */
const SECRET = "the private plan";

beforeAll(() => {
  installCodeMirrorLayoutStubs();
});

function TestImage({ src, alt }: ComponentProps<"img"> & ExtraProps) {
  return <img src={src} alt={alt} />;
}

let failures: ReturnType<typeof useActionFailures> = [];
function FailureProbe() {
  failures = useActionFailures();
  return null;
}

/** A made-up file: a write is checked against its base, the file can change
 *  from outside or go, and writes can be held. */
function fakeDisk(initial: string) {
  let body = initial;
  let hash = "hash-0";
  let next = 1;
  let gone = false;
  let holding = false;
  const answer = (params: { source_slug: string; base_body_hash: string; body: string }): SavedNoteBody => {
    if (gone) throw { kind: "source_not_found", source_slug: params.source_slug } satisfies NoteSaveError;
    if (params.base_body_hash !== hash) {
      throw { kind: "stale_body", source_slug: params.source_slug, disk_body: body, disk_body_hash: hash } satisfies NoteSaveError;
    }
    const unchanged = params.body === body;
    if (!unchanged) {
      body = params.body;
      hash = `hash-${next++}`;
    }
    return { element: indexedElement({ slug: params.source_slug, body, body_hash: hash }), split_changed: false, unchanged };
  };
  vi.mocked(saveNoteBody).mockImplementation((params) => {
    if (holding) return new Promise<SavedNoteBody>(() => undefined);
    try {
      return Promise.resolve(answer(params));
    } catch (error) {
      return Promise.reject(error);
    }
  });
  vi.mocked(noteBodyState).mockImplementation(async (): Promise<NoteBodyState> => {
    if (gone) throw { kind: "source_not_found", source_slug: SLUG } satisfies NoteEditError;
    return { body_hash: hash, body };
  });
  vi.mocked(beginNoteEdit).mockImplementation(async (slug) => indexedElement({ slug, body, body_hash: hash }));
  return {
    get body() {
      return body;
    },
    get hash() {
      return hash;
    },
    /** Writes never answer: the element closes before its write does. */
    holdWrites() {
      holding = true;
    },
    /** The file changes, and no news of it reaches the session: its next
     *  write finds it out. */
    writeUnheard(text: string) {
      body = text;
      hash = `hash-${next++}`;
    },
    writeFromOutside(text: string) {
      this.writeUnheard(text);
      emitPage("note-changed", { slug: SLUG, body_hash: hash });
    },
    delete() {
      gone = true;
    },
  };
}

function emitPage(event: string, payload: unknown) {
  act(() => {
    window.dispatchEvent(new CustomEvent(event, { detail: { event, payload } }));
  });
}

function editorProps(body: string, bodyHash: string) {
  return {
    slug: SLUG,
    body,
    bodyHash,
    fileName: "Note.md",
    vaultPath: "/vault",
    thumbsRootPath: "/thumbs",
    noteEmbeds: new NoteEmbedLookups(SLUG),
    image: TestImage,
    onOpenNote: vi.fn(),
    onSaved: vi.fn(),
    omittedEmbed: null,
    fallback: <p data-testid="reading">reading</p>,
  };
}

async function editorView(): Promise<EditorView> {
  return waitFor(() => {
    const content = document.querySelector<HTMLElement>(".cm-content");
    const view = content ? EditorView.findFromDOM(content) : null;
    if (!view) throw new Error("no editor yet");
    return view;
  });
}

function type(view: EditorView, at: number, text: string) {
  act(() => {
    view.dispatch({ changes: { from: at, insert: text }, userEvent: "input.type" });
  });
}

async function settle() {
  await act(async () => {
    for (let round = 0; round < 8; round += 1) await Promise.resolve();
  });
}

function loggedLines(): string[] {
  return vi.mocked(logWarning).mock.calls.map(([line]) => line);
}

beforeEach(() => {
  vi.mocked(saveNoteBody).mockReset();
  vi.mocked(beginNoteEdit).mockReset();
  vi.mocked(noteBodyState).mockReset();
  vi.mocked(endNoteEdit).mockClear();
  vi.mocked(keepUnsavedEdits).mockClear();
  vi.mocked(discardUnsavedEdits).mockClear();
  vi.mocked(logWarning).mockClear();
  clearActionFailures();
});

describe("the copy of unsaved text (SPEC_EDITING.md, Л3.10)", () => {
  it("keeps the text of a conflict at once, follows it while the session lives and leaves it when the element closes", async () => {
    const disk = fakeDisk(`Body: ${SECRET}`);
    const props = editorProps(disk.body, disk.hash);
    const tab = (open: boolean) => (
      <>
        <FailureProbe />
        {open && <NoteEditor {...props} />}
      </>
    );
    const { rerender } = render(tab(true));
    const view = await editorView();
    disk.writeUnheard("Theirs");
    type(view, 0, "Mine. ");
    await settle();
    // Kept before anything closes: a crash now leaves the copy (Л3.10).
    await waitFor(() => expect(keepUnsavedEdits).toHaveBeenCalled());
    expect(vi.mocked(keepUnsavedEdits).mock.calls.at(-1)?.[0]).toEqual({
      slug: SLUG,
      body: `Mine. Body: ${SECRET}`,
      reason: "conflict",
      copy: null,
    });
    type(view, 0, "More. ");
    await waitFor(() => expect(vi.mocked(keepUnsavedEdits).mock.calls.at(-1)?.[0]).toEqual({
      slug: SLUG,
      body: `More. Mine. Body: ${SECRET}`,
      reason: "conflict",
      copy: COPY,
    }));
    expect(failures.map((failure) => failure.kind)).toEqual(["note-save"]);

    // The element closes; the tab stays.
    rerender(tab(false));
    await waitFor(() => expect(endNoteEdit).toHaveBeenCalledWith(SLUG));
    // The session ended with its text in the copy, after the last keep.
    const lastKeep = vi.mocked(keepUnsavedEdits).mock.invocationCallOrder.at(-1) ?? 0;
    expect(lastKeep).toBeLessThan(vi.mocked(endNoteEdit).mock.invocationCallOrder.at(-1) ?? 0);
    expect(vi.mocked(keepUnsavedEdits).mock.calls.at(-1)?.[0].body).toBe(`More. Mine. Body: ${SECRET}`);
    expect(discardUnsavedEdits).not.toHaveBeenCalled();
    expect(disk.body).toBe("Theirs");
    // The tab's `Not saved` goes: the text is in the copy, not here.
    expect(failures).toEqual([]);
    // One line for the conflict, without the note's text.
    expect(loggedLines()).toEqual([noteConflictLogLine(SLUG, "stale_body")]);
    expect(loggedLines().join("\n")).not.toContain(SECRET);
  });

  it("keeps the text of an element closed before its write answers", async () => {
    const disk = fakeDisk("Body");
    const { unmount } = render(<NoteEditor {...editorProps(disk.body, disk.hash)} />);
    const view = await editorView();
    disk.holdWrites();
    type(view, 4, " typed");
    unmount();
    await waitFor(
      () => expect(vi.mocked(keepUnsavedEdits).mock.calls.at(-1)?.[0]).toEqual({
        slug: SLUG,
        body: "Body typed",
        reason: "not_written_in_time",
        copy: null,
      }),
      { timeout: EDIT_KEEP_WAIT_MS + 1000 },
    );
  });

  it("makes no copy of text the file took", async () => {
    const disk = fakeDisk("Body");
    const { unmount } = render(<NoteEditor {...editorProps(disk.body, disk.hash)} />);
    const view = await editorView();
    type(view, 4, " written");
    await waitFor(() => expect(disk.body).toBe("Body written"));
    unmount();
    await waitFor(() => expect(endNoteEdit).toHaveBeenCalledWith(SLUG));
    expect(keepUnsavedEdits).not.toHaveBeenCalled();
    expect(loggedLines()).toEqual([]);
  });

  it("lets the copy go once the file holds the editor's text", async () => {
    const disk = fakeDisk("Body");
    render(<NoteEditor {...editorProps(disk.body, disk.hash)} />);
    const view = await editorView();
    disk.writeUnheard("Theirs");
    type(view, 4, "!");
    await waitFor(() => expect(keepUnsavedEdits).toHaveBeenCalled());
    // The other side wrote exactly the editor's text.
    disk.writeFromOutside("Body!");
    await waitFor(() => expect(discardUnsavedEdits).toHaveBeenCalledWith(SLUG, COPY));
  });

  it("logs a note deleted while it is edited, keeps its text, and writes no text to the log", async () => {
    const disk = fakeDisk(`Body: ${SECRET}`);
    render(<NoteEditor {...editorProps(disk.body, disk.hash)} />);
    const view = await editorView();
    disk.delete();
    type(view, 0, "Gone? ");
    await waitFor(() => expect(loggedLines()).toEqual([noteGoneLogLine(SLUG)]));
    await waitFor(() => expect(vi.mocked(keepUnsavedEdits).mock.calls.at(-1)?.[0]).toMatchObject({
      body: `Gone? Body: ${SECRET}`,
      reason: "note_gone",
    }));
    expect(loggedLines().join("\n")).not.toContain(SECRET);
  });
});

describe("the log of a session's troubles (Л3.10)", () => {
  it("writes one line per failure, not one per retry, and the note's path in the space", () => {
    const lines: string[] = [];
    const log = noteEditTroubleLog((line) => lines.push(line));
    log.failed(SLUG, "read_only");
    log.failed(SLUG, "read_only");
    log.failed(SLUG, "in_cloud");
    log.recovered();
    log.failed(SLUG, "in_cloud");
    log.conflict(SLUG, "stale_body");
    log.gone(SLUG);
    expect(lines).toEqual([
      noteSaveFailedLogLine(SLUG, "read_only"),
      noteSaveFailedLogLine(SLUG, "in_cloud"),
      noteSaveFailedLogLine(SLUG, "in_cloud"),
      noteConflictLogLine(SLUG, "stale_body"),
      noteGoneLogLine(SLUG),
    ]);
    expect(lines[0]).toBe("Could not save Elements/Note.md: read_only");
    expect(lines[3]).toBe("Note edit conflict in Elements/Note.md: the file is not the text the edits were made from");
    expect(lines[4]).toBe("Note deleted during editing: Elements/Note.md");
  });
});
