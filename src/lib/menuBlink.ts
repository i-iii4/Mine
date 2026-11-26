// src/lib/menuBlink.ts: the blink of a chosen menu item (user's decision of
// 13.11.2026; DESIGN_SYSTEM.md, «Нажатие»; SPEC_MOTION_LEVELS.md, РД5). An
// item of a dropdown or a context menu chosen by the pointer, Enter or Space
// blinks once, as in the menus of macOS: its highlight goes out for the first
// half of `MOTION_MENU_BLINK_MS` and comes back for the second, then the menu
// closes and the item's command runs. It is a sign that the choice was taken,
// as the shake of a refused name is a refusal: no motion, outside the roles,
// the same on every level, Off included, and from the keyboard too. Every
// chosen item blinks, one whose own select keeps the menu open too: Copy
// Media and the rows of a new element's collection (decisions of 20.11.2026 and
// 21.11.2026). A check and a choice of a value, which show the result in
// place, are other components and do not blink; neither does an item that
// opens a submenu or a disabled one.
//
// The item keeps the menu open while it blinks (its select is prevented) and
// is chosen again once the blink is over, the way the menu chooses it, so the
// menu closes, unless the item's own select keeps it open, and the command
// runs as without the blink, exactly once: a second press or Enter during the
// blink chooses nothing.
//
// One choice at a time in a menu, its submenus included (21.11.2026): while
// an item blinks, a press on another item of the same menu chooses nothing,
// and neither does an item of a menu that is closing, whether it is pressed
// then or its blink ends then. Otherwise a second item pressed during the
// first one's blink ran its command too, once the first had closed the menu
// and the menu's closing motion still held the second item: two elements from
// one Create Element. The menu's root (`DropdownMenu`) keeps the scope the
// items share (`MenuBlinkScopeContext`).
//
// A row of a menu with a search field is not the menu's own item: the menu
// chooses it itself, by a press or by Enter in the field. Such a row blinks
// the same way through `useMenuRowBlink` (user's decision of 15.11.2026).

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { MOTION_MENU_BLINK_MS } from "./motion";

/** The attribute an item carries while its highlight is out (global.css). */
export const MENU_BLINK_ATTRIBUTE = "data-menu-blink";

let blinkMs: number = MOTION_MENU_BLINK_MS;

/** The blink's whole length: its highlight out for the first half, back for
 *  the second. */
export function menuBlinkMs(): number {
  return blinkMs;
}

/** Tests that are not about the blink choose an item at once: the shared
 *  test setup sets 0 and the blink's own tests put `MOTION_MENU_BLINK_MS`
 *  back. The app never calls it. */
export function setMenuBlinkMsForTests(ms: number): void {
  blinkMs = ms;
}

/** What the menu hands an item's select: a cancellable event whose target
 *  is the item. */
type MenuSelectEvent = Event;

/** What the items of one menu share: the blink under way in it, and whether
 *  the menu is closing. */
export interface MenuBlinkScope {
  /** The blink of one of the menu's items, while it lasts. */
  blink: object | null;
  /** The menu is closed or closing: its items stay on the page for the
   *  closing motion only. */
  closed: boolean;
  /** The count of the menu's openings: a blink from an opening before
   *  this one chooses nothing in it. */
  opening: number;
}

/** The scope of the menu an item is in, set by the menu's root; none
 *  outside a menu root. */
export const MenuBlinkScopeContext = createContext<MenuBlinkScope | null>(null);

/** A menu root's scope, closed until the menu opens. */
export function createMenuBlinkScope(open: boolean): MenuBlinkScope {
  return { blink: null, closed: !open, opening: 0 };
}

/** The menu opened or started closing. */
export function setMenuBlinkScopeOpen(scope: MenuBlinkScope, open: boolean): void {
  if (open && scope.closed) {
    // A blink of the last opening still running chooses nothing in this one.
    scope.opening += 1;
    scope.blink = null;
  }
  scope.closed = !open;
}

interface Blink {
  /** `blinking` until the blink is over; `choosing` while the item is chosen
   *  again, the one select that passes through. */
  state: "blinking" | "choosing";
  timers: number[];
  /** The opening of the menu it started in (`MenuBlinkScope.opening`). */
  opening: number;
}

/** An item's select with its blink: `onSelect` runs once the blink is over,
 *  as the menu would run it; `off` is true while the highlight is out. */
