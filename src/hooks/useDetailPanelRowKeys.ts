// The keys between the open card's text and its lists of cards
// (SPEC_KEYBOARD.md, «Списки карточек открытой карточки», СК1–СК8): ↓ or →
// from the very end of the text or off the card's root onto a row, the arrows
// along the rows, Enter, ⌘K and Escape on a row, and the way back to where the
// focus came from. One listener in the capture phase of the window, before the
// editor, the card's Escape and ⌘K and the page hear the key.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { commandById } from "@/lib/commandRegistry";
import {
  firstVisiblePanelRow,
  focusPanelRow,
  isPanelRowItem,
  panelRowItems,
  panelRowCameIntoView,
  panelRowKeyOf,
  panelRowPastView,
  panelRowsPlaceIn,
  type PanelRowsPlace,
} from "@/lib/detailPanelRows";
import { noteTextEndWithin } from "@/lib/noteTextEnd";
import { isMenuOpen } from "@/lib/openMenus";

/** Where the focus came onto the rows from, for the way back (СК5). */
type RowsOrigin = "text" | "root";

/** ⌘K on a row asked for its menu, `sequence` times so far (СК5). */
export interface PanelRowMenuRequest {
  rowKey: string;
  sequence: number;
}

export interface DetailPanelRowKeys {
  /** The row whose item holds the focus. */
  focusedRowKey: string | null;
  /** The row ⌘K asked a menu of, and how many times. */
  menuRequest: PanelRowMenuRequest | null;
  /** A row's menu closed: the keyboard comes back to the row when ⌘K had
   *  opened it (СК5, as М7). */
  rowMenuClosed(rowKey: string): void;
}

