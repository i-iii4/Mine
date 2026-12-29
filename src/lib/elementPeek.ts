// SPEC_ELEMENT_PEEK.md (user's requests of 23.10.2026): the open element's
// window over the right part, the rules its motion keeps. The component
// (ElementPeek.tsx) measures and writes; these functions decide: where the window
// and the element's picture stand at a point of the motion, how the spring
// moves, when the content shows, how an opening and a closing go.
//
// The window grows out of an element of another proportion, and a corner, a line
// and a shadow do not survive a non-uniform scale (О12). Its frame is drawn
// in pieces while it moves: two bands of fill, four lines and four corners,
// each moved and scaled only along the axis where scaling changes nothing (a
// band of flat fill, a line along its own length), the corners only moved.
// The content inside is clipped by a box scaled to the frame and scaled back
// by the inverse, so no letter is ever stretched. The element's picture rides a
// clip of its own with the picture scaled uniformly inside it: the visible
// part goes from the element's crop to the whole picture with no switch (О10, п. 3).

import { useSyncExternalStore, type CSSProperties } from "react";
import { APP_MAIN_MIN_WIDTH_PX } from "./appLayout";
import { SPRING_SETTLE, springSettleMs } from "./spring";
import { cubicBezier, cubicBezierCurve, parseCubicBezier } from "./cubicBezier";
import { MOTION_MOVE_EASE, MOTION_SURFACE_EASE, type MotionLevel } from "./motion";
import {
  DETAIL_CONTENT_MAX_WIDTH_PX,
  DETAIL_RAIL_LINE_PX,
  DETAIL_RAIL_WIDTH_PX,
  detailLayout,
  type DetailLayoutMode,
} from "./detailLayout";

/** `M`: the window's distance from the right part's left, right and bottom
 *  edges (О3). */
export const ELEMENT_PEEK_MARGIN_PX = 40;

/** The window's line, 1px (`border`). */
export const FRAME_LINE_PX = 1;

/** The window's distance from the right part's top (О3; user's decision of
 *  01.11.2026): `M` less the window's line, so the line lies on the top
 *  row's own and the header under it fills the sidebar's first row, its
 *  line going on from that row's. */
export const ELEMENT_PEEK_TOP_INSET_PX = ELEMENT_PEEK_MARGIN_PX - FRAME_LINE_PX;

/** `R_min`: the right part whose window's place, the right part less `M` on
 *  either side, is exactly the narrowest content the product lays out, `F_min`
 *  (О16; user's decision of 30.10.2026). A right part no wider than this holds
 *  the element full page, a wider one its window. */
export const ELEMENT_PEEK_MIN_AREA_WIDTH_PX = APP_MAIN_MIN_WIDTH_PX + 2 * ELEMENT_PEEK_MARGIN_PX;

/** Whether a right part `width` wide holds the element's window (О16): the
 *  width alone decides, never the view the element stands in now, so the view
 *  does not flicker at the threshold. At the threshold itself it does not: the
 *  shell is 100vw wide, and WebKit makes that 469.984 in a window of 470. */
export function peekAreaHoldsWindow(width: number): boolean {
  return width > ELEMENT_PEEK_MIN_AREA_WIDTH_PX;
}

/** The window's corner at its place, and where its growth ends: 4 px, the
 *  user's own value for this window (decision of 23.10.2026), set here
 *  alone, not a token of the design system. */
export const ELEMENT_PEEK_RADIUS_PX = 4;

/** The window's widest: the open element's widest, its reading column and its
 *  framed panel, each with the element's inset on either side, the line
 *  between them and the window's line on both sides (О3; user's decisions
 *  of 24.10.2026). Narrower only when the right part is; the window stands
 *  centred in it. */
export const ELEMENT_PEEK_MAX_WIDTH = `calc(${DETAIL_CONTENT_MAX_WIDTH_PX + DETAIL_RAIL_WIDTH_PX + DETAIL_RAIL_LINE_PX}px + 4 * var(--element-content-pad) + 2px)`;

/** The window's widest with the panel under the content (О3; user's
 *  request of 24.10.2026): the drawn content `contentWidth` (Р1) with the
 *  element's inset on either side and the window's line on both sides, so the
 *  window is no wider than its content. */
export function elementPeekStackedMaxWidth(contentWidth: number): string {
  return `calc(${contentWidth + 2}px + 2 * var(--element-content-pad))`;
}

/** Where the open element's panel stands in the window (О8): beside the content
 *  or under it, by the full page's rule (`detailLayout`) for the inside of
 *  the widest window the right part holds, `available` (the right part less
 *  `M` on either side), its line off both sides. The window's width now does
 *  not decide: a window narrowed to its content would never find room for
 *  the panel again. */
export function peekWindowLayout(available: number, contentWidth: number, padPx: number): DetailLayoutMode {
  return detailLayout(available - 2, padPx, contentWidth).mode;
}

/** The window's header, always shown above the element (О9): 40 px, the
 *  user's own value for this window (decision of 24.10.2026), its line
 *  included. */
export const ELEMENT_PEEK_PLATE_HEIGHT_PX = 40;

/** How small the window is when it comes out of the right part's centre and
 *  goes back there: the dialogs' `zoom-out-95` (О10, О11). */
export const ELEMENT_PEEK_CENTER_SCALE = 0.95;

/** How far the window steps back while the pointer rests on the scrim round
 *  it, as an element about to be swept down: a sixth of the way to its leaving
 *  scale (`ELEMENT_PEEK_CENTER_SCALE`, the dialogs' `zoom-out-95`), about
 *  99.2 % (user's decision of 24.10.2026: a third of the half first tried). */
export const ELEMENT_PEEK_NUDGE_SCALE = 1 - (1 - ELEMENT_PEEK_CENTER_SCALE) / 6;

/** How far down the window moves then, a sixth of `M` (user's decision of
 *  24.10.2026: a third of the half first tried); the field over it, where
 *  the hint stands, grows by as much. */
export const ELEMENT_PEEK_NUDGE_OFFSET_PX = ELEMENT_PEEK_MARGIN_PX / 6;

