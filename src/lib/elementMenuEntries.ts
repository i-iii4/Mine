// What the element menu holds, as data: the one description the menu on the page
// and the menu in the panel draw (`MenuSpec`, src/components/MenuSpecView.tsx;
// SPEC_MENU_WINDOW.md, МО16), and the one place an item's command runs, in
// the tab the element is in. The main commands come first, then groups by
// what a command does: open, put on the clipboard, act on the file; what
// takes the element out of the collection and what deletes it stand last,
// each apart
// (SPEC_MENU_WINDOW.md, 2.3; user's decision of 28.12.2026). A command the
// element has nothing for is not there, and neither is a group left empty.

import type { MenuEntry, MenuSpec, MenuWidget, TagCount } from "@/types";
import { COPY_LINK_FAILED_TITLE, COPY_MARKDOWN_FAILED_TITLE, COPY_PATH_FAILED_TITLE, copyTextToClipboard } from "./clipboard";
import { logFailure } from "./appLog";
import { noteBodyState } from "./commands";
import { collectionRefLabel } from "./collections";
import type { EditorTableMenuCommand } from "./editorTableMenu";
import { fileCommands, menuGroups, menuItem, menuSubmenu } from "./menuSpec";
import type { MediaCopyNote } from "./openElementMenus";
import { COPY_TO_SPACE_PREFIX, type SpaceTarget } from "./spaceCopy";
import { openLinkInBrowser, revealInFinder } from "./systemActions";

const ITEM_IDS = ["source", "open-tab", "open-window", "copy-link", "copy-markdown", "copy-media", "copy-path", "rename", "reveal", "disconnect", "delete"] as const;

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

/** What of an element its menu's Copy as Markdown and Copy Media act on, as
 *  the feed's record holds it. */
export interface ElementMenuContent {
  preview_text: string | null;
  media_file: string | null;
  media_file_origin?: string | null;
  media_urls: string | null;
}

/** Whether the element's note has text of its own: the text the feed shows
 *  for it, without the title, the embeds and the Markdown marks
 *  (`build_preview_text`). A note of only a picture or a YouTube line has
 *  none: its Markdown pasted elsewhere would be a bare embed. */
export function elementHasText(element: ElementMenuContent): boolean {
  return (element.preview_text ?? "").trim() !== "";
}

/** A source that is a web address, not a file of the space. */
const REMOTE_SOURCE = /^[a-z][a-z0-9+.-]*:/i;

/** Every media file of the element, each once, in the order of the note: the
 *  main media file named by the `file` property first, then the media
 *  embedded in the text in their order (`media_urls`, the index's list of
 *  them). Web addresses, the covers of YouTube videos and the `thumbnail` are
 *  no files of the note's own (SPEC_MEDIA_ASSET_ACTIONS.md, «Copy Media»). */
export function elementMediaFiles(element: ElementMenuContent): string[] {
  const files: string[] = [];
  const add = (source: string) => {
    if (source !== "" && !REMOTE_SOURCE.test(source) && !files.includes(source)) files.push(source);
  };
  const primary = element.media_file;
  if (primary !== null && element.media_file_origin !== "body") add(primary);
  for (const source of embeddedSources(element.media_urls)) add(source);
  // The main file embedded in the text stands where the text names it; one
  // the list missed still counts.
  if (primary !== null) add(primary);
  return files;
}

function embeddedSources(mediaUrls: string | null): string[] {
  if (mediaUrls === null) return [];
  try {
    const parsed: unknown = JSON.parse(mediaUrls);
    return Array.isArray(parsed) ? parsed.filter((source): source is string => typeof source === "string") : [];
  } catch {
    return [];
  }
}

