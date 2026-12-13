// The keys between the open element's text and its panel (SPEC_KEYBOARD.md,
// «Списки элементов открытого элемента», СК1–СК10): a single ↓ from the
// element's root or from the very end of its text onto the panel's left button
// (`Source`, else `Connect`), → for the panel beside the text, a held arrow
// that scrolls the page instead, ← and → between the buttons, ↓ from them onto
// the related lists, the arrows along the rows, Enter, ⌘K and Escape, and the
// way back to where the focus came from. One listener in the capture phase of
// the window, before the editor, the element's Escape and ⌘K and the page hear
// the key. What the bottom bar shows of these keys the hook offers to it itself
// while the element is the open one, and the offer leaves with the panel
// (СК9; src/lib/barCommands.ts).

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useBarCommands, useKeyboardPlace } from "@/lib/barCommands";
import { commandById, commandPressed } from "@/lib/commandRegistry";
import {
  firstVisiblePanelRow,
  focusPanelRow,
  isPanelButton,
  isPanelRowItem,
  panelButtons,
  panelRowItems,
  panelRowKeyOf,
  panelRowsPlaceIn,
  type PanelRowsPlace,
} from "@/lib/detailPanelRows";
import { noteTextEndWithin, releaseTextCaret, type NoteTextEnd } from "@/lib/noteTextEnd";
import { isMenuOpen } from "@/lib/openMenus";
import { sidebarHoldsKeyboard } from "@/lib/sidebarKeyboardFocus";

/** Where the focus came into the panel from, for the way back (СК5). */
type RowsOrigin = "text" | "root";

/** Where the keyboard stands in the open element, for the bottom bar (СК9). */
type RelatedFocus = "button" | "row" | "text" | "root" | "other";

/** ⌘K on a row asked for its menu, `sequence` times so far (СК5). */
export interface PanelRowMenuRequest {
  rowKey: string;
  sequence: number;
}

/** What the bar's entries press (СК9, СК10). */
interface PanelActions {
  /** Into the panel, as ↓ or → does. */
  enter(): void;
  /** Press the button in focus, or open the row in focus, as Enter does. */
  open(): void;
  /** The row's menu, as ⌘K does. */
  openMenu(): void;
  /** From the buttons down to the first row, as ↓ does. */
  toRows(): void;
  /** Back to the element's root, as Escape does. */
  back(): void;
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

/** A ↓ pressed at the edge, not yet known as a single press or a hold
 *  (СК6): its `keyup` before the first repeat makes it a press, a repeat
 *  makes it a hold. `cross`: the press goes into the panel. */
interface PendingDown {
  from: RowsOrigin;
  cross: boolean;
}

/** What the panel holds for the keys now: its buttons, its rows and where it
 *  stands, by its first item (СК2). */
interface PanelNow {
  buttons: HTMLElement[];
  rows: HTMLElement[];
  at: PanelRowsPlace;
}

/** The keys of the panel of the open element whose panel holds
 *  `sectionsRef`. `active`: the element is the open one, not one that leaves
 *  (its full page dissolving, its window going) or one held out of sight while
 *  the window hands it over; only the open element's keys act and are shown. */
export function useDetailPanelRowKeys(
  sectionsRef: RefObject<HTMLElement | null>,
  active: boolean,
): DetailPanelRowKeys {
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  const [menuRequest, setMenuRequest] = useState<PanelRowMenuRequest | null>(null);
  const [place, setPlace] = useState<PanelRowsPlace | null>(null);
  const [hasRows, setHasRows] = useState(false);
  const [focus, setFocus] = useState<RelatedFocus>("other");
  const [buttonName, setButtonName] = useState<string | null>(null);
  // Whether ↓ or → crosses into the panel from where the keyboard stands: the
  // element's root, or the caret at the very end of its text (СК3, СК4).
  const [crossing, setCrossing] = useState(false);
  const originRef = useRef<RowsOrigin | null>(null);
  // The row whose menu ⌘K opened, which takes the keyboard back as it closes.
  const menuByKeyRef = useRef<string | null>(null);
  // What the bar's entries press, set by the listener's effect.
  const actionsRef = useRef<PanelActions | null>(null);
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);

