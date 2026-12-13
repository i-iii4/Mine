import { describe, expect, it } from "vitest";
import type { LightElement } from "@/types";
import { computeMasonryLayout, type MasonryPosition } from "@/lib/masonryLayout";
import {
  arrowWalkScroll,
  arrowWalkViewportTop,
  findFirstElementAtOrBelowTop,
  findLayoutNeighborSlug,
  type GridArrowKey,
  horizontalStepBackSlug,
  marqueeAutoScrollVelocity,
  scrollPositionIntoView,
  scrollTopRevealing,
} from "./interaction";

const VIEWPORT_TOP = 100;
const VIEWPORT_BOTTOM = 700;

describe("marqueeAutoScrollVelocity", () => {
  it("stays at rest away from both edges", () => {
    expect(marqueeAutoScrollVelocity(400, VIEWPORT_TOP, VIEWPORT_BOTTOM)).toBe(0);
    expect(marqueeAutoScrollVelocity(VIEWPORT_TOP + 56, VIEWPORT_TOP, VIEWPORT_BOTTOM)).toBe(0);
    expect(marqueeAutoScrollVelocity(VIEWPORT_BOTTOM - 56, VIEWPORT_TOP, VIEWPORT_BOTTOM)).toBe(0);
  });

  it("pulls up inside the top band and down inside the bottom band", () => {
    expect(marqueeAutoScrollVelocity(VIEWPORT_TOP + 10, VIEWPORT_TOP, VIEWPORT_BOTTOM))
      .toBeLessThan(0);
    expect(marqueeAutoScrollVelocity(VIEWPORT_BOTTOM - 10, VIEWPORT_TOP, VIEWPORT_BOTTOM))
      .toBeGreaterThan(0);
  });

  it("ramps speed with depth into the band", () => {
    const shallow = marqueeAutoScrollVelocity(VIEWPORT_BOTTOM - 50, VIEWPORT_TOP, VIEWPORT_BOTTOM);
    const deep = marqueeAutoScrollVelocity(VIEWPORT_BOTTOM - 5, VIEWPORT_TOP, VIEWPORT_BOTTOM);
    expect(deep).toBeGreaterThan(shallow);
  });

  it("keeps the maximum pull past the scrollport edge instead of losing it", () => {
    const atEdge = marqueeAutoScrollVelocity(VIEWPORT_BOTTOM, VIEWPORT_TOP, VIEWPORT_BOTTOM);
    const beyondEdge = marqueeAutoScrollVelocity(VIEWPORT_BOTTOM + 400, VIEWPORT_TOP, VIEWPORT_BOTTOM);
    expect(beyondEdge).toBe(atEdge);

    const aboveTop = marqueeAutoScrollVelocity(VIEWPORT_TOP - 400, VIEWPORT_TOP, VIEWPORT_BOTTOM);
    expect(aboveTop).toBe(-atEdge);
  });

  it("reports no pull for a collapsed scrollport", () => {
    expect(marqueeAutoScrollVelocity(100, 100, 100)).toBe(0);
  });
});

describe("findFirstElementAtOrBelowTop (SPEC_TABS.md, В28)", () => {
  // Only the slug is read; the rest of an element does not take part.
  const element = (slug: string) => ({ slug }) as LightElement;
  const at = (index: number, top: number, left: number): MasonryPosition => ({
    index,
    top,
    left,
    width: 200,
    height: 100,
    bottom: top + 100,
    column: left === 0 ? 0 : 1,
  });
  const elements = [element("a"), element("b"), element("c"), element("d")];
  const positions = [at(0, 0, 0), at(1, 0, 210), at(2, 110, 0), at(3, 160, 210)];

  it("takes the first element whose top is at or below the feed's top, and that distance", () => {
    // Top inset 8: element c starts at 118, element d at 168.
    expect(findFirstElementAtOrBelowTop(positions, elements, 100, 8)).toEqual({ slug: "c", offsetTop: 18 });
    expect(findFirstElementAtOrBelowTop(positions, elements, 118, 8)).toEqual({ slug: "c", offsetTop: 0 });
    expect(findFirstElementAtOrBelowTop(positions, elements, 119, 8)).toEqual({ slug: "d", offsetTop: 49 });
  });

  it("takes the leftmost of elements that start on the same line", () => {
    expect(findFirstElementAtOrBelowTop(positions, elements, 0, 0)).toEqual({ slug: "a", offsetTop: 0 });
  });

  it("has nothing when no element starts below the top", () => {
    expect(findFirstElementAtOrBelowTop(positions, elements, 500, 8)).toBeNull();
  });
});

