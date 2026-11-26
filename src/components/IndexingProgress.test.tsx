// Numbers, a moving bar, and no lies at the edges; one notice for the whole
// opening of a space (О13).

import { describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import {
  INDEXING_NOTICE_DELAY_MS,
  IndexingProgress,
  openingStep,
  useIndexingNotice,
  type IndexingCount,
  type IndexingStep,
} from "./IndexingProgress";

function notes(processed: number, total: number): IndexingStep {
  return { phase: "notes", count: { processed, total } };
}

describe("IndexingProgress", () => {
  it("counts the work out loud", () => {
    render(<IndexingProgress spaceName="Mine" step={notes(1284, 3000)} />);
    expect(screen.getByText("Indexing “Mine”")).toBeInTheDocument();
    expect(screen.getByText("1284 / 3000")).toBeInTheDocument();
  });

  it("draws the bar with the shared Progress, moved by transform (Г5.4)", () => {
    render(<IndexingProgress spaceName="Mine" step={notes(1500, 3000)} />);
    const bar = screen.getByRole("progressbar", { name: "Indexing “Mine”" });
    expect(bar).toHaveAttribute("data-slot", "progress");
    expect(bar).toHaveAttribute("data-progress-mode", "determinate");
    const fill = bar.querySelector<HTMLElement>('[data-slot="progress-indicator"]');
    expect(fill).not.toBeNull();
    // Track and fill are plain rectangles (user's decision of 08.10.2026),
    // and the fill slides rather than resizing: no width is animated
    // (DESIGN_SYSTEM.md, Progress).
    expect(bar.className).not.toContain("rounded");
    expect(fill?.className).not.toContain("rounded");
    expect(fill?.style.transform).toBe("translateX(-50%)");
    expect(fill?.style.width).toBe("");
    expect(fill?.className).not.toContain("transition-[width]");
  });

  it("never draws past the end, whatever the numbers say", () => {
    render(<IndexingProgress spaceName="Mine" step={notes(5000, 3000)} />);
    const fill = screen.getByRole("progressbar")
      .querySelector<HTMLElement>('[data-slot="progress-indicator"]');
    expect(fill?.style.transform).toBe("translateX(-0%)");
  });

  it("is a progress bar a screen reader can read (А6.14)", () => {
    render(<IndexingProgress spaceName="Mine" step={notes(1284, 3000)} />);
    const bar = screen.getByRole("progressbar", { name: "Indexing “Mine”" });
    expect(bar).toHaveAttribute("aria-valuenow", "1284");
    expect(bar).toHaveAttribute("aria-valuemax", "3000");
    expect(bar).toHaveAttribute("aria-valuetext", "1284 of 3000");
  });

  it("announces the progress politely, in tenths", () => {
    const { rerender } = render(<IndexingProgress spaceName="Mine" step={notes(1284, 3000)} />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("Indexing “Mine”: 40%");

    // Counts inside the same tenth say nothing new.
    rerender(<IndexingProgress spaceName="Mine" step={notes(1290, 3000)} />);
    expect(screen.getByRole("status")).toHaveTextContent("Indexing “Mine”: 40%");

    rerender(<IndexingProgress spaceName="Mine" step={notes(1500, 3000)} />);
    expect(screen.getByRole("status")).toHaveTextContent("Indexing “Mine”: 50%");
  });

  it("stays empty for an empty total instead of dividing by it", () => {
    render(<IndexingProgress spaceName="Mine" step={notes(0, 0)} />);
    const fill = screen.getByRole("progressbar")
      .querySelector<HTMLElement>('[data-slot="progress-indicator"]');
    expect(fill?.style.transform).toBe("translateX(-100%)");
  });

  it("is a notice in the corner that cannot be closed, digits in the interface's font", () => {
    const { container } = render(<IndexingProgress spaceName="Mine" step={notes(1284, 3000)} />);
    expect(container.querySelector("[data-notice-panel]")).not.toBeNull();
    const count = screen.getByText("1284 / 3000");
    expect(count).toHaveClass("text-sm", "text-muted-foreground", "tabular-nums");
    expect(count).not.toHaveClass("font-mono");
    // Closing hid the count and stopped nothing (О13, 08.10.2026).
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("puts the count on the title's line and leaves the bar the last line on its own", () => {
    const { container } = render(<IndexingProgress spaceName="Mine" step={notes(1284, 3000)} />);
    const titleLine = screen.getByText("Indexing “Mine”").parentElement;
    expect(titleLine).toContainElement(screen.getByText("1284 / 3000"));
    const bar = screen.getByRole("progressbar");
    expect(titleLine).not.toContainElement(bar);
    // Nothing but the bar takes room in its line: the announcement is
    // screen-reader only.
    const progress = container.querySelector("[data-indexing-progress]");
    const visible = [...(progress?.children ?? [])].filter((child) => !child.classList.contains("sr-only"));
    expect(visible).toEqual([bar]);
  });

  it("counts the previews with the same bar and the same voice", () => {
    render(
      <IndexingProgress
        spaceName="Mine"
        step={{ phase: "previews", count: { processed: 321, total: 643 } }}
      />,
    );
    expect(screen.getByText("Preparing previews")).toBeInTheDocument();
    expect(screen.getByText("321 / 643")).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: "Preparing previews" });
    expect(bar).toHaveAttribute("aria-valuenow", "321");
    expect(bar).toHaveAttribute("aria-valuemax", "643");
    expect(bar).toHaveAttribute("aria-valuetext", "321 of 643");
    expect(screen.getByRole("status")).toHaveTextContent("Preparing previews: 40%");
  });

  it("shows no number while the previews are still being counted", () => {
    const { container } = render(
      <IndexingProgress spaceName="Mine" step={{ phase: "previews", count: null }} />,
    );
    const bar = screen.getByRole("progressbar", { name: "Preparing previews" });
    expect(bar).toHaveAttribute("data-progress-mode", "indeterminate");
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(container.querySelector("[data-indexing-progress-count]")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Preparing previews");
  });

  it("shows only a pass that runs past the delay, until the pass ends", () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(
        ({ active }: { active: boolean }) => useIndexingNotice(active),
        { initialProps: { active: true } },
      );
      expect(result.current).toBe(false);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS - 1));
      expect(result.current).toBe(false);
      act(() => vi.advanceTimersByTime(1));
      expect(result.current).toBe(true);
      rerender({ active: false });
      expect(result.current).toBe(false);

      // A short pass ends before the delay and never shows.
      rerender({ active: true });
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS / 2));
      rerender({ active: false });
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS));
      expect(result.current).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("openingStep", () => {
  const count: IndexingCount = { processed: 3, total: 9 };

  it("shows the notes first, even with a preview pass already queued", () => {
    expect(openingStep(count, true, { processed: 1, total: 9 })).toEqual({ phase: "notes", count });
  });

  it("shows the previews once the notes are done, counted or not yet", () => {
    expect(openingStep(null, true, count)).toEqual({ phase: "previews", count });
    expect(openingStep(null, true, null)).toEqual({ phase: "previews", count: null });
  });

  it("shows nothing once neither phase runs", () => {
    expect(openingStep(null, false, null)).toBeNull();
  });
});

