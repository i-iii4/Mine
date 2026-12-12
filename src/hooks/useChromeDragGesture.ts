import {
  useCallback,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { chromeDoubleClick, startWindowDrag } from "@/lib/commands";
import { usePressDragGesture } from "@/hooks/usePressDragGesture";

interface UseChromeDragGestureOptions {
  disabled?: boolean;
  thresholdPx?: number;
  /** Narrows the place: a press this refuses keeps only its own click. */
  within?: (event: ReactPointerEvent<HTMLElement>) => boolean;
  /** The window starts to move: what the place showed under a resting
   *  pointer goes now. */
  onWindowDrag?: () => void;
  /** A double click on an empty part of the place does what a double click
   *  on a window's title bar does (SPEC_TABS.md, В88). */
  doubleClick?: boolean;
}

/** Where a press types or selects text: it never moves the window. */
const TEXT_ENTRY_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  ".cm-editor",
].join(", ");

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

/** The node of the place the event came from, or null when it came from
 *  outside it in the document: React hands a place the events of what its
 *  children portal elsewhere (a menu, a tooltip). */
function nodeInPlace(target: EventTarget | null, place: HTMLElement): Element | null {
  return target instanceof Element && place.contains(target) ? target : null;
}

/** Whether `node`, or something between it and the place, matches. */
function matchesWithin(node: Element, place: HTMLElement, selector: string): boolean {
  const found = node.closest(selector);
  return found !== null && place.contains(found);
}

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
 *   double click.
 */
export function useChromeDragGesture({
  disabled = false,
  thresholdPx,
  within,
  onWindowDrag,
  doubleClick = true,
}: UseChromeDragGestureOptions = {}) {
  const withinRef = useRef(within);
  withinRef.current = within;
  const onWindowDragRef = useRef(onWindowDrag);
  onWindowDragRef.current = onWindowDrag;

  const shouldStart = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const place = event.currentTarget;
    const node = nodeInPlace(event.target, place);
    if (node === null) return false;
    if (matchesWithin(node, place, TEXT_ENTRY_SELECTOR)) return false;
    return withinRef.current?.(event) ?? true;
  }, []);

  const onDragStart = useCallback(() => {
    onWindowDragRef.current?.();
    dragWindow();
  }, []);

  const gesture = usePressDragGesture({ disabled, thresholdPx, shouldStart, onDragStart });

  const handleDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (disabled || !doubleClick || event.button !== 0 || event.defaultPrevented) return;
    const place = event.currentTarget;
    const node = nodeInPlace(event.target, place);
    if (node === null || matchesWithin(node, place, CONTROL_SELECTOR)) return;
    void chromeDoubleClick().catch((error: unknown) => {
      console.error("Could not pass the double click to the window:", error);
    });
  }, [disabled, doubleClick]);

  return { ...gesture, onDoubleClick: handleDoubleClick };
}
