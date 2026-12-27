// The frame of an element's window in pieces while an element grows into it or
// goes back (elementPeek.ts, «The frame in pieces»): the open element's window
// over the feed (ElementPeek.tsx) and a dropped element's own window
// (src/outsideWindow/DragGrowthPicture.tsx) are drawn with it. What moves it
// writes the pieces' transforms and the weights' opacities.

import {
  PEEK_FRAME_CORNERS,
  peekFrameCornerShapeStyle,
  peekFramePieceStyle,
  type PeekFrameCorner,
  type PeekFrameCut,
} from "@/lib/elementPeek";
import { cn } from "@/lib/utils";

/** What the frame goes between: the element's corner and fill, the window's
 *  corner. */
export interface PeekFrameView {
  elementRadius: number;
  windowRadius: number;
  fill: string;
}

/** A piece of the frame: moved by the spring, drawn in the window's own
 *  layer (thirty layers of their own cost WebKit a long frame to make and
 *  to drop, DESIGN_SYSTEM.md, «Слои композиции»). */
export const FRAME_PIECE_CLASS = "pointer-events-none absolute origin-top-left transition-none";

/** What the motion writes moves only by the spring: no CSS transition of
 *  its own, the 0.01 ms one "Reduce motion" gives every node included
 *  (global.css), which would show each frame's value a frame late and the
 *  window's first frame at full opacity. */
export const MOVED_CLASS = "transition-none";

/** The frame under the window's surface: the shadow, the fill, the corners'
 *  fill. The element's fill gives way to the window's by the motion's share;
 *  of the two corner shapes the one that covers more lies on top and takes
 *  its own share, so every frame of a corner is one of the two shapes or
 *  between them (О10, п. 2). */
export function PeekFrameUnder({ view, cut, shadow }: {
  view: PeekFrameView;
  cut: PeekFrameCut;
  /** The window's shadow: its look, and the corner it lies under. */
  shadow: { className?: string; boxShadow?: string; radius: number };
}) {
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
        className={cn(FRAME_PIECE_CLASS, shadow.className)}
        style={{ ...peekFramePieceStyle("shadow", cut), boxShadow: shadow.boxShadow, borderRadius: shadow.radius }}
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
export function PeekFrameOver({ view, cut, toFullPage = false }: { view: PeekFrameView; cut: PeekFrameCut; toFullPage?: boolean }) {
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
