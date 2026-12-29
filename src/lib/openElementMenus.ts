// What the menus of an open element's content hold, as data: a media file's
// menu (its ellipsis and its right click), the picker of a new element's
// collection (a media file's Create Element and the selected text's), and
// an embedded video's menu. One description each, drawn on the page and in
// the menu panel alike (`MenuSpec`, src/components/MenuSpecView.tsx;
// SPEC_MENU_WINDOW.md, МО16, group В; SPEC_MEDIA_ASSET_ACTIONS.md;
// SPEC_TEXT_SELECTION_EXTRACTION.md).

import type { MenuNoteTone, MenuSpec, MenuWidget, TagCount } from "@/types";
import { fileCommands, menuGroups, menuItem, menuSubmenu } from "./menuSpec";

/** The picker of a new element's collection, in every menu that holds it. */
export const NEW_ELEMENT_PICKER_ID = "create.picker";

/** The picker of a new element's collection, as a menu's widget: every
 *  collection of the space in its own order, the one the feed stands on
 *  named for the picker to list first. */
export function newElementPickerWidget(tags: readonly TagCount[], currentTag: string | null): MenuWidget {
  return { kind: "new_element_picker", collections: tags.map(({ tag }) => tag), current: currentTag };
}

/** Create Element of a selected text: the picker as the whole menu. */
export function newElementSpec(tags: readonly TagCount[], currentTag: string | null): MenuSpec {
  return { role: "list", entries: [{ kind: "widget", id: NEW_ELEMENT_PICKER_ID, widget: newElementPickerWidget(tags, currentTag) }] };
}

const MEDIA_ITEM_IDS = ["copy-media", "copy-path", "rename", "reveal", "remove", "delete"] as const;

export type MediaMenuItemId = (typeof MEDIA_ITEM_IDS)[number];

/** The item of a media file's menu `id` names, or null for another entry's. */
export function mediaMenuItemId(id: string): MediaMenuItemId | null {
  return MEDIA_ITEM_IDS.find((item) => item === id) ?? null;
}

/** Create Element's submenu of a media file's menu. */
export const MEDIA_MENU_CREATE_ID = "create";

/** The line under Copy Media while the menu it was chosen in is open: what
 *  the copy waits for, or why it failed. */
export interface MediaCopyNote {
  text: string;
  tone: MenuNoteTone;
}

export interface MediaMenuSpecInput {
  tags: readonly TagCount[];
  currentTag: string | null;
  /** What the copy chosen in this menu waits for, or why it failed; null
   *  when there is nothing to say. */
  copyNote: MediaCopyNote | null;
}

/**
 * A media file's menu: the ellipsis on a picture and the right click on a
 * picture or a video show this one menu, in the order of the element's
 * (SPEC_MENU_WINDOW.md, 2.3). Copy Media blinks
 * as every chosen row does and leaves the closing to the page: a copy that
 * succeeds closes the menu, one that waits for iCloud or fails says so under
 * its row (SPEC_MEDIA_ASSET_ACTIONS.md, «Copy Media»).
 */
export function mediaAssetSpec({ tags, currentTag, copyNote }: MediaMenuSpecInput): MenuSpec {
  const item = (id: MediaMenuItemId, label: string, more: Parameters<typeof menuItem>[2] = {}) => menuItem(id, label, more);
  return {
    role: "action",
    entries: menuGroups(
      [menuSubmenu(MEDIA_MENU_CREATE_ID, "Create Element", newElementSpec(tags, currentTag), { icon: "plus" })],
      [
        item("copy-media", "Copy Media", { stays_open: true }),
        ...(copyNote !== null ? [{ kind: "note", text: copyNote.text, tone: copyNote.tone } as const] : []),
      ],
      fileCommands("Rename Media…"),
      // The file stays in the space: apart from what deletes it.
      [item("remove", "Remove from Element", { icon: "unlink", variant: "detach" })],
      [item("delete", "Delete Media", { icon: "trash", variant: "destructive" })],
    ),
  };
}

const SOURCE_VIDEO_ITEM_IDS = ["open-original", "copy-link", "download", "delete-embed"] as const;

export type SourceVideoMenuItemId = (typeof SOURCE_VIDEO_ITEM_IDS)[number];

/** The item of an embedded video's menu `id` names, or null. */
export function sourceVideoMenuItemId(id: string): SourceVideoMenuItemId | null {
  return SOURCE_VIDEO_ITEM_IDS.find((item) => item === id) ?? null;
}

/** An embedded video's menu, with only the actions a link supports.
 *  Download Media cannot be chosen while a download of the video runs.
 *  Every player has the same four items, each acting on the video of that
 *  player: the one over the text and the one at a line of the text
 *  (SPEC_NOTE_BODY_CONTENT.md, МТ11.7). */
export function sourceVideoSpec({ downloading }: { downloading: boolean }): MenuSpec {
  const item = (id: SourceVideoMenuItemId, label: string, more: Parameters<typeof menuItem>[2] = {}) => menuItem(id, label, more);
  return {
    role: "action",
    entries: menuGroups(
      [item("open-original", "Open Original", { icon: "external" })],
      [item("copy-link", "Copy Link")],
      // It makes a file on disk, the link goes to the clipboard: two groups
      // (SPEC_MENU_WINDOW.md, 2.3, user's decision of 29.12.2026).
      [item("download", "Download Media", { icon: "download", disabled: downloading })],
      [item("delete-embed", "Delete Embed", { icon: "trash", variant: "destructive" })],
    ),
  };
}
