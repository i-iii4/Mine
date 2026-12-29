// What a tab's menu holds, as data for the menu panel (`MenuSpec`,
// src/components/MenuSpecView.tsx; SPEC_TABS.md, В50; SPEC_MENU_WINDOW.md,
// МО16, group Е). The bar page is one row tall and would clip a menu drawn
// inside it (В6): the menu opens in the menu panel, and where the panel takes
// none, as the system's own (tabMenu.ts), which holds these rows too.

import { menuItem } from "@/lib/menuSpec";
import type { MenuAction, MenuEntry, MenuSpec } from "@/types";

export const MOVE_TAB_TO_NEW_WINDOW_LABEL = "Move Tab to New Window";
export const CLOSE_TAB_LABEL = "Close Tab";
export const CLOSE_OTHER_TABS_LABEL = "Close Other Tabs";
export const CLOSE_TABS_TO_THE_LEFT_LABEL = "Close Tabs to the Left";
export const CLOSE_TABS_TO_THE_RIGHT_LABEL = "Close Tabs to the Right";

const TAB_ITEM_IDS = ["move-to-new-window", "close", "close-others", "close-left", "close-right"] as const;

export type TabMenuItemId = (typeof TAB_ITEM_IDS)[number];

/** The item of a tab's menu `action` chooses, or null. */
export function tabMenuItemId(action: MenuAction): TabMenuItemId | null {
  return action.kind === "run" ? TAB_ITEM_IDS.find((item) => item === action.id) ?? null : null;
}

/**
 * The menu of the tab at `index` of `tabCount`. A single tab has no other
 * tabs to close and already has a window of its own; a side with no tabs
 * has nothing to close: those rows cannot be chosen.
 */
export function tabMenuSpec(index: number, tabCount: number): MenuSpec {
  const severable = tabCount > 1;
  const item = (id: TabMenuItemId, label: string, enabled: boolean): MenuEntry =>
    menuItem(id, label, { disabled: !enabled });
  return {
    role: "action",
    entries: [
      item("move-to-new-window", MOVE_TAB_TO_NEW_WINDOW_LABEL, severable),
      { kind: "separator" },
      item("close", CLOSE_TAB_LABEL, true),
      item("close-others", CLOSE_OTHER_TABS_LABEL, severable),
      item("close-left", CLOSE_TABS_TO_THE_LEFT_LABEL, index > 0),
      item("close-right", CLOSE_TABS_TO_THE_RIGHT_LABEL, index < tabCount - 1),
    ],
  };
}
