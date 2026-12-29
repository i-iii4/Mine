import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { APP_MAIN_MIN_WIDTH_PX } from "./appLayout";
import { SPRING_MS, springSettleMs } from "./spring";
import { MODAL_SURFACE_CLASS } from "@/components/ui/modal-window";
import { MOTION_SURFACE_MS, type MotionLevel } from "./motion";
import {
  ELEMENT_PEEK_MARGIN_PX,
  ELEMENT_PEEK_MIN_AREA_WIDTH_PX,
  peekAreaHoldsWindow,
  holdPeekWheelGuard,
  peekWheelDropped,
  ELEMENT_PEEK_CENTER_SCALE,
  ELEMENT_PEEK_CONTENT_FADE_MS,
  ELEMENT_PEEK_CONTENT_IN_FROM_MS,
  ELEMENT_PEEK_SPRING_MS,
  ELEMENT_PEEK_SPRING_RESPONSE_S,
  ELEMENT_PEEK_FRAME_STEP_MS,
  ELEMENT_PEEK_INPUT_WINDOW_MS,
  ELEMENT_PEEK_MAX_WIDTH,
  ELEMENT_PEEK_NUDGE_OFFSET_PX,
  ELEMENT_PEEK_NUDGE_SCALE,
  elementPeekStackedMaxWidth,
  carriedPeekMediaPlace,
  carriedPeekImage,
  carriedPeekRect,
  centerPeekRect,
  centredPeekRect,
  coverPeekRect,
  intersectPeekRect,
  lerpPeekRect,
  peekBoxTransform,
  peekClosingKind,
  peekCoverEdge,
  peekInputByKey,
  peekLinePose,
  peekMotionEase,
  peekPoseAt,
  peekPoseKeyframes,
  peekPoseTransform,
  peekSwitchExitKeyframes,
  peekSwitchExitKind,
  PEEK_LINE_NUDGE_SHARE,
  PEEK_POSE_NUDGED,
  PEEK_POSE_REST,
  PEEK_POSE_RISE_FROM,
  PEEK_POSE_SUNK,
  peekContentOpacity,
  peekFrameCut,
  peekFramePieceBoxes,
  peekFrameTransforms,
  peekLaidMediaTransforms,
  peekMediaTransforms,
  peekOpeningFrom,
  peekOpeningKind,
  peekViewWayKind,
  peekRideOpacity,
  mainPeekTile,
  pairPeekGallery,
  peekTileEdgeRects,
  peekTileEdges,
  peekSpringSettled,
  peekSurfaceTransforms,
  peekNudgeTransform,
  peekWindowLayout,
  stepPeekSpring,
  type PeekInput,
  type PeekOpeningFrom,
  type PeekRect,
  type PeekSpring,
} from "./elementPeek";

/** The numbers of a transform `translate(x, y) scale(sx, sy)`. */
function parse(transform: string) {
  const match = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\((-?[\d.e-]+), (-?[\d.e-]+)\)/.exec(transform);
  if (!match) throw new Error(`Not a box transform: ${transform}`);
  const [, x, y, sx, sy] = match.map(Number);
  return { x: x!, y: y!, sx: sx!, sy: sy! };
}

/** Where `transform` (origin at the top left) puts a box laid out as `laid`. */
function apply(laid: PeekRect, transform: string): PeekRect {
  const t = parse(transform);
  return { x: laid.x + t.x, y: laid.y + t.y, width: laid.width * t.sx, height: laid.height * t.sy };
}

function expectRect(actual: PeekRect, expected: PeekRect, digits = 3) {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
  expect(actual.width).toBeCloseTo(expected.width, digits);
  expect(actual.height).toBeCloseTo(expected.height, digits);
}

function run(spring: PeekSpring, frameMs: number, untilSettled = true) {
  const positions: number[] = [];
  let elapsed = 0;
  let current = spring;
  while (elapsed < 2000) {
    current = stepPeekSpring(current, frameMs);
    elapsed += frameMs;
    positions.push(current.position);
    if (untilSettled && peekSpringSettled(current)) break;
  }
  return { positions, elapsed, spring: current };
}

const WINDOW = { x: 0, y: 0, width: 1000, height: 700 };
const ELEMENT = { x: -120, y: 260, width: 200, height: 150 };

