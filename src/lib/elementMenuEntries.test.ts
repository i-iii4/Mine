import { describe, expect, it, vi } from "vitest";
import {
  ELEMENT_MENU_CONNECT_ID,
  ELEMENT_MENU_PICKER_ID,
  ELEMENT_MENU_TABLE_ID,
  elementConnectSpec,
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
    const context = {
      element: { slug: "element" },
      url: null,
      filePath: "/space/element.md",
      currentTag: "Web",
      onToggleTag,
      onRequestRename,
      onRequestDelete,
    };
    runElementMenuItem("disconnect", context);
    runElementMenuItem("rename", context);
    runElementMenuItem("delete", context);
    expect(onToggleTag).toHaveBeenCalledWith("element", "Web", true);
    expect(onRequestRename).toHaveBeenCalledWith({ slug: "element" });
    expect(onRequestDelete).toHaveBeenCalledWith("element");
  });
});