  const requestMenu = useCallback((rowKey: string) => {
    menuByKeyRef.current = rowKey;
    setMenuRequest((current) => ({ rowKey, sequence: (current?.sequence ?? 0) + 1 }));
  }, []);

  // Where the panel stands, read after each drawing of it: the rows come with
  // the element's read and its associations (СК2).
  useLayoutEffect(() => {
    const sections = sectionsRef.current;
    const detail = sections?.closest("[data-detail-root]") ?? null;
    const rows = sections ? panelRowItems(sections) : [];
    const first = sections ? panelButtons(sections)[0] ?? rows[0] : undefined;
    const next = detail && first ? panelRowsPlaceIn(detail, first) : null;
    setPlace((current) => (current === next ? current : next));
    setHasRows((current) => (current === rows.length > 0 ? current : rows.length > 0));
  });

  useEffect(() => {
    const sections = sectionsRef.current;
    const detail = sections?.closest<HTMLElement>("[data-detail-root]") ?? null;
    if (!sections || !detail) return undefined;
    const rootNode = () => detail.querySelector<HTMLElement>("[data-detail-scroll]");
    // The root takes the keyboard whole: a caret left in the text would keep
    // the arrows and the typing in WebKit (`releaseTextCaret`).
    const focusRootNode = () => {
      rootNode()?.focus({ preventScroll: true });
      releaseTextCaret();
    };
    const text = (): NoteTextEnd | null => noteTextEndWithin(detail);
    // The last place the keyboard stood inside the element: a press on the
    // bar takes the focus to the bar's entry first.
    let lastInside: RelatedFocus = "other";
    let lastItem: HTMLElement | null = null;
    // The button ↓ went down to the rows from, for ↑ back (СК10).
    let descendedFrom: number | null = null;

    /** Where the way into the panel starts from `node`: the element's root, the
     *  caret at the very end of its text, or nowhere (СК3, СК4). The key reads
     *  it at its press, the bar's entry while the keyboard stands there. */
    const crossingFrom = (node: Element | null): RowsOrigin | null => {
      if (node === null) return null;
      if (node === rootNode()) return "root";
      const note = text();
      return note !== null && note.node.contains(node) && note.caretAtEnd() ? "text" : null;
    };

    const goBack = () => {
      const note = originRef.current === "text" ? text() : null;
      if (note) note.focusAtEnd({ scroll: true });
      else focusRootNode();
    };

    const panelNow = (): PanelNow | null => {
      const buttons = panelButtons(sections);
      const rows = panelRowItems(sections);
      const first = buttons[0] ?? rows[0];
      const at = first ? panelRowsPlaceIn(detail, first) : null;
      return first && at ? { buttons, rows, at } : null;
    };

    /** Where the way into the panel lands: its left button; without
     *  buttons the first row under the text, the first visible one beside
     *  it (СК3, СК4, СК10). */
    const enter = (panel: PanelNow, origin: RowsOrigin) => {
      const target = panel.buttons[0] ?? (panel.at === "below" ? panel.rows[0] : firstVisiblePanelRow(panel.rows));
      if (!target) return;
      originRef.current = origin;
      descendedFrom = null;
      focusPanelRow(target);
      releaseTextCaret();
    };

    const toRows = (panel: PanelNow, from: number) => {
      const first = panel.rows[0];
      if (!first) return;
      descendedFrom = from;
      focusPanelRow(first);
    };

    // A ↓ at the edge waits for its `keyup` or its first repeat (СК6).
    let pending: PendingDown | null = null;
    // A hold that left the text, waiting or held: the root holds the focus
    // meanwhile, so that it scrolls the page as on the root, and the caret
    // comes back with the `keyup` where it was, at the text's end or start.
    // The editor's text has no scroll to give a held key; the root takes the
    // caret out of the text with the focus (`focusRootNode`), or WebKit's arrow
    // would move it instead of scrolling.
    let heldFromText: "start" | "end" | null = null;
    const handTextToRoot = (edge: "start" | "end") => {
      heldFromText = edge;
      focusRootNode();
    };
    const endHoldFromText = () => {
      const edge = heldFromText;
      if (edge === null) return;
      heldFromText = null;
      if (document.activeElement !== rootNode()) return;
      if (edge === "end") text()?.focusAtEnd({ scroll: false });
      else text()?.focusAtStart({ scroll: false });
    };

    const onButtonKey = (event: KeyboardEvent, panel: PanelNow, button: HTMLElement) => {
      if (hasModifier(event)) return;
      const index = panel.buttons.indexOf(button);
      switch (event.key) {
        case "ArrowLeft": {
          const previous = panel.buttons[index - 1];
          if (previous) {
            take(event);
            focusPanelRow(previous);
            return;
          }
          // Under the text ← from the left button is the element's own, into
          // the sidebar (М9); beside it ← leaves the panel.
          if (panel.at !== "beside") return;
          take(event);
          if (!event.repeat) goBack();
          return;
        }
        case "ArrowRight": {
          take(event);
          const next = panel.buttons[index + 1];
          if (next) focusPanelRow(next);
          return;
        }
        case "ArrowDown":
          take(event);
          toRows(panel, index);
          return;
        case "ArrowUp":
          take(event);
          if (panel.at === "below" && !event.repeat) goBack();
          return;
        case "Enter":
          // The button's own press, as a click (СК10); a held Enter presses
          // it once.
          if (event.repeat) take(event);
          return;
        case "Escape":
          take(event);
          focusRootNode();
          return;
      }
    };

    const onRowKey = (event: KeyboardEvent, panel: PanelNow, item: HTMLElement) => {
      const index = panel.rows.indexOf(item);
      if (commandById("element-menu-open").matches?.(event)) {
        take(event);
        const rowKey = panelRowKeyOf(item);
        if (!event.repeat && rowKey !== null) requestMenu(rowKey);
        return;
      }
      // ⌘↵ opens the row's element in a new tab, ⇧⌘↵ in a new window: the
      // row's own click with those keys (SPEC_KEYBOARD.md; SPEC_TABS.md, В82).
      if (commandPressed("open-in-new-tab", event) || commandPressed("open-in-new-window", event)) {
        take(event);
        if (!event.repeat) {
          item.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, shiftKey: event.shiftKey }));
        }
        return;
      }
      if (hasModifier(event)) return;
      switch (event.key) {
        case "ArrowDown": {
          take(event);
          const next = panel.rows[index + 1];
          if (next) focusPanelRow(next);
          return;
        }
        case "ArrowUp": {
          take(event);
          const previous = panel.rows[index - 1];
          if (previous) {
            focusPanelRow(previous);
            return;
          }
          if (event.repeat) return;
          // Up to the button the keyboard came down from, else the left one
          // (СК10); a panel without buttons under the text goes back.
          const button = panel.buttons[descendedFrom ?? 0] ?? panel.buttons[0];
          if (button) focusPanelRow(button);
          else if (panel.at === "below") goBack();
          return;
        }
        case "ArrowLeft":
          // Under the text ← is the element's own, into the sidebar (М9).
          if (panel.at !== "beside") return;
          take(event);
          if (!event.repeat) goBack();
          return;
        case "Enter":
          take(event);
          if (!event.repeat) item.click();
          return;
        case "Escape":
          take(event);
          focusRootNode();
          return;
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown") pending = null;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") endHoldFromText();
      if (event.defaultPrevented || event.isComposing || !activeRef.current) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !detail.contains(active)) return;
      if (isMenuOpen() || document.querySelector("[data-image-preview-overlay]") !== null) return;
      // A sidebar row holds the keyboard while the page's focus stays here (М5).
      if (sidebarHoldsKeyboard()) return;
      const panel = panelNow();
      if (!panel) return;
      if (panel.buttons.includes(active)) {
        onButtonKey(event, panel, active);
        return;
      }
      if (panel.rows.includes(active)) {
        onRowKey(event, panel, active);
        return;
      }
      if (hasModifier(event)) return;
      const onRoot = active === rootNode();
      const note = onRoot ? null : text();
      const inText = note !== null && note.node.contains(active);
      if (!onRoot && !inText) return;
      // The first repeat of a ↓ that waited: a hold, which scrolls the page
      // from this step on, as on the root (СК6). WebKit's own scrolling of a
      // held arrow starts on this repeat only if nothing stops it.
      if (event.key === "ArrowDown" && event.repeat && pending !== null) {
        pending = null;
        return;
      }
      // A hold in the text that brought the caret to the text's end (↓) or
      // start (↑) goes on as a hold of the page, to its very bottom or top,
      // the caret kept there (СК6).
      if (inText && event.repeat && heldFromText === null) {
        if (event.key === "ArrowDown" && note.caretAtEnd()) {
          take(event);
          handTextToRoot("end");
        } else if (event.key === "ArrowUp" && note.caretAtStart()) {
          take(event);
          handTextToRoot("start");
        }
        return;
      }
      const down = commandPressed("element-to-related-below", event);
      const right = panel.at === "beside" && commandPressed("element-to-related-beside", event);
      if (!down && !right) return;
      const from = crossingFrom(active);
      if (from === null) return;
      if (down) {
        // On the root a ↓ waits only where the panel stands under the text;
        // beside it it scrolls as before. At the text's end it waits beside
        // it too: a hold scrolls the page, a single press does nothing.
        if (from === "root" && panel.at !== "below") return;
        // The repeats of a hold already told apart scroll the root as before.
        if (event.repeat) return;
        take(event);
        pending = { from, cross: panel.at === "below" };
        if (from === "text") handTextToRoot("end");
        return;
      }
      // → beside the text: no hold to tell apart, it crosses on its press.
      take(event);
      if (!event.repeat) enter(panel, from);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const press = event.key === "ArrowDown" ? pending : null;
      if (event.key === "ArrowDown") pending = null;
      const panel = press?.cross ? panelNow() : null;
      if (press === null || !panel) {
        endHoldFromText();
        return;
      }
      heldFromText = null;
      enter(panel, press.from);
    };

    // The window lost the keyboard: no `keyup` will come.
    const onWindowBlur = () => {
      pending = null;
      endHoldFromText();
    };

    // Where the keyboard stands, for the bar; the focus on the root or in the
    // text forgets where it came from: an item reached from there by Tab goes
    // back to the root (СК5).
    const focusOf = (target: Element | null): RelatedFocus => {
      // The bar's entries press for the place the keyboard came from.
      if (target?.closest("[data-bottom-action-bar]")) return lastInside;
      if (target === null || !detail.contains(target)) return "other";
      if (isPanelButton(target)) return "button";
      if (isPanelRowItem(target)) return "row";
      if (target === rootNode()) return "root";
      return text()?.node.contains(target) ? "text" : "other";
    };
    // The bar's entry into the panel follows the caret, which moves with no
    // focus event; read a frame after the selection changed, once the editor
    // has taken it in. A press on the bar acts for the place before it.
    let crossingFrame = 0;
    const readCrossing = () => {
      crossingFrame = 0;
      const node = document.activeElement;
      if (node?.closest("[data-bottom-action-bar]")) return;
      setCrossing(crossingFrom(node) !== null);
    };
    // Only the caret in the note's text moves the entry; elsewhere the focus
    // alone says where the keyboard stands.
    const onSelectionChange = () => {
      if (crossingFrame !== 0) return;
      const node = document.activeElement;
      if (node === null || !(text()?.node.contains(node) ?? false)) return;
      crossingFrame = window.requestAnimationFrame(readCrossing);
    };

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      readCrossing();
      const now = focusOf(target);
      setFocus(now);
      if (now !== "other") lastInside = now;
      if (isPanelButton(target) || isPanelRowItem(target)) {
        lastItem = target;
        setButtonName(isPanelButton(target) ? target.textContent?.trim() ?? null : null);
      }
      if (isPanelRowItem(target)) {
        setFocusedRowKey(panelRowKeyOf(target));
        return;
      }
      if (now === "root" || now === "text") originRef.current = null;
      if (heldFromText !== null && now !== "root") {
        heldFromText = null;
        pending = null;
      }
    };
    const onFocusOut = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // Out of the page or to nothing: the next focus says where it went.
      const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      if (next !== null) setFocus(focusOf(next));
      // To nothing: the keys then go to the page's body, where ↓ crosses nowhere.
      else queueMicrotask(readCrossing);
      if (!isPanelRowItem(target)) return;
      const rowKey = panelRowKeyOf(target);
      setFocusedRowKey((current) => (current === rowKey ? null : current));
    };

    actionsRef.current = {
      enter: () => {
        const panel = panelNow();
        if (panel) enter(panel, lastInside === "text" ? "text" : "root");
      },
      open: () => {
        if (!lastItem?.isConnected) return;
        // A button that opens a menu (`Connect`) opens it as from the keyboard,
        // the focus on it: its menu answers the key, not a click, and gives the
        // focus back to it as it closes (СК10). Any other press is a click.
        if (isPanelButton(lastItem) && lastItem.hasAttribute("aria-haspopup")) {
          lastItem.focus({ preventScroll: true });
          lastItem.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
          return;
        }
        lastItem.click();
      },
      openMenu: () => {
        const rowKey = lastItem && isPanelRowItem(lastItem) ? panelRowKeyOf(lastItem) : null;
        if (!lastItem || rowKey === null) return;
        lastItem.focus({ preventScroll: true });
        requestMenu(rowKey);
      },
      toRows: () => {
        const panel = panelNow();
        const from = panel && lastItem ? panel.buttons.indexOf(lastItem) : -1;
        if (panel) toRows(panel, Math.max(0, from));
      },
      back: focusRootNode,
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("keyup", onKeyUp, { capture: true });
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("selectionchange", onSelectionChange);
    setFocus(focusOf(document.activeElement));
    readCrossing();
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("keyup", onKeyUp, { capture: true });
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("selectionchange", onSelectionChange);
      if (crossingFrame !== 0) window.cancelAnimationFrame(crossingFrame);
      actionsRef.current = null;
    };
  }, [requestMenu, sectionsRef]);

  // The bar's entries while the keys act (СК9, СК10): the open element only, with a
  // panel to go to, and not while a sidebar row holds the keyboard (М5). The way
  // in stands on the root and at the very end of the text; a button's and a
  // row's commands replace the element's own, as the `related` context excludes
  // the `element` one. The offer leaves with the panel (src/lib/barCommands.ts).
  const keyboard = useKeyboardPlace();
  const live = active && !keyboard.sidebarHolds && place !== null;
  const onButton = live && focus === "button";
  const onRow = live && focus === "row";
  const press = (act: keyof PanelActions) => () => actionsRef.current?.[act]();
  useBarCommands({
    [place === "beside" ? "element-to-related-beside" : "element-to-related-below"]:
      live && crossing && { run: press("enter") },
    "related-buttons-navigate": onButton && {},
    "related-navigate": onRow && {},
    "related-open": (onButton && buttonName !== null && { run: press("open"), name: buttonName })
      || (onRow && { run: press("open") }),
    "related-to-list": onButton && hasRows && { run: press("toRows") },
    "related-menu": onRow && { run: press("openMenu"), command: "element-menu-open" },
    "related-back": (onButton || onRow) && { run: press("back") },
  });

  const rowMenuClosed = useCallback((rowKey: string) => {
    if (menuByKeyRef.current !== rowKey) return;
    menuByKeyRef.current = null;
    const item = panelRowItems(sectionsRef.current ?? document).find((candidate) => panelRowKeyOf(candidate) === rowKey);
    item?.focus({ preventScroll: true });
  }, [sectionsRef]);

  return { focusedRowKey, menuRequest, rowMenuClosed };
}
