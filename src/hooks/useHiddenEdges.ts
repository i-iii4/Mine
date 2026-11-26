// Which edges of a box that scrolls sideways hide content past them, kept
// current while it scrolls, while it or what it holds changes size, and while
// its content changes (DESIGN_SYSTEM.md, «Растворение кромок»). The
// narrow window's bottom bar (`FadeScrollRow`, SPEC_NARROW_WINDOW.md, У13) and
// an article table wider than its box (`ArticleTable`, SPEC_READING_MODE.md,
// Ч5.3) dissolve those edges with `stripFadeMaskStyle`. The tab bar's strip
// counts its own: it knows its width from its tabs.

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { hiddenEdges } from "@/lib/edgeFade";

/** The edges of a sideways scrolling box that hide content past them. */
export type HiddenEdges = ReturnType<typeof hiddenEdges>;

/** What `useHiddenEdges` gives its box. */
export interface HiddenEdgesState {
  edges: HiddenEdges;
  /** Reads the box again; the box's `onScroll`. */
  sync: () => void;
}

/** Follow the hidden edges of the box in `ref`. The state changes only
 *  when an edge crosses the threshold, not on every pixel scrolled; a read
 *  that finds the same edges asks React for nothing. */
export function useHiddenEdges(ref: RefObject<HTMLElement | null>): HiddenEdgesState {
  const [edges, setEdges] = useState<HiddenEdges>({ left: false, right: false });
  const shown = useRef(edges);

  const sync = useCallback(() => {
    const node = ref.current;
    if (!node) return;
    const next = hiddenEdges(node.scrollLeft, node.clientWidth, node.scrollWidth);
    if (shown.current.left === next.left && shown.current.right === next.right) return;
    shown.current = next;
    setEdges(next);
  }, [ref]);

  // The box's width follows the window and its content what it shows.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    sync();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resize?.observe(node);
    for (const child of node.children) resize?.observe(child);
    const mutations = new MutationObserver(sync);
    mutations.observe(node, { childList: true, subtree: true, characterData: true });
    return () => {
      resize?.disconnect();
      mutations.disconnect();
    };
  }, [ref, sync]);

  return { edges, sync };
}
