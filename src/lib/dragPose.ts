// How what is dragged stands at the pointer and gets there (SPEC_DRAG_ACTIONS.md,
// ДП1, ДП8, ДП10): its size and the place of its corner are one pose, and its
// caption's place is counted from that same pose, by the same samples.
//
// The pose is told from the hand: at its own size, held by the point it was
// taken by. A drag begins once the pointer has gone some way from there, so what
// is dragged begins that far behind, on its place in the feed. With an action named its corner comes to the pointer and
// its size says what the drop would do. The way there is the interface's
// spring, for the size and each direction a spring of its own: another action
// halfway turns it from what is on the screen, at the speed it has. Let go, it
// goes from there into its target the same way (dragLanding.ts).

import type { CaptionPlace, DragAction, ScreenPoint, ScreenRect } from "@/types";
import { DRAG_ACTION_LOOK } from "./dragAction";
import { captionInset } from "./dragCaption";
import { DRAG_LANDING_RESPONSE_S, dragLandingMoves, dragLandingMs, dragLandingPlace, fadeLanding } from "./dragLanding";
import { dragViewBottom } from "./dragStack";
import { MENU_PLATE_GAP_PX } from "./floatingLayer";
import { CURSOR_TIP_INSET_PX } from "./pointDragOverlay";
import { SPRING_SAMPLES, springPath, type SpringPath } from "./spring";

/** The size, and the top left corner from where the hand holds it, px. */
export interface DragPose {
  scale: number;
  x: number;
  y: number;
}

const PARTS = ["scale", "x", "y"] as const;

/** A change of each part nobody sees. */
const STILL: DragPose = { scale: 0.0005, x: 0.1, y: 0.1 };

/** As it was taken, in the hand. */
export const DRAG_HOME_POSE: DragPose = { scale: 1, x: 0, y: 0 };

/** How it stands when letting it go would do `action`, taken by the point
 *  `grab` of it. */
export function dragPose(action: DragAction | null, grab: ScreenPoint): DragPose {
  if (action === null) return DRAG_HOME_POSE;
  return { scale: DRAG_ACTION_LOOK[action].scale, x: grab.x - CURSOR_TIP_INSET_PX, y: grab.y - CURSOR_TIP_INSET_PX };
}

/** Where the caption hangs from in `pose` by what is dragged, `height` from its
 *  top to its lowest edge: its top left corner, over the element its bottom
 *  left one, left of the pointer its right edge. On the element it stands clear
 *  of the pointer's arrow. */
export function captionAnchor(pose: DragPose, height: number, grab: ScreenPoint, place: CaptionPlace): ScreenPoint {
  const x = place.beside ? grab.x : pose.x + captionInset(place.row);
  if (place.row === "below") return { x, y: pose.y + height * pose.scale + MENU_PLATE_GAP_PX };
  return { x, y: place.row === "on" ? pose.y + MENU_PLATE_GAP_PX : pose.y - MENU_PLATE_GAP_PX };
}

const poseTransform = ({ scale, x, y }: DragPose) => `translate(${x}px, ${y}px) scale(${scale})`;
const anchorTransform = ({ x, y }: ScreenPoint) => `translate(${x}px, ${y}px)`;

/** The way to the pose it goes to. */
interface Way {
  paths: Record<(typeof PARTS)[number], SpringPath>;
  durationMs: number;
  animation: Animation;
}

/** The way of one part to where it is let go to. It keeps the speed it had
 *  there, but no more than takes it there without passing it, and none that
 *  leads back: a target stands still under the pointer. */
function landingPath(from: number, to: number, speed: number, still: number): SpringPath {
  const way = Math.sign(to - from);
  const most = ((2 * Math.PI) / DRAG_LANDING_RESPONSE_S) * Math.abs(to - from);
  return springPath(from, to, way * Math.min(Math.max(speed * way, 0), most), still, DRAG_LANDING_RESPONSE_S);
}

/**
 * Moves the dragged `node` and the `anchor` its caption hangs from. Both
 * stand by their style where they go, at once, and an animation plays the way
 * there from what is on the screen: its frames are the spring's samples with
 * straight steps between, so the compositor plays them (an easing of many
 * samples it leaves to the page), and the element is drawn at the size it
 * comes to, so nothing sharpens when it gets there.
 */
export class DragPoseMotion {
  private pose: DragPose;
  private way: Way | null = null;
  private hanging: Animation | null = null;
  /** The way out once it is let go (`land`). */
  private leaving: Animation[] = [];

  constructor(
    private readonly node: HTMLElement,
    private readonly anchor: HTMLElement,
    private readonly grab: ScreenPoint,
    slack: ScreenPoint,
    private place: CaptionPlace,
  ) {
    this.pose = { ...DRAG_HOME_POSE, x: -slack.x, y: -slack.y };
    node.style.transform = poseTransform(this.pose);
    this.hang();
  }

