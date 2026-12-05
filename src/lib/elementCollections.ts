// A feed element's collections, shown in its row of collections
// (SPEC_ELEMENT_STATES.md, С8).
//
// The feed knows which collection is open and how to open another; an element
// several components deep reads both here instead of through every prop list
// between them.

import { createContext, useSyncExternalStore } from "react";
import type { TagCount } from "@/types";
import type { OpenPlace } from "./openPlace";

export interface ElementCollectionsNavigation {
  /** The collection the feed shows; null in Everything. */
  currentTag: string | null;
  /** Open a collection, as its sidebar row does: here, or with ⌘ in a new
   *  tab and with ⇧⌘ in a new window (SPEC_TABS.md, В82). */
  open: (tag: string, place?: OpenPlace) => void;
}

export const ElementCollectionsContext = createContext<ElementCollectionsNavigation | null>(null);

let collectionOrder: readonly TagCount[] = [];
const collectionOrderListeners = new Set<() => void>();

/**
 * The sidebar's collections in its manual order, published by the sidebar as
 * it draws them. An element shown outside the feed (a hover or search preview)
 * orders its collections by it, as the feed element's row does
 * (SPEC_ELEMENT_STATES.md, С8.9, С10). Until the sidebar publishes, an element keeps
 * its own order.
 */
export function publishCollectionOrder(order: readonly TagCount[]): void {
  if (order === collectionOrder) return;
  collectionOrder = order;
  for (const listener of collectionOrderListeners) listener();
}

function subscribeCollectionOrder(listener: () => void): () => void {
  collectionOrderListeners.add(listener);
  return () => collectionOrderListeners.delete(listener);
}

function readCollectionOrder(): readonly TagCount[] {
  return collectionOrder;
}

/** The sidebar's order now, outside a render: an element drawn in the outside
 *  window takes it from this page (SPEC_OUTSIDE_WINDOW.md, НО7). */
export function currentCollectionOrder(): readonly TagCount[] {
  return collectionOrder;
}

export function useCollectionOrder(): readonly TagCount[] {
  return useSyncExternalStore(subscribeCollectionOrder, readCollectionOrder, readCollectionOrder);
}
