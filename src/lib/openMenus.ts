import { useCallback, useEffect, useLayoutEffect, useRef, type Ref } from "react";

// Every menu and context menu is non-modal (DESIGN_SYSTEM.md, «Всплывающие
// элементы», «Открытое меню»). A modal Radix menu sets `pointer-events: none`
// on the body while it is open, so nothing under it answers the pointer:
// cards did not lift, rows and buttons did not light until the menu closed.
// What the modal menu did besides is kept here, once for every menu:
//
// - a press outside an open menu only closes it: neither the press nor the
//   click it makes reach what lies under the pointer, as a macOS menu takes
//   the click that dismisses it. The rest of the press that opens a menu ends
//   the same way, so a trigger inside a clickable row does not act on the row;
// - the wheel outside an open menu scrolls nothing;
// - after such a press the focus comes back where the modal menu sent it.
//
// The pointer's hover passes untouched.

type MenuKind = "dropdown" | "context";

type PointerDownOutsideEvent = CustomEvent<{ originalEvent: PointerEvent }>;

/** Radix marks every menu and submenu surface with this attribute. */
const MENU_SURFACE = "data-radix-menu-content";

/** The box Radix positions a surface in: it outlasts the surface's own zoom out. */
const MENU_POPPER = "[data-radix-popper-content-wrapper]";

/** Set on the root element while a menu surface is on the page. */
const MENU_OPEN_ATTRIBUTE = "data-menu-open";

/** The rest of a press after its `pointerdown`. */
const PRESS_EVENTS = ["mousedown", "mouseup", "click", "auxclick", "dblclick", "contextmenu"] as const;

/** The root surfaces of the menus on the page, open or closing. */
const menuSurfaces = new Set<HTMLElement>();

/** The presses this module dispatches to close the open menus. */
const dismissPresses = new WeakSet<Event>();

/** The surfaces that mounted during a press: the press opened them. */
const openedByPress = new WeakSet<HTMLElement>();

/** What takes the focus once a closing surface is gone (`afterMenuCloses`). */
const focusTakers = new WeakMap<HTMLElement, () => void>();

interface Press {
  /** It began outside an open menu and closed it. */
  consumed: boolean;
  /** A menu was open when it began. */
  menuWasOpen: boolean;
  /** It opened a menu in another window (`holdMenuElsewhere`). */
  openedElsewhere: boolean;
}

let press: Press | null = null;
let pressEndTimer: ReturnType<typeof setTimeout> | null = null;
let guardHolders = 0;

/** What a menu open in another window, for this page, does on a press here:
 *  the card menu in the menu panel (src/lib/menuPanelSource.ts). */
const menusElsewhere = new Set<() => void>();

function openMenuSurface(): HTMLElement | null {
  for (const surface of menuSurfaces) {
    if (surface.isConnected && surface.getAttribute("data-state") === "open") return surface;
  }
  return null;
}

/** Whether a menu is open now, a closing one not counted. */
export function isMenuOpen(): boolean {
  return openMenuSurface() !== null;
}

/**
 * Closes the open menu as Escape does, for the chord that opened it: a context
 * menu has no state of its own to set. False when no menu is open.
 */
export function closeOpenMenu(): boolean {
  const surface = openMenuSurface();
  if (surface === null) return false;
  surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  return true;
}

/** The event's path crosses a menu or a submenu, shadow roots included. */
function isOnMenu(event: Event): boolean {
  return event.composedPath().some(
    (target) => target instanceof Element && target.hasAttribute(MENU_SURFACE),
  );
}

function hold(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Closes the open menus the way Radix closes them for a press outside. The
 * press a modal menu let through landed on the root element, where no control
 * acts on it; a copy of the held press goes there. It carries no pointer type:
 * Radix closes on a touch only at its click, and this module holds that click.
 */
function dismissOpenMenus(surface: HTMLElement, event: PointerEvent): void {
  const doc = surface.ownerDocument;
  const view = doc.defaultView;
  if (view === null) return;
  const dismiss = new view.PointerEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: event.button,
    buttons: event.buttons,
    clientX: event.clientX,
    clientY: event.clientY,
    screenX: event.screenX,
    screenY: event.screenY,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    pointerId: event.pointerId,
    isPrimary: event.isPrimary,
  });
  dismissPresses.add(dismiss);
  doc.documentElement.dispatchEvent(dismiss);
}

