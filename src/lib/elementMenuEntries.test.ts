import { describe, expect, it, vi } from "vitest";
import {
  ELEMENT_MENU_CONNECT_ID,
  ELEMENT_MENU_PICKER_ID,
  ELEMENT_MENU_TABLE_ID,
  elementConnectSpec,
  elementHasText,
  elementMediaFiles,
  elementMenuItemId,
  elementMenuSpec,
  elementMenuTableCommand,
  runElementMenuItem,
  type ElementMenuPicker,
} from "./elementMenuEntries";
import type { MenuEntry, MenuSpec } from "@/types";

const PICKER: ElementMenuPicker = { element: "element", selected: ["Web"], tags: [{ tag: "Web", count: 3 }, { tag: "Read", count: 1 }], currentTag: "Web" };

/** The ids of a menu's rows, a separator as its kind. */
function rows(spec: MenuSpec): string[] {
  return spec.entries.map((entry) => ("id" in entry ? entry.id : entry.kind));
}

function entry(spec: MenuSpec, id: string): MenuEntry | undefined {
  return spec.entries.find((candidate) => "id" in candidate && candidate.id === id);
}

describe("elementMenuSpec", () => {
  it("groups the element's collections, its link, its file and the element itself", () => {
    const spec = elementMenuSpec({ hasUrl: true, disconnectFrom: "Web", tableCommands: [], picker: PICKER });
    expect(spec.role).toBe("action");
    expect(rows(spec)).toEqual([
      "connect",
      "separator",
      "source",
      "copy-link",
      "separator",
      "reveal",
      "copy-path",
      "separator",
      "rename",
      "disconnect",
      "delete",
    ]);
  });

  it("has no link group without a link, no Disconnect off a collection, Table only with a table", () => {
    const spec = elementMenuSpec({ hasUrl: false, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(spec)).toEqual(["connect", "separator", "reveal", "copy-path", "separator", "rename", "delete"]);
    const withTable = elementMenuSpec({
      hasUrl: false,
      disconnectFrom: null,
      tableCommands: [
        { id: "row-above", label: "Add Row Above", destructive: false, separatorBefore: false },
        { id: "delete-table", label: "Delete Table", destructive: true, separatorBefore: true },
      ],
      picker: PICKER,
    });
    expect(rows(withTable)[1]).toBe(ELEMENT_MENU_TABLE_ID);
    const table = entry(withTable, ELEMENT_MENU_TABLE_ID);
    expect(table).toMatchObject({ kind: "submenu", label: "Table", content: { role: "action" } });
    // A command's own id inside the table's, its separator before it.
    expect(table?.kind === "submenu" && table.content.entries).toEqual([
      { kind: "item", id: "table:row-above", label: "Add Row Above", icon: null, variant: "default", truncate: false, disabled: false, stays_open: false, plain: false, detail: null },
      { kind: "separator" },
      { kind: "item", id: "table:delete-table", label: "Delete Table", icon: null, variant: "destructive", truncate: false, disabled: false, stays_open: false, plain: false, detail: null },
    ]);
  });

  it("names the collection Disconnect leaves, and marks what detaches and what deletes", () => {
    const spec = elementMenuSpec({ hasUrl: true, disconnectFrom: "Web", tableCommands: [], picker: PICKER });
    expect(entry(spec, "disconnect")).toMatchObject({ label: "Disconnect from “Web”", icon: "unlink", variant: "detach", truncate: true, disabled: false, stays_open: false, plain: false, detail: null });
    expect(entry(spec, "delete")).toMatchObject({ icon: "trash", variant: "destructive" });
    expect(entry(spec, "source")).toMatchObject({ icon: "external", variant: "default" });
  });

  it("holds Connect as a submenu with the picker of the element's collections", () => {
    const spec = elementMenuSpec({ hasUrl: false, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(entry(spec, ELEMENT_MENU_CONNECT_ID)).toEqual({
      kind: "submenu",
      id: ELEMENT_MENU_CONNECT_ID,
      label: "Connect",
      icon: "plus",
      plain: false,
      content: elementConnectSpec(PICKER),
    });
    // Connect alone, the element's plus: the picker is the whole menu, a list
    // under a search field.
    expect(elementConnectSpec(PICKER)).toEqual({
      role: "search",
      entries: [{
        kind: "widget",
        id: ELEMENT_MENU_PICKER_ID,
        widget: {
          kind: "collection_picker",
          element: "element",
          selected: ["Web"],
          collections: [{ name: "Web", count: 3 }, { name: "Read", count: 1 }],
          current: "Web",
        },
      }],
    });
  });

  it("gives every entry an id of its own, as the backend requires of a menu", () => {
    const spec = elementMenuSpec({
      hasUrl: true,
      disconnectFrom: "Web",
      tableCommands: [{ id: "delete", label: "Delete Table", destructive: true, separatorBefore: false }],
      picker: PICKER,
    });
    const ids: string[] = [];
    const collect = (entries: readonly MenuEntry[]) => {
      for (const candidate of entries) {
        if (!("id" in candidate)) continue;
        ids.push(candidate.id);
        if (candidate.kind === "submenu") collect(candidate.content.entries);
      }
    };
    collect(spec.entries);
    // A table command called `delete` is not the element's Delete.
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("table:delete");
  });

  it("tells an item of the element from a table's command by its id", () => {
    expect(elementMenuItemId("copy-path")).toBe("copy-path");
    expect(elementMenuItemId("table:row-above")).toBeNull();
    expect(elementMenuItemId("format-disk")).toBeNull();
    expect(elementMenuTableCommand("table:row-above")).toBe("row-above");
    expect(elementMenuTableCommand("delete")).toBeNull();
  });

  it("runs an item with the handlers of the tab", () => {
    const onToggleTag = vi.fn();
    const onRequestRename = vi.fn();
    const onRequestDelete = vi.fn();
    const onCopyMedia = vi.fn();
    const element = {
      slug: "element",
      preview_text: "Text.",
      media_file: "Media/photo.jpg",
      media_file_origin: "property",
      media_urls: JSON.stringify(["Media/inline.png"]),
    };
    const context = {
      element,
      url: null,
      filePath: "/space/element.md",
      currentTag: "Web",
      onToggleTag,
      onRequestRename,
      onRequestDelete,
      onCopyMedia,
    };
    runElementMenuItem("disconnect", context);
    runElementMenuItem("rename", context);
    runElementMenuItem("delete", context);
    runElementMenuItem("copy-media", context);
    expect(onToggleTag).toHaveBeenCalledWith("element", "Web", true);
    expect(onRequestRename).toHaveBeenCalledWith(element);
    expect(onRequestDelete).toHaveBeenCalledWith("element");
    expect(onCopyMedia).toHaveBeenCalledWith(["Media/photo.jpg", "Media/inline.png"]);
  });

  // The element's content, its Markdown and its media, a group between the
  // link and the note's file, each item only when there is something to copy
  // (user's decision of 02.12.2026; Apple HIG, Menus).
  it("groups the note's Markdown and its media between the link and the file", () => {
    const article = elementMenuSpec({ hasUrl: true, hasText: true, hasMedia: true, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(article)).toEqual([
      "connect", "separator", "source", "copy-link", "separator", "copy-markdown", "copy-media",
      "separator", "reveal", "copy-path", "separator", "rename", "delete",
    ]);
    expect(entry(article, "copy-markdown")).toMatchObject({ label: "Copy as Markdown", stays_open: false });
    expect(entry(article, "copy-media")).toMatchObject({ label: "Copy Media", stays_open: true });
    // A note without a link and without media: the content group holds the
    // Markdown alone.
    const note = elementMenuSpec({ hasUrl: false, hasText: true, hasMedia: false, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(note)).toEqual(["connect", "separator", "copy-markdown", "separator", "reveal", "copy-path", "separator", "rename", "delete"]);
    // A link without text and without media: neither item.
    const link = elementMenuSpec({ hasUrl: true, hasText: false, hasMedia: false, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(link)).toEqual(["connect", "separator", "source", "copy-link", "separator", "reveal", "copy-path", "separator", "rename", "delete"]);
    // The copy's word stands under Copy Media.
    const waiting = elementMenuSpec({ hasUrl: false, hasMedia: true, copyNote: { text: "Downloading 2 files from iCloud", tone: "waiting" }, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(waiting).slice(rows(waiting).indexOf("copy-media"), rows(waiting).indexOf("copy-media") + 2)).toEqual(["copy-media", "note"]);
  });

  // Copy to Space ends the content group, a submenu of the other spaces
  // (decision of 02.12.2026); with no other space, no item.
  it("offers Copy to Space after the content's copies, only with another space", () => {
    const spaces = [{ vaultId: "v2", name: "Work" }, { vaultId: "v3", name: "Archive" }];
    const spec = elementMenuSpec({ hasUrl: false, hasText: true, hasMedia: true, spaces, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(spec)).toEqual([
      "connect", "separator", "copy-markdown", "copy-media", "copy-to-space",
      "separator", "reveal", "copy-path", "separator", "rename", "delete",
    ]);
    const submenu = entry(spec, "copy-to-space");
    expect(submenu).toMatchObject({ kind: "submenu", label: "Copy to Space" });
    expect(submenu?.kind === "submenu" ? rows(submenu.content) : []).toEqual(["copy-to:v2", "copy-to:v3"]);
    // Copy to Space alone makes the content group.
    expect(rows(elementMenuSpec({ hasUrl: false, spaces, disconnectFrom: null, tableCommands: [], picker: PICKER })))
      .toEqual(["connect", "separator", "copy-to-space", "separator", "reveal", "copy-path", "separator", "rename", "delete"]);
    expect(rows(elementMenuSpec({ hasUrl: false, spaces: [], disconnectFrom: null, tableCommands: [], picker: PICKER })))
      .not.toContain("copy-to-space");
  });

  // Opening first, before Connect, only in a tab's page (decision of the
  // user 02.12.2026; Apple HIG, Menus).
  it("opens the element in a new tab or window first, in a tab's page", () => {
    const spec = elementMenuSpec({ hasUrl: false, opensElsewhere: true, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(spec).slice(0, 4)).toEqual(["open-tab", "open-window", "separator", "connect"]);
    expect(entry(spec, "open-tab")).toMatchObject({ label: "Open in New Tab" });
    expect(entry(spec, "open-window")).toMatchObject({ label: "Open in New Window" });
    const onOpenElsewhere = vi.fn();
    const context = {
      element: { slug: "element", preview_text: null, media_file: null, media_urls: null },
      url: null,
      filePath: "/space/element.md",
      currentTag: undefined,
      onToggleTag: vi.fn(),
      onRequestRename: vi.fn(),
      onRequestDelete: vi.fn(),
      onCopyMedia: vi.fn(),
      onOpenElsewhere,
    };
    runElementMenuItem("open-tab", context);
    runElementMenuItem("open-window", context);
    expect(onOpenElsewhere.mock.calls).toEqual([[context.element, false], [context.element, true]]);
  });

  it("finds every media file of the note once, in its order, and no web address", () => {
    const base = { preview_text: null, media_file: null, media_urls: null };
    expect(elementMediaFiles(base)).toEqual([]);
    // The file of the property first, then the text's embeds.
    expect(elementMediaFiles({
      ...base,
      media_file: "Media/a.jpg",
      media_file_origin: "property",
      media_urls: JSON.stringify(["Media/b.png", "https://example.com/c.jpg", "Media/a.jpg", "Media/d.mp4"]),
    })).toEqual(["Media/a.jpg", "Media/b.png", "Media/d.mp4"]);
    // The main file embedded in the text stands where the text names it.
    expect(elementMediaFiles({
      ...base,
      media_file: "Media/b.png",
      media_file_origin: "body",
      media_urls: JSON.stringify(["Media/a.jpg", "Media/b.png"]),
    })).toEqual(["Media/a.jpg", "Media/b.png"]);
    expect(elementHasText({ ...base, preview_text: "  " })).toBe(false);
    expect(elementHasText({ ...base, preview_text: "A line." })).toBe(true);
  });
});
