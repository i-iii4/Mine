import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DRAG_ACTION_LOOK,
  DRAG_GROWN_SCALE,
  DRAG_HOME_RADIUS_PX,
  collectionsOfAll,
  dragActionAt,
  sameDragTarget,
  type DragCargo,
  type DragTarget,
} from "./dragAction";
import type { DragAction } from "@/types";

const ELEMENTS: DragCargo = { kind: "elements", connected: ["Reading"], copy: false };
const FOREIGN: DragCargo = { kind: "elements", connected: [], copy: true };
const PIECE: DragCargo = { kind: "piece" };
const row = (tag: string): DragTarget => ({ kind: "collection", tag, at: "row" });
const feed = (tag: string): DragTarget => ({ kind: "collection", tag, at: "feed" });
const FIELD: DragTarget = { kind: "new_collection" };
const HOME: DragTarget = { kind: "home" };
const NOWHERE: DragTarget = { kind: "nowhere" };

describe("what a drop would do (SPEC_DRAG_ACTIONS.md, ДП3)", () => {
  it.each<[string, DragTarget, DragCargo, DragAction | null, string | null, number]>([
    ["an element over a collection's row", row("Later"), ELEMENTS, "connect", "Connect", 0.8],
    ["an element over an open collection", feed("Later"), ELEMENTS, "connect", "Connect", 0.8],
    ["an element over a row that has it", row("Reading"), ELEMENTS, "connected", "Connected", 0.8],
    ["an element over an open collection that has it", feed("Reading"), ELEMENTS, "connected", "Connected", 0.8],
    ["an element over the sidebar's field", FIELD, ELEMENTS, "new_collection", "New Collection", 0.8],
    ["an element over a row of another space", row("Later"), FOREIGN, "copy_to_space", "Copy to Space", 0.8],
    ["an element over that space's field", FIELD, FOREIGN, "copy_to_space", "Copy to Space", 0.8],
    ["an element over nothing of that space", NOWHERE, FOREIGN, "copy_to_space", "Copy to Space", 0.8],
    ["an element over nothing that takes it", NOWHERE, ELEMENTS, "open_in_new_window", "Open in New Window", 1.25],
    ["an element at its own place", HOME, ELEMENTS, null, null, 1],
    ["a picture or a text over a row", row("Reading"), PIECE, "create_element", "Create Element", 0.8],
    ["a picture or a text over the field", FIELD, PIECE, "new_collection", "New Collection", 0.8],
    ["a picture or a text over nothing", NOWHERE, PIECE, null, null, 1],
    ["a picture or a text by its press", HOME, PIECE, null, null, 1],
  ])("%s", (_what, target, cargo, action, caption, scale) => {
    expect(dragActionAt(target, cargo)).toBe(action);
    const look = action === null ? null : DRAG_ACTION_LOOK[action];
    expect(look?.label ?? null).toBe(caption);
    expect(look?.scale ?? 1).toBe(scale);
  });

  it("names the bar's drops, which the backend says, as the element's own menu does", () => {
    expect(DRAG_ACTION_LOOK.open_in_new_tab).toEqual({ label: "Open in New Tab", scale: 0.8 });
    expect(DRAG_ACTION_LOOK.open_in_new_tabs).toEqual({ label: "Open in New Tabs", scale: 0.8 });
  });

  it("mutes the one caption that is a state, not a command (ДП7)", () => {
    const muted = Object.entries(DRAG_ACTION_LOOK).filter(([, look]) => look.muted).map(([action]) => action);
    expect(muted).toEqual(["connected"]);
  });

  it("shares the backend's numbers (ДП1, ДП2)", () => {
    const geometry = readFileSync("src-tauri/src/outside_window/geometry.rs", "utf8");
    expect(/DRAG_GROWN_SCALE: f64 = ([\d.]+);/.exec(geometry)?.[1]).toBe(String(DRAG_GROWN_SCALE));
    const domain = readFileSync("src-tauri/src/domain/drag_action.rs", "utf8");
    expect(Number(/DRAG_HOME_RADIUS_PX: f64 = ([\d.]+);/.exec(domain)?.[1])).toBe(DRAG_HOME_RADIUS_PX);
  });
});

describe("the collections that hold every dragged element", () => {
  const elements = [
    { slug: "a", collections: ["Reading", "Later"] },
    { slug: "b", collections: ["Later"] },
  ];

  it("is one element's, and what a group has in common", () => {
    expect(collectionsOfAll(["a"], elements)).toEqual(["Reading", "Later"]);
    expect(collectionsOfAll(["a", "b"], elements)).toEqual(["Later"]);
  });

  it("knows of an element not read yet only the row it was taken from", () => {
    expect(collectionsOfAll(["a", "unread"], elements)).toEqual([]);
    expect(collectionsOfAll(["unread"], elements, "Reading")).toEqual(["Reading"]);
    expect(collectionsOfAll([], elements)).toEqual([]);
  });
});

it("tells one target from another", () => {
  expect(sameDragTarget(row("a"), row("a"))).toBe(true);
  expect(sameDragTarget(row("a"), feed("a"))).toBe(false);
  expect(sameDragTarget(row("a"), row("b"))).toBe(false);
  expect(sameDragTarget(NOWHERE, NOWHERE)).toBe(true);
  expect(sameDragTarget(NOWHERE, row("a"))).toBe(false);
});
