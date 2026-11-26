import { describe, expect, it } from "vitest";
import {
  FEED_RENDER_RUNWAY_MAX_FORWARD_PX,
  carriedRenderEdgeHold,
  computeFeedScrollReadinessWindows,
  heldRenderOverscan,
  sampleFeedScrollSignal,
  shouldPrefetchNextFeedPage,
} from "./feedScrollReadiness";
import { buildFeedSignature, buildLayoutViewKey } from "./layoutGeneration";
import { lightElement } from "@/test/elements";

describe("computeFeedScrollReadinessWindows", () => {
  it("computes adaptive forward windows for normal downward scroll", () => {
    const windows = computeFeedScrollReadinessWindows({
      viewportHeight: 900,
      scrollVelocityPxMs: 0,
      scrollDirection: "forward",
      visibleItemCount: 20,
    });

    expect(windows).toMatchObject({
      renderBeforePx: 450,
      renderAfterPx: 720,
      priorityBeforePx: 990,
      priorityAfterPx: 3200,
      commitLookaheadElements: 48,
    });
  });

  it("expands the render and priority windows with scroll velocity", () => {
    const windows = computeFeedScrollReadinessWindows({
      viewportHeight: 1200,
      scrollVelocityPxMs: 5,
      scrollDirection: "forward",
      visibleItemCount: 40,
    });

    expect(windows.renderAfterPx).toBe(1300);
    // 5 px/ms * 350 = 1750 velocity contribution, quantized up to 1800.
    expect(windows.priorityAfterPx).toBe(5400);
    expect(windows.commitLookaheadElements).toBe(80);
  });

  it("mirrors forward budgets when scrolling backward", () => {
    const windows = computeFeedScrollReadinessWindows({
      viewportHeight: 900,
      scrollVelocityPxMs: 3,
      scrollDirection: "backward",
      visibleItemCount: 10,
    });

    expect(windows.renderBeforePx).toBeGreaterThan(windows.renderAfterPx);
    expect(windows.priorityBeforePx).toBeGreaterThan(windows.priorityAfterPx);
  });

  it("clamps very large viewport and velocity values", () => {
    const windows = computeFeedScrollReadinessWindows({
      viewportHeight: 4000,
      scrollVelocityPxMs: 50,
      scrollDirection: "forward",
      visibleItemCount: 10,
    });

    expect(windows.renderAfterPx).toBe(1800);
    expect(windows.priorityAfterPx).toBe(8000);
  });

  it("quantizes velocity growth so nearby velocities produce identical windows", () => {
    const at = (velocity: number) =>
      computeFeedScrollReadinessWindows({
        viewportHeight: 900,
        scrollVelocityPxMs: velocity,
        scrollDirection: "forward",
        visibleItemCount: 20,
      });

    // 0.1 and 0.2 px/ms: every velocity contribution lands in the first 200 px
    // bucket, so the full window set is identical.
    expect(at(0.2)).toEqual(at(0.1));

    // The render window shares one 200 px bucket across a broad velocity range
    // (contribution = v * 80, below 200 px for any v < 2.5). This is what keeps
    // getVisibleItems identity stable frame-to-frame during steady scrolling.
    expect(at(2.0).renderAfterPx).toBe(at(1.0).renderAfterPx);

    // Crossing into the next render bucket widens the render window.
    expect(at(3.0).renderAfterPx).toBeGreaterThan(at(2.0).renderAfterPx);
  });

  it("never narrows a window below its unquantized value", () => {
    const vh = 1000;
    for (const velocity of [0, 0.4, 0.9, 1.7, 2.6, 4.3]) {
      const windows = computeFeedScrollReadinessWindows({
        viewportHeight: vh,
        scrollVelocityPxMs: velocity,
        scrollDirection: "forward",
        visibleItemCount: 20,
      });
      const rawRenderAfter = Math.round(
        Math.min(Math.max(Math.max(720, vh * 0.75 + velocity * 80), 640), 1800),
      );
      const rawPriorityAfter = Math.round(
        Math.min(Math.max(vh * 3 + velocity * 350, 3200), 8000),
      );
      expect(windows.renderAfterPx).toBeGreaterThanOrEqual(rawRenderAfter);
      expect(windows.priorityAfterPx).toBeGreaterThanOrEqual(rawPriorityAfter);
    }
  });

  it("keeps the backward render window at or above half the viewport (linger contract)", () => {
    for (const vh of [600, 900, 1200]) {
      const windows = computeFeedScrollReadinessWindows({
        viewportHeight: vh,
        scrollVelocityPxMs: 0,
        scrollDirection: "forward",
        visibleItemCount: 20,
      });
      // Scrolling forward, the backward window is exposed as renderBeforePx.
      expect(windows.renderBeforePx).toBeGreaterThanOrEqual(vh * 0.5);
      // The priority window behind the cursor shares the same lower bound.
      expect(windows.priorityBeforePx).toBeGreaterThanOrEqual(vh * 0.5);
    }
  });
});

