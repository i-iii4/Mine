// The glass of a menu in the menu window (SPEC_MENU_WINDOW.md, МО75 to
// МО79; SPEC_GLASS_MENUS.md, ГМ5). The window is clear, so a backdrop the
// page draws finds nothing under a menu: the system's material blurs there.
// The material, the tint, the border and the shadow of a surface are one
// thing, and the backend draws it, below the page and each surface above the
// one before it (МО76а). The page draws the content alone. It works the
// colours out in its styles (glassMenu.css), reads them off the surface and
// names them in the request.
//
// A surface and its content are one thing with one motion. The backend moves
// the surface by the content's own animation: the page reads its time,
// curve, first and last frame and the point it scales from, and names the
// moment it starts.
//
// - A surface comes in. Radix first lays it off the page, two of its heights
//   above the top, and starts its entrance once it has placed it. In that
//   same task, before any frame, the entrance is held at its first frame,
//   which shows nothing, and the page asks for the surface where it will
//   stand. The backend lays it unseen and answers; in the next frame the
//   page starts the entrance and tells the backend when it started.
// - A surface that closes is held at the first frame of its leaving, which
//   is how it stands, and started in the next frame in the same way. It ends
//   unseen and is asked away once its content is gone. It leaves from where
//   it stood: Radix would move a closing submenu after its row, which
//   shrinks away with the menu, a motion the backend cannot share.
// - A surface changes its size or place: its content never shows outside it.
//   What reaches out of where the backend has it is cut until the answer; a
//   surface that only grows is asked for at once, any other after the frame
//   that drew the content within it.
// - A submenu lies over its menu's edge, and hides the menu's content there
//   as its surface hides the menu's (surfaceCover.ts, МО76б).
// - The page takes a surface over from the backend, or gives it back, when
//   the look or the system's settings change in an open menu. It first
//   covers the backend's with its opaque fill and border, and no shadow of
//   its own, and only then is the surface asked away or for: no frame has
//   two tints, two borders or two shadows.
//
// The page asks one request at a time, so the backend hears them in order;
// what changed meanwhile goes in the next, and nothing starts to move while
// one is on its way. A refusal, and a motion or a colour that cannot be
// read, leave the menu solid for the rest of its opening, the reason in the
// app's log. An answer that never comes leaves the first frame unreported,
// and the backend's deadline for it opens the menu on the page (МО40).

import type { MenuPanelGlass, MenuPanelGlassMotion, MenuPanelGlassPaint, MenuPanelGlassPose, MenuPanelGlassShape } from "@/types";
import { coverContent, uncoverContent, type Standing } from "./surfaceCover";

/** The surfaces the glass is for: every menu surface (global.css). */
const SURFACE = "[data-floating-menu]";
/** Who paints a surface (glassMenu.css): `on`, the backend; `held`, the same
 *  while it must not be seen and has no entrance to hold it; `solid`, one
 *  hands it to the other; `read`, the page reads its colours, in no frame. */
export const GLASS_ATTRIBUTE = "data-menu-glass";
/** On the wrapper of a surface that leaves: it stays at the place the value
 *  names (glassMenu.css). */
export const LEAVING_ATTRIBUTE = "data-menu-leaving";
const LEAVING_PLACE = "--menu-leaving-place";
/** An animation shorter than a step of the page's clock moves nothing: the
 *  level Off and what a key opened (`0.01ms`, global.css). */
const CLOCK_STEP_MS = 1;

/** Where a surface stands in the page, its own motion left out. */
export type Box = Omit<MenuPanelGlassShape, "id" | "seen" | "motion" | "paint">;

/** Where a surface is. */
type Stage =
  /** Radix has not placed it yet. */
  | "unplaced"
  /** Held unseen, the backend asked for it. */
  | "waiting"
  /** Seen, drawn by the backend; its entrance may still play. */
  | "on"
  /** Painted by the page. */
  | "solid"
  /** Closed: its leaving held, or playing. */
  | "leaving";