// The notice as App composes it: one opening, two phases, one notice.
interface OpeningState {
  notes: IndexingCount | null;
  previewsPending: boolean;
  previews: IndexingCount | null;
}

function Opening({ notes: notesCount, previewsPending, previews }: OpeningState) {
  const step = openingStep(notesCount, previewsPending, previews);
  const visible = useIndexingNotice(step !== null);
  return (
    <div data-testid="corner">
      {visible && step !== null && (
        <IndexingProgress spaceName="Mine" step={step} />
      )}
    </div>
  );
}

const idle: OpeningState = { notes: null, previewsPending: false, previews: null };

function notices(): NodeListOf<Element> {
  return screen.getByTestId("corner").querySelectorAll("[data-notice-panel]");
}

// The phase of the one notice in the corner; null when there is none, or more than one.
function shownPhase(): string | null {
  const shown = notices();
  return shown.length === 1 ? shown[0]!.querySelector("[data-indexing-progress]")?.getAttribute("data-indexing-phase") ?? null : null;
}

describe("the opening notice across both phases", () => {
  function withFakeTimers(run: () => void) {
    vi.useFakeTimers();
    try {
      run();
    } finally {
      vi.useRealTimers();
    }
  }

  it("passes from notes to previews in one notice that never leaves the corner", () => {
    withFakeTimers(() => {
      const { rerender } = render(<Opening {...idle} notes={{ processed: 10, total: 643 }} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS));
      expect(screen.getByText("Indexing “Mine”")).toBeInTheDocument();
      expect(notices()).toHaveLength(1);

      // The preview pass is queued while the last notes are counted.
      rerender(<Opening notes={{ processed: 643, total: 643 }} previewsPending previews={null} />);
      expect(shownPhase()).toBe("notes");

      // The notes are done; the previews have not counted their elements yet.
      rerender(<Opening notes={null} previewsPending previews={null} />);
      expect(shownPhase()).toBe("previews");
      expect(screen.getByRole("progressbar", { name: "Preparing previews" })).toBeInTheDocument();
      expect(screen.queryByText("Indexing “Mine”")).toBeNull();

      rerender(<Opening notes={null} previewsPending previews={{ processed: 120, total: 643 }} />);
      expect(notices()).toHaveLength(1);
      expect(screen.getByText("120 / 643")).toBeInTheDocument();

      rerender(<Opening {...idle} />);
      expect(notices()).toHaveLength(0);
    });
  });

  it("counts the delay from the start of the opening, not of each phase", () => {
    withFakeTimers(() => {
      const { rerender } = render(<Opening {...idle} notes={{ processed: 1, total: 643 }} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS * 0.6));
      expect(notices()).toHaveLength(0);

      // Indexing ends short of the delay; the previews carry the opening on.
      rerender(<Opening notes={null} previewsPending previews={{ processed: 0, total: 643 }} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS * 0.4));
      expect(shownPhase()).toBe("previews");
    });
  });

  it("never shows an opening whose both phases end within the delay", () => {
    withFakeTimers(() => {
      const { rerender } = render(<Opening {...idle} notes={{ processed: 1, total: 20 }} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS * 0.4));
      rerender(<Opening notes={null} previewsPending previews={{ processed: 5, total: 20 }} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS * 0.4));
      rerender(<Opening {...idle} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS));
      expect(notices()).toHaveLength(0);
    });
  });

  it("goes by itself when the opening is over, and returns with the next one", () => {
    withFakeTimers(() => {
      const { rerender } = render(<Opening {...idle} notes={{ processed: 10, total: 643 }} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS));
      expect(shownPhase()).toBe("notes");

      rerender(<Opening {...idle} />);
      expect(notices()).toHaveLength(0);

      rerender(<Opening notes={null} previewsPending previews={{ processed: 1, total: 643 }} />);
      act(() => vi.advanceTimersByTime(INDEXING_NOTICE_DELAY_MS));
      expect(shownPhase()).toBe("previews");
    });
  });
});
