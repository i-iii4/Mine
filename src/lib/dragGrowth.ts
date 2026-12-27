// A dropped element grows into its new window (SPEC_DRAG_ACTIONS.md, ДП17 to
// ДП21). The picture grows on the outside window's page
// (src/outsideWindow/DragGrowthPicture.tsx); the window itself comes through
// over it once it has drawn the element.
//
// Everything here is a Web Animations track of `transform` and `opacity` whose
// frames are counted beforehand: the app's main thread makes the window while
// the picture grows, and only what the system plays on its own goes on then.

import type { DragPose } from "./dragPose";
import {
  ELEMENT_PEEK_CONTENT_FADE_MS,
  ELEMENT_PEEK_SPRING_MS,
  ELEMENT_PEEK_SPRING_RESPONSE_S,
  carriedPeekImage,
  carriedPeekRect,
  clampUnit,
  intersectPeekRect,
  peekBoxTransform,
  peekFrameTransforms,
  peekMediaTransforms,
  peekRideOpacity,
  type PeekFrameCut,
  type PeekFramePiece,
  type PeekMediaPlace,
  type PeekRect,
  type PeekSource,
} from "./elementPeek";
import { drawnPeekPicture, rectOf } from "./elementPeekSource";
import { detailMediaFrameWidth, sameMediaProportion, type DetailMediaSize } from "./detailLayout";
import { roleEasing, roleMs, type MotionLevel } from "./motion";
import { SPRING_SAMPLES, SPRING_SETTLE, springPath, type SpringPath } from "./spring";
import type { ScreenPoint, ScreenRect } from "@/types";

/** The corner and the shadow of a macOS window, the active one (measured on
 *  27.3, SPEC_DRAG_ACTIONS.md, ДП18). The outside window's frame leaves the
 *  shadow its room (`WINDOW_SHADOW_FIELD_PX` in
 *  src-tauri/src/outside_window/geometry.rs). */
export const WINDOW_RADIUS_PX = 16;
export const WINDOW_SHADOW = "0 18px 40px rgb(0 0 0 / 0.7)";

/** The tab bar and the page's top row, their lines included. */
const TAB_BAR_PX = 40;
const WINDOW_ROWS_PX = TAB_BAR_PX + 40;
/** The open element's field round its content in a window this narrow. */
const PAGE_FIELD_PX = 16;

/** A change of an edge's place nobody sees, px. */
const STILL_PX = 0.1;

/** An element as it is let go: where its corner stands on the page, its size,
 *  and how fast each of them changes, per second. */
export interface GrowthStart {
  corner: ScreenPoint;
  scale: number;
  speed: DragPose;
}

type Box = ScreenRect;

const relative = (box: PeekRect, to: Box): PeekRect => ({ ...box, x: box.x - to.x, y: box.y - to.y });

/** Where the open element's first medium stands in a window of `to`'s size,
 *  no wider than `own` (`detailMediaFrameWidth`). */
export function windowMediaPlace(to: Pick<Box, "width" | "height">, own: DetailMediaSize): PeekRect {
  const width = Math.min(to.width - 2 * PAGE_FIELD_PX, detailMediaFrameWidth(own, to.height - TAB_BAR_PX));
  return { x: PAGE_FIELD_PX, y: WINDOW_ROWS_PX + PAGE_FIELD_PX, width, height: (width * own.height) / own.width };
}

/** The way of a box on the page: each of its edges on a spring of its own,
 *  from where it is seen, at the speed the element's pose gives it. */