interface Surface {
  /** The page's number of it: the backend finds its views by it. A later
   *  surface lies above an earlier one. */
  readonly id: number;
  stage: Stage;
  /** Where the backend is asked to draw it; not asked to. */
  laid: Box | null;
  /** Where the backend surely has it: with a request on its way, what the
   *  old and the new place share. Nowhere before the first answer. */
  stands: Box | null;
  /** The entrance or the leaving held at its first frame. */
  held: Animation | null;
  /** What is held may start: the backend has the surface. */
  ready: boolean;
  /** The motion the backend was told of, and when it began by the page's
   *  timeline. */
  motion: MenuPanelGlassMotion | null;
  began: number | null;
  /** The motion's curve in the animation's own words. */
  easing: string;
  /** What it was last asked to be painted with. */
  paint: MenuPanelGlassPaint | null;
  /** Its content changed: the backend hears after the frame that shows it. */
  settling: boolean;
  /** The page covers it to take it over or give it back: the backend hears
   *  after the frame that shows the cover. */
  turning: boolean;
}

export interface NativeGlassDeps {
  ask: (glass: MenuPanelGlass) => Promise<boolean>;
  log: (what: string, error: unknown) => void;
}

/** Whether this page draws the glass: its look is glass, and neither the
 *  system's Reduce transparency nor Increase contrast is on. */
export function glassWanted(doc: Document): boolean {
  const root = doc.documentElement;
  if (root.getAttribute("data-top-row-material") !== "glass") return false;
  if (root.hasAttribute("data-reduce-transparency")) return false;
  const view = doc.defaultView;
  if (view === null || typeof view.matchMedia !== "function") return true;
  return !view.matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)").matches;
}

/** Whether the page draws its dark look: the material takes its appearance. */
export function pageIsDark(doc: Document): boolean {
  const theme = doc.documentElement.getAttribute("data-theme");
  if (theme === "dark") return true;
  if (theme === "light") return false;
  const view = doc.defaultView;
  return view !== null && typeof view.matchMedia === "function" && view.matchMedia("(prefers-color-scheme: dark)").matches;
}

function styleOf(node: HTMLElement): CSSStyleDeclaration | null {
  return node.ownerDocument.defaultView?.getComputedStyle(node) ?? null;
}

/** The surface's border box as it is laid out, its own animation left out:
 *  Radix places the surface's wrapper, which the surface fills, and the
 *  animation moves the surface alone. The used width and height are the
 *  border box's, whatever the surface's transform. */
export function boxOf(node: HTMLElement): Box {
  const corner = (node.parentElement ?? node).getBoundingClientRect();
  const style = styleOf(node);
  const width = Number.parseFloat(style?.width ?? "") || 0;
  const height = Number.parseFloat(style?.height ?? "") || 0;
  const radius = Number.parseFloat(style?.borderTopLeftRadius ?? "") || 0;
  return { x: corner.left, y: corner.top, width, height, radius: Math.max(0, Math.min(radius, width / 2, height / 2)) };
}

function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a.x - b.x) < 0.5
    && Math.abs(a.y - b.y) < 0.5
    && Math.abs(a.width - b.width) < 0.5
    && Math.abs(a.height - b.height) < 0.5
    && Math.abs(a.radius - b.radius) < 0.5;
}

/** The part of the page both `a` and `b` cover, empty where they part. */
function meet(a: Box, b: Box): Box {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x);
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y);
  return { x, y, width, height, radius: a.radius };
}

/** The numbers of a computed colour, in sRGB from 0 to 1: `rgb()` in parts
 *  of 255, `color(srgb …)` in shares; `none` is nothing of a channel. */
export function colorOf(text: string): [number, number, number, number] {
  const [, name, list] = /^(rgba?|color)\(([^)]*)\)$/.exec(text.trim()) ?? [];
  const parts = (list ?? "").split(/[\s,/]+/).filter((part) => part !== "");
  if (name === "color" && parts.shift() !== "srgb") throw new Error(`the colour ${text} is not in sRGB`);
  const scale = name === "color" ? 1 : 255;
  const [red, green, blue, alpha = 1] = parts.map((part) => (part === "none" ? 0 : Number(part)));
  if (parts.length < 3 || parts.length > 4 || red === undefined || green === undefined || blue === undefined || ![red, green, blue, alpha].every(Number.isFinite)) {
    throw new Error(`the colour ${text} cannot be read`);
  }
  const share = (value: number) => Math.min(1, Math.max(0, value));
  return [share(red / scale), share(green / scale), share(blue / scale), share(alpha)];
}

