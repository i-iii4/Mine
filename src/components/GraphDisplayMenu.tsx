// The graph's panel of the Display button, shown in Graph (SPEC_GRAPH_VIEW.md,
// «Панель графа»). The same button and panel as the feed's (DisplayMenu.tsx),
// described as data (src/lib/displayMenu.ts): one group switches the extra
// links between elements on and off, the other chooses how a collection off
// the graph is opened (ВК1 to ВК8). Collections and their membership edges are
// always drawn and have no switch.

import { useCallback, useMemo } from "react";
import { chosenValue, displayChoice, type DisplayChoice, type DisplayGroups } from "@/lib/displayMenu";
import {
  chooseGraphCollectionEntry,
  GRAPH_COLLECTION_ENTRIES,
  GRAPH_COLLECTION_ENTRY_LABELS,
  useGraphCollectionEntry,
  type GraphCollectionEntry,
} from "@/lib/graphCollectionEntry";
import {
  setGraphPreference,
  useGraphPreferences,
  type GraphLinkPreference,
} from "@/lib/graphPreferences";
import type { MenuAction, MenuEntry } from "@/types";
import { DisplayMenu } from "./DisplayMenu";

interface LinkChoice {
  key: GraphLinkPreference;
  label: string;
}

/** The extra links, in the panel's order. */
const LINK_CHOICES: readonly LinkChoice[] = [
  { key: "include_wikilinks", label: "Wikilinks" },
  { key: "include_related_notes", label: "Related notes" },
];

/** The switch of a link in the panel's description. */
function linkId(key: GraphLinkPreference): string {
  return `links.${key}`;
}

/** The choice of how a collection is opened, in the panel's description. */
const COLLECTION_ENTRY_ID = "collection-entry";
const COLLECTION_ENTRY_CHOICES: readonly DisplayChoice<GraphCollectionEntry>[] =
  GRAPH_COLLECTION_ENTRIES.map((value) => ({ value, label: GRAPH_COLLECTION_ENTRY_LABELS[value] }));

/** The Display button and panel in Graph. */
export function GraphDisplayMenu() {
  const preferences = useGraphPreferences();
  const collectionEntry = useGraphCollectionEntry();

  const groups = useMemo((): MenuEntry[][] => [
    [
      { kind: "caption", text: "Links" },
      ...LINK_CHOICES.map((choice): MenuEntry => ({
        kind: "checkbox",
        id: linkId(choice.key),
        label: choice.label,
        checked: preferences[choice.key],
      })),
    ],
    displayChoice(COLLECTION_ENTRY_ID, "Opening a collection", collectionEntry, COLLECTION_ENTRY_CHOICES),
  ], [collectionEntry, preferences]);

  // The panel stays open: a choice applies at once and the next one is a
  // click away, as in the feed's panel (Д3).
  const apply = useCallback((action: MenuAction): boolean => {
    const entry = chosenValue(action, COLLECTION_ENTRY_ID, COLLECTION_ENTRY_CHOICES);
    if (entry !== null) {
      chooseGraphCollectionEntry(entry);
      return true;
    }
    if (action.kind !== "check") return false;
    const choice = LINK_CHOICES.find((candidate) => linkId(candidate.key) === action.id);
    if (choice === undefined) return false;
    setGraphPreference(choice.key, action.checked);
    return true;
  }, []);

  const view = useMemo<DisplayGroups>(() => ({ groups, apply }), [groups, apply]);
  return <DisplayMenu panel="graph" view={view} />;
}
