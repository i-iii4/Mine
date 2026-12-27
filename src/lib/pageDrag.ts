// A drag to a target on this page, from its press to its drop
// (SPEC_DRAG_ACTIONS.md, ДП2, ДП11, ДП12): elements, or a picture or a text of
// the open element. At each move of the pointer it finds what is under it and
// names what a drop there would do; the caption shows that value and the drop
// does it. It hears the pointer itself, in the event of the move: the drag
// library tells its target a frame later, and a quick release would then do
// what the frame before said.

import type { DragAction, ElementDragPlace, ScreenPoint } from "@/types";
import { DRAG_HOME_RADIUS_PX, dragActionAt, type DragCargo, type DragTarget } from "./dragAction";
import { dropTargetAt } from "./remoteElementDrop";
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

/** Who draws what is dragged to the drag's end (SPEC_OUTSIDE_WINDOW.md, ПК2):
 *  until it is known, the page holds it as it was lifted. */
export type DragDrawer = "undecided" | "page" | "outside";

const NO_DROP: PageDrop = { target: { kind: "home" }, action: null };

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

  /** What a drop on this page would do, whatever is under the pointer
   *  elsewhere. */
  ownAction = (): DragAction | null => this.drop.action;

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
    this.drop = { target, action: dragActionAt(target, this.begun.cargo) };
    this.publish();
  };

  private publish(): void {
    const action = this.elsewhere === null ? this.drop.action : this.elsewhere.action;
    const { seen, point } = this;
    if (seen !== null && seen.action === action && seen.point.x === point.x && seen.point.y === point.y) return;
    this.seen = { point, action };
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