/** The shadows of a computed `box-shadow`, the topmost first; those nobody
 *  sees are left out. */
export function shadowsOf(text: string): MenuPanelGlassPaint["shadows"] {
  if (text === "none" || text === "") return [];
  return text
    .split(/,\s*(?![^(]*\))/)
    .map((one) => {
      const [, color, x, y, blur, spread] = /^((?:rgba?|color)\([^)]*\)) (-?[\d.e-]+)px (-?[\d.e-]+)px (-?[\d.e-]+)px (-?[\d.e-]+)px$/.exec(one.trim()) ?? [];
      if (color === undefined) throw new Error(`the shadow ${one} cannot be read`);
      return { x: Number(x), y: Number(y), blur: Number(blur), spread: Number(spread), color: colorOf(color) };
    })
    .filter((shadow) => shadow.color[3] > 0);
}

/** What the page's styles paint the surface with in the glass look: marked
 *  for reading and back in one task, so no frame shows it so. */
export function paintOf(node: HTMLElement): MenuPanelGlassPaint {
  const mark = node.getAttribute(GLASS_ATTRIBUTE);
  node.setAttribute(GLASS_ATTRIBUTE, "read");
  try {
    const style = styleOf(node);
    if (style === null) throw new Error("the surface has no style");
    return {
      fill: colorOf(style.backgroundColor),
      line: colorOf(style.borderTopColor),
      line_width: Number.parseFloat(style.borderTopWidth) || 0,
      shadows: shadowsOf(style.boxShadow),
    };
  } finally {
    if (mark === null) node.removeAttribute(GLASS_ATTRIBUTE);
    else node.setAttribute(GLASS_ATTRIBUTE, mark);
  }
}

/** Whether `box` stands wholly inside the page's area, the panel's frame:
 *  where the backend draws a surface (МО75). */
export function insideArea(box: Box, view: Window | null): boolean {
  if (view === null) return false;
  return box.width >= 1
    && box.height >= 1
    && box.x >= -0.5
    && box.y >= -0.5
    && box.x + box.width <= view.innerWidth + 0.5
    && box.y + box.height <= view.innerHeight + 0.5;
}

/** Keep a surface that leaves where it stands, whatever Radix writes on its
 *  wrapper from now on. */
function stay(node: HTMLElement): void {
  const wrapper = node.parentElement;
  if (wrapper === null) return;
  wrapper.style.setProperty(LEAVING_PLACE, wrapper.style.transform || "none");
  wrapper.setAttribute(LEAVING_ATTRIBUTE, "");
}

function letGo(node: HTMLElement): void {
  const wrapper = node.parentElement;
  if (wrapper === null || !wrapper.hasAttribute(LEAVING_ATTRIBUTE)) return;
  wrapper.removeAttribute(LEAVING_ATTRIBUTE);
  wrapper.style.removeProperty(LEAVING_PLACE);
}

/** The surface's own CSS animation, its entrance or its leaving, or none. */
function animationOf(node: HTMLElement): Animation | null {
  if (typeof node.getAnimations !== "function") return null;
  return node.getAnimations().find((animation) => "animationName" in animation) ?? null;
}

function durationOf(animation: Animation): number {
  return Number(animation.effect?.getComputedTiming().duration ?? 0);
}

function moves(animation: Animation): boolean {
  return durationOf(animation) >= CLOCK_STEP_MS;
}

/** The point the surface scales from (`transform-origin`), in its box. */
function originOf(node: HTMLElement): MenuPanelGlassMotion["origin"] {
  const [x = 0, y = 0] = (styleOf(node)?.transformOrigin ?? "").split(" ").map((part) => Number.parseFloat(part) || 0);
  return { x, y };
}

