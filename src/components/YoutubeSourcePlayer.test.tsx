import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { cancelSourceVideoDownload, sourceVideoDownloadStatus, startSourceVideoDownload, youtubePlayerUrl } from "@/lib/commands";
import { MENU_MODE_STORAGE_KEY } from "@/lib/menuMode";
import { resetMenuPanelSourceForTests } from "@/lib/menuPanelSource";
import { MENU_PANEL_TO_SOURCE_EVENT } from "@/lib/menuPanelProtocol";
import { parseYoutubeSource } from "@/lib/youtubeSource";
import { DeleteSourceVideoDialog, YoutubeSourcePlayer } from "./YoutubeSourcePlayer";

vi.mock("@/lib/commands", () => ({
  cancelSourceVideoDownload: vi.fn(async () => null),
  reportSourceVideoPointer: vi.fn(async () => undefined),
  sourceVideoDownloadStatus: vi.fn(async () => null),
  startSourceVideoDownload: vi.fn(async () => null),
  youtubePlayerUrl: vi.fn(async () => "http://localhost:4321/youtube/9KDDhAOyv9k"),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
}));

const VIDEO = "9KDDhAOyv9k";
const SOURCE_URL = `https://www.youtube.com/watch?v=${VIDEO}`;

function renderPlayer() {
  const source = parseYoutubeSource(SOURCE_URL);
  if (!source) throw new Error("The test source must be a YouTube video");
  return render(
    <YoutubeSourcePlayer
      slug="film"
      source={source}
      poster={null}
      title="Film"
      onDelete={vi.fn(async () => {})}
      onDownloaded={vi.fn(async () => {})}
    />,
  );
}

describe("YoutubeSourcePlayer", () => {
  beforeEach(() => {
    vi.mocked(sourceVideoDownloadStatus).mockReset();
  });

  it("shows why a download failed while the element was closed (Г4.4)", async () => {
    // The failure event fired with no player mounted; the shell still holds it.
    const message = "Could not download the video.";
    vi.mocked(sourceVideoDownloadStatus).mockResolvedValue({ state: "failed", message });
    renderPlayer();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(/Download failed/)).toBeNull();
    expect(sourceVideoDownloadStatus).toHaveBeenCalledWith("film", VIDEO);
  });

  // Decision of 14.10.2026: a failed download is offered again in place.
  it("tries a failed download again from its row", async () => {
    vi.mocked(sourceVideoDownloadStatus).mockResolvedValue({
      state: "failed",
      message: "YouTube refused the download. Try again later.",
    });
    renderPlayer();
    expect(await screen.findByText("YouTube refused the download. Try again later.")).toBeInTheDocument();
    vi.mocked(startSourceVideoDownload).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(startSourceVideoDownload).toHaveBeenCalledWith("film", SOURCE_URL);
    expect(screen.getByText("Preparing…")).toBeInTheDocument();
  });

  it("keeps a newer event over a stored state that answers after it", async () => {
    let answer!: (status: { state: "failed"; message: string }) => void;
    vi.mocked(sourceVideoDownloadStatus).mockImplementation(
      () => new Promise((resolve) => { answer = resolve; }),
    );
    renderPlayer();
    // A retry started elsewhere reports progress before the old failure answers.
    await act(async () => {
      window.dispatchEvent(new CustomEvent("source-video-download", {
        detail: { payload: { slug: "film", video_id: VIDEO, state: "downloading", percent: 10 } },
      }));
    });
    await act(async () => answer({ state: "failed", message: "Old failure." }));
    expect(screen.getByText("Downloading 10%")).toBeInTheDocument();
    expect(screen.queryByText(/Old failure/)).toBeNull();
  });

  it.each([
    ["finished", { state: "done" } as const],
    ["cancelled", { state: "cancelled" } as const],
    // The element vanished meanwhile: the video is kept for the next opening.
    ["was kept for the next opening", { state: "kept" } as const],
  ])("shows nothing for a download that %s while the element was closed", async (_case, status) => {
    vi.mocked(sourceVideoDownloadStatus).mockResolvedValue(status);
    const { container } = renderPlayer();
    await act(async () => {});
    expect(container.querySelector("[data-source-video-download]")).toBeNull();
  });
});