function handlePointerDown(event: PointerEvent): void {
  if (dismissPresses.has(event)) return;
  if (pressEndTimer !== null) {
    clearTimeout(pressEndTimer);
    pressEndTimer = null;
  }
  const surface = openMenuSurface();
  if (surface === null && menusElsewhere.size > 0) {
    // The menu is in another window: the press only closes it, as a press
    // outside a menu on the page does.
    press = { consumed: true, menuWasOpen: true, openedElsewhere: false };
    hold(event);
    for (const dismiss of [...menusElsewhere]) dismiss();
    return;
  }
  const outside = surface !== null && !isOnMenu(event);
  press = { consumed: outside, menuWasOpen: surface !== null, openedElsewhere: false };
  if (surface === null || !outside) return;
  hold(event);
  dismissOpenMenus(surface, event);
}

function handlePressEvent(event: Event): void {
  if (press === null || isOnMenu(event)) return;
  const openedMenu = !press.menuWasOpen && (openMenuSurface() !== null || press.openedElsewhere);
  if (press.consumed || openedMenu) hold(event);
}

function handlePressEnd(event: Event): void {
  handlePressEvent(event);
  // The click and the double click follow the release within the same task.
  if (pressEndTimer !== null) clearTimeout(pressEndTimer);
  pressEndTimer = setTimeout(() => {
    press = null;
    pressEndTimer = null;
  }, 0);
}

function handleWheel(event: WheelEvent): void {
  if ((openMenuSurface() !== null || menusElsewhere.size > 0) && !isOnMenu(event)) hold(event);
}

function installGuard(): void {
  window.addEventListener("pointerdown", handlePointerDown, true);
  window.addEventListener("pointerup", handlePressEnd, true);
  window.addEventListener("pointercancel", handlePressEnd, true);
  for (const type of PRESS_EVENTS) window.addEventListener(type, handlePressEvent, true);
  window.addEventListener("wheel", handleWheel, { capture: true, passive: false });
}

function removeGuard(): void {
  window.removeEventListener("pointerdown", handlePointerDown, true);
  window.removeEventListener("pointerup", handlePressEnd, true);
  window.removeEventListener("pointercancel", handlePressEnd, true);
  for (const type of PRESS_EVENTS) window.removeEventListener(type, handlePressEvent, true);
  window.removeEventListener("wheel", handleWheel, true);
  if (pressEndTimer !== null) clearTimeout(pressEndTimer);
  pressEndTimer = null;
  press = null;
}

/**
 * The guard listens while any menu surface is mounted, closed ones included:
 * it must see the press that opens a menu to hold the rest of that press.
 */
function holdGuard(): () => void {
  guardHolders += 1;
  if (guardHolders === 1) installGuard();
  return () => {
    guardHolders -= 1;
    if (guardHolders === 0) removeGuard();
  };
}

/** A press outside that closed the open menus; a dialog under them keeps open. */
export function isMenuDismissPress(event: Event): boolean {
  return dismissPresses.has(event);
}

/**
 * An `onCloseAutoFocus` for a button that shows under the pointer: a menu a
 * press opened gives the focus back to nothing. WebKit would draw the button's
 * focus ring (DESIGN_SYSTEM.md, «Своя рамка фокуса у каждого элемента») and
 * scroll to a button the feed's edge cuts, under the still pointer. A menu a key
 * opened gives it back as usual.
 */
export function noFocusBackAfterPress(event: Event): void {
  if (event.target instanceof HTMLElement && openedByPress.has(event.target)) event.preventDefault();
}

