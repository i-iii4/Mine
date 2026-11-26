import { scrollBehavior } from "@/lib/motion";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { LightElement } from "@/types";
import type { WordWidths } from "@/types/fontMetrics";
import type { MasonryLayout, MasonryPosition, VisibilityIndex } from "@/lib/masonryLayout";
import { blockHasExactDeterministicHeight } from "@/lib/gridLayoutReadiness";
import type { FeedShow } from "@/lib/feedDisplay";

const GRID_BOTTOM_INSET_PX = 32;
const MARQUEE_DRAG_THRESHOLD_PX = 4;
const SCROLL_ANCHOR_REFERENCE_OFFSET_PX = 32;

/// Edge band of the scrollport that pulls the feed while a marquee drag is
/// held there. Deep enough to reach without precision, shallow enough that a
/// drag ending near the edge does not scroll by accident.
const MARQUEE_AUTOSCROLL_ZONE_PX = 56;
/// Speed at the outer boundary of the zone — slow enough to aim at a card.
const MARQUEE_AUTOSCROLL_MIN_SPEED_PX_PER_S = 160;
/// Speed once the pointer reaches the scrollport edge or leaves it entirely.
const MARQUEE_AUTOSCROLL_MAX_SPEED_PX_PER_S = 1800;

export type GridArrowKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";
export type HorizontalArrowKey = "ArrowLeft" | "ArrowRight";
/** The last sideways step of the arrow keys, the one remembered step. */
export type HorizontalStep = {
  from: string;
  to: string;
  direction: HorizontalArrowKey;
  /** The layout it was made on: a step does not outlive its layout. */
  positions: readonly MasonryPosition[];
};
export type FeedInteractionMode = "keyboard" | "pointer";
export type FeedPointerPosition = {
  x: number;
  y: number;
  pointerId: number;
};
export type LayoutPoint = {
  x: number;
  y: number;
};
export type LayoutRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};
export type MarqueeSelection = {
  pointerId: number;
  start: LayoutPoint;
  current: LayoutPoint;
  active: boolean;
};
export type ScrollAnchor = {
  slug: string;
  offsetTop: number;
  /** Where the element stood in the list the anchor was found in: the place
   *  looked at first for it in the next list (`findPositionForSlug`). */
  place?: number;
};
export type ScrollAnchorSnapshot = {
  routeKey: string;
  parentWidth: number;
  blocks: readonly LightElement[];
  positions: readonly MasonryPosition[];
  /** The layout the positions are of: a new object whenever the feed was
   *  laid out anew, with the same positions or not. */
  layout: MasonryLayout;
  /** The positions by where they stand, to find the cards on screen. */
  visibility: VisibilityIndex;
};
export type PendingScrollAnchor = {
  routeKey: string;
  anchor: ScrollAnchor;
};

export function isGridArrowKey(key: string): key is GridArrowKey {
  return key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown";
}

export function feedPointerPosition(event: ReactPointerEvent): FeedPointerPosition {
  return {
    x: event.clientX,
    y: event.clientY,
    pointerId: event.pointerId,
  };
}

export function isSameFeedPointerPosition(
  first: FeedPointerPosition | null,
  second: FeedPointerPosition,
): boolean {
  return (
    first !== null &&
    first.pointerId === second.pointerId &&
    first.x === second.x &&
    first.y === second.y
  );
}

export function isStationaryFeedPointerMove(event: ReactPointerEvent): boolean {
  return event.movementX === 0 && event.movementY === 0;
}

/** The position of the element `slug` in a layout of `blocks`. `place` is
 *  where it is likely to stand: a list holds a slug once, so an element found
 *  there is not looked for through the list (an anchor near the end of a
 *  feed of 7 000 elements was looked for through all of them on every page
 *  that arrived). */
