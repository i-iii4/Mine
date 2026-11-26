// What the shell learns of a right click inside the source video's frame
// (SPEC_MEDIA_ASSET_ACTIONS.md, «Меню видео источника»). The frame's own
// events never reach the page; the shell opens Mine's menu while the page
// says the pointer is over the frame. Events here are the ones WebKit sends
// the page in each case, as a WKWebView probe recorded them on 21.11.2026:
// the frame node's `pointerover` and `pointerout`, also under a still
// pointer as the page changes, and `contextmenu` for a click on the page.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import * as commands from "@/lib/commands";
import { parseYoutubeSource } from "@/lib/youtubeSource";
import { YoutubeSourcePlayer } from "./YoutubeSourcePlayer";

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

type Point = { x: number; y: number };
type Reports = Array<Array<unknown>>;

/** Whether the shell takes a right click at `point` for the video, from the
 *  reports the pages sent it, in order. */
function shellTakesForVideo(_point: Point, ...reports: Reports[]): boolean {
  const last = reports.flat().at(-1);
  return last?.[0] === true;
}

function pointerReports(module: typeof commands = commands): Reports {
  return vi.mocked(module.reportSourceVideoPointer).mock.calls;
}

function place(rect: { x: number; y: number; width: number; height: number }) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect(rect));
}

async function nextFrames() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function renderPlayer(Player: typeof YoutubeSourcePlayer = YoutubeSourcePlayer) {
  const source = parseYoutubeSource("https://www.youtube.com/watch?v=9KDDhAOyv9k");
  if (!source) throw new Error("The test source must be a YouTube video");
  const view = render(
    <Player slug="film" source={source} poster={null} title="Film" onDelete={vi.fn(async () => {})} onDownloaded={vi.fn(async () => {})} />,
  );
  const frame = await screen.findByTitle("Film on YouTube");
  await nextFrames();
  return { ...view, frame, surface: view.container.querySelector<HTMLElement>("[data-source-video-surface]")! };
}

describe("the pointer over the source video", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  // Defect 1 of the review of 21.11.2026: the video's rectangle stays under
  // an image preview, a dialog, the dimmed Peek backdrop or the element's
  // header, and a click on them opened the video's menu.
  it("is not over the video once something covers the frame, though the click is inside its rectangle", async () => {
    place({ x: 100, y: 50, width: 640, height: 360 });
    const { frame, unmount } = await renderPlayer();
    fireEvent.pointerOver(frame);
    fireEvent.pointerEnter(frame);
    await nextFrames();
    expect(shellTakesForVideo({ x: 300, y: 200 }, pointerReports())).toBe(true);
    // An image preview opens over the still pointer.
    const overlay = document.createElement("div");
    overlay.style.position = "fixed";
    document.body.append(overlay);
    fireEvent.pointerOut(frame, { relatedTarget: overlay });
    fireEvent.contextMenu(overlay, { clientX: 300, clientY: 200 });
    await nextFrames();
    expect(shellTakesForVideo({ x: 300, y: 200 }, pointerReports())).toBe(false);
    unmount();
  });

  it("is not over the video after a right click the page itself received", async () => {
    place({ x: 100, y: 50, width: 640, height: 360 });
    const { frame, unmount } = await renderPlayer();
    fireEvent.pointerOver(frame);
    await nextFrames();
    // The element's header over the scrolled video: WebKit's report of the
    // pointer leaving the frame is in flight, the page has the click.
    const header = document.createElement("header");
    document.body.append(header);
    fireEvent.contextMenu(header, { clientX: 300, clientY: 60 });
    await nextFrames();
    expect(shellTakesForVideo({ x: 300, y: 60 }, pointerReports())).toBe(false);
    unmount();
  });

  it("stays over the video while the page replays a click the shell reported in the frame", async () => {
    place({ x: 100, y: 50, width: 640, height: 360 });
    const { frame, unmount } = await renderPlayer();
    fireEvent.pointerOver(frame);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("source-video-context-menu", { detail: { payload: { x: 300, y: 200 } } }));
    });
    await nextFrames();
    expect(shellTakesForVideo({ x: 300, y: 200 }, pointerReports())).toBe(true);
    unmount();
    await nextFrames();
    expect(shellTakesForVideo({ x: 300, y: 200 }, pointerReports())).toBe(false);
  });

  // Defect 3: Peek grows its window by a transform, which no resize, scroll
  // or window event follows; the rectangle read halfway through stayed.
  it("is over the video where the frame ends up after a transform, not where it was halfway", async () => {
    // Halfway through the opening.
    place({ x: 130, y: 70, width: 576, height: 324 });
    const { frame, surface, unmount } = await renderPlayer();
    fireEvent.pointerOver(frame);
    fireEvent.pointerEnter(surface);
    fireEvent.pointerEnter(frame);
    await nextFrames();
    // Opened; the pointer moves within the frame to its top left corner.
    place({ x: 100, y: 50, width: 640, height: 360 });
    await nextFrames();
    expect(shellTakesForVideo({ x: 110, y: 60 }, pointerReports())).toBe(true);
    unmount();
  });

  // Defect 2: `location.reload()` (a font change, the error screen's
  // Reload) makes the tab's document again; the shell kept the old one's
  // report and took every click for the video.
  it("is not over the video in a document made again, before any player mounts", async () => {
    place({ x: 100, y: 50, width: 640, height: 360 });
    const { frame } = await renderPlayer();
    fireEvent.pointerOver(frame);
    fireEvent.pointerEnter(frame);
    await nextFrames();
    const before = [...pointerReports()];
    expect(shellTakesForVideo({ x: 300, y: 200 }, before)).toBe(true);
    // The document goes without unmounting anything, as a reload does.
    vi.resetModules();
    const fresh = await import("@/lib/commands");
    await import("./YoutubeSourcePlayer");
    await nextFrames();
    expect(shellTakesForVideo({ x: 300, y: 200 }, before, pointerReports(fresh))).toBe(false);
  });
});