describe("element peek spring (SPEC_ELEMENT_PEEK.md, «Величины», О12)", () => {
  it("has a response of its own, faster than the interface's spring, its time by the same rule", () => {
    expect(ELEMENT_PEEK_SPRING_RESPONSE_S).toBe(0.25);
    expect(ELEMENT_PEEK_SPRING_MS).toBe(springSettleMs(0.25));
    expect(ELEMENT_PEEK_SPRING_MS).toBeLessThan(SPRING_MS);
    // The interface's spring keeps its own: 0.3 s lands in 441 ms.
    expect(springSettleMs(0.3)).toBe(SPRING_MS);
  });

  it("lands from rest in its own time, never past its target", () => {
    const { positions, elapsed } = run({ position: 0, velocity: 0, target: 1 }, 1);
    expect(Math.abs(elapsed - ELEMENT_PEEK_SPRING_MS)).toBeLessThanOrEqual(1);
    expect(Math.max(...positions)).toBeLessThanOrEqual(1);
    for (let index = 1; index < positions.length; index += 1) {
      expect(positions[index]!).toBeGreaterThanOrEqual(positions[index - 1]!);
    }
  });

  it("turns back from where it is: no jump, no break in speed, no overshoot", () => {
    const growing = run({ position: 0, velocity: 0, target: 1 }, 16, false);
    // A third of the way into the growth.
    let spring = { position: 0, velocity: 0, target: 1 as const } as PeekSpring;
    for (let frame = 0; frame < 9; frame += 1) spring = stepPeekSpring(spring, 16);
    expect(growing.positions.length).toBeGreaterThan(9);
    const turned: PeekSpring = { ...spring, target: 0 };
    const next = stepPeekSpring(turned, 0.1);
    // A tenth of a millisecond on, the window has barely moved and keeps
    // its speed.
    expect(Math.abs(next.position - spring.position)).toBeLessThan(0.01);
    expect(next.velocity).toBeCloseTo(spring.velocity, 0);
    const back = run(turned, 4);
    expect(Math.min(...back.positions)).toBeGreaterThanOrEqual(0);
    expect(back.spring.position).toBeCloseTo(0, 2);
  });

  it("steps a long frame as one frame: slower, never a jump", () => {
    const long = stepPeekSpring({ position: 0, velocity: 0, target: 1 }, 500);
    const capped = stepPeekSpring({ position: 0, velocity: 0, target: 1 }, ELEMENT_PEEK_FRAME_STEP_MS);
    expect(long.position).toBeCloseTo(capped.position, 10);
    expect(ELEMENT_PEEK_FRAME_STEP_MS).toBeLessThan(18);
    // Its fastest frame moves less than a sixth of the way.
    let spring: PeekSpring = { position: 0, velocity: 0, target: 1 };
    let largest = 0;
    for (let frame = 0; frame < 40; frame += 1) {
      const next = stepPeekSpring(spring, 1000);
      largest = Math.max(largest, next.position - spring.position);
      spring = next;
    }
    expect(largest).toBeLessThan(1 / 6);
  });
});

describe("element peek content timing (О10, п. 4; О11, п. 1)", () => {
  it("shows the content over the second half of an opening", () => {
    const half = ELEMENT_PEEK_SPRING_MS / 2;
    expect(ELEMENT_PEEK_CONTENT_IN_FROM_MS).toBe(half);
    expect(peekContentOpacity("in", 0, 0)).toBe(0);
    expect(peekContentOpacity("in", half - 1, 0)).toBe(0);
    expect(peekContentOpacity("in", half + half / 2, 0)).toBeCloseTo(0.5, 5);
    expect(peekContentOpacity("in", ELEMENT_PEEK_SPRING_MS, 0)).toBe(1);
  });

  it("hides the content over the first third of a closing", () => {
    expect(ELEMENT_PEEK_CONTENT_FADE_MS).toBe(ELEMENT_PEEK_SPRING_MS / 3);
    expect(peekContentOpacity("out", 0, 1)).toBe(1);
    expect(peekContentOpacity("out", ELEMENT_PEEK_CONTENT_FADE_MS, 1)).toBe(0);
    expect(peekContentOpacity("out", ELEMENT_PEEK_SPRING_MS, 1)).toBe(0);
  });

  it("goes on from where a reversal found it", () => {
    expect(peekContentOpacity("in", 10, 0.4)).toBe(0.4);
    expect(peekContentOpacity("out", ELEMENT_PEEK_CONTENT_FADE_MS / 2, 0.4)).toBeCloseTo(0.2, 5);
  });
});