function boxWay(start: GrowthStart, to: Box) {
  const edge = (axis: "x" | "y", from: number, end: number): SpringPath => springPath(
    from,
    end,
    start.speed[axis] + (start.speed.scale * (from + to[axis] - start.corner[axis])) / start.scale,
    STILL_PX,
    ELEMENT_PEEK_SPRING_RESPONSE_S,
  );
  return (from: PeekRect, end: PeekRect) => {
    const [left, top, right, bottom] = [
      edge("x", from.x, end.x),
      edge("y", from.y, end.y),
      edge("x", from.x + from.width, end.x + end.width),
      edge("y", from.y + from.height, end.y + end.height),
    ];
    return {
      durationMs: Math.max(left.durationMs, top.durationMs, right.durationMs, bottom.durationMs),
      at: (ms: number): PeekRect => {
        const [x, y] = [left.at(ms), top.at(ms)];
        return { x, y, width: right.at(ms) - x, height: bottom.at(ms) - y };
      },
    };
  };
}

/** One node on its way: how it is drawn `ms` in. */
interface Track {
  node: HTMLElement;
  at: (ms: number) => { transform?: string; opacity?: string };
}

/** A part of the element in a clip of its own, laid out in `host` as `laid`. */
function carried(host: HTMLElement, content: Element, laid: { width: number; height: number; x?: number; y?: number }): { clip: HTMLElement; inner: HTMLElement } {
  const clip = document.createElement("div");
  clip.className = "absolute origin-top-left overflow-hidden transition-none";
  Object.assign(clip.style, { left: `${laid.x ?? 0}px`, top: `${laid.y ?? 0}px`, width: `${laid.width}px`, height: `${laid.height}px` });
  const inner = document.createElement("div");
  inner.className = "absolute inset-0 origin-top-left transition-none";
  if (content instanceof HTMLImageElement || content instanceof HTMLCanvasElement) {
    content.setAttribute("class", "block size-full max-w-none object-fill");
  }
  inner.append(content);
  clip.append(inner);
  host.append(clip);
  return { clip, inner };
}

/** The picture of the element that flies to the window's first medium, a
 *  gallery's first; several drawn as one have no place there. */
function flyingPicture(source: PeekSource): (PeekMediaPlace & { node: Element; own: DetailMediaSize }) | null {
  const tile = source.gallery?.tiles[0];
  if (tile) return { clip: tile.clip, image: tile.image, node: tile.picture, own: { width: tile.naturalWidth, height: tile.naturalHeight } };
  const { media } = source;
  if (!media || media.composite) return null;
  const { naturalWidth: width, naturalHeight: height } = media;
  return { clip: media.clip, image: media.image, node: drawnPeekPicture(media.drawable, width, height), own: { width, height } };
}

/** The nodes of the growing picture, laid out as the window's frame. */
export interface GrowthNodes {
  /** The picture whole. */
  layer: HTMLElement;
  /** The element's own shadow, laid out as the element at 100 %. */
  shadow: HTMLElement;
  /** The window's empty rows over and under its page. */
  top: HTMLElement;
  bottom: HTMLElement;
  /** Hold what rides on the frame and fades, and over it the picture that
   *  flies. */
  riders: HTMLElement;
  picture: HTMLElement;
  /** What is held at the pointer, under this picture; its front element. */
  held: HTMLElement;
  front: HTMLElement;
  /** The number of a stack's elements. */
  count: HTMLElement | null;
}

/** Plays `node` from `from` to where its style has it, by the role Поверхность. */
function fade(node: HTMLElement, from: number, to: number, ms: number): Animation | null {
  node.style.opacity = String(to);
  if (ms === 0 || typeof node.animate !== "function") return null;
  return node.animate([{ opacity: String(from) }, { opacity: String(to) }], { duration: ms, easing: roleEasing("surface") });
}

const over = (animations: readonly (Animation | null)[]): Promise<unknown> => (
  Promise.all(animations.map((one) => one?.finished))
);

/**
 * The picture of the window, grown out of the element `source` as it stood at
 * `start` to the window's frame `to`, both on the page. `grown` settles once
 * it stands; a picture taken off the page before that settles nothing.
 */
export class DragGrowth {
  readonly grown: Promise<unknown>;

