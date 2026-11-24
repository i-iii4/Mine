import { describe, expect, it } from "vitest";
import {
  applyPendingTagOrder,
  collectionMove,
  enqueueCollectionMove,
  keyboardMoveTarget,
} from "./collectionOrder";
import type { TagCount } from "@/types";

function tags(...names: string[]): TagCount[] {
  return names.map((tag, index) => ({ tag, count: index }));
}

function names(list: readonly TagCount[]): string[] {
  return list.map((tc) => tc.tag);
}

describe("applyPendingTagOrder", () => {
  it("returns the vault order untouched when nothing is pending", () => {
    expect(names(applyPendingTagOrder(tags("a", "b", "c"), null))).toEqual(["a", "b", "c"]);
  });

  it("shows the dropped order before the vault confirms it", () => {
    // The drop moved "c" to the front; the vault still reports the old order.
    expect(names(applyPendingTagOrder(tags("a", "b", "c"), ["c", "a", "b"])))
      .toEqual(["c", "a", "b"]);
  });

  it("keeps tags the gesture never saw at the end, in their own order", () => {
    // A collection created elsewhere while the write was in flight must not be
    // dropped from the list or jump to an arbitrary slot.
    expect(names(applyPendingTagOrder(tags("a", "b", "fresh"), ["b", "a"])))
      .toEqual(["b", "a", "fresh"]);
  });

  it("does not mutate the list it was given", () => {
    const source = tags("a", "b");
    applyPendingTagOrder(source, ["b", "a"]);
    expect(names(source)).toEqual(["a", "b"]);
  });
});

/// SPEC_COLLECTION_ORDER.md, КП9: the order a gesture shows and the one
/// `move_collection` that writes it.
describe("collectionMove", () => {
  /// What the backend does with a move: `tag` out, then right under `after`.
  function applied(order: readonly string[], tag: string, after: string | null): string[] {
    const rest = order.filter((name) => name !== tag);
    rest.splice(after === null ? 0 : rest.indexOf(after) + 1, 0, tag);
    return rest;
  }

  it("moving to the first place writes no row above", () => {
    expect(collectionMove(["a", "b", "c"], "c", "a")).toEqual({
      order: ["c", "a", "b"],
      move: { tag: "c", after: null },
    });
  });

  it("moving down puts the row under the one it was dropped on", () => {
    expect(collectionMove(["a", "b", "c", "d"], "a", "c")).toEqual({
      order: ["b", "c", "a", "d"],
      move: { tag: "a", after: "c" },
    });
  });

  it("moving up puts the row under the one above its new place", () => {
    expect(collectionMove(["a", "b", "c", "d"], "d", "b")).toEqual({
      order: ["a", "d", "b", "c"],
      move: { tag: "d", after: "a" },
    });
  });

  it("the move written ends in the order shown, from every row to every place", () => {
    const order = ["a", "b", "c", "d", "e"];
    for (const tag of order) {
      for (const over of order) {
        const gesture = collectionMove(order, tag, over);
        if (gesture === null) continue;
        expect(applied(order, gesture.move.tag, gesture.move.after)).toEqual(gesture.order);
      }
    }
  });

  it("moves nothing onto itself or with a name the order does not hold", () => {
    expect(collectionMove(["a", "b"], "a", "a")).toBeNull();
    expect(collectionMove(["a", "b"], "gone", "a")).toBeNull();
    expect(collectionMove(["a", "b"], "a", "gone")).toBeNull();
  });

  it("does not change the order it was given", () => {
    const order = ["a", "b", "c"];
    collectionMove(order, "a", "c");
    expect(order).toEqual(["a", "b", "c"]);
  });
});

describe("enqueueCollectionMove", () => {
  it("a move of the collection last waiting takes its place", () => {
    const queue = [{ tag: "a", after: "b" }, { tag: "c", after: null }];
    expect(enqueueCollectionMove(queue, { tag: "c", after: "a" }))
      .toEqual([{ tag: "a", after: "b" }, { tag: "c", after: "a" }]);
  });

  it("a move of another collection waits after the rest", () => {
    const queue = [{ tag: "a", after: "b" }];
    expect(enqueueCollectionMove(queue, { tag: "c", after: null }))
      .toEqual([{ tag: "a", after: "b" }, { tag: "c", after: null }]);
  });

  it("merges only with the last one waiting: a move of the same collection earlier stays", () => {
    const queue = [{ tag: "a", after: "b" }, { tag: "c", after: null }];
    expect(enqueueCollectionMove(queue, { tag: "a", after: "c" })).toEqual([
      { tag: "a", after: "b" },
      { tag: "c", after: null },
      { tag: "a", after: "c" },
    ]);
  });

  it("does not change the queue it was given", () => {
    const queue = [{ tag: "a", after: null }];
    enqueueCollectionMove(queue, { tag: "a", after: "b" });
    expect(queue).toEqual([{ tag: "a", after: null }]);
  });
});

describe("keyboardMoveTarget (SPEC_KEYBOARD.md, М11)", () => {
  const order = tags("a", "b", "c");

  it("takes the place of the neighbour, either way", () => {
    expect(keyboardMoveTarget("tag:b", -1, order, true)).toBe("a");
    expect(keyboardMoveTarget("tag:b", 1, order, true)).toBe("c");
  });

  it("stops at both ends of the list, with no wrap", () => {
    expect(keyboardMoveTarget("tag:a", -1, order, true)).toBeNull();
    expect(keyboardMoveTarget("tag:c", 1, order, true)).toBeNull();
  });

  it("does not move Everything's row, which is no collection", () => {
    expect(keyboardMoveTarget("all", 1, order, true)).toBeNull();
    expect(keyboardMoveTarget("all", -1, order, true)).toBeNull();
  });

  it("does nothing where the order is not the manual one: under a query, or during a drag", () => {
    expect(keyboardMoveTarget("tag:b", 1, order, false)).toBeNull();
  });

  it("does nothing for a row the list does not hold", () => {
    expect(keyboardMoveTarget("tag:gone", 1, order, true)).toBeNull();
  });
});
