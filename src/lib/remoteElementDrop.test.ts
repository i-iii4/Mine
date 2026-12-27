import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ELEMENT_DRAG_LOST_EVENT, ELEMENT_DRAG_PLACE_EVENT, ELEMENT_DRAG_VIEW_EVENT } from "@/hooks/useElementDragAcrossWindows";
import { ELEMENT_DRAG_DROP_EVENT, ELEMENT_DRAG_OVER_EVENT, ELEMENT_TABS_CONFIRM_EVENT, dropTargetAt } from "./remoteElementDrop";

/** The sidebar's rows as the point finds them, the topmost first. */
function under(...rows: (string | null)[]) {
  const elements = rows.map((key) => {
    const node = document.createElement("div");
    if (key !== null) {
      node.setAttribute("data-sidebar-row", "");
      node.dataset.sidebarRowKey = key;
    }
    const child = document.createElement("span");
    node.append(child);
    document.body.append(node);
    return child;
  });
  document.elementsFromPoint = () => elements;
}

describe("elements dragged in another window over this page (SPEC_OUTSIDE_WINDOW.md, ПК4)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const at = (x: number, y: number, feed = true) => dropTargetAt(x, y, { feed });

  it("finds the collection's row under the point, the topmost one", () => {
    under("tag:Reading", "tag:Later");
    expect(at(10, 20)).toEqual({ kind: "collection", tag: "Reading", at: "row" });
  });

  it("finds nothing over Everything, the create row or anything not a row", () => {
    for (const key of ["all", "create-channel", null]) {
      under(key);
      expect(at(10, 20)).toEqual({ kind: "nowhere" });
    }
  });

  it("finds the open collection's feed under the point by the drop target's box, only for what it takes (decision of 16.11.2026)", () => {
    under();
    expect(at(500, 300)).toEqual({ kind: "nowhere" });
    const target = document.createElement("div");
    target.dataset.openCollectionDrop = "Reading";
    target.getBoundingClientRect = () => ({ left: 350, top: 0, right: 1200, bottom: 800, width: 850, height: 800, x: 350, y: 0, toJSON: () => null });
    document.body.append(target);
    expect(at(500, 300)).toEqual({ kind: "collection", tag: "Reading", at: "feed" });
    expect(at(500, 300, false)).toEqual({ kind: "nowhere" });
    // Over the sidebar, beside the feed: no feed there.
    expect(at(200, 300)).toEqual({ kind: "nowhere" });
  });

  it("finds the sidebar's filter under the point, where elements found an untitled collection (decision of 16.11.2026)", () => {
    const surface = document.createElement("div");
    surface.setAttribute("data-sidebar-search-drop", "");
    const field = document.createElement("input");
    surface.append(field);
    document.body.append(surface);
    document.elementsFromPoint = () => [field];
    expect(at(10, 20)).toEqual({ kind: "new_collection" });
  });

  it("hears the backend's events by their names", () => {
    const backend = readFileSync("src-tauri/src/tabs/drag.rs", "utf8");
    for (const name of [
      ELEMENT_DRAG_OVER_EVENT, ELEMENT_DRAG_DROP_EVENT, ELEMENT_TABS_CONFIRM_EVENT, ELEMENT_DRAG_PLACE_EVENT, ELEMENT_DRAG_LOST_EVENT,
      ELEMENT_DRAG_VIEW_EVENT,
    ]) {
      expect(backend).toContain(`"${name}"`);
    }
  });
});
