import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFeedEdgeJump, type UseFeedEdgeJumpOptions } from "./useFeedEdgeJump";

const settle = () => act(async () => {
  await vi.advanceTimersByTimeAsync(100);
});

/// SPEC_FEED_SCROLL_PERFORMANCE.md, «Переход в начало и в конец ленты».
describe("useFeedEdgeJump", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the page on its way, then for the rest, and stands at the end laid out last", async () => {
    const land = vi.fn();
    const onLoadMoreElements = vi.fn(async () => {});
    const feed = (state: Partial<UseFeedEdgeJumpOptions>): UseFeedEdgeJumpOptions => ({
      endScrollTop: 1000, laidOut: true, hasMoreElements: true, loadingMoreElements: false, onLoadMoreElements, land, ...state,
    });
    const { result, rerender } = renderHook(useFeedEdgeJump, { initialProps: feed({ loadingMoreElements: true }) });

    act(() => result.current.jumpTo("end"));
    await settle();
    expect([onLoadMoreElements.mock.calls.length, land.mock.calls.length]).toEqual([0, 0]);

    onLoadMoreElements.mockImplementation(() => new Promise(() => {}));
    rerender(feed({ endScrollTop: 2000 }));
    expect(onLoadMoreElements.mock.calls).toEqual([[{ rest: true }]]);
    rerender(feed({ endScrollTop: 2000, loadingMoreElements: true }));
    // The rest came, its heights did not: where the end is is not known yet.
    rerender(feed({ endScrollTop: 9000, hasMoreElements: false, laidOut: false }));
    await settle();
    expect(land).not.toHaveBeenCalled();

    rerender(feed({ endScrollTop: 8000, hasMoreElements: false }));
    expect(result.current.stagedScrollTop).toBe(8000);
    await settle();
    expect(land.mock.calls).toEqual([[8000]]);
    expect(result.current.stagedScrollTop).toBeNull();
  });
});