export interface ElementMenuSpecInput {
  hasUrl: boolean;
  /** The note has text of its own: Copy as Markdown. Without it, no item. */
  hasText?: boolean;
  /** The element has media files: Copy Media. Without it, no item. */
  hasMedia?: boolean;
  /** What the copy of the media chosen in this menu waits for, or why it
   *  failed; none when there is nothing to say. */
  copyNote?: MediaCopyNote | null;
  /** The other spaces of the person: `Copy to Space` offers them. Without
   *  any, no item. */
  spaces?: readonly SpaceTarget[];
  /** The menu stands in a tab's page: it offers `Open in New Tab` and `Open
   *  in New Window`. */
  opensElsewhere?: boolean;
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
export function elementMenuSpec({ hasUrl, hasText = false, hasMedia = false, copyNote = null, spaces = [], opensElsewhere = false, disconnectFrom, tableCommands, picker }: ElementMenuSpecInput): MenuSpec {
  const table: MenuEntry[] = tableCommands.flatMap((command): MenuEntry[] => [
    ...(command.separatorBefore ? [{ kind: "separator" } as const] : []),
    menuItem(`${TABLE_COMMAND_PREFIX}${command.id}`, command.label, command.destructive ? { icon: "trash", variant: "destructive" } : {}),
  ]);
  return {
    role: "action",
    entries: menuGroups(
      // The two main commands: what Mine is for, and the way back to where
      // the element came from.
      [
        menuSubmenu(ELEMENT_MENU_CONNECT_ID, "Connect", elementConnectSpec(picker), { icon: "plus" }),
        ...(hasUrl ? [item("source", "Source", { icon: "external" })] : []),
      ],
      table.length > 0 ? [menuSubmenu(ELEMENT_MENU_TABLE_ID, "Table", { role: "action", entries: table })] : [],
      opensElsewhere ? [item("open-tab", "Open in New Tab"), item("open-window", "Open in New Window")] : [],
      // What goes to the clipboard. The more of the element a copy carries,
      // the higher it stands: the note's text, its files, then its address.
      // Copy Media's menu closes once the files are copied; until then the
      // menu says what the copy waits for or why it failed.
      [
        ...(hasText ? [item("copy-markdown", "Copy as Markdown")] : []),
        ...(hasMedia ? [item("copy-media", "Copy Media", { stays_open: true })] : []),
        ...(hasMedia && copyNote !== null ? [{ kind: "note", text: copyNote.text, tone: copyNote.tone } as const] : []),
        ...(hasUrl ? [item("copy-link", "Copy Link")] : []),
      ],
      fileCommands("Rename…", { copyToSpace: spaces.length > 0 ? copyToSpaceSubmenu(spaces) : null }),
      // There only in the feed of a collection: under every command that is
      // always there, so it moves none of them.
      disconnectFrom !== null
        ? [item("disconnect", `Disconnect from “${collectionRefLabel(disconnectFrom)}”`, { icon: "unlink", variant: "detach", truncate: true })]
        : [],
      [item("delete", "Delete", { icon: "trash", variant: "destructive" })],
    ),
  };
}

/** `Copy to Space`'s submenu id. */
export const COPY_TO_SPACE_ID = "copy-to-space";

/** `Copy to Space`: a submenu of the other spaces, as `Connect`'s of the
 *  collections; each copies the element, or the selection, there
 *  (SPEC_OUTSIDE_WINDOW.md, «Копия в другое пространство»). */
export function copyToSpaceSubmenu(spaces: readonly SpaceTarget[]): MenuEntry {
  return menuSubmenu(COPY_TO_SPACE_ID, "Copy to Space", {
    role: "action",
    entries: spaces.map((space) => menuItem(`${COPY_TO_SPACE_PREFIX}${space.vaultId}`, space.name, { truncate: true })),
  }, { icon: "folder_input" });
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
  /** Copy the element's media files: the page's one way of copying media. */
  onCopyMedia: (mediaRefs: readonly string[]) => void;
  /** Open the element in a new tab, or with `newWindow` in a new window. */
  onOpenElsewhere?: (element: TElement, newWindow: boolean) => void;
  currentTag: string | undefined;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onRequestRename: (element: TElement) => void;
  onRequestDelete: (slug: string) => void;
}

/** Carry out the item `id` of the element menu. */
export function runElementMenuItem<TElement extends { slug: string } & ElementMenuContent>(id: ElementMenuItemId, context: ElementMenuCommandContext<TElement>): void {
  const { element, url, filePath, currentTag } = context;
  switch (id) {
    case "open-tab":
      context.onOpenElsewhere?.(element, false);
      return;
    case "open-window":
      context.onOpenElsewhere?.(element, true);
      return;
    case "source":
      if (url !== null) openLinkInBrowser(url);
      return;
    case "copy-link":
      if (url !== null) void copyTextToClipboard(url, COPY_LINK_FAILED_TITLE);
      return;
    case "copy-markdown":
      // The text as the file holds it under its properties, read now.
      noteBodyState(element.slug).then(
        ({ body }) => copyTextToClipboard(body, COPY_MARKDOWN_FAILED_TITLE),
        (error: unknown) => logFailure(COPY_MARKDOWN_FAILED_TITLE, error),
      );
      return;
    case "reveal":
      revealInFinder(filePath);
      return;
    case "copy-path":
      void copyTextToClipboard(filePath, COPY_PATH_FAILED_TITLE);
      return;
    case "copy-media":
      context.onCopyMedia(elementMediaFiles(element));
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
