import { describe, expect, it } from "vitest";
import { collectionRowMenuItemId, collectionRowSpec } from "./collectionRowMenu";
import { menuActionCloses, menuSpecSize } from "./menuSpec";

describe("the menu of a collection's row in the sidebar", () => {
  it("offers Reveal in Finder and Rename, and Delete apart", () => {
    const spec = collectionRowSpec({ pageFound: true });
    expect(spec.role).toBe("action");
    expect(spec.entries).toMatchObject([
      { kind: "item", id: "reveal", label: "Reveal in Finder", icon: "folder_open", variant: "default", disabled: false },
      { kind: "item", id: "rename", label: "Rename", icon: "pencil", variant: "default", disabled: false },
      { kind: "separator" },
      { kind: "item", id: "delete", label: "Delete", icon: "trash", variant: "destructive", disabled: false },
    ]);
    expect(menuSpecSize(spec).size).toEqual({ width: 167, height: 10 + 3 * 32 + 9 });
    expect(spec.entries.every((entry) => entry.kind !== "item" || menuActionCloses(spec, { kind: "run", id: entry.id }))).toBe(true);
  });

  it("does not offer Reveal in Finder until the collection's page is found, and keeps its size meanwhile", () => {
    const waiting = collectionRowSpec({ pageFound: false });
    expect(waiting.entries.flatMap((entry) => (entry.kind === "item" && entry.disabled ? [entry.id] : []))).toEqual(["reveal"]);
    expect(menuSpecSize(waiting)).toEqual(menuSpecSize(collectionRowSpec({ pageFound: true })));
  });

  it("tells its items by their ids", () => {
    expect(collectionRowMenuItemId({ kind: "run", id: "reveal" })).toBe("reveal");
    expect(collectionRowMenuItemId({ kind: "run", id: "merge" })).toBeNull();
    expect(collectionRowMenuItemId({ kind: "choose", id: "rename", value: "rename" })).toBeNull();
  });

  it("opens the collection in a new tab or window first, in a tab's page", () => {
    const ids = collectionRowSpec({ pageFound: true, opensElsewhere: true }).entries.map((entry) => ("id" in entry ? entry.id : entry.kind));
    expect(ids).toEqual(["open-tab", "open-window", "separator", "reveal", "rename", "separator", "delete"]);
    expect(collectionRowSpec({ pageFound: true }).entries.map((entry) => ("id" in entry ? entry.id : entry.kind))).toEqual(["reveal", "rename", "separator", "delete"]);
  });
});
