// The glass of a menu in the menu window (SPEC_MENU_WINDOW.md, МО75 to
// МО79; SPEC_GLASS_MENUS.md, ГМ5). The window is clear, so a backdrop the
// page draws finds nothing under a menu: the system's material blurs there,
// laid by the backend under each surface of the menu, and the page lays its
// tint over it (glassMenu.css).
//
// A surface and the material under it are one thing with one motion. The
// tint stands on the surface from its first frame to its last, and the
// backend moves the material by the surface's own animation: the page reads
// its time, curve, first and last frame and the point it scales from, and
// names the moment it starts.
//
// - A surface comes in. Radix first lays it off the page, two of its heights
//   above the top, and starts its entrance once it has placed it. In that
//   same task, before any frame, the entrance is held at its first frame,
//   which shows nothing, and the page asks for the material where the surface
//   will stand. The backend lays it unseen and answers; in the next frame the
//   page starts the entrance and tells the backend when it started.
// - A surface that closes is held at the first frame of its leaving, which
//   is how it stands, and started in the next frame in the same way. The
//   material ends unseen and is asked away once the surface is gone. It
//   leaves from where it stood: Radix would move a closing submenu after its
//   row, which shrinks away with the menu, a motion the material cannot
//   share.
// - A surface that changes its size or place: the material never reaches out
//   of it, so no blur shows where no menu is. It shrinks before the surface
//   does, which keeps its old height until the answer, and grows after the
//   frame that drew the surface larger.
//
// The page asks one request at a time, so the backend hears them in order;
// what changed meanwhile goes in the next, and nothing starts to move while
// one is on its way. A refusal, and a motion that cannot be read, let the
// menu in solid for the rest of its opening, the reason in the app's log. An
// answer that never comes leaves the first frame unreported, and the
// backend's deadline for it opens the menu on the page (МО40).

import type { MenuPanelGlass, MenuPanelGlassMotion, MenuPanelGlassPose, MenuPanelGlassShape } from "@/types";

/** The surfaces the glass is for: every menu surface (global.css). */
const SURFACE = "[data-floating-menu]";
/** On a surface that has the glass: `on`, or `held` while it must not be
 *  seen and has no entrance to hold it (glassMenu.css). */
export const GLASS_ATTRIBUTE = "data-menu-glass";
/** On the wrapper of a surface that leaves: it stays at the place the value
 *  names (glassMenu.css). */
export const LEAVING_ATTRIBUTE = "data-menu-leaving";
const LEAVING_PLACE = "--menu-leaving-place";
/** An animation shorter than a step of the page's clock moves nothing: the
 *  level Off and what a key opened (`0.01ms`, global.css). */
const CLOCK_STEP_MS = 1;

/** Where a surface stands in the page, its own motion left out. */
export type Box = Omit<MenuPanelGlassShape, "id" | "seen" | "motion">;

/** Where a surface is. */
type Stage =
  /** Radix has not placed it yet. */
  | "unplaced"
  /** Held unseen, the material asked for under it. */
  | "waiting"
  /** Seen, its tint over the material; its entrance may still play. */
  | "on"
  /** Without the glass. */
  | "solid"
  /** Closed: its leaving held, or playing. */
  | "leaving";

