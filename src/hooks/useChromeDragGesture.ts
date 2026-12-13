import {
  useCallback,
  useEffect,
  useId,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { chromeDoubleClick, startWindowDrag } from "@/lib/commands";
import { usePressDragGesture } from "@/hooks/usePressDragGesture";
import {
  matchesWithin,
  nodeInPlace,
  pressMovesWindow,
  registerWindowDragPlace,
  TEXT_ENTRY_SELECTOR,
  WINDOW_DRAG_PLACE_ATTRIBUTE,
  type WindowDragPress,
} from "@/lib/windowDragPlaces";

interface UseChromeDragGestureOptions {
  disabled?: boolean;
  thresholdPx?: number;
  /** Narrows the place: a press this refuses keeps only its own click. It
   *  reads the press a page hears and the point the native side asks about
   *  alike, so it takes only what both have. */
  within?: (press: WindowDragPress) => boolean;
  /** A double click on an empty part of the place does what a double click
   *  on a window's title bar does (SPEC_TABS.md, В88). */
  doubleClick?: boolean;
}

/** What answers a click of its own: a double click there is two clicks of
 *  the control, not a double click on the window's chrome. */
const CONTROL_SELECTOR = [
  "button",
  "a[href]",
  "[role='button']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='option']",
  "[role='switch']",
  "[role='checkbox']",
  TEXT_ENTRY_SELECTOR,
].join(", ");

function dragWindow() {
  // The backend finds this tab's window: a tab page moved into another
  // window still names the first one itself (SPEC_TABS.md, В22, В23).
  void startWindowDrag().catch((error: unknown) => {
    console.error("Could not start dragging the window:", error);
  });
}

/**
 * A place the window is dragged by (SPEC_TABS.md, В88): the tab bar's slots,
 * the page's top row, the band over the open element's window, that window's
 * header and the bottom bar. Spread on the place's element, it serves
 * everything inside it:
 *
 * - a press that travels past the threshold drags the window of this page,
 *   and the click that follows is dropped, so a control pressed and dragged
 *   does not act;
 * - a press that stays below the threshold is the control's own click;
 * - a press in a field or an editor never drags: there it selects text;
 * - a double click on an empty part asks the backend for the title bar's
 *   double click;
 * - in a window that is not active the page hears no press at all (В85): the
 *   place's node carries a key, and the native side asks the page whether a
 *   press it saw lies on a place (windowDragPlaces.ts), by the same rule.
 */
export function useChromeDragGesture({
  disabled = false,
  thresholdPx,
  within,
  doubleClick = true,
}: UseChromeDragGestureOptions = {}) {
  const withinRef = useRef(within);
  withinRef.current = within;

  const rule = useCallback((press: WindowDragPress) => withinRef.current?.(press) ?? true, []);
  const shouldStart = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => pressMovesWindow(event.currentTarget, event, rule),
    [rule],
  );

  const key = useId();
  useEffect(() => (disabled ? undefined : registerWindowDragPlace(key, rule)), [disabled, key, rule]);

  const gesture = usePressDragGesture({ disabled, thresholdPx, shouldStart, onDragStart: dragWindow });

  const handleDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (disabled || !doubleClick || event.button !== 0 || event.defaultPrevented) return;
    const place = event.currentTarget;
    const node = nodeInPlace(event.target, place);
    if (node === null || matchesWithin(node, place, CONTROL_SELECTOR)) return;
    void chromeDoubleClick().catch((error: unknown) => {
      console.error("Could not pass the double click to the window:", error);
    });
  }, [disabled, doubleClick]);

  return {
    ...gesture,
    onDoubleClick: handleDoubleClick,
    [WINDOW_DRAG_PLACE_ATTRIBUTE]: disabled ? undefined : key,
  };
}
