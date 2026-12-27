import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PeekFrameUnder } from "@/components/PeekFrame";
import { WINDOW_RADIUS_PX, windowMediaPlace } from "@/lib/dragGrowth";
import { peekFrameCut } from "@/lib/elementPeek";
import { MOTION_SURFACE_EASE, MOTION_SURFACE_MS } from "@/lib/motion";
import { lightElement } from "@/test/elements";
import { setMotionLevel } from "@/test/motionLevel";
import { DragGrowthPicture, type GrowthSource, type GrowthStage } from "./DragGrowthPicture";

/** The new window's frame, and the element let go at 125 %, both on the page. */
const TO = { x: 300, y: 200, width: 390, height: 640 };
const HELD = { x: 310, y: 220, width: 250, height: 200 };
const SCALE = 1.25;
const ELEMENT_RADIUS = 8;

interface Heard {
  node: HTMLElement;
  frames: Keyframe[];
  timing: KeyframeAnimationOptions;
  finish: () => void;
}

let heard: Heard[] = [];
let queue = new Map<number, FrameRequestCallback>();

beforeEach(() => {
  heard = [];
  queue = new Map();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    id += 1;
    queue.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (one: number) => queue.delete(one));
  // JSDOM has no Web Animations.
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
      let finish = () => {};
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      heard.push({ node: this, frames, timing, finish });
      return { finished };
    },
  });
});

afterEach(() => {
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
  vi.unstubAllGlobals();
});

async function drawFrames(count: number) {
  for (let frame = 0; frame < count; frame += 1) {
    await act(async () => {
      const due = [...queue.values()];
      queue.clear();
      due.forEach((callback) => callback(0));
    });
  }
}

const finishAll = () => act(async () => heard.forEach(({ finish }) => finish()));

function letGo() {
  const held = document.createElement("div");
  const front = document.createElement("div");
  held.append(front);
  const from: GrowthSource = {
    held,
    front,
    frame: front,
    source: { rect: HELD, radius: ELEMENT_RADIUS, fill: "rgb(1, 2, 3)", media: null },
    start: { corner: { x: HELD.x, y: HELD.y }, scale: SCALE, speed: { scale: 0, x: 0, y: 0 } },
  };
  const element = lightElement({ slug: "note" });
  const said: string[] = [];
  const say = { onGrowing: () => said.push("growing"), onGrown: () => said.push("grown"), onFaded: () => said.push("faded") };
  const picture = (stage: GrowthStage) => <DragGrowthPicture element={element} from={from} to={TO} stage={stage} {...say} />;
  const { container, rerender, unmount } = render(picture("growing"));
  const layer = container.querySelector<HTMLElement>("[data-drag-growth]")!;
  return { held, layer, said, unmount, stage: (stage: GrowthStage) => rerender(picture(stage)) };
}

/** The box a node laid out over the whole window is drawn at, on the page. */
function shownAt(transform: unknown) {
  const [x, y, across, down] = String(transform).match(/-?[\d.]+/g)!.map(Number) as [number, number, number, number];
  return { x: TO.x + x, y: TO.y + y, width: TO.width * across, height: TO.height * down };
}

function expectBox(box: typeof TO, expected: typeof TO) {
  for (const side of ["x", "y", "width", "height"] as const) expect(box[side]).toBeCloseTo(expected[side], 1);
}

