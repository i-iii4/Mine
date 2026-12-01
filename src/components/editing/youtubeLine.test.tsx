import { act, render, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DndContext } from "@dnd-kit/core";
import { EditorView } from "@codemirror/view";
import { Detail, preloadNoteEditor } from "@/components/Detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { beginNoteEdit, getElement, noteBodyState, youtubePlayerUrl } from "@/lib/commands";
import { indexedElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import type { IndexedElement } from "@/types";
import { NoteEditingSwitch } from "./noteEditingSwitch";

// A YouTube line of the note in the editor (SPEC_NOTE_BODY_CONTENT.md,
// МТ11.3, МТ-Т17; SPEC_EDITING.md, Л8.6): the player stands at the line, as
// a picture does, and the line under the cursor is its source.

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => undefined) }));

vi.mock("@/lib/commands", () => ({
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
  prepareDeleteMediaAsset: vi.fn(),
  icloudDownloadProgress: vi.fn(async () => ({ status: "unknown", percent: null })),
  youtubePlayerUrl: vi.fn(),
  startSourceVideoDownload: vi.fn(async () => null),
  cancelSourceVideoDownload: vi.fn(async () => null),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
}));

const SLUG = "Elements/Film";
const FILM = "9KDDhAOyv9k";
const FILM_URL = `https://www.youtube.com/watch?v=${FILM}`;
const LINE = `![](${FILM_URL})`;

beforeAll(async () => {
  installCodeMirrorLayoutStubs();
  await preloadNoteEditor();
});

function note(body: string, overrides: Partial<IndexedElement> = {}): IndexedElement {
  return indexedElement({ slug: SLUG, body, body_hash: "hash-0", display_title: "Film", ...overrides });
}

beforeEach(() => {
  vi.mocked(getElement).mockResolvedValue(null);
  vi.mocked(youtubePlayerUrl).mockResolvedValue(`http://localhost:4321/youtube/${FILM}`);
});

async function openInEditor(element: IndexedElement) {
  vi.mocked(beginNoteEdit).mockImplementation(async () => element);
  vi.mocked(noteBodyState).mockImplementation(async () => ({ body: element.body, body_hash: "hash-0" }));
  const result = render(
    <TooltipProvider>
      <DndContext>
        <NoteEditingSwitch.Provider value>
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
        </NoteEditingSwitch.Provider>
      </DndContext>
    </TooltipProvider>,
  );
  // The session opens on the backend's answer.
  await act(async () => {});
  const content = result.container.querySelector<HTMLElement>(".cm-content");
  const view = content ? EditorView.findFromDOM(content) : null;
  if (!view) throw new Error("no editor once the session opened");
  return { ...result, view };
}

const widgetPlayers = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-editor-block='media'] [data-youtube-source-player]"),
];

describe("a YouTube line in the editor (МТ11.3)", () => {
  it("draws the player at the line, in the widget every picture of the text stands in", async () => {
    const { container } = await openInEditor(note(`Before.\n\n${LINE}\n\nAfter.`, { url: FILM_URL, thumbnail: "Media/film.jpg" }));
    const players = await waitFor(() => {
      const found = widgetPlayers(container);
      if (found.length === 0) throw new Error("no player yet");
      return found;
    });
    expect(players).toHaveLength(1);
    expect(players[0]).toHaveAttribute("data-youtube-source-player", FILM);
    expect(players[0]).toHaveAttribute("data-youtube-player-placement", "body");
    expect(players[0]!.parentElement).toHaveAttribute("data-detail-media-action-frame");
    // One player: none over the text for the video of `url`.
    expect(container.querySelectorAll("[data-youtube-source-player]")).toHaveLength(1);
    await waitFor(() => expect(players[0]!.querySelector("iframe")?.getAttribute("src")).toBe(`http://localhost:4321/youtube/${FILM}`));
  });

  it("shows the line under the cursor as its source over the player, as a picture's line (Л5.3)", async () => {
    const { container, view } = await openInEditor(note(`Before.\n\n${LINE}\n\nAfter.`));
    await waitFor(() => expect(widgetPlayers(container)).toHaveLength(1));
    expect(view.contentDOM.textContent).not.toContain(FILM_URL);
    const line = view.state.doc.toString().indexOf(LINE);
    act(() => view.dispatch({ selection: { anchor: line + 2 }, userEvent: "select" }));
    await waitFor(() => expect(view.contentDOM.textContent).toContain(LINE));
    // The source stands over the player, which stays, as a picture does.
    expect(widgetPlayers(container)).toHaveLength(1);
  });
});
