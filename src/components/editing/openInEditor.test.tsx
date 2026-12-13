import { act, render, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DndContext } from "@dnd-kit/core";
import { Detail, preloadNoteEditor } from "@/components/Detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TASK_NOTE_GONE, taskReadOnlyLine } from "@/components/reading/TaskCheckbox";
import { beginNoteEdit, getElement, noteBodyState, noteDownloadProgress } from "@/lib/commands";
import { CLOUD_BADGE_DELAY_MS, CLOUD_DOWNLOADING_LABEL } from "@/lib/cloudContent";
import { noteEditableOnArrivalLine } from "./noteEditMessages";
import { clearActionFailures, NOTE_EDIT_FAILED_TITLE, useActionFailures } from "@/lib/actionFailures";
import { indexedElement, lightElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import type { IndexedElement, LightElement, NoteEditError } from "@/types";

// SPEC_EDITING.md, Л1, Л2 (row 50.12, the user's decision of 18.10.2026 on
// ЛВ1): the open element opens straight in the editor, with nothing turned on
// by the page; a body that cannot be edited stays in the reading mode, with
// the reason the backend gives in the tab's notice.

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
  saveNoteBody: vi.fn(),
  suggestNoteLinks: vi.fn(async () => []),
  icloudDownloadProgress: vi.fn(async () => ({ status: "unknown", percent: null })),
  noteDownloadProgress: vi.fn(async () => ({ in_icloud: true, percent: null })),
  youtubePlayerUrl: vi.fn(),
  startSourceVideoDownload: vi.fn(async () => null),
  cancelSourceVideoDownload: vi.fn(async () => null),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
}));

const SLUG = "Elements/Note";
const BODY = "# Note\n\nThe text of the note.";

beforeAll(async () => {
  installCodeMirrorLayoutStubs();
  // The editor's part of the bundle is loaded before an element opens, as the
  // element's window loads it (SPEC_ELEMENT_PEEK.md, О12): the editor then comes
  // when its session opens, not after the module's import, whose time
  // depends on how busy the machine is.
  await preloadNoteEditor();
});

let failures: ReturnType<typeof useActionFailures> = [];
function FailureProbe() {
  failures = useActionFailures();
  return null;
}

function whole(overrides: Partial<IndexedElement> = {}): IndexedElement {
  return indexedElement({ slug: SLUG, body: BODY, body_hash: "hash-0", display_title: "Note", ...overrides });
}

function openElement(element: LightElement | IndexedElement) {
  return render(
    <TooltipProvider>
      <DndContext>
        <FailureProbe />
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
          onOpenRelatedNote={vi.fn()}
        />
      </DndContext>
    </TooltipProvider>,
  );
}

/** The editor's text box once it stands in the open element. */
async function editorIn(container: HTMLElement): Promise<HTMLElement> {
  // The session opens on the backend's answer: the editor stands once those
  // promises have settled.
  await act(async () => {});
  const content = container.querySelector<HTMLElement>(".mine-note-editor .cm-content");
  if (!content) throw new Error("no editor once the session opened");
  return content;
}

