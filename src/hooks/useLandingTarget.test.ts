import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DragTarget } from "@/lib/dragAction";
import { useLandingTarget } from "./useLandingTarget";

const ROW: DragTarget = { kind: "collection", tag: "Reading", at: "row" };
const NOTHING: DragTarget = { kind: "nowhere" };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/// SPEC_DRAG_ACTIONS.md, ДП22, п. 6.
it("keeps a row and the field bright until what was dropped is gone, and nothing else", () => {
  const { result } = renderHook(() => useLandingTarget());
  const lit = () => result.current.target;
  act(() => {
    result.current.hold({ target: ROW, action: "connected" });
  });
  act(() => result.current.release(255));
  act(() => vi.advanceTimersByTime(254));
  expect(lit()).toEqual(ROW);
  act(() => vi.advanceTimersByTime(1));
  expect(lit()).toEqual(NOTHING);

  for (const [target, action, bright] of [
    [{ kind: "new_collection" }, "new_collection", true],
    // Elements of another space are copied past the field (ПК9).
    [{ kind: "new_collection" }, "copy_to_space", false],
    [{ ...ROW, at: "feed" }, "connect", false],
    [ROW, null, false],
    [NOTHING, "open_in_new_window", false],
  ] as const) {
    act(() => result.current.hold({ target, action }));
    expect(lit()).toEqual(bright ? target : NOTHING);
  }
});

it("goes out at once for the next drag, whatever time was left", () => {
  const { result } = renderHook(() => useLandingTarget());
  act(() => result.current.hold({ target: ROW, action: "connect" }));
  act(() => result.current.release(255));
  act(() => result.current.release(0));
  expect(result.current.target).toEqual(NOTHING);
  act(() => result.current.hold({ target: ROW, action: "connect" }));
  act(() => vi.advanceTimersByTime(300));
  expect(result.current.target).toEqual(ROW);
});
