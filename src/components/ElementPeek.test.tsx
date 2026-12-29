import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef, useLayoutEffect } from "react";
import type { LightElement } from "@/types";
import {
  ELEMENT_PEEK_MARGIN_PX,
  ELEMENT_PEEK_NUDGE_OFFSET_PX,
  ELEMENT_PEEK_PREPARE_MAX_MS,
  ELEMENT_PEEK_TOP_INSET_PX,
  FRAME_LINE_PX,
  getPeekHiddenSlug,
  peekNudgeTransform,
  peekPoseAt,
  peekPoseKeyframes,
  recordPeekInput,
  registerPeekGraphSource,
  PEEK_POSE_REST,
  PEEK_POSE_RISE_FROM,
  PEEK_POSE_SUNK,
} from "@/lib/elementPeek";
import { MOTION_SPRING_MOVE_MS, MOTION_SURFACE_EASE, MOTION_SURFACE_MS, type MotionLevel } from "@/lib/motion";
import { setMotionLevel } from "@/test/motionLevel";
import { HOVER_INTENT } from "@/lib/hoverIntent";
import { setPeekWidth } from "@/lib/elementView";
import { ElementPeek, ElementPeekArea, ElementPeekPlate, type ElementPeekOpening, type ElementPeekProps } from "./ElementPeek";
import { useDetailFrame } from "./detailFrame";
import { TooltipProvider } from "./ui/tooltip";
import { ViewToggleIcon } from "./ViewToggleIcon";

const windowCommands = vi.hoisted(() => ({ startWindowDrag: vi.fn(async () => {}) }));
vi.mock("@/lib/commands", async (original) => ({
  ...(await original<typeof import("@/lib/commands")>()),
  startWindowDrag: windowCommands.startWindowDrag,
}));

/** A press at `x, y` that travels past the chrome's threshold, or lets go
 *  where it began, and the click the browser sends after either. */
function pressOn(node: Element, x: number, y: number) {
  fireEvent.pointerDown(node, { button: 0, pointerId: 7, clientX: x, clientY: y });
  const end = (toX: number) => {
    fireEvent.pointerUp(window, { pointerId: 7, clientX: toX, clientY: y });
    fireEvent.click(node, { clientX: toX, clientY: y, detail: 1 });
  };
  return {
    drag: () => {
      fireEvent.pointerMove(window, { pointerId: 7, clientX: x + 12, clientY: y, buttons: 1 });
      end(x + 12);
    },
    release: () => end(x),
  };
}

// The element's collections are there as on every element the backend sends: its
// menu's description names them the moment the menu opens.
const element = { slug: "Elements/One", id: 1, collections: [] } as unknown as LightElement;

function peek(props: Partial<ElementPeekProps> & { element: LightElement | null }) {
  const area = document.createElement("main");
  document.body.append(area);
  const areaRef = createRef<HTMLElement>();
  Object.assign(areaRef, { current: area });
  const onClose = vi.fn();
  const element = (next: Partial<ElementPeekProps> & { element: LightElement | null }) => (
    <ElementPeek
      view="peek"
      opening={null}
      exit="return"
      areaRef={areaRef}
      onClose={onClose}
      onReopen={vi.fn()}
      {...props}
      {...next}
    >
      {(shown) => <p data-testid="content">{shown.slug}</p>}
    </ElementPeek>
  );
  const view = render(element(props));
  return { ...view, onClose, rerenderWith: (next: Partial<ElementPeekProps> & { element: LightElement | null }) => view.rerender(element(next)) };
}

const restored: ElementPeekOpening = { sequence: 1, slug: element.slug, from: "elsewhere", restored: true };

/** Frames run by hand. What a frame shows is read right after its
 *  callbacks, before the page's other work (React's own renders included),
 *  which the browser runs only after it painted the frame. */
function handFrames() {
  let queue = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    id += 1;
    queue.set(id, callback);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((handle) => {
    queue.delete(handle);
  });
  let now = performance.now();
  return {
    /** Runs one frame and returns what it shows. */
    run<T>(read: () => T): T {
      // A frame's time never behind the clock the component reads itself.
      now = Math.max(now + 16.7, performance.now());
      const callbacks = [...queue.values()];
      queue = new Map();
      let shown: T | undefined;
      act(() => {
        for (const callback of callbacks) callback(now);
        shown = read();
      });
      return shown as T;
    },
  };
}

/** A window grown out of an element that stands on screen until `hideElement`, its
 *  frames run by hand. */
function grownFromElement() {
  const frames = handFrames();
  const source = { rect: { x: 100, y: 100, width: 200, height: 150 }, radius: 8, fill: "#fff", media: null };
  let shown = true;
  const unregister = registerPeekGraphSource(() => (shown ? source : null));
  // The right part, 1000 × 800, measured from the opening on.
  const areaBox = { left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "MAIN" ? areaBox : measure.call(this);
  });
  const view = peek({ element, opening: { sequence: 1, slug: element.slug, from: "element", restored: false } });
  const run = (count: number) => {
    for (let frame = 0; frame < count; frame += 1) frames.run(() => null);
  };
  return { view, run, unregister, hideElement: () => { shown = false; } };
}

/** One animation the page started, heard: jsdom has none of its own. Its
 *  clock is set by hand; `finish` runs it to its end. */
interface HeardMotion {
  node: Element;
  keyframes: Keyframe[];
  timing: KeyframeAnimationOptions;
  animation: { currentTime: number; startTime: number | null; onfinish: (() => void) | null; cancel: ReturnType<typeof vi.fn> };
  finish: () => void;
}

/** The page's animations from now on, with a clock each. */
function hearMotions(): HeardMotion[] {
  const heard: HeardMotion[] = [];
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, keyframes: Keyframe[], timing: KeyframeAnimationOptions) {
      const animation = { currentTime: 0, startTime: null, onfinish: null as (() => void) | null, cancel: vi.fn() };
      heard.push({
        node: this,
        keyframes,
        timing,
        animation,
        finish: () => {
          animation.currentTime = Number(timing.duration);
          animation.onfinish?.();
        },
      });
      return animation;
    },
  });
  return heard;
}

function forgetMotions() {
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
}