describe("findLayoutNeighborSlug (SPEC_KEYBOARD.md, «Feed»)", () => {
  const MIN_COLUMN = 220;
  const GAP = 32;
  const FOUR_COLUMNS = 1000;
  const TWO_COLUMNS = 500;

  // Only the id and the slug are read; the rest of an element does not take part.
  function feedOf(heights: number[], width: number = FOUR_COLUMNS, notLive: number[] = []) {
    const elements = heights.map((_, index) => ({ id: index, slug: `c${index}` }) as LightElement);
    const { positions } = computeMasonryLayout(heights, width, MIN_COLUMN, GAP);
    const live = new Set(elements.map((element) => element.id).filter((id) => !notLive.includes(id)));
    const press = (slug: string, key: GridArrowKey) => findLayoutNeighborSlug(positions, elements, slug, key, live);
    return { elements, positions, live, press };
  }

  // c0 and c2 stand level, c1 between them is a long element whose centre is far
  // below: distance between centres sent both past c1, and nothing reached it.
  it("goes to the adjacent column, not past it to an element at the same height", () => {
    const { press } = feedOf([300, 1000, 300, 300]);
    expect(press("c2", "ArrowLeft")).toBe("c1");
    expect(press("c0", "ArrowRight")).toBe("c1");
  });

  it("takes the element with the largest vertical overlap in that column", () => {
    // Column 0 is c0 and c2, column 1 is the tall c1.
    const { press, positions } = feedOf([100, 500, 300], TWO_COLUMNS);
    expect(positions.map((position) => position.left)).toEqual([0, positions[1]!.left, 0]);
    expect(press("c1", "ArrowLeft")).toBe("c2");
  });

  it("takes the upper element when the overlaps are equal", () => {
    // The tall c0 stands beside three elements of one height, all within its span.
    const { press } = feedOf([1000, 300, 300, 300], TWO_COLUMNS);
    expect(press("c0", "ArrowRight")).toBe("c1");
  });

  it("takes the nearest element by vertical gap when nothing overlaps", () => {
    // c2 is alone at the bottom of column 0, c1 ended above it.
    const { press } = feedOf([100, 100, 100], TWO_COLUMNS);
    expect(press("c2", "ArrowRight")).toBe("c1");
  });

  it("takes the upper element when two elements are equally near and neither overlaps", () => {
    const at = (index: number, left: number, top: number, bottom: number): MasonryPosition => ({
      index,
      top,
      left,
      width: 200,
      height: bottom - top,
      bottom,
      column: left === 0 ? 0 : 1,
    });
    const elements = [0, 1, 2].map((id) => ({ id, slug: `c${id}` }) as LightElement);
    const positions = [at(0, 0, 150, 200), at(1, 232, 0, 100), at(2, 232, 250, 350)];
    expect(findLayoutNeighborSlug(positions, elements, "c0", "ArrowRight", new Set([0, 1, 2]))).toBe("c1");
  });

  it("passes a column with no live element and stops at the next one that has one", () => {
    const { press } = feedOf([300, 1000, 300, 300], FOUR_COLUMNS, [1]);
    expect(press("c2", "ArrowLeft")).toBe("c0");
    expect(press("c0", "ArrowRight")).toBe("c2");
  });

  it("has nothing to the left of the leftmost column that holds a live element", () => {
    const { press } = feedOf([300, 1000, 300, 300], FOUR_COLUMNS, [0]);
    expect(press("c1", "ArrowLeft")).toBeNull();
    expect(feedOf([300, 1000, 300, 300]).press("c0", "ArrowLeft")).toBeNull();
    expect(feedOf([300, 1000, 300, 300]).press("c3", "ArrowRight")).toBeNull();
  });

  it("keeps ArrowUp and ArrowDown in the column, and they do nothing at its ends", () => {
    // Column 0: c0, c3. Column 1: the tall c1. Column 2: c2. Column 3: nothing yet.
    const { press, positions } = feedOf([100, 900, 100, 100, 100], 750);
    const columns = positions.map((position) => position.left);
    expect(columns[3]).toBe(columns[0]);
    expect(columns[4]).toBe(columns[2]);

    expect(press("c0", "ArrowDown")).toBe("c3");
    expect(press("c3", "ArrowUp")).toBe("c0");
    expect(press("c3", "ArrowDown")).toBeNull();
    expect(press("c0", "ArrowUp")).toBeNull();
    // The tall element has elements level with it next door, and stays where it is.
    expect(press("c1", "ArrowDown")).toBeNull();
    expect(press("c1", "ArrowUp")).toBeNull();
  });

  it("passes an element that is not live on the way up and down", () => {
    const { press } = feedOf([100, 100, 100, 100, 100, 100], 750, [3]);
    expect(press("c0", "ArrowDown")).toBeNull();
    expect(press("c1", "ArrowDown")).toBe("c4");
  });

  it("works the same in a single column", () => {
    const at = (index: number, top: number): MasonryPosition => ({
      index,
      top,
      left: 0,
      width: 400,
      height: 100,
      bottom: top + 100,
      column: 0,
    });
    const elements = [0, 1, 2].map((id) => ({ id, slug: `c${id}` }) as LightElement);
    const positions = [at(0, 0), at(1, 132), at(2, 264)];
    const live = new Set([0, 1, 2]);
    const press = (slug: string, key: GridArrowKey) => findLayoutNeighborSlug(positions, elements, slug, key, live);
    expect(press("c1", "ArrowDown")).toBe("c2");
    expect(press("c1", "ArrowUp")).toBe("c0");
    expect(press("c1", "ArrowLeft")).toBeNull();
    expect(press("c1", "ArrowRight")).toBeNull();
  });

  // Varied heights and column counts, with some elements not live yet. Every
  // press must obey the rule, and from every live element every other live element
  // must be reachable by presses alone.
  describe("on real layouts", () => {
    const KEYS: GridArrowKey[] = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    const WIDTHS = [326, 500, 750, 1000, 1400, 2200];
    const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

    /** A small repeatable generator, so a failure names its own case. */
    function numbers(seed: number) {
      let state = seed;
      return () => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
      };
    }

    function randomFeed(seed: number, width: number) {
      const next = numbers(seed * 7919 + width);
      const count = 3 + Math.floor(next() * 45);
      const heights = Array.from({ length: count }, () => 40 + Math.floor(next() * next() * 900));
      const notLive = heights.map((_, index) => index).filter(() => next() < 0.1);
      return feedOf(heights, width, notLive);
    }

    it("sends every press where the rule says", () => {
      for (const seed of SEEDS) {
        for (const width of WIDTHS) {
          const { elements, positions, live, press } = randomFeed(seed, width);
          const liveElements = positions.filter((position) => live.has(position.index));
          const liveLefts = [...new Set(liveElements.map((position) => position.left))].sort((a, b) => a - b);
          const positionOf = (slug: string) => positions[elements.findIndex((element) => element.slug === slug)]!;

          for (const element of liveElements) {
            const slug = elements[element.index]!.slug;
            const column = liveElements
              .filter((position) => position.left === element.left)
              .sort((a, b) => a.top - b.top);
            const row = column.indexOf(element);
            expect(press(slug, "ArrowUp")).toBe(row > 0 ? elements[column[row - 1]!.index]!.slug : null);
            expect(press(slug, "ArrowDown"))
              .toBe(row < column.length - 1 ? elements[column[row + 1]!.index]!.slug : null);

            const place = liveLefts.indexOf(element.left);
            const left = press(slug, "ArrowLeft");
            const right = press(slug, "ArrowRight");
            expect(left === null).toBe(place === 0);
            expect(right === null).toBe(place === liveLefts.length - 1);
            if (left !== null) expect(positionOf(left).left).toBe(liveLefts[place - 1]);
            if (right !== null) expect(positionOf(right).left).toBe(liveLefts[place + 1]);
          }
        }
      }
    });

    it("reaches every live element from every other", () => {
      let columnsSeen = new Set<number>();
      for (const seed of SEEDS) {
        for (const width of WIDTHS) {
          const { elements, positions, live, press } = randomFeed(seed, width);
          columnsSeen = columnsSeen.add(new Set(positions.map((position) => position.left)).size);
          const liveSlugs = positions
            .filter((position) => live.has(position.index))
            .map((position) => elements[position.index]!.slug);

          for (const start of liveSlugs) {
            const reached = new Set([start]);
            const queue = [start];
            while (queue.length > 0) {
              const slug = queue.pop()!;
              for (const key of KEYS) {
                const next = press(slug, key);
                if (next !== null && !reached.has(next)) {
                  reached.add(next);
                  queue.push(next);
                }
              }
            }
            expect([...reached].sort()).toEqual([...liveSlugs].sort());
          }
        }
      }
      // The sample really does run through different column counts.
      expect(columnsSeen.size).toBeGreaterThanOrEqual(4);
    });
  });
});

