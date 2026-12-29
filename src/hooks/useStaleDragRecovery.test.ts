import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderHook } from "@testing-library/react";
import { useRightPressCancelsDrag, useStaleDragRecovery } from "./useStaleDragRecovery";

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

  /// ДП5, decision of the user 28.12.2026.
  it("lets go of what is dragged on a right press, which then opens no menu; with nothing dragged the press is the menu's", () => {
    const menu = vi.fn();
    document.body.addEventListener("contextmenu", menu);
    const hook = renderHook((props: { dragged: boolean }) => useRightPressCancelsDrag(props.dragged), { initialProps: { dragged: true } });
    // `false`: the page's own menu is refused.
    expect(fireEvent.contextMenu(document.body)).toBe(false);
    expect(libraryCancel).toHaveBeenCalledOnce();
    expect(menu).not.toHaveBeenCalled();
    hook.rerender({ dragged: false });
    expect(fireEvent.contextMenu(document.body)).toBe(true);
    expect(menu).toHaveBeenCalledOnce();
    document.body.removeEventListener("contextmenu", menu);
  });

  it("does nothing while no drag is recorded", () => {
    const reset = vi.fn();
    renderHook(() => useStaleDragRecovery(false, reset));
    fireEvent.pointerDown(window, { button: 0 });
    expect(reset).not.toHaveBeenCalled();
    expect(libraryCancel).not.toHaveBeenCalled();
  });
});