export function useMenuItemBlink<E extends MenuSelectEvent>(
  onSelect: ((event: E) => void) | undefined,
): { onSelect: (event: E) => void; off: boolean } {
  const [off, setOff] = useState(false);
  const blinkRef = useRef<Blink | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const scope = useContext(MenuBlinkScopeContext);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  /** The item's blink is over, run or dropped: the menu may take another
   *  choice. */
  const end = useCallback((blink: Blink) => {
    if (blinkRef.current === blink) blinkRef.current = null;
    if (scopeRef.current?.blink === blink) scopeRef.current.blink = null;
  }, []);

  useEffect(() => () => {
    const blink = blinkRef.current;
    for (const timer of blink?.timers ?? []) window.clearTimeout(timer);
    if (blink) end(blink);
  }, [end]);

  const select = useCallback((event: E) => {
    const blink = blinkRef.current;
    if (blink?.state === "choosing") {
      // The item chosen again once its blink was over: the command runs and
      // the menu closes as the item's own select decides.
      end(blink);
      onSelectRef.current?.(event);
      return;
    }
    if (blink?.state === "blinking") {
      // A second press or Enter during the blink chooses nothing.
      event.preventDefault();
      return;
    }
    const menu = scopeRef.current;
    if (menu && (menu.closed || menu.blink !== null)) {
      // Another item of the menu blinks, or the menu is closing: this
      // choice is not taken.
      event.preventDefault();
      return;
    }
    const item = event.currentTarget;
    const ms = menuBlinkMs();
    if (ms <= 0 || !(item instanceof HTMLElement)) {
      onSelectRef.current?.(event);
      return;
    }
    // The menu stays open while the item blinks.
    event.preventDefault();
    const next: Blink = { state: "blinking", timers: [], opening: menu?.opening ?? 0 };
    next.timers.push(
      window.setTimeout(() => setOff(false), ms / 2),
      window.setTimeout(() => {
        if (blinkRef.current !== next) return;
        // The menu closed meanwhile (Escape, a press outside, another
        // command): nothing runs, though its closing motion still holds the
        // item or the menu opened again.
        const now = scopeRef.current;
        if (!item.isConnected || (now && (now.closed || now.opening !== next.opening))) {
          end(next);
          return;
        }
        next.state = "choosing";
        // Chosen the way the menu chooses an item: its own click path.
        item.click();
        end(next);
      }, ms),
    );
    blinkRef.current = next;
    if (menu) menu.blink = next;
    setOff(true);
  }, [end]);

  return { onSelect: select, off };
}

/** The blink of a row the menu chooses itself: a row of a menu with a search
 *  field, which is not the menu's own item (user's decision of 15.11.2026).
 *  `choose` blinks the row `key` and runs `run` once the blink is over, the
 *  menu open meanwhile. `chosen` is that row for the whole blink: the menu
 *  lights it and no other, whatever the pointer or the arrows do meanwhile,
 *  so its highlight is back in the second half however it was chosen. `off`
 *  is true while its highlight is out, the first half. A second choice during
 *  the blink chooses nothing. `cancel` drops the blink and its command: the
 *  menu closed meanwhile (Escape, a press outside). `lit` and `outAt` say
 *  what a row shows: `lit(key, active)` is the row's own active state at
 *  rest and "is it the chosen row" during a blink; `outAt(key)` is the
 *  chosen row in the first half. The menus of spaces in the app and in the
 *  clipper both take their rows' state from here. */
export function useMenuRowBlink<K>(): {
  chosen: K | null;
  off: boolean;
  blinking: boolean;
  lit: (key: K, active: boolean) => boolean;
  outAt: (key: K) => boolean;
  choose: (key: K, run: () => void) => void;
  cancel: () => void;
} {
  const [blink, setBlink] = useState<{ key: K; off: boolean } | null>(null);
  const timersRef = useRef<number[] | null>(null);

  const cancel = useCallback(() => {
    const timers = timersRef.current;
    if (!timers) return;
    for (const timer of timers) window.clearTimeout(timer);
    timersRef.current = null;
    setBlink(null);
  }, []);

  useEffect(() => () => {
    for (const timer of timersRef.current ?? []) window.clearTimeout(timer);
    timersRef.current = null;
  }, []);

  const choose = useCallback((key: K, run: () => void) => {
    // A second press or Enter during the blink chooses nothing.
    if (timersRef.current) return;
    const ms = menuBlinkMs();
    if (ms <= 0) {
      run();
      return;
    }
    const timers = [
      window.setTimeout(() => setBlink({ key, off: false }), ms / 2),
      window.setTimeout(() => {
        if (timersRef.current !== timers) return;
        timersRef.current = null;
        setBlink(null);
        run();
      }, ms),
    ];
    timersRef.current = timers;
    setBlink({ key, off: true });
  }, []);

  const chosen = blink?.key ?? null;
  const off = blink?.off ?? false;
  const lit = (key: K, active: boolean): boolean => (blink === null ? active : blink.key === key);
  const outAt = (key: K): boolean => blink !== null && blink.off && blink.key === key;
  return { chosen, off, blinking: blink !== null, lit, outAt, choose, cancel };
}
