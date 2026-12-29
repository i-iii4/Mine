// Where what is dragged goes once it is let go, and how it fades there
// (SPEC_DRAG_ACTIONS.md, ДП22 to ДП24): one count for the page that draws it
// itself and for the outside window's page. dragPose.ts plays it, on the
// spring a dropped element grows into its window by: what is let go goes where
// it will be now, and the hand it answered is off it.

import { ELEMENT_PEEK_SPRING_RESPONSE_S } from "./elementPeek";
import { motionLevel, roleEasing, roleMs } from "./motion";
import { springShareMs } from "./spring";
import type { ScreenPoint, ScreenRect } from "@/types";

export const DRAG_LANDING_RESPONSE_S = ELEMENT_PEEK_SPRING_RESPONSE_S;

/** The share of its way it has gone when it begins to fade: it is in its
 *  target by then, and does not stand there waiting. */
const FADES_AT_SHARE = 0.9;

/** Whether it goes into its place `into`; else it fades where it is. */
export function dragLandingMoves(into: ScreenRect | null): into is ScreenRect {
  return into !== null && motionLevel() === "full";
}

/** Its fade from the release: what goes into its target goes like a tooltip,
 *  what stays like a surface. */
function dragLandingFade(into: ScreenRect | null): { delay: number; duration: number; easing: string } {
  const role = dragLandingMoves(into) ? "response" : "surface";
  return {
    delay: role === "response" ? springShareMs(FADES_AT_SHARE, DRAG_LANDING_RESPONSE_S) : 0,
    duration: roleMs(role, "exit"),
    easing: roleEasing(role),
  };
}

/** How long after the release it is gone, ms: its target is bright till then. */
export function dragLandingMs(into: ScreenRect | null): number {
  const { delay, duration } = dragLandingFade(into);
  return delay + duration;
}

/** `node` fades out of sight. */
export function fadeLanding(node: HTMLElement, into: ScreenRect | null): Animation | null {
  const { delay, duration, easing } = dragLandingFade(into);
  node.style.opacity = "0";
  if (duration === 0 || typeof node.animate !== "function") return null;
  return node.animate([{ opacity: "1" }, { opacity: "0" }], { delay, duration, easing, fill: "backwards" });
}

/** `at` kept `margin` within the way from `from` as long as `length`; with no
 *  room, in its middle. */
function within(at: number, from: number, length: number, margin: number): number {
  if (length < 2 * margin) return from + length / 2;
  return Math.min(Math.max(at, from + margin), from + length - margin);
}

/** Where `box` ends in `into`: no taller, in the middle of its height, its own
 *  middle at the pointer `x`, within the target and the page `pageWidth` wide.
 *  Its corner, and its size as a share of what it was. */
export function dragLandingPlace(box: ScreenRect, x: number, into: ScreenRect, pageWidth: number): ScreenPoint & { share: number } {
  const share = Math.min(1, into.height / box.height);
  const half = (box.width * share) / 2;
  const middle = within(within(x, into.x, into.width, half), 0, pageWidth, half);
  return { x: middle - half, y: into.y + (into.height - box.height * share) / 2, share };
}
