import { CLOUD_BADGE_DELAY_MS } from "@/lib/cloudContent";
import { formatBytes, formatBytesOf } from "@/lib/formatBytes";
import type { MediaCount, TransferSummary } from "../../lib/pageFiles.types";

// The progress of the media a Save downloads, on the bar that takes the Save
// button's place (SPEC_CLIPPER.md, «Ход скачивания на кнопке сохранения»).

/** What the bar says about the download, once it says anything. */
export type SaveDownload =
  /** The browser downloads; `total` is null while a size is unknown (Х2, Х3, Х5). */
  | { stage: "browser"; count: MediaCount; received: number; total: number | null }
  /** The helper downloads what the browser did not get; it reports no bytes (Х8). */
  | { stage: "helper"; count: MediaCount }
  /** The download is over and the helper writes the element (Х7). */
  | { stage: "finished" };

/**
 * How long a download runs before the bar names it: the delay of the waiting
 * badge, an indicator of the same kind. Shorter, the label flashes and reads
 * as noise; longer, silence looks broken (Х6).
 */
export const SAVE_DOWNLOAD_DELAY_MS = CLOUD_BADGE_DELAY_MS;

/** `video`, `2 videos`, `image`, `3 images`; `file` and `3 files` for a mixed or unknown set (Х4). */
export function mediaNoun(count: MediaCount): string {
  const noun = count.videos === count.files ? "video" : count.images === count.files ? "image" : "file";
  return count.files === 1 ? noun : `${count.files} ${noun}s`;
}

/** The label of the bar, or null when it has none (Х4, Х5, Х7, Х8). */
export function saveDownloadLabel(download: SaveDownload): string | null {
  if (download.stage === "finished") return null;
  const head = `Downloading ${mediaNoun(download.count)}`;
  if (download.stage === "helper") return head;
  const size = download.total === null ? formatBytes(download.received) : formatBytesOf(download.received, download.total);
  return `${head} · ${size}`;
}

/** The share of the bar, 0 to 100, or null for a bar without one (Х3, Х5, Х7). */
export function saveDownloadValue(download: SaveDownload): number | null {
  if (download.stage === "finished") return 100;
  if (download.stage === "helper" || download.total === null) return null;
  if (download.total === 0) return 100;
  return Math.min(100, (download.received / download.total) * 100);
}

/** What a reporter runs on; the browser's own by default, a test's under test. */
export interface ReporterClock {
  setTimeout(run: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
  frame(run: () => void): number;
  cancelFrame(frame: number): void;
}

const BROWSER_CLOCK: ReporterClock = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer),
  frame: (run) => requestAnimationFrame(run),
  cancelFrame: (frame) => cancelAnimationFrame(frame),
};

/** The download of one Save, from the start of its collection of files. */
export interface SaveDownloadReporter {
  /** The browser's progress so far (Х2). */
  transfer(summary: TransferSummary): void;
  /** The collection is over; with what the helper downloads itself (Х7, Х8). */
  collected(helper: MediaCount | null): void;
  /** The Save is over: the bar goes with the button's state. */
  stop(): void;
}

/**
 * Report the download of a Save to `show`: nothing for its first
 * SAVE_DOWNLOAD_DELAY_MS, so a quick Save looks as it always did, then the last
 * state at most once a frame (Х6). A download that ended before the delay is
 * never shown; one the helper continues is shown once the delay has passed.
 */
export function createSaveDownloadReporter(
  show: (download: SaveDownload | null) => void,
  clock: ReporterClock = BROWSER_CLOCK,
): SaveDownloadReporter {
  let latest: SaveDownload | null = null;
  let due = false;
  let shown = false;
  let stopped = false;
  let frame: number | null = null;

  const paint = () => {
    if (frame !== null) return;
    frame = clock.frame(() => {
      frame = null;
      if (!stopped) show(latest);
    });
  };
  const update = () => {
    if (!due || stopped || latest === null) return;
    if (!shown && latest.stage === "finished") return;
    shown = true;
    paint();
  };
  const timer = clock.setTimeout(() => {
    due = true;
    update();
  }, SAVE_DOWNLOAD_DELAY_MS);

  return {
    transfer(summary) {
      if (stopped || summary.files === 0) return;
      const { files, videos, images, received, total } = summary;
      latest = { stage: "browser", count: { files, videos, images }, received, total };
      update();
    },
    collected(helper) {
      if (stopped) return;
      latest = helper && helper.files > 0 ? { stage: "helper", count: helper } : { stage: "finished" };
      if (!shown && latest.stage === "finished") {
        clock.clearTimeout(timer);
        return;
      }
      update();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clock.clearTimeout(timer);
      if (frame !== null) clock.cancelFrame(frame);
      frame = null;
      if (shown) show(null);
    },
  };
}