  constructor(
    private readonly nodes: GrowthNodes,
    source: PeekSource,
    start: GrowthStart,
    to: Box,
    cut: PeekFrameCut,
    /** The first medium's own size, when the element knows it. */
    own: DetailMediaSize | null,
    level: MotionLevel,
  ) {
    const laid = { width: to.width, height: to.height };
    const from = relative(source.rect, to);
    const way = boxWay(start, to);
    const frame = way(from, { x: 0, y: 0, ...laid });
    const share = springPath(0, 1, 0, SPRING_SETTLE, ELEMENT_PEEK_SPRING_RESPONSE_S);
    const tracks: Track[] = [];
    const lasts = [ELEMENT_PEEK_SPRING_MS, frame.durationMs];

    // The frame's pieces and the weights of the element's look and the window's.
    for (const node of nodes.layer.querySelectorAll<HTMLElement>("[data-peek-piece], [data-peek-weight]")) {
      const { peekPiece, peekWeight } = node.dataset;
      tracks.push({
        node,
        at: (ms) => ({
          ...(peekPiece === undefined ? null : { transform: peekFrameTransforms(laid, frame.at(ms), cut)[peekPiece as PeekFramePiece] }),
          ...(peekWeight === undefined ? null : { opacity: String(clampUnit(peekWeight === "element" ? 1 - share.at(ms) : share.at(ms))) }),
        }),
      });
    }
    const unscaled = { x: 0, y: 0, width: from.width / start.scale, height: from.height / start.scale };
    Object.assign(nodes.shadow.style, { width: `${unscaled.width}px`, height: `${unscaled.height}px` });
    tracks.push({ node: nodes.shadow, at: (ms) => ({ transform: peekBoxTransform(unscaled, frame.at(ms)), opacity: String(1 - clampUnit(share.at(ms))) }) });
    // The rows keep to the frame's top and bottom, no taller together than it.
    const [topHeight, bottomHeight] = [nodes.top.offsetHeight, nodes.bottom.offsetHeight];
    for (const [node, height, atBottom] of [[nodes.top, topHeight, false], [nodes.bottom, bottomHeight, true]] as const) {
      const place = { x: 0, y: atBottom ? laid.height - height : 0, width: laid.width, height };
      tracks.push({
        node,
        at: (ms) => {
          const shown = frame.at(ms);
          const tall = height * Math.min(1, shown.height / (topHeight + bottomHeight));
          return {
            transform: peekBoxTransform(place, { ...shown, y: atBottom ? shown.y + shown.height - tall : shown.y, height: tall }),
            opacity: String(clampUnit(share.at(ms))),
          };
        },
      });
    }

    // What has no place in the window rides on the frame and fades.
    const ride = (host: HTMLElement, content: Element, box: PeekRect, scale: number, at: (shown: PeekRect) => PeekMediaPlace) => {
      const size = { width: box.width / scale, height: box.height / scale };
      const { clip, inner } = carried(host, content, size);
      const place = (ms: number) => {
        const { clip: seen, image } = at(frame.at(ms));
        return peekMediaTransforms({ x: 0, y: 0, ...size }, seen, image);
      };
      tracks.push(
        { node: clip, at: (ms) => ({ transform: place(ms).clip, opacity: String(peekRideOpacity("in", ms, 1)) }) },
        { node: inner, at: (ms) => ({ transform: place(ms).image }) },
      );
    };
    const picture = flyingPicture(source);
    nodes.riders.replaceChildren();
    nodes.picture.replaceChildren();
    if (level === "full") {
      const { gallery, media, text } = source;
      if (gallery) {
        const seams = document.createElement("div");
        seams.style.cssText = `width: 100%; height: 100%; background: ${gallery.seams}`;
        const box = relative(gallery.clip, to);
        ride(nodes.riders, seams, box, 1, (shown) => {
          const whole = carriedPeekRect(from, shown, box);
          return { clip: whole, image: whole };
        });
      }
      const pictures = [
        ...(gallery?.tiles.slice(1).map((tile) => ({ ...tile, node: tile.picture })) ?? []),
        ...(media?.composite ? [{ ...media, node: drawnPeekPicture(media.drawable, media.naturalWidth, media.naturalHeight) }] : []),
      ];
      for (const one of pictures) {
        const place = { clip: relative(one.clip, to), image: relative(one.image, to) };
        ride(nodes.riders, one.node, place.clip, 1, (shown) => {
          const whole = carriedPeekRect(from, shown, place.clip);
          return { clip: intersectPeekRect(whole, shown), image: carriedPeekImage(place, whole) };
        });
      }
      if (text) {
        const box = relative(text.rect, to);
        // Read as it is drawn at the pointer, laid out at its own size.
        text.node.style.width = `${box.width / start.scale}px`;
        ride(nodes.riders, text.node, box, start.scale, (shown) => {
          const { x, y } = carriedPeekRect(from, shown, box);
          const whole = { ...box, x, y };
          return { clip: intersectPeekRect(whole, shown), image: whole };
        });
      }
      if (nodes.count) {
        const box = relative(rectOf(nodes.count), to);
        const copy = nodes.count.cloneNode(true) as HTMLElement;
        Object.assign(copy.style, { inset: "0", visibility: "visible" });
        ride(nodes.picture, copy, box, start.scale, (shown) => {
          const whole = { ...box, x: shown.x + shown.width - (from.x + from.width - box.x), y: shown.y + (box.y - from.y) };
          return { clip: whole, image: whole };
        });
        nodes.count.style.visibility = "hidden";
      }
    }
    if (picture) {
      const place = windowMediaPlace(to, own && sameMediaProportion(own, picture.own) ? own : picture.own);
      const { clip, inner } = carried(nodes.picture, picture.node, place);
      nodes.picture.prepend(clip);
      const [clipWay, imageWay] = [way(relative(picture.clip, to), place), way(relative(picture.image, to), place)];
      lasts.push(clipWay.durationMs, imageWay.durationMs);
      const at = (ms: number) => peekMediaTransforms(place, intersectPeekRect(clipWay.at(ms), frame.at(ms)), imageWay.at(ms));
      tracks.push({ node: clip, at: (ms) => ({ transform: at(ms).clip }) }, { node: inner, at: (ms) => ({ transform: at(ms).image }) });
    }

    const durationMs = Math.max(...lasts);
    const animations: (Animation | null)[] = [];
    for (const { node, at } of tracks) {
      Object.assign(node.style, at(durationMs));
      if (level !== "full" || typeof node.animate !== "function") continue;
      const frames = Array.from({ length: SPRING_SAMPLES + 1 }, (_, index) => at((index / SPRING_SAMPLES) * durationMs));
      animations.push(node.animate(frames, { duration: durationMs }));
    }
    if (level === "full") {
      nodes.front.style.visibility = "hidden";
      nodes.held.style.opacity = "0";
      if (typeof nodes.held.animate === "function") {
        animations.push(nodes.held.animate([{ opacity: "1" }, { opacity: "0" }], { duration: ELEMENT_PEEK_CONTENT_FADE_MS }));
      }
    } else {
      const ms = roleMs("surface", "enter");
      animations.push(fade(nodes.layer, 0, 1, ms), fade(nodes.held, 1, 0, ms));
    }
    this.grown = over(animations);
  }

  /** The window comes through over it: its drawn shadow gives way to the
   *  window's own. */
  reveal(): void {
    const shadow = this.nodes.layer.querySelector<HTMLElement>("[data-peek-piece='shadow']");
    if (shadow) fade(shadow, 1, 0, roleMs("surface", "enter"));
  }

  /** No window came: it fades where it is. */
  fade(): Promise<unknown> {
    return over([fade(this.nodes.layer, 1, 0, roleMs("surface", "exit"))]);
  }
}
