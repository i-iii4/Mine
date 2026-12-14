// SPEC_ELEMENT_PEEK.md (user's requests of 23.10.2026): the open element's
// window over the right part, the view «Peek» of the Display panel's «Element
// view» (src/lib/elementView.ts). The page decides which element is open and how
// the next closing goes; this component owns the window's motion.
//
// The right part (О3; user's decision of 23.10.2026) runs from the top of
// the page's top rows, under the tab bar, to the bottom bar, beside the
// sidebar: the top rows over the feed lie under it too (`ElementPeekArea`). The
// window stands `M` off every edge of it by CSS, so it follows the right part
// in every frame with no motion of its own (О4). The right part round it is
// blurred by the product's one scrim (`.modal-scrim`, О6). A click on its
// element grows it out of that element and shrinks it back there; a key fades it
// in place; anything else brings it out of the right part's centre at 95 %
// (О10, О11). One spring drives every movement, read each frame, so a
// reversal turns back from where the window is without a jump or a break in
// speed (О12). When the collection or the view changes under it, the window
// lands nowhere: it fades with a small move down, the new place behind it
// (О11). Only `transform` and `opacity` move: the frame is drawn in
// pieces while the window moves, the content is clipped by a box scaled to
// the frame and scaled back inside it, and the element's picture rides a clip of
// its own (elementPeek.ts). At rest the window is one plain surface with no
// layer of its own.
//
// The open element is one copy on the way between its window and the full page
// (О17): the full page is this element too, laid out as the full page, with no
// window's frame round it and under the page's top row (`ElementPeekArea`
// sinks under the row). The way between them moves only the window's edges
// and its frame; the element is neither built again nor moved in the page.
//
// The window's width follows where the element's panel stands, beside the
// content or under it, as the window's place decides (О3, О8): the element
// tells its content's width (detailFrame.ts) and takes the layout it is
// given. A change of width moves only the frame's edges, in the same pieces
// and by the same spring; the element stands in its new layout at once, laid
// out once, clipped by the edges.
//
// A motion carries a finished element. Before the window starts it is laid out
// unseen and waits, `ELEMENT_PEEK_PREPARE_MAX_MS` at most, for the element's own
// work (its file, its editor's session) and for its picture, decoded; the
// window's ends are measured then, once. While it moves nothing is committed
// into the window: the page's renders keep the content as it was, and what
// the element learns late lands once the window rests (detailMotionGate.ts).
// The window's size is heard by a ResizeObserver, never read in a frame.

import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { OpenElementHereContext } from "@/lib/barCommands";
import { ArrowDown } from "lucide-react";
import {
  ELEMENT_PEEK_CENTER_SCALE,
  ELEMENT_PEEK_FRAME_STEP_MS,
  ELEMENT_PEEK_MARGIN_PX,
  ELEMENT_PEEK_MAX_WIDTH,
  ELEMENT_PEEK_NUDGE_OFFSET_PX,
  ELEMENT_PEEK_NUDGE_SCALE,
  ELEMENT_PEEK_PLATE_HEIGHT_PX,
  ELEMENT_PEEK_PREPARE_MAX_MS,
  ELEMENT_PEEK_RADIUS_PX,
  ELEMENT_PEEK_TOP_INSET_PX,
  FRAME_LINE_PX,
  PEEK_FRAME_CORNERS,
  PEEK_FRAME_PIECES,
  PEEK_LINE_NUDGE_SHARE,
  PEEK_POSE_REST,
  PEEK_POSE_RISE_FROM,
  PEEK_POSE_SUNK,
  peekLinePose,
  carriedPeekMediaPlace,
  carriedPeekImage,
  carriedPeekRect,
  elementPeekStackedMaxWidth,
  centerPeekRect,
  centredPeekRect,
  clampUnit,
  holdPeekWheelGuard,
  intersectPeekRect,
  lerpPeekRect,
  mainPeekTile,
  pairPeekGallery,
  peekClosingKind,
  peekContentOpacity,
  peekFrameCornerShapeStyle,
  peekFrameCut,
  peekFramePieceStyle,
  peekFrameTransforms,
  peekInputByKey,
  peekLaidMediaTransforms,
  peekMoveEase,
  peekMediaTransforms,
  peekNudgeTransform,
  peekOpeningKind,
  peekViewWayKind,
  peekRideOpacity,
  peekSpringSettled,
  peekSurfaceTransforms,
  peekSwitchExitKeyframes,
  peekSwitchExitKind,
  peekTileEdgeRects,
  peekWindowLayout,
  lerp,
  relativePeekRect,
  lastPeekInput,
  setPeekHiddenSlug,
  stepPeekSpring,
  type ElementPeekExit,
  type PeekFrameCorner,
  type PeekFrameCut,
  type PeekFramePiece,
  type PeekMediaPlace,
  type PeekMotionKind,
  type PeekOpeningFrom,
  type PeekRect,
  type PeekSource,
  type PeekSpring,
  type PeekSwitchExitKind,
  type PeekTileEdge,
} from "@/lib/elementPeek";
import {
  detailPeekMediaFrame,
  detailPeekMediaFrames,
  feedElementSelector,
  findPeekSource,
  rectOf,
} from "@/lib/elementPeekSource";
import { useChromeDragGesture } from "@/hooks/useChromeDragGesture";
import { HoverIntentDragWatch, useHoverIntent } from "@/hooks/useHoverIntent";
import { HOVER_INTENT } from "@/lib/hoverIntent";
import { commandById } from "@/lib/commandRegistry";
import { usePeekWidth, type PeekWidth } from "@/lib/elementView";
import type { DetailLayoutMode } from "@/lib/detailLayout";
import { MOTION_SPRING_MOVE_MS, MOTION_SURFACE_MS, motionLevel, roleEasing, roleMs, springMotion, type MotionLevel, type MotionOptions } from "@/lib/motion";
import { lastInputIsKey } from "@/lib/motionInput";
import { createPoseRunner, type PoseTargets } from "@/lib/poseMotion";
import { cn } from "@/lib/utils";
import type { IndexedElement, LightElement, RenameElementError, TagCount } from "@/types";
import { ElementMoreMenu } from "./ElementHoverMenu";
import { noFocusBackAfterPress } from "@/lib/openMenus";
import { ChromeActions } from "./ChromeRow";
import { Separator } from "./ui/separator";
import { ChromeCloseButton } from "./ChromeCloseButton";
import type { ChromeNameFieldHandle } from "./ChromeNameField";
import { DetailFrameContext, type DetailFrame } from "./detailFrame";
import { DetailMotionGateContext, type DetailMotionGate } from "./detailMotionGate";
import { DetailElementFileName } from "./MainSecondaryChrome";
import { Button } from "./ui/button";
import { MODAL_SCRIM_LEAVE_CLASS, MODAL_SURFACE_LEAVE_CLASS } from "./ui/modal-window";
import { ViewToggleIcon } from "./ViewToggleIcon";

type PeekElement = LightElement | IndexedElement;

/** How the latest opening began, told by the page with the open element. */
export interface ElementPeekOpening {
  /** One more for every opening. */
  sequence: number;
  slug: string;
  from: PeekOpeningFrom;
  /** Opened with the tab, at its launch or its return (О10). */
  restored: boolean;
}

export interface ElementPeekProps {
  /** The open element; null once it closes. */
  element: PeekElement | null;
  opening: ElementPeekOpening | null;
  /** How the window goes when `element` turns null. */
  exit: ElementPeekExit;
  /** The feed of the place the page stands on has its list. A window leaving
   *  for a change of collection or view starts fading once it has (О11). */
  placeReady?: boolean;
  /** The right part the window stands over. */
  areaRef: RefObject<HTMLElement | null>;
  /** The scrim was pressed, or Escape came while the window grew; Escape
   *  says it is a key's, so the top rows go at once (SPEC_MOTION_LEVELS.md,
   *  В1). */
  onClose: (options?: MotionOptions) => void;
  /** The closing window was pressed: open its element again (О11). */
  onReopen: (element: PeekElement) => void;
  /** The view the open element stands in (О16, О17): in its window (`peek`)
   *  or as the full page (`full`). A change while the element is open is the
   *  way between them. */
  view: "peek" | "full";
  /** The element changes frames (О17): `full` in the frame the window,
   *  lying on the full page's place, gives way to the full page, whose top
   *  row is the page's; `window` in the frame the window first stands on the
   *  full page's place coming back. The page shows the top rows of the view
   *  the element is seen in, and lays the area under its top row while the
   *  element stands as the full page (`ElementPeekArea`). */
  onHandOver?: (to: "full" | "window") => void;
  /** The window's content: the open element and, in its window, its plate. */
  children: (element: PeekElement) => ReactNode;
}

/** The window's movements on the spring (Full): its opening and closing,
 *  `resize`, the window at its place narrowing to its content or widening
 *  for the panel beside it (О3, О8), and `expand`, the way to and from the
 *  full page (О17). Minimal's rise and sink run on the compositor instead
 *  (`createPoseRunner`, poseMotion.ts); its `resize` and `expand` run here
 *  as Перемещение in place of the spring (SPEC_MOTION_LEVELS.md, ОУ6, ОУ7). */
type MovingKind = Exclude<PeekMotionKind, "instant" | "rise" | "sink"> | "resize";

/** What a motion of the window in Minimal is for (SPEC_MOTION_LEVELS.md,
 *  ОУ2–ОУ5): the opening's rise; the hint's step and its way back; the
 *  leaving; the way back to the place from a leaving the same element's
 *  opening turned round. */
type PeekPosePurpose = "rise" | "nudge" | "sink" | "back";

/** Where the window is laid out: at its place over the right part, or over
 *  the whole right part as the full page stands, its line a pixel past each
 *  edge, where the right part cuts it (О17; the line inside the window's
 *  box would otherwise inset the element a pixel from the full page's). */
type PeekStance = "window" | "full";

/** The view the window's content stands in while the window moves: the
 *  window's, or the full page's on the way to it (О17, п. 5). The header
 *  shows the button of the view it is in. */
const PeekStanceContext = createContext<PeekStance>("window");

/** Whether a kind goes by the spring (Full's opening and closing). */
function springKind(kind: PeekMotionKind): kind is Exclude<MovingKind, "resize"> {
  return kind === "element" || kind === "center" || kind === "fade";
}

/** A movement under way. Its numbers live here, not in React state: every
 *  frame writes the page directly. */
interface PeekMotion {
  kind: MovingKind;
  slug: string;
  spring: PeekSpring;
  direction: "in" | "out";
  /** The frame time of the last frame written, the spring's clock. */
  last: number;
  /** The motion's own time in its present direction: the sum of the
   *  spring's steps, so the content's third follows the spring even when a
   *  frame was held up. */
  elapsed: number;
  contentStart: number;
  content: number;
  /** The share the element's riding parts show at (`peekRideOpacity`), and
   *  where it stood when the motion took its direction. */
  rideStart: number;
  ride: number;
  /** The element's frame, in the window's space (`element` only). */
  element: PeekRect | null;
  /** The pictures it carries, in the order they stand on the page. */
  flights: PeekFlight[];
  /** `resize`: the window's width at either end of the spring, 0 and 1;
   *  null, the end it goes to, follows the window's place. */
  widths: [number | null, number | null];
  /** The window's width at its end of an opening or a closing, centred at
   *  its place; null, its place's (a closing that cut a resize short starts
   *  from the width it had). */
  windowWidth: number | null;
  /** Minimal's move in place of the spring (ОУ6, ОУ7): the spring's
   *  position runs from `from` to its target over `ms` on the move curve,
   *  by `elapsed`; null on the spring. */
  glide: { from: number; ms: number } | null;
  frame: number | null;
}

/** The window's width, and the layout of the element in it, as the window's
 *  place decided last (О3, О8); null until the element told its content. */
interface PeekFrameLayout {
  layout: DetailLayoutMode;
  contentWidth: number;
  /** «Peek width» (elementView.ts): `fit`, no wider than the element; `fill`,
   *  `M` off every edge of the right part. */
  width: PeekWidth;
}

/** The window's widest, by CSS: `fill` none, `fit` the element's widest or,
 *  with the panel under the content, the content's (О3). */
function frameMaxWidth(frame: PeekFrameLayout | null, width: PeekWidth): string {
  if ((frame?.width ?? width) === "fill") return "none";
  return frame?.layout === "stacked" ? elementPeekStackedMaxWidth(frame.contentWidth) : ELEMENT_PEEK_MAX_WIDTH;
}

/** One picture a movement carries (О10, п. 3), in the window's space:
 *  from the element's place to the window's own frame for it (`fly`), or
 *  carried by the window's frame (`ride`, a gallery's tile with no picture
 *  of its own in the window). A gallery's tile carries its halves of the
 *  seams round it (`edges`). */
interface PeekFlight {
  kind: "fly" | "ride";
  from: PeekMediaPlace;
  /** The window's frame for it (`fly`). */
  to: PeekMediaPlace | null;
  /** Where it is laid out (null: the whole window). */
  laid: PeekRect | null;
  /** Where its picture is laid out in it, from its origin (null: over the
   *  whole of it). A `ride` is laid out as the element shows it, so it lands
   *  as the element draws it. */
  laidImage: PeekRect | null;
  /** The picture's own size: a `ride` covers the box the frame carries. */
  naturalWidth: number;
  naturalHeight: number;
  /** It fades under the content (no frame of its own in the window), or by
   *  the window's share (`ride`). */
  fades: "content" | "share" | null;
  edges: PeekTileEdge[];
  /** A `ride` held beside this flight, the gallery's main picture: it goes
   *  with it as one piece, offset and scaled as it is (О10, п. 3); with
   *  none, it rides the window's frame. */
  follows?: number;
  /** A `ride`'s picture keeps its own size at its clip's top left (the
   *  element's text, as the window's content does), not covering the clip. */
  fixed?: boolean;
  /** The element's line under its media where it runs along the bottom of
   *  this picture: its offset from the clip's bottom and its height. It
   *  goes with the picture, and is the element's: it fades as the element does. */
  underline: { offset: number; height: number } | null;
  /** The window's own picture it stands for, hidden while it rides over it. */
  hidden: HTMLElement | null;
}

/** What a flight shows on the page: its picture, its half seams in the
 *  seams' colour, and the window's original it is, by its address, kept
 *  for the closing. */
interface PeekFlyer {
  kind: PeekFlight["kind"];
  picture: PeekPicture | null;
  /** The element's own picture under the window's original it carries, drawn
   *  alike: a large original WebKit has not drawn yet in its first frame
   *  leaves the tile's picture showing, never the window's fill. */
  backing: PeekPicture | null;
  edges: number;
  seams: string | null;
  /** The colour of the element's line under its media, when the flight
   *  carries a part of it. */
  underline: string | null;
  laid: PeekRect | null;
  laidImage: PeekRect | null;
  original: string | null;
}

/** Waiting, before a movement, for the element to be whole. */
interface PeekPreparation {
  frame: number | null;
  /** The window's originals the movement carries, once decoded, by their
   *  addresses. */
  pictures: Map<string, PeekPicture>;
  /** How many are still decoding. */
  decoding: number;
}

/** The picture a movement carries: an `<img>` decoded before the start (the
 *  window's own original, so the end needs no swap), a copy of a gallery
 *  tile's picture, or a canvas drawn from what the element shows when the
 *  window has no picture of its own. */
interface PeekPicture {
  node: HTMLElement;
  naturalWidth: number;
  naturalHeight: number;
}

/** What stands on the page while the window moves. */
interface PeekMotionView {
  id: number;
  kind: MovingKind;
  elementRadius: number;
  windowRadius: number;
  fill: string;
}

