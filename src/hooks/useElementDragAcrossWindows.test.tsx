import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageDrag } from "@/lib/pageDrag";
import type { DragAction, ElementDragBegin, ElementStack, LightElement, ScreenRect } from "@/types";
import {
  ELEMENT_DRAG_LOST_EVENT,
  ELEMENT_DRAG_PLACE_EVENT,
  ELEMENT_DRAG_VIEW_EVENT,
  useElementDragAcrossWindows,
  type ElementDragAcrossInput,
} from "./useElementDragAcrossWindows";

/** Every report in the order the backend had it, with its number. */
const told = vi.hoisted(() => [] as unknown[][]);
const backend = vi.hoisted(() => ({ here: true as boolean | Error, begin: () => Promise.resolve() }));
vi.mock("@/lib/commands", () => ({
  beginElementDrag: async (seq: number, begin: ElementDragBegin) => {
    told.push(["begin", seq, begin]);
    await backend.begin();
  },
  updateElementDrag: async (seq: number, update: unknown) => {
    told.push(["update", seq, update]);
  },
  reportElementAction: async (seq: number, action: DragAction | null, into: ScreenRect | null) => {
    told.push(["action", seq, action, into]);
  },
  elementDragHanded: async (seq: number) => {
    told.push(["handed", seq]);
  },
  elementDropIsHere: async () => {
    told.push(["drop"]);
    if (backend.here instanceof Error) throw backend.here;
    return backend.here;
  },
  endElementDrag: async (seq: number) => {
    told.push(["end", seq]);
  },
}));
vi.mock("@/lib/tabBarFailure", () => ({ logTabBarFailure: vi.fn() }));

type Handler = (event: { payload: unknown }) => void;
const heard = vi.hoisted(() => new Map<string, Handler>());
vi.mock("@/lib/pageEvents", () => ({
  listenPage: (event: string, handler: Handler) => {
    heard.set(event, handler);
    return Promise.resolve(() => undefined);
  },
}));

const STACK: ElementStack = {
  // Only carried on to the backend here, never drawn.
  elements: [{ slug: "jacket" } as unknown as LightElement],
  thumb_versions: [null],
  width: 147,
  grab: { x: 100, y: 30 }, slack: { x: 0, y: 0 }, raised: 0,
  look: { vault_id: null, vault_path: "/vault", thumbs_root_path: null, collection_order: [] },
};

function input(fields: Partial<ElementDragAcrossInput> = {}): ElementDragAcrossInput {
  return {
    drag: 1,
    title: "Jacket",
    views: [],
    slugs: ["jacket"],
    confirm: false,
    connected: [],
    press: { x: 500, y: 300 },
    stack: STACK,
    ...fields,
  };
}

const pageDrag = new PageDrag();
const onLost = vi.fn();
function setup(initial: ElementDragAcrossInput | null, enabled = true) {
  return renderHook((props: { drag: ElementDragAcrossInput | null }) => (
    useElementDragAcrossWindows({ enabled, drag: props.drag, pageDrag, onLost })
  ), { initialProps: { drag: initial } });
}
function beginOnPage() {
  pageDrag.begin({ cargo: { kind: "elements", connected: [], copy: false }, press: { x: 500, y: 300 }, feedTakes: false });
}
const pointTo = (x: number, y: number) => window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y }));
const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});
const names = () => told.map(([name]) => name);
/** The numbers in the order the backend had them, without the calls that
 *  carry none. */
const seqs = () => told.flatMap(([, seq]) => (typeof seq === "number" ? [seq] : []));

beforeEach(() => {
  told.length = 0;
  heard.clear();
  backend.here = true;
  backend.begin = () => Promise.resolve();
  document.elementsFromPoint = () => [];
});
afterEach(() => {
  pageDrag.end();
});

