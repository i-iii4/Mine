// The glass of a menu in the menu window (SPEC_MENU_WINDOW.md, МО75 to
// МО79; SPEC_GLASS_MENUS.md, ГМ5). The window is clear, so a backdrop the
// page draws finds nothing under a menu: the system's material blurs there,
// laid by the backend under each surface of the menu, and the page lays its
// tint over it (glassMenu.css).
//
// One rule holds every frame: the material lies only under a surface that
// is solid, or under one whose tint the page shows after the backend said
// the material is in place. So no frame shows the blur where no menu is, or
// a menu that lets the clear window show through sharp.
//
// - A surface comes in solid. Once it stands inside the page's area and its
//   own entrance has played, it is measured and the page asks for the
//   material under it with the others; at the answer it turns to its tint
//   (`data-menu-glass="on"`). Radix first lays a new surface off the page,
//   two of its heights above the top, and starts its entrance only once it
//   has placed it: what is outside the area is not placed yet.
// - A surface that changes its size or place turns solid at once, is
//   measured again and turns back at the next answer.
// - A surface that closes holds its first frame of leaving, solid
//   (`data-menu-glass="leaving"`), while the page asks the material away
//   from under it; at the answer it leaves as a menu leaves.
//
// The page asks one request at a time, so the backend hears them in order;
// what changed meanwhile goes in the next. A refusal leaves the menu solid
// for the rest of its opening, the reason in the app's log.

import type { MenuPanelGlass, MenuPanelGlassShape } from "@/types";

/** The surfaces the glass is for: every menu surface (global.css). */
const SURFACE = "[data-floating-menu]";
export const GLASS_ATTRIBUTE = "data-menu-glass";

/** Where a surface stands. */
type Stage =
  /** Its entrance plays: solid, the material not asked for. */
  | "entering"
  /** Solid, measured; the material is asked for under it. */
  | "asked"
  /** Its tint over the material. */
  | "on"
  /** Closed: solid, its leaving held until the material under it goes. */
  | "leaving";

interface Surface {
  stage: Stage;
  /** Entering: placed in the area, its entrance awaited. */
  placed: boolean;
  /** Where it stood when last asked for, in the page. */
  shape: MenuPanelGlassShape | null;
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

/** The surface's border box in the page and its corners. */
export function shapeOf(node: HTMLElement): MenuPanelGlassShape {
  const box = node.getBoundingClientRect();
  const corner = Number.parseFloat(node.ownerDocument.defaultView?.getComputedStyle(node).borderTopLeftRadius ?? "") || 0;
  return {
    x: box.left,
    y: box.top,
    width: box.width,
    height: box.height,
    radius: Math.max(0, Math.min(corner, box.width / 2, box.height / 2)),
  };
}

function sameShape(a: MenuPanelGlassShape | null, b: MenuPanelGlassShape): boolean {
  return a !== null
    && Math.abs(a.x - b.x) < 0.5
    && Math.abs(a.y - b.y) < 0.5
    && Math.abs(a.width - b.width) < 0.5
    && Math.abs(a.height - b.height) < 0.5
    && Math.abs(a.radius - b.radius) < 0.5;
}

/** Whether `shape` stands wholly inside the page's area, the panel's frame:
 *  where the backend lays the material (МО75). */
export function insideArea(shape: MenuPanelGlassShape, view: Window | null): boolean {
  if (view === null) return false;
  return shape.width >= 1
    && shape.height >= 1
    && shape.x >= -0.5
    && shape.y >= -0.5
    && shape.x + shape.width <= view.innerWidth + 0.5
    && shape.y + shape.height <= view.innerHeight + 0.5;
}

/** The surface's own entrance, played: at once when it has none. Asked
 *  once the surface is placed, when its entrance has begun. */
function entrancePlayed(node: HTMLElement): Promise<void> {
  const animations = typeof node.getAnimations === "function" ? node.getAnimations() : [];
  return Promise.all(animations.map((animation) => animation.finished)).then(() => undefined);
}

export class NativeGlass {
  private readonly doc: Document;
  private readonly deps: NativeGlassDeps;
  private menu: { source: string; menu: number } | null = null;
  private readonly surfaces = new Map<HTMLElement, Surface>();
  /** A request is on its way; another is due after its answer. */
  private asking = false;
  private due = false;
  /** The material was refused for this opening: the menu stays solid. */
  private refused = false;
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

  /** The appearance last asked for; a change asks again. */
  private dark: boolean | null = null;

  /** A menu opens: the backend took every material away before it showed
   *  the panel (МО78), so nothing of the last menu is held. */
  open(source: string, menu: number): void {
    for (const node of this.surfaces.keys()) this.release(node);
    this.surfaces.clear();
    this.menu = { source, menu };
    this.refused = false;
    this.due = false;
    this.dark = null;
    this.look();
  }

  dispose(): void {
    this.mutations.disconnect();
    this.sizes?.disconnect();
    for (const list of this.media) list.removeEventListener("change", this.onMedia);
    for (const node of this.surfaces.keys()) this.release(node);
    this.surfaces.clear();
  }

