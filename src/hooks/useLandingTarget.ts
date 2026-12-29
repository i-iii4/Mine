import { useCallback, useEffect, useRef, useState } from "react";
import { NO_DRAG_TARGET, type DragTarget } from "@/lib/dragAction";
import type { PageDrop } from "@/lib/pageDrag";

/** What of the page stays bright under what was dropped on it, until that is
 *  gone (SPEC_DRAG_ACTIONS.md, ДП22, п. 6): a collection's row or the
 *  sidebar's field, whatever took the drop there. */
export interface LandingTarget {
  target: DragTarget;
  /** `drop` was let go: what it lands on is bright, if it has a place. */
  hold: (drop: PageDrop) => void;
  /** It is gone in `ms`: the target answers the pointer alone again. */
  release: (ms: number) => void;
}

export function useLandingTarget(): LandingTarget {
  const [target, setTarget] = useState<DragTarget>(NO_DRAG_TARGET);
  const timer = useRef<number | undefined>(undefined);
  const release = useCallback((ms: number) => {
    window.clearTimeout(timer.current);
    if (ms === 0) setTarget(NO_DRAG_TARGET);
    else timer.current = window.setTimeout(() => setTarget(NO_DRAG_TARGET), ms);
  }, []);
  const hold = useCallback(({ target: under, action }: PageDrop) => {
    window.clearTimeout(timer.current);
    const lit = under.kind === "collection" ? under.at === "row" && action !== null : action === "new_collection";
    setTarget(lit ? under : NO_DRAG_TARGET);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { target, hold, release };
}
