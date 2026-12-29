// What is dragged, as it stands at the pointer: its size and its caption say
// what letting it go now would do (SPEC_DRAG_ACTIONS.md, ДП1, ДП7 to ДП10).
// The page's DragOverlay and the outside window's page draw it with this one
// wrapper: dragPose.ts moves it, dragCaptionPlate.ts changes its caption,
// dragView.css holds its look.

import { useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { DRAG_ACTION_LOOK, DRAG_ACTIONS } from "@/lib/dragAction";
import { DRAG_CAPTION_MAX_WIDTH_PX, DRAG_CAPTION_REST, dragCaptionPlace } from "@/lib/dragCaption";
import { DragCaptionPlate, captionSize } from "@/lib/dragCaptionPlate";
import { DragPoseMotion } from "@/lib/dragPose";
import { dragViewBottom } from "@/lib/dragStack";
import type { DragDrawer, PageDrag } from "@/lib/pageDrag";
import type { DragLift } from "@/lib/pointDragOverlay";
import { TOOLTIP_SURFACE_CLASS } from "@/lib/tooltipSurface";
import { cn } from "@/lib/utils";
import type { CaptionPlace, DragAction, DragViewSize, ScreenRect } from "@/types";

/** What is dragged in `view` at its own size, and the widest caption. */
export function dragViewSize(view: HTMLElement): DragViewSize {
  const carried = view.querySelector<HTMLElement>("[data-drag-view-element]");
  const plate = view.querySelector<HTMLElement>("[data-drag-caption]");
  const caption = plate === null ? { width: 0, height: 0 } : captionSize(plate);
  return {
    height: carried === null ? 0 : dragViewBottom(carried),
    caption_width: caption.width,
    caption_height: caption.height,
  };
}

/** Lets go of what is dragged: its caption goes, and it stands where it is
 *  seen, in the pose and at the speed returned. */
export interface DragHand {
  letGo: () => ReturnType<DragPoseMotion["letGo"]> | null;
  /** It goes into the place `into` of the page and fades there, or fades where
   *  it is; settles once it is gone (ДП22). */
  land: (into: ScreenRect | null) => Promise<void>;
  /** It is gone at once, on its way there too. */
  stop: () => void;
}

export function DragView({
  action,
  place,
  lift,
  held,
  hidden = false,
  ref,
  hand,
  children,
}: {
  action: DragAction | null;
  place: CaptionPlace;
  /** How it was taken: the point the pointer holds it by, and how far behind
   *  the hand it begins. */
  lift: Pick<DragLift, "grab" | "slack">;
  /** Who draws it to the drag's end is not known yet: it goes with the pointer
   *  as it was lifted, and nothing of it moves (ПК2). */
  held: boolean;
  /** Drawn elsewhere: unseen, its box kept (SPEC_OUTSIDE_WINDOW.md, ПК2). */
  hidden?: boolean;
  ref?: Ref<HTMLDivElement>;
  /** Lets it go (ДП17, ДП22). */
  hand?: Ref<DragHand>;
  children: ReactNode;
}) {
  const view = useRef<HTMLDivElement | null>(null);
  const element = useRef<HTMLDivElement | null>(null);
  const anchor = useRef<HTMLDivElement | null>(null);
  const spot = useRef<HTMLDivElement | null>(null);
  const plate = useRef<HTMLDivElement | null>(null);
  const moves = useRef<{ pose: DragPoseMotion; caption: DragCaptionPlate } | null>(null);
  useImperativeHandle(ref, () => view.current!, []);
  useImperativeHandle(hand, () => ({
    letGo: () => {
      // The caption goes where it stands.
      moves.current?.caption.show(null, place);
      return moves.current?.pose.letGo() ?? null;
    },
    land: async (into) => {
      moves.current?.caption.show(null, place);
      await moves.current?.pose.land(into);
    },
    stop: () => moves.current?.pose.stop(),
  }), [place]);
  const { x: grabX, y: grabY } = lift.grab;
  const { x: slackX, y: slackY } = lift.slack;
  useLayoutEffect(() => {
    if (!element.current || !anchor.current || !spot.current || !plate.current) return;
    const pose = new DragPoseMotion(element.current, anchor.current, { x: grabX, y: grabY }, { x: slackX, y: slackY }, DRAG_CAPTION_REST);
    const caption = new DragCaptionPlate(spot.current, plate.current, DRAG_CAPTION_REST, (next) => pose.hangAt(next));
    moves.current = { pose, caption };
    return () => {
      moves.current = null;
      caption.dispose();
      pose.stop();
    };
  }, [grabX, grabY, slackX, slackY]);
  // Every element of a stack has a height of its own, and the caption stands
  // under the lowest.
  useLayoutEffect(() => {
    if (!element.current || typeof ResizeObserver !== "function") return;
    const heights = new ResizeObserver(() => moves.current?.pose.hang());
    heights.observe(element.current);
    for (const one of element.current.querySelectorAll("[data-feed-drag-stack-element]")) heights.observe(one);
    return () => heights.disconnect();
  }, [children]);
  const { row, beside } = place;
  useLayoutEffect(() => {
    if (held) return;
    moves.current?.pose.aim(action);
    moves.current?.caption.show(action, { row, beside });
  }, [action, beside, grabX, grabY, held, row, slackX, slackY]);
  return (
    <div
      ref={view}
      data-drag-view={action ?? ""}
      data-drag-held={held ? "" : undefined}
      data-drag-shown-outside={hidden ? "" : undefined}
      style={{ visibility: hidden ? "hidden" : undefined }}
    >
      <div ref={element} data-drag-view-element="">{children}</div>
      <div ref={anchor} data-drag-caption-anchor="">
        <div ref={spot} data-drag-caption-place={DRAG_CAPTION_REST.row}>
          <div ref={plate} data-drag-caption="" className={TOOLTIP_SURFACE_CLASS} style={{ maxWidth: DRAG_CAPTION_MAX_WIDTH_PX }}>
            <div data-drag-caption-lines="">
              {DRAG_ACTIONS.map((one) => (
                <span key={one} aria-hidden="true" data-drag-caption-words={one} className={cn(DRAG_ACTION_LOOK[one].muted && "text-muted-foreground")}>
                  {DRAG_ACTION_LOOK[one].label}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** What this page drags, drawn by the page: what a drop would do from the
 *  drag itself, the caption's place from the page's own edges (ДП9). */
export function PageDragView({
  drag,
  drawer,
  lift,
  hand,
  children,
}: {
  drag: PageDrag;
  drawer: DragDrawer;
  lift: Pick<DragLift, "grab" | "slack">;
  hand?: Ref<DragHand>;
  children: ReactNode;
}) {
  const shown = useSyncExternalStore(drag.subscribe, drag.shown, drag.shown);
  const ref = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState(DRAG_CAPTION_REST);
  const point = shown?.point;
  useLayoutEffect(() => {
    const view = ref.current;
    if (!view || !point || drawer !== "page") return;
    const page = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    const next = dragCaptionPlace(point, dragViewSize(view), page, place);
    if (next.row !== place.row || next.beside !== place.beside) setPlace(next);
  }, [drawer, place, point]);
  return (
    <DragView
      ref={ref}
      hand={hand}
      action={shown?.action ?? null}
      place={place}
      lift={lift}
      held={drawer !== "page"}
      hidden={drawer === "outside"}
    >
      {children}
    </DragView>
  );
}
