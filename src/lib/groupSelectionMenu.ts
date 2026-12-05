// What the menu of a selection of elements holds, as data: the one description
// its three entry points draw, the commands row's Connect, the ⌘K menu on an
// element and the right click's, on the page and in the menu panel
// (`MenuSpec`, src/components/MenuSpecView.tsx; SPEC_MENU_WINDOW.md, МО16;
// SPEC_GROUP_SELECTION.md, «Точки входа»).
//
// Every command acts on the whole selection, so the single-element commands are
// absent by construction rather than disabled: `Reveal in Finder`,
// `Copy Path` and `Rename…` address one file, and `Source` opens one URL.

import type { MenuEntry, MenuSpec, MenuWidget, TagCount } from "@/types";
import { selectedElementCountLabel } from "./groupSelection";
import { copyToSpaceSubmenu } from "./elementMenuEntries";
import { menuItem, menuSubmenu } from "./menuSpec";
import type { SpaceTarget } from "./spaceCopy";

const ITEM_IDS = ["open-tabs", "open-window", "disconnect", "merge", "delete"] as const;

export type GroupMenuItemId = (typeof ITEM_IDS)[number];

/** The item of the selection's menu `id` names, or null for another entry's. */
export function groupMenuItemId(id: string): GroupMenuItemId | null {
  return ITEM_IDS.find((item) => item === id) ?? null;
}

/** Connect's submenu and the picker in it. */
export const GROUP_MENU_CONNECT_ID = "connect";
export const GROUP_MENU_PICKER_ID = "connect.picker";

/** What Connect's picker shows: the selected elements, the collections each is
 *  in as far as they are read, and every collection of the space. */
export interface GroupMenuPicker {
  elements: readonly string[];
  tags: readonly TagCount[];
  lookup: ReadonlyMap<string, readonly string[]>;
}

/** The picker of a selection's collections, as the menu's widget: a
 *  collection is ticked when every selected element is in it. */
export function groupPickerWidget({ elements, tags, lookup }: GroupMenuPicker): MenuWidget {
  const inAll = tags
    .map(({ tag }) => tag)
    .filter((tag) => elements.length > 0 && elements.every((element) => lookup.get(element)?.includes(tag) === true));
  return {
    kind: "batch_collection_picker",
    elements: [...elements],
    in_all: inAll,
    collections: tags.map(({ tag, count }) => ({ name: tag, count })),
  };
}

function item(id: GroupMenuItemId, label: string, more: Parameters<typeof menuItem>[2] = {}): MenuEntry {
  return menuItem(id, label, more);
}

export interface GroupMenuSpecInput {
  /** How many elements are selected. */
  count: number;
  /** The feed stands on a collection: the menu offers to disconnect the
   *  selection from it. */
  inCollection: boolean;
  /** Why the selection's collections could not be read, or null. */
  error: string | null;
  picker: GroupMenuPicker;
  /** The other spaces: `Copy to Space` offers them; without any, no item. */
  spaces?: readonly SpaceTarget[];
  /** The menu stands in a tab's page: the selection opens in new tabs or a
   *  new window, first in the menu. */
  opensElsewhere?: boolean;
}

/** The selection's menu: ⌘K on a selected element and the right click show it. */
export function groupSelectionSpec({ count, inCollection, error, picker, spaces = [], opensElsewhere = false }: GroupMenuSpecInput): MenuSpec {
  const entries: MenuEntry[] = [
    { kind: "caption", text: selectedElementCountLabel(count) },
    { kind: "separator" },
  ];
  // Opening comes first, as in one element's menu (decision of the user
  // 02.12.2026): a tab each, in this window or in one new window.
  if (opensElsewhere) {
    entries.push(item("open-tabs", "Open in New Tabs"), item("open-window", "Open in New Window"), { kind: "separator" });
  }
  entries.push(menuSubmenu(GROUP_MENU_CONNECT_ID, "Connect", groupConnectSpec(picker), { icon: "plus" }));
  if (inCollection) {
    entries.push(item("disconnect", "Disconnect", { icon: "unlink", variant: "detach" }));
  }
  // One element has nothing to merge with.
  if (count >= 2) {
    entries.push(item("merge", "Merge"));
  }
  // Copies of the whole selection in another space, after the commands that
  // make something of the selection here (decision of 02.12.2026).
  if (spaces.length > 0) entries.push(copyToSpaceSubmenu(spaces));
  entries.push(item("delete", "Delete", { icon: "trash", variant: "destructive" }));
  if (error !== null) {
    entries.push({ kind: "separator" }, { kind: "note", text: error, tone: "error" });
  }
  return { role: "action", entries };
}

/** Connect alone, the commands row's button: the picker as a menu. */
export function groupConnectSpec(picker: GroupMenuPicker): MenuSpec {
  return { role: "search", entries: [{ kind: "widget", id: GROUP_MENU_PICKER_ID, widget: groupPickerWidget(picker) }] };
}