describe("horizontalStepBackSlug (SPEC_KEYBOARD.md, «Feed»)", () => {
  const elements = [0, 1].map((id) => ({ id, slug: `c${id}` }) as LightElement);
  const { positions } = computeMasonryLayout([100, 100], 500, 220, 32);
  const live = new Set([0, 1]);
  const step = { from: "c1", to: "c0", direction: "ArrowLeft" as const, positions };

  it("returns where the last step came from on the opposite key", () => {
    expect(horizontalStepBackSlug(step, positions, elements, "c0", "ArrowRight", live)).toBe("c1");
  });

  it("has nothing without a step, for another key, or away from where the step ended", () => {
    expect(horizontalStepBackSlug(null, positions, elements, "c0", "ArrowRight", live)).toBeNull();
    expect(horizontalStepBackSlug(step, positions, elements, "c0", "ArrowLeft", live)).toBeNull();
    expect(horizontalStepBackSlug(step, positions, elements, "c0", "ArrowUp", live)).toBeNull();
    expect(horizontalStepBackSlug(step, positions, elements, "c1", "ArrowRight", live)).toBeNull();
  });

  it("has nothing on another layout, even one with the same numbers", () => {
    const again = computeMasonryLayout([100, 100], 500, 220, 32).positions;
    expect(horizontalStepBackSlug(step, again, elements, "c0", "ArrowRight", live)).toBeNull();
  });

  it("has nothing when the element it came from is no longer live", () => {
    expect(horizontalStepBackSlug(step, positions, elements, "c0", "ArrowRight", new Set([0]))).toBeNull();
  });
});

