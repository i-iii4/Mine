// ⌘↑ and Home, ⌘↓ and End: the feed at its start or at its end at once, with
// no way between them (SPEC_FEED_SCROLL_PERFORMANCE.md, «Переход в начало и в конец ленты»).
//
// WebKit answers these keys by carrying the viewport over everything between,
// past places no element is mounted at. Here the place is known before the
// feed goes there: the elements of its screen are mounted beside the ones on
// screen, and the feed stands there in the next frame.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type FeedEdge = "start" | "end";

interface FeedEdgeJump {
  edge: FeedEdge;
  /** The read of the feed's rest was answered. The feed can have more after
   *  it only when the read failed or was refused: the end is then the end of
   *  what is loaded. */
  restAnswered: boolean;
}

export interface UseFeedEdgeJumpOptions {
  /** The scroll position of the end of the feed as it is laid out now. */
  endScrollTop: number;
  /** Every loaded element has the height it will keep: the end is known. */
  laidOut: boolean;
  hasMoreElements: boolean;
  loadingMoreElements: boolean;
  onLoadMoreElements?: (part?: { rest: boolean }) => void | Promise<void>;
  /** Puts the feed at `scrollTop`; the elements there are mounted. */
  land: (scrollTop: number) => void;
}

export interface FeedEdgeJumpHandle {
  /** Where the feed is about to stand: its screen is to be mounted beside the
   *  one the person looks at. Null while the feed goes nowhere. */
  stagedScrollTop: number | null;
  jumpTo: (edge: FeedEdge) => void;
  /** Drops a jump that still waits for the feed's rest. */
  cancelJump: () => void;
}

export function useFeedEdgeJump({
  endScrollTop,
  laidOut,
  hasMoreElements,
  loadingMoreElements,
  onLoadMoreElements,
  land,
}: UseFeedEdgeJumpOptions): FeedEdgeJumpHandle {
  const [jump, setJump] = useState<FeedEdgeJump | null>(null);
  const landRef = useRef(land);
  landRef.current = land;

  const restIsAhead = hasMoreElements && !(jump?.restAnswered && !loadingMoreElements);

  // A page already on its way is waited for, then the rest is asked for. The
  // answer of a read that did start is dropped here: the feed's own state tells
  // how it ended, and a failed one is asked for once more and refused at once.
  useEffect(() => {
    if (jump?.edge !== "end" || !restIsAhead || loadingMoreElements) return;
    let current = true;
    void Promise.resolve(onLoadMoreElements?.({ rest: true })).then(() => {
      if (current) setJump({ edge: "end", restAnswered: true });
    });
    return () => {
      current = false;
    };
  }, [jump, loadingMoreElements, onLoadMoreElements, restIsAhead]);

  let stagedScrollTop: number | null = null;
  if (jump?.edge === "start") stagedScrollTop = 0;
  else if (jump?.edge === "end" && laidOut && !restIsAhead) stagedScrollTop = endScrollTop;

  useLayoutEffect(() => {
    if (stagedScrollTop === null) return;
    let frame = requestAnimationFrame(() => {
      landRef.current(stagedScrollTop);
      // The elements left behind go a frame later, so that the frame of the
      // jump has nothing to do but stand at the new place.
      frame = requestAnimationFrame(() => setJump(null));
    });
    return () => cancelAnimationFrame(frame);
  }, [stagedScrollTop]);

  const jumpTo = useCallback((edge: FeedEdge) => {
    // A held key repeats: the jump on its way goes on.
    setJump((current) => (current?.edge === edge ? current : { edge, restAnswered: false }));
  }, []);
  const cancelJump = useCallback(() => setJump(null), []);

  return { stagedScrollTop, jumpTo, cancelJump };
}