  /** It goes to the pose of `action`. */
  aim(action: DragAction | null): void {
    const to = dragPose(action, this.grab);
    if (PARTS.every((part) => to[part] === this.pose[part])) return;
    const elapsed = this.elapsed();
    const paths = Object.fromEntries(PARTS.map((part) => {
      const path = this.way?.paths[part];
      return [part, springPath(path?.at(elapsed) ?? this.pose[part], to[part], path?.speed(elapsed) ?? 0, STILL[part])];
    })) as Way["paths"];
    this.pose = to;
    this.node.style.transform = poseTransform(to);
    const before = this.way?.animation;
    this.way = null;
    // No Web Animations, as in the unit tests' DOM: it stands there at once.
    if (typeof this.node.animate === "function") {
      const durationMs = Math.max(...PARTS.map((part) => paths[part].durationMs));
      const animation = this.node.animate(this.frames(paths, durationMs, poseTransform), { duration: durationMs });
      // From now, not from the frame that finds it ready: a turn does not halt
      // it, and the caption begins with it to the millisecond (`hang`).
      animation.startTime = document.timeline.currentTime;
      this.way = { paths, durationMs, animation };
      animation.onfinish = () => {
        if (this.way?.animation === animation) this.way = null;
      };
    }
    before?.cancel();
    this.hang();
  }

  /** The caption hangs from another place by the element. */
  hangAt(place: CaptionPlace): void {
    if (place.row === this.place.row && place.beside === this.place.beside) return;
    this.place = place;
    this.hang();
  }

  /** The height of the element, or of one of its stack, changed or was not
   *  known: the caption under it goes along. */
  hang(): void {
    const { way } = this;
    const height = dragViewBottom(this.node);
    const at = (pose: DragPose) => anchorTransform(captionAnchor(pose, height, this.grab, this.place));
    this.anchor.style.transform = at(this.pose);
    const before = this.hanging;
    this.hanging = null;
    if (way !== null) {
      const hanging = this.anchor.animate(this.frames(way.paths, way.durationMs, at), { duration: way.durationMs });
      hanging.startTime = way.animation.startTime;
      this.hanging = hanging;
    }
    before?.cancel();
  }

  /** It is let go: it stands where it is seen now. Says where that is and how
   *  fast each part of the pose went, per second. */
  letGo(): { pose: DragPose; speed: DragPose } {
    const elapsed = this.elapsed();
    const seen = (part: (typeof PARTS)[number]) => this.way?.paths[part].at(elapsed) ?? this.pose[part];
    const speed = (part: (typeof PARTS)[number]) => this.way?.paths[part].speed(elapsed) ?? 0;
    const shown = {
      pose: { scale: seen("scale"), x: seen("x"), y: seen("y") },
      speed: { scale: speed("scale"), x: speed("x"), y: speed("y") },
    };
    this.pose = shown.pose;
    this.node.style.transform = poseTransform(this.pose);
    this.stop();
    this.hang();
    return shown;
  }

  /** It is let go: from where it is seen it goes into the place `into` of the
   *  page and fades there, or fades where it is. Its caption stays where it
   *  hung. Settles once nothing of it is seen, also when stopped (ДП22). */
  async land(into: ScreenRect | null): Promise<void> {
    const { pose, speed } = this.letGo();
    const box = this.node.getBoundingClientRect();
    if (dragLandingMoves(into) && box.height > 0) {
      const { x, y, share } = dragLandingPlace(box, box.x - pose.x + this.grab.x, into, window.innerWidth);
      const to = { scale: pose.scale * share, x: pose.x + x - box.x, y: pose.y + y - box.y };
      this.node.style.transform = poseTransform(to);
      if (typeof this.node.animate === "function") {
        const paths = Object.fromEntries(PARTS.map((part) => (
          [part, landingPath(pose[part], to[part], speed[part], STILL[part])]
        ))) as Way["paths"];
        const duration = dragLandingMs(into);
        this.leaving.push(this.node.animate(this.frames(paths, duration, poseTransform), { duration }));
      }
    }
    const fade = fadeLanding(this.node, into);
    if (fade !== null) this.leaving.push(fade);
    for (const one of this.leaving) one.startTime = document.timeline.currentTime;
    // One taken away rejects: it is gone too.
    await Promise.allSettled(this.leaving.map((one) => one.finished));
  }

  stop(): void {
    for (const one of this.leaving) one.cancel();
    this.leaving = [];
    this.way?.animation.cancel();
    this.hanging?.cancel();
    this.way = null;
    this.hanging = null;
  }

  private elapsed(): number {
    const time = this.way?.animation.currentTime;
    return typeof time === "number" ? time : 0;
  }

  private frames(paths: Way["paths"], durationMs: number, transform: (pose: DragPose) => string): Keyframe[] {
    return Array.from({ length: SPRING_SAMPLES + 1 }, (_, index) => {
      const at = (index / SPRING_SAMPLES) * durationMs;
      return { transform: transform({ scale: paths.scale.at(at), x: paths.x.at(at), y: paths.y.at(at) }) };
    });
  }
}