describe("element peek gallery tiles (О10, п. 3; О11, п. 2)", () => {
  it("fades the riding parts out over an opening's first third and in over a closing's first", () => {
    expect(peekRideOpacity("in", 0, 1)).toBe(1);
    expect(peekRideOpacity("in", ELEMENT_PEEK_CONTENT_FADE_MS / 2, 1)).toBeCloseTo(0.5, 5);
    expect(peekRideOpacity("in", ELEMENT_PEEK_CONTENT_FADE_MS, 1)).toBe(0);
    // Back with the element from the closing's start: whole by its first third.
    expect(peekRideOpacity("out", 0, 0)).toBe(0);
    expect(peekRideOpacity("out", ELEMENT_PEEK_CONTENT_FADE_MS / 2, 0)).toBeCloseTo(0.5, 5);
    expect(peekRideOpacity("out", ELEMENT_PEEK_CONTENT_FADE_MS, 0)).toBe(1);
    // A reversal goes on from where it found them.
    expect(peekRideOpacity("out", 10, 0.4)).toBe(0.4);
  });

  it("pairs each tile with the first media of its file the window shows, by the file, not the order", () => {
    const frames = [
      { source: "b", shown: true },
      { source: "a", shown: true },
      { source: "c", shown: false },
      { source: "a", shown: true },
    ];
    expect(pairPeekGallery(["a", "b", "c", "d"], frames)).toEqual([1, 0, -1, -1]);
    // A second tile of the same file takes the next media of it.
    expect(pairPeekGallery(["a", "a", "a"], frames)).toEqual([1, 3, -1]);
  });

  it("flies the tile of the window's first picture a tile has, the main one if any has it", () => {
    expect(mainPeekTile([1, 0, -1, -1])).toBe(1);
    expect(mainPeekTile([-1, 2, 1, -1])).toBe(2);
    expect(mainPeekTile([-1, -1])).toBe(-1);
  });

  it("carries a tile with the element's frame, stretched as the frame is, landing on itself", () => {
    const element = { x: 100, y: 100, width: 200, height: 300 };
    const tile = { x: 150, y: 120, width: 50, height: 60 };
    expect(carriedPeekRect(element, element, tile)).toEqual(tile);
    expect(carriedPeekRect(element, { x: 0, y: 0, width: 400, height: 900 }, tile)).toEqual({ x: 100, y: 60, width: 100, height: 180 });
  });

  it("finds the seams between tiles and lays each half along its tile, the crossing whole", () => {
    const boxes = [
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 101, y: 0, width: 100, height: 100 },
      { x: 0, y: 101, width: 100, height: 100 },
      { x: 101, y: 101, width: 100, height: 100 },
    ];
    const edges = peekTileEdges(boxes);
    expect(edges[0]).toEqual([{ side: "right", width: 0.5, across: [1] }, { side: "bottom", width: 0.5, across: [2] }]);
    expect(edges[3]).toEqual([{ side: "left", width: 0.5, across: [2] }, { side: "top", width: 0.5, across: [1] }]);
    expect(peekTileEdgeRects(boxes[0]!, edges[0]!)).toEqual([
      { x: 100, y: 0, width: 0.5, height: 100 },
      // Under the tile and across its own half of the seam beside it.
      { x: 0, y: 100, width: 100.5, height: 0.5 },
    ]);
    // Twice the size: the halves keep their width on screen, but one
    // carried with the tile, which doubles with it.
    const twice = { x: 0, y: 0, width: 200, height: 200 };
    expect(peekTileEdgeRects(twice, edges[0]!, boxes[0])[0]).toEqual({ x: 200, y: 0, width: 0.5, height: 200 });
    const carried = edges[0]!.map((edge) => ({ ...edge, carried: true }));
    expect(peekTileEdgeRects(twice, carried, boxes[0])[0]).toEqual({ x: 200, y: 0, width: 1, height: 200 });
  });

  it("keeps a carried tile's picture unstretched, covering its box as it covered the tile", () => {
    const from = { clip: { x: 0, y: 0, width: 100, height: 100 }, image: { x: -25, y: 0, width: 150, height: 100 } };
    expect(carriedPeekImage(from, from.clip)).toEqual(from.image);
    // Stretched twice across, three times down: scaled three times both ways.
    expect(carriedPeekImage(from, { x: 0, y: 0, width: 200, height: 300 })).toEqual({ x: -125, y: 0, width: 450, height: 300 });
  });

  it("draws a picture laid out at its place in the element with no transform there", () => {
    const clip = { x: 10, y: 20, width: 100, height: 80 };
    const image = { x: -5, y: 20, width: 130, height: 80 };
    const laidImage = { x: -15, y: 0, width: 130, height: 80 };
    expect(peekLaidMediaTransforms(clip, laidImage, clip, image)).toEqual({
      clip: "translate(0px, 0px) scale(1, 1)",
      image: "translate(0px, 0px) scale(1, 1)",
    });
  });
});