describe("heldRenderOverscan", () => {
  const VH = 900;
  const at = (hold: Parameters<typeof heldRenderOverscan>[0]["hold"], scrollTop: number, afterPx: number, direction: "forward" | "backward" | "idle" = "forward", beforePx = 450) =>
    heldRenderOverscan({ hold, scrollTop, viewportHeight: VH, beforePx, afterPx, direction });

  it("keeps the edge ahead where it reached when the runway shrinks by more than the scroll went on", () => {
    // test:feed-images, 22.11.2026: the runway went from 1075 to 875 px while
    // the scroll went on 84 px, and the elements just mounted at the edge left.
    const first = at(null, 12371, 1075);
    expect(first.hold).toEqual({ travel: "forward", edge: 12371 + VH + 1075 });
    const next = at(first.hold, 12455, 875);
    expect(next.afterPx).toBe(1075 - 84);
    expect(next.hold.edge).toBe(first.hold.edge);
    // Once the scroll catches up, the runway is its own again.
    const caught = at(next.hold, 12700, 875);
    expect(caught.afterPx).toBe(875);
    expect(caught.hold.edge).toBe(12700 + VH + 875);
  });

  it("keeps the edge through a pause and drops it when the scroll turns back", () => {
    const moving = at(null, 4000, 1475);
    const resting = at(moving.hold, 4000, 720, "idle");
    expect(resting.afterPx).toBe(1475);
    const back = at(resting.hold, 3990, 450, "backward", 1475);
    expect(back.afterPx).toBe(450);
    expect(back.beforePx).toBe(1475);
    expect(back.hold).toEqual({ travel: "backward", edge: 3990 - 1475 });
    // Going up, the edge above is held the same way.
    const slower = at(back.hold, 3950, 450, "backward", 1275);
    expect(slower.beforePx).toBe(3950 - (3990 - 1475));
  });

  it("never holds a runway wider than the widest one ahead", () => {
    // A command that scrolls the feed back while the signal still says forward.
    const far = at(null, 20000, FEED_RENDER_RUNWAY_MAX_FORWARD_PX);
    const jumped = at(far.hold, 1000, 720);
    expect(jumped.afterPx).toBe(FEED_RENDER_RUNWAY_MAX_FORWARD_PX);
    expect(jumped.hold.edge).toBe(1000 + VH + FEED_RENDER_RUNWAY_MAX_FORWARD_PX);
  });

  it("gives the window as it is without a hold", () => {
    expect(at(null, 500, 720)).toMatchObject({ beforePx: 450, afterPx: 720 });
  });
});

describe("carriedRenderEdgeHold", () => {
  const elements = Array.from({ length: 6 }, (_, index) => lightElement({ id: index + 1, slug: `element-${index + 1}`, title: `Element ${index + 1}` }));
  const view = buildLayoutViewKey({ routeKey: "everything", columnWidth: 300, columnCount: 3, layoutGap: 32, show: "elements" });
  const hold = { travel: "forward" as const, edge: 9000 };
  const kept = { scope: { view, signature: buildFeedSignature(elements.slice(0, 4)) }, hold };

  it("goes on over a page added to the end", () => {
    expect(carriedRenderEdgeHold(kept, { view, signature: buildFeedSignature(elements) })).toBe(hold);
    expect(carriedRenderEdgeHold(kept, { view, signature: buildFeedSignature(elements.slice(0, 4)) })).toBe(hold);
  });

  it("ends with another order, a changed element or a shorter list", () => {
    const reordered = [elements[1]!, elements[0]!, ...elements.slice(2)];
    expect(carriedRenderEdgeHold(kept, { view, signature: buildFeedSignature(reordered) })).toBeNull();
    const changed = [...elements.slice(0, 3), lightElement({ id: 4, slug: "element-4", title: "Element 4, renamed" }), ...elements.slice(4)];
    expect(carriedRenderEdgeHold(kept, { view, signature: buildFeedSignature(changed) })).toBeNull();
    expect(carriedRenderEdgeHold(kept, { view, signature: buildFeedSignature(elements.slice(0, 3)) })).toBeNull();
  });

  it("ends with another collection, column geometry or presentation", () => {
    const signature = buildFeedSignature(elements);
    for (const other of [
      buildLayoutViewKey({ routeKey: "collection", columnWidth: 300, columnCount: 3, layoutGap: 32, show: "elements" }),
      buildLayoutViewKey({ routeKey: "everything", columnWidth: 280, columnCount: 3, layoutGap: 32, show: "elements" }),
      buildLayoutViewKey({ routeKey: "everything", columnWidth: 300, columnCount: 4, layoutGap: 32, show: "elements" }),
      buildLayoutViewKey({ routeKey: "everything", columnWidth: 300, columnCount: 3, layoutGap: 32, show: "media" }),
    ]) {
      expect(carriedRenderEdgeHold(kept, { view: other, signature })).toBeNull();
    }
  });
});

