// A drag to a target on this page, from its press to its drop
// (SPEC_DRAG_ACTIONS.md, ДП2, ДП11, ДП12): elements, or a picture or a text of
// the open element. At each move of the pointer it finds what is under it and
// names what a drop there would do; the caption shows that value and the drop
// does it. It hears the pointer itself, in the event of the move: the drag
// library tells its target a frame later, and a quick release would then do
// what the frame before said.

import { TAB_BAR_HEIGHT_PX } from "@/tabbar/constants";
import type { DragAction, ElementDragPlace, ScreenPoint, ScreenRect } from "@/types";
import { DRAG_HOME_RADIUS_PX, dragActionAt, type DragCargo, type DragTarget } from "./dragAction";
import { dropPlaceAt, dropTargetAt, sameDropWord, type DropWord } from "./remoteElementDrop";
import { sidebarRowKeyFromPoint } from "./sidebarDndCollision";

/** What the page began to drag. */
export interface PageDragBegin {
  cargo: DragCargo;
  /** Where the button went down. */
  press: ScreenPoint;
  /** The feed's element it was taken by: it stays in the feed, dimmed. */
  homeSlug?: string;
  /** The sidebar row its thumbnail was taken from, by its key. */
  homeRow?: string;
  /** The open collection's feed or graph takes it: a sidebar thumbnail
   *  (SPEC_FRONTEND.md, «Бросок миниатюры в открытую коллекцию»). */
  feedTakes: boolean;
}

/** What a drop on this page would do now, and on what. */
export interface PageDrop {
  target: DragTarget;
  action: DragAction | null;
}

/** What the page draws at the pointer. */
export interface PageDragShown {
  point: ScreenPoint;
  action: DragAction | null;
}

/** How what the page draws goes once it is let go: into a place of the page,
 *  or with none fading where it is (ДП22). */
export interface PageLeaving {
  into: ScreenRect | null;
}

/** Who draws what is dragged to the drag's end (SPEC_OUTSIDE_WINDOW.md, ПК2):
 *  until it is known, the page holds it as it was lifted. */
export type DragDrawer = "undecided" | "page" | "outside";

const NO_DROP: PageDrop = { target: { kind: "home" }, action: null };
const NO_WORD: DropWord = { action: null, into: null };

/** Whether the topmost thing at (`x`, `y`) is the feed's element `slug`. */
function overFeedElement(slug: string, x: number, y: number): boolean {
  if (typeof document.elementsFromPoint !== "function") return false;
  const [top] = document.elementsFromPoint(x, y);
  return top?.closest<HTMLElement>("[data-element-slug]")?.dataset.elementSlug === slug;
}

function targetOf({ press, homeSlug, homeRow, feedTakes }: PageDragBegin, { x, y }: ScreenPoint): DragTarget {
  if (homeSlug !== undefined && overFeedElement(homeSlug, x, y)) return { kind: "home" };
  const target = dropTargetAt(x, y, { feed: feedTakes });
  // Under a glass top row the field stands over the list's rows.
  if (target.kind === "new_collection") return target;
  if (homeRow !== undefined && sidebarRowKeyFromPoint({ x, y }) === homeRow) return { kind: "home" };
  // A target takes it at once; a new window waits for the pull off the press.
  if (target.kind === "nowhere" && Math.hypot(x - press.x, y - press.y) <= DRAG_HOME_RADIUS_PX) return { kind: "home" };
  return target;
}

export class PageDrag {
  private begun: PageDragBegin | null = null;
  private point: ScreenPoint = { x: 0, y: 0 };
  private drop: PageDrop = NO_DROP;
  private word: DropWord = NO_WORD;
  /** Elements over another page, a bar or nothing: what the backend says a
   *  drop there would do. */
  private elsewhere: { action: DragAction | null } | null = null;
  private seen: PageDragShown | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** What the page draws at the pointer; `null` with no drag. */
  shown = (): PageDragShown | null => this.seen;

  /** What a drop on this page would do and where it goes, whatever is under
   *  the pointer elsewhere. */
  ownWord = (): DropWord => this.word;

  /** How what is dragged goes if let go now, asked before `end`; `null`: at
   *  once. `asks`: a question comes before it opens anything (ДП23). */
  leaving(asks: boolean): PageLeaving | null {
    switch (this.seen?.action ?? null) {
      case null:
        return null;
      case "open_in_new_window":
        // The window it would grow into is not the page's to draw (ДП19).
        return asks ? { into: null } : null;
      case "open_in_new_tab":
      case "open_in_new_tabs":
        // Its tab is over the page: the page's edge cuts it on its way there.
        return { into: asks ? null : { x: 0, y: -TAB_BAR_HEIGHT_PX, width: window.innerWidth, height: TAB_BAR_HEIGHT_PX } };
      default:
        return { into: this.elsewhere === null ? this.word.into : null };
    }
  }

  begin(begun: PageDragBegin): void {
    this.end();
    this.begun = begun;
    this.point = begun.press;
    window.addEventListener("pointermove", this.follow, true);
    // The sidebar's list scrolls under a pointer at rest near its edge.
    window.addEventListener("scroll", this.look, true);
    this.look();
  }

  /** What is dragged is known better: the element was read. */
  carry(cargo: DragCargo): void {
    if (this.begun === null) return;
    this.begun = { ...this.begun, cargo };
    this.look();
  }

  /** The backend says where the dragged elements are (`element-drag-place`). */
  hearPlace(place: ElementDragPlace): void {
    if (this.begun === null) return;
    this.elsewhere = place.here ? null : { action: place.action };
    this.publish();
  }

  /** The drag is over. What a drop at its last point on this page does. */
  end(): PageDrop {
    const { drop } = this;
    if (this.begun === null) return NO_DROP;
    window.removeEventListener("pointermove", this.follow, true);
    window.removeEventListener("scroll", this.look, true);
    this.begun = null;
    this.drop = NO_DROP;
    this.word = NO_WORD;
    this.elsewhere = null;
    this.seen = null;
    this.emit();
    return drop;
  }

  private readonly follow = (event: PointerEvent): void => {
    this.point = { x: event.clientX, y: event.clientY };
    this.look();
  };

  private readonly look = (): void => {
    if (this.begun === null) return;
    const target = targetOf(this.begun, this.point);
    const action = dragActionAt(target, this.begun.cargo);
    const word = { action, into: dropPlaceAt(this.point, action) };
    // A list scrolled under a pointer at rest brings another row, or the same
    // one to another place, and changes nothing the page draws.
    const replaced = !sameDropWord(word, this.word);
    this.drop = { target, action };
    this.word = word;
    if (!this.publish() && replaced) this.emit();
  };

  /** Whether what the page draws changed. */
  private publish(): boolean {
    const action = this.elsewhere === null ? this.drop.action : this.elsewhere.action;
    const { seen, point } = this;
    if (seen !== null && seen.action === action && seen.point.x === point.x && seen.point.y === point.y) return false;
    this.seen = { point, action };
    this.emit();
    return true;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