/**
 * A menu's command that moves the focus out of the menu: `takeFocus` runs once
 * the open menu's surface is gone, in place of the focus going back where the
 * menu would send it. Not earlier: a closing surface still takes the pointer's
 * events, and Radix focuses an item the pointer crosses and the surface when
 * the pointer leaves an item, so a field focused while the surface fades would
 * lose the focus and end. With no menu open `takeFocus` runs at once.
 */
export function afterMenuCloses(takeFocus: () => void): void {
  const surface = openMenuSurface();
  if (surface === null) takeFocus();
  else focusTakers.set(surface, takeFocus);
}

/** The pointer stands on a menu's surface, a submenu's included. */
export function pointerIsOnMenu(): boolean {
  return document.querySelector(`[${MENU_SURFACE}]:hover`) !== null;
}

/**
 * Calls `report` at the first pointer event off every menu. WebKit gives `:hover`
 * to what lies under a menu only once its surface is gone, some 200 to 400 ms
 * after it closed, and says so with `pointerover` alone (SPEC_ELEMENT_STATES.md,
 * С7.8). A closing surface still takes the pointer's events, which say nothing.
 */
export function onPointerOffMenus(report: (event: Event) => void): () => void {
  const handle = (event: Event) => {
    if (event.target instanceof Element && event.target.closest(MENU_POPPER)) return;
    report(event);
  };
  window.addEventListener("pointerover", handle, true);
  window.addEventListener("pointermove", handle, true);
  return () => {
    window.removeEventListener("pointerover", handle, true);
    window.removeEventListener("pointermove", handle, true);
  };
}

/** A primary press; Control with it is the macOS right click. */
function isPrimaryPress(event: PointerEvent): boolean {
  return event.button === 0 && !event.ctrlKey;
}

function focusedElement(node: HTMLElement): HTMLElement | null {
  const root = node.getRootNode();
  const active = root instanceof Document || root instanceof ShadowRoot ? root.activeElement : null;
  return active instanceof HTMLElement && active !== node.ownerDocument.body ? active : null;
}

/** The button that opened a dropdown menu: Radix labels the menu by it. */
export function menuTriggerOf(surface: HTMLElement): HTMLElement | null {
  const id = surface.getAttribute("aria-labelledby");
  const root = surface.getRootNode();
  if (!id || !(root instanceof Document || root instanceof ShadowRoot)) return null;
  const trigger = root.getElementById(id);
  return trigger instanceof HTMLElement ? trigger : null;
}

function markMenuOpen(doc: Document): void {
  doc.documentElement.toggleAttribute(MENU_OPEN_ATTRIBUTE, menuSurfaces.size > 0 || menusElsewhere.size > 0);
}

/**
 * A menu of this page is open in another window (the menu panel). Until the
 * returned release, the page keeps the rules of an open menu: a press here
 * only closes it, `dismiss` called, and neither the press nor its click
 * reach what lies under the pointer; the wheel scrolls nothing; embedded
 * frames take no pointer. Called during the press that opened the menu, it
 * holds the rest of that press as a menu opened on the page does.
 */
export function holdMenuElsewhere(dismiss: () => void): () => void {
  const entry = () => dismiss();
  menusElsewhere.add(entry);
  if (press !== null && !press.menuWasOpen) press.openedElsewhere = true;
  const releaseGuard = holdGuard();
  markMenuOpen(document);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    menusElsewhere.delete(entry);
    markMenuOpen(document);
    releaseGuard();
  };
}

/**
 * Keeps the guard listening for the owner of a menu whose surface is there
 * only while the menu is open (a menu at a point, `SpecPointMenu`): the
 * press that closes such a menu takes its surface away at once, and the
 * guard must still hold the rest of that press, so the press only closes
 * the menu and acts on nothing under it.
 */
export function useMenuGuard(): void {
  useEffect(() => holdGuard(), []);
}

