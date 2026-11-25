import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  setGraphPreference,
  useGraphPreferences,
} from "@/lib/graphPreferences";
import {
  chooseGraphCollectionEntry,
  GRAPH_COLLECTION_ENTRIES,
  GRAPH_COLLECTION_ENTRY_LABELS,
  useGraphCollectionEntry,
} from "@/lib/graphCollectionEntry";
import { SettingRow } from "./SettingRow";

// The same two switches as the graph's Display panel, on the same value
// (SPEC_GRAPH_VIEW.md, «Панель графа»). Collections are always drawn and have
// no switch here either. Under them, where a collection the graph does not
// show yet enters it (SPEC_SETTINGS_WINDOW.md, «Opening a collection»).
export function GraphSection() {
  const preferences = useGraphPreferences();
  const collectionEntry = useGraphCollectionEntry();

  const handleCollectionEntryChange = (next: string) => {
    const chosen = GRAPH_COLLECTION_ENTRIES.find((candidate) => candidate === next);
    if (chosen) chooseGraphCollectionEntry(chosen);
  };

  return (
    <section className="flex flex-col gap-s3">
      <h1 className="text-base font-semibold">Graph</h1>

      <SettingRow
        label="Wikilinks"
        caption="Show links between existing notes"
      >
        <Checkbox
          aria-label="Wikilinks"
          checked={preferences.include_wikilinks}
          onCheckedChange={(checked) => (
            setGraphPreference("include_wikilinks", checked === true)
          )}
        />
      </SettingRow>

      <SettingRow
        label="Related notes"
        caption="Show provenance links recorded by Mine"
      >
        <Checkbox
          aria-label="Related notes"
          checked={preferences.include_related_notes}
          onCheckedChange={(checked) => (
            setGraphPreference("include_related_notes", checked === true)
          )}
        />
      </SettingRow>

      <SettingRow
        label="Opening a collection"
        caption="When the graph does not show it yet"
      >
        <Tabs value={collectionEntry} onValueChange={handleCollectionEntryChange} className="gap-0">
          <TabsList variant="chrome" size="panel" aria-label="Opening a collection">
            {GRAPH_COLLECTION_ENTRIES.map((entry) => (
              <TabsTrigger key={entry} value={entry}>{GRAPH_COLLECTION_ENTRY_LABELS[entry]}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </SettingRow>
    </section>
  );
}