describe("element peek geometry (О3, О10, О11)", () => {
  it("cuts the window at the top row's edge by its element and at its own top in its place, never lower than the row", () => {
    expect([0, 0.5, 1].map((share) => peekCoverEdge(80, 40, share))).toEqual([80, 60, 40]);
    // A window that stands below the row is cut by the row alone.
    expect([0, 0.5, 1].map((share) => peekCoverEdge(20, 40, share))).toEqual([20, 20, 20]);
  });

  it("interpolates a box side by side and scales it about its centre", () => {
    expectRect(lerpPeekRect(ELEMENT, WINDOW, 0), ELEMENT);
    expectRect(lerpPeekRect(ELEMENT, WINDOW, 1), WINDOW);
    expectRect(lerpPeekRect(ELEMENT, WINDOW, 0.5), { x: -60, y: 130, width: 600, height: 425 });
    expectRect(centerPeekRect(WINDOW, ELEMENT_PEEK_CENTER_SCALE), { x: 25, y: 17.5, width: 950, height: 665 });
  });

  it("keeps the part of a box inside another, an empty box at the nearest edge otherwise", () => {
    expectRect(intersectPeekRect({ x: -50, y: 10, width: 100, height: 40 }, WINDOW), { x: 0, y: 10, width: 50, height: 40 });
    expectRect(intersectPeekRect({ x: 100, y: -300, width: 100, height: 100 }, WINDOW), { x: 100, y: 0, width: 100, height: 0 });
  });

  it("covers a box with a picture as object-cover does", () => {
    expectRect(coverPeekRect({ x: 0, y: 0, width: 100, height: 100 }, 200, 100), { x: -50, y: 0, width: 200, height: 100 });
    expectRect(coverPeekRect({ x: 0, y: 0, width: 200, height: 50 }, 100, 100), { x: 0, y: -75, width: 200, height: 200 });
  });

  it("maps a laid-out box onto a shown one", () => {
    expectRect(apply(WINDOW, peekBoxTransform(WINDOW, ELEMENT)), ELEMENT);
  });
});

describe("element peek step back (О15)", () => {
  it("takes its values from the window's own: half its leaving scale, half of M", () => {
    expect(ELEMENT_PEEK_NUDGE_SCALE).toBeCloseTo(1 - 0.05 / 6, 6);
    expect(ELEMENT_PEEK_NUDGE_OFFSET_PX).toBeCloseTo(40 / 6, 6);
  });

  it("moves the window down and back by its share, nothing at its place", () => {
    expect(peekNudgeTransform(0)).toBe("");
    expect(peekNudgeTransform(1)).toBe("translateY(6.667px) scale(0.991667)");
    expect(peekNudgeTransform(0.5)).toBe("translateY(3.333px) scale(0.995833)");
  });
});

describe("element peek window width (О3, О8)", () => {
  const PAD = 32;

  it("puts the panel beside the content while the widest window the right part holds has room for it", () => {
    // 4 × pad + W + the panel's 320 and its line, the window's line on both
    // sides: 128 + 680 + 321 + 2.
    expect(peekWindowLayout(1131, 680, PAD)).toBe("rail");
    expect(peekWindowLayout(1130, 680, PAD)).toBe("stacked");
    // A narrower content needs less room.
    expect(peekWindowLayout(851, 400, PAD)).toBe("rail");
    expect(peekWindowLayout(850, 400, PAD)).toBe("stacked");
  });

  it("decides by the place, not by the window's width: a window narrowed to its content widens again", () => {
    // Narrowed to a 400 px content the window is 466 px wide; the place
    // decides the panel beside it once it holds 851 px.
    expect(peekWindowLayout(900, 400, PAD)).toBe("rail");
  });

  it("is no wider than the content and its insets with the panel under it, the panel's widest beside it", () => {
    expect(elementPeekStackedMaxWidth(400)).toBe("calc(402px + 2 * var(--element-content-pad))");
    expect(ELEMENT_PEEK_MAX_WIDTH).toBe("calc(1001px + 4 * var(--element-content-pad) + 2px)");
  });

  it("narrows and widens the window about its centre", () => {
    expectRect(centredPeekRect(WINDOW, 600), { x: 200, y: 0, width: 600, height: 700 });
    expectRect(centredPeekRect(WINDOW, 1200), { x: -100, y: 0, width: 1200, height: 700 });
  });
});