/** The pieces a frame paint writes, gathered once per movement. */
interface PeekPieces {
  /** The frame's pieces, under and over the surface: pieces of one name
   *  move alike. */
  frame: { node: HTMLElement; piece: PeekFramePiece }[];
  weights: HTMLElement[];
  /** Each flight's clip, picture, half seams and line, by the motion's
   *  flights. */
  flights: ({
    clip: HTMLElement;
    image: HTMLElement | null;
    backing: HTMLElement | null;
    edges: HTMLElement[];
    underline: HTMLElement | null;
  } | null)[];
}

/** The longest side a canvas picture is drawn at, in device pixels. */
const MEDIA_CANVAS_MAX_PX = 2048;

/** How long, at rest, the carried picture waits for the window's own
 *  original to show under it before it goes anyway. */
const PICTURE_HANDOVER_MAX_MS = 1000;

/** The element's frame in the feed while the window stands for it (global.css,
 *  «Element peek»): one attribute on one node, no stylesheet change. */
const HIDDEN_ELEMENT_ATTRIBUTE = "data-element-peek-hidden";

/** A piece of the frame: moved by the spring, drawn in the window's own
 *  layer (thirty layers of their own cost WebKit a long frame to make and
 *  to drop, DESIGN_SYSTEM.md, «Слои композиции»). */
const FRAME_PIECE_CLASS = "pointer-events-none absolute origin-top-left transition-none";

/** The carried picture and its clip: large and moving, each on a layer for
 *  the movement only (they are on the page only while it lasts). */
const FLYER_CLASS = "pointer-events-none absolute origin-top-left will-change-transform transition-none";



/** What the motion writes moves only by the spring: no CSS transition of
 *  its own, the 0.01 ms one "Reduce motion" gives every node included
 *  (global.css), which would show each frame's value a frame late and the
 *  window's first frame at full opacity. */
const MOVED_CLASS = "transition-none";

/** On the root while a menu is on the page (openMenus.ts). */
const MENU_OPEN_ATTRIBUTE = "data-menu-open";

/** The scrim as the one target of the window's hover intent (О15). */
const SCRIM_TARGET = "element-peek-scrim";

/** The free band over the window stepped back (О15): from the right part's
 *  top to the stepped window's top, the window's top inset and the step's
 *  own way down, its scale taking half of what it takes from the window's
 *  height (the window is the right part's height less its top inset and
 *  `M` under it). The hint stands in its middle, across the right part,
 *  clear of the window. */
const HINT_BAND_STYLE: CSSProperties = {
  height: `calc(${Math.round((ELEMENT_PEEK_TOP_INSET_PX + ELEMENT_PEEK_NUDGE_OFFSET_PX) * 1e3) / 1e3}px + ${Math.round(((1 - ELEMENT_PEEK_NUDGE_SCALE) / 2) * 1e6) / 1e6} * (100% - ${ELEMENT_PEEK_TOP_INSET_PX + ELEMENT_PEEK_MARGIN_PX}px))`,
};

/** The frame under the window's surface: the shadow, the fill, the corners'
 *  fill. The element's fill gives way to the window's by the motion's share;
 *  of the two corner shapes the one that covers more lies on top and takes
 *  its own share, so every frame of a corner is one of the two shapes or
 *  between them (О10, п. 2). */
function PeekFrameUnder({ view, cut }: { view: PeekMotionView; cut: PeekFrameCut }) {
  const elementOnTop = view.elementRadius <= view.windowRadius;
  const shape = (owner: "element" | "window", corner: PeekFrameCorner, weighted: boolean) => (
    <div
      className={cn("absolute", MOVED_CLASS, owner === "window" && "bg-background")}
      style={{
        ...peekFrameCornerShapeStyle(corner, cut, owner === "element" ? view.elementRadius : view.windowRadius),
        ...(owner === "element" ? { background: view.fill } : null),
      }}
      data-peek-weight={weighted ? owner : undefined}
    />
  );
  return (
    <>
      <div
        className={cn(FRAME_PIECE_CLASS, "shadow-lg")}
        style={{ ...peekFramePieceStyle("shadow", cut), borderRadius: ELEMENT_PEEK_RADIUS_PX }}
        data-peek-piece="shadow"
        data-peek-weight="window"
      />
      <div className="pointer-events-none absolute inset-0" data-peek-fill="element">
        {(["bandAcross", "bandDown"] as const).map((piece) => (
          <div
            key={piece}
            className={FRAME_PIECE_CLASS}
            style={{ ...peekFramePieceStyle(piece, cut), background: view.fill }}
            data-peek-piece={piece}
          />
        ))}
      </div>
      <div className={cn("pointer-events-none absolute inset-0", MOVED_CLASS)} data-peek-fill="window" data-peek-weight="window">
        {(["bandAcross", "bandDown"] as const).map((piece) => (
          <div
            key={piece}
            className={cn(FRAME_PIECE_CLASS, "bg-background")}
            style={peekFramePieceStyle(piece, cut)}
            data-peek-piece={piece}
          />
        ))}
      </div>
      {PEEK_FRAME_CORNERS.map((corner) => (
        <div
          key={corner}
          className={cn(FRAME_PIECE_CLASS, "overflow-hidden")}
          style={peekFramePieceStyle(corner, cut)}
          data-peek-piece={corner}
        >
          {shape(elementOnTop ? "window" : "element", corner, false)}
          {shape(elementOnTop ? "element" : "window", corner, true)}
        </div>
      ))}
    </>
  );
}

/** The frame over the window's surface and the element's picture: the four
 *  lines and the corners' line, as the element's line lies over its picture.
 *  The full page has no line of its own: on the way to it the line goes by
 *  the window's share (О17, п. 1). */
function PeekFrameOver({ view, cut }: { view: PeekMotionView; cut: PeekFrameCut }) {
  const toFullPage = view.kind === "expand";
  return (
    <>
      {(["lineTop", "lineBottom", "lineLeft", "lineRight"] as const).map((piece) => (
        <div
          key={piece}
          className={cn(FRAME_PIECE_CLASS, "bg-border")}
          style={peekFramePieceStyle(piece, cut)}
          data-peek-piece={piece}
          data-peek-weight={toFullPage ? "window" : undefined}
        />
      ))}
      {PEEK_FRAME_CORNERS.map((corner) => (
        <div
          key={corner}
          className={cn(FRAME_PIECE_CLASS, "overflow-hidden")}
          style={peekFramePieceStyle(corner, cut)}
          data-peek-piece={corner}
        >
          {(toFullPage ? (["window"] as const) : (["element", "window"] as const)).map((owner) => (
            <div
              key={owner}
              className={cn("absolute border border-border", MOVED_CLASS)}
              style={peekFrameCornerShapeStyle(corner, cut, owner === "element" ? view.elementRadius : view.windowRadius)}
              data-peek-weight={owner}
            />
          ))}
        </div>
      ))}
    </>
  );
}

/**
 * The right part the element's window stands over (О3): the sides and the
 * bottom of the feed's area (`sides`, the page's `main`) and the top of the
 * page's top rows (`top`), so the rows over the feed lie under the window's
 * scrim while the sidebar and its own segment of the row stay clear. Laid
 * over the page shell, it reads the two boxes whenever either changes size,
 * in the frame they change (a ResizeObserver notifies before the frame is
 * painted): the sidebar's collapse and its edge's drag move it with them.
 * What lies past its edges is cut there. It tells the page its width as it
 * places itself, whether the window holds over it deciding the element's view
 * (О16). While the open element stands as the full page (`fullPage`) the area
 * lies under the page's top row, as the right part does, so the row heads the
 * element and in its glass look blurs it (SPEC_GLASS_ROW.md, СР3), and gives
 * the element the right part's box below the rows: its top
 * (`--element-peek-full-top`) and the rows' cover over it
 * (`--element-peek-full-cover`).
 */
