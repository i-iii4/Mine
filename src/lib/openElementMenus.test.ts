import { describe, expect, it } from "vitest";
import { menuActionCloses, menuSpecSize } from "./menuSpec";
import {
  MEDIA_MENU_CREATE_ID,
  NEW_ELEMENT_PICKER_ID,
  mediaAssetSpec,
  mediaMenuItemId,
  newElementPickerWidget,
  newElementSpec,
  sourceVideoMenuItemId,
  sourceVideoSpec,
} from "./openElementMenus";
import type { MenuEntry, MenuSpec } from "@/types";

const TAGS = [{ tag: "Web", count: 3 }, { tag: "Read", count: 1 }];

/** A menu's rows by what they are: an entry's id, or its kind without one. */
function rows(spec: MenuSpec): string[] {
  return spec.entries.map((entry) => ("id" in entry ? entry.id : entry.kind));
}

function entry(spec: MenuSpec, id: string): MenuEntry | undefined {
  return spec.entries.find((candidate) => "id" in candidate && candidate.id === id);
}

describe("a new element's collection", () => {
  it("lists the space's collections in their own order and names the one the feed stands on", () => {
    expect(newElementPickerWidget(TAGS, "Read")).toEqual({ kind: "new_element_picker", collections: ["Web", "Read"], current: "Read" });
    expect(newElementPickerWidget([], null)).toEqual({ kind: "new_element_picker", collections: [], current: null });
  });

  it("is the whole menu of a selected text's Create Element: a list under a search field", () => {
    const spec = newElementSpec(TAGS, null);
    expect(spec).toEqual({
      role: "list",
      entries: [{ kind: "widget", id: NEW_ELEMENT_PICKER_ID, widget: newElementPickerWidget(TAGS, null) }],
    });
    // The picker at its tallest, with no inset of the surface's.
    expect(menuSpecSize(spec).size).toEqual({ width: 240, height: 307 });
  });
});

describe("a media file's menu", () => {
  it("offers a new element of the file, then what acts on the file, and apart what takes it out of the element and what deletes it", () => {
    const spec = mediaAssetSpec({ tags: TAGS, currentTag: "Web", copyNote: null });
    expect(spec.role).toBe("action");
    expect(rows(spec)).toEqual([
      "create", "separator", "copy-media", "separator", "reveal", "copy-path", "rename", "separator", "remove", "separator", "delete",
    ]);
    expect(entry(spec, MEDIA_MENU_CREATE_ID)).toEqual({
      kind: "submenu",
      id: MEDIA_MENU_CREATE_ID,
      label: "Create Element",
      icon: "plus",
      content: newElementSpec(TAGS, "Web"),
    });
    expect(entry(spec, "rename")).toMatchObject({ label: "Rename Media…", icon: "pencil", variant: "default" });
    expect(entry(spec, "remove")).toMatchObject({ label: "Remove from Element", icon: "unlink", variant: "detach" });
    expect(entry(spec, "delete")).toMatchObject({ label: "Delete Media", icon: "trash", variant: "destructive" });
  });

  it("leaves the closing to the page on Copy Media alone, and says under its row what the copy waits for or why it failed", () => {
    const plain = mediaAssetSpec({ tags: TAGS, currentTag: null, copyNote: null });
    expect(["reveal", "copy-path", "copy-media", "rename", "remove", "delete"].filter((id) => !menuActionCloses(plain, { kind: "run", id }))).toEqual(["copy-media"]);
    const failed = mediaAssetSpec({ tags: TAGS, currentTag: null, copyNote: { text: "Media file was not found.", tone: "error" } });
    expect(rows(failed)).toEqual([
      "create", "separator", "copy-media", "note", "separator", "reveal", "copy-path", "rename", "separator", "remove", "separator", "delete",
    ]);
    expect(failed.entries[3]).toEqual({ kind: "note", text: "Media file was not found.", tone: "error" });
    // What the copy waits for stands in the same place.
    const waiting = mediaAssetSpec({ tags: TAGS, currentTag: null, copyNote: { text: "Downloading from iCloud", tone: "waiting" } });
    expect(waiting.entries[3]).toEqual({ kind: "note", text: "Downloading from iCloud", tone: "waiting" });
    expect(menuSpecSize(waiting).size.height).toBe(menuSpecSize(failed).size.height);
    // The note does not widen the menu: it takes two lines more.
    expect(menuSpecSize(failed).size).toEqual({ width: 190, height: menuSpecSize(plain).size.height + 28 + 16 });
    // Create Element opens off the first row, the picker at its tallest.
    expect(menuSpecSize(plain)).toEqual({
      size: { width: 190, height: 10 + 7 * 32 + 4 * 9 },
      submenus: [{ row_top: 5, width: 240, height: 307 }],
    });
  });

  it("tells its items by their ids", () => {
    expect(mediaMenuItemId("copy-media")).toBe("copy-media");
    expect(mediaMenuItemId(MEDIA_MENU_CREATE_ID)).toBeNull();
    expect(mediaMenuItemId("download")).toBeNull();
  });
});

describe("an embedded video's menu", () => {
  it("holds only the actions a link supports, the deletion apart", () => {
    const spec = sourceVideoSpec({ downloading: false });
    expect(rows(spec)).toEqual(["open-original", "separator", "copy-link", "separator", "download", "separator", "delete-embed"]);
    expect(entry(spec, "open-original")).toMatchObject({ label: "Open Original", icon: "external" });
    expect(entry(spec, "download")).toMatchObject({ label: "Download Media", icon: "download", disabled: false, stays_open: false });
    expect(entry(spec, "delete-embed")).toMatchObject({ label: "Delete Embed", icon: "trash", variant: "destructive" });
    expect(menuSpecSize(spec).size).toEqual({ width: 160, height: 10 + 4 * 32 + 3 * 9 });
  });

  it("does not offer Download Media while a download runs, and offers the rest", () => {
    const spec = sourceVideoSpec({ downloading: true });
    expect(spec.entries.filter((candidate) => candidate.kind === "item" && candidate.disabled).map((candidate) => ("id" in candidate ? candidate.id : ""))).toEqual(["download"]);
    // The same rows either way: the menu keeps its size while it is open.
    expect(menuSpecSize(spec)).toEqual(menuSpecSize(sourceVideoSpec({ downloading: false })));
  });

  it("tells its items by their ids", () => {
    expect(sourceVideoMenuItemId("delete-embed")).toBe("delete-embed");
    expect(sourceVideoMenuItemId("delete")).toBeNull();
  });
});
