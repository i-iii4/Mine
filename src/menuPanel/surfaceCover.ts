// What a menu surface hides of the surfaces under it in the menu window's
// glass look (SPEC_MENU_WINDOW.md, МО76б). The backend draws the surfaces,
// one above another, below the page; the page draws the content of them all.
// So the content of a menu would show over its submenu: the ends of its
// separators run in the menu's inset, which the submenu overlaps, a submenu
// comes in from over its menu's rows, and one that leaves lies where the
// next one comes. A mask on the lower surface takes its content away where
// a surface above it lies, by as much as that surface is there: the same
// box, opacity, time and curve as the backend draws it by.
//
// Each surface above has a number of its own, how far it has come of its
// motion (`--menu-cover-1` to `-3`, menuPanel.css): one animation of that
// number moves the box and the opacity.

import type { MenuPanelGlassMotion, MenuPanelGlassPose } from "@/types";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A surface as the backend draws it. */
export interface Standing {
  readonly id: number;
  readonly box: Rect;
  readonly motion: MenuPanelGlassMotion | null;
  /** When its motion started, by the page's timeline, and its curve in the
   *  words of the content's own animation. */
  readonly began: number | null;
  readonly easing: string;
}

/** The most surfaces above another: a menu has four at once at most. */
const ABOVE_MOST = 3;
const STANDS: MenuPanelGlassPose = { opacity: 1, scale: 1, x: 0, y: 0 };

/** The numbers of the surfaces above that `node`'s mask counts, and the
 *  animation of each. */
interface Slot {
  readonly id: number;
  readonly began: number;
  readonly animation: Animation;
}
const slots = new WeakMap<HTMLElement, (Slot | null)[]>();

/** Where `box` is shown in `pose`, scaled from `origin` of it. */
function shownIn(box: Rect, origin: { x: number; y: number }, pose: MenuPanelGlassPose): Rect {
  return {
    x: box.x + pose.x + origin.x * (1 - pose.scale),
    y: box.y + pose.y + origin.y * (1 - pose.scale),
    width: box.width * pose.scale,
    height: box.height * pose.scale,
  };
}

/** `rect` of the page as `under` counts it, itself shown in `pose`: a mask
 *  moves with the surface it is on. */
function seenFrom(under: Standing, pose: MenuPanelGlassPose, rect: Rect): Rect {
  const own = shownIn(under.box, under.motion?.origin ?? { x: 0, y: 0 }, pose);
  return {
    x: (rect.x - own.x) / pose.scale,
    y: (rect.y - own.y) / pose.scale,
    width: rect.width / pose.scale,
    height: rect.height / pose.scale,
  };
}

function touches(rect: Rect, box: Rect): boolean {
  return rect.x < box.width && rect.y < box.height && rect.x + rect.width > 0 && rect.y + rect.height > 0;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000 + 0;
}

/** A length or a share between its two ends, as the number `by` has come. */
function between(from: number, to: number, by: string, unit = ""): string {
  if (round(from) === round(to)) return `${round(to)}${unit}`;
  return `calc(${round(from)}${unit} + ${round(to - from)}${unit} * var(${by}))`;
}

/** The mask layer that takes away what `above` hides of `under`, or none
 *  where it never lies over it. */
function layerOf(under: Standing, above: Standing, by: string): string | null {
  const { motion } = above;
  const [first, last] = motion === null ? [STANDS, STANDS] : [motion.from, motion.to];
  // Two surfaces that go together are at the same point of the same curve.
  const together = motion !== null && under.motion !== null && under.motion.start === motion.start;
  const rest = under.motion?.to ?? STANDS;
  const origin = motion?.origin ?? { x: 0, y: 0 };
  const from = seenFrom(under, together ? under.motion!.from : rest, shownIn(above.box, origin, first));
  const to = seenFrom(under, rest, shownIn(above.box, origin, last));
  if (!touches(from, under.box) && !touches(to, under.box)) return null;
  const px = (name: keyof Rect) => between(from[name], to[name], by, "px");
  return `linear-gradient(rgb(0 0 0 / ${between(first.opacity, last.opacity, by)}) 0 0) ${px("x")} ${px("y")} / ${px("width")} ${px("height")} no-repeat border-box`;
}

/** Hide the content of `node`, the surface `under`, where the surfaces
 *  `above` lie over it. */
export function coverContent(node: HTMLElement, under: Standing, above: readonly Standing[]): void {
  const known = slots.get(node) ?? Array.from({ length: ABOVE_MOST }, () => null);
  const layers: string[] = [];
  const kept = new Set<number>();
  for (const surface of above) {
    const same = known.findIndex((slot) => slot?.id === surface.id);
    const at = same >= 0 ? same : known.findIndex((slot, index) => !kept.has(index) && (slot === null || !above.some(({ id }) => id === slot.id)));
    if (at < 0) continue;
    const by = `--menu-cover-${at + 1}`;
    const layer = layerOf(under, surface, by);
    if (layer === null) continue;
    layers.push(layer);
    kept.add(at);
    const { motion, began, easing } = surface;
    const slot = known[at] ?? null;
    if (motion === null || began === null) {
      slot?.animation.cancel();
      known[at] = null;
    } else if (slot === null || slot.id !== surface.id || slot.began !== began) {
      slot?.animation.cancel();
      const animation = node.animate([{ [by]: 0 }, { [by]: 1 }], { duration: motion.duration, easing, fill: "backwards" });
      animation.startTime = began;
      known[at] = { id: surface.id, began, animation };
    }
  }
  known.forEach((slot, index) => {
    if (slot === null || kept.has(index)) return;
    slot.animation.cancel();
    known[index] = null;
  });
  slots.set(node, known);
  const mask = layers.length === 0 ? "" : ["linear-gradient(#000 0 0) border-box subtract", ...layers].join(", ");
  if (written.get(node) === mask || (mask === "" && !written.has(node))) return;
  written.set(node, mask);
  node.style.mask = mask;
}

/** The mask last written on a surface: a style reads back in other words. */
const written = new WeakMap<HTMLElement, string>();

/** Nothing covers `node` any more. */
export function uncoverContent(node: HTMLElement): void {
  for (const slot of slots.get(node) ?? []) slot?.animation.cancel();
  slots.delete(node);
  if (!written.has(node)) return;
  written.delete(node);
  node.style.mask = "";
}
