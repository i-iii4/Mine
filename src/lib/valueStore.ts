// A value that some parts of the page read and the page itself does not.
//
// Kept in the page's own state, such a value renders the whole page each time
// it changes, every part the page draws, only to reach the few that read it.
// Kept here, a change renders the parts that subscribed and no other: the open
// element's handover between its window and the full page renders the top
// rows, the element's frame and the bottom bar's entries in the frame it
// happens in, not the page (PLAN.md, 51.128).

import { useSyncExternalStore } from "react";

export interface ValueStore<T> {
  get(): T;
  /** Sets the value; one that does not change it tells no one. */
  set(next: T | ((current: T) => T)): void;
  subscribe(listener: () => void): () => void;
}

/** A store holding `initial`; `same` says when a new value changes nothing. */
export function createValueStore<T>(
  initial: T,
  same: (a: T, b: T) => boolean = Object.is,
): ValueStore<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === "function" ? (next as (current: T) => T)(value) : next;
      if (same(resolved, value)) return;
      value = resolved;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The store's value, rendering the caller again when it changes. */
export function useStoreValue<T>(store: ValueStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Two sets that hold the same entries. */
export function sameEntries(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((entry) => b.has(entry));
}