/** The key is this listener's: nothing after it hears it. */
function take(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

function hasModifier(event: KeyboardEvent): boolean {
  return event.metaKey || event.altKey || event.ctrlKey || event.shiftKey;
}

/** The arrow that crosses from the text or the root into a list standing
 *  there (СК2). */
function crossingKey(place: PanelRowsPlace): string {
  return place === "below" ? "ArrowDown" : "ArrowRight";
}

/** The keys of the lists of cards of the open card whose panel holds
 *  `sectionsRef`. */
export function useDetailPanelRowKeys(sectionsRef: RefObject<HTMLElement | null>): DetailPanelRowKeys {
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  const [menuRequest, setMenuRequest] = useState<PanelRowMenuRequest | null>(null);
  const originRef = useRef<RowsOrigin | null>(null);
  // The row whose menu ⌘K opened, which takes the keyboard back as it closes.
  const menuByKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const sections = sectionsRef.current;
    const detail = sections?.closest<HTMLElement>("[data-detail-root]") ?? null;
    if (!sections || !detail) return undefined;
    const cardRoot = () => detail.querySelector<HTMLElement>("[data-detail-scroll]");

    const focusCardRoot = () => cardRoot()?.focus({ preventScroll: true });

    const goBack = () => {
      const text = originRef.current === "text" ? noteTextEndWithin(detail) : null;
      if (text) text.focusAtEnd();
      else focusCardRoot();
    };

    const enter = (item: HTMLElement | undefined, origin: RowsOrigin) => {
      if (!item) return;
      originRef.current = origin;
      focusPanelRow(item);
    };

    const onRowKey = (event: KeyboardEvent, items: HTMLElement[], item: HTMLElement, place: PanelRowsPlace) => {
      const index = items.indexOf(item);
      if (commandById("element-menu-open").matches?.(event)) {
        take(event);
        const rowKey = panelRowKeyOf(item);
        if (event.repeat || rowKey === null) return;
        menuByKeyRef.current = rowKey;
        setMenuRequest((current) => ({ rowKey, sequence: (current?.sequence ?? 0) + 1 }));
        return;
      }
      if (hasModifier(event)) return;
      switch (event.key) {
        case "ArrowDown": {
          take(event);
          const next = items[index + 1];
          if (next) focusPanelRow(next);
          return;
        }
        case "ArrowUp": {
          take(event);
          const previous = items[index - 1];
          if (previous) focusPanelRow(previous);
          else if (place === "below" && !event.repeat) goBack();
          return;
        }
        case "ArrowLeft":
          // Under the text ← is the card's own, into the sidebar (М9).
          if (place !== "beside") return;
          take(event);
          if (!event.repeat) goBack();
          return;
        case "Enter":
          take(event);
          if (!event.repeat) item.click();
          return;
        case "Escape":
          take(event);
          focusCardRoot();
          return;
      }
    };

    // ↓ on the root scrolls the card as before until the first row has come
    // into view, and stops there (СК4, СК6). WebKit scrolls a held arrow key on
    // its own until the key is let go, whatever the repeats' default, and a
    // single press scrolls a step past: the card's scroll is held at that place
    // in the frame it passes it, which also stops the engine's own scrolling.
    // Held until the person scrolls otherwise or presses another key.
    let scrollStop: HTMLElement | null = null;
    const holdScrollAtFirstRow = (event: Event) => {
      if (scrollStop === null || event.target !== scrollStop) return;
      const first = panelRowItems(sections)[0];
      const past = first ? panelRowPastView(first) : null;
      // Whole pixels, rounded so that the row's bottom stands in view: the
      // scroll lands on whole pixels, the row on fractions of one.
      if (past !== null && panelRowCameIntoView(past)) scrollStop.scrollTop += Math.ceil(past);
    };
    const releaseScrollStop = () => {
      scrollStop = null;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown") releaseScrollStop();
      if (event.defaultPrevented || event.isComposing) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !detail.contains(active)) return;
      if (isMenuOpen() || document.querySelector("[data-image-preview-overlay]") !== null) return;
      const items = panelRowItems(sections);
      const first = items[0];
      if (!first) return;
      const place = panelRowsPlaceIn(detail, first);
      if (place === null) return;
      if (items.includes(active)) {
        onRowKey(event, items, active, place);
        return;
      }
      if (!commandById("element-to-card-rows").matches?.(event) || event.key !== crossingKey(place)) return;
      if (active === cardRoot()) {
        // Under the text the card scrolls as before until the first row has
        // come into view (СК4); the press after that crosses, onto the first
        // row seen whole: the first row, unless the card went past it.
        if (place === "below") {
          const past = panelRowPastView(first);
          if (past === null) return;
          if (!panelRowCameIntoView(past)) {
            scrollStop = active;
            return;
          }
        }
        take(event);
        if (!event.repeat) enter(firstVisiblePanelRow(items), "root");
        return;
      }
      if (noteTextEndWithin(detail)?.caretAtEnd()) {
        take(event);
        if (!event.repeat) enter(place === "below" ? first : firstVisiblePanelRow(items), "text");
      }
    };

    // The focus on the root or in the text forgets where it came from: a row
    // reached from there by Tab goes back to the root (СК5).
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (isPanelRowItem(target)) {
        setFocusedRowKey(panelRowKeyOf(target));
        return;
      }
      if (target !== null && (target === cardRoot() || noteTextEndWithin(detail)?.element.contains(target))) {
        originRef.current = null;
      }
    };
    const onFocusOut = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!isPanelRowItem(target)) return;
      const rowKey = panelRowKeyOf(target);
      setFocusedRowKey((current) => (current === rowKey ? null : current));
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    detail.addEventListener("focusin", onFocusIn);
    detail.addEventListener("focusout", onFocusOut);
    detail.addEventListener("focusout", releaseScrollStop);
    detail.addEventListener("scroll", holdScrollAtFirstRow, { capture: true, passive: true });
    detail.addEventListener("wheel", releaseScrollStop, { capture: true, passive: true });
    detail.addEventListener("pointerdown", releaseScrollStop, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      detail.removeEventListener("focusin", onFocusIn);
      detail.removeEventListener("focusout", onFocusOut);
      detail.removeEventListener("focusout", releaseScrollStop);
      detail.removeEventListener("scroll", holdScrollAtFirstRow, { capture: true });
      detail.removeEventListener("wheel", releaseScrollStop, { capture: true });
      detail.removeEventListener("pointerdown", releaseScrollStop, { capture: true });
    };
  }, [sectionsRef]);

  const rowMenuClosed = useCallback((rowKey: string) => {
    if (menuByKeyRef.current !== rowKey) return;
    menuByKeyRef.current = null;
    const item = panelRowItems(sectionsRef.current ?? document).find((candidate) => panelRowKeyOf(candidate) === rowKey);
    item?.focus({ preventScroll: true });
  }, [sectionsRef]);

  return { focusedRowKey, menuRequest, rowMenuClosed };
}
