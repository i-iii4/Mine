// What the element menu holds, as data: the one description the menu on the page
// and the menu in the panel draw (`MenuSpec`, src/components/MenuSpecView.tsx;
// SPEC_MENU_WINDOW.md, МО16), and the one place an item's command runs, in
// the tab the element is in. Groups by what they act on: the element's
// collections, its link, its content (text and media), its note's file, the
// element itself (user's decisions of 12.11.2026 and 02.12.2026). An element without a link has no
// link group and no line of its own for it. Copy as Markdown and Copy Media
// (user's decision of 02.12.2026) show only when the element has text, media
// files.

import type { MenuEntry, MenuSpec, MenuWidget, TagCount } from "@/types";
import { COPY_LINK_FAILED_TITLE, COPY_MARKDOWN_FAILED_TITLE, COPY_PATH_FAILED_TITLE, copyTextToClipboard } from "./clipboard";
import { logFailure } from "./appLog";
import { noteBodyState } from "./commands";
import { collectionRefLabel } from "./collections";
import type { EditorTableMenuCommand } from "./editorTableMenu";
import { menuItem, menuSubmenu } from "./menuSpec";
import type { MediaCopyNote } from "./openElementMenus";
import { COPY_TO_SPACE_PREFIX, type SpaceTarget } from "./spaceCopy";
import { openLinkInBrowser, revealInFinder } from "./systemActions";

const ITEM_IDS = ["open-tab", "open-window", "source", "copy-link", "copy-markdown", "reveal", "copy-path", "copy-media", "rename", "disconnect", "delete"] as const;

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
  /** The menu stands in a tab's page: `Open in New Tab` and `Open in New
   *  Window` come first. */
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
  const entries: MenuEntry[] = [];
  // Opening is the main thing done with an element: its group comes first
  // (Apple HIG, Menus; decision of the user 02.12.2026).
  if (opensElsewhere) {
    entries.push(item("open-tab", "Open in New Tab"), item("open-window", "Open in New Window"), { kind: "separator" });
  }
  entries.push(menuSubmenu(ELEMENT_MENU_CONNECT_ID, "Connect", elementConnectSpec(picker), { icon: "plus" }));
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
  // The element's content, its text and its media files: a group of its own,
  // between the link and the note's file, as a menu groups the items that act
  // on one thing (Apple HIG, Menus; user's decision of 02.12.2026). Copy
  // Media's menu closes once the files are copied; until then the menu says
  // what the copy waits for or why it failed.
  if (hasText || hasMedia || spaces.length > 0) {
    entries.push({ kind: "separator" });
    if (hasText) entries.push(item("copy-markdown", "Copy as Markdown"));
    if (hasMedia) {
      entries.push(item("copy-media", "Copy Media", { stays_open: true }));
      if (copyNote !== null) entries.push({ kind: "note", text: copyNote.text, tone: copyNote.tone });
    }
    // A copy of the element in another space (decision of 02.12.2026).
    if (spaces.length > 0) entries.push(copyToSpaceSubmenu(spaces));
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

/** `Copy to Space`'s submenu id. */
export const COPY_TO_SPACE_ID = "copy-to-space";

/** `Copy to Space`: a submenu of the other spaces, as `Connect`'s of the
 *  collections; each copies the element, or the selection, there
 *  (SPEC_OUTSIDE_WINDOW.md, «Копия в другое пространство»). */
export function copyToSpaceSubmenu(spaces: readonly SpaceTarget[]): MenuEntry {
  return menuSubmenu(COPY_TO_SPACE_ID, "Copy to Space", {
    role: "action",
    entries: spaces.map((space) => menuItem(`${COPY_TO_SPACE_PREFIX}${space.vaultId}`, space.name, { truncate: true })),
  });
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
