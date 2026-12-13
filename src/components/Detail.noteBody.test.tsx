import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Detail } from "./Detail";
import { DETAIL_CONTENT_MAX_WIDTH_PX } from "@/lib/detailLayout";
import { cancelSourceVideoDownload, getElement, resolveNoteLink, sourceVideoDownloadStatus, startSourceVideoDownload, youtubePlayerUrl } from "@/lib/commands";
import { indexedElement } from "@/test/elements";
import type { IndexedElement, MediaAssetRef } from "@/types";

// The open element of a note whose media stand in its text
// (SPEC_NOTE_BODY_CONTENT.md, часть Ч3): the main media file named by the
// text's only embed (МТ2.5, МТ2.6), a link's page picture under its title
// (МТ3.4), and the player of a YouTube line at the line (МТ11.3, МТ11.5).
// Tests МТ-Т10 and МТ-Т17; the editor's side of МТ-Т17 is in
// `editing/youtubeLine.test.tsx`.

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

const writeText = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText }));

vi.mock("./ArticleAudioControls", () => ({
  ArticleAudioControls: () => <div data-testid="article-audio-controls" />,
}));

// The reading surface; the editor's own test turns the editor on.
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
  youtubePlayerUrl: vi.fn(),
  reportSourceVideoPointer: vi.fn(async () => undefined),
  startSourceVideoDownload: vi.fn(async () => null),
  cancelSourceVideoDownload: vi.fn(async () => null),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
}));

const FILM = "9KDDhAOyv9k";
const TALK = "dQw4w9WgXcQ";
const FILM_URL = `https://www.youtube.com/watch?v=${FILM}`;
const TALK_URL = `https://www.youtube.com/watch?v=${TALK}`;

function element(overrides: Partial<IndexedElement> = {}): IndexedElement {
  return indexedElement({ id: 1, slug: "Elements/Note", element_kind: "article", url: null, body: "", ...overrides });
}

function open(note: IndexedElement, extra: Partial<Parameters<typeof Detail>[0]> = {}) {
  return render(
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
      {...extra}
    />,
  );
}

const players = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-youtube-source-player]")];
const menuRows = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

/** The asset `Remove from Element` of the medium's menu names. */
async function removedAsset(note: IndexedElement) {
  const onRemoveMediaAssetFromElement = vi.fn(async (_asset: MediaAssetRef) => undefined);
  const view = open(note, { onRemoveMediaAssetFromElement });
  // A picture opens its menu by the ellipsis; a video, whose own controls
  // stand under the pointer, only by a right click.
  const trigger = view.container.querySelector("[data-detail-media-more-button]");
  if (trigger) {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
  } else {
    const frame = view.container.querySelector("[data-media-asset-ref]");
    if (!frame) throw new Error("the medium has no menu");
    fireEvent.contextMenu(frame, { clientX: 40, clientY: 40 });
  }
  fireEvent.click(within(await screen.findByRole("menu")).getByText("Remove from Element"));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove from Element" }));
  await waitFor(() => expect(onRemoveMediaAssetFromElement).toHaveBeenCalled());
  return { asset: onRemoveMediaAssetFromElement.mock.calls[0]?.[0], view };
}

beforeEach(() => {
  vi.mocked(getElement).mockReset();
  vi.mocked(getElement).mockResolvedValue(null);
  vi.mocked(resolveNoteLink).mockReset();
  vi.mocked(resolveNoteLink).mockResolvedValue(null);
  vi.mocked(youtubePlayerUrl).mockReset();
  vi.mocked(youtubePlayerUrl).mockImplementation(async (sourceUrl) => `http://localhost:4321/youtube/${new URL(sourceUrl).searchParams.get("v")}`);
  vi.mocked(sourceVideoDownloadStatus).mockReset();
  vi.mocked(sourceVideoDownloadStatus).mockResolvedValue(null);
  vi.mocked(startSourceVideoDownload).mockClear();
  vi.mocked(cancelSourceVideoDownload).mockClear();
  writeText.mockClear();
});