export function findPositionForSlug(
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  slug: string,
  place?: number,
): MasonryPosition | null {
  const at = place !== undefined && blocks[place]?.slug === slug
    ? place
    : blocks.findIndex((element) => element.slug === slug);
  if (at < 0) return null;
  // A layout holds its positions in the list's order.
  const sameOrder = positions[at];
  if (sameOrder?.index === at) return sameOrder;
  return positions.find((position) => position.index === at) ?? null;
}

/** The previous or next live card of the current column. */
function neighborInColumn(
  live: readonly MasonryPosition[],
  current: MasonryPosition,
  direction: "ArrowUp" | "ArrowDown",
): MasonryPosition | null {
  let best: MasonryPosition | null = null;
  for (const candidate of live) {
    if (candidate.left !== current.left) continue;
    const closer = direction === "ArrowDown"
      ? candidate.top > current.top && (best === null || candidate.top < best.top)
      : candidate.top < current.top && (best === null || candidate.top > best.top);
    if (closer) best = candidate;
  }
  return best;
}

/**
 * The card a sideways step lands on: in the nearest column that way with a
 * live card, the one sharing the most height with the current card; on a tie
 * or with nothing shared, the nearest by vertical gap, then the upper one.
 */
function neighborInAdjacentColumn(
  live: readonly MasonryPosition[],
  current: MasonryPosition,
  direction: HorizontalArrowKey,
): MasonryPosition | null {
  let columnLeft: number | null = null;
  for (const { left } of live) {
    const inDirection = direction === "ArrowRight" ? left > current.left : left < current.left;
    if (!inDirection) continue;
    const nearer = columnLeft === null
      || (direction === "ArrowRight" ? left < columnLeft : left > columnLeft);
    if (nearer) columnLeft = left;
  }
  if (columnLeft === null) return null;

  let best: MasonryPosition | null = null;
  let bestOverlap = 0;
  let bestGap = 0;
  for (const candidate of live) {
    if (candidate.left !== columnLeft) continue;
    const overlap = Math.max(
      0,
      Math.min(candidate.bottom, current.bottom) - Math.max(candidate.top, current.top),
    );
    const gap = Math.max(0, candidate.top - current.bottom, current.top - candidate.bottom);
    if (
      best === null
      || overlap > bestOverlap
      || (overlap === bestOverlap && (
        gap < bestGap || (gap === bestGap && candidate.top < best.top)
      ))
    ) {
      best = candidate;
      bestOverlap = overlap;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * Where an arrow key goes from the current card (SPEC_KEYBOARD.md, «Feed»). A
 * column is the cards that share one `left`, the layout's own number, so no
 * distance is guessed: up and down stay in the column, left and right go to
 * the adjacent column that holds a live card. Null when there is nowhere to
 * go; the leftmost such column then hands the focus to the sidebar (М1).
 */
export function findLayoutNeighborSlug(
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  currentSlug: string,
  direction: GridArrowKey,
  liveBlockIds: ReadonlySet<number>,
): string | null {
  const current = findPositionForSlug(positions, blocks, currentSlug);
  if (!current) return null;

  const live = positions.filter((position) => {
    const block = blocks[position.index];
    return block !== undefined && liveBlockIds.has(block.id);
  });
  const neighbor = direction === "ArrowUp" || direction === "ArrowDown"
    ? neighborInColumn(live, current, direction)
    : neighborInAdjacentColumn(live, current, direction);
  return neighbor ? blocks[neighbor.index]?.slug ?? null : null;
}

/**
 * The card the opposite key returns to right after a sideways step, so ← then
 * → is a pair (SPEC_KEYBOARD.md, «Feed»). Null when this press is no such
 * return: another key, the focus elsewhere, another layout, or the card gone.
 */
export function horizontalStepBackSlug(
  step: HorizontalStep | null,
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  currentSlug: string,
  direction: GridArrowKey,
  liveBlockIds: ReadonlySet<number>,
): string | null {
  if (step === null || step.positions !== positions || step.to !== currentSlug) return null;
  const opposite: HorizontalArrowKey = step.direction === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
  if (direction !== opposite) return null;
  return isLiveSlug(positions, blocks, step.from, liveBlockIds) ? step.from : null;
}

export function firstVisibleSlug(
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  scrollTop: number,
  viewportHeight: number,
  liveBlockIds: ReadonlySet<number>,
  topInset: number,
): string | null {
  const viewportTop = scrollTop;
  const viewportBottom = scrollTop + viewportHeight;
  let best: MasonryPosition | null = null;

  for (const item of positions) {
    const block = blocks[item.index];
    if (!block || !liveBlockIds.has(block.id)) continue;
    const itemTop = topInset + item.top;
    const itemBottom = topInset + item.bottom;
    if (itemBottom < viewportTop || itemTop > viewportBottom) continue;
    if (
      !best ||
      item.top < best.top - 0.5 ||
      (Math.abs(item.top - best.top) <= 0.5 && item.left < best.left)
    ) {
      best = item;
    }
  }

  return best ? blocks[best.index]?.slug ?? null : null;
}

/**
 * The card that holds the viewport while the feed around it changes: of the
 * cards of `positions` still in the feed, the one on screen nearest the
 * reference line, else the nearest one off screen. A card on screen always
 * comes before one off screen, so `positions` may be the cards on screen
 * alone, in the list's order: the answer is then the whole list's, or null
 * when none of them is still in the feed.
 */
export function findViewportPreservationAnchor(
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  currentSlugs: { has(slug: string): boolean },
  scrollTop: number,
  viewportHeight: number,
  topInset: number,
): ScrollAnchor | null {
  if (viewportHeight <= 0) return null;

  const viewportTop = scrollTop;
  const viewportBottom = scrollTop + viewportHeight;
  const referenceY = viewportTop + Math.min(
    SCROLL_ANCHOR_REFERENCE_OFFSET_PX,
    viewportHeight / 2,
  );
  let best: (ScrollAnchor & { score: number; itemTop: number; itemLeft: number }) | null = null;

  for (const position of positions) {
    const block = blocks[position.index];
    if (!block || !currentSlugs.has(block.slug)) continue;

    const itemTop = topInset + position.top;
    const itemBottom = topInset + position.bottom;
    const visible = itemBottom >= viewportTop && itemTop <= viewportBottom;
    const distanceFromReference =
      referenceY < itemTop
        ? itemTop - referenceY
        : referenceY > itemBottom
          ? referenceY - itemBottom
          : 0;
    const score = (visible ? 0 : 1_000_000) + distanceFromReference;

    if (
      !best ||
      score < best.score - 0.5 ||
      (Math.abs(score - best.score) <= 0.5 && itemTop < best.itemTop - 0.5) ||
      (
        Math.abs(score - best.score) <= 0.5 &&
        Math.abs(itemTop - best.itemTop) <= 0.5 &&
        position.left < best.itemLeft
      )
    ) {
      best = {
        slug: block.slug,
        offsetTop: itemTop - viewportTop,
        place: position.index,
        score,
        itemTop,
        itemLeft: position.left,
      };
    }
  }

  return best ? { slug: best.slug, offsetTop: best.offsetTop, place: best.place } : null;
}

/**
 * The first card whose top edge is at or below the feed's top edge, and how
 * far below: what a tab remembers of its scroll (SPEC_TABS.md, В28). Ties on
 * the same top go to the leftmost card. Null when no card starts below.
 */
export function findFirstCardAtOrBelowTop(
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  scrollTop: number,
  topInset: number,
): ScrollAnchor | null {
  let best: { slug: string; itemTop: number; itemLeft: number } | null = null;
  for (const position of positions) {
    const block = blocks[position.index];
    if (!block) continue;
    const itemTop = topInset + position.top;
    if (itemTop < scrollTop) continue;
    if (
      !best
      || itemTop < best.itemTop - 0.5
      || (Math.abs(itemTop - best.itemTop) <= 0.5 && position.left < best.itemLeft)
    ) {
      best = { slug: block.slug, itemTop, itemLeft: position.left };
    }
  }
  return best ? { slug: best.slug, offsetTop: best.itemTop - scrollTop } : null;
}

export function clampedScrollTopForAnchor(
  layout: MasonryLayout,
  viewportHeight: number,
  position: MasonryPosition,
  anchor: ScrollAnchor,
  topInset: number,
): number {
  const unclamped = topInset + position.top - anchor.offsetTop;
  const maxScrollTop = Math.max(
    0,
    topInset + layout.totalHeight + GRID_BOTTOM_INSET_PX - viewportHeight,
  );
  return Math.min(Math.max(0, unclamped), maxScrollTop);
}

export function isPositionVisibleInViewport(
  position: MasonryPosition,
  scrollTop: number,
  viewportHeight: number,
  topInset: number,
): boolean {
  if (viewportHeight <= 0) return false;
  const viewportTop = scrollTop;
  const viewportBottom = scrollTop + viewportHeight;
  const itemTop = topInset + position.top;
  const itemBottom = topInset + position.bottom;
  return itemBottom >= viewportTop && itemTop <= viewportBottom;
}

/** Brings the card the keyboard focused into view. Only the arrow keys move
 *  that focus, so the scroll lands at once at every level (УД4, Л9). */
export function scrollPositionIntoView(
  scrollElement: HTMLElement,
  position: MasonryPosition,
  topInset: number,
): void {
  const padding = 32;
  const itemTop = topInset + position.top;
  const itemBottom = topInset + position.bottom;
  const viewportTop = scrollElement.scrollTop;
  const viewportBottom = viewportTop + scrollElement.clientHeight;
  let nextTop: number | null = null;

  if (itemTop < viewportTop + padding) {
    nextTop = Math.max(0, itemTop - padding);
  } else if (itemBottom > viewportBottom - padding) {
    nextTop = Math.max(0, itemBottom - scrollElement.clientHeight + padding);
  }

  if (nextTop !== null) {
    scrollElement.scrollTo({ top: nextTop, behavior: scrollBehavior({ answers: true }) });
  }
}

/// Whether a card may leave the skeleton: its height is exact in the feed's
/// presentation, or the metrics pass is over. The presentation is required, not
/// defaulted: a card with media is text-free in `media` and `media-only` and
/// shows its text in `cards`, and judging one by the other's rules lays its
/// text out on the worst allowance and shifts the column once it is measured
/// (SPEC_FEED_DISPLAY.md, Д15; SPEC_AUDIT_FIXES.md, В5.4).
export function blockCanRenderFromDeterministicHeight(
  block: LightElement,
  wordWidthsMap: ReadonlyMap<number, WordWidths>,
  wordMetricsSettled: boolean,
  show: FeedShow,
): boolean {
  return blockHasExactDeterministicHeight(block, wordWidthsMap, show) || wordMetricsSettled;
}

export function rectFromPoints(first: LayoutPoint, second: LayoutPoint): LayoutRect {
  const left = Math.min(first.x, second.x);
  const top = Math.min(first.y, second.y);
  return {
    left,
    top,
    width: Math.abs(second.x - first.x),
    height: Math.abs(second.y - first.y),
  };
}

function rectsIntersect(first: LayoutRect, second: LayoutRect): boolean {
  return (
    first.left <= second.left + second.width &&
    first.left + first.width >= second.left &&
    first.top <= second.top + second.height &&
    first.top + first.height >= second.top
  );
}

export function marqueeIsActive(start: LayoutPoint, current: LayoutPoint): boolean {
  return (
    Math.abs(current.x - start.x) >= MARQUEE_DRAG_THRESHOLD_PX ||
    Math.abs(current.y - start.y) >= MARQUEE_DRAG_THRESHOLD_PX
  );
}

export function findMarqueeSelectionSlugs(
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  rect: LayoutRect,
  liveBlockIds: ReadonlySet<number>,
): string[] {
  const selected: string[] = [];

  for (const candidate of positions) {
    const block = blocks[candidate.index];
    if (!block || !liveBlockIds.has(block.id)) continue;
    if (rectsIntersect(rect, {
      left: candidate.left,
      top: candidate.top,
      width: candidate.width,
      height: candidate.height,
    })) {
      selected.push(block.slug);
    }
  }

  return selected;
}

export function layoutPointFromClientPoint(
  scrollElement: HTMLElement,
  clientX: number,
  clientY: number,
): LayoutPoint | null {
  const layoutElement = scrollElement.querySelector("[data-grid-layout]");
  if (!(layoutElement instanceof HTMLElement)) return null;
  const rect = layoutElement.getBoundingClientRect();
  return {
    x: clientX - rect.left,
    y: clientY - rect.top,
  };
}

export function layoutPointFromPointerEvent(
  scrollElement: HTMLElement,
  event: ReactPointerEvent<HTMLElement>,
): LayoutPoint | null {
  return layoutPointFromClientPoint(scrollElement, event.clientX, event.clientY);
}

/// Vertical autoscroll speed for a held marquee drag, in CSS pixels per second.
///
/// Negative pulls the feed up, positive pulls it down, zero means the pointer
/// is away from both edges. Speed ramps from the outer boundary of the edge
/// band to the scrollport edge; past the edge the pointer keeps the maximum
/// instead of losing the pull, so a drag beyond the window still scrolls.
export function marqueeAutoScrollVelocity(
  clientY: number,
  viewportTop: number,
  viewportBottom: number,
): number {
  if (viewportBottom - viewportTop <= 0) return 0;

  const speedAt = (depth: number) =>
    MARQUEE_AUTOSCROLL_MIN_SPEED_PX_PER_S +
    (MARQUEE_AUTOSCROLL_MAX_SPEED_PX_PER_S - MARQUEE_AUTOSCROLL_MIN_SPEED_PX_PER_S) *
      Math.min(1, Math.max(0, depth));

  const topBoundary = viewportTop + MARQUEE_AUTOSCROLL_ZONE_PX;
  if (clientY < topBoundary) {
    return -speedAt((topBoundary - clientY) / MARQUEE_AUTOSCROLL_ZONE_PX);
  }

  const bottomBoundary = viewportBottom - MARQUEE_AUTOSCROLL_ZONE_PX;
  if (clientY > bottomBoundary) {
    return speedAt((clientY - bottomBoundary) / MARQUEE_AUTOSCROLL_ZONE_PX);
  }

  return 0;
}

export function isEmptyGridPointerTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return !target.closest(
    [
      "[data-block-slug]",
      "button",
      "a",
      "input",
      "textarea",
      "select",
      "[contenteditable='true']",
      "[role='button']",
      "[data-radix-popper-content-wrapper]",
    ].join(","),
  );
}

export function blockSlugFromKeyboardTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest("[data-block-slug]")?.getAttribute("data-block-slug") ?? null;
}

export function isPassiveGridKeyboardTarget(
  target: EventTarget | null,
  scrollElement: HTMLElement | null,
): boolean {
  if (!(target instanceof HTMLElement)) return target === document.body;
  if (target === document.body || target === scrollElement) return true;
  if (!scrollElement?.contains(target)) return false;
  return !target.closest(
    [
      "[data-block-slug]",
      "button",
      "a",
      "input",
      "textarea",
      "select",
      "[contenteditable='true']",
      "[role='button']",
      "[data-radix-popper-content-wrapper]",
    ].join(","),
  );
}

export function isLiveSlug(
  positions: readonly MasonryPosition[],
  blocks: readonly LightElement[],
  slug: string,
  liveBlockIds: ReadonlySet<number>,
): boolean {
  const position = findPositionForSlug(positions, blocks, slug);
  const block = position ? blocks[position.index] : null;
  return Boolean(block && liveBlockIds.has(block.id));
}
