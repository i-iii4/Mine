import { describe, expect, it } from "vitest";
import { menuSpecSize } from "@/lib/menuSpec";
import type { MenuSpec } from "@/types";
import {
  CLOSE_OTHER_TABS_LABEL,
  CLOSE_TAB_LABEL,
  CLOSE_TABS_TO_THE_LEFT_LABEL,
  CLOSE_TABS_TO_THE_RIGHT_LABEL,
  MOVE_TAB_TO_NEW_WINDOW_LABEL,
  tabMenuItemId,
  tabMenuSpec,
} from "./barMenus";

/** The rows of a menu that can be chosen now, by their ids. */
function enabled(spec: MenuSpec): string[] {
  return spec.entries.flatMap((entry) => (entry.kind === "item" && !entry.disabled ? [entry.id] : []));
}

describe("a tab's menu for the menu panel (SPEC_TABS.md, В50)", () => {
  it("lists Move Tab to New Window, a separator, Close Tab, Close Other Tabs and the tabs to each side, with no icons", () => {
    const spec = tabMenuSpec(1, 3);
    expect(spec.role).toBe("action");
    expect(spec.entries.map((entry) => (entry.kind === "item" ? entry.label : entry.kind))).toEqual([
      MOVE_TAB_TO_NEW_WINDOW_LABEL,
      "separator",
      CLOSE_TAB_LABEL,
      CLOSE_OTHER_TABS_LABEL,
      CLOSE_TABS_TO_THE_LEFT_LABEL,
      CLOSE_TABS_TO_THE_RIGHT_LABEL,
    ]);
    expect(spec.entries.every((entry) => entry.kind !== "item" || entry.icon === null)).toBe(true);
    expect(menuSpecSize(spec).size).toEqual({ width: Math.ceil(CLOSE_TABS_TO_THE_RIGHT_LABEL.length * 7.5 + 16 + 10), height: 10 + 5 * 32 + 9 });
  });

  it("offers neither a new window nor closing others to the only tab", () => {
    expect(enabled(tabMenuSpec(0, 1))).toEqual(["close"]);
  });

  it("offers closing only the sides that have tabs", () => {
    expect(enabled(tabMenuSpec(0, 3))).toEqual(["move-to-new-window", "close", "close-others", "close-right"]);
    expect(enabled(tabMenuSpec(1, 3))).toEqual(["move-to-new-window", "close", "close-others", "close-left", "close-right"]);
    expect(enabled(tabMenuSpec(2, 3))).toEqual(["move-to-new-window", "close", "close-others", "close-left"]);
  });

  it("keeps its rows whatever they may do: the menu's size does not change while it is open", () => {
    expect(menuSpecSize(tabMenuSpec(0, 1))).toEqual(menuSpecSize(tabMenuSpec(1, 3)));
  });

  it("tells its items by their ids", () => {
    expect(tabMenuItemId({ kind: "run", id: "close-left" })).toBe("close-left");
    expect(tabMenuItemId({ kind: "run", id: "appearance" })).toBeNull();
    expect(tabMenuItemId({ kind: "choose", id: "close", value: "close" })).toBeNull();
  });
});