describe("element peek frame pieces (О12: no corner, line or letter stretched)", () => {
  const cut = peekFrameCut(0, 3);

  it("cuts round the larger corner, a corner piece overlapping the edges beside it", () => {
    expect(cut).toEqual({ round: 3, corner: 5 });
    expect(peekFrameCut(12, 3)).toEqual({ round: 12, corner: 14 });
  });

  it("puts every piece where the shown frame's own piece stands", () => {
    const transforms = peekFrameTransforms(WINDOW, ELEMENT, cut);
    const laid = peekFramePieceBoxes(WINDOW.width, WINDOW.height, cut);
    const shown = peekFramePieceBoxes(ELEMENT.width, ELEMENT.height, cut);
    for (const piece of Object.keys(laid) as (keyof typeof laid)[]) {
      const target = shown[piece];
      expectRect(apply(laid[piece], transforms[piece]), { ...target, x: target.x + ELEMENT.x, y: target.y + ELEMENT.y });
    }
  });

  it("scales lines only along themselves and never scales a corner", () => {
    const transforms = peekFrameTransforms(WINDOW, ELEMENT, cut);
    expect(parse(transforms.lineTop).sy).toBe(1);
    expect(parse(transforms.lineBottom).sy).toBe(1);
    expect(parse(transforms.lineLeft).sx).toBe(1);
    expect(parse(transforms.lineRight).sx).toBe(1);
    for (const corner of ["cornerTopLeft", "cornerTopRight", "cornerBottomLeft", "cornerBottomRight"] as const) {
      const t = parse(transforms[corner]);
      expect([t.sx, t.sy]).toEqual([1, 1]);
    }
  });

  it("keeps the bands of fill off the corners' curve", () => {
    const boxes = peekFramePieceBoxes(200, 150, cut);
    expect(boxes.bandAcross.y).toBe(cut.round);
    expect(boxes.bandDown.x).toBe(cut.round);
    expect(boxes.cornerTopLeft.width).toBeGreaterThan(cut.round);
  });

  it("scales the surface to the frame and the content back to its own size, on the frame's centre", () => {
    const { surface, content } = peekSurfaceTransforms(WINDOW, ELEMENT);
    const s = parse(surface);
    const c = parse(content);
    // The content's net scale is one: no letter is stretched.
    expect(s.sx * c.sx).toBeCloseTo(1, 3);
    expect(s.sy * c.sy).toBeCloseTo(1, 3);
    // The content box (inside the 1px line) lands centred on the shown frame.
    const left = s.x + (1 + c.x) * s.sx;
    const top = s.y + (1 + c.y) * s.sy;
    expect(left + (WINDOW.width - 2) / 2).toBeCloseTo(ELEMENT.x + ELEMENT.width / 2, 2);
    expect(top + (WINDOW.height - 2) / 2).toBeCloseTo(ELEMENT.y + ELEMENT.height / 2, 2);
  });
});

describe("element peek picture (О10, п. 3)", () => {
  const laid = WINDOW;
  const clip = { x: 10, y: 20, width: 200, height: 100 };
  const image = { x: -40, y: 20, width: 300, height: 100 };

  it("shows the picture through its clip, uniformly scaled", () => {
    const transforms = peekMediaTransforms(laid, clip, image);
    expectRect(apply(laid, transforms.clip), clip);
    const c = parse(transforms.clip);
    const i = parse(transforms.image);
    const shownImage = {
      x: c.x + i.x * c.sx,
      y: c.y + i.y * c.sy,
      width: laid.width * i.sx * c.sx,
      height: laid.height * i.sy * c.sy,
    };
    expectRect(shownImage, image, 2);
  });

  it("goes from the element's crop to the whole picture with no switch", () => {
    // A 3:2 picture cropped square in the element, whole in the window.
    const elementClip = { x: 0, y: 0, width: 100, height: 100 };
    const elementImage = coverPeekRect(elementClip, 300, 200);
    const windowImage = { x: 200, y: 100, width: 600, height: 400 };
    let previousVisibleShare = 0;
    for (let step = 0; step <= 10; step += 1) {
      const p = step / 10;
      const shownClip = lerpPeekRect(elementClip, windowImage, p);
      const shownImage = lerpPeekRect(elementImage, windowImage, p);
      // The picture keeps its proportion all the way.
      expect(shownImage.width / shownImage.height).toBeCloseTo(1.5, 6);
      // The share of the picture shown only grows, to the whole of it.
      const share = (shownClip.width * shownClip.height) / (shownImage.width * shownImage.height);
      expect(share).toBeGreaterThanOrEqual(previousVisibleShare - 1e-9);
      previousVisibleShare = share;
    }
    expect(previousVisibleShare).toBeCloseTo(1, 6);
  });

  it("carries the element's crop into a window without a frame for it", () => {
    const place = carriedPeekMediaPlace(ELEMENT, { clip: ELEMENT, image: ELEMENT }, WINDOW, 4, 3);
    expectRect(place.clip, WINDOW);
    expect(place.image.width / place.image.height).toBeCloseTo(4 / 3, 6);
  });
});

