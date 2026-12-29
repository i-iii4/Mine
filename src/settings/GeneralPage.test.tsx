import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { emit } from "@tauri-apps/api/event";
import { BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY } from "@/lib/bottomActionBarVisibility";
import { DENSITY_STORAGE_KEY } from "@/lib/density";
import { ELEMENT_RADIUS_STORAGE_KEY } from "@/lib/elementRadius";
import { ELEMENT_VIEW_STORAGE_KEY, PEEK_WIDTH_STORAGE_KEY, reloadElementView, reloadPeekWidth } from "@/lib/elementView";
import { MOTION_LEVEL_STORAGE_KEY } from "@/lib/motion";
import { THEME_STORAGE_KEY } from "@/lib/themeMode";
import { TOOLBAR_BUTTONS_STORAGE_KEY } from "@/lib/toolbarButtons";
import { GeneralPage } from "./GeneralPage";

vi.mock("@/lib/commands", () => ({ getUpdateStatus: vi.fn().mockReturnValue(new Promise(() => {})) }));

const choose = async (setting: string, value: string) => {
  const segment = within(screen.getByRole("tablist", { name: setting })).getByRole("tab", { name: value });
  await userEvent.click(segment);
  expect(segment).toHaveAttribute("aria-selected", "true");
};
const announced = () => vi.mocked(emit).mock.calls.map(([, payload]) => payload);

describe("GeneralPage", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(emit).mockClear();
  });
  afterEach(() => {
    localStorage.clear();
    act(() => {
      reloadElementView();
      reloadPeekWidth();
    });
  });

  it.each([
    ["Theme", "Light", THEME_STORAGE_KEY, "light"],
    ["Motion", "Minimal", MOTION_LEVEL_STORAGE_KEY, "minimal"],
    ["Toolbar buttons", "Flat", TOOLBAR_BUTTONS_STORAGE_KEY, "flat"],
    ["Spacing", "24", DENSITY_STORAGE_KEY, "24"],
    ["Corners", "Round", ELEMENT_RADIUS_STORAGE_KEY, "4"],
  ])("stores the choice of %s and announces it to the tabs", async (setting, value, key, stored) => {
    render(<GeneralPage />);
    await choose(setting, value);
    expect(localStorage.getItem(key)).toBe(stored);
    await waitFor(() => expect(announced()).toContainEqual({ key, value: stored }));
  });

  it("shows and hides the bottom bar by a switch and announces it to the tabs", async () => {
    render(<GeneralPage />);
    const bar = screen.getByRole("switch", { name: "Bottom bar" });
    expect(bar).toBeChecked();
    await userEvent.click(bar);
    expect(bar).not.toBeChecked();
    expect(localStorage.getItem(BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY)).toBe("true");
    await waitFor(() => expect(announced()).toContainEqual({ key: BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY, value: "true" }));
  });

  it("asks how wide the Peek window is only while elements open in it (SPEC_ELEMENT_PEEK.md, О1, О3)", async () => {
    render(<GeneralPage />);
    expect(screen.queryByRole("tablist", { name: "Peek width" })).not.toBeInTheDocument();
    await choose("Open elements in", "Peek");
    await choose("Peek width", "Fill");
    expect(localStorage.getItem(ELEMENT_VIEW_STORAGE_KEY)).toBe("peek");
    expect(localStorage.getItem(PEEK_WIDTH_STORAGE_KEY)).toBe("fill");
    await waitFor(() => expect(announced()).toEqual([
      { key: ELEMENT_VIEW_STORAGE_KEY, value: "peek" },
      { key: PEEK_WIDTH_STORAGE_KEY, value: "fill" },
    ]));
    // Full page leaves the width as it was.
    await choose("Open elements in", "Full page");
    expect(screen.queryByRole("tablist", { name: "Peek width" })).not.toBeInTheDocument();
    expect(localStorage.getItem(PEEK_WIDTH_STORAGE_KEY)).toBe("fill");
  });
});
