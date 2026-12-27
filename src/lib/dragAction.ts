// What letting go of what is dragged now would do, and how it looks meanwhile
// (SPEC_DRAG_ACTIONS.md, ДП1 to ДП4, ДП11). One value for the caption and for
// the drop: the caption never promises what the drop does not do. The page
// under the pointer names the action of its own places here; the backend
// names it over a tab bar and where no page of Mine takes elements
// (src-tauri/src/domain/drag_action.rs, whose `DragAction` this is).

import type { DragAction } from "@/types";

/** What is under the pointer on a page. */
export type DragTarget =
  /** A collection: its row in the sidebar, or its open feed or graph. */
  | { kind: "collection"; tag: string; at: "row" | "feed" }
  /** The sidebar's field, `Find or create...`. */
  | { kind: "new_collection" }
  /** The place the element was taken from (ДП2). */
  | { kind: "home" }
  /** Nothing that takes what is dragged. */
  | { kind: "nowhere" };

export const NO_DRAG_TARGET: DragTarget = { kind: "nowhere" };

export function sameDragTarget(one: DragTarget, other: DragTarget): boolean {
  if (one.kind !== "collection" || other.kind !== "collection") return one.kind === other.kind;
  return one.tag === other.tag && one.at === other.at;
}

/** What is dragged. */
export type DragCargo =
  | {
      kind: "elements";
      /** The collections that hold every one of them already. */
      connected: readonly string[];
      /** They are of another space than the page's: a drop copies them. */
      copy: boolean;
    }
  /** A picture or a selected text of the open element. */
  | { kind: "piece" };

/** What dropping `cargo` on `target` would do; `null`: nothing (ДП3). */
export function dragActionAt(target: DragTarget, cargo: DragCargo): DragAction | null {
  if (target.kind === "home") return null;
  if (cargo.kind === "piece") {
    if (target.kind === "collection") return "create_element";
    return target.kind === "new_collection" ? "new_collection" : null;
  }
  // A window of another space copies them wherever they land in it (ПК9).
  if (cargo.copy) return "copy_to_space";
  switch (target.kind) {
    case "collection":
      return cargo.connected.includes(target.tag) ? "connected" : "connect";
    case "new_collection":
      return "new_collection";
    case "nowhere":
      return "open_in_new_window";
  }
}

/** How large what is dragged stands when letting it go opens a window, of its
 *  size in the feed (ДП1): 5:4, the step of a type scale a person tells at a
 *  glance. `DRAG_GROWN_SCALE` in src-tauri/src/outside_window/geometry.rs. */
export const DRAG_GROWN_SCALE = 1.25;

/** How large it stands when something takes it: the same step down. */
export const DRAG_TAKEN_SCALE = 1 / DRAG_GROWN_SCALE;

/** An action's caption and the size of what is dragged under it (ДП1). */
export interface DragActionLook {
  label: string;
  scale: number;
  /** The drop changes nothing: a state, not a command (ДП7). */
  muted?: boolean;
}

export const DRAG_ACTION_LOOK: Record<DragAction, DragActionLook> = {
  connect: { label: "Connect", scale: DRAG_TAKEN_SCALE },
  connected: { label: "Connected", scale: DRAG_TAKEN_SCALE, muted: true },
  new_collection: { label: "New Collection", scale: DRAG_TAKEN_SCALE },
  create_element: { label: "Create Element", scale: DRAG_TAKEN_SCALE },
  open_in_new_tab: { label: "Open in New Tab", scale: DRAG_TAKEN_SCALE },
  open_in_new_tabs: { label: "Open in New Tabs", scale: DRAG_TAKEN_SCALE },
  open_in_new_window: { label: "Open in New Window", scale: DRAG_GROWN_SCALE },
  copy_to_space: { label: "Copy to Space", scale: DRAG_TAKEN_SCALE },
};

/** Every action: the caption holds the words of all, and its place is counted
 *  by the widest of them (ДП9). */
export const DRAG_ACTIONS = Object.keys(DRAG_ACTION_LOOK) as DragAction[];

/** How far from the press an element still stands at its own place (ДП2): the
 *  pull that tears a tab off its bar (`TAB_DETACH_THRESHOLD_PX`). The same
 *  number as `DRAG_HOME_RADIUS_PX` in src-tauri/src/domain/drag_action.rs. */
export const DRAG_HOME_RADIUS_PX = 24;

/** The collections that hold every one of `slugs`, by the elements known of
 *  them. An element not read yet is known to be in the collection it was taken
 *  from alone. */
export function collectionsOfAll(
  slugs: readonly string[],
  elements: readonly { slug: string; collections: readonly string[] }[],
  sourceTag?: string,
): string[] {
  const known = new Map(elements.map((element) => [element.slug, element.collections]));
  const [first, ...rest] = slugs.map((slug) => known.get(slug) ?? (sourceTag === undefined ? [] : [sourceTag]));
  return (first ?? []).filter((tag) => rest.every((collections) => collections.includes(tag)));
}