interface Surface {
  /** The page's number of it: the backend finds its material by it. */
  readonly id: number;
  stage: Stage;
  /** Where the backend is asked to lay the material; none asked for. */
  laid: Box | null;
  /** The entrance or the leaving held at its first frame. */
  held: Animation | null;
  /** What is held may start: the material lies under the surface. */
  ready: boolean;
  /** The motion the backend was told of. */
  motion: MenuPanelGlassMotion | null;
  /** The material is asked to shrink inside it: a surface that got lower
   *  keeps its old height until then, and it is read again at the answer. */
  shrinks: boolean;
  /** It grew: the material follows after the frame that shows it. */
  grows: boolean;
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

/** The part of the page both `a` and `b` cover, with the corners of `b`. */
function meet(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  if (width < 1 || height < 1) return null;
  return { x, y, width, height, radius: Math.min(b.radius, width / 2, height / 2) };
}

/** Whether `box` stands wholly inside the page's area, the panel's frame:
 *  where the backend lays the material (МО75). */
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
 *  the page's timeline: what the backend moves the material by. */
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

export class NativeGlass {
  private readonly doc: Document;
  private readonly deps: NativeGlassDeps;
  private menu: { source: string; menu: number } | null = null;
  private readonly surfaces = new Map<HTMLElement, Surface>();
  private lastId = 0;
  /** Who waits for the menu's first frame, until it comes. */
  private first: { node: HTMLElement; shown: (frame: number) => void } | null = null;
  /** A request is on its way; another is due after its answer. */
  private asking = false;
  private due = false;
  /** A frame is asked for, for what is ready to start in it. */
  private starting = false;
  /** The material was refused for this opening: the menu stays solid. */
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
   *  material away before it showed the panel (МО77), so nothing of the last
   *  menu is held. `shown` hears the frame the surface starts in. */
  open(source: string, menu: number, node: HTMLElement, shown: (frame: number) => void): void {
    for (const [last, surface] of this.surfaces) {
      this.drop(last, surface);
      // What is still leaving of the last menu stood in the panel's last
      // place, with its own material: it goes at once.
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
   *  material lies under changed. */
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
    // A surface gone from the page: its material goes too.
    for (const [node, surface] of this.surfaces) {
      if (node.isConnected) continue;
      this.surfaces.delete(node);
      this.sizes?.unobserve(node);
      if (surface.laid !== null) changed = true;
    }
    if (wanted && this.dark !== null && this.dark !== pageIsDark(this.doc)) changed = true;
    if (changed) this.request();
  }

  private enter(node: HTMLElement, wanted: boolean): boolean {
    this.lastId += 1;
    const surface: Surface = { id: this.lastId, stage: "unplaced", laid: null, held: null, ready: false, motion: null, shrinks: false, grows: false };
    this.surfaces.set(node, surface);
    letGo(node);
    this.sizes?.observe(node);
    return this.follow(node, surface, wanted);
  }

  /** An open surface as it stands now; whether the backend must hear. */
  private follow(node: HTMLElement, surface: Surface, wanted: boolean): boolean {
    if (!wanted) {
      const was = surface.laid !== null;
      if (surface.stage !== "solid") this.makeSolid(node, surface);
      surface.laid = null;
      return was;
    }
    if (surface.shrinks || surface.grows) return false;
    const box = boxOf(node);
    if (surface.stage === "unplaced") {
      if (!insideArea(box, this.doc.defaultView)) return false;
      this.hold(node, surface, animationOf(node));
      surface.stage = "waiting";
    } else if (sameBox(surface.laid, box)) return false;
    else if (surface.stage === "on" && surface.laid !== null) return this.reshape(node, surface, surface.laid, box);
    this.lay(node, surface, box);
    surface.ready = false;
    return true;
  }

  /** The material is asked for at `box`; one in motion scales from where
   *  the surface of this box does. */
  private lay(node: HTMLElement, surface: Surface, box: Box | null): void {
    surface.laid = box;
    if (surface.motion !== null) surface.motion = { ...surface.motion, origin: originOf(node) };
  }

  /** Hold `surface` unseen with its tint on: at the first frame of its
   *  entrance, or, with none, out of sight. */
  private hold(node: HTMLElement, surface: Surface, entrance: Animation | null): void {
    entrance?.pause();
    surface.held = entrance;
    node.setAttribute(GLASS_ATTRIBUTE, entrance === null ? "held" : "on");
  }

  /** A seen surface changed from `laid` to `box`: the material never
   *  reaches out of it (МО77). Whether the backend must hear now. */
  private reshape(node: HTMLElement, surface: Surface, laid: Box, box: Box): boolean {
    const onlyLower = sameBox({ ...laid, height: box.height, radius: box.radius }, box) && box.height < laid.height;
    // A menu above its button stands on its bottom edge, which Radix moves
    // the lower surface back to.
    const next = onlyLower && node.getAttribute("data-side") === "top" ? { ...box, y: laid.y + laid.height - box.height } : box;
    const both = meet(laid, next);
    if (both !== null && sameBox(both, laid)) {
      // It only grew: the frame that shows it goes first.
      surface.grows = true;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        surface.grows = false;
        if (this.surfaces.get(node) !== surface || surface.stage !== "on") return;
        const now = boxOf(node);
        if (surface.laid !== null && sameBox(meet(surface.laid, now), surface.laid) && insideArea(now, this.doc.defaultView)) {
          if (sameBox(surface.laid, now)) return;
          this.lay(node, surface, now);
          this.request();
        } else this.look();
      }));
      return false;
    }
    surface.shrinks = true;
    if (onlyLower) node.style.minHeight = `${laid.height}px`;
    this.lay(node, surface, both);
    return true;
  }

  private releaseHeight(node: HTMLElement, surface: Surface): void {
    if (!surface.shrinks) return;
    surface.shrinks = false;
    node.style.minHeight = "";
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
      // It goes in the frame the material goes in, not one later.
      leaving.finish();
    }
    return surface.laid !== null;
  }

  /** `surface` without the glass, from its first frame if none was seen. */
  private makeSolid(node: HTMLElement, surface: Surface): void {
    node.removeAttribute(GLASS_ATTRIBUTE);
    this.releaseHeight(node, surface);
    const unseen = surface.stage === "unplaced" || surface.stage === "waiting";
    surface.held?.play();
    surface.held = null;
    surface.ready = false;
    surface.motion = null;
    if (surface.stage !== "leaving") surface.stage = "solid";
    if (unseen && this.first?.node === node) {
      const { shown } = this.first;
      this.first = null;
      requestAnimationFrame(shown);
    }
  }

  private drop(node: HTMLElement, surface: Surface): void {
    this.sizes?.unobserve(node);
    this.releaseHeight(node, surface);
    surface.held?.play();
    letGo(node);
    node.removeAttribute(GLASS_ATTRIBUTE);
  }

  /** The backend laid no material: the menu is solid for the rest of its
   *  opening, and nothing is asked for it again. */
  private refuse(): void {
    this.refused = true;
    for (const [node, surface] of this.surfaces) {
      this.makeSolid(node, surface);
      surface.laid = null;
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

  /** Start in this frame every surface whose material lies under it, and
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
        this.request();
        return;
      }
      if (surface.motion === null) held?.finish();
      else if (held !== null) held.startTime = now;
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
    if (started) this.request();
  }

  private request(): void {
    const menu = this.menu;
    if (menu === null) return;
    if (this.asking) {
      this.due = true;
      return;
    }
    const asked: [HTMLElement, Surface, Box][] = [];
    for (const [node, surface] of this.surfaces) {
      if (surface.laid !== null) asked.push([node, surface, surface.laid]);
    }
    const dark = pageIsDark(this.doc);
    this.dark = this.wanted() ? dark : null;
    this.asking = true;
    this.due = false;
    const shapes = asked.map(([, { id, stage, motion }, box]) => ({ id, ...box, seen: stage !== "waiting", motion }));
    const answered = (placed: boolean) => {
      this.asking = false;
      // An answer about a menu that has closed since changes nothing here.
      if (this.menu === menu) {
        if (placed) this.placed(asked);
        else if (asked.some(([, surface]) => surface.stage !== "leaving")) this.refuse();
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

  /** The material lies where `asked` says. */
  private placed(asked: [HTMLElement, Surface, Box][]): void {
    let released = false;
    for (const [node, surface, box] of asked) {
      if (this.surfaces.get(node) !== surface || !sameBox(surface.laid, box)) continue;
      if (surface.stage === "waiting") surface.ready = true;
      else if (surface.stage === "solid") {
        surface.stage = "on";
        node.setAttribute(GLASS_ATTRIBUTE, "on");
      } else if (surface.shrinks) {
        this.releaseHeight(node, surface);
        released = true;
      }
    }
    if (released) this.look();
  }
}
