// The feed's Display options, the space's own (Д18): when the text under an
// element's media is seen, what the text includes, and the feed's order. The
// standard Display panel (DisplayMenu.tsx) with a radio group per choice and a
// group of switches for the text parts, each described as data
// (src/lib/displayMenu.ts); new options arrive as new groups
// (SPEC_FEED_DISPLAY.md, Д1 to Д3, Д19, Д32).

import { useCallback, useMemo } from "react";
import {
  FEED_SHOW_STORAGE_KEY,
  FEED_SORT_STORAGE_KEY,
  FEED_TEXT_STORAGE_KEY,
  feedDisplayKey,
  setFeedShow,
  setFeedSort,
  setFeedTextPart,
  useFeedDisplay,
  type FeedShow,
  type FeedTextPart,
  type FeedTextParts,
} from "@/lib/feedDisplay";
import { chosenValue, displayChoice, type DisplayChoice, type DisplayGroups } from "@/lib/displayMenu";
import { broadcastSettingsChange } from "@/lib/settingsChanged";
import type { FeedOrder, MenuAction, MenuEntry } from "@/types";
import { DisplayMenu } from "./DisplayMenu";

export const FEED_SORT_ID = "sort";
export const FEED_SHOW_ID = "show";

/// The switches of the text parts, in the panel's order (Д32): the words the
/// product already uses for the file name and the `author` field, and the
/// heading with the text under it as one excerpt of the note.
const TEXT_PART_CHOICES: readonly { part: FeedTextPart; label: string }[] = [
  { part: "name", label: "Name" },
  { part: "headingAndText", label: "Excerpt" },
  { part: "author", label: "Author" },
];

/** The switch of a text part in the panel's description. */
export function feedTextPartId(part: FeedTextPart): string {
  return `text.${part}`;
}

/// The group of the text parts' switches: a caption and a checkbox per part,
/// as the graph's panel switches its links (SPEC_GRAPH_VIEW.md, «Панель графа»).
function textPartsGroup(text: FeedTextParts): MenuEntry[] {
  return [
    { kind: "caption", text: "Text Includes" },
    ...TEXT_PART_CHOICES.map((choice): MenuEntry => ({
      kind: "checkbox",
      id: feedTextPartId(choice.part),
      label: choice.label,
      checked: text[choice.part],
    })),
  ];
}

const SORT_CHOICES: DisplayChoice<FeedOrder>[] = [
  { value: "newest", label: "Newest First" },
  { value: "oldest", label: "Oldest First" },
];

/// The presentations' labels, the only place they are written
/// (SPEC_FEED_DISPLAY.md, Д10): when the text under the media is seen, the
/// answer to the group's caption. The values stay what storage holds (Д18).
const SHOW_CHOICES: DisplayChoice<FeedShow>[] = [
  { value: "elements", label: "Always" },
  { value: "media", label: "On Hover" },
];

// Each choice is the space's (SPEC_TABS.md, В78): the other tabs of this space
// take it at once, the other spaces keep their own.
function applySort(sort: FeedOrder) {
  setFeedSort(sort);
  broadcastSettingsChange(feedDisplayKey(FEED_SORT_STORAGE_KEY));
}

function applyShow(show: FeedShow) {
  setFeedShow(show);
  broadcastSettingsChange(feedDisplayKey(FEED_SHOW_STORAGE_KEY));
}

function applyTextPart(part: FeedTextPart, shown: boolean) {
  setFeedTextPart(part, shown);
  broadcastSettingsChange(feedDisplayKey(FEED_TEXT_STORAGE_KEY));
}

/** The feed's panel of the Display button, shown in Grid (Д1 to Д4). */
export function FeedDisplayMenu() {
  const { sort, show, text } = useFeedDisplay();

  // What changes the feed's look most stands first; the order, which changes
  // no element, last (Д2).
  const groups = useMemo(() => [
    displayChoice(FEED_SHOW_ID, "Text Under Media", show, SHOW_CHOICES),
    textPartsGroup(text),
    displayChoice(FEED_SORT_ID, "Sort", sort, SORT_CHOICES),
  ], [sort, show, text]);

  const apply = useCallback((action: MenuAction): boolean => {
    const chosenSort = chosenValue(action, FEED_SORT_ID, SORT_CHOICES);
    if (chosenSort !== null) {
      applySort(chosenSort);
      return true;
    }
    const chosenShow = chosenValue(action, FEED_SHOW_ID, SHOW_CHOICES);
    if (chosenShow !== null) {
      applyShow(chosenShow);
      return true;
    }
    if (action.kind === "check") {
      const choice = TEXT_PART_CHOICES.find((candidate) => feedTextPartId(candidate.part) === action.id);
      if (choice !== undefined) {
        applyTextPart(choice.part, action.checked);
        return true;
      }
    }
    return false;
  }, []);

  const view = useMemo<DisplayGroups>(() => ({ groups, apply }), [groups, apply]);
  return <DisplayMenu panel="feed" view={view} />;
}
