// The menu of a selection of elements for one of its entry points
// (SPEC_GROUP_SELECTION.md, «Точки входа»): its description as it stands now
// (src/lib/groupSelectionMenu.ts) and the way its choices are carried out,
// with the selection's shared collection actions underneath
// (`useGroupSelectionMenuActions`). The description is drawn by
// `MenuSpecView`, on the page and in the menu panel alike
// (SPEC_MENU_WINDOW.md, МО16, МО23).

import { useCallback, useContext, useMemo, useRef } from "react";
import { OpenElementsElsewhereContext } from "@/lib/openPlace";
import type { MembershipAnswer } from "@/components/CollectionPicker";
import { groupConnectSpec, groupMenuItemId, groupSelectionSpec } from "@/lib/groupSelectionMenu";
import type { LightElement, MenuAction, MenuAnswer, MenuSpec, TagCount } from "@/types";
import { copyToSpace, copyToSpaceId, useOtherSpaces } from "@/lib/spaceCopy";
import { useCollectionNameCheck } from "./useCollectionNameRefusal";
import { useGroupSelectionMenuActions } from "./useGroupSelectionMenuActions";

export interface GroupSelectionMenuInput {
  selectedElements: readonly LightElement[];
  tags: TagCount[];
  currentTag?: string;
  onLoadElementTags: (slugs: string[]) => Promise<Map<string, string[]>>;
  onBatchSetTag: (slugs: string[], tag: string, connected: boolean) => MembershipAnswer;
  onCreateAndAssignBatch: (tag: string, slugs: string[]) => void | Promise<unknown>;
  /** The feed's `requestDeleteSelection()`: the menu only asks; the window
   *  is the feed's. */
  onRequestDeleteSelection: () => void;
  onMergeSelectedElements: () => void;
  onClearSelection: () => void;
}

/** A line the size of the note that says the selection's collections could
 *  not be read: the menu's largest state, for the frame of the menu panel. */
const ERROR_PLACEHOLDER = "The collections could not be read.";

export interface GroupSelectionMenu {
  /** The menu as it stands now. */
  spec: MenuSpec;
  /** The menu at its largest while open: with the note of a failed read. */
  largest: MenuSpec;
  /** Carry out a choice made in the menu. */
  act: (action: MenuAction) => Promise<MenuAnswer>;
  /** The menu opened or closed: while open, the selection's collections are
   *  read for the picker. */
  setOpen: (open: boolean) => void;
  /** Why the selection's collections could not be read, or null: the whole
   *  menu says it in a note, Connect's picker alone leaves it to its row. */
  error: string | null;
}

/**
 * `kind` is the whole menu (⌘K on an element, the right click) or Connect's
 * picker alone (the commands row).
 */
export function useGroupSelectionMenu(kind: "menu" | "connect", input: GroupSelectionMenuInput): GroupSelectionMenu {
  const { selectedElements, tags, currentTag } = input;
  const actions = useGroupSelectionMenuActions(input);
  const checkName = useCollectionNameCheck(undefined);
  const { selectedSlugs, tagLookup, actionError } = actions;
  const spaces = useOtherSpaces();
  const openElsewhere = useContext(OpenElementsElsewhereContext);
  const opensElsewhere = openElsewhere !== null;

  const spec = useMemo(() => {
    const picker = { elements: selectedSlugs, tags, lookup: tagLookup };
    return kind === "connect"
      ? groupConnectSpec(picker)
      : groupSelectionSpec({ count: selectedElements.length, inCollection: Boolean(currentTag), error: actionError, picker, spaces, opensElsewhere });
  }, [kind, selectedSlugs, tags, tagLookup, selectedElements.length, currentTag, actionError, spaces, opensElsewhere]);

  const largest = useMemo(() => {
    if (kind === "connect" || actionError !== null) return spec;
    const picker = { elements: selectedSlugs, tags, lookup: tagLookup };
    return groupSelectionSpec({ count: selectedElements.length, inCollection: Boolean(currentTag), error: ERROR_PLACEHOLDER, picker, spaces, opensElsewhere });
  }, [kind, actionError, spec, selectedSlugs, tags, tagLookup, selectedElements.length, currentTag, spaces, opensElsewhere]);

  // What a choice acts on when it comes: the props and the actions as they
  // stand.
  const now = useRef({ input, actions, checkName, openElsewhere });
  now.current = { input, actions, checkName, openElsewhere };

  const act = useCallback(async (action: MenuAction): Promise<MenuAnswer> => {
    const current = now.current;
    if (action.kind === "run") {
      // Copies of the selection in another space (decision of 02.12.2026).
      const space = copyToSpaceId(action.id);
      if (space !== null) {
        void copyToSpace(space, [...current.actions.selectedSlugs]);
        return { kind: "done" };
      }
      switch (groupMenuItemId(action.id)) {
        case "open-tabs":
          current.openElsewhere?.([...current.actions.selectedSlugs], false);
          break;
        case "open-window":
          current.openElsewhere?.([...current.actions.selectedSlugs], true);
          break;
        case "disconnect":
          // The selection stays until the answer: a Disconnect that was not
          // made keeps it, to be tried again (SPEC_DEEP_AUDIT.md, Е6.1).
          void current.actions.disconnectFromCurrentCollection().then((applied) => {
            if (applied) current.input.onClearSelection();
          });
          break;
        case "merge":
          current.input.onMergeSelectedElements();
          break;
        case "delete":
          current.input.onRequestDeleteSelection();
          break;
        case null:
          break;
      }
      return { kind: "done" };
    }
    // The selection's menu holds no choice of a value and no switch.
    if (action.kind !== "widget") return { kind: "done" };
    switch (action.action.kind) {
      case "connect_elements":
        return {
          kind: "membership",
          made: await current.actions.batchSetTag(current.actions.selectedSlugs, action.action.collection, action.action.connected),
        };
      case "create_collection":
        current.actions.createAndAssignBatch(action.action.name);
        return { kind: "done" };
      case "check_collection_name":
        return { kind: "name_refusal", reason: current.checkName ? await current.checkName(action.action.name) : null };
      // What another widget asks: a selection's picker never does.
      default:
        return { kind: "done" };
    }
  }, []);

  const { setConnectOpen } = actions;
  return useMemo(
    () => ({ spec, largest, act, setOpen: setConnectOpen, error: actionError }),
    [spec, largest, act, setConnectOpen, actionError],
  );
}
