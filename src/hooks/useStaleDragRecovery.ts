import { useEffect } from "react";

/**
 * Ends a drag whose release never arrived.
 *
 * A pointer drag ends when its button is released. WebKit sometimes keeps that
 * release from the page, for instance when its own native drag takes over an
 * image, so the app goes on believing a drag is under way: every collection
 * row then swallows its click and no sidebar preview opens, in the feed and in
 * an open element alike, until the app restarts.
 *
 * The primary button cannot be pressed again while a drag still holds it, so
 * a fresh press while a drag is recorded proves that drag is over. The press
 * cancels it in dnd-kit and resets the app's drag state before the click that
 * follows, which then works as usual.
 */
export function useStaleDragRecovery(dragActive: boolean, resetDragState: () => void): void {
  useEffect(() => {
    if (!dragActive) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      cancelLibraryDrag();
      resetDragState();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [dragActive, resetDragState]);
}

/**
 * A right press lets go of what is dragged and opens no menu (SPEC_DRAG_ACTIONS.md,
 * ДП5; decision of the user 28.12.2026). In a tab the backend takes the press
 * before the page while elements are dragged, over any window of Mine; this
 * answers for the rest: a picture, a text, a collection's row.
 */
export function useRightPressCancelsDrag(dragActive: boolean): void {
  useEffect(() => {
    if (!dragActive) return;
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelLibraryDrag();
    };
    window.addEventListener("contextmenu", onContextMenu, true);
    return () => window.removeEventListener("contextmenu", onContextMenu, true);
  }, [dragActive]);
}

/**
 * Cancels the drag dnd-kit holds; its `onDragCancel` follows. The library gives
 * no call for it, but its pointer sensor listens on the window for
 * `visibilitychange`, which a browser fires on the document: this one reaches
 * the sensor alone. An Escape made up for it would close whatever hears Escape
 * on its way, such as the sidebar over the feed.
 */
export function cancelLibraryDrag(): void {
  window.dispatchEvent(new Event("visibilitychange"));
}
