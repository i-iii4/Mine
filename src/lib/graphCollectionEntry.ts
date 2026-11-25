// Where the graph puts a collection opened by a switch when the graph on
// screen does not hold it (SPEC_GRAPH_VIEW.md, «Rearranging Around An Opened
// Collection», ВК1–ВК8; user's decision of 25.11.2026).
//
// `center`: the collection stands in the middle of the frame from the first
// frame, its neighbourhood enters around it, and the camera only adjusts the
// scale. `pan`: the behaviour before the decision, kept to return to: the
// collection takes the place the layout gives it, and the camera glides
// there.
//
// One choice for every tab and window, kept between launches in its own
// key. The Graph section of the Settings window chooses it; every tab
// re-reads it on `settings-changed` (SPEC_SETTINGS_WINDOW.md, «Opening a
// collection»).

import { broadcastSettingsChange } from "./settingsChanged";
import { storedChoice } from "./storedChoice";

/** The two ways a collection off the graph on screen enters it. */
export type GraphCollectionEntry = "center" | "pan";
export const GRAPH_COLLECTION_ENTRIES: readonly GraphCollectionEntry[] = ["center", "pan"];
export const GRAPH_COLLECTION_ENTRY_STORAGE_KEY = "mine.graphCollectionEntry";
export const DEFAULT_GRAPH_COLLECTION_ENTRY: GraphCollectionEntry = "center";
/** What the Graph section calls each way. */
export const GRAPH_COLLECTION_ENTRY_LABELS: Record<GraphCollectionEntry, string> = {
  center: "Center",
  pan: "Pan to it",
};

const entry = storedChoice<GraphCollectionEntry>(
  GRAPH_COLLECTION_ENTRY_STORAGE_KEY,
  DEFAULT_GRAPH_COLLECTION_ENTRY,
  GRAPH_COLLECTION_ENTRIES,
);

export const getGraphCollectionEntry = entry.get;
export const useGraphCollectionEntry = entry.use;
/** Re-read storage after another window chose (`settings-changed`). */
export const reloadGraphCollectionEntry = entry.reload;

/**
 * Choose the way: stored, applied on this page at once and announced to the
 * other windows. Choosing the way already in force does nothing.
 */
export function chooseGraphCollectionEntry(next: GraphCollectionEntry): void {
  if (entry.get() === next) return;
  entry.set(next);
  broadcastSettingsChange(GRAPH_COLLECTION_ENTRY_STORAGE_KEY);
}
