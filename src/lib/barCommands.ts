/// The bottom bar's commands and when it shows them (SPEC_KEYBOARD.md,
/// «Доступность команд»; ARCHITECTURE.md, 083).
///
/// Every command the bar shows has one availability function: given where the
/// keyboard stands it returns the command's act, or null where the command
/// does nothing. The key's handler calls it with the key's target and runs the
/// act; the owner of the command calls it with the keyboard's place and offers
/// the result to the bar. So the bar shows an entry exactly while its key acts:
/// the condition to show and the condition to act are not written twice.
///
/// The owner offers its entries with `useBarCommands`. The offer is registered
/// under the owner's own mount and taken away by the same effect's cleanup when
/// the owner goes, through its closure: no handler the parent can swap decides
/// whether the entries leave with their owner.

import { createContext, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { subscribeToSidebarKeyboardHeld, sidebarHoldsKeyboard } from "./sidebarKeyboardFocus";

/** How the command was given: by its key, or by a press on its bar entry. A key's
 *  result stands at once (SPEC_KEYBOARD.md, «Движение от клавиш»). */
export type CommandSource = "key" | "pointer";

/** What a command does now. */
export type CommandAct = (source: CommandSource) => void;

/** Where the keyboard stands: the node its keys go to, and whether a sidebar row
 *  holds it meanwhile (SPEC_KEYBOARD.md, М5: the page's focus stays where it was). */
export interface KeyboardPlace {
  target: EventTarget | null;
  sidebarHolds: boolean;
}

/** The place of a key being pressed now. */
export function keyPlace(event: Pick<KeyboardEvent, "target">): KeyboardPlace {
  return { target: event.target, sidebarHolds: sidebarHoldsKeyboard() };
}

/** One entry offered to the bar. */
export interface BarOffer {
  /** What a press on the entry does: the command's act. Absent on a reference
   *  entry (`Navigate`, `Switch collection`), which is never pressed. */
  run?: CommandAct;
  /** The command of the registry that names the entry and its keys, when it is
   *  not the entry's own id (`element-menu` shows `batch-menu` under a selection). */
  command?: string;
  /** A name the state gives the entry (`↵ Source`, `Clear`). */
  name?: string;
}

/** The entries an owner offers by entry id; null and undefined offer nothing. */
export type BarOffers = Readonly<Record<string, BarOffer | null | undefined | false>>;

/** An offered entry as the bar draws it. `run` calls the owner's latest act. */
export interface OfferedEntry {
  id: string;
  command: string;
  name: string | null;
  pressable: boolean;
  run(source: CommandSource): void;
}

const owners = new Map<object, readonly OfferedEntry[]>();
let offered: ReadonlyMap<string, OfferedEntry> = new Map();
const listeners = new Set<() => void>();

function publish() {
  const next = new Map<string, OfferedEntry>();
  for (const entries of owners.values()) {
    for (const entry of entries) next.set(entry.id, entry);
  }
  offered = next;
  for (const listener of listeners) listener();
}

function subscribeToOffers(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const FIELD = "\u0000";
const RECORD = "\u0001";

/** What the bar draws of an offer: its ids, names and which are pressable. A new
 *  act of the same entry changes nothing drawn, so it is not a new offer: the
 *  owner's render does not come back to it through the bar. */
function signatureOf(offers: BarOffers): string {
  return Object.entries(offers)
    .flatMap(([id, offer]) => (offer
      ? [[id, offer.command ?? id, offer.name ?? "", offer.run ? "1" : "0"].join(FIELD)]
      : []))
    .sort()
    .join(RECORD);
}

/** Offers the owner's entries to the bar while the owner is mounted. */
export function useBarCommands(offers: BarOffers): void {
  const latest = useRef(offers);
  useLayoutEffect(() => {
    latest.current = offers;
  });
  const signature = signatureOf(offers);
  useLayoutEffect(() => {
    const owner = {};
    const entries = signature === ""
      ? []
      : signature.split(RECORD).map((record): OfferedEntry => {
        const [id = "", command = "", name = "", pressable = "0"] = record.split(FIELD);
        return {
          id,
          command,
          name: name === "" ? null : name,
          pressable: pressable === "1",
          run: (source) => {
            const offer = latest.current[id];
            if (offer) offer.run?.(source);
          },
        };
      });
    owners.set(owner, entries);
    publish();
    return () => {
      owners.delete(owner);
      publish();
    };
  }, [signature]);
}

/** Every entry offered now, by entry id. */
export function useOfferedBarCommands(): ReadonlyMap<string, OfferedEntry> {
  return useSyncExternalStore(subscribeToOffers, () => offered);
}

/** The act as an entry: pressable, or nothing when the command does nothing. */
export function offerOf(act: CommandAct | null, extra?: Omit<BarOffer, "run">): BarOffer | null {
  return act === null ? null : { ...extra, run: act };
}

/** A reference entry while its keys act. */
export function referenceWhile(available: boolean, extra?: Omit<BarOffer, "run">): BarOffer | null {
  return available ? { ...extra } : null;
}

/** Whether the element drawn here is the open one. The element's window holds its
 *  content still while it moves and leaves, the page's renders kept from it
 *  (SPEC_ELEMENT_PEEK.md, О12); it says through this context that its element is
 *  no longer the open one, and the element's keys and entries go at once. */
export const OpenElementHereContext = createContext(true);

// ── Where the keyboard stands ───────────────────────────────────────────────

let place: KeyboardPlace = { target: null, sidebarHolds: false };
const placeListeners = new Set<() => void>();
let placeWatch: (() => void) | null = null;

/** The focus inside the bottom bar is a press on an entry, which acts for the
 *  place the keyboard stood before it (СК9): it does not move the keyboard. */
function isBarNode(node: Element | null): boolean {
  return node?.closest("[data-bottom-action-bar]") != null;
}

function readPlace() {
  const active = document.activeElement;
  const target = isBarNode(active) ? place.target : active;
  const sidebarHolds = sidebarHoldsKeyboard();
  if (target === place.target && sidebarHolds === place.sidebarHolds) return;
  place = { target, sidebarHolds };
  for (const listener of placeListeners) listener();
}

function subscribeToPlace(listener: () => void): () => void {
  placeListeners.add(listener);
  if (placeWatch === null) {
    // A focus that leaves to nothing comes back to the body: read once it has.
    // One that goes to another node is read at its `focusin`: until then the
    // body holds it, and a press on the bar would change the entries under the
    // pointer between its down and its up.
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget === null) queueMicrotask(readPlace);
    };
    document.addEventListener("focusin", readPlace);
    document.addEventListener("focusout", onFocusOut);
    const stopSidebar = subscribeToSidebarKeyboardHeld(readPlace);
    readPlace();
    placeWatch = () => {
      document.removeEventListener("focusin", readPlace);
      document.removeEventListener("focusout", onFocusOut);
      stopSidebar();
    };
  }
  return () => {
    placeListeners.delete(listener);
    if (placeListeners.size === 0 && placeWatch !== null) {
      placeWatch();
      placeWatch = null;
    }
  };
}

/** Where the keyboard stands now, for the owners' offers. */
export function useKeyboardPlace(): KeyboardPlace {
  return useSyncExternalStore(subscribeToPlace, () => place);
}