/** The window stepped back `share` of the way (0 at its place, 1 nudged),
 *  as a transform about its centre. */
export function peekNudgeTransform(share: number): string {
  if (Math.abs(share) < 1e-4) return "";
  const scale = 1 - (1 - ELEMENT_PEEK_NUDGE_SCALE) * share;
  return `translateY(${Math.round(ELEMENT_PEEK_NUDGE_OFFSET_PX * share * 1e3) / 1e3}px) scale(${Math.round(scale * 1e6) / 1e6})`;
}

/** Where the window and its scrim end when the collection or the view
 *  changes under them in Full (О11; user's decision of 05.11.2026): they
 *  leave as Поверхность, the dialogs' own time and curve (ElementPeek.tsx takes
 *  them from `roleMs` and `roleEasing`, SPEC_MOTION_LEVELS.md, О4). Each
 *  starts from where it stands. The window goes down by the close hint's
 *  step, as one piece, with no scale (О11). Minimal leaves by its sink
 *  (SPEC_MOTION_LEVELS.md, ОУ3), Off at once (ОУ8). */
export function peekSwitchExitKeyframes(): { window: Keyframe; scrim: Keyframe } {
  const faded: Keyframe = { opacity: 0 };
  return {
    window: { ...faded, transform: `translateY(${Math.round(ELEMENT_PEEK_NUDGE_OFFSET_PX * 1e3) / 1e3}px)` },
    scrim: faded,
  };
}

// ─── Minimal: the rise, the sink and the hint's step on one line ────────

/** Where the window stands in Minimal (SPEC_MOTION_LEVELS.md, ОУ2–ОУ5):
 *  moved down `y` px and scaled `scale` about its centre, both axes alike, at
 *  `opacity`; its scrim at the same opacity. The window moves whole: one
 *  transform and one opacity (УД6). */
export interface PeekPose {
  y: number;
  scale: number;
  opacity: number;
}

/** The window at its place. */
export const PEEK_POSE_REST: PeekPose = { y: 0, scale: 1, opacity: 1 };

/** Where the rise starts (ОУ2): faded out, `--motion-shift` below its place,
 *  at `--motion-scale` of its size; the leaving's mirror. */
export const PEEK_POSE_RISE_FROM: PeekPose = {
  y: ELEMENT_PEEK_NUDGE_OFFSET_PX,
  scale: ELEMENT_PEEK_CENTER_SCALE,
  opacity: 0,
};

/** The point `share` of the way along the leaving's line (ОУ4): down
 *  `M × s` and smaller by `(1 − 95 %) × s`, so the hint's step (s = 1/6) and
 *  the end of the leaving (s = 1, 40 px, 95 %) lie on one straight line. */
export function peekLinePose(share: number, opacity = 1): PeekPose {
  return {
    y: ELEMENT_PEEK_MARGIN_PX * share,
    scale: 1 - (1 - ELEMENT_PEEK_CENTER_SCALE) * share,
    opacity,
  };
}

/** The hint's step (О15) on that line: a sixth of the leaving, by its
 *  offset and its scale alike. */
export const PEEK_LINE_NUDGE_SHARE = ELEMENT_PEEK_NUDGE_OFFSET_PX / ELEMENT_PEEK_MARGIN_PX;

/** The window in the hint's step: `ELEMENT_PEEK_NUDGE_OFFSET_PX` down at
 *  `ELEMENT_PEEK_NUDGE_SCALE`, a point of the line. */
export const PEEK_POSE_NUDGED: PeekPose = peekLinePose(PEEK_LINE_NUDGE_SHARE);

/** Where the leaving ends: the line's end, faded out. */
export const PEEK_POSE_SUNK: PeekPose = peekLinePose(1, 0);

/** The pose `t` of the way from `a` to `b`, each value alike: the pose a CSS
 *  interpolation of `peekPoseTransform(a)` to `peekPoseTransform(b)` shows at
 *  the same progress. Between two points of the line it stays on the line. */
export function lerpPeekPose(a: PeekPose, b: PeekPose, t: number): PeekPose {
  return { y: lerp(a.y, b.y, t), scale: lerp(a.scale, b.scale, t), opacity: lerp(a.opacity, b.opacity, t) };
}

/** The pose as a transform about the window's centre: both functions always,
 *  so two poses interpolate function by function. */
export function peekPoseTransform(pose: PeekPose): string {
  return `translateY(${Math.round(pose.y * 1e3) / 1e3}px) scale(${Math.round(pose.scale * 1e6) / 1e6})`;
}

/** The pose's keyframes for the window and for its scrim. */
export function peekPoseKeyframes(pose: PeekPose): { window: Keyframe; scrim: Keyframe } {
  return {
    window: { transform: peekPoseTransform(pose), opacity: pose.opacity },
    scrim: { opacity: pose.opacity },
  };
}

/** A motion of the window in Minimal: from `from` to `to` over `duration`
 *  ms on E. */
export interface PeekPoseMove {
  from: PeekPose;
  to: PeekPose;
  duration: number;
}

const MOTION_EASE_POINTS = parseCubicBezier(MOTION_SURFACE_EASE);
/** E, `--motion-ease`, as a function of the time's share. */
export const peekMotionEase: (t: number) => number = MOTION_EASE_POINTS ? cubicBezier(MOTION_EASE_POINTS) : (t) => t;

/** The move curve, `--motion-move-ease`, as a function of the time's share:
 *  Minimal moves the window's members of Пружина on it in place of the
 *  spring, the width (ОУ6) and the way to and from the full page (ОУ7). */
export const peekMoveEase: (t: number) => number = cubicBezierCurve(MOTION_MOVE_EASE);

/** Where a move stands `elapsedMs` after its start: so the next move starts
 *  from there, with no jump (УД8). */
export function peekPoseAt(move: PeekPoseMove, elapsedMs: number): PeekPose {
  if (move.duration <= 0) return move.to;
  return lerpPeekPose(move.from, move.to, peekMotionEase(clampUnit(elapsedMs / move.duration)));
}