describe("shouldPrefetchNextFeedPage", () => {
  it("keeps a multi-screen item runway ahead of the visible range", () => {
    expect(shouldPrefetchNextFeedPage({
      loadedItemCount: 200,
      maxVisibleIndex: 80,
      visibleItemCount: 20,
    })).toBe(false);
    expect(shouldPrefetchNextFeedPage({
      loadedItemCount: 200,
      maxVisibleIndex: 103,
      visibleItemCount: 20,
    })).toBe(true);
  });

  it("expands the runway for unusually dense viewports", () => {
    expect(shouldPrefetchNextFeedPage({
      loadedItemCount: 300,
      maxVisibleIndex: 99,
      visibleItemCount: 50,
    })).toBe(true);
  });

  it("does not request a page before Grid has a visible range", () => {
    expect(shouldPrefetchNextFeedPage({
      loadedItemCount: 200,
      maxVisibleIndex: -1,
      visibleItemCount: 0,
    })).toBe(false);
  });
});

describe("sampleFeedScrollSignal", () => {
  it("samples initial idle state", () => {
    const { sample, signal } = sampleFeedScrollSignal({
      previous: null,
      scrollTop: 100,
      timeMs: 10,
    });

    expect(sample.scrollTop).toBe(100);
    expect(signal.scrollDirection).toBe("idle");
    expect(signal.scrollVelocityPxMs).toBe(0);
  });

  it("tracks direction and smoothed velocity", () => {
    const first = sampleFeedScrollSignal({
      previous: null,
      scrollTop: 0,
      timeMs: 0,
    });
    const second = sampleFeedScrollSignal({
      previous: first.sample,
      scrollTop: 160,
      timeMs: 16,
    });

    expect(second.signal.scrollDirection).toBe("forward");
    expect(second.signal.scrollVelocityPxMs).toBe(3);
    expect(second.signal.isFastScrolling).toBe(true);
  });

  it("uses hysteresis before leaving fast-scroll mode", () => {
    const stillFast = sampleFeedScrollSignal({
      previous: {
        scrollTop: 100,
        timeMs: 10,
        scrollVelocityPxMs: 2,
        isFastScrolling: true,
      },
      scrollTop: 100,
      timeMs: 26,
    });
    const slow = sampleFeedScrollSignal({
      previous: {
        scrollTop: 100,
        timeMs: 10,
        scrollVelocityPxMs: 1.1,
        isFastScrolling: true,
      },
      scrollTop: 100,
      timeMs: 26,
    });
    const notEntered = sampleFeedScrollSignal({
      previous: {
        scrollTop: 100,
        timeMs: 10,
        scrollVelocityPxMs: 1.3,
        isFastScrolling: false,
      },
      scrollTop: 100,
      timeMs: 26,
    });

    expect(stillFast.signal.isFastScrolling).toBe(true);
    expect(slow.signal.isFastScrolling).toBe(false);
    expect(notEntered.signal.isFastScrolling).toBe(false);
  });

  it("leaves fast-scroll mode when smoothed velocity drops below the exit threshold", () => {
    const previous = {
      scrollTop: 100,
      timeMs: 10,
      scrollVelocityPxMs: 2.8,
      isFastScrolling: true,
    };
    let sample = sampleFeedScrollSignal({
      previous,
      scrollTop: 100,
      timeMs: 26,
    }).sample;
    sample = sampleFeedScrollSignal({ previous: sample, scrollTop: 100, timeMs: 42 }).sample;
    const slow = sampleFeedScrollSignal({ previous: sample, scrollTop: 100, timeMs: 58 });

    expect(slow.signal.isFastScrolling).toBe(false);
  });
});
