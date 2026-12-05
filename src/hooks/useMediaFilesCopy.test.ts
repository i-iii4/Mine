import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyMediaAssetToClipboard } from "@/lib/commands";
import { CLOUD_BADGE_DELAY_MS } from "@/lib/cloudContent";
import { useMediaFilesCopy } from "./useMediaFilesCopy";

vi.mock("@/lib/commands", () => ({
  copyMediaAssetToClipboard: vi.fn(),
}));

const copyMock = vi.mocked(copyMediaAssetToClipboard);

// Copy Media of the element menu copies every media file of the element, the
// media file's menu its one file, the same way (SPEC_MEDIA_ASSET_ACTIONS.md,
// «Copy Media»; SPEC_MENU_WINDOW.md, group А).
describe("useMediaFilesCopy", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    copyMock.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("copies the files in one go and closes the menu once they are copied", async () => {
    let finish: () => void = () => undefined;
    copyMock.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const onDone = vi.fn();
    const { result } = renderHook(() => useMediaFilesCopy(onDone));
    act(() => result.current.copy(["Media/a.jpg", "Media/b.mp4"]));
    expect(copyMock).toHaveBeenCalledWith(["Media/a.jpg", "Media/b.mp4"]);
    // Past the badge delay the menu says it waits for iCloud, with the count.
    act(() => {
      vi.advanceTimersByTime(CLOUD_BADGE_DELAY_MS);
    });
    expect(result.current.note).toEqual({ text: "Downloading 2 files from iCloud", tone: "waiting" });
    // The same files chosen again start no second copy.
    act(() => result.current.copy(["Media/a.jpg", "Media/b.mp4"]));
    expect(copyMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(result.current.note).toBeNull();
  });

  it("says why under the row when the copy fails, and nothing once the menu closed", async () => {
    copyMock.mockRejectedValueOnce({ kind: "media_not_found", media_ref: "Media/a.jpg" });
    const onDone = vi.fn();
    const { result } = renderHook(() => useMediaFilesCopy(onDone));
    await act(async () => {
      result.current.copy(["Media/a.jpg"]);
      await Promise.resolve();
    });
    expect(result.current.note?.tone).toBe("error");
    expect(onDone).not.toHaveBeenCalled();
    act(() => result.current.turn());
    expect(result.current.note).toBeNull();
  });
});
