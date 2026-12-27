// The caption of what is dragged as it comes, changes and goes
// (SPEC_DRAG_ACTIONS.md, ДП8 to ДП10). One plate holds the words of every
// action; the action's own are seen. It comes and goes by its opacity alone,
// as a tooltip does. Another action's words come through the old ones: all of
// them go at once and alike, so whatever turns on the way, their opacities
// always make one whole caption. The plate goes to their width meanwhile and
// never cuts a word that is seen: growing it goes first, shrinking last.

import type { CaptionPlace, DragAction } from "@/types";
import { cubicBezierCurve } from "./cubicBezier";
import { MOTION_ENTER_MS, MOTION_EXIT_MS, MOTION_SURFACE_EASE } from "./motion";

/** The curve of the small popups, a tooltip's too: from a soft start. */
const ease = cubicBezierCurve(MOTION_SURFACE_EASE);
/** The share of the time after which the ease has gone `share` of its way. */
function easeReaches(share: number): number {
  let [low, high] = [0, 1];
  for (let step = 0; step < 20; step += 1) {
    const middle = (low + high) / 2;
    if (ease(middle) < share) low = middle;
    else high = middle;
  }
  return high;
}

/** Words this faint are not made out. */
const UNSEEN = 0.01;
/** How long the words that go are still seen. */
const WORDS_SEEN_MS = easeReaches(1 - UNSEEN) * MOTION_EXIT_MS;

/** Plays `node` to where its style has it, from `from`, after `delay`. It
 *  begins now, not with the frame that finds it ready: a turn halts nothing. */
function playFrom(node: HTMLElement, from: Keyframe, to: Keyframe, duration: number, delay: number): Animation | null {
  // No Web Animations, as in the unit tests' DOM: it is there at once.
  if (typeof node.animate !== "function") return null;
  const animation = node.animate([from, to], { duration, delay, easing: MOTION_SURFACE_EASE, fill: "backwards" });
  animation.startTime = document.timeline.currentTime;
  return animation;
}

const samePlace = (one: CaptionPlace, other: CaptionPlace) => one.row === other.row && one.beside === other.beside;

/** The plate's own room round its words: its padding and its line. */
function plateRoom(plate: HTMLElement): { left: number; right: number } {
  const style = getComputedStyle(plate);
  const side = (padding: string, line: string) => (parseFloat(padding) || 0) + (parseFloat(line) || 0);
  return { left: side(style.paddingLeft, style.borderLeftWidth), right: side(style.paddingRight, style.borderRightWidth) };
}

/** The widest the caption gets, and its height, whatever it says now. */
export function captionSize(plate: HTMLElement): { width: number; height: number } {
  const { left, right } = plateRoom(plate);
  const words = Array.from(plate.querySelectorAll<HTMLElement>("[data-drag-caption-words]"), (node) => node.getBoundingClientRect().width);
  return { width: Math.ceil(Math.max(0, ...words) + left + right), height: plate.offsetHeight };
}

export class DragCaptionPlate {
  private wanted: { action: DragAction | null; place: CaptionPlace };
  private named: DragAction | null = null;
  private shown = false;
  /** The change of its words and its width that runs. */
  private change: Animation[] = [];

  /** `onPlace` hears where it stands as it comes to another place. */
  constructor(
    private readonly spot: HTMLElement,
    private readonly plate: HTMLElement,
    private place: CaptionPlace,
    private readonly onPlace: (place: CaptionPlace) => void,
  ) {
    this.wanted = { action: null, place };
    this.stand(place);
    plate.addEventListener("transitionend", this.faded);
  }

  /** What it says and where it stands from now on; `null` says nothing. */
  show(action: DragAction | null, place: CaptionPlace): void {
    this.wanted = { action, place };
    this.follow();
  }

  dispose(): void {
    this.plate.removeEventListener("transitionend", this.faded);
    for (const one of this.change) one.cancel();
  }

  private follow(): void {
    const { action, place } = this.wanted;
    const moves = !samePlace(place, this.place);
    if (this.shown && (action === null || moves)) {
      this.shown = false;
      this.plate.removeAttribute("data-shown");
    }
    if (action === null) return;
    if (!this.shown && !this.seen()) {
      // Nobody sees it: it comes where it stands, saying what it says.
      this.stand(place);
      this.name(action, false);
    } else if (moves) {
      // It goes where it stood first, and comes at the new place (`faded`).
      return;
    } else {
      this.name(action, true);
    }
    this.shown = true;
    this.plate.setAttribute("data-shown", "");
  }

  private readonly faded = (event: TransitionEvent): void => {
    if (event.target === this.plate && event.propertyName === "opacity" && !this.shown) this.follow();
  };

  /** Whether anything of it is on the screen still: it is going. */
  private seen(): boolean {
    if (typeof this.plate.getAnimations !== "function") return false;
    return this.plate.getAnimations().some((one) => "transitionProperty" in one && one.transitionProperty === "opacity");
  }

  private stand(place: CaptionPlace): void {
    this.spot.dataset.dragCaptionPlace = place.row;
    this.spot.toggleAttribute("data-beside", place.beside);
    if (samePlace(place, this.place)) return;
    this.place = place;
    this.onPlace(place);
  }

  private name(action: DragAction, seen: boolean): void {
    if (action === this.named) return;
    this.named = action;
    const { plate } = this;
    const { left, right } = plateRoom(plate);
    // What is on the screen now, before anything changes.
    const words = Array.from(plate.querySelectorAll<HTMLElement>("[data-drag-caption-words]"), (node) => ({
      node,
      next: node.dataset.dragCaptionWords === action,
      width: node.getBoundingClientRect().width + left + right,
      opacity: Number(getComputedStyle(node).opacity),
    }));
    const from = plate.getBoundingClientRect().width;
    const to = Math.ceil(words.find(({ next }) => next)?.width ?? from);
    const before = this.change;
    this.change = [];
    plate.style.width = `${to}px`;
    for (const { node, next } of words) {
      node.toggleAttribute("data-named", next);
      if (next) node.removeAttribute("aria-hidden");
      else node.setAttribute("aria-hidden", "true");
    }
    if (seen) {
      // Growing, the words change once the plate is wide enough for the new
      // ones; shrinking, it waits until the longer ones are gone.
      const wordsWait = to > from ? easeReaches(Math.max(0, 1 - right / (to - from))) * MOTION_ENTER_MS : 0;
      const cuts = words.some(({ next, width, opacity }) => !next && opacity > UNSEEN && width > to);
      const plays = words.map(({ node, next, opacity }) => (
        playFrom(node, { opacity }, { opacity: next ? 1 : 0 }, MOTION_EXIT_MS, wordsWait)
      ));
      plays.push(playFrom(plate, { width: `${from}px` }, { width: `${to}px` }, MOTION_ENTER_MS, cuts ? WORDS_SEEN_MS : 0));
      this.change = plays.filter((one) => one !== null);
    }
    for (const one of before) one.cancel();
  }
}