/// SPEC_OUTSIDE_WINDOW.md, ПК2, ПК8; SPEC_DRAG_ACTIONS.md, ДП12, ДП13: the
/// page owns the drag; the backend follows it past the window.
describe("elements dragged past the window", () => {
  it("tells the backend what is dragged as it begins, and that it ended, each report numbered above the last", async () => {
    const hook = setup(input());
    await settle();
    hook.rerender({ drag: null });
    hook.rerender({ drag: input({ drag: 2 }) });
    hook.unmount();
    await settle();
    expect(names()).toEqual(["begin", "end", "begin", "end"]);
    const { drag: _drag, ...begin } = input();
    expect(told[0]?.[2]).toEqual(begin);
    expect(seqs()).toEqual([...seqs()].sort((a, b) => a - b));
    expect(new Set(seqs()).size).toBe(4);
  });

  it("tells the element's title, collections and look once they are read after the drag began", async () => {
    const hook = setup(input({ title: "jacket.md", stack: null }));
    hook.rerender({ drag: input({ stack: null }) });
    hook.rerender({ drag: input({ connected: ["Reading"] }) });
    // Nothing new: nothing sent.
    hook.rerender({ drag: input({ connected: ["Reading"] }) });
    await settle();
    expect(told.slice(1).map(([name, , update]) => [name, update])).toEqual([
      ["update", { title: "Jacket", connected: [], stack: null }],
      ["update", { title: "Jacket", connected: ["Reading"], stack: STACK }],
    ]);
    hook.unmount();
  });

  it("says what a drop here would do only as it changes, and only once the backend has the drag's beginning", async () => {
    let begun = () => undefined as void;
    backend.begin = () => new Promise<void>((resolve) => {
      begun = resolve;
    });
    beginOnPage();
    const hook = setup(input());
    act(() => {
      pointTo(700, 300);
      pointTo(710, 300);
    });
    await settle();
    expect(names()).toEqual(["begin"]);
    begun();
    await settle();
    act(() => {
      pointTo(505, 300);
    });
    await settle();
    expect(told.slice(1).map(([name, , action]) => [name, action])).toEqual([["action", "open_in_new_window"], ["action", null]]);
    hook.unmount();
  });

  /// ДП25: the outside window draws what goes into the row, and has to know
  /// the row before the release.
  it("names the row a drop goes into with the action, and again when the list brings another under a pointer at rest", async () => {
    const rowAt = (tag: string, y: number) => {
      const row = document.createElement("div");
      row.dataset.sidebarRow = "";
      row.dataset.sidebarRowKey = `tag:${tag}`;
      row.getBoundingClientRect = () => new DOMRect(0, y, 288, 40);
      document.body.append(row);
      return row;
    };
    const [later, next] = [rowAt("Later", 280), rowAt("Next", 290)];
    beginOnPage();
    const hook = setup(input());
    await settle();
    document.elementsFromPoint = () => [later];
    act(() => {
      pointTo(100, 300);
      pointTo(104, 300);
    });
    document.elementsFromPoint = () => [next];
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    await settle();
    expect(told.slice(1).map(([name, , action, into]) => [name, action, into])).toEqual([
      ["action", "connect", { x: 0, y: 280, width: 288, height: 40 }],
      ["action", "connect", { x: 0, y: 290, width: 288, height: 40 }],
    ]);
    hook.unmount();
    later.remove();
    next.remove();
  });

  it("draws the element itself or leaves it to the outside window as the backend says, of this drag only, and says when its own is unseen", async () => {
    const hook = setup(input());
    await settle();
    const first = seqs()[0]!;
    const hear = (seq: number, outside: boolean) => act(() => heard.get(ELEMENT_DRAG_VIEW_EVENT)?.({ payload: { seq, outside } }));
    const frame = () => act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(hook.result.current.drawer).toBe("undecided");
    hear(first, true);
    expect(hook.result.current.drawer).toBe("outside");
    await frame();
    await settle();
    expect(names()).toEqual(["begin", "handed"]);
    hook.rerender({ drag: null });
    expect(hook.result.current.drawer).toBe("undecided");
    hook.rerender({ drag: input({ drag: 2 }) });
    await settle();
    // A late word of the drag before says nothing of this one.
    hear(first, true);
    expect(hook.result.current.drawer).toBe("undecided");
    hear(seqs().at(-1)!, false);
    expect(hook.result.current.drawer).toBe("page");
    hook.unmount();
    // A page that is no tab, and one the backend never heard, draw their own.
    const alone = setup(input(), false);
    expect(alone.result.current.drawer).toBe("page");
    alone.unmount();
    backend.begin = () => Promise.reject(new Error("gone"));
    const unheard = setup(input({ drag: 3 }));
    await settle();
    expect(unheard.result.current.drawer).toBe("page");
    unheard.unmount();
  });

  it("hears what a drop elsewhere would do, of this drag only", async () => {
    beginOnPage();
    const hook = setup(input());
    await settle();
    const seq = seqs()[0]!;
    const hear = (payload: unknown) => act(() => heard.get(ELEMENT_DRAG_PLACE_EVENT)?.({ payload }));
    hear({ seq: seq - 1, here: false, action: "copy_to_space" });
    expect(pageDrag.shown()?.action).toBeNull();
    hear({ seq, here: false, action: "open_in_new_tab" });
    expect(pageDrag.shown()?.action).toBe("open_in_new_tab");
    hook.unmount();
  });

  it("ends the drag the backend cancelled, this one only (ПК5)", async () => {
    const hook = setup(input());
    await settle();
    const seq = seqs()[0]!;
    heard.get(ELEMENT_DRAG_LOST_EVENT)?.({ payload: seq - 1 });
    expect(onLost).not.toHaveBeenCalled();
    heard.get(ELEMENT_DRAG_LOST_EVENT)?.({ payload: seq });
    expect(onLost).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it("asks whose the drop is after what it said before, and ends the drag after the answer", async () => {
    beginOnPage();
    const hook = setup(input());
    act(() => {
      pointTo(700, 300);
    });
    const { letGo } = hook.result.current;
    pageDrag.end();
    backend.here = false;
    const here = letGo();
    hook.rerender({ drag: null });
    await expect(here).resolves.toBe(false);
    await settle();
    // The drag's end names nothing in between.
    expect(names()).toEqual(["begin", "action", "drop", "end"]);
    hook.unmount();
  });

  it("does nothing with a drop the backend never answered, and answers for itself with no tab", async () => {
    const tab = setup(input());
    backend.here = new Error("gone");
    await expect(tab.result.current.letGo()).resolves.toBe(false);
    tab.unmount();
    await settle();
    told.length = 0;
    const page = setup(input(), false);
    await expect(page.result.current.letGo()).resolves.toBe(true);
    page.unmount();
    await settle();
    expect(told).toEqual([]);
  });
});
