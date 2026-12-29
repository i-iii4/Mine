import { describe, expect, it } from "vitest";
import { setMotionLevel } from "@/test/motionLevel";
import type { ScreenRect } from "@/types";
import { dragLandingMs, dragLandingPlace } from "./dragLanding";
import { DragPoseMotion } from "./dragPose";
import { DRAG_CAPTION_REST } from "./dragCaption";
import { MOTION_EXIT_MS, MOTION_SURFACE_MS } from "./motion";

const ROW: ScreenRect = { x: 0, y: 200, width: 288, height: 40 };

/// SPEC_DRAG_ACTIONS.md, ДП22 to ДП24.
describe("where what is let go goes", () => {
  it("ends as tall as its target, in the middle of it, its own middle at the pointer", () => {
    const box = { x: 90, y: 190, width: 120, height: 160 };
    expect(dragLandingPlace(box, 100, ROW, 1200)).toEqual({ x: 85, y: 200, share: 0.25 });
    // Shorter than the target it keeps its size.
    expect(dragLandingPlace({ ...box, height: 20 }, 100, ROW, 1200)).toEqual({ x: 40, y: 210, share: 1 });
  });

  it("stays within its target and the page, and in the middle of a target narrower than it", () => {
    const box = { x: 0, y: 190, width: 120, height: 40 };
    expect(dragLandingPlace(box, 10, ROW, 1200).x).toBe(0);
    expect(dragLandingPlace(box, 280, ROW, 1200).x).toBe(288 - 120);
    expect(dragLandingPlace(box, 10, { ...ROW, width: 60 }, 1200).x).toBe(-30 + 30);
    // A tab further left than the outside window reaches: its edge.
    expect(dragLandingPlace(box, 300, { ...ROW, x: -400, width: 200 }, 1200).x).toBe(0);
  });

  it("is gone 255 ms on in its target, in 200 ms where it is, at once at Off", () => {
    expect(Math.round(dragLandingMs(ROW))).toBe(155 + MOTION_EXIT_MS);
    expect(dragLandingMs(null)).toBe(MOTION_SURFACE_MS);
    setMotionLevel("minimal");
    expect(dragLandingMs(ROW)).toBe(MOTION_SURFACE_MS);
    setMotionLevel("off");
    expect([dragLandingMs(ROW), dragLandingMs(null)]).toEqual([0, 0]);
  });
});

describe("the way there", () => {
  /** A thing 120 by 160 taken by its middle, held at the pointer (100, 270);
   *  the frames and times of what plays on it. */
  function lifted() {
    const node = document.createElement("div");
    const played: { frames: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
    const cancelled: number[] = [];
    node.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) => {
      const index = played.push({ frames, options }) - 1;
      let refuse: (why: unknown) => void = () => undefined;
      return {
        finished: new Promise((_, reject) => {
          refuse = reject;
        }),
        cancel: () => {
          cancelled.push(index);
          refuse(new DOMException("cancelled", "AbortError"));
        },
        startTime: 0,
      } as unknown as Animation;
    }) as typeof node.animate;
    Object.defineProperty(document, "timeline", { configurable: true, value: { currentTime: 0 } });
    const pose = new DragPoseMotion(node, document.createElement("div"), { x: 60, y: 80 }, { x: 0, y: 0 }, DRAG_CAPTION_REST);
    node.getBoundingClientRect = () => new DOMRect(40, 190, 120, 160);
    return { node, pose, played, cancelled };
  }
  const poses = (frames: Keyframe[]) => frames.map(({ transform }) => (
    String(transform).match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number)
  ));

  it("goes from where it is seen to its place on the counted spring, never past it, and fades there", () => {
    const { node, pose, played } = lifted();
    void pose.land(ROW);
    const [way, fade] = played;
    const seen = poses(way!.frames);
    expect(seen[0]).toEqual([0, 0, 1]);
    // From the corner (40, 190) to (85, 200), 40 high.
    expect(node.style.transform).toBe("translate(45px, 10px) scale(0.25)");
    for (const [part, to] of [[0, 45], [1, 10], [2, 0.25]] as const) {
      const from = seen[0]![part]!;
      const shares = seen.map((one) => (one[part]! - from) / (to - from));
      expect(shares).toEqual([...shares].sort((one, other) => one - other));
      expect(shares.at(-1)).toBeGreaterThan(0.98);
      expect(shares.at(-1)).toBeLessThanOrEqual(1);
    }
    expect(fade!.frames).toEqual([{ opacity: "1" }, { opacity: "0" }]);
    expect(Math.round(Number(fade!.options.delay))).toBe(155);
    expect(Number(fade!.options.delay) + Number(fade!.options.duration)).toBe(way!.options.duration);
    expect(node.style.opacity).toBe("0");
  });

  it("only fades with no place to go to, and in Minimal", () => {
    for (const [level, into] of [["full", null], ["minimal", ROW]] as const) {
      setMotionLevel(level);
      const { node, pose, played } = lifted();
      void pose.land(into);
      expect(played.map(({ options }) => [options.delay, options.duration])).toEqual([[0, MOTION_SURFACE_MS]]);
      expect(node.style.transform).toBe("translate(0px, 0px) scale(1)");
    }
  });

  it("is gone at once at Off, and when another drag takes it away", async () => {
    const taken = lifted();
    const gone = taken.pose.land(ROW);
    taken.pose.stop();
    await gone;
    expect(taken.cancelled).toEqual([0, 1]);
    expect(taken.node.style.opacity).toBe("0");
    setMotionLevel("off");
    const { node, pose, played } = lifted();
    await pose.land(ROW);
    expect([played.length, node.style.opacity]).toEqual([0, "0"]);
  });
});
