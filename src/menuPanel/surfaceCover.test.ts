// What a menu surface hides of the content under it (SPEC_MENU_WINDOW.md,
// МО76б): the mask takes the lower content away where a surface above lies,
// as much as that surface is there, by its own motion.
import { describe, expect, it, vi } from "vitest";
import { coverContent, uncoverContent, type Standing } from "./surfaceCover";

const EASING = "cubic-bezier(0.2, 0, 0, 1)";
const AWAY = { opacity: 0, scale: 0.5, x: 0, y: -8 };
const STANDS = { opacity: 1, scale: 1, x: 0, y: 0 };
const WHOLE = "linear-gradient(#000 0 0) border-box subtract";

const box = (x: number, y: number, width: number, height: number): Standing["box"] => ({ x, y, width, height });
const stands = (id: number, at: ReturnType<typeof box>): Standing => ({ id, box: at, motion: null, began: null, easing: "linear" });
const moves = (id: number, at: ReturnType<typeof box>, from = AWAY, to = STANDS, began = 100): Standing => ({
  ...stands(id, at),
  motion: { start: 1000 + began, duration: 150, curve: [0.2, 0, 0, 1], origin: { x: 0, y: 0 }, from, to },
  began,
  easing: EASING,
});

const MENU = stands(1, box(12, 12, 240, 211));

/** A surface's node: jsdom draws no mask and plays no animation. */
function content() {
  const animations: { startTime: number | null; cancel: ReturnType<typeof vi.fn> }[] = [];
  const animate = vi.fn(() => {
    const animation = { startTime: null, cancel: vi.fn() };
    animations.push(animation);
    return animation;
  });
  const node = document.createElement("div");
  const style = { mask: "" };
  Object.defineProperty(node, "style", { value: style });
  Object.assign(node, { animate });
  return { node, style, animate, animations };
}

describe("a surface above hides the content under it", () => {
  it("takes away the strip a standing submenu lies over, in the menu's own box", () => {
    const { node, style, animate } = content();
    coverContent(node, MENU, [stands(2, box(247, 40, 240, 160))]);
    expect(style.mask).toBe(`${WHOLE}, linear-gradient(rgb(0 0 0 / 1) 0 0) 235px 28px / 240px 160px no-repeat border-box`);
    expect(animate).not.toHaveBeenCalled();
  });

  it("masks nothing where no surface lies over", () => {
    const { node, style } = content();
    coverContent(node, MENU, [stands(2, box(252, 40, 240, 160))]);
    expect(style.mask).toBe("");
  });

  it("follows a submenu on its way by the time, the start and the curve of its own animation", () => {
    const { node, style, animate, animations } = content();
    const submenu = moves(2, box(247, 40, 240, 160));
    coverContent(node, MENU, [submenu]);
    expect(style.mask).toBe(
      `${WHOLE}, linear-gradient(rgb(0 0 0 / calc(0 + 1 * var(--menu-cover-1))) 0 0) 235px calc(20px + 8px * var(--menu-cover-1)) / `
      + "calc(120px + 120px * var(--menu-cover-1)) calc(80px + 80px * var(--menu-cover-1)) no-repeat border-box",
    );
    expect(animate.mock.calls).toEqual([[[{ "--menu-cover-1": 0 }, { "--menu-cover-1": 1 }], { duration: 150, easing: EASING, fill: "backwards" }]]);
    expect(animations[0]!.startTime).toBe(100);
    // Asked again of the same motion, it does not start anew.
    coverContent(node, MENU, [submenu]);
    expect(animate).toHaveBeenCalledOnce();
  });

  it("counts a submenu that leaves and one that comes apart, each by a number of its own", () => {
    const { node, style, animate, animations } = content();
    const leaving = moves(2, box(247, 40, 240, 160), STANDS, AWAY, 100);
    coverContent(node, MENU, [leaving]);
    coverContent(node, MENU, [leaving, moves(3, box(247, 80, 240, 100), AWAY, STANDS, 120)]);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(style.mask).toContain("rgb(0 0 0 / calc(1 + -1 * var(--menu-cover-1)))");
    expect(style.mask).toContain("rgb(0 0 0 / calc(0 + 1 * var(--menu-cover-2)))");
    // The first is gone: its number is free, the other's goes on.
    coverContent(node, MENU, [moves(3, box(247, 80, 240, 100), AWAY, STANDS, 120)]);
    expect(animations.map(({ cancel }) => cancel.mock.calls.length)).toEqual([1, 0]);
    expect(style.mask).not.toContain("--menu-cover-1");
  });

  it("keeps a submenu over the same strip of its menu while the two leave as one, by one start", () => {
    const { node, style, animate, animations } = content();
    // Both shrink to a half, each from its own corner, and go up by 8.
    const menu = moves(1, MENU.box, STANDS, AWAY, 300);
    coverContent(node, menu, [moves(2, box(247, 40, 240, 160), STANDS, AWAY, 300)]);
    // The mask goes with the menu, so in the menu's own box the submenu ends
    // twice as far as it is shown: (247 - 12) / 0.5, (32 - 4) / 0.5.
    expect(style.mask).toBe(
      `${WHOLE}, linear-gradient(rgb(0 0 0 / calc(1 + -1 * var(--menu-cover-1))) 0 0) calc(235px + 235px * var(--menu-cover-1)) calc(28px + 28px * var(--menu-cover-1)) / `
      + "240px 160px no-repeat border-box",
    );
    expect(animate).toHaveBeenCalledOnce();
    expect(animations[0]!.startTime).toBe(300);
  });

  it("gives the content back and stops the motion when the surface above is gone", () => {
    const { node, style, animations } = content();
    coverContent(node, MENU, [moves(2, box(247, 40, 240, 160), STANDS, AWAY)]);
    expect(style.mask).not.toBe("");
    coverContent(node, MENU, []);
    expect([style.mask, animations[0]!.cancel.mock.calls.length]).toEqual(["", 1]);
  });

  it("gives the content back whole", () => {
    const { node, style, animations } = content();
    coverContent(node, MENU, [moves(2, box(247, 40, 240, 160))]);
    uncoverContent(node);
    expect([style.mask, animations[0]!.cancel.mock.calls.length]).toEqual(["", 1]);
  });
});
