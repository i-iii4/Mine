import { act, render } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DndContext } from "@dnd-kit/core";
import { fromMarkdown } from "mdast-util-from-markdown";
import { Detail, preloadNoteEditor } from "@/components/Detail";
import { NoteEditingSwitch } from "@/components/editing/noteEditingSwitch";
import { TooltipProvider } from "@/components/ui/tooltip";
import { beginNoteEdit, noteBodyState } from "@/lib/commands";
import { parseReadingSyntax } from "@/lib/reading/syntax";
import { indexedElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import type { IndexedElement } from "@/types";

// SPEC_READING_MODE.md, Ч0.5, Ч0.7: an element on its way to the page parses
// its body once: the wikilink pre-processing and the article read that one
// parse, in the reading surface and in the editor alike. A long body is read
// in parts, each part's text once, and the parts are the body; the open
// element of an article reads no videos of its body.

vi.mock("@/lib/reading/syntax", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/reading/syntax")>();
  return { ...original, parseReadingSyntax: vi.fn(original.parseReadingSyntax) };
});

vi.mock("mdast-util-from-markdown", async (importOriginal) => {
  const original = await importOriginal<typeof import("mdast-util-from-markdown")>();
  return { ...original, fromMarkdown: vi.fn(original.fromMarkdown) };
});

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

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
  copyMediaAssetToClipboard: vi.fn(),
  prepareDeleteMediaAsset: vi.fn(),
  icloudDownloadProgress: vi.fn(async () => ({ status: "unknown", percent: null })),
  youtubePlayerUrl: vi.fn(),
  startSourceVideoDownload: vi.fn(async () => null),
  cancelSourceVideoDownload: vi.fn(async () => null),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
}));

/** An article as the clipper saves it: text, and every picture a wikilink
 *  embed on a line of its own. */
function articleBody(title: string, embed: (index: number) => string): string {
  const paragraph = `Paragraph of ${title} with **bold** text and a [link](https://example.com). `.repeat(6);
  return Array.from({ length: 12 }, (_, index) => `${paragraph}\n\n${embed(index + 1)}`).join("\n\n");
}

beforeAll(async () => {
  installCodeMirrorLayoutStubs();
  // The editor's part of the bundle is loaded before an element opens, as the
  // element's window loads it (SPEC_ELEMENT_PEEK.md, О12): the editor then comes
  // when its session opens, not after the module's import, whose time
  // depends on how busy the machine is.
  await preloadNoteEditor();
});

function elementOf(slug: string, body: string): IndexedElement {
  return indexedElement({ slug, body, body_hash: "hash-0", display_title: slug });
}

/** The texts given to the reading parser and to the plain one since the
 *  watches were cleared. */
function parsedTexts(): string[] {
  return [
    ...vi.mocked(parseReadingSyntax).mock.calls.map(([text]) => text),
    ...vi.mocked(fromMarkdown).mock.calls.map(([text]) => (typeof text === "string" ? text : "")),
  ];
}

/** The parses of the body as written, whole or in parts: the texts parsed
 *  that are runs of its Markdown blocks. The rest are one Markdown block each: the
 *  lines with a rewritten wikilink, read again from the rendered text
 *  (Ч0.5, 4), and the sources of the editor's widgets (SPEC_EDITING.md,
 *  Л8.1). */
function bodyParses(body: string): string[] {
  return parsedTexts().filter((text) => text.includes("\n\n") && body.includes(text));
}

/** The body was parsed once: its runs parsed, in order, put together are the
 *  body, and the body is in more than one of them (a long body is read in
 *  parts, Ч0.7). */
function expectParsedOnceInParts(body: string) {
  const runs = bodyParses(body);
  expect(runs.length).toBeGreaterThan(1);
  expect(runs.join("")).toBe(body);
  expect(parsedTexts().every((text) => text.length < body.length)).toBe(true);
}

function openElement(element: IndexedElement, editing: boolean) {
  return render(
    <TooltipProvider>
      <DndContext>
        <NoteEditingSwitch.Provider value={editing}>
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
}

/** Lets the element's reads and effects land. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

beforeEach(() => {
  vi.mocked(parseReadingSyntax).mockClear();
  vi.mocked(fromMarkdown).mockClear();
});

describe("the parses of a body on opening its element (SPEC_READING_MODE.md, Ч0.5, Ч0.7)", () => {
  it("parses a body with wikilinks once in the reading surface: the body as written, in parts", async () => {
    const body = articleBody("reading", (index) => `![[reading (image ${index}).jpg]]`);
    const { container } = openElement(elementOf("Elements/Reading", body), false);
    await settle();
    expect(container.querySelectorAll("[data-article-body] img").length).toBe(12);
    expectParsedOnceInParts(body);
  });

  it("parses a body without wikilinks once in the reading surface, in parts", async () => {
    const body = articleBody("plain", (index) => `![](plain-image-${index}.jpg)`);
    openElement(elementOf("Elements/Plain", body), false);
    await settle();
    expectParsedOnceInParts(body);
  });

  it("parses the body once for the element that opens in the editor", async () => {
    const body = articleBody("editing", (index) => `![[editing (image ${index}).jpg]]`);
    const element = elementOf("Elements/Editing", body);
    vi.mocked(beginNoteEdit).mockImplementation(async () => element);
    vi.mocked(noteBodyState).mockImplementation(async () => ({ body, body_hash: "hash-0" }));
    const { container } = openElement(element, true);
    // The session opens on the backend's answer: the editor stands once
    // those promises have settled.
    await act(async () => {});
    if (!container.querySelector(".cm-content")) throw new Error("no editor once the session opened");
    await settle();
    expectParsedOnceInParts(body);
  });
});
