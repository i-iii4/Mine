// Which feed element the pointer has arrived on, for its lift
// (SPEC_ELEMENT_STATES.md, С8.6).
//
// The hover-intent engine answers this as the pointer moves; an element subscribes
// with a selector that returns one boolean, so only the element that gains or
// loses the lift renders again, not the whole feed.

import { useSyncExternalStore } from "react";

export interface ElementLiftStore {
  /** The raised element's id as the engine keys it, or `null`. */
  set(raisedId: string | null): void;
  isRaised(elementId: number): boolean;
  subscribe(listener: () => void): () => void;
}

export function createElementLiftStore(): ElementLiftStore {
  let raisedId: string | null = null;
  const listeners = new Set<() => void>();
  return {
    set(next) {
      if (next === raisedId) return;
      raisedId = next;
      for (const listener of listeners) listener();
    },
    isRaised: (elementId) => raisedId === String(elementId),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Whether the pointer has arrived on this element (С8.6). */
export function useElementRaised(store: ElementLiftStore, elementId: number): boolean {
  return useSyncExternalStore(store.subscribe, () => store.isRaised(elementId));
}
