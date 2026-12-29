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
  // The main commands, then a group for each thing a command does; what
  // takes the element out of the collection and what deletes it last, apart
  // (user's decision of 28.12.2026; SPEC_MENU_WINDOW.md, 2.3).
  it("holds every command in its group, in the order decided", () => {
    const spec = elementMenuSpec({
      hasUrl: true,
      hasText: true,
      hasMedia: true,
      spaces: [{ vaultId: "v2", name: "Work" }],
      opensElsewhere: true,
      disconnectFrom: "Web",
      tableCommands: [{ id: "row-above", label: "Add Row Above", destructive: false, separatorBefore: false }],
      picker: PICKER,
    });
    expect(spec.role).toBe("action");
    expect(rows(spec)).toEqual([
      "connect", "source",
      "separator", "table",
      "separator", "open-tab", "open-window",
      "separator", "copy-markdown", "copy-media", "copy-link",
      "separator", "reveal", "copy-path", "copy-to-space", "rename",
      "separator", "disconnect",
      "separator", "delete",
    ]);
  });

  // A press by habit must not meet another command: Disconnect is there only
  // in a collection's feed, and moves Delete alone, which asks first.
  it("keeps every command above Disconnect in its place in a collection and out of it", () => {
    for (const hasUrl of [true, false]) {
      const input = { hasUrl, hasText: true, hasMedia: true, opensElsewhere: true, tableCommands: [], picker: PICKER };
      const everything = rows(elementMenuSpec({ ...input, disconnectFrom: null }));
      const collection = rows(elementMenuSpec({ ...input, disconnectFrom: "Web" }));
      expect(collection.slice(0, collection.indexOf("disconnect"))).toEqual(everything.slice(0, everything.indexOf("delete")));
      expect(collection.slice(collection.indexOf("disconnect"))).toEqual(["disconnect", "separator", "delete"]);
    }
  });

  it("has no Source and no Copy Link without a link, no Disconnect off a collection, Table only with a table", () => {
    const spec = elementMenuSpec({ hasUrl: false, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(spec)).toEqual(["connect", "separator", "reveal", "copy-path", "rename", "separator", "delete"]);
    const withTable = elementMenuSpec({
      hasUrl: false,
      disconnectFrom: null,
      tableCommands: [
        { id: "row-above", label: "Add Row Above", destructive: false, separatorBefore: false },
        { id: "delete-table", label: "Delete Table", destructive: true, separatorBefore: true },
      ],
      picker: PICKER,
    });
    expect(rows(withTable).slice(0, 3)).toEqual(["connect", "separator", ELEMENT_MENU_TABLE_ID]);
    const table = entry(withTable, ELEMENT_MENU_TABLE_ID);
    expect(table).toMatchObject({ kind: "submenu", label: "Table", content: { role: "action" } });
    // A command's own id inside the table's, its separator before it.
    expect(table?.kind === "submenu" && table.content.entries).toEqual([
      { kind: "item", id: "table:row-above", label: "Add Row Above", icon: null, variant: "default", truncate: false, disabled: false, stays_open: false, detail: null },
      { kind: "separator" },
      { kind: "item", id: "table:delete-table", label: "Delete Table", icon: "trash", variant: "destructive", truncate: false, disabled: false, stays_open: false, detail: null },
    ]);
  });

  it("names the collection Disconnect leaves, and marks what detaches and what deletes", () => {
    const spec = elementMenuSpec({ hasUrl: true, disconnectFrom: "Web", tableCommands: [], picker: PICKER });
    expect(entry(spec, "disconnect")).toMatchObject({ label: "Disconnect from “Web”", icon: "unlink", variant: "detach", truncate: true, disabled: false, stays_open: false, detail: null });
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

  // The more of the element a copy carries, the higher it stands, and each
  // command is there only when there is something to copy (user's decisions
  // of 02.12.2026 and 28.12.2026).
  it("copies the text, the media and the link, in this order, each only when it is there", () => {
    const copies = (input: { hasUrl: boolean; hasText: boolean; hasMedia: boolean }) =>
      rows(elementMenuSpec({ ...input, disconnectFrom: null, tableCommands: [], picker: PICKER })).filter((id) => id.startsWith("copy-") && id !== "copy-path");
    expect(copies({ hasUrl: true, hasText: true, hasMedia: true })).toEqual(["copy-markdown", "copy-media", "copy-link"]);
    expect(copies({ hasUrl: false, hasText: true, hasMedia: false })).toEqual(["copy-markdown"]);
    expect(copies({ hasUrl: true, hasText: false, hasMedia: false })).toEqual(["copy-link"]);
    const article = elementMenuSpec({ hasUrl: true, hasText: true, hasMedia: true, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(entry(article, "copy-markdown")).toMatchObject({ label: "Copy as Markdown", stays_open: false });
    expect(entry(article, "copy-media")).toMatchObject({ label: "Copy Media", stays_open: true });
    // The copy's word stands under Copy Media.
    const waiting = elementMenuSpec({ hasUrl: false, hasMedia: true, copyNote: { text: "Downloading 2 files from iCloud", tone: "waiting" }, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(waiting).slice(rows(waiting).indexOf("copy-media"), rows(waiting).indexOf("copy-media") + 3)).toEqual(["copy-media", "note", "separator"]);
  });

  // Copy to Space makes files in another space's folder and touches no
  // clipboard: it stands with the file's commands (user's decision of
  // 29.12.2026). With no other space, no item.
  it("offers Copy to Space among the file's commands, only with another space", () => {
    const spaces = [{ vaultId: "v2", name: "Work" }, { vaultId: "v3", name: "Archive" }];
    const spec = elementMenuSpec({ hasUrl: false, hasText: true, hasMedia: true, spaces, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(spec)).toEqual([
      "connect", "separator", "copy-markdown", "copy-media",
      "separator", "reveal", "copy-path", "copy-to-space", "rename", "separator", "delete",
    ]);
    const submenu = entry(spec, "copy-to-space");
    expect(submenu).toMatchObject({ kind: "submenu", label: "Copy to Space", icon: "folder_input" });
    expect(submenu?.kind === "submenu" ? rows(submenu.content) : []).toEqual(["copy-to:v2", "copy-to:v3"]);
    expect(rows(elementMenuSpec({ hasUrl: false, spaces: [], disconnectFrom: null, tableCommands: [], picker: PICKER })))
      .not.toContain("copy-to-space");
  });

  it("opens the element in a new tab or window only in a tab's page, under the main commands", () => {
    const spec = elementMenuSpec({ hasUrl: false, opensElsewhere: true, disconnectFrom: null, tableCommands: [], picker: PICKER });
    expect(rows(spec).slice(0, 5)).toEqual(["connect", "separator", "open-tab", "open-window", "separator"]);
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
