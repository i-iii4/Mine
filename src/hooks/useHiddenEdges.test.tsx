import { act, fireEvent, render } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useHiddenEdges } from "./useHiddenEdges";

/** Give jsdom, which lays out nothing, the box's scroll geometry. */
function geometry(
  node: HTMLElement,
  { scrollLeft, clientWidth, scrollWidth }: { scrollLeft: number; clientWidth: number; scrollWidth: number },
) {
  Object.defineProperty(node, "clientWidth", { configurable: true, value: clientWidth });
  Object.defineProperty(node, "scrollWidth", { configurable: true, value: scrollWidth });
  node.scrollLeft = scrollLeft;
}

const observers = new Set<FakeResizeObserver>();
class FakeResizeObserver {
  readonly targets = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    observers.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }
  deliver() {
    this.callback([...this.targets].map((target) => ({ target }) as ResizeObserverEntry), this as unknown as ResizeObserver);
  }
}
function deliverResizes() {
  act(() => {
    for (const observer of [...observers]) observer.deliver();
  });
}

function Scroller({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { edges, sync } = useHiddenEdges(ref);
  return (
    <div ref={ref} data-scroller="" onScroll={sync} data-left={String(edges.left)} data-right={String(edges.right)}>
      {children}
    </div>
  );
}

function edgesOf(node: HTMLElement) {
  return { left: node.dataset.left === "true", right: node.dataset.right === "true" };
}

// DESIGN_SYSTEM.md, «Растворение кромок».
describe("useHiddenEdges", () => {
  const saved = globalThis.ResizeObserver;
  beforeEach(() => {
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    globalThis.ResizeObserver = saved;
    observers.clear();
  });

  it("follows the box's scroll", () => {
    const { container } = render(<Scroller>content</Scroller>);
    const node = container.querySelector<HTMLElement>("[data-scroller]")!;
    expect(edgesOf(node)).toEqual({ left: false, right: false });

    geometry(node, { scrollLeft: 0, clientWidth: 400, scrollWidth: 960 });
    fireEvent.scroll(node);
    expect(edgesOf(node)).toEqual({ left: false, right: true });

    geometry(node, { scrollLeft: 560, clientWidth: 400, scrollWidth: 960 });
    fireEvent.scroll(node);
    expect(edgesOf(node)).toEqual({ left: true, right: false });
  });

  it("follows the sizes of the box and of what it holds", () => {
    const { container } = render(<Scroller><span data-child="">content</span></Scroller>);
    const node = container.querySelector<HTMLElement>("[data-scroller]")!;
    const [observer] = observers;
    expect([...observer!.targets]).toEqual([node, container.querySelector("[data-child]")]);

    geometry(node, { scrollLeft: 0, clientWidth: 400, scrollWidth: 960 });
    deliverResizes();
    expect(edgesOf(node)).toEqual({ left: false, right: true });

    geometry(node, { scrollLeft: 0, clientWidth: 960, scrollWidth: 960 });
    deliverResizes();
    expect(edgesOf(node)).toEqual({ left: false, right: false });
  });

  it("follows a change of its content", async () => {
    const { container, rerender } = render(<Scroller>short</Scroller>);
    const node = container.querySelector<HTMLElement>("[data-scroller]")!;
    geometry(node, { scrollLeft: 0, clientWidth: 400, scrollWidth: 960 });
    rerender(<Scroller>a longer text</Scroller>);
    // MutationObserver delivers in a microtask.
    await act(async () => {});
    expect(edgesOf(node)).toEqual({ left: false, right: true });
  });

  it("stops observing when the box goes", () => {
    const { unmount } = render(<Scroller>content</Scroller>);
    expect(observers.size).toBe(1);
    unmount();
    expect(observers.size).toBe(0);
  });
});