// SPEC_MEDIA_ASSET_ACTIONS.md, «Download Media»; SPEC_MENU_WINDOW.md, МО33:
// the menu a right click in the player frame opens is in the menu panel,
// and its choice reaches the page that starts the download.
describe("YoutubeSourcePlayer's menu in the menu panel", () => {
  beforeEach(() => {
    vi.mocked(sourceVideoDownloadStatus).mockReset();
    vi.mocked(sourceVideoDownloadStatus).mockResolvedValue(null);
    vi.mocked(startSourceVideoDownload).mockClear();
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(command === "menu_panel_close" ? { closed: true, key_returned: true } : null));
    window.localStorage.setItem(MENU_MODE_STORAGE_KEY, "window");
    resetMenuPanelSourceForTests(true);
  });

  afterEach(() => {
    window.localStorage.removeItem(MENU_MODE_STORAGE_KEY);
    resetMenuPanelSourceForTests();
  });

  it("starts Download Media chosen in the panel after a right click in the frame", async () => {
    renderPlayer();
    await act(async () => {});
    // The shell's word of a right click inside the frame, at a point on it.
    await act(async () => {
      window.dispatchEvent(new CustomEvent("source-video-context-menu", {
        detail: { payload: { x: 0, y: 0 } },
      }));
    });
    const opened = vi.mocked(invoke).mock.calls.filter(([command]) => command === "menu_panel_open");
    expect(opened).toHaveLength(1);
    act(() => {
      const payload = { menu: 1, seq: 1, body: { kind: "action", request: 1, action: { kind: "run", id: "download" } } };
      window.dispatchEvent(new CustomEvent(MENU_PANEL_TO_SOURCE_EVENT, { detail: { event: MENU_PANEL_TO_SOURCE_EVENT, payload } }));
    });
    await waitFor(() => expect(startSourceVideoDownload).toHaveBeenCalledWith("film", SOURCE_URL));
    expect(screen.getByText("Preparing…")).toBeInTheDocument();
  });
});

describe("DeleteSourceVideoDialog", () => {
  // DESIGN_SYSTEM.md, «Тексты окон»: the link and the poster leave the
  // element for good; the poster file goes to the Trash unless it is shared.
  it("says what leaves the element for good and where the poster goes", () => {
    render(<DeleteSourceVideoDialog open onOpenChange={vi.fn()} onDelete={vi.fn(async () => {})} />);

    const dialog = screen.getByRole("alertdialog", { name: "Delete embed from element?" });
    expect(dialog).toHaveAccessibleDescription(
      "The video link and its poster are removed from this element and cannot be restored. The poster file goes to the Trash unless another element uses it.",
    );
  });

  // SPEC_DEEP_AUDIT.md, Е6.8: the poster shown while the player loads.
  it("shows no broken-image icon for a poster whose file will not load", async () => {
    vi.mocked(youtubePlayerUrl).mockImplementationOnce(() => new Promise<string>(() => {}));
    const source = parseYoutubeSource(SOURCE_URL);
    if (!source) throw new Error("The test source must be a YouTube video");
    const { container } = render(
      <YoutubeSourcePlayer
        slug="film"
        source={source}
        poster="asset://localhost/Media/film.jpg"
        title="Film"
        onDelete={vi.fn(async () => {})}
        onDownloaded={vi.fn(async () => {})}
      />,
    );
    const poster = container.querySelector("img") as HTMLImageElement;
    expect(poster).not.toBeNull();
    fireEvent.error(poster);
    expect(container.querySelector("img")).toBeNull();
  });

  // SPEC_NOTE_BODY_CONTENT.md, МТ11.7: the shell keeps a download by its
  // element and its video, and the player follows the download of its own
  // video, wherever it stands.
  it("follows the download of its own video at a line of the text, and of no other video of the element", async () => {
    vi.mocked(sourceVideoDownloadStatus).mockReset();
    vi.mocked(sourceVideoDownloadStatus).mockResolvedValue(null);
    vi.mocked(cancelSourceVideoDownload).mockClear();
    const source = parseYoutubeSource(SOURCE_URL);
    if (!source) throw new Error("The test source must be a YouTube video");
    const onDownloaded = vi.fn(async () => {});
    const { container } = render(
      <YoutubeSourcePlayer
        slug="article"
        source={source}
        poster={null}
        title="Article"
        placement="body"
        onDelete={vi.fn(async () => {})}
        onDownloaded={onDownloaded}
      />,
    );
    await act(async () => {});
    expect(sourceVideoDownloadStatus).toHaveBeenCalledWith("article", VIDEO);
    const send = (payload: Record<string, unknown>) => act(() => {
      window.dispatchEvent(new CustomEvent("source-video-download", { detail: { payload } }));
    });
    // Another video of the same article downloads and finishes: nothing here.
    send({ slug: "article", video_id: "dQw4w9WgXcQ", state: "downloading", percent: 80 });
    send({ slug: "article", video_id: "dQw4w9WgXcQ", state: "done" });
    expect(container.querySelector("[data-source-video-download]")).toBeNull();
    expect(onDownloaded).not.toHaveBeenCalled();
    // Its own video: the row under it, its Cancel, the reload at the end.
    send({ slug: "article", video_id: VIDEO, state: "downloading", percent: 30 });
    expect(screen.getByText("Downloading 30%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancelSourceVideoDownload).toHaveBeenCalledWith("article", VIDEO);
    send({ slug: "article", video_id: VIDEO, state: "done" });
    await waitFor(() => expect(onDownloaded).toHaveBeenCalledTimes(1));
  });
});
