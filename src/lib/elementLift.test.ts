import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createElementLiftStore, useElementRaised } from "./elementLift";

/// The feed element the pointer has arrived on (SPEC_ELEMENT_STATES.md, С8.6).
describe("the raised element's store", () => {
  it("answers for the raised element alone, by the id the engine keys it with", () => {
    const store = createElementLiftStore();
    expect(store.isRaised(1)).toBe(false);
    store.set("1");
    expect(store.isRaised(1)).toBe(true);
    expect(store.isRaised(2)).toBe(false);
    store.set(null);
    expect(store.isRaised(1)).toBe(false);
  });

  it("tells a listener only when the raised element changes, until it unsubscribes", () => {
    const store = createElementLiftStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.set("1");
    store.set("1");
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    store.set("2");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("renders again only the element that gains or loses the lift", () => {
    const store = createElementLiftStore();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useElementRaised(store, 1);
    });
    expect(result.current).toBe(false);
    const atRest = renders;
    act(() => store.set("2"));
    expect(renders).toBe(atRest);
    act(() => store.set("1"));
    expect(result.current).toBe(true);
    expect(renders).toBe(atRest + 1);
    act(() => store.set(null));
    expect(result.current).toBe(false);
  });
});