describe("element peek opening and closing (О10, О11; SPEC_MOTION_LEVELS.md)", () => {
  const input = (overrides: Partial<PeekInput>): PeekInput => ({
    kind: "pointer",
    at: 1000,
    feedElementSlug: null,
    onGraph: false,
    ...overrides,
  });

  it("reads what opened the element from the last input, a key wherever the focus was (ОУ1)", () => {
    expect(peekOpeningFrom(input({ feedElementSlug: "a" }), "a", 1010)).toBe("element");
    expect(peekOpeningFrom(input({ onGraph: true }), "a", 1010)).toBe("element");
    expect(peekOpeningFrom(input({ feedElementSlug: "b" }), "a", 1010)).toBe("elsewhere");
    // Enter in the feed and Enter in the search alike.
    expect(peekOpeningFrom(input({ kind: "key" }), "a", 1010)).toBe("keyboard");
    expect(peekOpeningFrom(input({ feedElementSlug: "a" }), "a", 1000 + ELEMENT_PEEK_INPUT_WINDOW_MS + 1)).toBe("elsewhere");
    expect(peekOpeningFrom(input({ kind: "key" }), "a", 1000 + ELEMENT_PEEK_INPUT_WINDOW_MS + 1)).toBe("elsewhere");
    expect(peekOpeningFrom(null, "a", 0)).toBe("elsewhere");
  });

  it("counts a change of place as a key's while the key is recent (ОУ1)", () => {
    expect(peekInputByKey(input({ kind: "key" }), 1010)).toBe(true);
    expect(peekInputByKey(input({ kind: "key" }), 1000 + ELEMENT_PEEK_INPUT_WINDOW_MS)).toBe(true);
    expect(peekInputByKey(input({ kind: "key" }), 1000 + ELEMENT_PEEK_INPUT_WINDOW_MS + 1)).toBe(false);
    expect(peekInputByKey(input({ kind: "pointer" }), 1010)).toBe(false);
    expect(peekInputByKey(null, 1010)).toBe(false);
  });

  it("opens by the table of events on each level: a key and the tab at once everywhere", () => {
    const open = (from: PeekOpeningFrom, level: MotionLevel, restored = false) => peekOpeningKind({ from, restored, level });
    // Full: out of the element or the centre (О10).
    expect(open("element", "full")).toBe("element");
    expect(open("elsewhere", "full")).toBe("center");
    // Minimal: the rise from wherever the pointer opened it (ОУ2).
    expect(open("element", "minimal")).toBe("rise");
    expect(open("elsewhere", "minimal")).toBe("rise");
    // Off: at once (ОУ8).
    expect(open("element", "off")).toBe("instant");
    expect(open("elsewhere", "off")).toBe("instant");
    for (const level of ["full", "minimal", "off"] as const) {
      expect(open("keyboard", level)).toBe("instant");
      expect(open("element", level, true)).toBe("instant");
    }
  });

  // О17, ОУ7 (user's decision of 12.11.2026): between the window and the full
  // page by the edges on Full and Minimal, at once at Off and by a key.
  it("goes between the window and the full page by its edges, at once at Off and by a key", () => {
    expect(peekViewWayKind({ level: "full", byKey: false })).toBe("expand");
    expect(peekViewWayKind({ level: "minimal", byKey: false })).toBe("expand");
    expect(peekViewWayKind({ level: "off", byKey: false })).toBe("instant");
    for (const level of ["full", "minimal", "off"] as const) {
      expect(peekViewWayKind({ level, byKey: true })).toBe("instant");
    }
  });

  // О16 (user's decision of 30.10.2026): the window's place, the right part
  // less `M` on either side, no narrower than `F_min`.
  it("holds the window over a right part wider than 470 px, from `F_min` and `M` alone", () => {
    expect(ELEMENT_PEEK_MIN_AREA_WIDTH_PX).toBe(APP_MAIN_MIN_WIDTH_PX + 2 * ELEMENT_PEEK_MARGIN_PX);
    expect(ELEMENT_PEEK_MIN_AREA_WIDTH_PX).toBe(470);
    expect(peekAreaHoldsWindow(469)).toBe(false);
    // 100vw of a window of 470 in WebKit, and the window itself.
    expect(peekAreaHoldsWindow(469.984375)).toBe(false);
    expect(peekAreaHoldsWindow(470)).toBe(false);
    expect(peekAreaHoldsWindow(471)).toBe(true);
  });

  // SPEC_DRAG_ACTIONS.md, ДП6 (user's decision of 26.12.2026): a drop opens
  // the smallest window of Mine.
  it("stands the element full page in a window opened by a drop", () => {
    const rust = readFileSync("src-tauri/src/domain/windows.rs", "utf8");
    const width = Number(/const WINDOW_MIN_WIDTH_PX: u32 = (\d+);/.exec(rust)?.[1]);
    expect(width).toBe(390);
    expect(peekAreaHoldsWindow(width)).toBe(false);
  });

  it("closes in Full the way it came, to the centre when its element is gone", () => {
    const close = (overrides: Partial<Parameters<typeof peekClosingKind>[0]>) => peekClosingKind({
      openedAs: "element",
      level: "full",
      elementOnScreen: true,
      ...overrides,
    });
    expect(close({})).toBe("element");
    expect(close({ elementOnScreen: false })).toBe("center");
    expect(close({ openedAs: "center" })).toBe("center");
    expect(close({ openedAs: "fade" })).toBe("fade");
  });

  it("sinks away in Minimal however it opened, and closes at once at Off (ОУ3, ОУ8)", () => {
    for (const openedAs of ["element", "center", "fade", "instant", "rise", "expand"] as const) {
      for (const elementOnScreen of [true, false]) {
        expect(peekClosingKind({ openedAs, level: "minimal", elementOnScreen })).toBe("sink");
        expect(peekClosingKind({ openedAs, level: "off", elementOnScreen })).toBe("instant");
      }
    }
  });

  // О11 (user's decision of 05.11.2026): a change of collection or view.
  it("leaves a change of collection or view in Full in the dialogs' time, down by the close hint's step, with no scale", () => {
    // Поверхность's time, the dialogs' own (SPEC_MOTION_LEVELS.md, О4, РД1).
    expect(MODAL_SURFACE_CLASS).toContain("data-[state=closed]:duration-(--motion-surface-exit)");
    expect(ELEMENT_PEEK_NUDGE_OFFSET_PX).toBeCloseTo(6.667, 3);
    expect(peekSwitchExitKeyframes()).toEqual({
      window: { opacity: 0, transform: "translateY(6.667px)" },
      scrim: { opacity: 0 },
    });
  });

  it("leaves a change of place by the level: Full fades down, Minimal sinks, Off and a key at once (ОУ1, ОУ3, ОУ8)", () => {
    expect(peekSwitchExitKind({ level: "full", byKey: false })).toBe("switch");
    expect(peekSwitchExitKind({ level: "minimal", byKey: false })).toBe("sink");
    expect(peekSwitchExitKind({ level: "off", byKey: false })).toBe("instant");
    for (const level of ["full", "minimal", "off"] as const) {
      expect(peekSwitchExitKind({ level, byKey: true })).toBe("instant");
    }
  });
});

