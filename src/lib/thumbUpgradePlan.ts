// Pure routing for the Phase 2 thumbnail upgrade pipeline.
//
// One upgrade request (from the startup backlog enumeration or a live
// `thumb:upgrade-requested` event) can carry an element-level media asset —
// an image or a video — and/or a set of per-tile derived previews for a
// gallery element. An empty `mediaPath` means only tile posters are missing.
//
// Splitting this expansion out of the hook keeps the routing — which media
// goes to the worker vs. the main-thread decode queue, and the dedup keys
// each target is tracked under — testable without a DOM or Tauri mock.
// See SPEC_THUMBNAILS.md#enqueue-logic.

import type { TilePosterUpgrade } from "@/lib/commands";

export interface ThumbUpgradeInput {
  slug: string;
  /** Empty when only tile posters are missing (element thumb already a JPEG). */
  mediaPath: string;
  kind: "image" | "video";
  /** Gallery tile previews; absent for non-gallery elements. */
  tilePosters?: TilePosterUpgrade[];
  /** The state of `mediaPath` when asked (Е2.20); absent from an older backend. */
  revision?: string;
}

export type ThumbUpgradeAction =
  | { kind: "image"; key: string; slug: string; mediaPath: string; revision?: string }
  | { kind: "video"; key: string; slug: string; mediaPath: string; revision?: string }
  | { kind: "tile-image"; key: string; slug: string; tile: TilePosterUpgrade }
  | { kind: "tile-video"; key: string; slug: string; tile: TilePosterUpgrade };

/** Dedup key for an element's own thumb (image or video decode to the same
 *  destination — an element has a single kind, so these never collide). */
export function elementThumbKey(slug: string): string {
  return `thumb:${slug}`;
}

/** Dedup key for one gallery tile preview. */
export function tilePosterKey(posterName: string): string {
  return `tile:${posterName}`;
}

/** Expand one upgrade request into its concrete decode actions. Callers
 *  dedup by each action's `key` and route by its `kind`. */
export function planThumbUpgrade(input: ThumbUpgradeInput): ThumbUpgradeAction[] {
  const actions: ThumbUpgradeAction[] = [];

  if (input.mediaPath) {
    const key = elementThumbKey(input.slug);
    const { slug, mediaPath, revision } = input;
    actions.push(
      input.kind === "video"
        ? { kind: "video", key, slug, mediaPath, revision }
        : { kind: "image", key, slug, mediaPath, revision },
    );
  }

  for (const tile of input.tilePosters ?? []) {
    actions.push({
      kind: tile.kind === "image" ? "tile-image" : "tile-video",
      key: tilePosterKey(tile.posterName),
      slug: input.slug,
      tile,
    });
  }

  return actions;
}

/** What one decode reads and where it writes: its destination, the media
 *  and the media's state when asked. A decode asked once in a session is
 *  not asked again for the same signature, whatever the backend answers
 *  after it: a pass that could not settle the element, then announcing
 *  `derived-preview-pending`, then the same decode written again, was an
 *  endless loop (26.11.2026: about 300 passes a minute over 35 elements).
 *  New media, or the same media changed, has a new signature. */
export function decodeSignature(action: ThumbUpgradeAction): string {
  switch (action.kind) {
    case "image":
    case "video":
      return `${action.key}\u0000${action.mediaPath}\u0000${action.revision ?? ""}`;
    case "tile-image":
    case "tile-video":
      return `${action.key}\u0000${action.tile.mediaPath}`;
  }
}