export function ElementPeekArea({
  areaRef,
  top,
  sides,
  onWidth,
  fullPage = false,
  inert = false,
  children,
}: {
  areaRef: RefObject<HTMLDivElement | null>;
  top: HTMLElement | null;
  sides: RefObject<HTMLElement | null>;
  onWidth: (width: number) => void;
  /** The open element stands as the full page. */
  fullPage?: boolean;
  /** Out of reach, as the right part is under the sidebar over the feed
   *  (SPEC_NARROW_WINDOW.md, У6). */
  inert?: boolean;
  children: ReactNode;
}) {
  // Read at each placing: the page's callback may change between them.
  const onWidthRef = useRef(onWidth);
  onWidthRef.current = onWidth;
  useLayoutEffect(() => {
    const area = areaRef.current;
    const feed = sides.current;
    if (!area || !feed || !top) return undefined;
    const place = () => {
      const shell = area.offsetParent;
      if (!(shell instanceof HTMLElement)) return;
      const origin = shell.getBoundingClientRect();
      const rows = top.getBoundingClientRect();
      const box = feed.getBoundingClientRect();
      area.style.left = `${box.left - origin.left}px`;
      area.style.top = `${rows.top - origin.top}px`;
      area.style.width = `${box.width}px`;
      area.style.height = `${box.bottom - rows.top}px`;
      area.style.setProperty("--element-peek-full-top", `${box.top - rows.top}px`);
      area.style.setProperty("--element-peek-full-cover", getComputedStyle(feed).getPropertyValue("--top-row-cover") || "0px");
      onWidthRef.current(box.width);
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(feed);
    observer?.observe(top);
    window.addEventListener("resize", place);
    // A second row of the selection's commands deepens the rows' cover over
    // the right part without moving its box (SPEC_NARROW_WINDOW.md, У10).
    const shell = top.parentElement;
    const rows = shell && typeof MutationObserver !== "undefined" ? new MutationObserver(place) : null;
    if (shell) rows?.observe(shell, { attributes: true, attributeFilter: ["data-top-row"] });
    return () => {
      observer?.disconnect();
      rows?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [areaRef, sides, top]);
  return (
    <div
      ref={areaRef}
      // Over the page's top row while the window stands there, under it while
      // the element stands as the full page (glassRow.css: the row at 15).
      className={cn("pointer-events-none absolute overflow-hidden", fullPage ? "z-10" : "z-20")}
      inert={inert}
      data-element-peek-area=""
    >
      {children}
    </div>
  );
}

/** Draws `drawable` into a new canvas at its own size, no larger than
 *  `MEDIA_CANVAS_MAX_PX` on its longest side. */
function canvasPicture(drawable: CanvasImageSource, naturalWidth: number, naturalHeight: number): PeekPicture {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, MEDIA_CANVAS_MAX_PX / Math.max(naturalWidth, naturalHeight, 1));
  canvas.width = Math.max(1, Math.round(naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(naturalHeight * scale));
  canvas.getContext("2d")?.drawImage(drawable, 0, 0, canvas.width, canvas.height);
  return { node: canvas, naturalWidth, naturalHeight };
}

/** An `<img>` of `source`, decoded off the main thread; null when it cannot
 *  be. */
function decodedPicture(source: string): Promise<PeekPicture | null> {
  const image = new Image();
  image.decoding = "async";
  image.src = source;
  return image.decode().then(
    () => ({ node: image, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight }),
    () => null,
  );
}

/** The carried picture's box: where it lands, or the whole window. */
function flyerBox(laid: PeekRect | null): CSSProperties {
  return laid
    ? { left: laid.x, top: laid.y, width: laid.width, height: laid.height }
    : { inset: 0 };
}

/** The element's frame as a source, in the window's space. */
function sourcePlace(source: PeekSource, origin: { x: number; y: number }) {
  const gallery = source.gallery;
  const relative = (box: PeekRect) => relativePeekRect(box, origin);
  return {
    rect: relative(source.rect),
    media: source.media
      ? { clip: relative(source.media.clip), image: relative(source.media.image) }
      : null,
    gallery: gallery
      ? {
        ...gallery,
        clip: relative(gallery.clip),
        tiles: gallery.tiles.map((tile) => ({ ...tile, clip: relative(tile.clip), image: relative(tile.image) })),
      }
      : null,
    underline: source.underline ? { ...source.underline, y: source.underline.y - origin.y } : null,
    text: source.text ? { node: source.text.node, rect: relative(source.text.rect) } : null,
  };
}

/** The window's originals the flights carry, by their addresses. */
function carriedOriginals(flyers: readonly PeekFlyer[]): Map<string, PeekPicture> {
  const kept = new Map<string, PeekPicture>();
  for (const flyer of flyers) if (flyer.original && flyer.picture) kept.set(flyer.original, flyer.picture);
  return kept;
}

/** The address of a window media frame's original picture. */
/** The header on the way between the window and the full page (О9, О17).
 *  The element under it stands in the layout of the view the way goes to and
 *  is clipped by the window's edges; the header is the window's own frame and
 *  goes with its edges instead. It spans the full page's width, so its fill
 *  and line reach every edge the window has on the way, and its name keeps to
 *  the window's left edge and its buttons to the right one. In the last frame
 *  to the full page they stand where the full page's top row shows them; in
 *  the first frame back they stand where it showed them. Only the name's and
 *  the buttons' `transform` moves; the header's width is laid out when the
 *  way starts or turns. `null` puts it back as at rest. */
function writeHeaderEdges(
  content: HTMLElement,
  way: { laid: PeekRect; full: PeekRect; shown: PeekRect } | null,
) {
  const header = content.querySelector<HTMLElement>("[data-element-peek-plate]");
  if (!header) return;
  const start = header.querySelector<HTMLElement>("[data-element-peek-plate-start]");
  const end = header.querySelector<HTMLElement>("[data-element-peek-plate-end]");
  const margin = (px: number) => (way ? `${px}px` : "");
  const left = margin(way ? way.full.x - way.laid.x : 0);
  const right = margin(way ? way.laid.x + way.laid.width - (way.full.x + way.full.width) : 0);
  if (header.style.marginLeft !== left) header.style.marginLeft = left;
  if (header.style.marginRight !== right) header.style.marginRight = right;
  if (start) start.style.transform = way ? `translateX(${way.shown.x - way.full.x}px)` : "";
  if (end) {
    end.style.transform = way
      ? `translateX(${way.shown.x + way.shown.width - (way.full.x + way.full.width)}px)`
      : "";
  }
}

function originalOf(frame: HTMLElement | null): string | null {
  const original = frame?.querySelector<HTMLImageElement>("img:not([data-detail-preview-backing])");
  return original ? original.currentSrc || original.src || null : null;
}

/** The open element's window over the right part. */
export function ElementPeek({ element, view: elementView, opening, exit, placeReady = true, areaRef, onClose, onReopen, onHandOver, children }: ElementPeekProps) {
  // The element the window shows: the open one, and the last one while the
  // window leaves.
  const [held, setHeld] = useState<PeekElement | null>(element);
  // Where the window is laid out (О17): at its place, or over the whole right
  // part, as the full page stands.
  const [stance, setStance] = useState<PeekStance>(element !== null && elementView === "full" ? "full" : "window");
  // The element stands as the full page: no window's frame, no scrim, under
  // the page's top row (О17, п. 2). An element opened in the full page's view
  // stands so from its first commit.
  const [fullPage, setFullPage] = useState(element !== null && elementView === "full");
  const fullPageRef = useRef(fullPage);
  fullPageRef.current = fullPage;
  if (element && element !== held) {
    if (held === null && elementView === "full") {
      setStance("full");
      setFullPage(true);
    }
    setHeld(element);
  }
  const [view, setView] = useState<PeekMotionView | null>(null);
  const [flyer, setFlyer] = useState<{
    id: number;
    flights: PeekFlyer[];
  } | null>(null);
  const flyerRef = useRef<PeekFlyer[]>([]);
  flyerRef.current = flyer?.flights ?? [];
  const [closing, setClosing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  // Whether the content takes the page's renders: not while the window moves.
  const [live, setLive] = useState(true);
  const motionRef = useRef<PeekMotion | null>(null);
  const preparationRef = useRef<PeekPreparation | null>(null);
  const openedAsRef = useRef<PeekMotionKind>("instant");
  const viewIdRef = useRef(0);
  const piecesRef = useRef<PeekPieces | null>(null);
  const previousRef = useRef<string | null>(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const hiddenElementRef = useRef<HTMLElement | null>(null);
  const handoverRef = useRef<number | null>(null);
  // The window's originals an opening carried, kept decoded for the
  // closing, by their addresses.
  const restPicturesRef = useRef<Map<string, PeekPicture>>(new Map());
  const scrimRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const flightClipsRef = useRef<(HTMLDivElement | null)[]>([]);
  const flightEdgesRef = useRef<(HTMLDivElement | null)[][]>([]);
  const flightLinesRef = useRef<(HTMLDivElement | null)[]>([]);
  const viewRef = useRef<PeekMotionView | null>(null);
  viewRef.current = view;
  const exitRef = useRef(exit);
  exitRef.current = exit;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onHandOverRef = useRef(onHandOver);
  onHandOverRef.current = onHandOver;
  // An unseen box always laid out at the window's place, which the way to
  // and from the full page reads in every frame: the right part may change
  // under it as it goes (О4, О16).
  const placeProbeRef = useRef<HTMLDivElement>(null);
  // `settleFull`, for the callbacks made before it.
  const settleFullRef = useRef<() => void>(() => undefined);
  const heldRef = useRef(held);
  heldRef.current = held;
  const closingRef = useRef(closing);
  closingRef.current = closing;

  // The window's width and the element's layout in it (О3, О8): decided by the
  // window's place and the content the element told of, applied at once while
  // the window is unseen, carried by the spring once it shows.
  const [frameLayout, setFrameLayout] = useState<PeekFrameLayout | null>(null);
  const peekWidth = usePeekWidth();
  const peekWidthRef = useRef(peekWidth);
  peekWidthRef.current = peekWidth;
  const frameLayoutRef = useRef<PeekFrameLayout | null>(null);
  // What the element told, which element told it and when: an opening waits for
  // its own element's word and a frame past it.
  const frameContentRef = useRef<{ width: number; pad: number; slug: string; at: number } | null>(null);
  const areaWidthRef = useRef(0);
  const evaluateFrameRef = useRef<() => void>(() => undefined);
  const reportFrame = useCallback((contentWidth: number, padPx: number) => {
    const current = frameContentRef.current;
    const slug = heldRef.current?.slug ?? "";
    if (current && current.width === contentWidth && current.pad === padPx && current.slug === slug) return;
    frameContentRef.current = { width: contentWidth, pad: padPx, slug, at: performance.now() };
    // Told from the element's commit: decided once it is over.
    queueMicrotask(() => evaluateFrameRef.current());
  }, []);
  const detailFrame = useMemo<DetailFrame>(
    () => ({ layout: frameLayout?.layout ?? null, report: reportFrame, fullPage: stance === "full", ownSurface: fullPage }),
    [frameLayout?.layout, reportFrame, stance, fullPage],
  );

  // О15: the pointer resting on the scrim round the window steps the window
  // back, as an element about to be swept down, and a hint shows over it. The
  // step has its own spring (the window's, «Величины») and moves the whole
  // window as one, by a transform of its own round the frame's pieces; a
  // movement under way carries it in its own share, so a closing goes on
  // from where the stepped window stands and lands on the element all the same.
  const nudgeRef = useRef<HTMLDivElement>(null);
  const nudgeSpringRef = useRef<{ spring: PeekSpring; last: number; frame: number | null }>({
    spring: { position: 0, velocity: 0, target: 0 },
    last: 0,
    frame: null,
  });
  const pointerOnScrimRef = useRef(false);
  // The pointer heads down toward the window, and a menu is open (О15).
  const towardWindowRef = useRef(false);
  const menuOpenRef = useRef(false);
  // The step is on: it holds while the pointer stays on the band, whatever
  // way and however fast it goes there (О15).
  const steppedRef = useRef(false);
  const recheckPointerRef = useRef<() => void>(() => undefined);
  // The pointer attends to the scrim (SPEC_ELEMENT_STATES.md, С7.2): a slow
  // pointer there, at once, not one crossing it on its way.
  const attendedRef = useRef(false);
  const scrimIntent = useHoverIntent((state) => {
    const attended = state.slow === SCRIM_TARGET;
    if (attended === attendedRef.current) return;
    attendedRef.current = attended;
    updateNudgeRef.current();
  });
  // Escape is held down: the closing it brings is at once (О11).
  const escapedRef = useRef(false);
  const updateNudgeRef = useRef<() => void>(() => undefined);
  const [hintShown, setHintShown] = useState(false);
  // О11: the element the window grew out of has no place on screen as the
  // window closes; it leaves as a dialog does.
  const [leavingAsDialog, setLeavingAsDialog] = useState(false);
  // О11: the collection or the view changed under the window; it fades down
  // over the new place, which answers from the start. How it leaves (by the
  // level and whether a key changed the place, SPEC_MOTION_LEVELS.md, ОУ1),
  // whether its leaving began, Full's two animations, and the movement it
  // cut short, whose hidden frames stay hidden until it ends.
  const [switching, setSwitching] = useState(false);
  const switchExitRef = useRef<{
    kind: PeekSwitchExitKind;
    started: boolean;
    animations: Animation[];
    cut: PeekMotion | null;
  } | null>(null);

  // The gate the element's own work goes through (detailMotionGate.ts): open
  // while the window prepares and rests, holding while it moves.
  const gateStateRef = useRef({ moving: false, queue: [] as (() => void)[], pending: 0, settledAt: 0 });
  const gate = useMemo<DetailMotionGate>(() => ({
    defer(update) {
      const state = gateStateRef.current;
      if (state.moving) state.queue.push(update);
      else update();
    },
    track(work) {
      const state = gateStateRef.current;
      state.pending += 1;
      const done = () => {
        state.pending -= 1;
        state.settledAt = performance.now();
      };
      work.then(done, done);
      return work;
    },
  }), []);
  const holdGate = () => {
    gateStateRef.current.moving = true;
  };
  const releaseGate = useCallback(() => {
    const state = gateStateRef.current;
    state.moving = false;
    for (const update of state.queue.splice(0)) update();
  }, []);

  // The content stands still while the window moves: the page's renders
  // reach it while it prepares and once it rests.
  const content = useMemo(() => (held ? children(held) : null), [children, held]);
  const shownContentRef = useRef<ReactNode>(content);
  if (element && live) shownContentRef.current = content;

  const hideElement = (slug: string | null) => {
    hiddenElementRef.current?.removeAttribute(HIDDEN_ELEMENT_ATTRIBUTE);
    hiddenElementRef.current = null;
    setPeekHiddenSlug(slug);
    if (slug === null) return;
    const node = document.querySelector<HTMLElement>(feedElementSelector(slug));
    node?.setAttribute(HIDDEN_ELEMENT_ATTRIBUTE, "");
    hiddenElementRef.current = node;
  };

  const restoreHiddenFrame = (motion: PeekMotion | null) => {
    for (const flight of motion?.flights ?? []) if (flight.hidden) flight.hidden.style.visibility = "";
  };

  /** Back to the plain surface's place: no transform, no fade. */
  const clearMotion = useCallback(() => {
    for (const node of [scrimRef.current, anchorRef.current, surfaceRef.current, contentRef.current]) {
      if (!node) continue;
      node.style.transform = "";
      node.style.opacity = "";
    }
    if (contentRef.current) writeHeaderEdges(contentRef.current, null);
  }, []);

  /** The window's step back as it is now: its own spring's share, carried
   *  by a movement under way (an opening or a closing is the window's way
   *  to and from its place, `p`), on a layer only while it moves. */
  const writeNudge = useCallback(() => {
    const wrap = nudgeRef.current;
    if (!wrap) return;
    const motion = motionRef.current;
    const carried = motion && motion.kind !== "resize" ? clampUnit(motion.spring.position) : 1;
    const nudge = nudgeSpringRef.current;
    const transform = peekNudgeTransform(nudge.spring.position * carried);
    wrap.style.transform = transform;
    wrap.style.willChange = transform !== "" && (nudge.frame !== null || (motion !== null && motion.kind !== "resize"))
      ? "transform"
      : "";
  }, []);

  const stepNudge = useCallback((now: number) => {
    const nudge = nudgeSpringRef.current;
    // One frame at most, as the window's own movement (О12).
    const step = Math.min(ELEMENT_PEEK_FRAME_STEP_MS, Math.max(0, now - nudge.last));
    nudge.last = now;
    nudge.spring = stepPeekSpring(nudge.spring, step);
    if (peekSpringSettled(nudge.spring)) {
      nudge.spring = { position: nudge.spring.target, velocity: 0, target: nudge.spring.target };
      nudge.frame = null;
    } else {
      nudge.frame = requestAnimationFrame(stepNudge);
    }
    writeNudge();
  }, [writeNudge]);

  /** Sends the step back toward `target` from where it is, keeping its
   *  speed (О12). */
  const aimNudge = useCallback((target: 0 | 1) => {
    const nudge = nudgeSpringRef.current;
    if (nudge.spring.target === target) return;
    nudge.spring = { ...nudge.spring, target };
    if (nudge.frame === null) {
      nudge.last = performance.now();
      nudge.frame = requestAnimationFrame(stepNudge);
    }
  }, [stepNudge]);

  /** The step back at once at `position`, still. */
  const resetNudge = useCallback(() => {
    const nudge = nudgeSpringRef.current;
    if (nudge.frame !== null) cancelAnimationFrame(nudge.frame);
    nudge.frame = null;
    nudge.spring = { position: 0, velocity: 0, target: 0 };
    writeNudge();
  }, [writeNudge]);

  // Minimal (SPEC_MOTION_LEVELS.md, ОУ2–ОУ5): the window rises into place,
  // steps back for the hint and sinks away as one value of one node, the
  // wrapper the spring's step moves in Full, its scrim at the window's
  // opacity. Every motion starts from where the window stands, so a press in
  // the step goes on down the same straight line with no jump and no stop
  // (ОУ4).
  const [poseRunner] = useState(() => createPoseRunner<PeekPosePurpose>());
  // The element whose window leaves by its × or a press on the scrim: only its
  // own opening turns the leaving round (ОУ5).
  const leavingSlugRef = useRef<string | null>(null);
  const poseTargets = (): PoseTargets => ({ parts: [nudgeRef.current], scrim: scrimRef.current });

  /** Back to the plain surface: no transform, no layer. */
  const clearInline = useCallback(() => {
    clearMotion();
    for (const node of [anchorRef.current, surfaceRef.current, contentRef.current]) {
      if (node) node.style.willChange = "";
    }
  }, [clearMotion]);

  const stopLoop = (motion: PeekMotion | null) => {
    if (motion?.frame != null) cancelAnimationFrame(motion.frame);
    if (motion) motion.frame = null;
  };

  const cancelPreparation = () => {
    const preparation = preparationRef.current;
    if (preparation?.frame != null) cancelAnimationFrame(preparation.frame);
    preparationRef.current = null;
  };

  // The frame the carried picture covers until it hands over.
  const handoverFrameRef = useRef<PeekMotion | null>(null);
  const cancelHandover = () => {
    if (handoverRef.current !== null) cancelAnimationFrame(handoverRef.current);
    handoverRef.current = null;
    restoreHiddenFrame(handoverFrameRef.current);
    handoverFrameRef.current = null;
  };

  /** The window's place, from the size its observer heard. */
  const laid = (): PeekRect => ({ x: 0, y: 0, ...sizeRef.current });


  /** The window's own picture, where it stands in the window's space: read
   *  once, when a movement starts. */
  const readWindowMedia = useCallback((): { frame: HTMLElement; place: PeekMediaPlace } | null => {
    const contentNode = contentRef.current;
    const frame = contentNode ? detailPeekMediaFrame(contentNode) : null;
    if (!contentNode || !frame) return null;
    // The content and its picture move together, unscaled: their difference
    // is the picture's place in the content, which starts inside the line.
    const contentBox = rectOf(contentNode);
    // Both stand in the window stepped back (О15): their difference is
    // scaled by the step's scale, taken out here.
    const scale = 1 - (1 - ELEMENT_PEEK_NUDGE_SCALE) * nudgeSpringRef.current.spring.position;
    const frameBox = rectOf(frame);
    const image = {
      x: (frameBox.x - contentBox.x) / scale + 1,
      y: (frameBox.y - contentBox.y) / scale + 1,
      width: frameBox.width / scale,
      height: frameBox.height / scale,
    };
    const { width, height } = sizeRef.current;
    const interior = { x: 1, y: 1, width: width - 2, height: height - 2 };
    return { frame, place: { clip: intersectPeekRect(image, interior), image } };
  }, []);

  /** Every media frame of the open element where it stands in the window's
   *  space, read once, when a movement starts: the part the window shows
   *  of it now (inside the window and the content's scroll), and its
   *  original's address. */
  const readWindowFrames = useCallback(() => {
    const contentNode = contentRef.current;
    if (!contentNode) return [];
    const contentBox = rectOf(contentNode);
    // As `readWindowMedia`: the step's scale taken out.
    const scale = 1 - (1 - ELEMENT_PEEK_NUDGE_SCALE) * nudgeSpringRef.current.spring.position;
    const inWindow = (box: PeekRect): PeekRect => ({
      x: (box.x - contentBox.x) / scale + 1,
      y: (box.y - contentBox.y) / scale + 1,
      width: box.width / scale,
      height: box.height / scale,
    });
    const { width, height } = sizeRef.current;
    const interior = { x: 1, y: 1, width: width - 2, height: height - 2 };
    return detailPeekMediaFrames(contentNode).map(({ frame, source }) => {
      const image = inWindow(rectOf(frame));
      let seen = interior;
      for (let node = frame.parentElement; node && node !== contentNode; node = node.parentElement) {
        if (getComputedStyle(node).overflowY !== "visible") seen = intersectPeekRect(seen, inWindow(rectOf(node)));
      }
      const clip = intersectPeekRect(image, seen);
      return { frame, source, place: { clip, image }, shown: clip.width > 0 && clip.height > 0, original: originalOf(frame) };
    });
  }, []);

  /** The ends of the way to and from the full page in the window's own
   *  space, as they stand this frame (О17): the right part with the window's
   *  line a pixel past each edge (`full`), and the window's place, read
   *  from the unseen box laid out there (`window`); and the window's own
   *  box as it is laid out now (`laid`), read here rather than heard: a
   *  change of stance made in a commit lands after the commit that asked
   *  for it, and the frame painted after it must be laid by it. */
  const expandEnds = useCallback((): { laid: PeekRect; full: PeekRect; window: PeekRect } | null => {
    const anchor = anchorRef.current;
    const probe = placeProbeRef.current;
    // The window's own root over the right part, which both boxes stand in.
    const root = anchor?.parentElement;
    if (!anchor || !probe || !root) return null;
    const x = anchor.offsetLeft;
    const y = anchor.offsetTop;
    return {
      laid: { x: 0, y: 0, width: anchor.offsetWidth, height: anchor.offsetHeight },
      full: {
        x: -FRAME_LINE_PX - x,
        y: -FRAME_LINE_PX - y,
        width: root.clientWidth + 2 * FRAME_LINE_PX,
        height: root.clientHeight + 2 * FRAME_LINE_PX,
      },
      window: { x: probe.offsetLeft - x, y: probe.offsetTop - y, width: probe.offsetWidth, height: probe.offsetHeight },
    };
  }, []);

  /** Writes one frame of the movement. */
  const paint = useCallback(() => {
    const motion = motionRef.current;
    const anchor = anchorRef.current;
    const scrim = scrimRef.current;
    const surface = surfaceRef.current;
    const contentNode = contentRef.current;
    const pieces = piecesRef.current;
    if (!motion || !anchor || !scrim || !surface || !contentNode || !pieces) return;
    // The way to and from the full page reads the window's place and the
    // right part's as they stand this frame, before anything is written.
    const fullPageWay = motion.kind === "expand" ? expandEnds() : null;
    if (motion.kind === "expand" && !fullPageWay) return;
    writeNudge();
    const place = fullPageWay ? fullPageWay.laid : laid();
    let shown: PeekRect;
    // The window's share: of the element's corner and fill against its own, of
    // the shadow, of the picture's way.
    let p: number;
    if (fullPageWay) {
      // Between the full page (0) and the window's place (1): the edges move,
      // the corner, the line, the shadow and the scrim go by the share, the
      // window itself never fades (О17).
      p = clampUnit(motion.spring.position);
      scrim.style.opacity = String(p);
      anchor.style.opacity = "1";
      shown = lerpPeekRect(fullPageWay.full, fullPageWay.window, p);
    } else if (motion.kind === "resize") {
      // The window alone, at its place: its width only moves. Unclamped: a
      // turn that carries speed against the new target goes on a little
      // past where it turned before it comes back (О12).
      const [from, to] = motion.widths;
      shown = centredPeekRect(place, lerp(from ?? place.width, to ?? place.width, motion.spring.position));
      p = 1;
    } else {
      p = clampUnit(motion.spring.position);
      scrim.style.opacity = String(p);
      if (motion.kind === "fade") {
        anchor.style.opacity = String(p);
        return;
      }
      anchor.style.opacity = motion.kind === "center" ? String(p) : "1";
      const end = motion.windowWidth === null ? place : centredPeekRect(place, motion.windowWidth);
      const from = motion.kind === "center" || !motion.element ? centerPeekRect(end, ELEMENT_PEEK_CENTER_SCALE) : motion.element;
      shown = lerpPeekRect(from, end, p);
    }
    const currentView = viewRef.current;
    if (!currentView) return;
    const transforms = peekFrameTransforms(place, shown, peekFrameCut(currentView.elementRadius, currentView.windowRadius));
    for (const { node, piece } of pieces.frame) node.style.transform = transforms[piece];
    for (const node of pieces.weights) {
      node.style.opacity = String(node.dataset.peekWeight === "element" ? 1 - p : p);
    }
    const surfaceTransforms = peekSurfaceTransforms(place, shown, fullPageWay ? "top" : "centre");
    surface.style.transform = surfaceTransforms.surface;
    contentNode.style.transform = surfaceTransforms.content;
    if (fullPageWay) writeHeaderEdges(contentNode, { laid: fullPageWay.laid, full: fullPageWay.full, shown });
    contentNode.style.opacity = String(motion.kind === "element" ? motion.content : 1);
    const element = motion.element;
    motion.flights.forEach((flight, index) => {
      const piece = pieces.flights[index];
      if (!piece || !element) return;
      let clip: PeekRect;
      let image: PeekRect;
      // Its whole box before the frame cuts it: its seams go by it.
      let whole: PeekRect;
      if (flight.to) {
        clip = lerpPeekRect(flight.from.clip, flight.to.clip, p);
        image = lerpPeekRect(flight.from.image, flight.to.image, p);
        whole = clip;
      } else {
        // Carried beside the gallery's main picture as one piece with it, or
        // by the frame, stretched as it is, and inside the frame; its
        // picture is not stretched, and covers the box it is carried in
        // (О10, п. 3).
        const lead = flight.follows !== undefined ? motion.flights[flight.follows] : undefined;
        whole = lead?.to
          ? carriedPeekRect(lead.from.clip, lerpPeekRect(lead.from.clip, lead.to.clip, p), flight.from.clip)
          : carriedPeekRect(element, shown, flight.from.clip);
        clip = intersectPeekRect(whole, shown);
        image = flight.fixed
          ? { x: whole.x, y: whole.y, width: flight.from.image.width, height: flight.from.image.height }
          : carriedPeekImage(flight.from, whole);
      }
      const media = flight.laidImage
        ? peekLaidMediaTransforms(flight.laid ?? place, flight.laidImage, clip, image)
        : peekMediaTransforms(flight.laid ?? place, clip, image);
      piece.clip.style.transform = media.clip;
      if (piece.image) piece.image.style.transform = media.image;
      if (piece.backing) piece.backing.style.transform = media.image;
      const opacity = String(flight.fades === "content" ? 1 - motion.content : flight.fades === "share" ? motion.ride : 1);
      piece.clip.style.opacity = opacity;
      // Its halves of the seams stand at its sides, their own width on
      // screen however far the tile is scaled.
      const pixelBox = (node: HTMLElement, box: PeekRect) => {
        node.style.transform = `translate(${box.x}px, ${box.y}px) scale(${box.width}, ${box.height})`;
      };
      peekTileEdgeRects(whole, flight.edges, flight.from.clip).forEach((box, edge) => {
        const node = piece.edges[edge];
        if (!node) return;
        // Inside the frame, as the tile is.
        pixelBox(node, intersectPeekRect(box, shown));
        node.style.opacity = opacity;
      });
      if (piece.underline && flight.underline) {
        // Across the picture and its half seams, its own height on screen.
        const side = (name: PeekTileEdge["side"]) => flight.edges.find((edge) => edge.side === name)?.width ?? 0;
        pixelBox(piece.underline, intersectPeekRect({
          x: whole.x - side("left"),
          y: whole.y + whole.height + flight.underline.offset,
          width: whole.width + side("left") + side("right"),
          height: flight.underline.height,
        }, shown));
        piece.underline.style.opacity = flight.fades === "share" ? opacity : String(1 - p);
      }
    });
  }, [expandEnds, writeNudge]);

  /** At rest the carried picture goes once the window's own original shows
   *  under it, so the end needs no swap; the window's frame shows again.
   *  One change a frame, and the window's layers go last, the frame after
   *  the carried picture: a frame that takes the layers apart while the
   *  carried picture is on the page shows the picture's place blank in
   *  WebKit. */
  const handOverPicture = useCallback((motion: PeekMotion, since: number) => {
    cancelHandover();
    handoverFrameRef.current = motion;
    const dropLayers = () => {
      handoverRef.current = null;
      clearInline();
      // What the window's place decided while it moved lands now, and the
      // pointer resting on the scrim steps the window back now (О15).
      evaluateFrameRef.current();
      updateNudgeRef.current();
    };
    const dropPicture = () => {
      handoverRef.current = null;
      handoverFrameRef.current = null;
      // A resize carries no picture: the opening's stay kept.
      if (flyerRef.current.length > 0) restPicturesRef.current = carriedOriginals(flyerRef.current);
      flushSync(() => setFlyer(null));
      handoverRef.current = requestAnimationFrame(dropLayers);
    };
    const step = (now: number) => {
      handoverRef.current = null;
      // Every picture stood for: each of the window's own shows under its own.
      const shown = motion.flights.every((flight) => {
        const original = flight.hidden?.querySelector<HTMLImageElement>("img:not([data-detail-preview-backing])") ?? null;
        return !original || (original.complete && original.naturalWidth > 0 && original.style.opacity !== "0");
      });
      if (!shown && now - since < PICTURE_HANDOVER_MAX_MS) {
        handoverRef.current = requestAnimationFrame(step);
        return;
      }
      restoreHiddenFrame(motion);
      handoverRef.current = requestAnimationFrame(dropPicture);
    };
    handoverRef.current = requestAnimationFrame(step);
  }, [clearInline]);

  /** The movement's last frame was written. Opened, the window rests: the
   *  element's late work lands a frame later, the frame's pieces go the frame
   *  after (never in the frame the movement stops), the carried picture once
   *  the window's own shows, the window's layers last. Closed, it stays one
   *  frame exactly on the element (О11, п. 4), the element shows under it the
   *  next frame, and the window goes the frame after (О14). */
  const finish = useCallback((motion: PeekMotion) => {
    // At the full page: its last frame lies exactly on it; the frame after,
    // the window's frame gives way to the full page's, in one commit
    // (О17, п. 2).
    if (motion.kind === "expand" && motion.spring.target === 0) {
      motion.frame = requestAnimationFrame(() => {
        motion.frame = null;
        if (motionRef.current !== motion) return;
        flushSync(() => settleFullRef.current());
      });
      return;
    }
    if (motion.kind === "resize") {
      motion.frame = requestAnimationFrame((now) => {
        motion.frame = null;
        if (motionRef.current !== motion) return;
        motionRef.current = null;
        flushSync(() => setView(null));
        clearMotion();
        handOverPicture(motion, now);
      });
      return;
    }
    if (motion.spring.target === 1) {
      motion.frame = requestAnimationFrame(() => {
        motion.frame = requestAnimationFrame((now) => {
          motion.frame = null;
          if (motionRef.current !== motion) return;
          motionRef.current = null;
          flushSync(() => setView(null));
          clearMotion();
          handOverPicture(motion, now);
        });
        if (motionRef.current !== motion) return;
        releaseGate();
        setLive(true);
      });
      return;
    }
    // The element shows again a frame before the window leaves, under the
    // window lying exactly on it, so its layer is drawn before the window
    // uncovers it: shown in the frame the window left, a gallery's seams
    // flashed dark for a frame in the app. The window and its scrim then
    // leave the page with
    // their last frame's styles on them, since a frame painted after they
    // were cleared would show the window whole and the right part blurred.
    motion.frame = requestAnimationFrame(() => {
      motion.frame = null;
      if (motionRef.current !== motion) return;
      hideElement(null);
      motion.frame = requestAnimationFrame(() => {
        motion.frame = null;
        if (motionRef.current !== motion) return;
        motionRef.current = null;
        restPicturesRef.current = new Map();
        releaseGate();
        flushSync(() => {
          setView(null);
          setFlyer(null);
          setHeld(null);
          setClosing(false);
          setLive(true);
        });
      });
    });
    // `hideElement` reads only refs and the store.
  }, [clearMotion, handOverPicture, releaseGate]);

  const tick = useCallback((now: number) => {
    const motion = motionRef.current;
    if (!motion) return;
    // One frame at most: a frame held up slows the window, never jumps it.
    const step = Math.min(ELEMENT_PEEK_FRAME_STEP_MS, Math.max(0, now - motion.last));
    motion.last = now;
    const glide = motion.glide;
    if (glide) {
      // Minimal: Перемещение's time on the move curve in place of the
      // spring, from where the window stood (ОУ6, ОУ7).
      motion.elapsed += step;
      const share = glide.ms > 0 ? clampUnit(motion.elapsed / glide.ms) : 1;
      motion.spring = { position: lerp(glide.from, motion.spring.target, peekMoveEase(share)), velocity: 0, target: motion.spring.target };
    } else {
      motion.spring = stepPeekSpring(motion.spring, step);
      motion.elapsed += step;
    }
    motion.ride = peekRideOpacity(motion.direction, motion.elapsed, motion.rideStart);
    motion.content = motion.kind === "element"
      ? peekContentOpacity(motion.direction, motion.elapsed, motion.contentStart)
      : 1;
    const settled = glide ? motion.elapsed >= glide.ms : peekSpringSettled(motion.spring);
    if (settled) {
      motion.spring = { position: motion.spring.target, velocity: 0, target: motion.spring.target };
      motion.content = motion.spring.target;
      motion.ride = 1 - motion.spring.target;
    }
    paint();
    if (settled) {
      finish(motion);
      return;
    }
    motion.frame = requestAnimationFrame(tick);
  }, [finish, paint]);

  /** The window's own corner, from its surface. */
  const readWindowRadius = () => {
    const surface = surfaceRef.current;
    return surface ? Number.parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0 : 0;
  };

  /** What a movement of `kind` from `source` puts on the page. */
  const viewFor = (kind: MovingKind, source: PeekSource | null, windowRadius: number): Omit<PeekMotionView, "id"> => ({
    kind,
    elementRadius: source?.radius ?? windowRadius,
    windowRadius,
    fill: source?.fill ?? "var(--background)",
  });

  /** Gathers the movement's pieces on the page and writes the movement's
   *  frame, before the browser paints it (the first frame is the element
   *  itself, О10, п. 1). */
  const gatherAndPaint = useCallback(() => {
    const anchor = anchorRef.current;
    const flights = flyerRef.current.map((flight, index) => {
      const clip = flightClipsRef.current[index];
      if (!clip) return null;
      const node = flight.picture?.node ?? null;
      const backing = flight.backing?.node ?? null;
      if (node && clip.lastChild !== node) {
        const box = flight.laidImage;
        for (const picture of [backing, node]) {
          if (!picture) continue;
          picture.className = cn(FLYER_CLASS, !box && "inset-0 size-full");
          // Wider than its clip, as the element's picture is: no clamp to it.
          if (box) Object.assign(picture.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, maxWidth: "none", maxHeight: "none" });
        }
        node.setAttribute("data-peek-media", "");
        clip.replaceChildren(...(backing ? [backing, node] : [node]));
      }
      const edges = (flightEdgesRef.current[index] ?? []).slice(0, flight.edges).filter((edge): edge is HTMLDivElement => edge !== null);
      return { clip, image: node, backing, edges, underline: flight.underline ? flightLinesRef.current[index] ?? null : null };
    });
    if (!anchor) {
      piecesRef.current = null;
      return;
    }
    const frame: PeekPieces["frame"] = [];
    for (const node of anchor.querySelectorAll<HTMLElement>("[data-peek-piece]")) {
      const piece = PEEK_FRAME_PIECES.find((candidate) => candidate === node.dataset.peekPiece);
      if (piece) frame.push({ node, piece });
    }
    piecesRef.current = {
      frame,
      weights: [...anchor.querySelectorAll<HTMLElement>("[data-peek-weight]")],
      flights,
    };
    const motion = motionRef.current;
    if (!motion) return;
    const surface = surfaceRef.current;
    const contentNode = contentRef.current;
    if (motion.kind !== "fade" && surface && contentNode) {
      surface.style.willChange = "transform";
      contentNode.style.willChange = "transform, opacity";
    }
    anchor.style.willChange = "opacity";
    paint();
    if (motion.frame === null) motion.frame = requestAnimationFrame(tick);
  }, [paint, tick]);

  /** Sets a movement going from where `spring` is, in the frame at `now`:
   *  its ends are measured here, once, and its first frame is written before
   *  this frame is painted. `pictures` are the window's originals decoded
   *  for it to carry for an element, by their addresses. */
  const start = useCallback((
    kind: MovingKind,
    slug: string,
    spring: PeekSpring,
    contentStart: number,
    source: PeekSource | null,
    pictures: ReadonlyMap<string, PeekPicture>,
    now: number,
    windowWidth: number | null = null,
  ) => {
    const anchor = anchorRef.current;
    const surface = surfaceRef.current;
    if (!anchor || !surface) return;
    const previous = motionRef.current;
    stopLoop(previous);
    restoreHiddenFrame(previous);
    const box = rectOf(anchor);
    const place = kind === "element" && source ? sourcePlace(source, box) : null;
    const flights: PeekFlight[] = [];
    const flyers: PeekFlyer[] = [];
    const used = new Set<PeekPicture>();
    const original = (address: string | null) => {
      const picture = address ? pictures.get(address) : undefined;
      if (!picture || used.has(picture)) return null;
      used.add(picture);
      return picture;
    };
    // The element's line under its media, where it runs along the bottom of a
    // picture's part: within the seam's reach of it.
    const underlineOf = (clip: PeekRect) => {
      const line = place?.underline;
      if (!line) return null;
      const offset = line.y - (clip.y + clip.height);
      return Math.abs(offset) <= 2 ? { offset, height: line.height } : null;
    };
    // The element's title and text go with its main picture as one piece with
    // it (with no picture, with the frame), under all its pictures, and come
    // back with the element (О11, п. 2).
    if (place?.text) {
      const box = place.text.rect;
      const wrap = document.createElement("div");
      wrap.append(place.text.node);
      flights.push({
        kind: "ride", from: { clip: box, image: box }, to: null, laid: box, laidImage: { x: 0, y: 0, width: box.width, height: box.height },
        naturalWidth: box.width, naturalHeight: box.height, fades: "share", hidden: null, edges: [], fixed: true, underline: null,
      });
      flyers.push({
        kind: "ride", picture: { node: wrap, naturalWidth: box.width, naturalHeight: box.height }, backing: null,
        edges: 0, seams: null, underline: null, laid: box, laidImage: { x: 0, y: 0, width: box.width, height: box.height }, original: null,
      });
    }
    if (place?.gallery) {
      // A gallery: each tile whose picture the window shows now flies to
      // it, the others and the seams ride the frame (О10, п. 3; О11, п. 2).
      const gallery = place.gallery;
      const frames = readWindowFrames();
      const pairs = pairPeekGallery(gallery.tiles.map((tile) => tile.source), frames);
      type Tile = (typeof gallery.tiles)[number];
      const tilePicture = (tile: Tile): PeekPicture => ({
        node: tile.picture, naturalWidth: tile.naturalWidth, naturalHeight: tile.naturalHeight,
      });
      // The element's own picture is laid out as the element shows it, so it is
      // drawn there from the first frame and lands as the element draws it.
      const laidAtElement = (tile: Tile) => ({ x: tile.image.x - tile.clip.x, y: tile.image.y - tile.clip.y, width: tile.image.width, height: tile.image.height });
      // Only the main tile flies: the one of the first of the window's
      // pictures it shows that a tile has (the window's main picture, else
      // the first under it). The others stay by it as one piece with it
      // (О10, п. 3; user's decision of 26.10.2026).
      const lead = mainPeekTile(pairs);
      const rides = (index: number) => index !== lead;
      // The gallery goes as one piece: each seam goes with its tiles, whole,
      // drawn once by the first of them (two halves meeting at a fraction
      // of a pixel let the window's fill show between them).
      const seamsOf = (tile: Tile, index: number) => tile.edges.flatMap((edge) => (
        edge.across.every((other) => other > index) ? [{ ...edge, width: edge.width * 2, carried: true }] : []
      ));
      gallery.tiles.forEach((tile, index) => {
        if (!rides(index)) return;
        const laidImage = laidAtElement(tile);
        const edges = seamsOf(tile, index);
        flights.push({
          kind: "ride", from: tile, to: null, laid: tile.clip, laidImage,
          naturalWidth: tile.naturalWidth, naturalHeight: tile.naturalHeight, fades: "share", hidden: null,
          edges, underline: underlineOf(tile.clip),
        });
        flyers.push({
          kind: "ride", picture: tilePicture(tile), backing: null, edges: edges.length, seams: gallery.seams,
          underline: underlineOf(tile.clip) ? place.underline?.colour ?? null : null, laid: tile.clip, laidImage, original: null,
        });
      });
      const flying = gallery.tiles
        .map((tile, index) => ({ tile, index, frame: index === lead ? frames[pairs[index] ?? -1] : undefined }))
        .filter((entry): entry is { tile: Tile; index: number; frame: NonNullable<typeof entry.frame> } => entry.frame !== undefined);
      for (const { tile, index, frame } of flying) {
        const edges = seamsOf(tile, index);
        const carried = original(frame.original);
        // The window's original is laid out where it lands, in the part of
        // it the window shows (a frame laid out past the window's edge shows
        // blank in WebKit in its first frame); the element's own picture, when
        // none is decoded, where it starts.
        const laidBox = carried ? frame.place.clip : tile.clip;
        const laidImage = carried
          ? { ...frame.place.image, x: frame.place.image.x - frame.place.clip.x, y: frame.place.image.y - frame.place.clip.y }
          : laidAtElement(tile);
        flights.push({
          kind: "fly", from: tile, to: frame.place, laid: laidBox, laidImage,
          naturalWidth: tile.naturalWidth, naturalHeight: tile.naturalHeight, fades: null, hidden: frame.frame,
          edges, underline: underlineOf(tile.clip),
        });
        flyers.push({
          kind: "fly", picture: carried ?? tilePicture(tile), backing: carried ? tilePicture(tile) : null, edges: edges.length, seams: gallery.seams,
          underline: underlineOf(tile.clip) ? place.underline?.colour ?? null : null,
          laid: laidBox, laidImage, original: carried ? frame.original : null,
        });
        frame.frame.style.visibility = "hidden";
      }
      // The other tiles stay by the main one, as one piece with it.
      const leadFlight = flying.length > 0 ? flights.length - 1 : -1;
      if (leadFlight >= 0) for (const flight of flights) if (flight.kind === "ride") flight.follows = leadFlight;
    } else if (place?.media && source?.media) {
      const sourceMedia = source.media;
      const measured = readWindowMedia();
      const address = measured ? originalOf(measured.frame) : null;
      // A picture drawn as one carries itself: the window's own picture is
      // only one of its parts.
      const decoded = sourceMedia.composite ? null : original(address);
      const carried = decoded ?? canvasPicture(sourceMedia.drawable, sourceMedia.naturalWidth, sourceMedia.naturalHeight);
      const to = measured?.place
        ?? carriedPeekMediaPlace(place.rect, place.media, laid(), sourceMedia.naturalWidth, sourceMedia.naturalHeight);
      const fades = sourceMedia.composite || measured === null;
      const hidden = measured && !fades ? measured.frame : null;
      if (hidden) hidden.style.visibility = "hidden";
      const underline = underlineOf(place.media.clip);
      flights.push({
        kind: "fly", from: place.media, to, laid: to.image, laidImage: null,
        naturalWidth: sourceMedia.naturalWidth, naturalHeight: sourceMedia.naturalHeight, fades: fades ? "content" : null, hidden,
        edges: [], underline,
      });
      flyers.push({
        kind: "fly", picture: carried, backing: null, edges: 0, seams: null, underline: underline ? place.underline?.colour ?? null : null,
        laid: to.image, laidImage: null, original: decoded ? address : null,
      });
      // The element's text goes with its picture, as one piece with it.
      for (const flight of flights) if (flight.kind === "ride") flight.follows = flights.length - 1;
    }
    // A movement that takes another's place carries the riding parts'
    // share on; else they show as much as the element does.
    const rideFrom = previous && previous.slug === slug && previous.kind === "element"
      ? previous.ride
      : 1 - clampUnit(spring.position);
    const motion: PeekMotion = {
      kind,
      slug,
      spring,
      glide: null,
      direction: spring.target === 1 ? "in" : "out",
      // A movement that turns another round keeps its clock: no frame stands
      // still at the turn.
      last: previous && previous.slug === slug && !peekSpringSettled(spring) ? previous.last : now,
      elapsed: 0,
      contentStart,
      content: contentStart,
      rideStart: rideFrom,
      ride: rideFrom,
      element: place?.rect ?? null,
      flights,
      widths: [null, null],
      windowWidth,
      frame: null,
    };
    motionRef.current = motion;
    holdGate();
    const windowRadius = readWindowRadius();
    viewIdRef.current += 1;
    const id = viewIdRef.current;
    hideElement(kind === "element" ? slug : null);
    // The pieces stand on the page already when the window prepared them:
    // the start then only writes their styles.
    const nextView = viewFor(kind, source, windowRadius);
    const current = viewRef.current;
    const keep = current !== null && current.kind === nextView.kind && current.elementRadius === nextView.elementRadius
      && current.windowRadius === nextView.windowRadius && current.fill === nextView.fill;
    flushSync(() => {
      if (!keep) setView({ ...nextView, id });
      setFlyer(flyers.length > 0 ? { id, flights: flyers } : null);
      setClosing(spring.target === 0);
      setPreparing(false);
      setLive(false);
    });
    gatherAndPaint();
  // `hideElement`, `holdGate`, `laid` and `viewFor` read only refs, the store
  // and their arguments.
  }, [gatherAndPaint, readWindowFrames, readWindowMedia]);

  /** The width a resize shows now, of a window laid out `laidWidth` wide. */
  const resizeWidth = (motion: PeekMotion, laidWidth: number) => {
    const [from, to] = motion.widths;
    return lerp(from ?? laidWidth, to ?? laidWidth, motion.spring.position);
  };

  /** Sets the window's width going by the spring from `fromWidth` to its
   *  place's, in the frame it is called in. Only the frame's edges move,
   *  in pieces, as in an opening; the element stands in its new layout at once,
   *  clipped by them and never stretched (О12). */
  const startResize = (fromWidth: number, spring: PeekSpring, glide: PeekMotion["glide"]) => {
    const previous = motionRef.current;
    stopLoop(previous);
    const now = performance.now();
    const motion: PeekMotion = {
      kind: "resize",
      slug: heldRef.current?.slug ?? "",
      spring,
      glide,
      direction: "in",
      // A resize that turns another keeps its clock, as a reversal does.
      last: previous ? previous.last : now,
      elapsed: 0,
      contentStart: 1,
      content: 1,
      rideStart: 0,
      ride: 0,
      element: null,
      flights: [],
      widths: [fromWidth, null],
      windowWidth: null,
      frame: null,
    };
    motionRef.current = motion;
    if (viewRef.current?.kind !== "resize") {
      const windowRadius = readWindowRadius();
      viewIdRef.current += 1;
      const id = viewIdRef.current;
      flushSync(() => setView({ kind: "resize", elementRadius: windowRadius, windowRadius, fill: "var(--background)", id }));
    }
    gatherAndPaint();
  };

  /** The window's width and the element's layout that the window's place and
   *  the content the element told of decide (О3, О8); null while they are as
   *  applied or not known yet. */
  const frameFor = (): PeekFrameLayout | null => {
    const content = frameContentRef.current;
    const available = areaWidthRef.current - 2 * ELEMENT_PEEK_MARGIN_PX;
    if (!heldRef.current || !content || available <= 0) return null;
    const layout = peekWindowLayout(available, content.width, content.pad);
    const applied = frameLayoutRef.current;
    const width = peekWidthRef.current;
    if (
      applied
      && applied.width === width
      && applied.layout === layout
      && (width === "fill" || layout === "rail" || applied.contentWidth === content.width)
    ) return null;
    return { layout, contentWidth: content.width, width };
  };

  /** Applies the window's width and the element's layout for `next`: the element
   *  takes its new layout in this frame, and the window's edges go from the
   *  width shown now to the new one when `animate`, by the spring keeping
   *  the speed of a resize under way (О12), or in Minimal as Перемещение from
   *  where they stand (ОУ6), else stand there at once. */
  const applyFrame = (next: PeekFrameLayout, animate: "spring" | "move" | null) => {
    const anchor = anchorRef.current;
    const motion = motionRef.current?.kind === "resize" ? motionRef.current : null;
    const before = sizeRef.current.width;
    const shownWidth = motion ? resizeWidth(motion, before) : before;
    const speed = motion
      ? motion.spring.velocity * ((motion.widths[1] ?? before) - (motion.widths[0] ?? before))
      : 0;
    frameLayoutRef.current = next;
    flushSync(() => setFrameLayout(next));
    // The window's new width, read once, at the change: the spring's end.
    if (anchor) sizeRef.current = { width: anchor.offsetWidth, height: anchor.offsetHeight };
    const distance = sizeRef.current.width - shownWidth;
    // Less than half a pixel to go: nothing to move.
    if (!animate || Math.abs(distance) < 0.5) {
      if (motion) {
        stopLoop(motion);
        motionRef.current = null;
        flushSync(() => setView(null));
        clearInline();
      }
      return;
    }
    startResize(
      shownWidth,
      { position: 0, velocity: animate === "spring" ? speed / distance : 0, target: 1 },
      animate === "move" ? { from: 0, ms: MOTION_SPRING_MOVE_MS } : null,
    );
  };

  /** Decides the window's width and the element's layout for the window's
   *  place and the content the element told of (О3, О8). Unseen, or told for
   *  the first time, the window takes them at once; shown, it moves to them
   *  (О13: at once with reduced motion). An opening or a closing under way
   *  keeps its width: the window leaves as it stands, and what an opening
   *  missed lands once it rests. */
  const evaluateFrame = () => {
    // The full page has no window: the window's width is decided as it
    // comes back (`comeFromFull`).
    if (fullPageRef.current) return;
    const next = frameFor();
    if (!next) return;
    if (closingRef.current) return;
    const motion = motionRef.current;
    if (motion && motion.kind !== "resize") return;
    if (!motion && handoverRef.current !== null) return;
    const posing = poseRunner.motion();
    if (posing && posing.purpose !== "nudge") return;
    const unseen = preparationRef.current !== null;
    // Full carries the width on the spring, Minimal as Перемещение, Off
    // stands at the new one at once (SPEC_MOTION_LEVELS.md, ОУ6, РД4).
    const way = springMotion();
    applyFrame(next, frameLayoutRef.current !== null && !unseen && way !== "instant" ? way : null);
  };
  evaluateFrameRef.current = evaluateFrame;

  /** The pointer on the scrim steps the window at its place back and shows
   *  the hint (О15); off the scrim, or as the window moves to or from its
   *  place, it does not. A closing carries the step it found. */
  const updateNudge = () => {
    if (closingRef.current) {
      setHintShown(false);
      return;
    }
    const motion = motionRef.current;
    const posing = poseRunner.motion();
    const resting = preparationRef.current === null && (motion === null || motion.kind === "resize")
      && (posing === null || posing.purpose === "nudge");
    const allowed = pointerOnScrimRef.current && !menuOpenRef.current && resting && heldRef.current !== null;
    // A pointer that attends to the band and does not head to the window
    // turns the step on; from then on only leaving the band, a menu or a
    // movement of the window takes it off.
    const on = allowed && (steppedRef.current || (attendedRef.current && !towardWindowRef.current));
    steppedRef.current = on;
    setHintShown(on);
    // The step answers the pointer: on the window's spring in every mode
    // (SPEC_MOTION_LEVELS.md, «Режимы», ОУ4).
    aimNudge(on ? 1 : 0);
  };
  updateNudgeRef.current = updateNudge;

  /** The window at its place again in Minimal: its motions' styles go, the
   *  element's late work lands, and what the place decided while it moved, and
   *  the pointer resting on the band steps it back (О15). */
  const settlePose = () => {
    poseRunner.stop(true);
    releaseGate();
    setLive(true);
    evaluateFrameRef.current();
    updateNudgeRef.current();
  };

  /** Minimal's opening (ОУ2): from faded, 6.67 px low and 95 % to its place
   *  in 150 ms on E, its scrim with it, the content shown from the first
   *  frame and the element in the feed left in view. */
  const beginRise = () => {
    if (anchorRef.current) anchorRef.current.style.opacity = "";
    if (scrimRef.current) scrimRef.current.style.opacity = "";
    holdGate();
    flushSync(() => {
      setPreparing(false);
      setLive(false);
    });
    poseRunner.move("rise", PEEK_POSE_RISE_FROM, PEEK_POSE_REST, MOTION_SURFACE_MS, poseTargets(), settlePose);
  };

  /** What the way to and from the full page puts on the page: no element, the
   *  full page's square corner against the window's own (О17, п. 1), which
   *  the surface standing as the full page does not carry. */
  const expandView = (): PeekMotionView => {
    viewIdRef.current += 1;
    return { kind: "expand", elementRadius: 0, windowRadius: ELEMENT_PEEK_RADIUS_PX, fill: "var(--background)", id: viewIdRef.current };
  };

  /** Sets the way between the full page (0) and the window's place (1)
   *  going, from `from` toward `target`: on the window's spring in Full,
   *  keeping `velocity` through a turn (О17, п. 6), as Перемещение from where
   *  it stands in Minimal (SPEC_MOTION_LEVELS.md, ОУ7). Its first frame is
   *  written before this frame is painted. */
  const startExpand = (from: number, target: 0 | 1, level: MotionLevel, velocity = 0) => {
    const anchor = anchorRef.current;
    if (anchor) sizeRef.current = { width: anchor.offsetWidth, height: anchor.offsetHeight };
    const now = performance.now();
    motionRef.current = {
      kind: "expand",
      slug: heldRef.current?.slug ?? "",
      spring: { position: from, velocity: level === "minimal" ? 0 : velocity, target },
      glide: level === "minimal" ? { from, ms: MOTION_SPRING_MOVE_MS } : null,
      direction: target === 1 ? "in" : "out",
      last: now,
      elapsed: 0,
      contentStart: 1,
      content: 1,
      rideStart: 0,
      ride: 0,
      element: null,
      flights: [],
      widths: [null, null],
      windowWidth: null,
      frame: null,
    };
    gatherAndPaint();
  };

  /** The window goes to the full page (О17): laid out over the whole right
   *  part as the full page stands, the element in the full page's layout from
   *  the first frame, its edges from where they stand to the right part's.
   *  Lying on the full page's place, it gives way to the full page's frame
   *  (`settleFull`). */
  const expandToFull = (level: MotionLevel) => {
    const motion = motionRef.current;
    const turning = motion?.kind === "expand";
    const from = turning ? clampUnit(motion.spring.position) : 1;
    const velocity = turning ? motion.spring.velocity : 0;
    stopLoop(motion);
    restoreHiddenFrame(motion);
    motionRef.current = null;
    cancelPreparation();
    cancelHandover();
    poseRunner.stop(true);
    clearInline();
    hideElement(null);
    holdGate();
    setHintShown(false);
    flushSync(() => {
      setStance("full");
      setLive(false);
      setFlyer(null);
      setView(expandView());
    });
    startExpand(from, 0, level, velocity);
  };

  /** The full page's top row goes with its frame, and with it the button back
   *  to the window that took the focus when pressed. The element the full
   *  page stood as keeps the focus then, on its root, as it had it at the
   *  full page; focus elsewhere on the page stays where it is. */
  const keepFocusInElement = () => {
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    surfaceRef.current?.querySelector<HTMLElement>("[data-detail-scroll]")?.focus({ preventScroll: true });
  };

  /** The full page gives the element back to its window (О17, п. 3): the window
   *  stands on the full page's place in its first frame, its header over the
   *  element, and the edges go to the window's place with the element in the
   *  window's layout, decided now. A way to the full page under way turns
   *  round from where it is. The element is the full page's own: nothing is
   *  built for the window. */
  const comeFromFull = (level: MotionLevel, from = 0, velocity = 0) => {
    if (anchorRef.current) anchorRef.current.style.opacity = "";
    if (scrimRef.current) scrimRef.current.style.opacity = "";
    const next = frameFor();
    if (next) frameLayoutRef.current = next;
    holdGate();
    // The content takes this commit, the page's header laid over it, and
    // stands still from the next.
    flushSync(() => {
      onHandOverRef.current?.("window");
      if (next) setFrameLayout(next);
      setFullPage(false);
      setStance("window");
      setPreparing(false);
      setClosing(false);
      setView(expandView());
    });
    keepFocusInElement();
    setLive(false);
    startExpand(from, 1, level, velocity);
  };

  /** The full page gives the element back to its window at once (Off, a key;
   *  ОУ7, УД4): the window stands at its place in this frame. */
  const standWindow = () => {
    const next = frameFor();
    if (next) frameLayoutRef.current = next;
    clearInline();
    flushSync(() => {
      onHandOverRef.current?.("window");
      if (next) setFrameLayout(next);
      setFullPage(false);
      setStance("window");
      setView(null);
    });
    keepFocusInElement();
    updateNudgeRef.current();
  };

  /** The element stands as the full page (О17, п. 2): the window lying on the
   *  full page's place gives way to the full page's frame. Its scrim, line,
   *  corner and shadow are gone, the page's top row stands over the element,
   *  and the element, laid out as the full page since the way began, stays as
   *  it is. From a way not yet shown or under way, at once. */
  const settleFull = () => {
    const motion = motionRef.current;
    stopLoop(motion);
    restoreHiddenFrame(motion);
    motionRef.current = null;
    cancelPreparation();
    cancelHandover();
    poseRunner.stop(true);
    clearInline();
    resetNudge();
    hideElement(null);
    releaseGate();
    onHandOverRef.current?.("full");
    setFullPage(true);
    setStance("full");
    setPreparing(false);
    setClosing(false);
    setView(null);
    setFlyer(null);
    setLive(true);
    setHintShown(false);
    setLeavingAsDialog(false);
  };
  settleFullRef.current = settleFull;

  /** Lays the element out unseen and waits for it, `ELEMENT_PEEK_PREPARE_MAX_MS`
   *  at most, before `begin` starts the movement in a frame: until the element's
   *  module is in, its work done (`track`) and a frame past it, and the
   *  pictures asked for (`wantsPictures`, by their addresses: one to decode,
   *  or one decoded already) decoded. */
  const prepare = useCallback((
    begin: (now: number, pictures: ReadonlyMap<string, PeekPicture>) => void,
    wantsPictures: () => ReadonlyMap<string, string | PeekPicture>,
    needsElement: boolean,
  ) => {
    cancelPreparation();
    const preparation: PeekPreparation = { frame: null, pictures: new Map(), decoding: 0 };
    preparationRef.current = preparation;
    let asked = false;
    // Counted from the input's own commit, so the wait is bounded from the
    // press, not from the first frame after it.
    const since = performance.now();
    const step = (now: number) => {
      preparation.frame = null;
      if (preparationRef.current !== preparation) return;
      if (!asked) {
        const wanted = wantsPictures();
        asked = wanted.size > 0;
        for (const [address, picture] of wanted) {
          if (typeof picture !== "string") {
            // Decoded already: nothing to wait for.
            preparation.pictures.set(address, picture);
            continue;
          }
          preparation.decoding += 1;
          void decodedPicture(picture).then((decoded) => {
            if (decoded) preparation.pictures.set(address, decoded);
            preparation.decoding -= 1;
          });
        }
      }
      const gateState = gateStateRef.current;
      // The element in, and its width told a frame ago, so the window starts
      // at the width it ends with (О3).
      const told = frameContentRef.current;
      const elementIn = !needsElement || (
        Boolean(contentRef.current?.querySelector("[data-detail-root]"))
        && told !== null
        && told.slug === heldRef.current?.slug
        && now - told.at >= ELEMENT_PEEK_FRAME_STEP_MS
      );
      const ready = elementIn
        && gateState.pending === 0
        && now - gateState.settledAt >= ELEMENT_PEEK_FRAME_STEP_MS
        && preparation.decoding === 0;
      if (ready || now - since >= ELEMENT_PEEK_PREPARE_MAX_MS) {
        preparationRef.current = null;
        begin(now, preparation.pictures);
        return;
      }
      preparation.frame = requestAnimationFrame(step);
    };
    preparation.frame = requestAnimationFrame(step);
  }, []);

  // The window's size, heard rather than read in a frame (О12).
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return undefined;
    sizeRef.current = { width: anchor.offsetWidth, height: anchor.offsetHeight };
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      sizeRef.current = { width: anchor.offsetWidth, height: anchor.offsetHeight };
    });
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [held !== null]);

  // The right part's width, heard as it changes: the window's place decides
  // its width and the element's layout (О3, О8), in the frame it changes.
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area || held === null || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      areaWidthRef.current = area.offsetWidth;
      evaluateFrameRef.current();
      recheckPointerRef.current();
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [areaRef, held !== null]);

  // Whether the pointer is on the scrim's top part, the band over the
  // window (О15), by the window's place rather than by what lies under it:
  // the stepped window must not move the band's edge and send itself back.
  // Its sides and the part under it give no step. A touch has no pointer
  // resting anywhere. A pointer heading down to the window (to its header's
  // buttons) turns no step on: the window would slide from under it; one
  // stopped on the band, or going along it or up, does, and the step then
  // holds while the pointer stays on the band, any way it goes. A press
  // held down (a selection, a drag) and an open menu take it off
  // (SPEC_ELEMENT_STATES.md, С7.8, С8.6).
  const onBand = useCallback((x: number, y: number) => {
    const area = areaRef.current;
    const anchor = anchorRef.current;
    if (!area || !anchor) return false;
    const box = area.getBoundingClientRect();
    return x >= box.left && x < box.right && y >= box.top && y < box.bottom
      && y < anchor.getBoundingClientRect().top;
  }, [areaRef]);
  // The band moves the app's window (SPEC_TABS.md, В88; О15): a press on it
  // that travels past the chrome's threshold drags the window, and the click
  // that would close the element is dropped; a press that stays is that
  // click. The scrim's sides and the part under the window move nothing.
  // Nothing changes while the window moves: the step and the hint stay as
  // the press found them (user's decision of 13.12.2026; the effect below
  // holds them through the press).
  const bandWindowDrag = useChromeDragGesture({
    doubleClick: false,
    within: (event) => onBand(event.clientX, event.clientY),
  });
  useEffect(() => {
    if (held === null) return undefined;
    let last: { x: number; y: number } | null = null;
    // The way the pointer went over the speed's own window (С7.2).
    let trail: { x: number; y: number; t: number }[] = [];
    let stopped: ReturnType<typeof setTimeout> | null = null;
    // A press that began on the band is held: it may drag the app's window
    // (В88), and until it lets go the step and the hint stay as it found
    // them. The system's drag takes the mouse, so the page may hear the
    // pointer leave as it starts, and the system sends no release at its
    // end: the backend gives the page that release before its next pointer
    // event (SPEC_TABS.md, В88). The hold ends with the release; should none
    // come, with the first event that shows no button down, and that event
    // places the pointer by the ordinary rule.
    let pressHeld = false;
    const press = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.button !== 0) return;
      const anchor = anchorRef.current;
      const scrim = scrimRef.current;
      const target = event.target instanceof Node ? event.target : null;
      const ours = target !== null && anchor !== null && scrim !== null && (target === scrim || anchor.contains(target));
      pressHeld = ours && onBand(event.clientX, event.clientY);
    };
    const release = () => {
      pressHeld = false;
    };
    const set = (on: boolean, x = 0, y = 0) => {
      // On the band the intent decides when the pointer attends; off it,
      // the step goes at once.
      if (on) scrimIntent.move(SCRIM_TARGET, x, y);
      else if (pointerOnScrimRef.current) scrimIntent.leave();
      if (on === pointerOnScrimRef.current) return;
      pointerOnScrimRef.current = on;
      updateNudgeRef.current();
    };
    const heading = (toWindow: boolean) => {
      if (toWindow === towardWindowRef.current) return;
      towardWindowRef.current = toWindow;
      updateNudgeRef.current();
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (pressHeld) {
        if (event.buttons !== 0) return;
        pressHeld = false;
      }
      const anchor = anchorRef.current;
      const scrim = scrimRef.current;
      if (!anchor || !scrim) return;
      last = { x: event.clientX, y: event.clientY };
      const now = performance.now();
      trail = trail.filter((point) => now - point.t <= HOVER_INTENT.velocityWindowMs);
      trail.push({ ...last, t: now });
      // Down toward the window over the last stretch: no step; once the
      // pointer has been still for that stretch, it has stopped.
      const first = trail[0];
      heading(first !== undefined && trail.length > 1 && last.y > first.y);
      if (stopped !== null) clearTimeout(stopped);
      stopped = setTimeout(() => {
        stopped = null;
        trail = [];
        heading(false);
      }, HOVER_INTENT.velocityWindowMs);
      const target = event.target instanceof Node ? event.target : null;
      const ours = target !== null && (target === scrim || anchor.contains(target));
      set(ours && event.buttons === 0 && onBand(event.clientX, event.clientY), event.clientX, event.clientY);
    };
    // The right part moved under a still pointer (a sidebar that grew): off
    // the band now, the step goes; a new one waits for a real movement (С7.5).
    recheckPointerRef.current = () => {
      if (!pointerOnScrimRef.current || last === null) return;
      if (onBand(last.x, last.y)) return;
      set(false);
      scrimIntent.displace();
    };
    // Only the pointer leaving the page ends it (С7.8): the app's window
    // losing the focus does not.
    const leave = (event: PointerEvent) => {
      if (pressHeld && event.buttons !== 0) return;
      pressHeld = false;
      set(false);
    };
    // A menu on the page holds the step and the hint (С8.6).
    const root = document.documentElement;
    const menus = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      const open = root.hasAttribute(MENU_OPEN_ATTRIBUTE);
      if (open === menuOpenRef.current) return;
      menuOpenRef.current = open;
      updateNudgeRef.current();
    });
    menus?.observe(root, { attributes: true, attributeFilter: [MENU_OPEN_ATTRIBUTE] });
    menuOpenRef.current = root.hasAttribute(MENU_OPEN_ATTRIBUTE);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    root.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      root.removeEventListener("pointerleave", leave);
      menus?.disconnect();
      if (stopped !== null) clearTimeout(stopped);
      recheckPointerRef.current = () => undefined;
      pointerOnScrimRef.current = false;
      towardWindowRef.current = false;
      steppedRef.current = false;
      scrimIntent.leave();
    };
  }, [areaRef, held !== null, onBand, scrimIntent]);

  // «Peek width» changed while the window is open: it goes to its new width
  // as it goes on a change of the panel's place.
  useLayoutEffect(() => {
    queueMicrotask(() => evaluateFrameRef.current());
  }, [peekWidth]);

  /** A leaving for a change of collection or view stopped where it is. */
  const cancelSwitchExit = () => {
    const exiting = switchExitRef.current;
    switchExitRef.current = null;
    if (!exiting) return;
    for (const animation of exiting.animations) {
      animation.onfinish = null;
      animation.cancel();
    }
    restoreHiddenFrame(exiting.cut);
  };

  /** The window, its scrim and its hint gone at once, the element back in the
   *  feed (О11: Escape), or the full page gone. */
  const vanish = () => {
    const motion = motionRef.current;
    setFullPage(false);
    setStance("window");
    cancelSwitchExit();
    setSwitching(false);
    cancelPreparation();
    cancelHandover();
    stopLoop(motion);
    restoreHiddenFrame(motion);
    motionRef.current = null;
    poseRunner.stop(true);
    clearInline();
    resetNudge();
    hideElement(null);
    releaseGate();
    setView(null);
    setFlyer(null);
    setHeld(null);
    setClosing(false);
    setLive(true);
    setHintShown(false);
    setLeavingAsDialog(false);
  };


  /** The window and its scrim leave as a dialog does (О11): the element it
   *  grew out of has no place on screen now (another place, another view,
   *  a filter), so there is nothing to shrink into. The dialogs' own exit,
   *  `fade-out-0` and `zoom-out-95` over their durations, from where the
   *  window stands; gone once it ends. */
  const leaveAsDialog = () => {
    const motion = motionRef.current;
    stopLoop(motion);
    motionRef.current = null;
    cancelPreparation();
    cancelHandover();
    const nudge = nudgeSpringRef.current;
    if (nudge.frame !== null) cancelAnimationFrame(nudge.frame);
    nudge.frame = null;
    hideElement(null);
    releaseGate();
    setHintShown(false);
    setClosing(true);
    setLeavingAsDialog(true);
  };

  /** Minimal's leaving (ОУ3): down the line to 40 px and 95 % with the scrim
   *  fading, in 100 ms on E from where it stands now. Its last frame stays on
   *  the page, faded out, and it is gone the frame after (ОУ4, rule 4),
   *  unless the same element opened again meanwhile. */
  const sinkPose = () => {
    let from = poseRunner.current();
    // The hint's step is the leaving's first sixth (ОУ4): a window stepped
    // back on its spring, wholly or partway, goes on down the same line from
    // where it stands. The spring's step is handed to the leaving whole: its
    // loop stops and its transform goes, the leaving's first frame shows the
    // same place.
    const nudge = nudgeSpringRef.current;
    const stepped = nudge.spring.position;
    if (!poseRunner.active() && Math.abs(stepped) > 1e-4) {
      from = peekLinePose(PEEK_LINE_NUDGE_SHARE * stepped);
      if (nudge.frame !== null) cancelAnimationFrame(nudge.frame);
      nudge.frame = null;
      nudge.spring = { position: 0, velocity: 0, target: 0 };
      writeNudge();
    }
    poseRunner.move("sink", from, PEEK_POSE_SUNK, MOTION_SURFACE_MS, poseTargets(), () => {
      const ended = poseRunner.generation();
      requestAnimationFrame(() => {
        if (poseRunner.generation() !== ended) return;
        flushSync(() => vanish());
      });
    });
  };

  /** The level a closing goes by: a movement under way keeps the level it
   *  started at (SPEC_MOTION_LEVELS.md, УД11). */
  const closingLevel = (): MotionLevel => {
    const motion = motionRef.current;
    // Minimal's way to and from the full page runs here too, as Перемещение.
    if (motion && motion.kind !== "resize") return motion.glide ? "minimal" : "full";
    if (poseRunner.active()) return "minimal";
    return motionLevel();
  };

  /** The collection or the view changed under the window (О11; user's
   *  decision of 05.11.2026): it lands nowhere, even where the same element
   *  stands in the new feed. It stops where it stands; the element it hid shows
   *  at once and the page under it answers at once. Minimal's motion goes
   *  on until the leaving takes it over from where it is. */
  const leaveForSwitch = () => {
    if (switchExitRef.current) return;
    // A key changed the place, ⌥⌘↑↓ or another, or a native menu item, which
    // counts as one (УД4, п. 1; motionInput.ts).
    const kind = peekSwitchExitKind({
      level: closingLevel(),
      byKey: peekInputByKey(lastPeekInput(), performance.now()) || lastInputIsKey(),
    });
    const motion = motionRef.current;
    stopLoop(motion);
    motionRef.current = null;
    cancelPreparation();
    cancelHandover();
    const nudge = nudgeSpringRef.current;
    if (nudge.frame !== null) cancelAnimationFrame(nudge.frame);
    nudge.frame = null;
    writeNudge();
    hideElement(null);
    releaseGate();
    setHintShown(false);
    setClosing(true);
    switchExitRef.current = { kind, started: false, animations: [], cut: motion };
    setSwitching(true);
  };

  // That leaving starts once the new place's feed stands under the window, in
  // the commit that lays it out, and `ELEMENT_PEEK_PREPARE_MAX_MS` at most after
  // the change. In Full the window and its scrim fade together and the
  // window moves down as one piece; in Minimal it sinks away (ОУ3); at Off
  // and after a key it is gone in that frame (ОУ1, ОУ8). They run on the
  // compositor, so the work on the page under them does not hold them up.
  useLayoutEffect(() => {
    const exiting = switchExitRef.current;
    if (!switching || !exiting || exiting.started) return undefined;
    const fade = () => {
      exiting.started = true;
      if (exiting.kind === "instant") {
        // Before this frame paints: the new place shows with no window.
        vanish();
        return;
      }
      if (exiting.kind === "sink") {
        sinkPose();
        return;
      }
      const anchor = anchorRef.current;
      const scrim = scrimRef.current;
      if (!anchor || !scrim || typeof anchor.animate !== "function") {
        vanish();
        return;
      }
      const ends = peekSwitchExitKeyframes();
      const timing: KeyframeAnimationOptions = {
        // Поверхность's leaving (О4, РД1): only Full gets here.
        duration: roleMs("surface", "exit"),
        easing: roleEasing("surface"),
        fill: "forwards",
      };
      const windowExit = anchor.animate([ends.window], timing);
      exiting.animations = [windowExit, scrim.animate([ends.scrim], timing)];
      // In one task with the last frame's styles dropped, so no frame shows
      // the window whole after it faded.
      windowExit.onfinish = () => flushSync(() => vanish());
    };
    if (placeReady) {
      fade();
      return undefined;
    }
    const wait = window.setTimeout(fade, ELEMENT_PEEK_PREPARE_MAX_MS);
    return () => window.clearTimeout(wait);
  // `vanish` reads only refs and sets state.
  }, [placeReady, switching]);

  // The page opened, closed or reopened the element.
  useLayoutEffect(() => {
    const previousSlug = previousRef.current;
    previousRef.current = element?.slug ?? null;
    const area = areaRef.current;
    const motion = motionRef.current;
    if (element && previousSlug === null) {
      // In Minimal the same element opened again while its window leaves, by
      // its × or a press on the scrim: back to its place from where it is,
      // in 150 ms on E (SPEC_MOTION_LEVELS.md, ОУ5).
      const posing = poseRunner.motion();
      if (
        posing && posing.purpose === "sink"
        && !switchExitRef.current && leavingSlugRef.current === element.slug
      ) {
        setClosing(false);
        poseRunner.move("back", null, PEEK_POSE_REST, MOTION_SURFACE_MS, poseTargets(), settlePose);
        return;
      }
      // The same element opened again while its window leaves: back from where
      // it is (О11).
      if (motion && motion.spring.target === 0 && motion.slug === element.slug) {
        stopLoop(motion);
        const now = performance.now();
        // A window that already lay down starts again from rest; one on its
        // way keeps its clock, so its speed carries through the turn.
        if (peekSpringSettled(motion.spring)) motion.last = now;
        motion.spring = { ...motion.spring, target: 1 };
        motion.direction = "in";
        motion.elapsed = 0;
        motion.contentStart = motion.content;
        setClosing(false);
        motion.frame = requestAnimationFrame(tick);
        return;
      }
      // Reopened before its closing started: it stays where it stands.
      if (!motion && preparationRef.current && held?.slug === element.slug && closing) {
        cancelPreparation();
        releaseGate();
        setClosing(false);
        setLive(true);
        return;
      }
      // A new opening: a window still leaving is gone at once (О11).
      cancelSwitchExit();
      setSwitching(false);
      restPicturesRef.current = new Map();
      cancelPreparation();
      cancelHandover();
      if (motion) {
        stopLoop(motion);
        restoreHiddenFrame(motion);
        motionRef.current = null;
      }
      poseRunner.stop(true);
      clearInline();
      hideElement(null);
      releaseGate();
      setView(null);
      setFlyer(null);
      setClosing(false);
      setLive(true);
      // The new element's width is decided afresh, at once (О3); its window
      // starts at its place, the hint gone (О15).
      frameLayoutRef.current = null;
      resetNudge();
      setHintShown(false);
      setLeavingAsDialog(false);
      // Opened in the full page's view: it stands as the full page from this
      // commit, as the full page always did, a window still leaving gone.
      if (elementView === "full") {
        setStance("full");
        setFullPage(true);
        setPreparing(false);
        return;
      }
      queueMicrotask(() => evaluateFrameRef.current());
      const from = opening && opening.slug === element.slug ? opening.from : "elsewhere";
      const level = motionLevel();
      let kind = peekOpeningKind({
        from,
        restored: opening?.slug === element.slug && opening.restored,
        level,
      });
      if (kind === "element" && !(area && findPeekSource(area, element.slug))) kind = "center";
      // A window a key stood still fades in place when it closes other than
      // by Escape (О9, О11).
      openedAsRef.current = from === "keyboard" && kind === "instant" && !(opening?.restored ?? false) ? "fade" : kind;
      if (kind === "instant") {
        setPreparing(false);
        return;
      }
      // Unseen while it prepares: nothing changes on screen until the start.
      // Its pieces are laid out now, unseen, so the start only moves them.
      if (scrimRef.current) scrimRef.current.style.opacity = "0";
      if (anchorRef.current) anchorRef.current.style.opacity = "0";
      setPreparing(true);
      // Minimal waits for the element as Full does, then rises with no pieces
      // and no picture of its own (ОУ2).
      if (kind === "rise") {
        prepare(() => beginRise(), () => new Map(), true);
        return;
      }
      viewIdRef.current += 1;
      const preparedSource = kind === "element" && area ? findPeekSource(area, element.slug) : null;
      setView({ ...viewFor(kind, preparedSource, readWindowRadius()), id: viewIdRef.current });
      const slug = element.slug;
      const movingKind: MovingKind = kind;
      prepare(
        (now, pictures) => {
          const source = movingKind === "element" && area ? findPeekSource(area, slug) : null;
          start(source || movingKind !== "element" ? movingKind : "center", slug, { position: 0, velocity: 0, target: 1 }, 0, source, pictures, now);
        },
        () => {
          const wanted = new Map<string, string>();
          if (movingKind !== "element" || !contentRef.current) return wanted;
          // The window's own originals the element's pictures fly to: its one
          // picture, or each of a gallery's the window shows.
          const tiles = preparedSource?.gallery?.tiles.map((tile) => tile.source);
          if (tiles) {
            const frames = readWindowFrames();
            const pairs = pairPeekGallery(tiles, frames);
            const address = frames[pairs[mainPeekTile(pairs)] ?? -1]?.original;
            if (address) wanted.set(address, address);
          } else {
            const address = originalOf(detailPeekMediaFrame(contentRef.current));
            if (address) wanted.set(address, address);
          }
          return wanted;
        },
        true,
      );
      return;
    }
    if (!element && previousSlug !== null && held) {
      // The full page closed, or the element on its way to it: the page
      // faded what it fades; gone at once.
      if (fullPageRef.current || motion?.kind === "expand") {
        vanish();
        return;
      }
      // Closed while it prepared: it never showed.
      if (!motion && preparationRef.current && !closing) {
        cancelPreparation();
        clearInline();
        releaseGate();
        setPreparing(false);
        setHeld(null);
        return;
      }
      // The hint goes; the step back stays and the closing carries it (О15).
      setHintShown(false);
      // Escape keeps its own: at once, below.
      if (exitRef.current === "switch" && !escapedRef.current) {
        leaveForSwitch();
        return;
      }
      // A resize under way stops where it stands: the closing goes from the
      // width the window shows (О11).
      let shownWidth: number | null = null;
      if (motion?.kind === "resize") {
        stopLoop(motion);
        shownWidth = resizeWidth(motion, sizeRef.current.width);
        motionRef.current = null;
      }
      const moving = motionRef.current;
      const level = closingLevel();
      const source = level === "full" && openedAsRef.current === "element" && area ? findPeekSource(area, held.slug) : null;
      const kind = peekClosingKind({
        openedAs: openedAsRef.current,
        level,
        elementOnScreen: source !== null,
      });
      if (escapedRef.current || kind === "instant") {
        escapedRef.current = false;
        vanish();
        return;
      }
      // Minimal: the leaving from where the window stands, in the frame the
      // closing comes, a step or a rise under way carried on (ОУ3, ОУ4).
      if (level === "minimal") {
        // A window Full grew out of its element before the level changed gives
        // the element back now: Minimal hides none (ОУ2, п. 4). A way from the
        // full page under way stops where it stands and sinks from there.
        if (moving) stopLoop(moving);
        hideElement(null);
        holdGate();
        setLive(false);
        setClosing(true);
        leavingSlugRef.current = held.slug;
        sinkPose();
        return;
      }
      if (!springKind(kind)) return;
      const slug = held.slug;
      // The element has no place on screen to shrink into: it leaves as a
      // dialog does (О11).
      if (kind === "center" && openedAsRef.current === "element") {
        leaveAsDialog();
        return;
      }
      // On its way open: it turns back from where it is, at once, carrying
      // what it carries.
      if (moving) {
        const spring: PeekSpring = { ...moving.spring, target: 0 };
        if (kind === moving.kind && (kind !== "element" || source !== null)) {
          stopLoop(moving);
          moving.spring = spring;
          moving.direction = "out";
          moving.elapsed = 0;
          moving.contentStart = moving.content;
          moving.rideStart = moving.ride;
          setClosing(true);
          moving.frame = requestAnimationFrame(tick);
          return;
        }
        start(kind, slug, spring, moving.content, kind === "element" ? source : null, carriedOriginals(flyerRef.current), performance.now());
        return;
      }
      // A fade has no edges to carry the width: the window fades at its
      // place.
      if (shownWidth !== null && kind === "fade") {
        clearMotion();
        setView(null);
        shownWidth = null;
      }
      const restWidth = shownWidth;
      // At rest: the content stands still from now on and the scrim lets
      // the feed through; the movement starts from the next frame on, once
      // the element's own work is done (`prepare`). A picture still handing
      // over is the one to carry back.
      const keptFlyer = carriedOriginals(flyerRef.current);
      cancelHandover();
      holdGate();
      setLive(false);
      setClosing(true);
      const openedAs = openedAsRef.current;
      prepare(
        (now, pictures) => {
          // Where the element stands as the closing starts, the feed or the
          // graph after a change of place included (О11).
          const place = openedAs === "element" && area ? findPeekSource(area, slug) : null;
          const kindNow = peekClosingKind({ openedAs, level: "full", elementOnScreen: place !== null });
          if (kindNow === "center" && openedAs === "element") {
            leaveAsDialog();
            return;
          }
          if (!springKind(kindNow)) return;
          start(kindNow, slug, { position: 1, velocity: 0, target: 0 }, 1, kindNow === "element" ? place : null, kindNow === "element" ? pictures : new Map(), now, restWidth);
        },
        () => {
          const wanted = new Map<string, PeekPicture>();
          if (openedAs !== "element" || !contentRef.current) return wanted;
          // The pictures the opening carried are still decoded: the closing
          // carries each back to its tile while the window's frame is still
          // of that file. Else it carries the element's own picture (`start`):
          // decoding the window's file once more while the window shows it
          // leaves the window's picture blank in WebKit until that decode
          // ends.
          const kept = new Map([...restPicturesRef.current, ...keptFlyer]);
          for (const { frame } of detailPeekMediaFrames(contentRef.current)) {
            const address = originalOf(frame);
            const picture = address ? kept.get(address) : undefined;
            if (address && picture) wanted.set(address, picture);
          }
          return wanted;
        },
        false,
      );
      return;
    }
    // The collection or the view changed under a window already closing: it
    // leaves from where it stands (О5, О11). One leaving as a dialog ends as
    // it began, and so does Minimal's leaving (SPEC_MOTION_LEVELS.md, ОУ5).
    if (!element && held && closing && !leavingAsDialog && exit === "switch" && poseRunner.motion() === null) leaveForSwitch();
  // Heard on `element` and `exit`: `held`, `closing`, `flyer` and
  // `leavingAsDialog` are what stood before this change, `opening` comes with
  // `element`, and `exit` comes with it or, over a closing, on its own.
  }, [element, exit]);

  // The open element goes between its window and the full page (О16, О17), by
  // its buttons or the right part's width. The way starts in the task of the
  // change, before its frame is painted, once this commit is over.
  const shownViewRef = useRef(elementView);
  useLayoutEffect(() => {
    const before = shownViewRef.current;
    shownViewRef.current = elementView;
    if (before === elementView || !element || heldRef.current?.slug !== element.slug) return;
    queueMicrotask(() => {
      if (shownViewRef.current !== elementView) return;
      const motion = motionRef.current;
      const level = motionLevel();
      // ⌃⌘S across `R_min` or a native menu item, which counts as a key
      // (ОУ7; УД4, п. 1).
      const kind = peekViewWayKind({ level, byKey: peekInputByKey(lastPeekInput(), performance.now()) || lastInputIsKey() });
      const turning = motion?.kind === "expand";
      if (elementView === "full") {
        if (fullPageRef.current) return;
        // A window still preparing or on its way at Off, or a key's way:
        // the full page stands at once.
        if (kind === "instant" || (preparationRef.current !== null && !turning)) {
          flushSync(() => settleFull());
          return;
        }
        expandToFull(level);
        return;
      }
      // Back from the full page, or a way to it turned round (О17, п. 6).
      if (!fullPageRef.current && !(turning && motion.spring.target === 0)) return;
      if (turning) {
        stopLoop(motion);
        comeFromFull(motion.glide ? "minimal" : "full", clampUnit(motion.spring.position), motion.spring.velocity);
        return;
      }
      // A window the full page stood still fades in place when it closes
      // other than by Escape (О9, О11).
      openedAsRef.current = "fade";
      if (kind === "instant") {
        standWindow();
        return;
      }
      comeFromFull(level);
    });
  // The view alone: the element and what stood are read when it changes.
  }, [elementView]);

  useLayoutEffect(() => {
    gatherAndPaint();
  }, [flyer, gatherAndPaint, view]);

  // The wheel aimed under the window goes nowhere from the commit that first
  // holds it, the opening click's own, its preparation included, until it
  // has left the page (О6). Laid before paint, so no frame lets one through.
  // A leaving for a change of collection or view holds nothing (О11).
  const windowHeld = held !== null && !switching && !fullPage;
  useLayoutEffect(() => (windowHeld ? holdPeekWheelGuard() : undefined), [windowHeld]);

  // Escape closes the window at once, with no movement (О11; user's
  // decision of 24.10.2026), from rest, while it grows and while it closes.
  // The page closes the element on the key as before (Detail.tsx); the window
  // hears the key first and goes in that frame instead of moving. The mark
  // lasts until the key is let go: a close that comes with it is Escape's.
  // While the window still grows the key reaches it wherever the focus is,
  // the element's text included (О12).
  useEffect(() => {
    if (held === null) return undefined;
    const down = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.metaKey || event.altKey || event.ctrlKey) return;
      escapedRef.current = true;
      const motion = motionRef.current;
      // Closing: gone at once.
      if (closingRef.current) {
        flushSync(() => vanish());
        return;
      }
      // On the way to the full page: the full page stands at once.
      if (motion?.kind === "expand" && motion.spring.target === 0) {
        flushSync(() => settleFull());
        return;
      }
      const rising = poseRunner.motion()?.purpose === "rise";
      if (!rising && (!motion || motion.kind === "resize" || motion.spring.target !== 1)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current({ byKey: true });
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === "Escape") escapedRef.current = false;
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      escapedRef.current = false;
    };
  }, [held !== null]);

  // The second press of the double click that closed the window does not
  // reach the feed under it: it is not a press of its own (О11). A single
  // press on the feed right after the closing begins does. A leaving for a
  // change of collection or view was not closed by a press on the window: the
  // page answers as with no window (О11).
  useEffect(() => {
    if (!closing || switching) return undefined;
    const guard = (event: MouseEvent) => {
      if (event.detail < 2) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("click", guard, true);
    window.addEventListener("dblclick", guard, true);
    return () => {
      window.removeEventListener("click", guard, true);
      window.removeEventListener("dblclick", guard, true);
    };
  }, [closing, switching]);

  useEffect(() => () => {
    const nudge = nudgeSpringRef.current;
    if (nudge.frame !== null) cancelAnimationFrame(nudge.frame);
    nudge.frame = null;
    const motion = motionRef.current;
    stopLoop(motion);
    restoreHiddenFrame(motion);
    cancelSwitchExit();
    poseRunner.stop(true);
    cancelPreparation();
    cancelHandover();
    hiddenElementRef.current?.removeAttribute(HIDDEN_ELEMENT_ATTRIBUTE);
    setPeekHiddenSlug(null);
    releaseGate();
  }, [poseRunner, releaseGate]);

  if (!held) return null;
  const cut = view && view.kind !== "fade" ? peekFrameCut(view.elementRadius, view.windowRadius) : null;
  /** A flight on the page: its clip, its halves of the seams and its part
   *  of the element's line under its media. */
  const renderFlight = (flight: PeekFlyer, index: number) => (
    <Fragment key={`${flyer?.id ?? 0}-${index}`}>
      <div
        ref={(node) => {
          flightClipsRef.current[index] = node;
        }}
        className={cn(FLYER_CLASS, "overflow-hidden")}
        style={flyerBox(flight.laid)}
        data-peek-media-clip=""
        data-peek-flight={flight.kind}
      />
      {/* Its halves of the seams, a pixel box each, scaled to stand. */}
      {Array.from({ length: flight.edges }, (_, edge) => (
        <div
          key={edge}
          ref={(node) => {
            const edges = flightEdgesRef.current[index] ?? [];
            edges[edge] = node;
            flightEdgesRef.current[index] = edges;
          }}
          className={cn(FRAME_PIECE_CLASS, "left-0 top-0 size-px")}
          style={{ background: flight.seams ?? undefined }}
          data-peek-media-edge=""
        />
      ))}
      {flight.underline && (
        <div
          ref={(node) => {
            flightLinesRef.current[index] = node;
          }}
          className={cn(FRAME_PIECE_CLASS, "left-0 top-0 size-px")}
          style={{ background: flight.underline }}
          data-peek-media-underline=""
        />
      )}
    </Fragment>
  );

  // In M from the right part's sides and bottom, and from its top by M less
  // the window's line, so the line lies on the top row's and the header
  // fills the sidebar's first row; with «Peek width» «Fit element» never wider
  // than the element, and with the panel under the content no wider than the
  // content, the auto margins centring it once the right part is wider (О3).
  const placeStyle: CSSProperties = {
    top: ELEMENT_PEEK_TOP_INSET_PX,
    right: ELEMENT_PEEK_MARGIN_PX,
    bottom: ELEMENT_PEEK_MARGIN_PX,
    left: ELEMENT_PEEK_MARGIN_PX,
    maxWidth: frameMaxWidth(frameLayout, peekWidth),
    marginInline: "auto",
  };
  // On its way to the full page, and standing as it, the window is laid out
  // as the full page stands, its line a pixel past each edge of the right
  // part (О17).
  const fullPageStyle: CSSProperties = {
    top: -FRAME_LINE_PX,
    right: -FRAME_LINE_PX,
    bottom: -FRAME_LINE_PX,
    left: -FRAME_LINE_PX,
  };

  return (
    <PeekStanceContext.Provider value={stance}>
    <div
      className="pointer-events-none absolute inset-0 z-10"
      data-element-peek=""
      data-element-peek-closing={closing ? "" : undefined}
      data-element-peek-switching={switching ? "" : undefined}
      data-element-peek-preparing={preparing ? "" : undefined}
      // Where the window is laid out while there is one; standing as the full
      // page, there is none.
      data-element-peek-stance={fullPage ? undefined : stance}
      data-element-full-page={fullPage ? "" : undefined}
    >
      {/* Where the window stands at its place, unseen: the way to and from
          the full page reads it in every frame (О17). */}
      <div
        ref={placeProbeRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute"
        style={placeStyle}
        data-element-peek-place=""
      />
      {/* A drag holds the step and the hint (С7.8). */}
      <HoverIntentDragWatch intent={scrimIntent} />
      {/* The full page has no scrim: none drawn, none to blur, none among the
          page's scrims (О17, п. 2). */}
      {!fullPage && <div
        ref={scrimRef}
        aria-hidden="true"
        className={cn(
          "modal-scrim absolute inset-0",
          MOVED_CLASS,
          closing ? "pointer-events-none" : "pointer-events-auto",
          leavingAsDialog && MODAL_SCRIM_LEAVE_CLASS,
        )}
        data-element-peek-scrim=""
        {...bandWindowDrag}
        onClick={(event) => {
          // The second press of a double click is not a press of its own:
          // the one that opened the window, or closed it, is done (О11).
          if (event.detail >= 2) return;
          // Inside the window's own place, where the stepped window leaves
          // the scrim showing, a press does not close it (О15).
          const anchor = anchorRef.current?.getBoundingClientRect();
          if (anchor && event.clientX >= anchor.left && event.clientX < anchor.right
            && event.clientY >= anchor.top && event.clientY < anchor.bottom) return;
          onClose();
        }}
      />}
      <div
        ref={anchorRef}
        className={cn("pointer-events-none absolute", MOVED_CLASS, leavingAsDialog && MODAL_SURFACE_LEAVE_CLASS)}
        onAnimationEnd={(event) => {
          if (leavingAsDialog && event.target === event.currentTarget) vanish();
        }}
        style={stance === "full" ? fullPageStyle : placeStyle}
        data-element-peek-window=""
      >
        {/* The window as one, stepped back while the pointer rests on the
            scrim (О15). */}
        <div ref={nudgeRef} className={cn("pointer-events-none absolute inset-0 origin-center", MOVED_CLASS)} data-element-peek-nudge="">
        {view && cut && <PeekFrameUnder view={view} cut={cut} />}
        {/* A gallery's tiles riding the frame, under the window's content
            showing in (О10, п. 3). */}
        {flyer?.flights.map((flight, index) => (flight.kind === "ride" ? renderFlight(flight, index) : null))}
        <div
          ref={surfaceRef}
          className={cn(
            "absolute inset-0 origin-top-left overflow-hidden border text-foreground",
            // Standing as the full page the surface keeps only its box: the
            // element is the full page's own surface, and a closing full page
            // lets the press through to the feed at once (Detail.tsx).
            fullPage ? "border-transparent" : "border-border bg-background shadow-lg",
            // Leaving for a change of collection or view, the page under it
            // takes the press and the wheel at once (О11).
            switching || fullPage ? "pointer-events-none" : "pointer-events-auto",
            MOVED_CLASS,
          )}
          style={{ borderRadius: fullPage ? 0 : ELEMENT_PEEK_RADIUS_PX }}
          data-element-peek-surface=""
          data-moving={cut ? "" : undefined}
          onClick={closing ? () => onReopen(held) : undefined}
        >
          <div
            ref={contentRef}
            className={cn("absolute inset-0 origin-top-left", MOVED_CLASS)}
            inert={closing}
            data-element-peek-content=""
          >
            <DetailMotionGateContext.Provider value={gate}>
              <DetailFrameContext.Provider value={detailFrame}>
                {/* The content stands still while the window leaves, but its
                    element is no longer the open one: its keys go at once. */}
                <OpenElementHereContext.Provider value={element !== null}>
                  {shownContentRef.current}
                </OpenElementHereContext.Provider>
              </DetailFrameContext.Provider>
            </DetailMotionGateContext.Provider>
          </div>
        </div>
        {/* The tiles flying to the window's own pictures, over its content. */}
        {flyer?.flights.map((flight, index) => (flight.kind === "fly" ? renderFlight(flight, index) : null))}
        {view && cut && <PeekFrameOver view={view} cut={cut} />}
        </div>
      </div>
      {/* Over the window, in the field over it (О15). */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-center gap-1 text-sm text-muted-foreground"
        style={HINT_BAND_STYLE}
        data-element-peek-hint=""
        data-shown={hintShown ? "" : undefined}
      >
        <ArrowDown className="size-4" />
        ESC to close element
      </div>
    </div>
    </PeekStanceContext.Provider>
  );
}

/** The header's pane in the glass look: its material follows the window's
 *  upper corners, inside the window's line (glassRow.css). */
const PLATE_PANE_STYLE = {
  "--glass-row-corners": `${ELEMENT_PEEK_RADIUS_PX - 1}px ${ELEMENT_PEEK_RADIUS_PX - 1}px 0 0`,
} as CSSProperties;

/** The window's header (О9): always shown at the window's top, the element
 *  under it, on the top rows' fill, `--chrome` (user's decision of
 *  28.10.2026), with a line under it. It holds everything the open element's top row holds on
 *  the full page, and between its menu and its close the way to full page (user's decision of
 *  30.10.2026). */
export function ElementPeekPlate({
  element,
  vaultPath,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  onRenameFile,
  onCheckFileName,
  nameFieldRef,
  onExpand,
  fullPageOffersWindow,
  onClose,
  menuOpenRequestSequence,
}: {
  element: PeekElement;
  vaultPath: string;
  tags: TagCount[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onRequestRename: (element: PeekElement) => void;
  onRequestDelete: (slug: string) => void;
  onRenameFile: (element: PeekElement, newStem: string) => Promise<void>;
  onCheckFileName: (element: PeekElement, newStem: string) => Promise<RenameElementError | null>;
  /** The element's name, for the element's `Rename…` to reach. */
  nameFieldRef?: Ref<ChromeNameFieldHandle>;
  /** Chooses «Element view: Full page»: the same element stands full (О9, О16). */
  onExpand: () => void;
  /** Whether the full page holds its button back to the window: a right part
   *  too narrow for the window has none (requirement 35). */
  fullPageOffersWindow: boolean;
  onClose: () => void;
  menuOpenRequestSequence: number;
}) {
  // The page counts ⌘K over every open element; the plate's menu answers the
  // requests that came since this window opened.
  const menuBaselineRef = useRef(menuOpenRequestSequence);
  // On its way to the full page the header stands as the full page's top
  // row does, with its button back to the window (О17, п. 5).
  const stance = useContext(PeekStanceContext);
  // The header moves the app's window, its name and buttons included
  // (SPEC_TABS.md, В88; О9): a press that travels drags the window and
  // presses nothing, the name's field selects text instead.
  const windowDrag = useChromeDragGesture({ doubleClick: false });
  // The header is a row of the page's kind, its one pane and part over the
  // element (SPEC_GLASS_ROW.md, СР3, СР17): its fill is the top row's one
  // value, and in the glass look the element scrolls under it and blurs
  // there by the page's row's own rules (glassRow.css).
  return (
    <header
      className="relative flex shrink-0 flex-col"
      style={{ height: ELEMENT_PEEK_PLATE_HEIGHT_PX }}
      // On its way to the full page the header leaves with the window, and
      // its buttons take no press. The element below stays in reach, as on
      // the way back: it is the one that stands as the full page (О17, п. 5).
      // Only the header goes out of reach, so the element's own styles stay
      // as they are when it stands as the full page.
      inert={stance === "full"}
      data-element-peek-plate=""
      data-glass-row=""
      {...windowDrag}
    >
      <div
        className="relative flex min-h-0 flex-1 items-center gap-1 pl-[var(--chrome-edge-pad)]"
        style={PLATE_PANE_STYLE}
        data-glass-row-pane="element"
        data-top-row-surface=""
      >
        {/* The name and the buttons go with the window's edges on its way
            to and from the full page (`writeHeaderEdges`). */}
        <div className="flex min-w-0 flex-1" data-element-peek-plate-start="">
          <DetailElementFileName element={element} onRename={onRenameFile} onCheck={onCheckFileName} fieldRef={nameFieldRef} />
        </div>
        <ChromeActions className="ml-auto" data-element-peek-plate-end="">
          <ElementMoreMenu
            element={element}
            vaultPath={vaultPath}
            tags={tags}
            currentTag={currentTag}
            onToggleTag={onToggleTag}
            onCreateAndAssign={onCreateAndAssign}
            onRequestRename={onRequestRename}
            onRequestDelete={onRequestDelete}
            triggerVariant="chrome"
            triggerShortcut={commandById("element-menu-open").combo}
            openRequestSequence={menuOpenRequestSequence - menuBaselineRef.current}
            // The menu opens on the click: a press that drags the window by
            // the header opens nothing (В88).
            topChromeInteraction
            // A menu a press opened gives the focus back to nothing: on the
            // trigger it would bring up its tooltip with no pointer over it
            // (user's report of 12.11.2026). A menu ⌘K opened gives it back.
            onCloseAutoFocus={noFocusBackAfterPress}
          />
          {/* Its buttons too: a full page with no way back to the window
              has no button for it in the header on the way there. */}
          {(stance !== "full" || fullPageOffersWindow) && (
            <Button
              type="button"
              variant="chrome"
              size="chrome-icon"
              aria-label="Open as full page"
              onClick={onExpand}
              data-element-peek-expand=""
            >
              <ViewToggleIcon to={stance === "full" ? "window" : "full"} />
            </Button>
          )}
          <ChromeCloseButton onClick={onClose} />
        </ChromeActions>
      </div>
      <Separator data-chrome-divider="" />
    </header>
  );
}