/// SPEC_ELEMENT_PEEK.md: the open element's window.
describe("ElementPeek", () => {
  it("draws nothing with no element", () => {
    const { container } = peek({ element: null });
    expect(container.querySelector("[data-element-peek]")).toBeNull();
  });

  it("stands an element opened with the tab in its window at once, the right part blurred round it (О6, О10)", () => {
    const { container, getByTestId } = peek({ element, opening: restored });
    expect(getByTestId("content")).toHaveTextContent(element.slug);
    const scrim = container.querySelector("[data-element-peek-scrim]");
    expect(scrim).toHaveClass("modal-scrim");
    const surface = container.querySelector("[data-element-peek-surface]");
    // At rest: one plain surface with its line, shadow and corner (О7), no
    // pieces and no layer.
    expect(surface).toHaveClass("border", "border-border", "shadow-lg", "bg-background");
    // The user's corner for this window (SPEC_ELEMENT_PEEK.md, «Величины»).
    expect((surface as HTMLElement).style.borderRadius).toBe("4px");
    expect(surface).not.toHaveAttribute("data-moving");
    expect(container.querySelector("[data-peek-piece]")).toBeNull();
    expect((surface as HTMLElement).style.transform).toBe("");
    // Nothing to hide: the window did not grow out of an element.
    expect(getPeekHiddenSlug()).toBeNull();
  });

  it("stands an element opened with a key in its window at once, with its scrim, and fades it in place when it closes (О10, О11)", () => {
    const frames = handFrames();
    try {
      const view = peek({ element, opening: { sequence: 1, slug: element.slug, from: "keyboard", restored: false } });
      // In the frame of the key: no preparing, no fade, nothing moving.
      const scrim = view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")!;
      const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
      expect(view.container.querySelector("[data-element-peek-preparing]")).toBeNull();
      expect(scrim.style.opacity).toBe("");
      expect(window.style.opacity).toBe("");
      expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
      // Closed by its ×, it fades in place: the scrim and the window by the spring.
      view.rerenderWith({ element: null, opening: null });
      const opacities: string[] = [];
      for (let frame = 0; frame < 120 && view.container.querySelector("[data-element-peek]"); frame += 1) {
        opacities.push(frames.run(() => view.container.querySelector<HTMLElement>("[data-element-peek-window]")?.style.opacity ?? ""));
      }
      expect(opacities.some((opacity) => opacity !== "" && Number(opacity) > 0 && Number(opacity) < 1)).toBe(true);
      expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  /** The window's share as its line's opacity, which the way to and from
   *  the full page writes there; null with no line. The scrim stays whole on
   *  that way (О17, п. 1). */
  const lineShare = (view: ReturnType<typeof peek>) => {
    const opacity = view.container.querySelector<HTMLElement>('[data-peek-piece="lineTop"]')?.style.opacity ?? "";
    if (opacity === "") return null;
    expect(view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")!.style.opacity).toBe("1");
    return Number(opacity);
  };

  /** That share frame by frame until the window rests or is gone. */
  const lineShares = (view: ReturnType<typeof peek>, frames: ReturnType<typeof handFrames>, count = 60) => {
    const shares: number[] = [];
    for (let frame = 0; frame < count && view.container.querySelector("[data-element-peek]"); frame += 1) {
      const share = frames.run(() => lineShare(view));
      if (share !== null) shares.push(share);
      if (!view.container.querySelector("[data-peek-piece]")) break;
    }
    return shares;
  };

  /** The view changes as the page changes it: the way starts in the task of
   *  the change, once its commit is over. */
  const changeView = async (view: ReturnType<typeof peek>, next: Partial<ElementPeekProps> & { element: LightElement | null }) => {
    await act(async () => {
      view.rerenderWith(next);
    });
  };

  it("stands as the full page from its first commit, with no window's frame, and is gone at once when it closes (О17)", () => {
    const onHandOver = vi.fn();
    const view = peek({ element, view: "full", opening: null, onHandOver });
    const root = view.container.querySelector<HTMLElement>("[data-element-peek]")!;
    expect(root).toHaveAttribute("data-element-full-page");
    expect(root).not.toHaveAttribute("data-element-peek-stance");
    expect(root).not.toHaveAttribute("inert");
    expect(view.container.querySelector("[data-element-peek-preparing]")).toBeNull();
    expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
    expect(view.container.querySelector("[data-element-peek-scrim]")).toBeNull();
    // Laid out as the full page stands; the surface keeps only its box and
    // lets the press through to the element's own.
    const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
    expect(window.style.top).toBe(`-${FRAME_LINE_PX}px`);
    const surface = view.container.querySelector<HTMLElement>("[data-element-peek-surface]")!;
    expect(surface).toHaveClass("border-transparent", "pointer-events-none");
    expect(surface).not.toHaveClass("shadow-lg");
    expect(surface.style.borderRadius).toBe("0px");
    expect(view.getByTestId("content")).toHaveTextContent(element.slug);
    view.rerenderWith({ element: null, view: "full", opening: null, onHandOver });
    expect(view.container.querySelector("[data-element-peek]")).toBeNull();
    expect(onHandOver).not.toHaveBeenCalled();
  });

  it("gives the element back to its window by the way back from the full page, the same element, the page told in the window's first frame (О17)", async () => {
    const frames = handFrames();
    const onHandOver = vi.fn();
    try {
      const view = peek({ element, view: "full", opening: null, onHandOver });
      const content = view.getByTestId("content");
      await changeView(view, { element, view: "peek", opening: null, onHandOver });
      // In the task of the change: told, standing in the window's stance at
      // the full page's place, its frame in pieces, nothing prepared.
      expect(onHandOver).toHaveBeenCalledTimes(1);
      expect(onHandOver).toHaveBeenCalledWith("window");
      expect(view.container.querySelector("[data-element-peek-preparing]")).toBeNull();
      expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
      expect(view.container.querySelector("[data-element-peek-stance=\"window\"]")).not.toBeNull();
      expect(view.container.querySelector("[data-element-full-page]")).toBeNull();
      // The element is the full page's own, not built again.
      expect(view.getByTestId("content")).toBe(content);
      // The line comes in with the window's share, over a whole scrim; the
      // window never fades.
      const shares = lineShares(view, frames);
      expect(shares[0]).toBeLessThan(0.2);
      for (let index = 1; index < shares.length; index += 1) expect(shares[index]!).toBeGreaterThanOrEqual(shares[index - 1]!);
      expect(view.container.querySelector<HTMLElement>("[data-element-peek-window]")!.style.opacity).not.toBe("0");
      for (let frame = 0; frame < 10; frame += 1) frames.run(() => null);
      expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
      expect(getPeekHiddenSlug()).toBeNull();
      expect(view.getByTestId("content")).toBe(content);
      // Closed by its ×, it fades in place, as a window the full page stood
      // did before (О9, О11).
      view.rerenderWith({ element: null, view: "peek", opening: null, onHandOver });
      const opacities: string[] = [];
      for (let frame = 0; frame < 120 && view.container.querySelector("[data-element-peek]"); frame += 1) {
        opacities.push(frames.run(() => view.container.querySelector<HTMLElement>("[data-element-peek-window]")?.style.opacity ?? ""));
      }
      expect(opacities.some((opacity) => opacity !== "" && Number(opacity) > 0 && Number(opacity) < 1)).toBe(true);
      expect(onHandOver).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each(["full", "minimal", "off"] as const)("stands at once by a key at %s (SPEC_MOTION_LEVELS.md, ОУ1)", (level) => {
    setMotionLevel(level);
    const view = peek({ element, opening: { sequence: 1, slug: element.slug, from: "keyboard", restored: false } });
    expect(view.container.querySelector("[data-element-peek-preparing]")).toBeNull();
    expect(view.container.querySelector<HTMLElement>("[data-element-peek-window]")!.style.opacity).toBe("");
    expect(getPeekHiddenSlug()).toBeNull();
    view.unmount();
  });

  it("stands at once from the full page at Off and after a key, the page told in that commit (ОУ7)", async () => {
    for (const byKey of [false, true]) {
      setMotionLevel(byKey ? "full" : "off");
      const onHandOver = vi.fn();
      const view = peek({ element, view: "full", opening: null, onHandOver });
      const content = view.getByTestId("content");
      if (byKey) recordPeekInput({ kind: "key", at: performance.now(), feedElementSlug: null, onGraph: false });
      await changeView(view, { element, view: "peek", opening: null, onHandOver });
      expect(view.container.querySelector("[data-element-peek-preparing]")).toBeNull();
      expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
      expect(view.container.querySelector("[data-element-peek-stance=\"window\"]")).not.toBeNull();
      expect(view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")!.style.opacity).toBe("");
      expect(view.getByTestId("content")).toBe(content);
      expect(onHandOver).toHaveBeenCalledWith("window");
      view.unmount();
      recordPeekInput({ kind: "pointer", at: performance.now(), feedElementSlug: null, onGraph: false });
    }
  });

  it.each(["full", "minimal"] as const)("goes to the full page at %s by its edges, laid out as the full page, and stands as it at its end, the same element (О17)", async (level) => {
    setMotionLevel(level);
    const frames = handFrames();
    const onHandOver = vi.fn();
    try {
      const view = peek({ element, view: "peek", opening: restored, onHandOver });
      const content = view.getByTestId("content");
      await changeView(view, { element, view: "full", opening: restored, onHandOver });
      // Laid out over the whole right part, a pixel past each edge, in the
      // frame the way starts; the element in it stays in reach.
      const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
      expect(window.style.top).toBe(`-${FRAME_LINE_PX}px`);
      expect(window.style.left).toBe(`-${FRAME_LINE_PX}px`);
      expect(view.container.querySelector("[data-element-peek-stance=\"full\"]")).not.toBeNull();
      expect(view.container.querySelector("[data-element-peek]")).not.toHaveAttribute("inert");
      expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
      // Frame by frame: the line's share, and whether the page was told yet.
      const shares: number[] = [];
      const toldWhileShown: boolean[] = [];
      for (let frame = 0; frame < 60 && !view.container.querySelector("[data-element-full-page]"); frame += 1) {
        const share = frames.run(() => lineShare(view));
        if (share === null) break;
        shares.push(share);
        toldWhileShown.push(onHandOver.mock.calls.length > 0);
      }
      expect(shares.length).toBeGreaterThan(level === "minimal" ? 4 : 10);
      // Told only once the window's frame has gone: never while it shows.
      expect(toldWhileShown.every((told) => !told)).toBe(true);
      // The line and the shadow go with the window's share; the window itself
      // and the scrim round it never fade.
      for (let index = 1; index < shares.length; index += 1) expect(shares[index]!).toBeLessThanOrEqual(shares[index - 1]!);
      expect(shares.at(-1)).toBeCloseTo(0, 3);
      expect(window.style.opacity === "" || window.style.opacity === "1").toBe(true);
      // Minimal: Перемещение's 200 ms, twelve frames of 16.7 ms (ОУ7).
      if (level === "minimal") expect(shares.length).toBeLessThanOrEqual(Math.ceil(MOTION_SPRING_MOVE_MS / 16.7) + 2);
      // Standing as the full page: no frame, no scrim, in reach, the same
      // element.
      const root = view.container.querySelector("[data-element-peek]")!;
      expect(root).toHaveAttribute("data-element-full-page");
      expect(root).not.toHaveAttribute("inert");
      expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
      expect(view.container.querySelector("[data-element-peek-scrim]")).toBeNull();
      expect(window.style.transform).toBe("");
      expect(view.getByTestId("content")).toBe(content);
      expect(onHandOver).toHaveBeenCalledTimes(1);
      expect(onHandOver).toHaveBeenCalledWith("full");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("goes to the full page at once at Off and after a key, the page told in that commit (ОУ7)", async () => {
    for (const byKey of [false, true]) {
      setMotionLevel(byKey ? "minimal" : "off");
      const onHandOver = vi.fn();
      const view = peek({ element, view: "peek", opening: restored, onHandOver });
      const content = view.getByTestId("content");
      if (byKey) recordPeekInput({ kind: "key", at: performance.now(), feedElementSlug: null, onGraph: false });
      await changeView(view, { element, view: "full", opening: restored, onHandOver });
      expect(view.container.querySelector("[data-element-full-page]")).not.toBeNull();
      expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
      expect(view.getByTestId("content")).toBe(content);
      expect(onHandOver).toHaveBeenCalledWith("full");
      view.unmount();
      recordPeekInput({ kind: "pointer", at: performance.now(), feedElementSlug: null, onGraph: false });
    }
  });

  it("turns the way to the full page round from where it stands when the view goes back (О17, п. 6)", async () => {
    const frames = handFrames();
    const onHandOver = vi.fn();
    try {
      const view = peek({ element, view: "peek", opening: restored, onHandOver });
      await changeView(view, { element, view: "full", opening: restored, onHandOver });
      let share = 1;
      for (let frame = 0; frame < 6; frame += 1) {
        share = frames.run(() => lineShare(view)) ?? 1;
      }
      expect(share).toBeGreaterThan(0);
      expect(share).toBeLessThan(1);
      // The right part widens again before the way ends.
      await changeView(view, { element, view: "peek", opening: restored, onHandOver });
      expect(onHandOver).toHaveBeenCalledWith("window");
      expect(view.container.querySelector("[data-element-peek-stance=\"window\"]")).not.toBeNull();
      const next = frames.run(() => lineShare(view)) ?? 1;
      expect(Math.abs(next - share)).toBeLessThan(0.2);
      const shares = lineShares(view, frames);
      for (let index = 1; index < shares.length; index += 1) expect(shares[index]!).toBeGreaterThanOrEqual(shares[index - 1]! - 1e-6);
      for (let frame = 0; frame < 10; frame += 1) frames.run(() => null);
      expect(view.container.querySelector("[data-element-peek]")).not.toBeNull();
      expect(view.container.querySelector("[data-element-full-page]")).toBeNull();
      expect(onHandOver).not.toHaveBeenCalledWith("full");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("stands `M` off the right part's sides and bottom, and its line on the top row's line (О3)", () => {
    const { container } = peek({ element, opening: restored });
    const window = container.querySelector<HTMLElement>("[data-element-peek-window]")!;
    // From the top by `M` less the window's line: the line lies on the top
    // row's own, and the header under it fills the sidebar's first row.
    expect(ELEMENT_PEEK_TOP_INSET_PX).toBe(ELEMENT_PEEK_MARGIN_PX - FRAME_LINE_PX);
    expect(window.style.top).toBe("39px");
    expect(window.style.right).toBe("40px");
    expect(window.style.bottom).toBe("40px");
    expect(window.style.left).toBe("40px");
  });

  it("closes on a press of the blurred right part (О6)", () => {
    const { container, onClose } = peek({ element, opening: restored });
    fireEvent.click(container.querySelector("[data-element-peek-scrim]")!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves the page in the frame its closing lays down, never shown whole and blurred after it left (О11)", () => {
    const frames = handFrames();
    try {
      const view = peek({ element, opening: restored });
      view.rerenderWith({ element: null, opening: restored });
      const shown: (string | null)[] = [];
      for (let frame = 0; frame < 120 && shown.at(-1) !== null; frame += 1) {
        shown.push(frames.run(() => view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")?.style.opacity ?? null));
      }
      // The scrim fades with the window, and the frame after its last one
      // has neither: no frame between them stands at full blur.
      const moving = shown.findIndex((opacity) => opacity !== "");
      expect(moving).toBeGreaterThanOrEqual(0);
      expect(shown.at(-1)).toBeNull();
      expect(shown.slice(moving, -1)).not.toContain("");
      expect(shown.at(-2)).toBe("0");
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe("its step back with the pointer resting on the scrim over it (О15)", () => {
    const stepped = peekNudgeTransform(1);

    function pointerAt(x: number, y: number, target: EventTarget, pointerType = "mouse", buttons = 0) {
      const event = new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y, buttons });
      Object.defineProperty(event, "pointerType", { value: pointerType });
      act(() => {
        target.dispatchEvent(event);
      });
    }

    /** A slow pointer that comes to rest at `x, y` (С7.2): no dwell. */
    function restAt(x: number, y: number, target: EventTarget) {
      for (let step = 0; step < 6; step += 1) {
        pointerAt(x + step, y, target);
        act(() => {
          vi.advanceTimersByTime(16);
        });
      }
      act(() => {
        vi.advanceTimersByTime(HOVER_INTENT.velocityWindowMs);
      });
    }

    function steppedPeek() {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const observers: ResizeObserverCallback[] = [];
      vi.stubGlobal("ResizeObserver", class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      });
      const frames = handFrames();
      const view = peek({ element, opening: restored });
      // The right part `peek` made last.
      const area = [...document.querySelectorAll("main")].at(-1)!;
      const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
      const box = (left: number, top: number, width: number, height: number) => ({
        left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
      }) as DOMRect;
      const areaRect = vi.spyOn(area, "getBoundingClientRect").mockReturnValue(box(0, 0, 1000, 800));
      /** The right part moved to `left` under a still pointer. */
      const moveArea = (left: number) => {
        areaRect.mockReturnValue(box(left, 0, 1000 - left, 800));
        act(() => {
          for (const callback of observers) callback([], {} as ResizeObserver);
        });
      };
      vi.spyOn(window, "getBoundingClientRect").mockReturnValue(box(40, 40, 920, 720));
      const scrim = view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")!;
      const surface = view.container.querySelector<HTMLElement>("[data-element-peek-surface]")!;
      const nudge = view.container.querySelector<HTMLElement>("[data-element-peek-nudge]")!;
      const hint = view.container.querySelector<HTMLElement>("[data-element-peek-hint]")!;
      const settle = () => {
        for (let frame = 0; frame < 60; frame += 1) frames.run(() => null);
      };
      return { view, scrim, surface, nudge, hint, settle, moveArea, frames };
    }

    const cleanUp = () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    };

    it("steps the window back and shows the hint once the pointer is slow there, the scrim whole, and comes back off it", () => {
      try {
        const { scrim, surface, nudge, hint, settle } = steppedPeek();
        expect(hint).toHaveTextContent("ESC to close element");
        expect(hint).not.toHaveAttribute("data-shown");
        restAt(500, 20, scrim);
        expect(hint).toHaveAttribute("data-shown");
        settle();
        expect(nudge.style.transform).toBe(stepped);
        // The blur stays whole.
        expect(scrim.style.opacity).toBe("");
        // Rested, no layer of its own.
        expect(nudge.style.willChange).toBe("");
        // Onto the window: back at once, the scrim whole, the hint gone.
        pointerAt(500, 400, surface);
        expect(hint).not.toHaveAttribute("data-shown");
        settle();
        expect(nudge.style.transform).toBe("");
        expect(scrim.style.opacity).toBe("");
      } finally {
        cleanUp();
      }
    });

    describe("the band moves the app's window (SPEC_TABS.md, В88)", () => {
      it("drags the window from the band and changes nothing: the hint stays, the window keeps its step, the element stays open", () => {
        try {
          windowCommands.startWindowDrag.mockClear();
          const { view, scrim, nudge, hint, settle } = steppedPeek();
          restAt(500, 20, scrim);
          settle();
          expect(hint).toHaveAttribute("data-shown");
          expect(nudge.style.transform).toBe(stepped);
          // The press, its travel past the threshold, and what the system's
          // drag may send the page as it takes the mouse: the pointer leaving.
          act(() => {
            fireEvent.pointerDown(scrim, { button: 0, pointerId: 7, clientX: 500, clientY: 20, buttons: 1 });
          });
          pointerAt(506, 20, scrim, "mouse", 1);
          act(() => {
            fireEvent.pointerMove(window, { pointerId: 7, clientX: 512, clientY: 20, buttons: 1 });
            const left = new MouseEvent("pointerleave", { buttons: 1 });
            document.documentElement.dispatchEvent(left);
          });
          expect(windowCommands.startWindowDrag).toHaveBeenCalledTimes(1);
          expect(view.onClose).not.toHaveBeenCalled();
          expect(hint).toHaveAttribute("data-shown");
          settle();
          expect(nudge.style.transform).toBe(stepped);
          // Let go with the pointer still on the band: the same state.
          pointerAt(520, 20, scrim);
          expect(hint).toHaveAttribute("data-shown");
          settle();
          expect(nudge.style.transform).toBe(stepped);
        } finally {
          cleanUp();
        }
      });

      it("keeps the element open and the hint up when the backend gives the release after the drag (В88)", () => {
        try {
          windowCommands.startWindowDrag.mockClear();
          const { view, scrim, nudge, hint, settle } = steppedPeek();
          restAt(500, 20, scrim);
          settle();
          act(() => {
            fireEvent.pointerDown(scrim, { button: 0, pointerId: 7, clientX: 500, clientY: 20, buttons: 1 });
            fireEvent.pointerMove(window, { pointerId: 7, clientX: 512, clientY: 20, buttons: 1 });
          });
          expect(windowCommands.startWindowDrag).toHaveBeenCalledTimes(1);
          // The release the backend gives the page before its next pointer
          // event, and the click WebKit makes of the press and the release:
          // the band's click would close the element.
          act(() => {
            fireEvent.pointerUp(window, { pointerId: 7, clientX: 512, clientY: 20, buttons: 0 });
            fireEvent.click(scrim, { clientX: 512, clientY: 20, detail: 1 });
          });
          expect(view.onClose).not.toHaveBeenCalled();
          pointerAt(514, 20, scrim);
          expect(hint).toHaveAttribute("data-shown");
          settle();
          expect(nudge.style.transform).toBe(stepped);
          // The next press is a click of its own.
          act(() => pressOn(scrim, 500, 20).release());
          expect(view.onClose).toHaveBeenCalledTimes(1);
        } finally {
          cleanUp();
        }
      });

      it("lets the hint and the step go after the drag when the pointer is off the band by then", () => {
        try {
          const { scrim, surface, nudge, hint, settle } = steppedPeek();
          restAt(500, 20, scrim);
          settle();
          act(() => {
            fireEvent.pointerDown(scrim, { button: 0, pointerId: 7, clientX: 500, clientY: 20, buttons: 1 });
            fireEvent.pointerMove(window, { pointerId: 7, clientX: 512, clientY: 20, buttons: 1 });
          });
          expect(hint).toHaveAttribute("data-shown");
          // No release reaches the page; its next event shows no button down.
          pointerAt(500, 400, surface);
          expect(hint).not.toHaveAttribute("data-shown");
          settle();
          expect(nudge.style.transform).toBe("");
        } finally {
          cleanUp();
        }
      });

      it("lets them go when the pointer leaves the page with no button down, the drag over", () => {
        try {
          const { scrim, nudge, hint, settle } = steppedPeek();
          restAt(500, 20, scrim);
          settle();
          act(() => {
            fireEvent.pointerDown(scrim, { button: 0, pointerId: 7, clientX: 500, clientY: 20, buttons: 1 });
            fireEvent.pointerMove(window, { pointerId: 7, clientX: 512, clientY: 20, buttons: 1 });
            document.documentElement.dispatchEvent(new MouseEvent("pointerleave", { buttons: 0 }));
          });
          expect(hint).not.toHaveAttribute("data-shown");
          settle();
          expect(nudge.style.transform).toBe("");
        } finally {
          cleanUp();
        }
      });

      it("lets them go, as before, when the pointer leaves the band with no drag", () => {
        try {
          windowCommands.startWindowDrag.mockClear();
          const { scrim, surface, nudge, hint, settle } = steppedPeek();
          restAt(500, 20, scrim);
          settle();
          expect(hint).toHaveAttribute("data-shown");
          pointerAt(500, 400, surface);
          expect(hint).not.toHaveAttribute("data-shown");
          settle();
          expect(nudge.style.transform).toBe("");
          expect(windowCommands.startWindowDrag).not.toHaveBeenCalled();
        } finally {
          cleanUp();
        }
      });

      it("closes the element on a press that stays, as before", () => {
        try {
          windowCommands.startWindowDrag.mockClear();
          const { view, scrim } = steppedPeek();
          act(() => pressOn(scrim, 500, 20).release());
          expect(windowCommands.startWindowDrag).not.toHaveBeenCalled();
          expect(view.onClose).toHaveBeenCalledTimes(1);
        } finally {
          cleanUp();
        }
      });

      it("moves nothing from the scrim beside the window and under it: a press there closes", () => {
        try {
          windowCommands.startWindowDrag.mockClear();
          const { view, scrim } = steppedPeek();
          // Left of the window, then under it.
          act(() => pressOn(scrim, 10, 400).drag());
          act(() => pressOn(scrim, 500, 790).drag());
          expect(windowCommands.startWindowDrag).not.toHaveBeenCalled();
          expect(view.onClose).toHaveBeenCalledTimes(2);
        } finally {
          cleanUp();
        }
      });
    });

    it("does not answer a pointer crossing the scrim on its way", () => {
      try {
        const { scrim, nudge, hint, settle } = steppedPeek();
        for (let step = 0; step < 8; step += 1) {
          pointerAt(10 + step * 40, 20, scrim);
          act(() => {
            vi.advanceTimersByTime(16);
          });
        }
        settle();
        expect(hint).not.toHaveAttribute("data-shown");
        expect(nudge.style.transform).toBe("");
      } finally {
        cleanUp();
      }
    });

    it("bounds the band by the window's place: a pointer just over the window stays stepped", () => {
      try {
        const { scrim, nudge, hint, settle } = steppedPeek();
        // Just over the window's top; the step moves the window away from it.
        restAt(500, 39, scrim);
        settle();
        expect(hint).toHaveAttribute("data-shown");
        expect(nudge.style.transform).toBe(stepped);
      } finally {
        cleanUp();
      }
    });

    it("gives no step on the scrim's sides or under the window, and a press there still closes", () => {
      try {
        const { view, scrim, nudge, hint, settle } = steppedPeek();
        restAt(20, 400, scrim);
        restAt(980, 400, scrim);
        restAt(500, 790, scrim);
        settle();
        expect(hint).not.toHaveAttribute("data-shown");
        expect(nudge.style.transform).toBe("");
        act(() => {
          scrim.click();
        });
        expect(view.onClose).toHaveBeenCalledTimes(1);
      } finally {
        cleanUp();
      }
    });

    it("does not answer a touch, which has no pointer resting on the scrim", () => {
      try {
        const { scrim, nudge, hint, settle } = steppedPeek();
        pointerAt(500, 20, scrim, "touch");
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        settle();
        expect(hint).not.toHaveAttribute("data-shown");
        expect(nudge.style.transform).toBe("");
      } finally {
        cleanUp();
      }
    });

    // The step answers the pointer: the same spring in every mode
    // (SPEC_MOTION_LEVELS.md, «Режимы»; user's decision of 13.11.2026).
    it.each(["minimal", "off"] as const)("steps on the window's spring at %s as in Full, with no motion of the level's", (level) => {
      setMotionLevel(level);
      const heard = hearMotions();
      try {
        const { scrim, surface, nudge, hint, settle, frames } = steppedPeek();
        restAt(500, 20, scrim);
        expect(hint).toHaveAttribute("data-shown");
        // Partway after a few frames, not there in one.
        frames.run(() => null);
        frames.run(() => null);
        const partway = /translateY\(([\d.]+)px\)/.exec(nudge.style.transform);
        expect(Number(partway?.[1])).toBeGreaterThan(0);
        expect(Number(partway?.[1])).toBeLessThan(ELEMENT_PEEK_NUDGE_OFFSET_PX);
        settle();
        expect(nudge.style.transform).toBe(stepped);
        expect(heard).toEqual([]);
        // Off the band: back on the same spring.
        pointerAt(500, 400, surface);
        settle();
        expect(nudge.style.transform).toBe("");
        expect(heard).toEqual([]);
      } finally {
        forgetMotions();
        cleanUp();
      }
    });

    describe("in Minimal, a press goes on down the leaving's line (SPEC_MOTION_LEVELS.md, ОУ4)", () => {
      afterEach(forgetMotions);

      /** Where a heard motion of the window stands at its clock's time. */
      const read = (frame: Keyframe | undefined) => {
        const match = /translateY\((-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(String(frame?.transform));
        return { y: Number(match?.[1]), scale: Number(match?.[2]), opacity: Number(frame?.opacity) };
      };
      const poseOf = (motion: HeardMotion) => {
        const [from, to] = motion.keyframes;
        return peekPoseAt({ from: read(from), to: read(to), duration: Number(motion.timing.duration) }, motion.animation.currentTime);
      };
      const onLine = (pose: { y: number; scale: number }) => Math.abs(pose.y / ELEMENT_PEEK_MARGIN_PX - (1 - pose.scale) / 0.05);

      it.each([
        ["at rest", 0],
        ["in the step", 60],
        ["midway through the step", 3],
      ] as const)("from a press on the band %s, with no jump (ОУ4, rules 1, 2, 5)", (_name, stepFrames) => {
        setMotionLevel("minimal");
        const heard = hearMotions();
        try {
          const { view, scrim, nudge, settle, frames } = steppedPeek();
          if (stepFrames > 0) {
            restAt(500, 20, scrim);
            for (let frame = 0; frame < stepFrames; frame += 1) frames.run(() => null);
          }
          // Where the spring's step stands in the frame of the press.
          const stood = /translateY\(([\d.]+)px\) scale\(([\d.]+)\)/.exec(nudge.style.transform);
          const before = stood ? { y: Number(stood[1]), scale: Number(stood[2]) } : { y: 0, scale: 1 };
          if (stepFrames === 60) expect(before.y).toBeCloseTo(ELEMENT_PEEK_NUDGE_OFFSET_PX, 3);
          if (stepFrames === 3) {
            expect(before.y).toBeGreaterThan(0);
            expect(before.y).toBeLessThan(ELEMENT_PEEK_NUDGE_OFFSET_PX);
          }
          fireEvent.click(scrim, { clientX: 500, clientY: 20 });
          expect(view.onClose).toHaveBeenCalledTimes(1);
          view.rerenderWith({ element: null, opening: null });
          const leaving = heard.filter((motion) => motion.node === nudge).at(-1)!;
          // The leaving starts where the step stood, on the line, at full
          // opacity, and ends sunk; the spring's own transform is handed over.
          const first = read(leaving.keyframes[0]);
          expect(first.y).toBeCloseTo(before.y, 3);
          expect(first.scale).toBeCloseTo(before.scale, 5);
          expect(first.opacity).toBe(1);
          expect(leaving.keyframes[1]).toEqual(peekPoseKeyframes(PEEK_POSE_SUNK).window);
          expect(leaving.timing.duration).toBe(MOTION_SURFACE_MS);
          expect(nudge.style.transform).toBe("");
          // Each of its frames on the line, moving down all the way.
          let share = first.y / ELEMENT_PEEK_MARGIN_PX;
          for (let time = 0; time <= MOTION_SURFACE_MS; time += 1000 / 60) {
            leaving.animation.currentTime = time;
            const pose = poseOf(leaving);
            expect(onLine(pose)).toBeLessThan(0.002);
            // Keyframes hold the place to a thousandth of a pixel.
            expect(pose.y / ELEMENT_PEEK_MARGIN_PX).toBeGreaterThanOrEqual(share - 1e-4);
            share = pose.y / ELEMENT_PEEK_MARGIN_PX;
          }
          // Its last frame stays, faded out; the frame after, nothing.
          act(() => leaving.finish());
          expect(view.container.querySelector("[data-element-peek]")).not.toBeNull();
          settle();
          expect(view.container.querySelector("[data-element-peek]")).toBeNull();
        } finally {
          cleanUp();
        }
      });
    });

    it("stands the hint in the free band over the stepped window, across the right part", () => {
      try {
        const { hint } = steppedPeek();
        // The window's top inset and the step down, and half the scale's
        // share of the window's height (the right part less the top inset
        // and M under it).
        expect(ELEMENT_PEEK_NUDGE_OFFSET_PX).toBeCloseTo(6.667, 3);
        expect(hint.style.height).toBe("calc(45.667px + 0.004167 * (100% - 79px))");
        expect(hint).toHaveClass("inset-x-0", "top-0", "justify-center", "items-center");
      } finally {
        cleanUp();
      }
    });

    it("turns no step on for a pointer heading down to the window, and steps once it stops", () => {
      try {
        const { scrim, nudge, hint, settle } = steppedPeek();
        // Slowly down toward the header's buttons, never still: no step.
        for (let y = 4; y < 36; y += 2) {
          pointerAt(500, y, scrim);
          expect(hint).not.toHaveAttribute("data-shown");
          act(() => {
            vi.advanceTimersByTime(16);
          });
        }
        settle();
        expect(nudge.style.transform).toBe("");
        // Still on the band for the speed's window: stopped, the step comes.
        act(() => {
          vi.advanceTimersByTime(HOVER_INTENT.velocityWindowMs);
        });
        expect(hint).toHaveAttribute("data-shown");
      } finally {
        cleanUp();
      }
    });

    it("holds a step it turned on while the pointer stays on the band, any way and however fast it goes", () => {
      try {
        const { scrim, surface, nudge, hint, settle } = steppedPeek();
        restAt(500, 10, scrim);
        settle();
        expect(nudge.style.transform).toBe(stepped);
        const path: [number, number, number][] = [
          // Down, then a jitter down and up, then fast along and back, with pauses.
          [500, 14, 16], [500, 18, 16], [500, 22, 16], [501, 21, 16], [502, 24, 16], [503, 22, 16],
          [900, 24, 16], [100, 30, 16], [100, 30, 400], [120, 34, 16], [118, 31, 16], [500, 36, 300],
        ];
        for (const [x, y, wait] of path) {
          pointerAt(x, y, scrim);
          expect(hint).toHaveAttribute("data-shown");
          act(() => {
            vi.advanceTimersByTime(wait);
          });
          expect(hint).toHaveAttribute("data-shown");
        }
        settle();
        expect(nudge.style.transform).toBe(stepped);
        // Off the band, onto the window: the step goes; back on the band
        // heading down, none comes until the pointer stops.
        pointerAt(500, 400, surface);
        expect(hint).not.toHaveAttribute("data-shown");
        pointerAt(500, 20, scrim);
        pointerAt(500, 26, scrim);
        expect(hint).not.toHaveAttribute("data-shown");
      } finally {
        cleanUp();
      }
    });

    it("does not close on a press inside the window's own place, where the step shows the scrim", () => {
      try {
        const { view, scrim } = steppedPeek();
        fireEvent.click(scrim, { clientX: 500, clientY: 43, detail: 1 });
        expect(view.onClose).not.toHaveBeenCalled();
        fireEvent.click(scrim, { clientX: 500, clientY: 20, detail: 1 });
        expect(view.onClose).toHaveBeenCalledTimes(1);
      } finally {
        cleanUp();
      }
    });

    it("gives no step while a press is held down", () => {
      try {
        const { scrim, nudge, hint, settle } = steppedPeek();
        for (let step = 0; step < 6; step += 1) {
          pointerAt(500 + step, 20, scrim, "mouse", 1);
          act(() => {
            vi.advanceTimersByTime(16);
          });
        }
        act(() => {
          vi.advanceTimersByTime(HOVER_INTENT.velocityWindowMs);
        });
        settle();
        expect(hint).not.toHaveAttribute("data-shown");
        expect(nudge.style.transform).toBe("");
      } finally {
        cleanUp();
      }
    });

    it("gives no step while a menu is open, and steps back to its place when one opens", async () => {
      try {
        const { scrim, nudge, hint, settle } = steppedPeek();
        restAt(500, 20, scrim);
        settle();
        expect(nudge.style.transform).toBe(stepped);
        await act(async () => {
          document.documentElement.setAttribute("data-menu-open", "");
        });
        settle();
        expect(hint).not.toHaveAttribute("data-shown");
        expect(nudge.style.transform).toBe("");
        await act(async () => {
          document.documentElement.removeAttribute("data-menu-open");
        });
        expect(hint).toHaveAttribute("data-shown");
      } finally {
        document.documentElement.removeAttribute("data-menu-open");
        cleanUp();
      }
    });

    it("keeps the step when the app's window loses the focus: only leaving the page ends it", () => {
      try {
        const { scrim, nudge, settle } = steppedPeek();
        restAt(500, 20, scrim);
        settle();
        act(() => {
          globalThis.dispatchEvent(new Event("blur"));
        });
        settle();
        expect(nudge.style.transform).toBe(stepped);
        act(() => {
          document.documentElement.dispatchEvent(new Event("pointerleave"));
        });
        settle();
        expect(nudge.style.transform).toBe("");
      } finally {
        cleanUp();
      }
    });

    it("drops the step when the right part moves from under a still pointer, until it moves again", () => {
      try {
        const { scrim, nudge, hint, settle, moveArea } = steppedPeek();
        restAt(100, 20, scrim);
        settle();
        expect(nudge.style.transform).toBe(stepped);
        // A wider sidebar: the right part now starts right of the pointer.
        moveArea(300);
        expect(hint).not.toHaveAttribute("data-shown");
        settle();
        expect(nudge.style.transform).toBe("");
      } finally {
        cleanUp();
      }
    });

    it("gives no step to a pointer already on the band when the window opens, until it moves (С7.5)", () => {
      try {
        const { hint, nudge, settle } = steppedPeek();
        settle();
        expect(hint).not.toHaveAttribute("data-shown");
        expect(nudge.style.transform).toBe("");
      } finally {
        cleanUp();
      }
    });

    it("lands on its element from where the stepped window stands when it closes, the scrim led by the closing alone", () => {
      try {
        const { view, scrim, nudge, settle } = steppedPeek();
        restAt(500, 20, scrim);
        settle();
        view.rerenderWith({ element: null, opening: restored });
        // The closing carries the step in its own share: none by its end.
        const handed: { transform: string; scrim: string }[] = [];
        for (let frame = 0; frame < 120 && view.container.querySelector("[data-element-peek]"); frame += 1) {
          handed.push({ transform: nudge.style.transform, scrim: scrim.style.opacity });
          settle();
        }
        expect(handed[0]?.transform).toBe(stepped);
        // Whole until the closing leads it.
        expect(handed[0]?.scrim).toBe("");
        expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      } finally {
        cleanUp();
      }
    });
  });

  // О11 (user's decision of 05.11.2026): the collection or the view changed
  // under the window.
  describe("the collection or the view changed under it", () => {
    /** The page's animations, heard: jsdom has none of its own. */
    function hearAnimations() {
      const heard: { node: Element; ends: Keyframe[]; timing: KeyframeAnimationOptions; cancel: ReturnType<typeof vi.fn>; finish: () => void }[] = [];
      Object.defineProperty(HTMLElement.prototype, "animate", {
        configurable: true,
        value(this: HTMLElement, ends: Keyframe[], timing: KeyframeAnimationOptions) {
          const animation = { onfinish: null as (() => void) | null, cancel: vi.fn() };
          heard.push({ node: this, ends, timing, cancel: animation.cancel, finish: () => animation.onfinish?.() });
          return animation;
        },
      });
      return heard;
    }

    afterEach(() => {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    const windowOf = (view: ReturnType<typeof peek>) => view.container.querySelector<HTMLElement>("[data-element-peek-window]");
    const scrimOf = (view: ReturnType<typeof peek>) => view.container.querySelector<HTMLElement>("[data-element-peek-scrim]");
    const switched = { element: null, opening: null, exit: "switch" } as const;

    it("fades down with its scrim in 200 ms and lands nowhere, even with the same element on screen", () => {
      const heard = hearAnimations();
      const { view, run, unregister } = grownFromElement();
      try {
        run(80);
        expect(getPeekHiddenSlug()).toBe(element.slug);
        view.rerenderWith(switched);
        // In the frame of the switch: the window and its scrim go together,
        // and the element it hid shows.
        // Поверхность's leaving: 200 ms on the response curve (О4, РД1).
        const timing = { duration: 200, easing: MOTION_SURFACE_EASE, fill: "forwards" };
        expect(heard.map(({ node, ends, timing: heardTiming }) => ({ node, ends, timing: heardTiming }))).toEqual([
          { node: windowOf(view), ends: [{ opacity: 0, transform: "translateY(6.667px)" }], timing },
          { node: scrimOf(view), ends: [{ opacity: 0 }], timing },
        ]);
        expect(getPeekHiddenSlug()).toBeNull();
        expect(view.container.querySelector("[data-element-peek-switching]")).not.toBeNull();
        // No frame moves it: nothing flies, no frame in pieces, no dialog's exit.
        const surface = view.container.querySelector<HTMLElement>("[data-element-peek-surface]")!;
        const stands = surface.style.transform;
        run(10);
        expect(surface.style.transform).toBe(stands);
        expect(view.container.querySelector("[data-peek-media-clip]")).toBeNull();
        expect(windowOf(view)).not.toHaveClass("animate-out");
        expect(getPeekHiddenSlug()).toBeNull();
        // Gone once it ends.
        act(() => heard[0]!.finish());
        expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      } finally {
        unregister();
      }
    });

    it("starts fading once the new place's list has come, 100 ms after the change at most", () => {
      const heard = hearAnimations();
      const view = peek({ element, opening: restored });
      // The page under it answers from the start, the fade waits.
      view.rerenderWith({ ...switched, placeReady: false });
      expect(heard).toHaveLength(0);
      expect(view.container.querySelector("[data-element-peek-switching]")).not.toBeNull();
      expect(view.container.querySelector("[data-element-peek-surface]")).toHaveClass("pointer-events-none");
      // In the commit that lays the new feed out.
      view.rerenderWith({ ...switched, placeReady: true });
      expect(heard.map(({ node }) => node)).toEqual([windowOf(view), scrimOf(view)]);
    });

    it("starts fading without the list when it does not come in 100 ms", () => {
      const heard = hearAnimations();
      vi.useFakeTimers();
      try {
        const view = peek({ element, opening: restored });
        view.rerenderWith({ ...switched, placeReady: false });
        act(() => vi.advanceTimersByTime(ELEMENT_PEEK_PREPARE_MAX_MS - 1));
        expect(heard).toHaveLength(0);
        act(() => vi.advanceTimersByTime(1));
        expect(heard).toHaveLength(2);
        // The list coming later starts nothing new.
        view.rerenderWith({ ...switched, placeReady: true });
        expect(heard).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("goes at Off in the frame the new place stands under it, with no animation (SPEC_MOTION_LEVELS.md, ОУ8)", () => {
      setMotionLevel("off");
      const heard = hearAnimations();
      const view = peek({ element, opening: restored });
      view.rerenderWith({ ...switched, placeReady: false });
      expect(view.container.querySelector("[data-element-peek]")).not.toBeNull();
      view.rerenderWith({ ...switched, placeReady: true });
      expect(heard).toHaveLength(0);
      expect(view.container.querySelector("[data-element-peek]")).toBeNull();
    });

    it.each(["full", "minimal", "off"] as const)("goes at %s with no animation when a key changed the place (ОУ1)", (level) => {
      setMotionLevel(level);
      const heard = hearAnimations();
      const view = peek({ element, opening: restored });
      recordPeekInput({ kind: "key", at: performance.now(), feedElementSlug: null, onGraph: false });
      view.rerenderWith({ ...switched, placeReady: false });
      // The old place never shows through a window that is gone.
      expect(view.container.querySelector("[data-element-peek]")).not.toBeNull();
      view.rerenderWith({ ...switched, placeReady: true });
      expect(heard).toHaveLength(0);
      expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      // The page's last input is a module's: the next case starts with none recent.
      recordPeekInput({ kind: "pointer", at: Number.NEGATIVE_INFINITY, feedElementSlug: null, onGraph: false });
    });

    it("lets the page under it answer from the start: the press, the wheel, the second press of a double click", () => {
      hearAnimations();
      const view = peek({ element, opening: restored });
      const feed = document.createElement("main");
      document.body.append(feed);
      const wheel = () => {
        const event = new WheelEvent("wheel", { bubbles: true, cancelable: true });
        feed.dispatchEvent(event);
        return event.defaultPrevented;
      };
      // The window open: the wheel under it goes nowhere (О6).
      expect(wheel()).toBe(true);
      view.rerenderWith(switched);
      expect(wheel()).toBe(false);
      expect(view.container.querySelector("[data-element-peek-surface]")).toHaveClass("pointer-events-none");
      expect(scrimOf(view)).toHaveClass("pointer-events-none");
      const pressed = vi.fn();
      feed.addEventListener("click", pressed);
      fireEvent.click(feed, { detail: 2 });
      expect(pressed).toHaveBeenCalledOnce();
      feed.remove();
    });

    it("makes no second window and no second blur on a second switch during the exit", () => {
      const heard = hearAnimations();
      const view = peek({ element, opening: restored });
      view.rerenderWith(switched);
      expect(heard).toHaveLength(2);
      view.rerenderWith(switched);
      expect(heard).toHaveLength(2);
      expect(heard.some(({ cancel }) => cancel.mock.calls.length > 0)).toBe(false);
      expect(view.container.querySelectorAll("[data-element-peek]")).toHaveLength(1);
      expect(view.container.querySelectorAll("[data-element-peek-scrim]")).toHaveLength(1);
    });

    it("goes at once when an element opens in the new feed, and the new window grows from its element", () => {
      const heard = hearAnimations();
      const { view, run, unregister } = grownFromElement();
      try {
        run(80);
        view.rerenderWith(switched);
        const other = { slug: "Elements/Two", id: 2 } as unknown as LightElement;
        view.rerenderWith({ element: other, opening: { sequence: 2, slug: other.slug, from: "element", restored: false }, exit: "return" });
        expect(heard.every(({ cancel }) => cancel.mock.calls.length === 1)).toBe(true);
        expect(view.container.querySelector("[data-element-peek-switching]")).toBeNull();
        expect(view.container.querySelectorAll("[data-element-peek-scrim]")).toHaveLength(1);
        run(4);
        expect(getPeekHiddenSlug()).toBe(other.slug);
        expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
        expect(view.getByTestId("content")).toHaveTextContent(other.slug);
      } finally {
        unregister();
      }
    });

    it("leaves from where it stands when the switch comes during a closing by its × (О5)", () => {
      const heard = hearAnimations();
      const { view, run, unregister } = grownFromElement();
      try {
        run(80);
        view.rerenderWith({ element: null, opening: null });
        run(8);
        expect(heard).toHaveLength(0);
        expect(getPeekHiddenSlug()).toBe(element.slug);
        const surface = view.container.querySelector<HTMLElement>("[data-element-peek-surface]")!;
        const stands = surface.style.transform;
        expect(stands).not.toBe("");
        view.rerenderWith(switched);
        expect(heard.map(({ node }) => node)).toEqual([windowOf(view), scrimOf(view)]);
        expect(getPeekHiddenSlug()).toBeNull();
        run(10);
        expect(surface.style.transform).toBe(stands);
      } finally {
        unregister();
      }
    });

    it("still lands in the element on its ×", () => {
      const heard = hearAnimations();
      const { view, run, unregister } = grownFromElement();
      try {
        run(80);
        view.rerenderWith({ element: null, opening: null, exit: "return" });
        run(4);
        expect(heard).toHaveLength(0);
        expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
        expect(getPeekHiddenSlug()).toBe(element.slug);
      } finally {
        unregister();
      }
    });

    it("stays instant on Escape, from the exit too", () => {
      const heard = hearAnimations();
      const view = peek({ element, opening: restored });
      view.rerenderWith(switched);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      expect(heard.every(({ cancel }) => cancel.mock.calls.length === 1)).toBe(true);
    });

    it("goes at once, with no animation of its own, when the key that closed it was Escape", () => {
      const heard = hearAnimations();
      const view = peek({ element, opening: restored });
      fireEvent.keyDown(window, { key: "Escape" });
      view.rerenderWith(switched);
      expect(heard).toHaveLength(0);
      expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      fireEvent.keyUp(window, { key: "Escape" });
    });
  });

  describe("closing with no place for its element (О11)", () => {
    it("leaves as a dialog does when the element is gone from the screen as the closing starts", () => {
      const { view, run, unregister, hideElement } = grownFromElement();
      try {
        run(80);
        // Another place: the element is no longer on screen.
        hideElement();
        view.rerenderWith({ element: null, opening: null });
        run(4);
        const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
        const scrim = view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")!;
        expect(window).toHaveClass("animate-out", "fade-out-0", "zoom-out-95", "duration-(--motion-surface-exit)");
        expect(scrim).toHaveClass("animate-out", "fade-out-0");
        expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
        // The exit's end (jsdom has no AnimationEvent: React hears the
        // prefixed name there).
        fireEvent.animationEnd(window);
        fireEvent(window, new Event("webkitAnimationEnd", { bubbles: true }));
        expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      } finally {
        unregister();
        vi.restoreAllMocks();
      }
    });

    it("shrinks into the element when the closing finds it on screen", () => {
      const { view, run, unregister } = grownFromElement();
      try {
        run(80);
        view.rerenderWith({ element: null, opening: null });
        run(4);
        const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
        expect(window).not.toHaveClass("animate-out");
        expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
        // Shrinking into the element: the window's corner is the element's at its end.
        expect(getPeekHiddenSlug()).toBe(element.slug);
      } finally {
        unregister();
        vi.restoreAllMocks();
      }
    });

    it("shows the element under the window a frame before the window leaves", () => {
      const { view, run, unregister } = grownFromElement();
      try {
        run(80);
        view.rerenderWith({ element: null, opening: null });
        const seen: { hidden: boolean; window: boolean }[] = [];
        for (let frame = 0; frame < 120; frame += 1) {
          run(1);
          seen.push({ hidden: getPeekHiddenSlug() === element.slug, window: view.container.querySelector("[data-element-peek-window]") !== null });
          if (!seen.at(-1)!.window) break;
        }
        const shown = seen.findIndex((state) => !state.hidden);
        expect(shown).toBeGreaterThan(0);
        // The element back under the window for one frame, then the window gone.
        expect(seen[shown]).toEqual({ hidden: false, window: true });
        expect(seen[shown + 1]).toEqual({ hidden: false, window: false });
      } finally {
        unregister();
        vi.restoreAllMocks();
      }
    });
  });

  describe("double clicks (О11)", () => {
    it("does not close on the second press of a double click, the one that opened the window", () => {
      const view = peek({ element, opening: restored });
      const scrim = view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")!;
      fireEvent.click(scrim, { detail: 2 });
      expect(view.onClose).not.toHaveBeenCalled();
      fireEvent.click(scrim, { detail: 1 });
      expect(view.onClose).toHaveBeenCalledTimes(1);
    });

    it("keeps the second press of the double click that closed the window from the feed, a single press passes", () => {
      const frames = handFrames();
      const node = document.createElement("button");
      const opened = vi.fn();
      node.addEventListener("click", opened);
      document.body.append(node);
      try {
        const view = peek({ element, opening: restored });
        view.rerenderWith({ element: null, opening: restored });
        frames.run(() => null);
        fireEvent.click(node, { detail: 2 });
        expect(opened).not.toHaveBeenCalled();
        fireEvent.click(node, { detail: 1 });
        expect(opened).toHaveBeenCalledTimes(1);
      } finally {
        node.remove();
        vi.restoreAllMocks();
      }
    });
  });

  // О6 (user's request of 30.10.2026, «Исправь прокрутку»).
  describe("the wheel aimed at the feed under it", () => {
    function feedWheel(): boolean {
      const feed = document.createElement("main");
      document.body.append(feed);
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40 });
      feed.dispatchEvent(event);
      feed.remove();
      return event.defaultPrevented;
    }

    it("goes nowhere from the click's frame, the window still preparing, and the element in the window still scrolls", () => {
      const frames = handFrames();
      try {
        expect(feedWheel()).toBe(false);
        const view = peek({ element, opening: { sequence: 1, slug: element.slug, from: "elsewhere", restored: false } });
        // Preparing: the scrim and the window take no press yet.
        expect(view.container.querySelector("[data-element-peek-preparing]")).not.toBeNull();
        expect(feedWheel()).toBe(true);
        const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40 });
        view.getByTestId("content").dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        // Growing, then open.
        for (let frame = 0; frame < 60; frame += 1) frames.run(() => null);
        expect(feedWheel()).toBe(true);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("goes nowhere while the window closes, and reaches the feed once it has left", () => {
      const frames = handFrames();
      try {
        const view = peek({ element, opening: restored });
        view.rerenderWith({ element: null, opening: restored });
        for (let frame = 0; frame < 4; frame += 1) frames.run(() => null);
        expect(view.container.querySelector("[data-element-peek]")).not.toBeNull();
        expect(feedWheel()).toBe(true);
        for (let frame = 0; frame < 120 && view.container.querySelector("[data-element-peek]"); frame += 1) frames.run(() => null);
        expect(view.container.querySelector("[data-element-peek]")).toBeNull();
        expect(feedWheel()).toBe(false);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("lets go with Escape's instant close and with the window's unmount", () => {
      const view = peek({ element, opening: { sequence: 1, slug: element.slug, from: "keyboard", restored: false } });
      expect(feedWheel()).toBe(true);
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      view.rerenderWith({ element: null, opening: null });
      expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      expect(feedWheel()).toBe(false);
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
      });
      // Another window, gone with its component.
      const other = peek({ element, opening: restored });
      expect(feedWheel()).toBe(true);
      other.unmount();
      expect(feedWheel()).toBe(false);
    });
  });

  describe("Escape (О11)", () => {
    const key = (type: "keydown" | "keyup") => act(() => {
      window.dispatchEvent(new KeyboardEvent(type, { key: "Escape", bubbles: true }));
    });

    it("closes the window at once from rest: gone in the frame of the key, no movement", () => {
      const view = peek({ element, opening: restored });
      key("keydown");
      // The page closes the element on the key (Detail.tsx).
      view.rerenderWith({ element: null, opening: restored });
      expect(view.container.querySelector("[data-element-peek]")).toBeNull();
      key("keyup");
    });

    it("closes at once a window already closing, mid-movement", () => {
      const frames = handFrames();
      try {
        const view = peek({ element, opening: restored });
        view.rerenderWith({ element: null, opening: restored });
        for (let frame = 0; frame < 8; frame += 1) frames.run(() => null);
        expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
        key("keydown");
        expect(view.container.querySelector("[data-element-peek]")).toBeNull();
        key("keyup");
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("closes at once a window still growing, the page told to close", () => {
      const frames = handFrames();
      try {
        const view = peek({ element, opening: { ...restored, restored: false } });
        let growing = false;
        for (let frame = 0; frame < 40 && !growing; frame += 1) {
          growing = frames.run(() => view.container.querySelector("[data-peek-piece]") !== null
            && (view.container.querySelector<HTMLElement>("[data-element-peek-scrim]")?.style.opacity ?? "") !== "0");
        }
        expect(growing).toBe(true);
        key("keydown");
        expect(view.onClose).toHaveBeenCalledTimes(1);
        // A key's closing: the top rows go at once (SPEC_MOTION_LEVELS.md, В1).
        expect(view.onClose).toHaveBeenCalledWith({ byKey: true });
        view.rerenderWith({ element: null, opening: { ...restored, restored: false } });
        expect(view.container.querySelector("[data-element-peek]")).toBeNull();
        key("keyup");
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("leaves other closings their movement once the key is let go", () => {
      const frames = handFrames();
      try {
        const view = peek({ element, opening: restored });
        key("keydown");
        key("keyup");
        view.rerenderWith({ element: null, opening: restored });
        frames.run(() => null);
        expect(view.container.querySelector("[data-element-peek]")).not.toBeNull();
      } finally {
        vi.restoreAllMocks();
      }
    });
  });

  it("takes its layers apart last, frames after the frame's pieces go, once it opened (О12)", () => {
    const frames = handFrames();
    try {
      const view = peek({ element, opening: { ...restored, restored: false } });
      const shown: { pieces: boolean; layer: string }[] = [];
      for (let frame = 0; frame < 120; frame += 1) {
        shown.push(frames.run(() => ({
          pieces: view.container.querySelector("[data-peek-piece]") !== null,
          layer: view.container.querySelector<HTMLElement>("[data-element-peek-surface]")?.style.willChange ?? "",
        })));
        if (shown.length > 2 && !shown.at(-1)!.pieces && shown.at(-1)!.layer === "" && shown.some((state) => state.layer !== "")) break;
      }
      const piecesGone = shown.findIndex((state, frame) => shown[frame - 1]?.pieces === true && !state.pieces);
      const layersGone = shown.findIndex((state, frame) => Boolean(shown[frame - 1]?.layer) && state.layer === "");
      expect(piecesGone).toBeGreaterThan(0);
      expect(layersGone).toBeGreaterThan(piecesGone);
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe("its width for the element's layout (О3, О8)", () => {
    /** An element that tells its window a content `width` wide, its inset 32 px,
     *  and shows the layout the window gives it. */
    function TellingElement({ width }: { width: number }) {
      const frame = useDetailFrame();
      useLayoutEffect(() => {
        frame?.report(width, 32);
      }, [frame, width]);
      return <p data-testid="layout">{frame?.layout ?? "none"}</p>;
    }

    /** The window over a right part `areaWidth` wide, with resize
     *  notifications run by hand. */
    function framedPeek(areaWidth: number) {
      const observers: ResizeObserverCallback[] = [];
      vi.stubGlobal("ResizeObserver", class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      });
      const area = document.createElement("main");
      document.body.append(area);
      let width = areaWidth;
      Object.defineProperty(area, "offsetWidth", { configurable: true, get: () => width });
      const areaRef = createRef<HTMLElement>();
      Object.assign(areaRef, { current: area });
      const view = render(
        <ElementPeek element={element} view="peek" opening={restored} exit="return" areaRef={areaRef} onClose={vi.fn()} onReopen={vi.fn()}>
          {() => <TellingElement width={400} />}
        </ElementPeek>,
      );
      const resize = async (next: number) => {
        width = next;
        await act(async () => {
          for (const callback of observers) callback([], {} as ResizeObserver);
        });
      };
      return { ...view, resize };
    }

    it("puts the panel beside the content while the place holds it, and narrows to the content once it does not", async () => {
      try {
        // 1440 less M on either side holds 4 × 32 + 400 + 321 + 2.
        const view = framedPeek(1440);
        await view.resize(1440);
        expect(view.getByTestId("layout")).toHaveTextContent("rail");
        const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
        expect(window.style.maxWidth).toBe("calc(1001px + 4 * var(--element-content-pad) + 2px)");
        await view.resize(900);
        expect(view.getByTestId("layout")).toHaveTextContent("stacked");
        expect(window.style.maxWidth).toBe("calc(402px + 2 * var(--element-content-pad))");
        // Back where the place holds the panel: the narrowed window widens.
        await view.resize(1000);
        expect(view.getByTestId("layout")).toHaveTextContent("rail");
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });

    it("moves its edges to the new width by the spring once it shows, then rests with no pieces (О12)", async () => {
      const frames = handFrames();
      // The window's laid-out width, as CSS gives it with a 32 px inset.
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        if (!this.hasAttribute("data-element-peek-window")) return 0;
        return this.style.maxWidth.startsWith("calc(402px") ? 466 : 1131;
      });
      try {
        const view = framedPeek(1440);
        await view.resize(1440);
        // Told for the first time: the window stands at its width at once.
        expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
        await view.resize(900);
        expect(view.container.querySelector("[data-element-peek-surface]")).toHaveAttribute("data-moving");
        expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
        let rested = false;
        for (let frame = 0; frame < 120 && !rested; frame += 1) {
          rested = frames.run(() => view.container.querySelector("[data-peek-piece]") === null
            && view.container.querySelector<HTMLElement>("[data-element-peek-surface]")?.style.willChange === "");
        }
        expect(rested).toBe(true);
        expect(view.getByTestId("layout")).toHaveTextContent("stacked");
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });

    it("stands at its place with «Peek width» Fill, `M` off the sides and bottom, the place deciding the element's layout (О3)", async () => {
      setPeekWidth("fill");
      try {
        const view = framedPeek(1440);
        await view.resize(1440);
        const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
        expect(window.style.maxWidth).toBe("none");
        expect([window.style.top, window.style.right, window.style.bottom, window.style.left]).toEqual(["39px", "40px", "40px", "40px"]);
        expect(view.getByTestId("layout")).toHaveTextContent("rail");
        // No room for the panel beside a 400 px content: under it, and the
        // window still fills the place.
        await view.resize(900);
        expect(view.getByTestId("layout")).toHaveTextContent("stacked");
        expect(window.style.maxWidth).toBe("none");
      } finally {
        setPeekWidth("fit");
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });

    it("goes to the new width by the spring when «Peek width» changes while it is open (О3, О12)", async () => {
      const frames = handFrames();
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        if (!this.hasAttribute("data-element-peek-window")) return 0;
        return this.style.maxWidth === "none" ? 1360 : 1131;
      });
      try {
        const view = framedPeek(1440);
        await view.resize(1440);
        expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
        await act(async () => {
          setPeekWidth("fill");
        });
        const window = view.container.querySelector<HTMLElement>("[data-element-peek-window]")!;
        expect(window.style.maxWidth).toBe("none");
        expect(view.container.querySelector("[data-element-peek-surface]")).toHaveAttribute("data-moving");
        let rested = false;
        for (let frame = 0; frame < 120 && !rested; frame += 1) {
          rested = frames.run(() => view.container.querySelector("[data-peek-piece]") === null);
        }
        expect(rested).toBe(true);
      } finally {
        setPeekWidth("fit");
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });

    it("moves to the new width in Minimal as Перемещение, its edges in pieces (SPEC_MOTION_LEVELS.md, ОУ6)", async () => {
      setMotionLevel("minimal");
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        if (!this.hasAttribute("data-element-peek-window")) return 0;
        return this.style.maxWidth.startsWith("calc(402px") ? 466 : 1131;
      });
      try {
        const view = framedPeek(1440);
        await view.resize(1440);
        await view.resize(900);
        expect(view.getByTestId("layout")).toHaveTextContent("stacked");
        expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
        expect(view.container.querySelector("[data-element-peek-surface]")).toHaveAttribute("data-moving");
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });

    it.each(["off"] as const)("stands at the new width at once at %s (SPEC_MOTION_LEVELS.md, ОУ6)", async (level) => {
      setMotionLevel(level);
      // The window's laid-out width, as CSS gives it with a 32 px inset.
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        if (!this.hasAttribute("data-element-peek-window")) return 0;
        return this.style.maxWidth.startsWith("calc(402px") ? 466 : 1131;
      });
      try {
        const view = framedPeek(1440);
        await view.resize(1440);
        await view.resize(900);
        expect(view.getByTestId("layout")).toHaveTextContent("stacked");
        expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
        expect(view.container.querySelector("[data-element-peek-surface]")).not.toHaveAttribute("data-moving");
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });
  });

  describe("Minimal and Off (SPEC_MOTION_LEVELS.md, ОУ2–ОУ8)", () => {
    afterEach(() => {
      forgetMotions();
      vi.restoreAllMocks();
    });

    const of = (view: ReturnType<typeof peek>, selector: string) => view.container.querySelector<HTMLElement>(selector);
    const timing = (duration: number) => ({ duration, easing: MOTION_SURFACE_EASE, fill: "forwards" });
    const opening = (sequence: number, slug = element.slug) => ({ sequence, slug, from: "element", restored: false }) as const;

    /** A click on its element in the feed opened the window at `level`; the
     *  element is never ready, so the window waits its longest. */
    function clicked(level: MotionLevel) {
      setMotionLevel(level);
      const heard = hearMotions();
      const opened = grownFromElement();
      return { heard, ...opened };
    }

    it("rises into place on Поверхность's time and curve from faded, 6.67 px low and 95 %, the element left in view, after waiting for the element (ОУ2)", () => {
      const { heard, view, run, unregister } = clicked("minimal");
      try {
        // Unseen while it waits, the element in the feed in view all along.
        expect(of(view, "[data-element-peek-preparing]")).not.toBeNull();
        expect(getPeekHiddenSlug()).toBeNull();
        run(2);
        expect(heard).toHaveLength(0);
        run(6);
        expect(of(view, "[data-element-peek-preparing]")).toBeNull();
        expect(heard.map(({ node, keyframes, timing: heardTiming }) => ({ node, keyframes, timing: heardTiming }))).toEqual([
          {
            node: of(view, "[data-element-peek-nudge]"),
            keyframes: [peekPoseKeyframes(PEEK_POSE_RISE_FROM).window, peekPoseKeyframes(PEEK_POSE_REST).window],
            timing: timing(MOTION_SURFACE_MS),
          },
          { node: of(view, "[data-element-peek-scrim]"), keyframes: [{ opacity: 0 }, { opacity: 1 }], timing: timing(MOTION_SURFACE_MS) },
        ]);
        // One transform and one opacity: no pieces, no flight, the content
        // and the window's own line and shadow shown from the first frame.
        expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
        expect(view.container.querySelector("[data-peek-media-clip]")).toBeNull();
        expect(of(view, "[data-element-peek-window]")!.style.opacity).toBe("");
        expect(of(view, "[data-element-peek-scrim]")!.style.opacity).toBe("");
        expect(of(view, "[data-element-peek-content]")!.style.opacity).toBe("");
        expect(of(view, "[data-element-peek-surface]")).not.toHaveAttribute("data-moving");
        expect(getPeekHiddenSlug()).toBeNull();
        // At its place once it ends, with no motion's style left.
        act(() => heard[0]!.finish());
        expect(heard[0]!.animation.cancel).toHaveBeenCalled();
        expect(of(view, "[data-element-peek]")).not.toBeNull();
      } finally {
        unregister();
      }
    });

    it("sinks away on its × on Поверхность's time and curve to 40 px and 95 %, its scrim fading, and leaves the frame after (ОУ3)", () => {
      const { heard, view, run, unregister } = clicked("minimal");
      try {
        run(8);
        act(() => heard[0]!.finish());
        view.rerenderWith({ element: null, opening: null });
        const [leaving, scrim] = heard.slice(2);
        expect(leaving!.node).toBe(of(view, "[data-element-peek-nudge]"));
        expect(leaving!.keyframes).toEqual([peekPoseKeyframes(PEEK_POSE_REST).window, peekPoseKeyframes(PEEK_POSE_SUNK).window]);
        expect(leaving!.timing).toEqual(timing(MOTION_SURFACE_MS));
        expect(scrim!.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
        expect(of(view, "[data-element-peek-closing]")).not.toBeNull();
        // The page under it answers from the start of the leaving.
        expect(of(view, "[data-element-peek-scrim]")).toHaveClass("pointer-events-none");
        act(() => leaving!.finish());
        expect(of(view, "[data-element-peek]")).not.toBeNull();
        run(1);
        expect(of(view, "[data-element-peek]")).toBeNull();
      } finally {
        unregister();
      }
    });

    it("leaves from where its rise stands, with no jump (ОУ3, п. 2; ОУ5)", () => {
      const { heard, view, run, unregister } = clicked("minimal");
      try {
        run(8);
        heard[0]!.animation.currentTime = 75;
        view.rerenderWith({ element: null, opening: null });
        expect(heard[0]!.animation.cancel).toHaveBeenCalled();
        const midway = peekPoseAt({ from: PEEK_POSE_RISE_FROM, to: PEEK_POSE_REST, duration: MOTION_SURFACE_MS }, 75);
        expect(heard[2]!.keyframes).toEqual([peekPoseKeyframes(midway).window, peekPoseKeyframes(PEEK_POSE_SUNK).window]);
        expect(heard[3]!.keyframes).toEqual([{ opacity: midway.opacity }, { opacity: 0 }]);
      } finally {
        unregister();
      }
    });

    it("turns back to its place on Поверхность's time when the same element opens again during the leaving (ОУ5)", () => {
      const { heard, view, run, unregister } = clicked("minimal");
      try {
        run(8);
        act(() => heard[0]!.finish());
        view.rerenderWith({ element: null, opening: null });
        heard[2]!.animation.currentTime = 50;
        const midway = peekPoseAt({ from: PEEK_POSE_REST, to: PEEK_POSE_SUNK, duration: MOTION_SURFACE_MS }, 50);
        view.rerenderWith({ element, opening: opening(2) });
        expect(heard[2]!.animation.cancel).toHaveBeenCalled();
        expect(heard[4]!.keyframes).toEqual([peekPoseKeyframes(midway).window, peekPoseKeyframes(PEEK_POSE_REST).window]);
        expect(heard[4]!.timing).toEqual(timing(MOTION_SURFACE_MS));
        expect(of(view, "[data-element-peek-closing]")).toBeNull();
        act(() => heard[4]!.finish());
        run(3);
        expect(of(view, "[data-element-peek]")).not.toBeNull();
      } finally {
        unregister();
      }
    });

    it("drops the leaving window at once for another element, which rises anew: one window, one blur (ОУ5)", () => {
      const { heard, view, run, unregister } = clicked("minimal");
      try {
        run(8);
        act(() => heard[0]!.finish());
        view.rerenderWith({ element: null, opening: null });
        const other = { slug: "Elements/Two", id: 2 } as unknown as LightElement;
        view.rerenderWith({ element: other, opening: opening(2, other.slug) });
        expect(heard[2]!.animation.cancel).toHaveBeenCalled();
        expect(view.container.querySelectorAll("[data-element-peek-scrim]")).toHaveLength(1);
        expect(view.getByTestId("content")).toHaveTextContent(other.slug);
        expect(of(view, "[data-element-peek-preparing]")).not.toBeNull();
        run(8);
        expect(heard.at(-2)!.keyframes).toEqual([peekPoseKeyframes(PEEK_POSE_RISE_FROM).window, peekPoseKeyframes(PEEK_POSE_REST).window]);
      } finally {
        unregister();
      }
    });

    it("sinks once the new place stands under it when the collection or the view changes (ОУ3, п. 4)", () => {
      setMotionLevel("minimal");
      const heard = hearMotions();
      const frames = handFrames();
      const view = peek({ element, opening: restored });
      const switched = { element: null, opening: null, exit: "switch", placeReady: false } as const;
      view.rerenderWith(switched);
      expect(heard).toHaveLength(0);
      view.rerenderWith({ ...switched, placeReady: true });
      expect(heard[0]!.keyframes).toEqual([peekPoseKeyframes(PEEK_POSE_REST).window, peekPoseKeyframes(PEEK_POSE_SUNK).window]);
      expect(heard[0]!.timing).toEqual(timing(MOTION_SURFACE_MS));
      // No guard on the wheel: the feed under it scrolls from the start.
      expect(of(view, "[data-element-peek-switching]")).not.toBeNull();
      act(() => heard[0]!.finish());
      frames.run(() => null);
      expect(of(view, "[data-element-peek]")).toBeNull();
    });

    it("keeps the leaving by its × going when the collection changes during it (ОУ5)", () => {
      setMotionLevel("minimal");
      const heard = hearMotions();
      const view = peek({ element, opening: restored });
      view.rerenderWith({ element: null, opening: null });
      expect(heard).toHaveLength(2);
      view.rerenderWith({ element: null, opening: null, exit: "switch" });
      expect(heard).toHaveLength(2);
      expect(heard[0]!.animation.cancel).not.toHaveBeenCalled();
    });

    it("goes to the full page by its edges, with no pose of its own: no fade, no move down, no scale (ОУ7)", async () => {
      setMotionLevel("minimal");
      const heard = hearMotions();
      const view = peek({ element, opening: restored });
      await act(async () => {
        view.rerenderWith({ element, view: "full", opening: restored });
      });
      expect(heard).toHaveLength(0);
      expect(of(view, "[data-element-peek-stance=\"full\"]")).not.toBeNull();
      expect(of(view, "[data-peek-piece]")).not.toBeNull();
    });

    it("closes at once on Escape during the rise and during the leaving (ОУ5)", () => {
      const { heard, view, run, unregister } = clicked("minimal");
      try {
        run(8);
        act(() => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        });
        expect(view.onClose).toHaveBeenCalledTimes(1);
        view.rerenderWith({ element: null, opening: null });
        expect(of(view, "[data-element-peek]")).toBeNull();
        expect(heard).toHaveLength(2);
        act(() => {
          window.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape" }));
        });
        // Leaving by its ×, the key takes it off at once.
        view.rerenderWith({ element, opening: restored });
        view.rerenderWith({ element: null, opening: null });
        expect(of(view, "[data-element-peek-closing]")).not.toBeNull();
        act(() => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        });
        expect(of(view, "[data-element-peek]")).toBeNull();
      } finally {
        unregister();
      }
    });

    it("stands at once at Off on a click on its element and goes at once on its ×, the element in view (ОУ8)", () => {
      const { heard, view, unregister } = clicked("off");
      try {
        expect(of(view, "[data-element-peek-preparing]")).toBeNull();
        expect(of(view, "[data-element-peek-window]")!.style.opacity).toBe("");
        expect(view.container.querySelector("[data-peek-piece]")).toBeNull();
        expect(getPeekHiddenSlug()).toBeNull();
        view.rerenderWith({ element: null, opening: null });
        expect(of(view, "[data-element-peek]")).toBeNull();
        expect(heard).toHaveLength(0);
      } finally {
        unregister();
      }
    });

    it("keeps a growth out of its element in Full: the element hidden while the window stands for it (О14)", () => {
      const { view, run, unregister } = clicked("full");
      try {
        run(8);
        expect(getPeekHiddenSlug()).toBe(element.slug);
        expect(view.container.querySelector("[data-peek-piece]")).not.toBeNull();
      } finally {
        unregister();
      }
    });
  });

  it("changes the element in place when another opens from it (О2)", () => {
    const view = peek({ element, opening: restored });
    const other = { slug: "Elements/Two", id: 2 } as unknown as LightElement;
    view.rerenderWith({ element: other, opening: restored });
    expect(view.getByTestId("content")).toHaveTextContent("Elements/Two");
    expect(view.container.querySelector("[data-element-peek-surface]")).not.toHaveAttribute("data-moving");
  });
});

/// SPEC_ELEMENT_PEEK.md, О3, О16: the right part tells the page its
/// width as it places itself, the feed's width with the sidebar beside it or
/// over it.
describe("ElementPeekArea", () => {
  function box(left: number, top: number, width: number, height: number): DOMRect {
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
  }

  it.each([
    ["beside the feed", 360, 829, 469],
    ["beside the feed", 360, 830, 470],
    ["beside the feed", 360, 831, 471],
    ["over the feed", 0, 469, 469],
    ["over the feed", 0, 470, 470],
    ["over the feed", 0, 471, 471],
  ])("reports the right part's width with the sidebar %s (sidebar %i, window %i)", (_mode, sidebar, windowWidth, expected) => {
    const shell = document.createElement("div");
    const main = document.createElement("main");
    const top = document.createElement("header");
    shell.append(main, top);
    document.body.append(shell);
    vi.spyOn(shell, "getBoundingClientRect").mockReturnValue(box(0, 0, windowWidth, 800));
    vi.spyOn(top, "getBoundingClientRect").mockReturnValue(box(0, 0, windowWidth, 40));
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue(box(sidebar, 40, windowWidth - sidebar, 760));
    const offsetParent = vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(shell);
    const areaRef = createRef<HTMLDivElement>();
    const sides = createRef<HTMLElement>();
    Object.assign(sides, { current: main });
    const onWidth = vi.fn();
    try {
      render(<ElementPeekArea areaRef={areaRef} top={top} sides={sides} onWidth={onWidth}>{null}</ElementPeekArea>);
      expect(onWidth).toHaveBeenLastCalledWith(expected);
      expect(areaRef.current?.style.width).toBe(`${expected}px`);
    } finally {
      offsetParent.mockRestore();
      vi.restoreAllMocks();
      shell.remove();
    }
  });
});

/// SPEC_ELEMENT_PEEK.md, О9; DESIGN_SYSTEM.md (user's decision of 30.10.2026):
/// the view toggle's arrows drawn at the close cross's extent, the line 1 px.
describe("ViewToggleIcon", () => {
  it.each(["full", "window"] as const)("draws the arrows to %s at the cross's size with a 1 px line", (to) => {
    const { container } = render(<ViewToggleIcon to={to} />);
    const icon = container.querySelector<SVGElement>(`[data-view-toggle-icon='${to}']`)!;
    // 13 px icons, the cross spanning 12 of 24 units and the arrows 18.
    const size = parseFloat(icon.style.width);
    expect(size).toBeCloseTo((13 * 12) / 18, 5);
    expect(parseFloat(icon.style.height)).toBeCloseTo(size, 5);
    expect(Number(icon.style.strokeWidth) * (size / 24)).toBeCloseTo(1, 5);
  });
});

/// SPEC_ELEMENT_PEEK.md, О9: the window's plate.
describe("ElementPeekPlate", () => {
  function plate(sequence: number, onExpand = vi.fn(), onClose = vi.fn()) {
    return (
      <TooltipProvider>
        <ElementPeekPlate
          element={element}
          vaultPath="/v"
          tags={[]}
          onToggleTag={vi.fn()}
          onCreateAndAssign={vi.fn()}
          onRequestRename={vi.fn()}
          onRequestDelete={vi.fn()}
          onRenameFile={vi.fn(async () => {})}
          onCheckFileName={vi.fn(async () => null)}
          onExpand={onExpand}
          fullPageOffersWindow
          onClose={onClose}
          menuOpenRequestSequence={sequence}
        />
      </TooltipProvider>
    );
  }

  it("holds the file's name, then the menu, full page and the close (user's decision of 30.10.2026)", () => {
    const onExpand = vi.fn();
    const onClose = vi.fn();
    const { container } = render(plate(0, onExpand, onClose));
    // The name comes first; the right group runs ⋯, full page, ×.
    const header = container.querySelector("[data-element-peek-plate]")!;
    expect(header.querySelector("[data-secondary-detail-element-name]")).toHaveTextContent("One");
    const group = header.querySelector<HTMLElement>("[data-chrome-actions]")!;
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["Element actions", "Open as full page", "Close"]);
    // The same variant and size as its neighbours.
    const menu = within(group).getByRole("button", { name: "Element actions" });
    const expand = within(group).getByRole("button", { name: "Open as full page" });
    const close = within(group).getByRole("button", { name: "Close" });
    expect(expand.getAttribute("data-variant")).toBe(close.getAttribute("data-variant"));
    expect(expand.getAttribute("data-size")).toBe(close.getAttribute("data-size"));
    expect(expand.getAttribute("data-size")).toBe(menu.getAttribute("data-size"));
    expect(expand.querySelector("[data-view-toggle-icon='full']")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open as full page" }));
    expect(onExpand).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("moves the app's window by the header: a button pressed and dragged does not act, a click does (В88)", () => {
    windowCommands.startWindowDrag.mockClear();
    const onExpand = vi.fn();
    const onClose = vi.fn();
    const { container } = render(plate(0, onExpand, onClose));
    const header = container.querySelector<HTMLElement>("[data-element-peek-plate]")!;
    const name = header.querySelector<HTMLElement>("[data-secondary-detail-element-name]")!;
    const targets = [
      header.firstElementChild!,
      name,
      screen.getByRole("button", { name: "Element actions" }),
      screen.getByRole("button", { name: "Open as full page" }),
      screen.getByRole("button", { name: "Close" }),
    ];
    for (const target of targets) pressOn(target, 100, 10).drag();
    expect(windowCommands.startWindowDrag).toHaveBeenCalledTimes(targets.length);
    expect(onExpand).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();

    windowCommands.startWindowDrag.mockClear();
    pressOn(screen.getByRole("button", { name: "Open as full page" }), 100, 10).release();
    pressOn(screen.getByRole("button", { name: "Close" }), 100, 10).release();
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    // The name turns into its field on a click, and the field selects text.
    pressOn(name, 100, 10).release();
    pressOn(screen.getByRole("textbox", { name: "Rename file" }), 100, 10).drag();
    expect(windowCommands.startWindowDrag).not.toHaveBeenCalled();
  });

  it("gives the focus back to nothing after a menu a press opened, so no tooltip comes up unasked (12.11.2026)", async () => {
    render(plate(0));
    const trigger = screen.getByRole("button", { name: "Element actions" });
    // The menu opens on the click (SPEC_TABS.md, В88).
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).not.toBe(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens its menu on ⌘K pressed while the window is open, not on one pressed before", async () => {
    const view = render(plate(4));
    expect(screen.queryByRole("menu")).toBeNull();
    view.rerender(plate(5));
    await waitFor(() => expect(screen.getByRole("menu")).toBeInTheDocument());
  });
});