describe("the scroll of an arrow's step (SPEC_KEYBOARD.md, «Feed»)", () => {
  const place = (top: number, bottom: number, left = 0): MasonryPosition => ({
    index: 0, top, bottom, left, width: 200, height: bottom - top, column: 0,
  });
  const VIEWPORT = 600;

  it("keeps the viewport for an element it shows, and shows one it does not with 32 px of room", () => {
    expect(scrollTopRevealing(place(100, 300), 0, VIEWPORT, 0)).toBe(0);
    expect(scrollTopRevealing(place(700, 900), 0, VIEWPORT, 0)).toBe(900 - VIEWPORT + 32);
    expect(scrollTopRevealing(place(100, 300), 500, VIEWPORT, 0)).toBe(100 - 32);
    expect(scrollTopRevealing(place(10, 300), 500, VIEWPORT, 0)).toBe(0);
  });

  it("brings the focus into the height it is given: the feed as seen below the rows over it (SPEC_GLASS_ROW.md, СР5)", () => {
    // The scrolling area is 680 tall and the glass rows cover 80 of it.
    const node = document.createElement("div");
    Object.defineProperty(node, "clientHeight", { value: VIEWPORT + 80 });
    const scrollTo = vi.fn();
    node.scrollTo = scrollTo;
    scrollPositionIntoView(node, place(700, 900), VIEWPORT, 0);
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 900 - VIEWPORT + 32 }));
  });

  it("judges the focus where the last step's scroll lands while that scroll is on its way", () => {
    const element = place(700, 900);
    const walk = arrowWalkScroll("a", element, 0, 0, VIEWPORT, 0, false);
    expect(walk.to).toBe(332);
    expect(walk.moves).toBe(true);
    expect(arrowWalkViewportTop(walk, "a", element, 0)).toBe(332);
    expect(arrowWalkViewportTop(walk, "a", element, 150)).toBe(332);
    expect(arrowWalkViewportTop(walk, "a", element, 332)).toBe(332);
  });

  it("judges by where the feed stands once it left the walk's way, or for another element or place", () => {
    const element = place(700, 900);
    const walk = arrowWalkScroll("a", element, 0, 0, VIEWPORT, 0, false);
    expect(arrowWalkViewportTop(walk, "a", element, 1200)).toBe(1200);
    expect(arrowWalkViewportTop(walk, "b", element, 150)).toBe(150);
    expect(arrowWalkViewportTop(walk, "a", place(720, 920), 150)).toBe(150);
    expect(arrowWalkViewportTop(null, "a", element, 150)).toBe(150);
  });

  it("takes a step's viewport from where the last step lands, and needs no scroll when that shows it", () => {
    const next = place(400, 500);
    const walk = arrowWalkScroll("b", next, 332, 120, VIEWPORT, 0, true);
    expect(walk.from).toBe(120);
    expect(walk.to).toBe(332);
    expect(walk.moves).toBe(false);
    expect(walk.held).toBe(true);
    expect(arrowWalkViewportTop(walk, "b", next, 200)).toBe(332);
  });
});