/** The window's spring (SPEC_ELEMENT_PEEK.md, «Величины»): critically damped,
 *  response 0.25 s (user's decision of 24.10.2026: faster than the
 *  interface's 0.3 s, `SPRING_RESPONSE_S` in spring.ts, which keeps it). */
export const ELEMENT_PEEK_SPRING_RESPONSE_S = 0.25;

/** How long the window's spring takes from rest, by spring.ts's rule:
 *  until it is within 0.1% of its target. */
export const ELEMENT_PEEK_SPRING_MS = springSettleMs(ELEMENT_PEEK_SPRING_RESPONSE_S);

/** A closing's first third, by time: the content fades out over it. */
export const ELEMENT_PEEK_CONTENT_FADE_MS = ELEMENT_PEEK_SPRING_MS / 3;

/** When the content starts showing in an opening: halfway (user's decision
 *  of 24.10.2026); it shows over the second half. */
export const ELEMENT_PEEK_CONTENT_IN_FROM_MS = ELEMENT_PEEK_SPRING_MS / 2;

/** How long after the input that opened it an opening still counts as that
 *  input's: an element read by its slug (the graph, a search result) opens a
 *  moment after the click. */
export const ELEMENT_PEEK_INPUT_WINDOW_MS = 1000;

/** One frame of the display, 60 Hz. */
const DISPLAY_FRAME_MS = 1000 / 60;

/** The longest step the spring takes from one frame to the next: one frame,
 *  with room for a frame's own jitter. A frame held up longer (a busy main
 *  thread) slows the motion for that frame instead of jumping it ahead
 *  (SPEC_ELEMENT_PEEK.md, О12). */
export const ELEMENT_PEEK_FRAME_STEP_MS = DISPLAY_FRAME_MS * 1.05;

/** How long the window waits, before it starts, for the element it shows to be
 *  whole: its module, its file, its editor, its picture decoded. Past it the
 *  window starts with what it has, and what comes later lands once it rests.
 *  As long at most, leaving for a change of collection or view, it waits for
 *  the new feed to stand under it (О11). */
export const ELEMENT_PEEK_PREPARE_MAX_MS = 100;

/** The smallest side a moving box is given, so its inverse stays finite. */
const MIN_SIDE_PX = 0.01;

// ─── Geometry ───────────────────────────────────────────────────────────

/** A box in one coordinate space, px. */
export interface PeekRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** The box `t` of the way from `a` to `b`, each side alike. */
export function lerpPeekRect(a: PeekRect, b: PeekRect, t: number): PeekRect {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    width: lerp(a.width, b.width, t),
    height: lerp(a.height, b.height, t),
  };
}

/** `rect` scaled by `scale` about its centre. */
export function centerPeekRect(rect: PeekRect, scale: number): PeekRect {
  const width = rect.width * scale;
  const height = rect.height * scale;
  return {
    x: rect.x + (rect.width - width) / 2,
    y: rect.y + (rect.height - height) / 2,
    width,
    height,
  };
}

/** A box `width` wide centred on `rect`, as tall: the window narrower or
 *  wider about its centre, where the right part centres it. */
export function centredPeekRect(rect: PeekRect, width: number): PeekRect {
  return { x: rect.x + (rect.width - width) / 2, y: rect.y, width, height: rect.height };
}

/** The part of `a` inside `b`. Nothing in common gives an empty box at the
 *  point of `b` nearest to `a`, so a picture scrolled away grows out of the
 *  window's edge instead of jumping. */