/** The four numbers of a keyframe's curve. */
export function curveOf(easing: string | undefined): [number, number, number, number] {
  const numbers = /^cubic-bezier\(([^)]*)\)$/.exec(easing ?? "")?.[1]?.split(",").map(Number) ?? [];
  const [x1, y1, x2, y2] = numbers;
  if (numbers.length !== 4 || x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined || !numbers.every(Number.isFinite)) {
    throw new Error(`the curve ${easing ?? "none"} is not a cubic-bezier`);
  }
  return [x1, y1, x2, y2];
}

/** The curve of `animation`, the surface's own, as it names it. */
function easingOf(animation: Animation): string {
  const effect = animation.effect;
  return (effect !== null && "getKeyframes" in effect ? (effect as KeyframeEffect).getKeyframes()[0]?.easing : undefined) ?? "linear";
}

/** How a keyframe shows the surface: its opacity, its scale, its shift. */
function poseOf(frame: ComputedKeyframe): MenuPanelGlassPose {
  const transform = typeof frame.transform === "string" ? frame.transform : "none";
  const matrix = new DOMMatrix(transform === "none" ? "" : transform);
  if (Math.abs(matrix.a - matrix.d) > 1e-6 || Math.abs(matrix.b) > 1e-6 || Math.abs(matrix.c) > 1e-6) {
    throw new Error(`the transform ${transform} is not a scale and a shift`);
  }
  return { opacity: Number(frame.opacity ?? 1), scale: matrix.a, x: matrix.e, y: matrix.f };
}

/** The motion of `animation`, the surface's own, started at `startTime` of
 *  the page's timeline: what the backend moves the surface by. */
export function motionOf(node: HTMLElement, animation: Animation, startTime: number): MenuPanelGlassMotion {
  const effect = animation.effect;
  if (effect === null || !("getKeyframes" in effect)) throw new Error("the surface's animation has no keyframes");
  const frames = (effect as KeyframeEffect).getKeyframes();
  const first = frames[0];
  const last = frames[frames.length - 1];
  if (first === undefined || last === undefined || frames.length !== 2) throw new Error(`the surface's animation has ${frames.length} keyframes, not two`);
  return {
    start: performance.timeOrigin + startTime,
    duration: durationOf(animation),
    curve: curveOf(first.easing),
    origin: originOf(node),
    from: poseOf(first),
    to: poseOf(last),
  };
}

/** After the next frame is on the screen. */
function afterFrame(run: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(run));
}

export class NativeGlass {
  private readonly doc: Document;
  private readonly deps: NativeGlassDeps;
  private menu: { source: string; menu: number } | null = null;
  private readonly surfaces = new Map<HTMLElement, Surface>();
  /** The cut last written on a surface's content: a style reads back in
   *  other words. */
  private readonly cuts = new Map<HTMLElement, string>();
  private lastId = 0;
  /** Who waits for the menu's first frame, until it comes. */
  private first: { node: HTMLElement; shown: (frame: number) => void } | null = null;
  /** A request is on its way; another is due after its answer. */
  private asking = false;
  private due = false;
  /** A frame is asked for, for what is ready to start in it. */
  private starting = false;
  /** The surfaces that turn in this task. */
  private turned: [HTMLElement, Surface][] | null = null;
  /** The backend refused in this opening: the menu stays solid. */
  private refused = false;
  /** The appearance last asked for; a change asks again. */
  private dark: boolean | null = null;
  private readonly mutations: MutationObserver;
  private readonly sizes: ResizeObserver | null;
  private readonly media: MediaQueryList[];