interface MenuSurfaceHandlers {
  onPointerDownOutside?: (event: PointerDownOutsideEvent) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * Wires one root menu surface (`DropdownMenuContent`)
 * into the guard: its ref, merged with the caller's, and the two handlers,
 * composed with the caller's. After the press that closed the menu the focus
 * goes where the modal menu sent it: a dropdown's to its trigger after a
 * primary press, a context menu's to what held the focus before it opened.
 */
export function useMenuSurface<T extends HTMLElement>(
  kind: MenuKind,
  ref: Ref<T> | undefined,
  { onPointerDownOutside, onCloseAutoFocus }: MenuSurfaceHandlers,
) {
  const surfaceRef = useRef<T | null>(null);
  const focusBeforeRef = useRef<HTMLElement | null>(null);
  const focusAfterPressRef = useRef<HTMLElement | null>(null);

  useEffect(() => holdGuard(), []);

  const setSurface = useCallback(
    (node: T | null) => {
      const previous = surfaceRef.current;
      if (node !== previous) {
        if (previous) menuSurfaces.delete(previous);
        if (node) {
          menuSurfaces.add(node);
          if (press !== null) openedByPress.add(node);
          // Attached before Radix moves the focus into the menu.
          focusBeforeRef.current = focusedElement(node);
        }
        surfaceRef.current = node;
        const doc = (node ?? previous)?.ownerDocument;
        if (doc) markMenuOpen(doc);
      }
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  const handlePointerDownOutside = useCallback(
    (event: PointerDownOutsideEvent) => {
      onPointerDownOutside?.(event);
      const original = event.detail.originalEvent;
      if (event.defaultPrevented || !dismissPresses.has(original)) return;
      const surface = surfaceRef.current;
      focusAfterPressRef.current =
        kind === "context"
          ? focusBeforeRef.current
          : surface && isPrimaryPress(original) ? menuTriggerOf(surface) : null;
    },
    [kind, onPointerDownOutside],
  );

  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      const takeFocus = event.target instanceof HTMLElement ? focusTakers.get(event.target) : undefined;
      if (takeFocus) {
        event.preventDefault();
        takeFocus();
        return;
      }
      onCloseAutoFocus?.(event);
      const target = focusAfterPressRef.current;
      focusAfterPressRef.current = null;
      if (event.defaultPrevented || !target?.isConnected) return;
      target.focus();
    },
    [onCloseAutoFocus],
  );

  return {
    ref: setSurface,
    onPointerDownOutside: handlePointerDownOutside,
    onCloseAutoFocus: handleCloseAutoFocus,
  };
}

const openContextMenus = new Set<object>();
const contextMenuListeners = new Set<(open: boolean) => void>();

function setContextMenuOpen(presence: object, open: boolean): void {
  const wasOpen = openContextMenus.size > 0;
  if (open) openContextMenus.add(presence);
  else openContextMenus.delete(presence);
  const isOpen = openContextMenus.size > 0;
  if (isOpen !== wasOpen) for (const listener of contextMenuListeners) listener(isOpen);
}

/**
 * Reports a context menu, a menu a right click opened, for as long as it is
 * open. While one is, the pointer's answers hold (SPEC_ELEMENT_STATES.md, С7.8).
 */
export function useContextMenuPresence(open: boolean): void {
  useLayoutEffect(() => {
    if (!open) return;
    const presence = {};
    setContextMenuOpen(presence, true);
    return () => setContextMenuOpen(presence, false);
  }, [open]);
}

/** Reports a context menu that is not on this page (the card menu a right
 *  click opened in the menu panel) until the returned release. */
export function holdContextMenuPresence(): () => void {
  const presence = {};
  setContextMenuOpen(presence, true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setContextMenuOpen(presence, false);
  };
}

/** Calls `listener` whenever the first context menu opens or the last one closes. */
export function subscribeContextMenus(listener: (open: boolean) => void): () => void {
  contextMenuListeners.add(listener);
  if (openContextMenus.size > 0) listener(true);
  return () => {
    contextMenuListeners.delete(listener);
  };
}
