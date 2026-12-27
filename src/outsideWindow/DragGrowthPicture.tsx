// The picture of a new window a dropped element grows into (SPEC_DRAG_ACTIONS.md,
// ДП17, ДП18): the element's frame going over to the window's, the window's rows
// empty, the element's picture on its way to its place there. What moves it is
// src/lib/dragGrowth.ts.

import { useLayoutEffect, useMemo, useRef } from "react";
import { ChromeRow } from "@/components/ChromeRow";
import { FRAME_PIECE_CLASS, PeekFrameOver, PeekFrameUnder } from "@/components/PeekFrame";
import { Separator } from "@/components/ui/separator";
import { detailMediaSize } from "@/lib/detailLayout";
import { DragGrowth, WINDOW_RADIUS_PX, WINDOW_SHADOW, type GrowthStart } from "@/lib/dragGrowth";
import { peekFrameCut, type PeekSource } from "@/lib/elementPeek";
import { motionLevel } from "@/lib/motion";
import { afterTwoFrames } from "@/lib/tabPage";
import { cn } from "@/lib/utils";
import type { LightElement, ScreenRect } from "@/types";

const SHADOW = { boxShadow: WINDOW_SHADOW, radius: WINDOW_RADIUS_PX };
const LAYER_CLASS = "pointer-events-none absolute inset-0";

/** The element let go, read off the page as it stood then. */
export interface GrowthSource {
  held: HTMLElement;
  front: HTMLElement;
  frame: HTMLElement;
  source: PeekSource;
  start: GrowthStart;
}

export type GrowthStage = "growing" | "revealing" | "fading";

export function DragGrowthPicture({
  element,
  from,
  to,
  stage,
  onGrowing,
  onGrown,
  onFaded,
}: {
  element: LightElement;
  from: GrowthSource;
  /** The new window's frame on the page. */
  to: ScreenRect;
  stage: GrowthStage;
  /** Its first frames are drawn: the system plays it from here. */
  onGrowing: () => void;
  onGrown: () => void;
  onFaded: () => void;
}) {
  const layer = useRef<HTMLDivElement | null>(null);
  const shadow = useRef<HTMLDivElement | null>(null);
  const top = useRef<HTMLDivElement | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);
  const riders = useRef<HTMLDivElement | null>(null);
  const picture = useRef<HTMLDivElement | null>(null);
  const growth = useRef<DragGrowth | null>(null);
  const view = useMemo(() => ({
    elementRadius: from.source.radius * from.start.scale,
    windowRadius: WINDOW_RADIUS_PX,
    fill: from.source.fill,
  }), [from]);
  const cut = peekFrameCut(view.elementRadius, view.windowRadius);

  useLayoutEffect(() => {
    const running = new DragGrowth(
      {
        layer: layer.current!,
        shadow: shadow.current!,
        top: top.current!,
        bottom: bottom.current!,
        riders: riders.current!,
        picture: picture.current!,
        held: from.held,
        front: from.front,
        count: from.held.querySelector<HTMLElement>("[data-feed-drag-stack-count-badge]"),
      },
      from.source,
      from.start,
      to,
      peekFrameCut(view.elementRadius, view.windowRadius),
      detailMediaSize(element.width, element.height),
      motionLevel(),
    );
    growth.current = running;
    let here = true;
    // An animation taken off the page finishes nothing.
    const stop = afterTwoFrames(() => {
      onGrowing();
      running.grown.then(() => {
        if (here) onGrown();
      }, () => undefined);
    });
    return () => {
      here = false;
      stop();
    };
  }, [element, from, onGrowing, onGrown, to, view]);

  useLayoutEffect(() => {
    if (stage === "revealing") growth.current?.reveal();
    if (stage !== "fading") return;
    let here = true;
    growth.current?.fade().then(() => {
      if (here) onFaded();
    }, () => undefined);
    return () => {
      here = false;
    };
  }, [onFaded, stage]);

  return (
    <div
      ref={layer}
      className="pointer-events-none fixed transition-none"
      style={{ left: to.x, top: to.y, width: to.width, height: to.height }}
      data-drag-growth=""
    >
      <div
        ref={shadow}
        className={cn(FRAME_PIECE_CLASS, "left-0 top-0")}
        style={{ boxShadow: getComputedStyle(from.frame).boxShadow, borderRadius: from.source.radius }}
      />
      <PeekFrameUnder view={view} cut={cut} shadow={SHADOW} />
      <div
        ref={top}
        className={cn(FRAME_PIECE_CLASS, "inset-x-0 top-0 overflow-hidden")}
        style={{ borderRadius: `${WINDOW_RADIUS_PX}px ${WINDOW_RADIUS_PX}px 0 0` }}
        data-drag-growth-rows="top"
      >
        <ChromeRow separator="bottom" className="bg-accent" />
        <ChromeRow separator="bottom" className="bg-chrome" />
      </div>
      <div
        ref={bottom}
        className={cn(FRAME_PIECE_CLASS, "inset-x-0 bottom-0 overflow-hidden")}
        style={{ borderRadius: `0 0 ${WINDOW_RADIUS_PX}px ${WINDOW_RADIUS_PX}px` }}
        data-drag-growth-rows="bottom"
      >
        <ChromeRow separator="top" className="bg-accent" />
        <Separator />
      </div>
      <div ref={riders} className={LAYER_CLASS} />
      <div ref={picture} className={LAYER_CLASS} data-drag-growth-picture="" />
      <PeekFrameOver view={view} cut={cut} />
    </div>
  );
}
