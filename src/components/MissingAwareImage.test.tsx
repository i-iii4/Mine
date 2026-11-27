import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MAX_PREVIEW_MISSES } from "@/lib/previewMisses";
import { MissingAwareImage } from "./MissingAwareImage";

/// SPEC_THUMBNAILS.md, «Нет файла миниатюры»; SPEC_DEEP_AUDIT.md, Е6.8: a
/// picture whose file is not there is hidden, so the slot keeps its fill and
/// never shows WebKit's broken-image icon; once the element's preview is ready
/// the file is asked again.
describe("MissingAwareImage", () => {
  it("hides the picture whose file failed to load and tells the caller", () => {
    const onError = vi.fn();
    render(<MissingAwareImage src="asset://localhost/Media/photo.jpg" alt="Photo" onError={onError} />);
    fireEvent.error(screen.getByRole("img", { name: "Photo" }));
    expect(screen.queryByRole("img", { name: "Photo" })).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("asks the file again when the element's preview is ready", async () => {
    render(<MissingAwareImage src="asset://localhost/thumbs/note.webp" alt="Preview" slug="note" />);
    fireEvent.error(screen.getByRole("img", { name: "Preview" }));
    expect(screen.queryByRole("img", { name: "Preview" })).toBeNull();
    // Let the subscription to `thumb:updated` settle before the event.
    await act(async () => {});
    await act(async () => {
      window.dispatchEvent(new CustomEvent("thumb:updated", { detail: { payload: { slug: "note" } } }));
    });
    expect(await screen.findByRole("img", { name: "Preview" })).toHaveAttribute("src", "asset://localhost/thumbs/note.webp?retry=1");
  });

  /// SPEC_THUMBNAILS.md, «Предел повторов отсутствующего файла» (26.11.2026):
  /// an address whose file never comes is asked at most MAX_PREVIEW_MISSES
  /// times, however often the element's preview is announced; a picture
  /// mounted anew does not ask it either, a new address does.
  it("asks a missing file a bounded number of times, however often the preview is announced", async () => {
    const { unmount } = render(<MissingAwareImage src="asset://localhost/thumbs/Old/note.jpg" alt="Preview" slug="note" />);
    let asked = 0;
    for (let announcement = 0; announcement < 20; announcement += 1) {
      const picture = screen.queryByRole("img", { name: "Preview" });
      if (picture) {
        asked += 1;
        fireEvent.error(picture);
      }
      await act(async () => {});
      await act(async () => {
        window.dispatchEvent(new CustomEvent("thumb:updated", { detail: { payload: { slug: "note" } } }));
      });
    }
    expect(asked).toBe(MAX_PREVIEW_MISSES);
    unmount();

    render(<MissingAwareImage src="asset://localhost/thumbs/Old/note.jpg" alt="Again" slug="note" />);
    expect(screen.queryByRole("img", { name: "Again" })).toBeNull();
    render(<MissingAwareImage src="asset://localhost/thumbs/New/note.jpg" alt="Moved" slug="note" />);
    expect(screen.getByRole("img", { name: "Moved" })).toBeInTheDocument();
  });
});
