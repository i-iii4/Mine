import { describe, expect, it } from "vitest";
import { CLOUD_BADGE_DELAY_MS } from "@/lib/cloudContent";
import {
  createSaveDownloadReporter,
  mediaNoun,
  SAVE_DOWNLOAD_DELAY_MS,
  saveDownloadLabel,
  saveDownloadValue,
  type ReporterClock,
  type SaveDownload,
} from "./saveDownload";

// SPEC_CLIPPER.md, «Ход скачивания на кнопке сохранения», Х3 to Х8.

const TWO_VIDEOS = { files: 2, videos: 2, images: 0 };

describe("the label of the bar", () => {
  it("names one file by its kind and several by their count", () => {
    expect(mediaNoun({ files: 1, videos: 1, images: 0 })).toBe("video");
    expect(mediaNoun(TWO_VIDEOS)).toBe("2 videos");
    expect(mediaNoun({ files: 1, videos: 0, images: 1 })).toBe("image");
    expect(mediaNoun({ files: 3, videos: 0, images: 3 })).toBe("3 images");
    expect(mediaNoun({ files: 3, videos: 1, images: 2 })).toBe("3 files");
    expect(mediaNoun({ files: 2, videos: 1, images: 0 })).toBe("2 files");
    expect(mediaNoun({ files: 1, videos: 0, images: 0 })).toBe("file");
  });

  it("gives one sum of every file with its share while the total is known", () => {
    const download: SaveDownload = { stage: "browser", count: TWO_VIDEOS, received: 120_400_000, total: 289_100_000 };
    expect(saveDownloadLabel(download)).toBe("Downloading 2 videos · 120.4 of 289.1 MB");
    expect(saveDownloadValue(download)).toBeCloseTo(41.65, 2);
  });

  it("gives the bytes alone and no share while a size is unknown", () => {
    const download: SaveDownload = { stage: "browser", count: { files: 1, videos: 1, images: 0 }, received: 120_400_000, total: null };
    expect(saveDownloadLabel(download)).toBe("Downloading video · 120.4 MB");
    expect(saveDownloadValue(download)).toBeNull();
  });

  it("names what the helper downloads without bytes, and nothing once the download is over", () => {
    expect(saveDownloadLabel({ stage: "helper", count: { files: 1, videos: 1, images: 0 } })).toBe("Downloading video");
    expect(saveDownloadValue({ stage: "helper", count: { files: 1, videos: 1, images: 0 } })).toBeNull();
    expect(saveDownloadLabel({ stage: "finished" })).toBeNull();
    expect(saveDownloadValue({ stage: "finished" })).toBe(100);
  });
});

/** A clock a test moves by hand: timers by time, frames one by one. */
function manualClock() {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const frames = new Map<number, () => void>();
  let next = 1;
  const clock: ReporterClock = {
    setTimeout: (run, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, run });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (timer) => { timers.delete(timer as unknown as number); },
    frame: (run) => {
      const id = next++;
      frames.set(id, run);
      return id;
    },
    cancelFrame: (frame) => { frames.delete(frame); },
  };
  return {
    clock,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      }
    },
    paintFrame() {
      const due = [...frames.values()];
      frames.clear();
      due.forEach((run) => run());
    },
    framesWaiting: () => frames.size,
  };
}

const SUMMARY = { ...TWO_VIDEOS, received: 1_000_000, total: 289_100_000 };

describe("createSaveDownloadReporter", () => {
  it("waits as long as the waiting badge before it says anything (Х6)", () => {
    expect(SAVE_DOWNLOAD_DELAY_MS).toBe(CLOUD_BADGE_DELAY_MS);
    const time = manualClock();
    const shown: Array<SaveDownload | null> = [];
    const reporter = createSaveDownloadReporter((download) => shown.push(download), time.clock);
    reporter.transfer(SUMMARY);
    time.advance(SAVE_DOWNLOAD_DELAY_MS - 1);
    time.paintFrame();
    expect(shown).toEqual([]);
    time.advance(1);
    time.paintFrame();
    expect(shown).toEqual([{ stage: "browser", count: TWO_VIDEOS, received: 1_000_000, total: 289_100_000 }]);
  });

  it("never names a download shorter than its delay: the bar stays as it always was", () => {
    const time = manualClock();
    const shown: Array<SaveDownload | null> = [];
    const reporter = createSaveDownloadReporter((download) => shown.push(download), time.clock);
    reporter.transfer(SUMMARY);
    time.advance(1_000);
    reporter.collected(null);
    time.advance(10_000);
    time.paintFrame();
    reporter.stop();
    expect(shown).toEqual([]);
  });

  it("paints the last progress once a frame", () => {
    const time = manualClock();
    const shown: Array<SaveDownload | null> = [];
    const reporter = createSaveDownloadReporter((download) => shown.push(download), time.clock);
    time.advance(SAVE_DOWNLOAD_DELAY_MS);
    reporter.transfer(SUMMARY);
    reporter.transfer({ ...SUMMARY, received: 2_000_000 });
    reporter.transfer({ ...SUMMARY, received: 3_000_000 });
    expect(time.framesWaiting()).toBe(1);
    time.paintFrame();
    expect(shown).toEqual([{ stage: "browser", count: TWO_VIDEOS, received: 3_000_000, total: 289_100_000 }]);
  });

  it("keeps the bar full once a shown download is over (Х7), and lets it go with the Save", () => {
    const time = manualClock();
    const shown: Array<SaveDownload | null> = [];
    const reporter = createSaveDownloadReporter((download) => shown.push(download), time.clock);
    reporter.transfer(SUMMARY);
    time.advance(SAVE_DOWNLOAD_DELAY_MS);
    time.paintFrame();
    reporter.collected(null);
    time.paintFrame();
    expect(shown.at(-1)).toEqual({ stage: "finished" });
    reporter.stop();
    expect(shown.at(-1)).toBeNull();
  });

  it("names what the helper downloads once the delay has passed, even after a quick collection (Х8)", () => {
    const time = manualClock();
    const shown: Array<SaveDownload | null> = [];
    const reporter = createSaveDownloadReporter((download) => shown.push(download), time.clock);
    reporter.collected({ files: 1, videos: 1, images: 0 });
    time.paintFrame();
    expect(shown).toEqual([]);
    time.advance(SAVE_DOWNLOAD_DELAY_MS);
    time.paintFrame();
    expect(shown).toEqual([{ stage: "helper", count: { files: 1, videos: 1, images: 0 } }]);
  });

  it("says nothing of a collection without files", () => {
    const time = manualClock();
    const shown: Array<SaveDownload | null> = [];
    const reporter = createSaveDownloadReporter((download) => shown.push(download), time.clock);
    reporter.transfer({ files: 0, videos: 0, images: 0, received: 0, total: 0 });
    time.advance(SAVE_DOWNLOAD_DELAY_MS);
    time.paintFrame();
    expect(shown).toEqual([]);
  });
});