  constructor(doc: Document, deps: NativeGlassDeps) {
    this.doc = doc;
    this.deps = deps;
    const view = doc.defaultView;
    this.mutations = new MutationObserver(() => this.look());
    this.mutations.observe(doc.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-state", "style", "data-top-row-material", "data-reduce-transparency", "data-theme"],
    });
    this.sizes = view !== null && typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => this.look()) : null;
    this.media = view !== null && typeof view.matchMedia === "function"
      ? ["(prefers-reduced-transparency: reduce), (prefers-contrast: more)", "(prefers-color-scheme: dark)"].map((query) => view.matchMedia(query))
      : [];
    for (const list of this.media) list.addEventListener("change", this.onMedia);
  }

  private readonly onMedia = () => {
    this.dark = null;
    this.look();
  };

  /** The page drew a menu, its surface `node`: the backend took every
   *  surface away before it showed the panel (МО77), so nothing of the last
   *  menu is held. `shown` hears the frame the surface starts in. */
  open(source: string, menu: number, node: HTMLElement, shown: (frame: number) => void): void {
    for (const [last, surface] of this.surfaces) {
      this.drop(last, surface);
      // What is still leaving of the last menu stood in the panel's last
      // place, on its own surface: it goes at once.
      if (last.isConnected && last.getAttribute("data-state") !== "open") last.setAttribute(GLASS_ATTRIBUTE, "held");
    }
    this.surfaces.clear();
    this.menu = { source, menu };
    this.refused = false;
    this.due = false;
    this.dark = null;
    this.first = { node, shown };
    this.look();
  }

  dispose(): void {
    this.mutations.disconnect();
    this.sizes?.disconnect();
    for (const list of this.media) list.removeEventListener("change", this.onMedia);
    for (const [node, surface] of this.surfaces) this.drop(node, surface);
    this.surfaces.clear();
    this.menu = null;
    this.first = null;
  }

  private wanted(): boolean {
    return glassWanted(this.doc) && !this.refused;
  }

  /** Read every surface against where it stands, and ask if anything the
   *  backend draws changed. */
  private look(): void {
    if (this.menu === null) return;
    const wanted = this.wanted();
    let changed = false;
    for (const node of this.doc.querySelectorAll<HTMLElement>(SURFACE)) {
      const open = node.getAttribute("data-state") === "open";
      const known = this.surfaces.get(node);
      if (known === undefined || (known.stage === "leaving" && open)) {
        if (open) changed = this.enter(node, wanted) || changed;
      } else if (known.stage !== "leaving") {
        changed = (open ? this.follow(node, known, wanted) : this.leave(node, known)) || changed;
      }
    }
    // Content gone from the page: its surface goes too.
    for (const [node, surface] of this.surfaces) {
      if (node.isConnected) continue;
      this.surfaces.delete(node);
      this.sizes?.unobserve(node);
      if (surface.laid !== null) changed = true;
    }
    if (wanted && this.dark !== null && this.dark !== pageIsDark(this.doc)) changed = true;
    if (changed) this.request();
    this.cover();
  }

  private enter(node: HTMLElement, wanted: boolean): boolean {
    this.lastId += 1;
    const surface: Surface = { id: this.lastId, stage: "unplaced", laid: null, stands: null, held: null, ready: false, motion: null, began: null, easing: "linear", paint: null, settling: false, turning: false };
    this.surfaces.set(node, surface);
    letGo(node);
    this.sizes?.observe(node);
    return this.follow(node, surface, wanted);
  }

  /** An open surface as it stands now; whether the backend must hear. */
  private follow(node: HTMLElement, surface: Surface, wanted: boolean): boolean {
    if (surface.stage === "solid" || (!wanted && surface.stage === "on")) {
      // Painted by the page and drawn by the backend, or neither: one of the
      // two has to change.
      if (wanted === (surface.laid === null)) this.turn(node, surface);
      return false;
    }
    if (!wanted) {
      const was = surface.stands !== null;
      this.makeSolid(node, surface);
      surface.laid = null;
      return was;
    }
    const box = boxOf(node);
    if (surface.stage === "on" && surface.laid !== null) return this.reshape(node, surface, surface.laid, box);
    if (surface.stage === "unplaced") {
      if (!insideArea(box, this.doc.defaultView)) return false;
      this.hold(node, surface, animationOf(node));
      surface.stage = "waiting";
    } else if (sameBox(surface.laid, box)) return false;
    this.lay(node, surface, box);
    surface.ready = false;
    return true;
  }

  /** The surface is asked for at `box`; one in motion scales from where its
   *  content of this box does. */
  private lay(node: HTMLElement, surface: Surface, box: Box): void {
    surface.laid = box;
    if (surface.motion !== null) surface.motion = { ...surface.motion, origin: originOf(node) };
  }

  /** Hold `surface` unseen: at the first frame of its entrance, or, with
   *  none, out of sight. */
  private hold(node: HTMLElement, surface: Surface, entrance: Animation | null): void {
    entrance?.pause();
    surface.held = entrance;
    node.setAttribute(GLASS_ATTRIBUTE, entrance === null ? "held" : "on");
  }

  /** The content of a seen surface stands at `box`, the surface is asked for
   *  at `laid`: the content never shows outside it (МО77). Whether the
   *  backend must hear now. */
  private reshape(node: HTMLElement, surface: Surface, laid: Box, box: Box): boolean {
    this.cut(node, surface, box);
    // A menu above its button stands on its bottom edge: Radix moves it back
    // there after its height.
    const onlyHeight = sameBox({ ...laid, height: box.height, radius: box.radius }, box);
    const next = onlyHeight && node.getAttribute("data-side") === "top" ? { ...box, y: laid.y + laid.height - box.height } : box;
    if (surface.settling || sameBox(laid, next)) return false;
    if (sameBox({ ...meet(laid, next), radius: laid.radius }, laid) && insideArea(next, this.doc.defaultView)) {
      // It only grew: the surface goes first.
      this.lay(node, surface, next);
      return true;
    }
    surface.settling = true;
    afterFrame(() => {
      surface.settling = false;
      if (this.surfaces.get(node) !== surface || surface.stage !== "on") return;
      const now = boxOf(node);
      if (sameBox(surface.laid, now) || !insideArea(now, this.doc.defaultView)) return;
      this.lay(node, surface, now);
      this.request();
      this.cover();
    });
    return false;
  }

  /** Cut the content, which stands at `box`, to where its surface is. */
  private cut(node: HTMLElement, surface: Surface, box: Box): void {
    const { stands } = surface;
    let path = "";
    if (stands !== null) {
      const shown = meet(stands, box);
      const sides = [shown.y - box.y, box.x + box.width - shown.x - shown.width, box.y + box.height - shown.y - shown.height, shown.x - box.x];
      // Both are read off the page to a part of a pixel.
      if (sides.some((side) => side >= 0.5)) path = `inset(${sides.map((side) => `${Math.max(0, Math.round(side * 100) / 100)}px`).join(" ")})`;
    }
    if (this.cuts.get(node) === path || (path === "" && !this.cuts.has(node))) return;
    if (path === "") this.cuts.delete(node);
    else this.cuts.set(node, path);
    node.style.clipPath = path;
  }

  /** Nothing of the content is cut or covered any more. */
  private uncut(node: HTMLElement): void {
    uncoverContent(node);
    if (!this.cuts.delete(node)) return;
    node.style.clipPath = "";
  }

  /** The content of every surface, where a later one lies over it (МО76б). */
  private cover(): void {
    const drawn: [HTMLElement, Surface, Standing][] = [];
    for (const [node, surface] of this.surfaces) {
      const { id, stage, laid: box, motion, began, easing } = surface;
      if (box !== null && (stage === "on" || stage === "leaving")) drawn.push([node, surface, { id, box, motion, began, easing }]);
    }
    for (const [node, surface, standing] of drawn) {
      const above = drawn.map(([, , other]) => other).filter(({ id }) => id > surface.id);
      coverContent(node, standing, above.sort((a, b) => a.id - b.id));
    }
  }

  /** The page takes `surface` over from the backend, or gives it back: it
   *  covers it first, opaque and with no shadow, and the backend hears after
   *  the frame that shows the cover. */
  private turn(node: HTMLElement, surface: Surface): void {
    if (surface.turning) return;
    surface.turning = true;
    surface.stage = "solid";
    // An entrance that plays goes on in the page alone.
    surface.motion = null;
    surface.began = null;
    this.uncut(node);
    node.setAttribute(GLASS_ATTRIBUTE, "solid");
    if (this.turned !== null) {
      this.turned.push([node, surface]);
      return;
    }
    // A menu and its submenu turn as one.
    const turned: [HTMLElement, Surface][] = [[node, surface]];
    this.turned = turned;
    queueMicrotask(() => {
      this.turned = null;
    });
    afterFrame(() => {
      const wanted = this.wanted();
      for (const [each, one] of turned) {
        one.turning = false;
        if (this.surfaces.get(each) !== one || one.stage !== "solid") continue;
        const box = wanted ? boxOf(each) : null;
        one.laid = box !== null && insideArea(box, this.doc.defaultView) ? box : null;
      }
      this.request();
    });
  }

  /** A surface closed; whether the backend must hear now. */
  private leave(node: HTMLElement, surface: Surface): boolean {
    this.sizes?.unobserve(node);
    const leaving = animationOf(node);
    if (surface.stage === "on" && surface.laid !== null && leaving !== null && moves(leaving)) {
      leaving.pause();
      stay(node);
      surface.stage = "leaving";
      surface.held = leaving;
      surface.ready = true;
      this.startSoon();
      return false;
    }
    this.surfaces.delete(node);
    if (surface.stage === "waiting") {
      // Nobody has seen it: it goes without showing.
      node.setAttribute(GLASS_ATTRIBUTE, "held");
      leaving?.finish();
    } else if (surface.stage === "on" && leaving !== null && !moves(leaving)) {
      // It goes in the frame its surface goes in, not one later.
      leaving.finish();
    }
    return surface.laid !== null;
  }

  /** `surface`, which nobody has seen, painted by the page from its first
   *  frame. */
  private makeSolid(node: HTMLElement, surface: Surface): void {
    node.removeAttribute(GLASS_ATTRIBUTE);
    this.uncut(node);
    surface.held?.play();
    surface.held = null;
    surface.ready = false;
    surface.stage = "solid";
    if (this.first?.node === node) {
      const { shown } = this.first;
      this.first = null;
      requestAnimationFrame(shown);
    }
  }

  private drop(node: HTMLElement, surface: Surface): void {
    this.sizes?.unobserve(node);
    this.uncut(node);
    surface.held?.play();
    letGo(node);
    node.removeAttribute(GLASS_ATTRIBUTE);
  }

  /** The backend drew nothing new: the menu is solid for the rest of its
   *  opening, and no surface is asked for in it again. What stood before
   *  stands until the page has covered it. */
  private refuse(): void {
    this.refused = true;
    for (const [node, surface] of this.surfaces) {
      const stands = surface.stands !== null;
      if (surface.stage === "on" || (surface.stage === "solid" && stands)) this.turn(node, surface);
      else if (surface.stage === "leaving") {
        if (surface.held === null) continue;
        // Its leaving cannot be shared: it goes at once.
        surface.held.finish();
        surface.held = null;
        surface.ready = false;
        surface.laid = null;
        this.due = true;
      } else {
        if (surface.stage !== "solid") this.makeSolid(node, surface);
        else if (!surface.turning) node.removeAttribute(GLASS_ATTRIBUTE);
        surface.laid = null;
        if (stands) this.due = true;
      }
    }
  }

  /** Start what is ready in the next frame. */
  private startSoon(): void {
    if (this.starting || ![...this.surfaces.values()].some((surface) => surface.ready)) return;
    this.starting = true;
    requestAnimationFrame((frame) => {
      this.starting = false;
      this.start(frame);
    });
  }

  /** Start in this frame every surface the backend has unseen, and
   *  tell the backend when. With a request on its way the word would wait
   *  for its answer, so they wait for it instead. */
  private start(frame: number): void {
    if (this.asking || this.menu === null) return;
    const now = Number(this.doc.timeline?.currentTime ?? frame);
    let started = false;
    for (const [node, surface] of this.surfaces) {
      if (!surface.ready) continue;
      const { held } = surface;
      try {
        surface.motion = held !== null && moves(held) ? motionOf(node, held, now) : null;
      } catch (error) {
        this.deps.log("Menu panel: the motion of a menu's surface could not be read", error);
        this.refuse();
        if (this.due) this.request();
        return;
      }
      if (surface.motion === null) held?.finish();
      else if (held !== null) {
        surface.easing = easingOf(held);
        held.startTime = now;
      }
      surface.began = surface.motion === null ? null : now;
      surface.held = null;
      surface.ready = false;
      started = true;
      if (surface.stage === "waiting") {
        surface.stage = "on";
        node.setAttribute(GLASS_ATTRIBUTE, "on");
      }
      if (this.first?.node === node) {
        const { shown } = this.first;
        this.first = null;
        shown(frame);
      }
    }
    if (!started) return;
    this.request();
    this.cover();
  }

  private request(): void {
    const menu = this.menu;
    if (menu === null) return;
    if (this.asking) {
      this.due = true;
      return;
    }
    const asked: [HTMLElement, Surface, Box][] = [];
    const shapes: MenuPanelGlassShape[] = [];
    // The backend lays a surface above those before it.
    const inOrder = [...this.surfaces].sort(([, a], [, b]) => a.id - b.id);
    try {
      for (const [node, surface] of inOrder) {
        const { id, stage, laid, motion } = surface;
        if (laid === null) continue;
        // With the glass going the styles name no colours of it: a surface
        // still to be taken over, or leaving, keeps the ones it has.
        if (surface.paint === null || this.wanted()) surface.paint = paintOf(node);
        shapes.push({ id, ...laid, paint: surface.paint, seen: stage !== "waiting", motion });
        asked.push([node, surface, laid]);
      }
    } catch (error) {
      this.deps.log("Menu panel: the colours of a menu's surface could not be read", error);
      if (this.refused) return;
      this.due = false;
      this.refuse();
      if (this.due) this.request();
      return;
    }
    for (const [, surface, box] of asked) {
      if (surface.stands !== null) surface.stands = meet(box, surface.stands);
    }
    const dark = pageIsDark(this.doc);
    this.dark = this.wanted() ? dark : null;
    this.asking = true;
    this.due = false;
    const answered = (placed: boolean) => {
      this.asking = false;
      // An answer about a menu that has closed since changes nothing here.
      if (this.menu === menu) {
        if (placed) this.placed(asked);
        else if (asked.some(([, surface]) => surface.stage !== "leaving")) this.refuse();
        this.uncovered();
      }
      if (this.due) this.request();
      else this.startSoon();
    };
    this.deps
      .ask({ source: menu.source, menu: menu.menu, dark, shapes })
      .then(answered, (error: unknown) => {
        this.deps.log(`Menu panel: the glass of menu ${menu.menu} of ${menu.source} did not reach the backend`, error);
        answered(false);
      });
  }

  /** The backend drew the surfaces where `asked` says, and no other. */
  private placed(asked: [HTMLElement, Surface, Box][]): void {
    const drawn = new Set(asked.map(([, surface]) => surface));
    for (const surface of this.surfaces.values()) {
      if (!drawn.has(surface)) surface.stands = null;
    }
    for (const [node, surface, box] of asked) {
      if (this.surfaces.get(node) !== surface) continue;
      surface.stands = box;
      if (surface.stage === "waiting") surface.ready = sameBox(surface.laid, box);
      else if (surface.stage === "solid" && !surface.turning && surface.laid !== null && this.wanted()) {
        surface.stage = "on";
        node.setAttribute(GLASS_ATTRIBUTE, "on");
      }
      if (surface.stage === "on" || surface.stage === "leaving") this.cut(node, surface, boxOf(node));
    }
    this.look();
  }

  /** The surfaces the backend has taken away are the page's whole. */
  private uncovered(): void {
    if (this.due) return;
    for (const [node, surface] of this.surfaces) {
      if (surface.stage === "solid" && surface.laid === null && !surface.turning) node.removeAttribute(GLASS_ATTRIBUTE);
    }
  }
}