describe("Minimal's rise, sink and hint step (SPEC_MOTION_LEVELS.md, ОУ2–ОУ4)", () => {
  it("rises from faded, the motion shift low and the motion scale, to its place", () => {
    expect(PEEK_POSE_RISE_FROM).toEqual({ y: ELEMENT_PEEK_NUDGE_OFFSET_PX, scale: ELEMENT_PEEK_CENTER_SCALE, opacity: 0 });
    expect(PEEK_POSE_REST).toEqual({ y: 0, scale: 1, opacity: 1 });
    expect(peekPoseTransform(PEEK_POSE_RISE_FROM)).toBe("translateY(6.667px) scale(0.95)");
    expect(peekPoseTransform(PEEK_POSE_REST)).toBe("translateY(0px) scale(1)");
  });

  it("puts the hint's step and the end of the leaving on one line: a sixth of it, then 40 px and 95 %", () => {
    expect(PEEK_LINE_NUDGE_SHARE).toBeCloseTo(1 / 6, 12);
    expect(PEEK_POSE_NUDGED.y).toBeCloseTo(ELEMENT_PEEK_NUDGE_OFFSET_PX, 12);
    expect(PEEK_POSE_NUDGED.scale).toBeCloseTo(ELEMENT_PEEK_NUDGE_SCALE, 12);
    expect(PEEK_POSE_NUDGED.opacity).toBe(1);
    expect(PEEK_POSE_SUNK).toEqual({ y: ELEMENT_PEEK_MARGIN_PX, scale: ELEMENT_PEEK_CENTER_SCALE, opacity: 0 });
    for (const share of [0, 0.1, 1 / 6, 0.5, 1]) {
      const pose = peekLinePose(share);
      expect(Math.abs(pose.y / ELEMENT_PEEK_MARGIN_PX - (1 - pose.scale) / (1 - ELEMENT_PEEK_CENTER_SCALE))).toBeLessThan(1e-12);
    }
  });

  it("stays on the line on its way from any point of it to the end: no jump, no second transform (ОУ4)", () => {
    for (const start of [0, 0.05, 1 / 6]) {
      const move = { from: peekLinePose(start), to: PEEK_POSE_SUNK, duration: MOTION_SURFACE_MS };
      let previous = start;
      for (let elapsed = 0; elapsed <= MOTION_SURFACE_MS; elapsed += MOTION_SURFACE_MS / 12) {
        const pose = peekPoseAt(move, elapsed);
        const share = pose.y / ELEMENT_PEEK_MARGIN_PX;
        expect(Math.abs(share - (1 - pose.scale) / (1 - ELEMENT_PEEK_CENTER_SCALE))).toBeLessThan(0.002);
        expect(share).toBeGreaterThanOrEqual(previous - 1e-12);
        previous = share;
      }
      expect(peekPoseAt(move, 0).y).toBeCloseTo(start * ELEMENT_PEEK_MARGIN_PX, 9);
      expect(peekPoseAt(move, MOTION_SURFACE_MS)).toEqual(PEEK_POSE_SUNK);
    }
  });

  it("goes on the surface curve, the leaving's first frame faster than the step's spring anywhere on its way (ОУ4, rule 3)", () => {
    expect(peekMotionEase(0)).toBe(0);
    expect(peekMotionEase(1)).toBe(1);
    // cubic-bezier(0.2, 0, 0, 1): past most of the path at half its time,
    // from a soft start.
    expect(peekMotionEase(0.5)).toBeGreaterThan(0.85);
    expect(peekMotionEase(16.7 / MOTION_SURFACE_MS)).toBeLessThan(0.2);
    // The step answers the pointer on the window's spring («Режимы»): a
    // critically damped spring is fastest at 1/ω, by step × ω / e.
    const omega = (2 * Math.PI) / ELEMENT_PEEK_SPRING_RESPONSE_S;
    const fastestStep = (ELEMENT_PEEK_NUDGE_OFFSET_PX * omega) / Math.E / 1000;
    const frame = 1000 / 60;
    for (const start of [0, 0.05, 1 / 6]) {
      const leaving = { from: peekLinePose(start), to: PEEK_POSE_SUNK, duration: MOTION_SURFACE_MS };
      // px per ms over the first frame after the press.
      const firstFrame = (peekPoseAt(leaving, frame).y - peekPoseAt(leaving, 0).y) / frame;
      expect(firstFrame).toBeGreaterThan(fastestStep);
    }
  });

  it("gives the window and its scrim one opacity, the window one transform (УД6)", () => {
    expect(peekPoseKeyframes(peekLinePose(0.5, 0.25))).toEqual({
      window: { transform: "translateY(20px) scale(0.975)", opacity: 0.25 },
      scrim: { opacity: 0.25 },
    });
  });
});