/** Let the lazy part of the editor and the backend's answers come. */
async function settle() {
  await act(async () => {
    for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.mocked(beginNoteEdit).mockReset();
  vi.mocked(beginNoteEdit).mockImplementation(async (slug) => whole({ slug }));
  vi.mocked(noteBodyState).mockReset();
  vi.mocked(noteBodyState).mockResolvedValue({ body: BODY, body_hash: "hash-0" });
  vi.mocked(getElement).mockReset();
  vi.mocked(getElement).mockResolvedValue(null);
  vi.mocked(noteDownloadProgress).mockReset();
  vi.mocked(noteDownloadProgress).mockResolvedValue({ in_icloud: true, percent: null });
  clearActionFailures();
});

describe("which element opens in the editor (Л1, Л2)", () => {
  it("opens an element with its whole body straight in the editor, nothing turned on (Л1, Л2.1)", async () => {
    const { container } = openElement(whole());
    const content = await editorIn(container);
    expect(beginNoteEdit).toHaveBeenCalledWith(SLUG);
    expect(content).toHaveAttribute("aria-label", "Text of Note.md");
    expect(container.querySelector("[data-article-body]")).toBeNull();
    // No button and no key turn it into a reading view (ЛВ1).
    expect(container.querySelector("button[aria-label='Edit'], button[aria-label='Done']")).toBeNull();
  });

  it("opens a media element's body under its media in the editor (Л2.7)", async () => {
    const body = "Text under the video.";
    const media = whole({ element_kind: "media", media_file: "Media/clip.mp4", body, preview_text: body });
    vi.mocked(beginNoteEdit).mockResolvedValue(media);
    const { container } = openElement(media);
    const content = await editorIn(container);
    expect(beginNoteEdit).toHaveBeenCalledWith(SLUG);
    expect(content.textContent).toContain(body);
    expect(container.querySelector("video")).not.toBeNull();
  });

  it("keeps the feed's start of the body in the reading mode, and opens the editor once the whole element comes (Л2.1)", async () => {
    let read: (element: IndexedElement) => void = () => undefined;
    vi.mocked(getElement).mockImplementation(() => new Promise((resolve) => { read = resolve; }));
    const light = lightElement({ slug: SLUG, body: BODY, display_title: "Note" });
    const { container } = openElement(light);
    await settle();
    expect(container.querySelector("[data-article-body]")).not.toBeNull();
    expect(beginNoteEdit).not.toHaveBeenCalled();
    await act(async () => read(whole()));
    await editorIn(container);
    expect(beginNoteEdit).toHaveBeenCalledWith(SLUG);
  });

  // The answer of `begin_note_edit` decides, not the element's kind
  // (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1, ОЭ9).
  it("asks the backend for a collection page and keeps it in the reading mode, silent, on its refusal (Л2.5)", async () => {
    vi.mocked(beginNoteEdit).mockRejectedValue({ kind: "not_an_element", source_slug: SLUG } satisfies NoteEditError);
    const { container } = openElement(whole({ element_kind: "channel" }));
    await waitFor(() => expect(beginNoteEdit).toHaveBeenCalledWith(SLUG));
    await settle();
    expect(container.querySelector("[data-article-body]")).not.toBeNull();
    expect(container.querySelector(".mine-note-editor")).toBeNull();
    expect(failures).toEqual([]);
  });

  it.each([
    ["a lone picture", { element_kind: "media" as const, media_file: "Media/photo.jpg", media_file_origin: "body" as const, body: "![[photo.jpg]]\n" }],
    ["a file", { element_kind: "media" as const, media_file: "Media/report.pdf", media_file_origin: "body" as const, body: "![[report.pdf]]\n" }],
    ["a link", { element_kind: "link" as const, url: "https://example.com", body: "" }],
  ])("opens %s in the editor", async (_what, overrides) => {
    const note = whole(overrides);
    vi.mocked(beginNoteEdit).mockResolvedValue(note);
    const { container } = openElement(note);
    await editorIn(container);
    expect(beginNoteEdit).toHaveBeenCalledWith(SLUG);
  });

  it("waits for a note in iCloud in the reading mode, says it is downloading, and opens the editor once it has arrived (Л2.8)", async () => {
    vi.mocked(beginNoteEdit).mockRejectedValueOnce({ kind: "in_cloud", file_name: "Note.md" } satisfies NoteEditError);
    let arrived = false;
    vi.mocked(noteDownloadProgress).mockImplementation(async () => (arrived ? { in_icloud: false, percent: null } : { in_icloud: true, percent: 40.4 }));
    const opened = performance.now();
    const { container } = openElement(whole());
    await waitFor(() => expect(beginNoteEdit).toHaveBeenCalledTimes(1), { timeout: 5000 });
    await settle();
    expect(container.querySelector("[data-article-body]")).not.toBeNull();
    // A note that arrives at once says nothing: the notice waits (Х9).
    if (performance.now() - opened < CLOUD_BADGE_DELAY_MS) expect(failures).toEqual([]);
    await waitFor(() => expect(failures).toEqual([{
      kind: "note-edit",
      title: CLOUD_DOWNLOADING_LABEL,
      messages: [noteEditableOnArrivalLine("Note.md")],
      download: { percent: 40 },
    }]), { timeout: 5000 });
    expect(container.querySelector(".mine-note-editor")).toBeNull();
    arrived = true;
    await waitFor(() => expect(container.querySelector(".mine-note-editor .cm-content")).not.toBeNull(), { timeout: 5000 });
    expect(beginNoteEdit).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-article-body]")).toBeNull();
    expect(failures).toEqual([]);
  });

  const refusals: Array<[string, NoteEditError, string | null]> = [
    ["read-only", { kind: "read_only", file_name: "Note.md" }, taskReadOnlyLine("Note.md")],
    ["no longer on disk", { kind: "source_not_found", source_slug: SLUG }, TASK_NOTE_GONE],
    ["a collection page after all", { kind: "not_an_element", source_slug: SLUG }, null],
  ];
  for (const [what, refusal, line] of refusals) {
    it(`shows a note ${what} in the reading mode, ${line ? "saying why" : "with nothing to say"} (Л2.8)`, async () => {
      vi.mocked(beginNoteEdit).mockRejectedValue(refusal);
      const { container } = openElement(whole());
      await waitFor(() => expect(beginNoteEdit).toHaveBeenCalledWith(SLUG), { timeout: 5000 });
      await settle();
      expect(container.querySelector("[data-article-body]")).not.toBeNull();
      expect(container.querySelector(".mine-note-editor")).toBeNull();
      expect(failures).toEqual(line ? [{ kind: "note-edit", title: NOTE_EDIT_FAILED_TITLE, messages: [line] }] : []);
    });
  }
});
