import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SaveButton } from "./SaveButton";

describe("SaveButton", () => {
  it("names the destination count while idle", () => {
    const onClick = vi.fn();
    render(<SaveButton count={2} state="idle" onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Save to 2 collections" });
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("replaces itself with the indeterminate bar while saving", () => {
    render(<SaveButton count={0} state="saving" onClick={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("progressbar", { name: "Saving" })).toHaveAttribute("data-progress-mode", "indeterminate");
    expect(screen.queryByText(/Downloading/)).toBeNull();
  });

  // SPEC_CLIPPER.md, «Ход скачивания на кнопке сохранения», Х3 to Х8.
  it("fills the bar by the share downloaded and names the sum of the files on it", () => {
    render(<SaveButton count={0} state="saving" onClick={vi.fn()}
      download={{ stage: "browser", count: { files: 2, videos: 2, images: 0 }, received: 120_400_000, total: 289_100_000 }} />);
    const bar = screen.getByRole("progressbar", { name: "Saving" });
    expect(bar).toHaveAttribute("data-progress-mode", "determinate");
    expect(bar).toHaveAttribute("aria-valuetext", "Downloading 2 videos · 120.4 of 289.1 MB");
    const fill = bar.querySelector<HTMLElement>("[data-slot='progress-indicator']");
    expect(fill?.style.transform).toBe(`translateX(-${100 - (120_400_000 / 289_100_000) * 100}%)`);
    expect(fill).toHaveClass("bg-component-fill-hover");
    expect(bar).toHaveClass("h-10", "rounded-1", "bg-component-fill");
    const label = screen.getByText("Downloading 2 videos · 120.4 of 289.1 MB");
    expect(label.parentElement).toHaveClass("text-base", "text-foreground", "tabular-nums");
    expect(label.parentElement).toHaveAttribute("aria-hidden", "true");
  });

  it("keeps the bar indeterminate while a size is unknown, naming the bytes alone", () => {
    render(<SaveButton count={0} state="saving" onClick={vi.fn()}
      download={{ stage: "browser", count: { files: 1, videos: 1, images: 0 }, received: 120_400_000, total: null }} />);
    expect(screen.getByRole("progressbar", { name: "Saving" })).toHaveAttribute("data-progress-mode", "indeterminate");
    expect(screen.getByText("Downloading video · 120.4 MB")).toBeInTheDocument();
  });

  it("names what the helper downloads on an indeterminate bar", () => {
    render(<SaveButton count={0} state="saving" onClick={vi.fn()}
      download={{ stage: "helper", count: { files: 1, videos: 1, images: 0 } }} />);
    expect(screen.getByRole("progressbar", { name: "Saving" })).toHaveAttribute("data-progress-mode", "indeterminate");
    expect(screen.getByText("Downloading video")).toBeInTheDocument();
  });

  it("stays full and without a label once the download is over", () => {
    render(<SaveButton count={0} state="saving" onClick={vi.fn()} download={{ stage: "finished" }} />);
    const bar = screen.getByRole("progressbar", { name: "Saving" });
    expect(bar).toHaveAttribute("data-progress-mode", "determinate");
    expect(bar).toHaveAttribute("aria-valuenow", "100");
    expect(bar).not.toHaveAttribute("aria-valuetext", expect.stringContaining("Downloading"));
    expect(screen.queryByText(/Downloading/)).toBeNull();
  });

  it("carries success on the button itself — no separate status strip", () => {
    render(<SaveButton count={0} state="saved" onClick={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Saved" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("data-clipper-saved");
  });
});
