// What the element menu holds, as data: the one description the menu on the page
// and the menu in the panel draw (`MenuSpec`, src/components/MenuSpecView.tsx;
// SPEC_MENU_WINDOW.md, МО16), and the one place an item's command runs, in
// the tab the element is in. Groups by what they act on: the element's
// collections, its link, its file, the element itself (user's decision of
// 12.11.2026). An element without a link has no link group and no line of its
// own for it.

import type { MenuEntry, MenuSpec, MenuWidget, TagCount } from "@/types";
import { COPY_LINK_FAILED_TITLE, COPY_PATH_FAILED_TITLE, copyTextToClipboard } from "./clipboard";
import { collectionRefLabel } from "./collections";
import type { EditorTableMenuCommand } from "./editorTableMenu";
import { menuItem, menuSubmenu } from "./menuSpec";
import { openLinkInBrowser, revealInFinder } from "./systemActions";

const ITEM_IDS = ["source", "copy-link", "reveal", "copy-path", "rename", "disconnect", "delete"] as const;

export type ElementMenuItemId = (typeof ITEM_IDS)[number];

/** The item of the element menu `id` names, or null for another entry's. */
export function elementMenuItemId(id: string): ElementMenuItemId | null {
  return ITEM_IDS.find((item) => item === id) ?? null;
}

/** Connect's submenu and the picker in it. */
export const ELEMENT_MENU_CONNECT_ID = "connect";
export const ELEMENT_MENU_PICKER_ID = "connect.picker";
/** The submenu of the table active in the element's editor. */
export const ELEMENT_MENU_TABLE_ID = "table";
const TABLE_COMMAND_PREFIX = "table:";

/** The table command an entry's `id` names, or null for another entry's. */
export function elementMenuTableCommand(id: string): string | null {
  return id.startsWith(TABLE_COMMAND_PREFIX) ? id.slice(TABLE_COMMAND_PREFIX.length) : null;
}

/** A command of the table active in the element's editor, as plain data. */
export type ElementMenuTableCommand = EditorTableMenuCommand;

/** What Connect's picker shows: the element, its collections, and every one. */
export interface ElementMenuPicker {
  element: string;
  selected: readonly string[];
  tags: readonly TagCount[];
  currentTag: string | null;
}

/** The picker of the element's collections, as the menu's widget. */
export function elementPickerWidget({ element, selected, tags, currentTag }: ElementMenuPicker): MenuWidget {
  return {
    kind: "collection_picker",
    element,
    selected: [...selected],
    collections: tags.map(({ tag, count }) => ({ name: tag, count })),
    current: currentTag,
  };
}

export interface ElementMenuSpecInput {
  hasUrl: boolean;
  /** The collection the feed stands on, when the element is in it: the menu
   *  offers to disconnect it. */
  disconnectFrom: string | null;
  /** The commands of the table active in the element's editor (SPEC_EDITING.md,
   *  Л9.8, Л16). */
  tableCommands: readonly ElementMenuTableCommand[];
  picker: ElementMenuPicker;
}

function item(id: ElementMenuItemId, label: string, more: Parameters<typeof menuItem>[2] = {}): MenuEntry {
  return menuItem(id, label, more);
}

/** The element menu: `More`, the right click and ⌘K show this one menu. */
export function elementMenuSpec({ hasUrl, disconnectFrom, tableCommands, picker }: ElementMenuSpecInput): MenuSpec {
  const entries: MenuEntry[] = [
    menuSubmenu(ELEMENT_MENU_CONNECT_ID, "Connect", elementConnectSpec(picker), { icon: "plus" }),
  ];
  if (tableCommands.length > 0) {
    entries.push(menuSubmenu(ELEMENT_MENU_TABLE_ID, "Table", {
      role: "action",
      entries: tableCommands.flatMap((command): MenuEntry[] => [
        ...(command.separatorBefore ? [{ kind: "separator" } as const] : []),
        menuItem(`${TABLE_COMMAND_PREFIX}${command.id}`, command.label, { variant: command.destructive ? "destructive" : "default" }),
      ]),
    }));
  }
  if (hasUrl) {
    entries.push(
      { kind: "separator" },
      item("source", "Source", { icon: "external" }),
      // The element's link, beside the item that opens it (user's decision of
      // 11.11.2026).
      item("copy-link", "Copy Link"),
    );
  }
  entries.push(
    { kind: "separator" },
    item("reveal", "Reveal in Finder"),
    item("copy-path", "Copy Path"),
    { kind: "separator" },
    item("rename", "Rename…"),
  );
  if (disconnectFrom !== null) {
    entries.push(item("disconnect", `Disconnect from “${collectionRefLabel(disconnectFrom)}”`, { icon: "unlink", variant: "detach", truncate: true }));
  }
  entries.push(item("delete", "Delete", { icon: "trash", variant: "destructive" }));
  return { role: "action", entries };
}

/** Connect alone, the element's `+`: the picker of its collections as a menu. */
export function elementConnectSpec(picker: ElementMenuPicker): MenuSpec {
  return { role: "search", entries: [{ kind: "widget", id: ELEMENT_MENU_PICKER_ID, widget: elementPickerWidget(picker) }] };
}

/** What an item's command needs from the tab the element is in. */
export interface ElementMenuCommandContext<TElement> {
  element: TElement;
  url: string | null;
  filePath: string;
  currentTag: string | undefined;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onRequestRename: (element: TElement) => void;
  onRequestDelete: (slug: string) => void;
}

/** Carry out the item `id` of the element menu. */
export function runElementMenuItem<TElement extends { slug: string }>(id: ElementMenuItemId, context: ElementMenuCommandContext<TElement>): void {
  const { element, url, filePath, currentTag } = context;
  switch (id) {
    case "source":
      if (url !== null) openLinkInBrowser(url);
      return;
    case "copy-link":
      if (url !== null) void copyTextToClipboard(url, COPY_LINK_FAILED_TITLE);
      return;
    case "reveal":
      revealInFinder(filePath);
      return;
    case "copy-path":
      void copyTextToClipboard(filePath, COPY_PATH_FAILED_TITLE);
      return;
    case "rename":
      context.onRequestRename(element);
      return;
    case "disconnect":
      if (currentTag !== undefined) context.onToggleTag(element.slug, currentTag, true);
      return;
    case "delete":
      context.onRequestDelete(element.slug);
      return;
  }
}