export function intersectPeekRect(a: PeekRect, b: PeekRect): PeekRect {
  const left = Math.min(Math.max(a.x, b.x), b.x + b.width);
  const top = Math.min(Math.max(a.y, b.y), b.y + b.height);
  const right = Math.max(Math.min(a.x + a.width, b.x + b.width), left);
  const bottom = Math.max(Math.min(a.y + a.height, b.y + b.height), top);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Whether two boxes share some area. */
export function peekRectsOverlap(a: PeekRect, b: PeekRect): boolean {
  const common = intersectPeekRect(a, b);
  return common.width > 0 && common.height > 0;
}

/** The edge over which nothing of the window is drawn while it moves out of an
 *  element the page's top row covers part of, or back under it (О10,
 *  «Элемент под верхним рядом»): at the element (`share` 0) the row's lower
 *  edge `coveredTo`, at the window's place (1) the window's own top
 *  `windowTop`, so its line and the row's meet as it lands. It never goes
 *  down past the row's edge: a window that stands lower is cut by the row
 *  alone. */
export function peekCoverEdge(coveredTo: number, windowTop: number, share: number): number {
  return lerp(coveredTo, Math.min(coveredTo, windowTop), share);
}

/** `rect` moved by `-origin`: from the viewport into the space of a box
 *  whose top left corner stands at `origin`. */
export function relativePeekRect(rect: PeekRect, origin: { x: number; y: number }): PeekRect {
  return { x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height };
}

/** Where a picture `naturalWidth × naturalHeight` lies when it covers `box`
 *  centred, as `object-fit: cover` draws it. */
export function coverPeekRect(box: PeekRect, naturalWidth: number, naturalHeight: number): PeekRect {
  if (naturalWidth <= 0 || naturalHeight <= 0 || box.width <= 0 || box.height <= 0) return box;
  const scale = Math.max(box.width / naturalWidth, box.height / naturalHeight);
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}

function side(value: number): number {
  return Math.max(MIN_SIDE_PX, value);
}

/** Six decimals: a scale of a box a thousand pixels wide stays within a
 *  thousandth of a pixel. */
function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** The transform that puts an element laid out as `laid` where `shown` is,
 *  both in the same space, its origin at its top left (`transform-origin:
 *  0 0`). */
export function peekBoxTransform(laid: PeekRect, shown: PeekRect): string {
  const scaleX = side(shown.width) / side(laid.width);
  const scaleY = side(shown.height) / side(laid.height);
  return `translate(${round(shown.x - laid.x)}px, ${round(shown.y - laid.y)}px) scale(${round(scaleX)}, ${round(scaleY)})`;
}

// ─── The frame in pieces ────────────────────────────────────────────────

/** The pieces the window's frame is drawn in while it moves. */
export const PEEK_FRAME_PIECES = [
  "shadow",
  "bandAcross",
  "bandDown",
  "lineTop",
  "lineBottom",
  "lineLeft",
  "lineRight",
  "cornerTopLeft",
  "cornerTopRight",
  "cornerBottomLeft",
  "cornerBottomRight",
] as const;
export type PeekFramePiece = (typeof PEEK_FRAME_PIECES)[number];

/** The four corners, in the order of `PEEK_FRAME_PIECES`. */
export const PEEK_FRAME_CORNERS = [
  "cornerTopLeft",
  "cornerTopRight",
  "cornerBottomLeft",
  "cornerBottomRight",
] as const;
export type PeekFrameCorner = (typeof PEEK_FRAME_CORNERS)[number];

/** How a frame is cut: `round`, the larger of the two corners (the element's
 *  and the window's), past which the edges are straight; `corner`, the side
 *  of a corner piece, a little more than `round`, so each corner overlaps
 *  the bands and lines beside it and no seam opens where they meet. */
export interface PeekFrameCut {
  round: number;
  corner: number;
}

/** The overlap of a corner piece with the straight edges beside it. */
const CORNER_OVERLAP_PX = 2;

/** The cut for an element corner `elementRadius` and a window corner `windowRadius`. */
export function peekFrameCut(elementRadius: number, windowRadius: number): PeekFrameCut {
  const round = Math.max(elementRadius, windowRadius, 0);
  return { round, corner: Math.ceil(round) + CORNER_OVERLAP_PX };
}

/** Each piece's box in a frame `width × height` whose top left is at 0, 0.
 *  The fill is two bands that never reach a corner's curve; the lines run
 *  between the corners; the corners are fixed squares. */
export function peekFramePieceBoxes(width: number, height: number, cut: PeekFrameCut): Record<PeekFramePiece, PeekRect> {
  const r = cut.round;
  const k = cut.corner;
  const across = Math.max(0, width - 2 * r);
  const down = Math.max(0, height - 2 * r);
  return {
    shadow: { x: 0, y: 0, width, height },
    bandAcross: { x: 0, y: r, width, height: down },
    bandDown: { x: r, y: 0, width: across, height },
    lineTop: { x: r, y: 0, width: across, height: FRAME_LINE_PX },
    lineBottom: { x: r, y: height - FRAME_LINE_PX, width: across, height: FRAME_LINE_PX },
    lineLeft: { x: 0, y: r, width: FRAME_LINE_PX, height: down },
    lineRight: { x: width - FRAME_LINE_PX, y: r, width: FRAME_LINE_PX, height: down },
    cornerTopLeft: { x: 0, y: 0, width: k, height: k },
    cornerTopRight: { x: width - k, y: 0, width: k, height: k },
    cornerBottomLeft: { x: 0, y: height - k, width: k, height: k },
    cornerBottomRight: { x: width - k, y: height - k, width: k, height: k },
  };
}

/** Where each piece is laid out at the frame's place, by CSS, so it follows
 *  the frame's box as the frame does (`peekFramePieceBoxes` reads the same
 *  boxes for the motion). */
export function peekFramePieceStyle(piece: PeekFramePiece, cut: PeekFrameCut): CSSProperties {
  const r = cut.round;
  const k = cut.corner;
  switch (piece) {
    case "shadow": return { inset: 0 };
    case "bandAcross": return { left: 0, right: 0, top: r, bottom: r };
    case "bandDown": return { left: r, right: r, top: 0, bottom: 0 };
    case "lineTop": return { left: r, right: r, top: 0, height: 1 };
    case "lineBottom": return { left: r, right: r, bottom: 0, height: 1 };
    case "lineLeft": return { left: 0, top: r, bottom: r, width: 1 };
    case "lineRight": return { right: 0, top: r, bottom: r, width: 1 };
    case "cornerTopLeft": return { left: 0, top: 0, width: k, height: k };
    case "cornerTopRight": return { right: 0, top: 0, width: k, height: k };
    case "cornerBottomLeft": return { left: 0, bottom: 0, width: k, height: k };
    case "cornerBottomRight": return { right: 0, bottom: 0, width: k, height: k };
  }
}

/** A corner's shape inside its square: a rounded box twice the square's
 *  side, of which the square shows one corner. */
export function peekFrameCornerShapeStyle(corner: PeekFrameCorner, cut: PeekFrameCut, radius: number): CSSProperties {
  const size = cut.corner * 2;
  const horizontal = corner === "cornerTopLeft" || corner === "cornerBottomLeft" ? { left: 0 } : { right: 0 };
  const vertical = corner === "cornerTopLeft" || corner === "cornerTopRight" ? { top: 0 } : { bottom: 0 };
  return { width: size, height: size, borderRadius: radius, ...horizontal, ...vertical };
}

/** The transform of every piece of a frame laid out at its place, `laid`
 *  (`width × height` at 0, 0), shown as `shown`, a box in the same space:
 *  bands and lines scale only along themselves, corners only move. */
export function peekFrameTransforms(
  laid: { width: number; height: number },
  shown: PeekRect,
  cut: PeekFrameCut,
): Record<PeekFramePiece, string> {
  const from = peekFramePieceBoxes(laid.width, laid.height, cut);
  const to = peekFramePieceBoxes(shown.width, shown.height, cut);
  // Filled for every piece by the loop below before it is returned.
  const result = {} as Record<PeekFramePiece, string>;
  for (const piece of PEEK_FRAME_PIECES) {
    const box = to[piece];
    result[piece] = peekBoxTransform(from[piece], { ...box, x: box.x + shown.x, y: box.y + shown.y });
  }
  return result;
}

/** The window's surface, laid out at its place (`laid`, with its 1px line
 *  inside the box), shown as `shown`: the surface scales to the frame and
 *  clips the content; the content inside is scaled back by the inverse, so
 *  it is never stretched, and rides with the frame's centre, or with its
 *  top (`top`: the way to and from the full page keeps the window's header
 *  at the frame's top edge, О17). */
export function peekSurfaceTransforms(
  laid: { width: number; height: number },
  shown: PeekRect,
  align: "centre" | "top" = "centre",
): { surface: string; content: string } {
  const scaleX = side(shown.width) / side(laid.width);
  const scaleY = side(shown.height) / side(laid.height);
  // The content box starts inside the 1px line; its offset in the surface's
  // own space keeps it centred on the shown frame, unscaled.
  const offsetX = ((shown.width - laid.width) / 2 + FRAME_LINE_PX) / scaleX - FRAME_LINE_PX;
  const offsetY = ((align === "top" ? 0 : (shown.height - laid.height) / 2) + FRAME_LINE_PX) / scaleY - FRAME_LINE_PX;
  return {
    surface: peekBoxTransform({ x: 0, y: 0, ...laid }, shown),
    content: `translate(${round(offsetX)}px, ${round(offsetY)}px) scale(${round(1 / scaleX)}, ${round(1 / scaleY)})`,
  };
}

/** The element's picture laid out as `laid` (clip and picture alike), shown
 *  through `clip` with the whole picture at `image`, all in one space: the
 *  clip scales to its box, the picture inside to its own, uniformly when
 *  `image` keeps the picture's proportion. */
export function peekMediaTransforms(
  laid: PeekRect,
  clip: PeekRect,
  image: PeekRect,
): { clip: string; image: string } {
  const clipWidth = side(clip.width);
  const clipHeight = side(clip.height);
  return {
    clip: peekBoxTransform(laid, clip),
    image: `translate(${round(((image.x - clip.x) * laid.width) / clipWidth)}px, ${round(((image.y - clip.y) * laid.height) / clipHeight)}px) scale(${round(side(image.width) / clipWidth)}, ${round(side(image.height) / clipHeight)})`,
  };
}

/** As `peekMediaTransforms`, for a picture laid out in its clip at its own
 *  box `laidImage` (relative to the clip's origin), not over the whole
 *  clip: laid at the element's place, it is drawn there as the element draws it,
 *  with no transform at all. */
export function peekLaidMediaTransforms(
  laid: PeekRect,
  laidImage: PeekRect,
  clip: PeekRect,
  image: PeekRect,
): { clip: string; image: string } {
  const scaleX = side(clip.width) / side(laid.width);
  const scaleY = side(clip.height) / side(laid.height);
  const x = (image.x - clip.x) / scaleX;
  const y = (image.y - clip.y) / scaleY;
  return {
    clip: peekBoxTransform(laid, clip),
    image: `translate(${round(x - laidImage.x)}px, ${round(y - laidImage.y)}px) scale(${round(side(image.width) / scaleX / side(laidImage.width))}, ${round(side(image.height) / scaleY / side(laidImage.height))})`,
  };
}

/** Where the element's picture stands at one end of the motion: the part shown
 *  (`clip`) and the whole picture (`image`). */
export interface PeekMediaPlace {
  clip: PeekRect;
  image: PeekRect;
}

/** The picture's place in the window when the window shows no frame for it
 *  (a gallery has none; an open element without a picture at the top): the
 *  element's crop carried into the window as the window carries the element, the
 *  whole picture covering it. */
export function carriedPeekMediaPlace(
  elementFrame: PeekRect,
  elementMedia: PeekMediaPlace,
  window: PeekRect,
  naturalWidth: number,
  naturalHeight: number,
): PeekMediaPlace {
  const scaleX = window.width / side(elementFrame.width);
  const scaleY = window.height / side(elementFrame.height);
  const clip = {
    x: window.x + (elementMedia.clip.x - elementFrame.x) * scaleX,
    y: window.y + (elementMedia.clip.y - elementFrame.y) * scaleY,
    width: elementMedia.clip.width * scaleX,
    height: elementMedia.clip.height * scaleY,
  };
  return { clip, image: coverPeekRect(clip, naturalWidth, naturalHeight) };
}

/** A box laid out in the element's frame `frame`, carried by the frame as it
 *  shows as `shown`: the element's part at the same place, stretched as the
 *  frame is (a gallery's tile with no picture of its own in the window and
 *  the seams' plate under the tiles, О10, п. 3). */
export function carriedPeekRect(frame: PeekRect, shown: PeekRect, box: PeekRect): PeekRect {
  const scaleX = shown.width / side(frame.width);
  const scaleY = shown.height / side(frame.height);
  return {
    x: shown.x + (box.x - frame.x) * scaleX,
    y: shown.y + (box.y - frame.y) * scaleY,
    width: box.width * scaleX,
    height: box.height * scaleY,
  };
}

/** A tile's picture carried with its clip as the frame carries the clip
 *  from `from` to `clip`: scaled alike on both axes, by the larger of the
 *  clip's two, so it covers the clip as it covered the tile, never
 *  stretched, and in the same place against the clip's centre (О10, п. 3). */
export function carriedPeekImage(from: PeekMediaPlace, clip: PeekRect): PeekRect {
  const scale = Math.max(clip.width / side(from.clip.width), clip.height / side(from.clip.height));
  const fromX = from.clip.x + from.clip.width / 2;
  const fromY = from.clip.y + from.clip.height / 2;
  return {
    x: clip.x + clip.width / 2 + (from.image.x - fromX) * scale,
    y: clip.y + clip.height / 2 + (from.image.y - fromY) * scale,
    width: from.image.width * scale,
    height: from.image.height * scale,
  };
}

/** The seams a gallery tile borders, from the tiles' boxes as the element
 *  shows them: a side another tile faces across a gap no wider than
 *  `maxSeam`, along any common stretch; each tile takes half the gap. */
export function peekTileEdges(boxes: readonly PeekRect[], maxSeam = 2): PeekTileEdge[][] {
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 0;
  return boxes.map((box) => {
    const edges: PeekTileEdge[] = [];
    const facing = (side: PeekTileEdge["side"], gapOf: (other: PeekRect) => number, along: (other: PeekRect) => boolean) => {
      const facingBoxes = boxes
        .map((other, index) => ({ index, gap: other !== box && along(other) ? gapOf(other) : -1 }))
        .filter(({ gap }) => gap > 0 && gap <= maxSeam);
      if (facingBoxes.length > 0) {
        edges.push({ side, width: Math.min(...facingBoxes.map(({ gap }) => gap)) / 2, across: facingBoxes.map(({ index }) => index) });
      }
    };
    const across = (other: PeekRect) => overlap(box.y, box.y + box.height, other.y, other.y + other.height);
    const down = (other: PeekRect) => overlap(box.x, box.x + box.width, other.x, other.x + other.width);
    facing("left", (other) => box.x - (other.x + other.width), across);
    facing("right", (other) => other.x - (box.x + box.width), across);
    facing("top", (other) => box.y - (other.y + other.height), down);
    facing("bottom", (other) => other.y - (box.y + box.height), down);
    return edges;
  });
}

/** Where a tile's half seams stand around its clip `clip`, the tile laid
 *  out as `from`: each keeps its own width on screen however the clip is
 *  scaled, but one `carried` with the tile, which is scaled with it; the
 *  seams along the top and the bottom reach over the side ones, so the
 *  seams' crossing is whole. */
export function peekTileEdgeRects(clip: PeekRect, edges: readonly PeekTileEdge[], from: PeekRect = clip): PeekRect[] {
  const scaleX = clip.width / side(from.width);
  const scaleY = clip.height / side(from.height);
  const width = (name: PeekTileEdge["side"]) => {
    const edge = edges.find((candidate) => candidate.side === name);
    if (!edge) return 0;
    return edge.carried ? edge.width * (name === "left" || name === "right" ? scaleX : scaleY) : edge.width;
  };
  const left = width("left");
  const right = width("right");
  return edges.map(({ side: name }) => {
    const w = width(name);
    switch (name) {
      case "left": return { x: clip.x - w, y: clip.y, width: w, height: clip.height };
      case "right": return { x: clip.x + clip.width, y: clip.y, width: w, height: clip.height };
      case "top": return { x: clip.x - left, y: clip.y - w, width: clip.width + left + right, height: w };
      case "bottom": return { x: clip.x - left, y: clip.y + clip.height, width: clip.width + left + right, height: w };
    }
  });
}

/** Which of the window's media each gallery tile flies to (О10, п. 3): the
 *  first one of its file that the window shows at the movement's start and
 *  no tile before took, by the file's name, never by order; -1, none. */
export function pairPeekGallery(
  tiles: readonly string[],
  frames: readonly { source: string | null; shown: boolean }[],
): number[] {
  const taken = new Set<number>();
  return tiles.map((source) => {
    const index = frames.findIndex((frame, at) => frame.shown && frame.source === source && !taken.has(at));
    if (index >= 0) taken.add(index);
    return index;
  });
}

/** The gallery tile that flies (О10, п. 3), by `pairPeekGallery`'s
 *  pairs: the one paired with the first of the window's media, the main
 *  picture if a tile has it; -1, none. */
export function mainPeekTile(pairs: readonly number[]): number {
  let lead = -1;
  pairs.forEach((at, index) => {
    if (at >= 0 && (lead < 0 || at < (pairs[lead] ?? Infinity))) lead = index;
  });
  return lead;
}

// ─── The spring ─────────────────────────────────────────────────────────

/** The motion's one spring (SPEC_ELEMENT_PEEK.md, «Величины»): critically
 *  damped, `ELEMENT_PEEK_SPRING_RESPONSE_S`, so from rest it lands in
 *  `ELEMENT_PEEK_SPRING_MS`. `position` 0 is the element
 *  (or the place the window comes from), 1 the window at its place. */
export interface PeekSpring {
  position: number;
  velocity: number;
  target: 0 | 1;
}

const OMEGA = (2 * Math.PI) / ELEMENT_PEEK_SPRING_RESPONSE_S;

/** The spring after `dtMs`, solved exactly: a critically damped spring from
 *  displacement d₀ and velocity v₀ is d(t) = (d₀ + (v₀ + ωd₀)t)·e^(−ωt).
 *  A new target keeps the position and the velocity, so a reversal brakes
 *  and turns back without a jump or a break in speed (О12). */
export function stepPeekSpring(spring: PeekSpring, dtMs: number): PeekSpring {
  const dt = Math.min(ELEMENT_PEEK_FRAME_STEP_MS, Math.max(0, dtMs)) / 1000;
  const displacement = spring.position - spring.target;
  const b = spring.velocity + OMEGA * displacement;
  const decay = Math.exp(-OMEGA * dt);
  return {
    position: spring.target + (displacement + b * dt) * decay,
    velocity: (spring.velocity - OMEGA * b * dt) * decay,
    target: spring.target,
  };
}

/** Whether the spring has come to rest at its target: within the settle
 *  threshold of spring.ts, and as slow as it is there. */
export function peekSpringSettled(spring: PeekSpring): boolean {
  return Math.abs(spring.position - spring.target) <= SPRING_SETTLE
    && Math.abs(spring.velocity) <= SPRING_SETTLE * OMEGA;
}

// ─── The content ────────────────────────────────────────────────────────

/** The content's opacity `elapsedMs` into an opening (`in`) or a closing
 *  (`out`) that began with the content at `startOpacity` (О10, п. 4; О11,
 *  п. 1): in, it shows over the last third of the movement and never dims
 *  below where it was; out, it is gone by the end of the first third. */
export function peekContentOpacity(direction: "in" | "out", elapsedMs: number, startOpacity: number): number {
  if (direction === "out") return startOpacity * clampUnit(1 - elapsedMs / ELEMENT_PEEK_CONTENT_FADE_MS);
  return Math.max(
    startOpacity,
    clampUnit((elapsedMs - ELEMENT_PEEK_CONTENT_IN_FROM_MS) / (ELEMENT_PEEK_SPRING_MS - ELEMENT_PEEK_CONTENT_IN_FROM_MS)),
  );
}

/** The opacity of the element's parts that ride along with no place of their
 *  own in the window (a gallery's tiles with no picture there, the element's
 *  text) `elapsedMs` into an opening (`in`) or a closing (`out`) that began
 *  with them at `startOpacity` (О10, п. 3; О11, п. 2): in, they are gone by
 *  the end of the first third, as a closing's content is; out, they show
 *  over the first third, as the content goes, so the element flies back whole,
 *  and never dim below where they were (user's decision of 26.10.2026). */
export function peekRideOpacity(direction: "in" | "out", elapsedMs: number, startOpacity: number): number {
  if (direction === "in") return startOpacity * clampUnit(1 - elapsedMs / ELEMENT_PEEK_CONTENT_FADE_MS);
  return Math.max(startOpacity, clampUnit(elapsedMs / ELEMENT_PEEK_CONTENT_FADE_MS));
}

// ─── How it opens and closes ────────────────────────────────────────────

/** How the window moves: out of an element and back (`element`), out of the right
 *  part's centre at 95 % and back (`center`), in place by opacity alone
 *  (`fade`), or not at all (`instant`); in Minimal it rises into place
 *  (`rise`) and sinks away (`sink`) (SPEC_MOTION_LEVELS.md, ОУ2, ОУ3). */
/** How the window moves: grows out of its element and back (`element`), comes out
 *  of the centre and back (`center`), fades where it stands (`fade`), stands
 *  at once (`instant`), rises and sinks in Minimal (`rise`, `sink`), or goes
 *  to the full page and comes back from it, its edges between its place and
 *  the right part's (`expand`, О17). */
export type PeekMotionKind = "element" | "center" | "fade" | "instant" | "rise" | "sink" | "expand";

/** What opened the element: a click on its element in the feed or on the graph, a
 *  key in the feed, or something else (search, the sidebar, a step back). */
export type PeekOpeningFrom = "element" | "keyboard" | "elsewhere";

/** The input the page heard last, as the opening reads it. */
export interface PeekInput {
  kind: "pointer" | "key";
  /** When it came, `performance.now()` ms. */
  at: number;
  /** The feed element under the pointer, by its slug. */
  feedElementSlug: string | null;
  /** The pointer was on the graph's canvas. */
  onGraph: boolean;
}

/** Whether the input heard last at `now` is a key's, still recent enough to
 *  count as the cause of what happens now: an opening, a change of place. */
export function peekInputByKey(input: PeekInput | null, now: number): boolean {
  return input !== null && input.kind === "key" && now - input.at <= ELEMENT_PEEK_INPUT_WINDOW_MS;
}

/** Where an opening of the element `slug` at `now` came from. A key opens by
 *  the keyboard wherever the focus is: Enter in the feed and Enter in the
 *  search alike (SPEC_MOTION_LEVELS.md, ОУ1). */
export function peekOpeningFrom(input: PeekInput | null, slug: string, now: number): PeekOpeningFrom {
  if (!input || now - input.at > ELEMENT_PEEK_INPUT_WINDOW_MS) return "elsewhere";
  if (input.kind === "pointer") return input.feedElementSlug === slug || input.onGraph ? "element" : "elsewhere";
  return "keyboard";
}

/** How an opening goes (О9, О10; SPEC_MOTION_LEVELS.md, «Окно элемента
 *  и просмотр изображения»): an element opened with the tab or by a key stands in
 *  place at once on every level, and so does every window at Off; in Minimal
 *  every other window rises into place; in Full a click on its element grows it
 *  out of the element, anything else brings it out of the centre. */
export function peekOpeningKind({
  from,
  restored,
  level,
}: {
  from: PeekOpeningFrom;
  restored: boolean;
  level: MotionLevel;
}): Exclude<PeekMotionKind, "sink" | "expand"> {
  if (restored) return "instant";
  // A key opens at once, in the frame it is pressed in, as Escape closes
  // (user's decision of 26.10.2026), at every level (ОУ1).
  if (from === "keyboard") return "instant";
  if (level === "off") return "instant";
  if (level === "minimal") return "rise";
  if (from === "element") return "element";
  return "center";
}

/** What the page asks of a closing: the reverse of the opening (`return`),
 *  or a fade with a small move down over the new place, whatever the element
 *  (the collection or the view changed, `switch`, О11). */
export type ElementPeekExit = "return" | "switch";

/** How the open element goes between its window and the full page (О17;
 *  SPEC_MOTION_LEVELS.md, ОУ7): by its edges (`expand`) on Full and Minimal
 *  alike, at once at Off and when a key started it (⌃⌘S across `R_min`, a
 *  native menu item; УД4). */
export function peekViewWayKind({ level, byKey }: { level: MotionLevel; byKey: boolean }): "expand" | "instant" {
  return level === "off" || byKey ? "instant" : "expand";
}

/** How a closing other than by Escape goes (О11; SPEC_MOTION_LEVELS.md,
 *  ОУ3, ОУ8), the page's `return`. Off: at once. Minimal: the window sinks
 *  away, whatever opened it. Full keeps to the spring: the way the window
 *  came, into the element where it stands when that element is on screen,
 *  else to the centre; a window a key or the full page stood fades in place.
 *  A `switch` is asked of `peekSwitchExitKind` instead. */
export function peekClosingKind({
  openedAs,
  level,
  elementOnScreen,
}: {
  openedAs: PeekMotionKind;
  level: MotionLevel;
  elementOnScreen: boolean;
}): Exclude<PeekMotionKind, "rise" | "expand"> {
  if (level === "off") return "instant";
  if (level === "minimal") return "sink";
  if (openedAs === "fade") return "fade";
  if (openedAs !== "element") return "center";
  return elementOnScreen ? "element" : "center";
}

/** How the window leaves when the collection or the view changes under it
 *  (О11; SPEC_MOTION_LEVELS.md, ОУ1, ОУ3, ОУ8): in Full it fades down by
 *  `peekSwitchExitKeyframes` (`switch`), in Minimal it sinks away (`sink`);
 *  at Off, and when a key changed the place (⌥⌘↑↓) at every level, it is
 *  gone in the frame its leaving would start (`instant`). */
export type PeekSwitchExitKind = "switch" | "sink" | "instant";

export function peekSwitchExitKind({ level, byKey }: { level: MotionLevel; byKey: boolean }): PeekSwitchExitKind {
  if (byKey || level === "off") return "instant";
  return level === "minimal" ? "sink" : "switch";
}

// ─── The wheel under the window ──────────────────────────────────────────

/** Where wheel input under the element's window goes nowhere (О6): the feed or
 *  the graph (the page's `main`) and the right part round the window (its
 *  scrim and hint). */
const PEEK_WHEEL_DROPPED = "main, [data-element-peek-area]";

/** Where it keeps going: the window's surface, which scrolls the element in it,
 *  and the open element full page, which the window fades into (О9). */
const PEEK_WHEEL_KEPT = "[data-element-peek-surface], [data-detail-root]";

/** Whether a wheel event aimed at `target` is dropped while the window is on
 *  the page. The sidebar, menus and dialogs over the page keep their wheel. */
export function peekWheelDropped(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(PEEK_WHEEL_KEPT) === null && target.closest(PEEK_WHEEL_DROPPED) !== null;
}

function dropPeekWheel(event: WheelEvent): void {
  if (!peekWheelDropped(event.target)) return;
  // Held as an open menu holds the wheel outside it (openMenus.ts): no
  // scroll and no handler under it, the graph's zoom included, which acts
  // on the wheel whether or not its default was prevented.
  event.preventDefault();
  event.stopPropagation();
}

/** Drop the wheel aimed under the element's window (О6; user's request of
 *  30.10.2026): from the frame its opening click is heard, its preparation
 *  included, until it has left the page, momentum included. Returns the
 *  guard's removal. */
export function holdPeekWheelGuard(): () => void {
  window.addEventListener("wheel", dropPeekWheel, { capture: true, passive: false });
  return () => window.removeEventListener("wheel", dropPeekWheel, true);
}

// ─── The input, the hidden element and the graph's elements ───────────────────

let lastInput: PeekInput | null = null;

/** Remember the input the page heard last (ElementPeek reads it when an element
 *  opens). */
export function recordPeekInput(input: PeekInput): void {
  lastInput = input;
}

export function lastPeekInput(): PeekInput | null {
  return lastInput;
}

let hiddenSlug: string | null = null;
const hiddenListeners = new Set<() => void>();

/** The element the window grew out of, hidden in the feed and on the graph
 *  while the window stands for it (О14); null when none is. */
export function setPeekHiddenSlug(slug: string | null): void {
  if (slug === hiddenSlug) return;
  hiddenSlug = slug;
  for (const listener of hiddenListeners) listener();
}

export function getPeekHiddenSlug(): string | null {
  return hiddenSlug;
}

function subscribeHidden(listener: () => void) {
  hiddenListeners.add(listener);
  return () => {
    hiddenListeners.delete(listener);
  };
}

/** The hidden element's slug, heard by React. */
export function usePeekHiddenSlug(): string | null {
  return useSyncExternalStore(subscribeHidden, getPeekHiddenSlug, getPeekHiddenSlug);
}

/** Where an element stands on screen, for the window to grow out of it: its
 *  frame (viewport px), its corner, its fill and its picture. */
export interface PeekSource {
  rect: PeekRect;
  radius: number;
  /** The element's fill, a CSS colour. */
  fill: string;
  media: PeekSourceMedia | null;
  /** An element with several media (FeedElement.tsx, `GalleryTiles`): its tiles, each
   *  carried on its own (О10, п. 3), in place of `media`. */
  gallery?: PeekSourceGallery;
  /** The line the element draws under its media (FeedElement.tsx,
   *  `data-element-media-outline`, the frame's line mirrored there): the row
   *  it stands on (viewport px) and its colour. */
  underline?: { y: number; height: number; colour: string };
  /** The element's text part (FeedElement.tsx, `ElementTextStack`): a copy of it to
   *  carry as the element's own, and its box (viewport px). */
  text?: { node: HTMLElement; rect: PeekRect };
  /** Down to where the page's top row covers the element (viewport px): the
   *  top of the feed or the graph it stands in. None for an element the row
   *  covers no part of. */
  coveredTo?: number;
}

/** The element's picture: what draws it, its own size and its place. A
 *  `composite` is several pictures drawn as one (an element that is no gallery,
 *  a video over its poster): the window has no single frame for it, so it
 *  fades under the content at the end. */
export interface PeekSourceMedia extends PeekMediaPlace {
  drawable: CanvasImageSource;
  naturalWidth: number;
  naturalHeight: number;
  composite: boolean;
}

/** A gallery element's media (viewport px): the part of its slot the element
 *  shows (a lifted element shows less of it, SPEC_ELEMENT_STATES.md, С8), the
 *  seams' colour and the tiles the element shows. */
export interface PeekSourceGallery {
  clip: PeekRect;
  seams: string;
  tiles: PeekSourceTile[];
}

/** A side of a gallery tile that borders another tile across a seam, and
 *  its half of the seam: each tile carries its half, and the two halves
 *  meet into the element's seam when the tiles land (О10, п. 3). */
export interface PeekTileEdge {
  side: "left" | "right" | "top" | "bottom";
  width: number;
  /** The tiles across it, by their index among the boxes given. */
  across: number[];
  /** Carried with the tile: the seam between two tiles the frame carries
   *  together stretches with them, as the gap between them does (no gap
   *  the window's fill shows through). Else it keeps its width on screen. */
  carried?: boolean;
}

/** A gallery's tile: its media file, the part of the tile the element shows
 *  and its picture as the tile crops it (`object-cover`), and a copy of
 *  that picture, the element's own file, to carry. */
export interface PeekSourceTile extends PeekMediaPlace {
  source: string;
  edges: PeekTileEdge[];
  picture: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
}

type GraphSourceReader = (slug: string) => PeekSource | null;
let graphSourceReader: GraphSourceReader | null = null;

/** The graph tells where its elements stand (GraphView.tsx); the returned
 *  function takes it back. */
export function registerPeekGraphSource(reader: GraphSourceReader): () => void {
  graphSourceReader = reader;
  return () => {
    if (graphSourceReader === reader) graphSourceReader = null;
  };
}

/** Where the graph draws the element `slug`, when a graph is on screen. */
export function readPeekGraphSource(slug: string): PeekSource | null {
  return graphSourceReader?.(slug) ?? null;
}
