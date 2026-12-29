import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { beginElementDrag, elementDragHanded, elementDropIsHere, endElementDrag, reportElementAction, updateElementDrag } from "@/lib/commands";
import { reportElements } from "@/lib/elementReports";
import type { DragDrawer, PageDrag } from "@/lib/pageDrag";
import { listenPage } from "@/lib/pageEvents";
import { sameDropWord, type DropWord } from "@/lib/remoteElementDrop";
import { logTabBarFailure } from "@/lib/tabBarFailure";
import type { ElementDragDrawer, ElementDragPlace, ElementStack, ScreenPoint, TabView } from "@/types";

/** The backend's word of who draws the dragged element to the drag's end
 *  (`ELEMENT_DRAG_VIEW_EVENT` in src-tauri/src/tabs/drag.rs). */
export const ELEMENT_DRAG_VIEW_EVENT = "element-drag-view";
/** The backend's word of where the dragged elements are (`ELEMENT_DRAG_PLACE_EVENT`). */
export const ELEMENT_DRAG_PLACE_EVENT = "element-drag-place";

/** The backend's word that it cancelled the drag (`ELEMENT_DRAG_LOST_EVENT`). */
export const ELEMENT_DRAG_LOST_EVENT = "element-drag-lost";

/** What the page drags, as the backend needs it. */
export interface ElementDragAcrossInput {
  /** This page's count of its drags: a new one is a new drag. */
  drag: number;
  title: string;
  views: TabView[];
  slugs: string[];
  confirm: boolean;
  /** The collections that hold every dragged element already. */
  connected: string[];
  /** Where the button went down on the page. */
  press: ScreenPoint;
  /** The element as the outside window draws it; `null` until the page has it. */
  stack: ElementStack | null;
}

/** What the page does with elements dragged past its own edges. */
export interface ElementDragAcross {
  /** Asked as the elements are let go: whether that was over this page, which
   *  then does what its caption said. Over its window's bar, another window
   *  or none the backend took the drop. */
  letGo: () => Promise<boolean>;
  /** Who draws the dragged element to the drag's end: drawn in the outside window,
   *  the page's own goes unseen (SPEC_OUTSIDE_WINDOW.md, ПК2). */
  drawer: DragDrawer;
}

function logFailure(error: unknown): void {
  logTabBarFailure("drag the elements past the window", error);
}

/**
 * Elements dragged in this tab's page past its edges (SPEC_OUTSIDE_WINDOW.md,
 * ПК1 to ПК8; SPEC_TABS.md, В86).
 *
 * The page owns the drag. As it begins the backend hears what is dragged and
 * follows the pointer over every window until the button goes up: it draws
 * the element outside, tells the bar or another window's page under the pointer,
 * and lands the elements where they are let go. This page tells the backend
 * what a drop on it would do and where it goes (`pageDrag`, SPEC_DRAG_ACTIONS.md,
 * ДП12, ДП25), what
 * came of the element after the drag began (its title and look once read) and
 * that the drag ended; it hears who draws the element to the end, and what a
 * drop elsewhere would do. Once its own is unseen it says so, and the outside
 * window begins to move the element: never both. Every report is numbered and waits for the one
 * before (`reportElements`).
 */
export function useElementDragAcrossWindows({
  enabled,
  drag,
  pageDrag,
  onLost,
}: {
  enabled: boolean;
  drag: ElementDragAcrossInput | null;
  pageDrag: PageDrag;
  /** The backend cancelled the drag: another desktop or other screens
   *  (SPEC_OUTSIDE_WINDOW.md, ПК5). */
  onLost: () => void;
}): ElementDragAcross {
  /** The report that began the running drag, or `null` with none. */
  const begun = useRef<number | null>(null);
  const latest = useRef(drag);
  latest.current = drag;
  /** What the backend has of the running drag. */
  const told = useRef<{ title: string; connected: string[]; stack: boolean }>({ title: "", connected: [], stack: false });
  const [drawer, setDrawer] = useState<DragDrawer>("undecided");

  const running = enabled && drag !== null ? drag.drag : null;

  useEffect(() => {
    if (running === null) return;
    const input = latest.current;
    if (!input) return;
    const { title, views, slugs, confirm, connected, press, stack } = input;
    told.current = { title, connected, stack: stack !== null };
    let ended = false;
    reportElements((seq) => {
      if (!ended) begun.current = seq;
      return beginElementDrag(seq, { title, views, slugs, confirm, connected, press, stack });
    }).catch((error: unknown) => {
      logFailure(error);
      if (!ended) setDrawer("page");
    });
    let said: DropWord = { action: null, into: null };
    const tellAction = () => {
      // The end of the drag names nothing: the drop is asked for.
      if (pageDrag.shown() === null) return;
      const now = pageDrag.ownWord();
      if (sameDropWord(now, said)) return;
      said = now;
      reportElements((seq) => reportElementAction(seq, now.action, now.into)).catch(logFailure);
    };
    const stopTelling = pageDrag.subscribe(tellAction);
    tellAction();
    return () => {
      ended = true;
      begun.current = null;
      stopTelling();
      setDrawer("undecided");
      reportElements((seq) => endElementDrag(seq)).catch(logFailure);
    };
  }, [pageDrag, running]);

  // An element read after the drag began: its title, its collections, and its
  // look for outside.
  useEffect(() => {
    if (running === null || drag === null) return;
    const { title, connected, stack } = drag;
    const sent = told.current;
    const sameCollections = connected.length === sent.connected.length && connected.every((tag) => sent.connected.includes(tag));
    if (title === sent.title && sameCollections && (sent.stack || stack === null)) return;
    told.current = { title, connected, stack: sent.stack || stack !== null };
    reportElements((seq) => updateElementDrag(seq, { title, connected, stack })).catch(logFailure);
  }, [drag, running]);

  useEffect(() => {
    if (!enabled) return;
    const subscriptions = [
      listenPage<ElementDragDrawer>(ELEMENT_DRAG_VIEW_EVENT, (event) => {
        if (event.payload.seq === begun.current) setDrawer(event.payload.outside ? "outside" : "page");
      }),
      listenPage<ElementDragPlace>(ELEMENT_DRAG_PLACE_EVENT, (event) => {
        if (event.payload.seq === begun.current) pageDrag.hearPlace(event.payload);
      }),
      listenPage<number>(ELEMENT_DRAG_LOST_EVENT, (event) => {
        if (event.payload === begun.current) onLost();
      }),
    ];
    return () => {
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten(), () => undefined);
    };
  }, [enabled, onLost, pageDrag]);

  // The page's element is unseen from this frame on: the outside window's goes on.
  useLayoutEffect(() => {
    if (drawer !== "outside") return;
    const frame = requestAnimationFrame(() => {
      reportElements((seq) => elementDragHanded(seq)).catch(logFailure);
    });
    return () => cancelAnimationFrame(frame);
  }, [drawer]);

  const letGo = useCallback((): Promise<boolean> => {
    // No tab's page: nothing follows its drags past the window.
    if (!enabled) return Promise.resolve(true);
    return reportElements(() => elementDropIsHere()).catch((error: unknown) => {
      logFailure(error);
      return false;
    });
  }, [enabled]);

  // No tab's page: nothing but the page draws its drags.
  return { letGo, drawer: enabled ? drawer : "page" };
}
