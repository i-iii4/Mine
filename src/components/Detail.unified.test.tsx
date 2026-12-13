import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Detail } from "./Detail";
import { getElement } from "@/lib/commands";
import { indexedElement } from "@/test/elements";
import type { IndexedElement } from "@/types";

// One content, one look (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1, ОЭ9): the open
// element draws a note's text whatever its kind, its file and its address say.
// The same text gives the same column.

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => {}) }));

vi.mock("./ArticleAudioControls", () => ({
  ArticleAudioControls: () => <div data-testid="article-audio-controls" />,
}));

// The reading surface: the first frame of every element.
vi.mock("./editing/noteEditingSwitch", async () => {
  const { createContext } = await import("react");
  return { NoteEditingSwitch: createContext(false) };
});

vi.mock("@/lib/commands", () => ({
  armMediaFileDrag: vi.fn(async () => undefined),
  getElement: vi.fn(),
  copyMediaAssetToClipboard: vi.fn(),
  prepareDeleteMediaAsset: vi.fn(),
  resolveNoteLink: vi.fn(async () => null),
  icloudDownloadProgress: vi.fn(async () => ({ status: "unknown", percent: null })),
  youtubePlayerUrl: vi.fn(async () => null),
  reportSourceVideoPointer: vi.fn(async () => undefined),
  startSourceVideoDownload: vi.fn(async () => null),
  cancelSourceVideoDownload: vi.fn(async () => null),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
}));

beforeEach(() => {
  vi.mocked(getElement).mockReset();
  vi.mocked(getElement).mockResolvedValue(null);
});

function column(note: IndexedElement): string {
  const { container, unmount } = render(
    <Detail
      element={note}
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
    />,
  );
  // The ids a menu's trigger gets are counted per render, not content.
  const html = container.querySelector("[data-detail-article-column]")!.outerHTML.replace(/id="radix-[^"]*"/g, 'id="radix"');
  unmount();
  return html;
}

/** Every record the same text may come with: each kind, with the file the
 *  text names and without it, with an address and without it. */
function records(body: string, file: string | null): IndexedElement[] {
  const kinds = ["article", "media", "link"] as const;
  const files = file === null ? [null] : [null, file];
  const urls = [null, "https://example.com/page"];
  return kinds.flatMap((element_kind) => files.flatMap((media_file) => urls.map((url) => indexedElement({
    slug: "Elements/Note",
    element_kind,
    media_file,
    media_file_origin: media_file === null ? null : "body",
    url,
    body,
  }))));
}

describe("one content, one look (ОЭ1, ОЭ9)", () => {
  it.each([
    ["a lone picture", "![[photo.jpg]]\n", "Media/photo.jpg"],
    ["a picture under a heading with text", "# Title\n\n![[photo.jpg]]\n\nText.\n", "Media/photo.jpg"],
    ["a file", "![[report.pdf]]\n", "Media/report.pdf"],
    ["an article", "# Title\n\nText.\n", null],
    ["an empty text", "", null],
  ])("draws %s with the same column whatever the record says", (_what, body, file) => {
    const [first, ...rest] = records(body, file).map(column);
    expect(first).toBeDefined();
    for (const html of rest) expect(html).toBe(first);
  });
});
