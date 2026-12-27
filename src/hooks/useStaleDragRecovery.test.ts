import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderHook } from "@testing-library/react";
import { useStaleDragRecovery } from "./useStaleDragRecovery";

describe("stale drag recovery", () => {
  const libraryCancel = vi.fn();
  const appKey = vi.fn();
  window.addEventListener("visibilitychange", libraryCancel);
  window.addEventListener("keydown", appKey, true);
  afterEach(() => {
    libraryCancel.mockClear();
    appKey.mockClear();
  });

  it("ends a drag whose release never arrived on the next primary press", () => {
    const reset = vi.fn();
    renderHook(() => useStaleDragRecovery(true, reset));
    fireEvent.pointerDown(window, { button: 0 });
    expect(reset).toHaveBeenCalledOnce();
    // dnd-kit's window listener cancels its drag...
    expect(libraryCancel).toHaveBeenCalledOnce();
    // ...and the app's Escape shortcuts (close the element, clear the selection) never run.
    expect(appKey).not.toHaveBeenCalled();
  });

  it("ignores other buttons", () => {
    const reset = vi.fn();
    renderHook(() => useStaleDragRecovery(true, reset));
    fireEvent.pointerDown(window, { button: 2 });
    expect(reset).not.toHaveBeenCalled();
  });

  it("does nothing while no drag is recorded", () => {
    const reset = vi.fn();
    renderHook(() => useStaleDragRecovery(false, reset));
    fireEvent.pointerDown(window, { button: 0 });
    expect(reset).not.toHaveBeenCalled();
    expect(libraryCancel).not.toHaveBeenCalled();
  });
});