describe("the main media file named by the text (МТ2.5, МТ2.6, МТ-Т10)", () => {
  // The index's preview of the picture, as both forms of the note have it.
  const photoManifest = JSON.stringify({
    kind: "image",
    primary_preview_path: "Elements/Note.jpg",
    tiles: [{ source_path: "Media/photo.jpg", preview_path: "Elements/Note.preview-1.jpg", width: 800, height: 600, is_video: false, is_video_poster: false }],
    overflow_count: 0,
  });
  const pictureOfProperty = element({ element_kind: "media", media_file: "Media/photo.jpg", media_file_origin: "property", body: "", preview_manifest: photoManifest });
  const pictureOfText = element({ element_kind: "media", media_file: "Media/photo.jpg", media_file_origin: "body", body: "![[photo.jpg]]\n", preview_manifest: photoManifest });

  it("draws a picture named by the text's only embed once, as the picture of the `file` property, in the text (ОЭ5)", () => {
    const before = open(pictureOfProperty);
    const beforeSources = [...before.container.querySelectorAll("img")].map((image) => image.getAttribute("src"));
    before.unmount();
    const { container } = open(pictureOfText);
    expect([...container.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual(beforeSources);
    expect(container.querySelectorAll("[data-detail-image]")).toHaveLength(1);
    expect(container.querySelector("[data-article-body]")!.contains(container.querySelector("[data-detail-image]"))).toBe(true);
  });

  it("addresses the picture's actions to the `file` property in a note of the form before", async () => {
    const { asset } = await removedAsset(pictureOfProperty);
    expect(asset).toEqual(expect.objectContaining({ media_ref: "Media/photo.jpg", reference_kind: "frontmatter_file", occurrence_index: null }));
  });

  it("addresses the picture's actions to the embed of the text, the body's first `![`", async () => {
    const { asset } = await removedAsset(pictureOfText);
    expect(asset).toEqual(expect.objectContaining({ media_ref: "Media/photo.jpg", media_kind: "image", reference_kind: "body_embed", occurrence_index: 0 }));
  });

  it("counts a YouTube line before the embed: the picture is the body's second `![` (МТ2.9)", async () => {
    const { asset } = await removedAsset({ ...pictureOfText, body: `![](${FILM_URL})\n\n![[photo.jpg]]\n` });
    expect(asset).toEqual(expect.objectContaining({ reference_kind: "body_embed", occurrence_index: 1 }));
  });

  it("draws the player of a YouTube line and the picture once each, where their lines stand (МТ2.9, МТ11.3; SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1)", () => {
    const note = { ...pictureOfText, width: 400, height: 300, body: `![](${FILM_URL})\n\n![[photo.jpg]]\n` };
    const { container } = open(note);
    expect(container.querySelectorAll("[data-detail-image]")).toHaveLength(1);
    const [player] = players(container);
    expect(players(container)).toHaveLength(1);
    const article = container.querySelector("[data-article-body]")!;
    expect(article.contains(player!)).toBe(true);
    expect(article.contains(container.querySelector("[data-detail-image]"))).toBe(true);
    // The player's line stands first in the text: the player stands above the picture.
    expect(player!.compareDocumentPosition(container.querySelector("[data-detail-image]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The column is the text's for every element (Р1, ОВ1).
    expect(container.querySelector("[data-detail-content-width]")).toHaveAttribute("data-detail-content-width", String(DETAIL_CONTENT_MAX_WIDTH_PX));
  });

  const clipManifest = JSON.stringify({
    kind: "video_poster",
    tiles: [{ source_path: "Media/clip.mp4", width: 1080, height: 1920, is_video: true, is_video_poster: false }],
    overflow_count: 0,
  });

  it("draws a video named by the text's only embed once, in the text, in the reading column (ОЭ1, ОВ1)", () => {
    const clip = element({ element_kind: "media", media_file: "Media/clip.mp4", media_file_origin: "body", body: "![[clip.mp4]]\n", preview_manifest: clipManifest });
    const { container } = open(clip);
    expect(container.querySelectorAll("[data-detail-video] video")).toHaveLength(1);
    expect(container.querySelector("[data-article-body]")!.contains(container.querySelector("[data-detail-video]"))).toBe(true);
    expect(container.querySelector("[data-detail-content-width]")).toHaveAttribute("data-detail-content-width", String(DETAIL_CONTENT_MAX_WIDTH_PX));
  });

  it("addresses the video's actions to the embed of the text", async () => {
    const clip = element({ element_kind: "media", media_file: "Media/clip.mp4", media_file_origin: "body", body: "![[clip.mp4]]\n", preview_manifest: clipManifest });
    const { asset } = await removedAsset(clip);
    expect(asset).toEqual(expect.objectContaining({ media_ref: "Media/clip.mp4", media_kind: "video", reference_kind: "body_embed", occurrence_index: 0 }));
  });

  it("draws a video named by `file` and by the same embed once, by its embed, and addresses the embed (МТ6.3; ОЭ5)", async () => {
    const clip = element({ element_kind: "media", media_file: "Media/clip.mp4", media_file_origin: "property", body: "![[clip.mp4]]\n", preview_manifest: clipManifest });
    const { asset, view } = await removedAsset(clip);
    expect(view.container.querySelectorAll("[data-detail-video] video")).toHaveLength(1);
    expect(view.container.querySelector("[data-pending-part]")).toBeNull();
    // The core takes the property with the last embed of its file.
    expect(asset).toEqual(expect.objectContaining({ media_ref: "Media/clip.mp4", reference_kind: "body_embed", occurrence_index: 0 }));
  });

  // A ten-minute 1080p video named by the text's only embed, as the note
  // `Онтология за десять минут.md` of 05.12.2026 has it: the open element
  // plays the file from its own address however long it takes to start, and
  // never swaps it for a read into memory, which the app's CSP refuses
  // (`connect-src` falls back to `'self'`, `media-src` has no `blob:`).
  it("plays a long video of the text from its file while it loads and after an error", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    vi.useFakeTimers();
    try {
      const film = element({
        slug: "Elements/Онтология за десять минут",
        element_kind: "media",
        media_file: "Media/Онтология за десять минут.mp4",
        media_file_origin: "body",
        width: 1920,
        height: 1080,
        body: "![[Онтология за десять минут.mp4]]",
        preview_manifest: JSON.stringify({
          kind: "video_poster",
          tiles: [{ source_path: "Media/Онтология за десять минут.mp4", width: 1920, height: 1080, is_video: true, is_video_poster: true }],
          overflow_count: 0,
        }),
        feed_playback: JSON.stringify({ kind: "single_video", source_path: "Media/Онтология за десять минут.mp4", poster_preview_path: "Elements/Онтология за десять минут.jpg", width: 1920, height: 1080, container: "mp4", profile: "heavy" }),
      });
      const { container } = open(film);
      const source = "asset://localhost//vault/Media/Онтология за десять минут.mp4";
      const video = () => container.querySelector<HTMLVideoElement>("[data-detail-video] video");
      expect(video()).toHaveAttribute("src", source);

      // No first frame for ten seconds: the file keeps loading where it is.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(video()).toHaveAttribute("src", source);

      // A playback error leaves the file's address for the player's own state.
      fireEvent.error(video()!);
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(video()).toHaveAttribute("src", source);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      fetchSpy.mockRestore();
    }
  });
});

describe("a link with a title (МТ3.4)", () => {
  it("shows the page picture under the title, in the text", () => {
    const { container } = open(element({
      url: "https://example.com/research",
      display_title: "Research",
      content_heading: "Research",
      body: "# Research\n\n![[Research.jpg]]\n",
    }));
    const article = container.querySelector<HTMLElement>("[data-article-body]")!;
    const heading = within(article).getByRole("heading", { level: 1, name: "Research" });
    const picture = article.querySelector("img")!;
    expect(picture.getAttribute("src")).toContain("Research.jpg");
    expect(heading.compareDocumentPosition(picture) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelectorAll("img")).toHaveLength(1);
  });
});

describe("a YouTube line of the text (МТ11.3, МТ-Т17)", () => {
  it("draws the player at the line, between the text before it and the text after it", async () => {
    const { container } = open(element({ body: `Before.\n\n![](${TALK_URL})\n\nAfter.` }));
    const [player] = players(container);
    expect(players(container)).toHaveLength(1);
    expect(player).toHaveAttribute("data-youtube-source-player", TALK);
    const article = container.querySelector("[data-article-body]")!;
    expect(article.contains(player!)).toBe(true);
    expect(screen.getByText("Before.").compareDocumentPosition(player!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(player!.compareDocumentPosition(screen.getByText("After.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No picture with the video's address is drawn in its place.
    expect(container.querySelector(`img[src="${TALK_URL}"]`)).toBeNull();
    await waitFor(() => expect(player!.querySelector("iframe")?.getAttribute("src")).toBe(`http://localhost:4321/youtube/${TALK}`));
  });

  it("stands as a row of the text's media at the column's width, with no space of its own under it", () => {
    const { container } = open(element({ body: `Before.\n\n![](${TALK_URL})\n\nAfter.` }));
    const player = players(container)[0]!;
    const frame = player.parentElement!;
    expect(frame).toHaveAttribute("data-detail-media-action-frame");
    expect(frame).toHaveClass("w-full");
    expect(frame.parentElement).toHaveAttribute("data-article-media-stack");
    expect(player).toHaveAttribute("data-youtube-player-placement", "body");
    expect(player).toHaveClass("w-full");
    expect(player).not.toHaveClass("mb-6");
    // The frame before the start is the frame of the player over the text.
    expect(player.querySelector("[data-source-video-surface]")).toHaveClass("aspect-video", "rounded-1", "bg-black");
  });

  // The width is a rule of the stylesheet, which jsdom does not lay out: the
  // rule is read. A row of a paragraph of media takes the width of what it
  // holds (`fit-content`); the player's row takes the column's, by a rule
  // that names the same frame and one thing more, so it wins over the row's.
  it("gives the player's row the column's width over the width of a picture's row", () => {
    const css = readFileSync("src/styles/global.css", "utf8");
    const row = "[data-article-media-stack] > [data-detail-media-action-frame]";
    const declarations = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      expect(start).toBeGreaterThan(-1);
      return css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start)).split(";").map((line) => line.trim()).filter(Boolean);
    };
    expect(declarations(row)).toContain("width: fit-content");
    expect(declarations(`${row}:has(> [data-youtube-source-player])`)).toEqual(["width: 100%"]);
    expect(css.indexOf(`${row}:has(> [data-youtube-source-player]) {`)).toBeGreaterThan(css.indexOf(`${row} {`));
  });

  it.each([
    ["youtu.be", `https://youtu.be/${TALK}`],
    ["shorts", `https://www.youtube.com/shorts/${TALK}`],
    ["embed", `https://www.youtube.com/embed/${TALK}`],
  ])("reads every form of the address: %s", (_form, address) => {
    const { container } = open(element({ body: `![](${address})` }));
    expect(players(container).map((player) => player.dataset.youtubeSourcePlayer)).toEqual([TALK]);
  });

  it("leaves an ordinary link and a bare address links", () => {
    const { container } = open(element({ body: `See [the talk](${TALK_URL}).\n\n${TALK_URL}` }));
    expect(players(container)).toHaveLength(0);
    expect(screen.getByRole("link", { name: "the talk" })).toBeInTheDocument();
  });

  it("draws one player per line of an article with several videos, a repeated video at each of its lines", () => {
    const { container } = open(element({ body: `![](${TALK_URL})\n\nBetween.\n\n![](${FILM_URL})\n\n![](${TALK_URL})` }));
    expect(players(container).map((player) => player.dataset.youtubeSourcePlayer)).toEqual([TALK, FILM, TALK]);
  });

  it("draws one player for a note saved from a YouTube page: at the line under the title, none over the text", () => {
    const { container } = open(element({
      url: FILM_URL,
      thumbnail: "Media/film.jpg",
      display_title: "Film",
      content_heading: "Film",
      body: `# Film\n\n![](${FILM_URL})\n\n**0:04** · Transcript.`,
    }));
    const all = players(container);
    expect(all).toHaveLength(1);
    const article = container.querySelector<HTMLElement>("[data-article-body]")!;
    expect(article.contains(all[0]!)).toBe(true);
    const heading = within(article).getByRole("heading", { level: 1, name: "Film" });
    expect(heading.compareDocumentPosition(all[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(all[0]).toHaveAttribute("data-youtube-player-placement", "body");
  });

  it("draws the player of a note of the form before, whose text has no line, under its heading, where the conversion puts the line (ОЭ5)", () => {
    const { container } = open(element({ url: FILM_URL, thumbnail: "Media/film.jpg", body: "# Film\n\n**0:04** · Transcript." }));
    const all = players(container);
    expect(all).toHaveLength(1);
    const article = container.querySelector<HTMLElement>("[data-article-body]")!;
    expect(article.contains(all[0]!)).toBe(true);
    expect(all[0]!.closest("[data-pending-part='youtube_line']")).not.toBeNull();
    const heading = within(article).getByRole("heading", { level: 1, name: "Film" });
    expect(heading.compareDocumentPosition(all[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(all[0]!.compareDocumentPosition(within(article).getByText("0:04")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(all[0]).toHaveAttribute("data-youtube-player-placement", "body");
  });

  it("draws the player of `url` first in the text when the text's line is another video (ОЭ5)", () => {
    const { container } = open(element({ url: FILM_URL, body: `Text.\n\n![](${TALK_URL})` }));
    expect(players(container).map((player) => [player.dataset.youtubeSourcePlayer, player.dataset.youtubePlayerPlacement]))
      .toEqual([[FILM, "body"], [TALK, "body"]]);
  });

  it("draws the player of a link whose text is the line alone, and nothing else of the link's page", () => {
    const { container } = open(element({ element_kind: "link", url: FILM_URL, thumbnail: "Media/film.jpg", body: `![](${FILM_URL})\n` }));
    expect(players(container).map((player) => player.dataset.youtubePlayerPlacement)).toEqual(["body"]);
    expect(container.querySelector("[data-detail-link-picture]")).toBeNull();
  });

  it("draws a note of the line alone, without `url`, as its player", () => {
    const { container } = open(element({ body: `![](${TALK_URL})\n` }));
    expect(players(container)).toHaveLength(1);
  });
});

// A note embed draws its note as the feed draws an element
// (SPEC_READING_MODE.md, Ч11), never as a text: a YouTube line of the embedded
// note has no place there, and no picture with the video's address is asked
// for. The feed does not change in this part.
describe("a note embed whose note has a YouTube line (МТ11.1)", () => {
  it("draws the note's element, with no picture of the video's address and no player of it", async () => {
    vi.mocked(resolveNoteLink).mockResolvedValue("Elements/Inner");
    vi.mocked(getElement).mockImplementation(async (slug) => (slug === "Elements/Inner"
      ? element({ id: 2, slug: "Elements/Inner", display_title: "Inner", body: `Words of the inner note.\n\n![](${TALK_URL})` })
      : null));
    const { container } = open(element({ body: "Before.\n\n![[Inner]]\n\nAfter." }));
    const embed = await waitFor(() => {
      const found = container.querySelector<HTMLElement>("[data-note-embed='found']");
      if (!found) throw new Error("the embed's element is not drawn yet");
      return found;
    });
    expect(within(embed).getByText(/Words of the inner note\./)).toBeInTheDocument();
    expect(embed.textContent).not.toContain("youtube.com");
    expect(container.querySelector("[data-note-embed] [data-youtube-source-player]")).toBeNull();
    expect([...container.querySelectorAll("img")].filter((image) => image.getAttribute("src")?.includes("youtube.com"))).toEqual([]);
    expect(youtubePlayerUrl).not.toHaveBeenCalled();
  });
});

describe("the cover of a video (МТ11.5)", () => {
  /** The cover the player shows until its page is ready. */
  function covers(note: IndexedElement) {
    vi.mocked(youtubePlayerUrl).mockImplementation(() => new Promise(() => undefined));
    const { container } = open(note);
    return players(container).map((player) => player.querySelector("img")?.getAttribute("src") ?? null);
  }

  it("is the cover file saved for the video", () => {
    const [cover] = covers(element({ body: `![](${TALK_URL})`, video_covers: { [TALK]: `Media/Note (poster ${TALK}).jpg` } }));
    expect(cover).toContain("/vault/Media/Note");
    expect(decodeURIComponent(cover ?? "")).toContain(`(poster ${TALK}).jpg`);
  });

  it("is `thumbnail` for the line of the video of `url`, and never for another video", () => {
    const [film, talk] = covers(element({ url: FILM_URL, thumbnail: "Media/film.jpg", body: `![](${FILM_URL})\n\n![](${TALK_URL})` }));
    expect(film).toContain("/vault/Media/film.jpg");
    expect(talk).toBe(`https://i.ytimg.com/vi/${TALK}/hqdefault.jpg`);
  });

  it("is the cover's address on YouTube for a video with no saved cover", () => {
    expect(covers(element({ body: `![](${TALK_URL})` }))).toEqual([`https://i.ytimg.com/vi/${TALK}/hqdefault.jpg`]);
  });

  it("follows the same rule over the text", () => {
    expect(covers(element({ url: FILM_URL, thumbnail: "Media/film.jpg", body: "Transcript." }))[0]).toContain("/vault/Media/film.jpg");
    expect(covers(element({ url: FILM_URL, body: "Transcript." }))).toEqual([`https://i.ytimg.com/vi/${FILM}/hqdefault.jpg`]);
  });
});

describe("the actions of a line's player (МТ11.7, МТ-Т17, МТ-Т18)", () => {
  const ALL_ROWS = ["Open Original", "Copy Link", "Download Media", "Delete Embed"];
  const sendDownload = (payload: Record<string, unknown>) => act(() => {
    window.dispatchEvent(new CustomEvent("source-video-download", { detail: { payload } }));
  });
  const playerOf = (container: HTMLElement, video: string) =>
    players(container).filter((player) => player.dataset.youtubeSourcePlayer === video);

  /** Open the menu of a player and choose `row`. */
  async function choose(player: HTMLElement, row: string) {
    fireEvent.contextMenu(player.querySelector("[data-source-video-surface]")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: row }));
  }

  it("acts on the video of the line, not on the element's `url`", async () => {
    const onDeleteSourceVideo = vi.fn(async () => {});
    const { container } = open(element({ url: FILM_URL, body: `Text.\n\n![](${TALK_URL})` }), { onDeleteSourceVideo });
    const talk = playerOf(container, TALK)[0]!;
    fireEvent.contextMenu(talk.querySelector("[data-source-video-surface]")!);
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Open Original" })).toBeInTheDocument());
    expect(menuRows()).toEqual(ALL_ROWS);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(TALK_URL));
    expect(within(talk).getByRole("link", { name: "Open Original" })).toHaveAttribute("href", TALK_URL);

    await choose(talk, "Download Media");
    await waitFor(() => expect(startSourceVideoDownload).toHaveBeenCalledWith("Elements/Note", TALK_URL));
    expect(startSourceVideoDownload).toHaveBeenCalledTimes(1);

    await choose(talk, "Delete Embed");
    const dialog = await screen.findByRole("alertdialog", { name: "Delete embed from element?" });
    expect(onDeleteSourceVideo).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete embed" }));
    await waitFor(() => expect(onDeleteSourceVideo).toHaveBeenCalledWith("Elements/Note", TALK));
    expect(onDeleteSourceVideo).toHaveBeenCalledTimes(1);
  });

  it("downloads two videos of one article side by side, each row under its own player", async () => {
    vi.mocked(sourceVideoDownloadStatus).mockImplementation(async (_slug, video) =>
      (video === FILM ? { state: "downloading", percent: 40 } : null));
    const onSourceVideoDownloaded = vi.fn(async () => {});
    const { container } = open(element({ body: `Intro.\n\n![](${FILM_URL})\n\nMiddle.\n\n![](${TALK_URL})` }), { onSourceVideoDownloaded });
    const [film, talk] = players(container);
    await waitFor(() => expect(within(film!).getByText("Downloading 40%")).toBeInTheDocument());
    expect(sourceVideoDownloadStatus).toHaveBeenCalledWith("Elements/Note", FILM);
    expect(sourceVideoDownloadStatus).toHaveBeenCalledWith("Elements/Note", TALK);
    expect(talk!.querySelector("[data-source-video-download]")).toBeNull();

    // The second video starts while the first one downloads.
    await choose(talk!, "Download Media");
    await waitFor(() => expect(startSourceVideoDownload).toHaveBeenCalledWith("Elements/Note", TALK_URL));
    expect(within(talk!).getByText("Preparing…")).toBeInTheDocument();
    expect(within(film!).getByText("Downloading 40%")).toBeInTheDocument();

    // Each event moves the row of its video only.
    sendDownload({ slug: "Elements/Note", video_id: TALK, state: "downloading", percent: 7 });
    sendDownload({ slug: "Elements/Note", video_id: FILM, state: "downloading", percent: 55 });
    expect(within(talk!).getByText("Downloading 7%")).toBeInTheDocument();
    expect(within(film!).getByText("Downloading 55%")).toBeInTheDocument();

    // Cancel under a player ends the download of its video.
    fireEvent.click(within(talk!).getByRole("button", { name: "Cancel" }));
    expect(cancelSourceVideoDownload).toHaveBeenCalledWith("Elements/Note", TALK);
    expect(cancelSourceVideoDownload).toHaveBeenCalledTimes(1);
    sendDownload({ slug: "Elements/Note", video_id: TALK, state: "cancelled" });
    expect(talk!.querySelector("[data-source-video-download]")).toBeNull();
    expect(within(film!).getByText("Downloading 55%")).toBeInTheDocument();

    // The first one ends: the element is read again, once.
    sendDownload({ slug: "Elements/Note", video_id: FILM, state: "done" });
    await waitFor(() => expect(onSourceVideoDownloaded).toHaveBeenCalledTimes(1));
  });

  it("shows one download under each place of a video that stands twice in the text", async () => {
    const { container } = open(element({ body: `![](${TALK_URL})\n\nBetween.\n\n![](https://youtu.be/${TALK})` }));
    const both = playerOf(container, TALK);
    expect(both).toHaveLength(2);
    await act(async () => {});
    sendDownload({ slug: "Elements/Note", video_id: TALK, state: "downloading", percent: 12 });
    for (const player of both) expect(within(player).getByText("Downloading 12%")).toBeInTheDocument();
    // While it runs, neither place offers a second download of the video.
    fireEvent.contextMenu(both[1]!.querySelector("[data-source-video-surface]")!);
    expect(await screen.findByRole("menuitem", { name: "Download Media" })).toHaveAttribute("data-disabled");
  });

  it("offers the line of the video of `url` the same actions, on that video", async () => {
    const onDeleteSourceVideo = vi.fn(async () => {});
    const { container } = open(element({ url: FILM_URL, body: `# Film\n\n![](${FILM_URL})` }), { onDeleteSourceVideo });
    const film = players(container)[0]!;
    fireEvent.contextMenu(film.querySelector("[data-source-video-surface]")!);
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Download Media" })).toBeInTheDocument());
    expect(menuRows()).toEqual(ALL_ROWS);
    fireEvent.click(screen.getByRole("menuitem", { name: "Download Media" }));
    await waitFor(() => expect(startSourceVideoDownload).toHaveBeenCalledWith("Elements/Note", FILM_URL));
    await choose(film, "Delete Embed");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete embed" }));
    await waitFor(() => expect(onDeleteSourceVideo).toHaveBeenCalledWith("Elements/Note", FILM));
  });

  it("offers a video of a note without `url` every action", async () => {
    const { container } = open(element({ body: `![](${TALK_URL})` }));
    fireEvent.contextMenu(players(container)[0]!.querySelector("[data-source-video-surface]")!);
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Open Original" })).toBeInTheDocument());
    expect(menuRows()).toEqual(ALL_ROWS);
    expect(sourceVideoDownloadStatus).toHaveBeenCalledWith("Elements/Note", TALK);
  });
});