  /** Read every surface against where it stands, and ask if anything the
   *  material lies under changed. */
  private look(): void {
    if (this.menu === null) return;
    const wanted = glassWanted(this.doc) && !this.refused;
    let changed = false;
    for (const node of this.doc.querySelectorAll<HTMLElement>(SURFACE)) {
      const surface = this.surfaces.get(node);
      const open = node.getAttribute("data-state") === "open";
      if (surface === undefined || surface.stage === "leaving") {
        if (open) this.enter(node);
        continue;
      }
      if (!open) {
        changed = this.leave(node, surface) || changed;
        continue;
      }
      if (surface.stage === "entering") {
        if (!surface.placed) this.place(node, surface);
        continue;
      }
      if (!wanted) {
        if (surface.stage === "on") node.removeAttribute(GLASS_ATTRIBUTE);
        if (surface.shape !== null) changed = true;
        surface.stage = "asked";
        surface.shape = null;
        continue;
      }
      const shape = shapeOf(node);
      if (!insideArea(shape, this.doc.defaultView)) {
        // Laid off the page again: solid, and waits to be placed.
        node.removeAttribute(GLASS_ATTRIBUTE);
        if (surface.shape !== null) changed = true;
        surface.stage = "entering";
        surface.placed = false;
        surface.shape = null;
        continue;
      }
      if (!sameShape(surface.shape, shape)) {
        // It moved or changed its size: solid at once, asked for again.
        node.removeAttribute(GLASS_ATTRIBUTE);
        surface.stage = "asked";
        surface.shape = null;
        changed = true;
      } else if (surface.stage === "asked" && surface.shape === null) {
        changed = true;
      }
    }
    // A surface gone from the page without closing: its material goes too.
    for (const [node, surface] of this.surfaces) {
      if (node.isConnected) continue;
      this.surfaces.delete(node);
      this.sizes?.unobserve(node);
      if (surface.shape !== null || surface.stage === "leaving") changed = true;
    }
    const dark = pageIsDark(this.doc);
    if (wanted && this.dark !== null && this.dark !== dark) changed = true;
    if (changed) this.request();
  }

  private enter(node: HTMLElement): void {
    node.removeAttribute(GLASS_ATTRIBUTE);
    const surface: Surface = { stage: "entering", placed: false, shape: null };
    this.surfaces.set(node, surface);
    this.sizes?.observe(node);
    this.place(node, surface);
  }

  /** Once the surface stands in the page's area, wait for its entrance;
   *  then it is measured and asked for. Radix moves a surface it placed,
   *  so the observers bring the surface here again until it is. */
  private place(node: HTMLElement, surface: Surface): void {
    if (!insideArea(shapeOf(node), this.doc.defaultView)) return;
    surface.placed = true;
    const settle = () => {
      if (this.surfaces.get(node) !== surface || surface.stage !== "entering" || !surface.placed) return;
      surface.stage = "asked";
      this.look();
    };
    entrancePlayed(node).then(settle, settle);
  }

  /** A surface closed: whether its material must be asked away first. */
  private leave(node: HTMLElement, surface: Surface): boolean {
    this.sizes?.unobserve(node);
    if (surface.shape === null && surface.stage !== "on") {
      // Nothing was asked under it: it leaves at once.
      this.surfaces.delete(node);
      node.removeAttribute(GLASS_ATTRIBUTE);
      return false;
    }
    node.setAttribute(GLASS_ATTRIBUTE, "leaving");
    surface.stage = "leaving";
    surface.shape = null;
    return true;
  }

  private release(node: HTMLElement): void {
    this.sizes?.unobserve(node);
    node.removeAttribute(GLASS_ATTRIBUTE);
  }

  private request(): void {
    const menu = this.menu;
    if (menu === null) return;
    if (this.asking) {
      this.due = true;
      return;
    }
    const wanted = glassWanted(this.doc) && !this.refused;
    const asked: [HTMLElement, MenuPanelGlassShape][] = [];
    const leaving: HTMLElement[] = [];
    for (const [node, surface] of this.surfaces) {
      if (surface.stage === "leaving") leaving.push(node);
      else if (wanted && (surface.stage === "asked" || surface.stage === "on")) {
        const shape = surface.shape ?? shapeOf(node);
        surface.shape = shape;
        asked.push([node, shape]);
      }
    }
    const dark = pageIsDark(this.doc);
    this.dark = wanted ? dark : null;
    this.asking = true;
    this.due = false;
    const answered = (placed: boolean) => {
      this.asking = false;
      // Whatever the answer, no material is left under what leaves: laid or
      // not, the backend took away what this request left out.
      for (const node of leaving) {
        if (this.surfaces.get(node)?.stage !== "leaving") continue;
        this.surfaces.delete(node);
        node.removeAttribute(GLASS_ATTRIBUTE);
      }
      // An answer about a menu that has closed since changes nothing more.
      const current = this.menu === menu;
      if (current && !placed && asked.length > 0) {
        this.refused = true;
        for (const [node] of asked) {
          const surface = this.surfaces.get(node);
          if (surface === undefined || surface.stage === "leaving") continue;
          node.removeAttribute(GLASS_ATTRIBUTE);
          surface.stage = "asked";
          surface.shape = null;
        }
      }
      if (current && placed && !this.due) {
        for (const [node, shape] of asked) {
          const surface = this.surfaces.get(node);
          if (surface?.stage !== "asked" || !sameShape(surface.shape, shape)) continue;
          surface.stage = "on";
          node.setAttribute(GLASS_ATTRIBUTE, "on");
        }
      }
      if (this.due) this.request();
    };
    this.deps
      .ask({ source: menu.source, menu: menu.menu, dark, shapes: asked.map(([, shape]) => shape) })
      .then(answered, (error: unknown) => {
        this.deps.log(`Menu panel: the glass of menu ${menu.menu} of ${menu.source} did not reach the backend`, error);
        answered(false);
      });
  }
}
