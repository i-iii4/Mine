import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createValueStore } from "@/lib/valueStore";
import { TopRowsSeen, type ElementHandover } from "./SeenElementView";

/** A running fade as the engine lists it: its end time and its finish. */
const fade = (endTime: number) => ({ effect: { getComputedTiming: () => ({ endTime }) }, finish: vi.fn() });

function rows(paneRef = vi.fn()) {
  const handover = createValueStore<ElementHandover>(null);
  const byKey = createValueStore(false);
  const fades = { key: fade(0.01), shown: fade(200) };
  const view = render(
    <TopRowsSeen handover={handover} byKey={byKey} view="full" entered element="one" paneRef={paneRef}>
      {(seen, _byKey, setPane) => (
        <div
          ref={(node) => {
            if (node) Object.assign(node, { getAnimations: () => [fades.key, fades.shown] });
            return setPane(node);
          }}
          data-seen={seen}
        />
      )}
    </TopRowsSeen>,
  );
  return { handover, byKey, fades, view };
}

describe("TopRowsSeen", () => {
  it("ends the key's near-zero fades in the commit that changes the rows, before their frame (PLAN.md, 51.129)", () => {
    const { handover, byKey, fades } = rows();
    act(() => {
      handover.set("toFull");
      byKey.set(true);
    });
    act(() => handover.set(null));
    expect(fades.key.finish).toHaveBeenCalled();
    // A fade of its own length goes on.
    expect(fades.shown.finish).not.toHaveBeenCalled();
  });

  it("leaves the rows' fades running when no key changed them", () => {
    const { handover, fades } = rows();
    act(() => handover.set("toFull"));
    act(() => handover.set(null));
    expect(fades.key.finish).not.toHaveBeenCalled();
  });

  it("hands the page's ref the row's pane and its cleanup back", () => {
    const cleanup = vi.fn();
    const paneRef = vi.fn(() => cleanup);
    const { view } = rows(paneRef);
    expect(paneRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));
    view.unmount();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