// О6 (user's request of 30.10.2026, «Исправь прокрутку»): the wheel aimed
// under the element's window goes nowhere while the window is on the page.
describe("the wheel under the element's window", () => {
  function page() {
    document.body.innerHTML = `
      <aside data-sidebar><div data-sidebar-scroll><p id="sidebar">row</p></div></aside>
      <main><div data-grid-scroll><p id="feed">element</p></div>
        <div data-detail-root><p id="full">full page</p></div></main>
      <div data-element-peek-area>
        <div data-element-peek-scrim id="scrim"></div>
        <div data-element-peek-surface><div data-detail-root><p id="window">element in its window</p></div></div>
      </div>
      <div role="menu" data-menu-surface><p id="menu">collection</p></div>`;
    return (id: string) => document.getElementById(id)!;
  }

  function wheel(target: Element): WheelEvent {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40 });
    target.dispatchEvent(event);
    return event;
  }

  it("drops the wheel aimed at the feed and the scrim, not the window, the sidebar, a menu or the full page", () => {
    const at = page();
    expect(peekWheelDropped(at("feed"))).toBe(true);
    expect(peekWheelDropped(at("scrim"))).toBe(true);
    expect(peekWheelDropped(at("window"))).toBe(false);
    expect(peekWheelDropped(at("full"))).toBe(false);
    expect(peekWheelDropped(at("sidebar"))).toBe(false);
    expect(peekWheelDropped(at("menu"))).toBe(false);
    expect(peekWheelDropped(null)).toBe(false);
  });

  it("holds the dropped wheel before anything under it hears it, and lets go once removed", () => {
    const at = page();
    const heard = vi.fn();
    at("feed").addEventListener("wheel", heard);
    const release = holdPeekWheelGuard();
    try {
      // Every event of a gesture, its momentum's too, is one more wheel event.
      for (let event = 0; event < 3; event += 1) expect(wheel(at("feed")).defaultPrevented).toBe(true);
      expect(heard).not.toHaveBeenCalled();
      expect(wheel(at("scrim")).defaultPrevented).toBe(true);
      expect(wheel(at("window")).defaultPrevented).toBe(false);
      expect(wheel(at("sidebar")).defaultPrevented).toBe(false);
    } finally {
      release();
    }
    expect(wheel(at("feed")).defaultPrevented).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
    document.body.innerHTML = "";
  });
});