describe("a dropped element grows into its window (SPEC_DRAG_ACTIONS.md, ДП17 to ДП21)", () => {
  it("goes from the element as it was let go to the window's frame, its corner from one's to the other's (ДП17, ДП18)", () => {
    setMotionLevel("full");
    const { layer } = letGo();
    expect(layer).toHaveStyle({ left: "300px", top: "200px", width: "390px", height: "640px" });

    const frame = heard.find(({ node }) => node.dataset.peekPiece === "shadow")!;
    expectBox(shownAt(frame.frames[0]!.transform), HELD);
    expectBox(shownAt(frame.frames.at(-1)!.transform), TO);
    // What stays once the animation is over is the window's frame.
    expectBox(shownAt(frame.node.style.transform), TO);

    const lines = [...layer.querySelectorAll<HTMLElement>("[data-peek-piece='cornerTopLeft'] > .border")];
    const looks = lines.map((node) => {
      const { frames } = heard.find((one) => one.node === node)!;
      return [node.style.borderRadius, Number(frames[0]!.opacity), Number(frames.at(-1)!.opacity)];
    });
    expect(looks).toEqual([[`${ELEMENT_RADIUS * SCALE}px`, 1, 0], [`${WINDOW_RADIUS_PX}px`, 0, 1]]);
  });

  it("says it grows once its first frames are drawn, that it has grown once all of it stands, and that it faded (ДП21)", async () => {
    setMotionLevel("full");
    const { said, stage } = letGo();
    await drawFrames(1);
    expect(said).toEqual([]);
    await drawFrames(1);
    expect(said).toEqual(["growing"]);
    const [last, ...others] = heard;
    await act(async () => others.forEach(({ finish }) => finish()));
    expect(said).toEqual(["growing"]);
    await act(async () => last!.finish());
    expect(said).toEqual(["growing", "grown"]);
    stage("fading");
    expect(said).toEqual(["growing", "grown"]);
    await finishAll();
    expect(said).toEqual(["growing", "grown", "faded"]);
  });

  it("says nothing more once it is off the page (ДП19)", async () => {
    setMotionLevel("full");
    const unseen = letGo();
    await drawFrames(1);
    unseen.unmount();
    await drawFrames(2);
    const growing = letGo();
    await drawFrames(2);
    growing.unmount();
    const fading = letGo();
    await drawFrames(2);
    await finishAll();
    fading.stage("fading");
    fading.unmount();
    await finishAll();
    expect([unseen.said, growing.said, fading.said]).toEqual([[], ["growing"], ["growing", "grown"]]);
  });

  it("dissolves the element into the still picture of the window in Minimal (ДП20)", () => {
    setMotionLevel("minimal");
    const { held, layer } = letGo();
    expect(heard.map(({ node, frames, timing }) => [node, frames, timing])).toEqual([
      [layer, [{ opacity: "0" }, { opacity: "1" }], { duration: MOTION_SURFACE_MS, easing: MOTION_SURFACE_EASE }],
      [held, [{ opacity: "1" }, { opacity: "0" }], { duration: MOTION_SURFACE_MS, easing: MOTION_SURFACE_EASE }],
    ]);
    expectBox(shownAt(layer.querySelector<HTMLElement>("[data-peek-piece='shadow']")!.style.transform), TO);
  });

  it("stands as the window at once at Off, the element gone, and still says so (ДП20)", async () => {
    setMotionLevel("off");
    const { held, layer, said } = letGo();
    expect(heard).toEqual([]);
    expect([layer.style.opacity, held.style.opacity]).toEqual(["1", "0"]);
    expectBox(shownAt(layer.querySelector<HTMLElement>("[data-peek-piece='shadow']")!.style.transform), TO);
    await drawFrames(2);
    expect(said).toEqual(["growing", "grown"]);
  });

  it("lands the picture where the open element has its first medium, no taller than its page lets it be (ДП18)", () => {
    const wide = windowMediaPlace(TO, { width: 1600, height: 1200 });
    expect({ ...wide, height: Math.round(wide.height) }).toEqual({ x: 16, y: 96, width: 358, height: 269 });
    const tall = windowMediaPlace(TO, { width: 1000, height: 4000 });
    expect(tall.height).toBeLessThanOrEqual(TO.height - 40);
    expect(tall.width / tall.height).toBeCloseTo(1 / 4);
  });

  it.each([
    ["element", 4],
    ["window", 24],
  ] as const)("keeps a corner filled on the way: the %s's, the sharper, lies over the other and alone changes (ДП18)", (over, elementRadius) => {
    const view = { elementRadius, windowRadius: WINDOW_RADIUS_PX, fill: "rgb(1, 2, 3)" };
    const { container } = render(<PeekFrameUnder view={view} cut={peekFrameCut(elementRadius, WINDOW_RADIUS_PX)} shadow={{ radius: WINDOW_RADIUS_PX }} />);
    const shapes = [...container.querySelectorAll<HTMLElement>("[data-peek-piece='cornerTopLeft'] > *")];
    const sharper = Math.min(elementRadius, WINDOW_RADIUS_PX);
    const rounder = Math.max(elementRadius, WINDOW_RADIUS_PX);
    expect(shapes.map((node) => [node.style.borderRadius, node.dataset.peekWeight])).toEqual([[`${rounder}px`, undefined], [`${sharper}px`, over]]);
  });
});
