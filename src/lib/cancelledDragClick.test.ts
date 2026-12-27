import { afterEach, describe, expect, it, vi } from "vitest";
import { ignoreReleaseClick, takeReleaseClick } from "./cancelledDragClick";

const heard = vi.fn();
const fire = (type: string) => document.body.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/// SPEC_DRAG_ACTIONS.md, ДП5: Escape, then the release over the element.
describe("the click of a cancelled drag's release", () => {
  document.body.addEventListener("click", heard);
  afterEach(() => {
    takeReleaseClick();
    heard.mockClear();
  });

  it("does nothing, and the next press's click works", async () => {
    ignoreReleaseClick();
    fire("pointerup");
    fire("click");
    expect(heard).not.toHaveBeenCalled();
    await turn();
    fire("pointerdown");
    fire("pointerup");
    fire("click");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("is no longer waited for once the release made no click, or never came", async () => {
    ignoreReleaseClick();
    fire("pointerup");
    await turn();
    fire("click");
    ignoreReleaseClick();
    fire("pointerdown");
    fire("click");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("works again when the drag proved over by a fresh press", () => {
    ignoreReleaseClick();
    takeReleaseClick();
    fire("pointerup");
    fire("click");
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
