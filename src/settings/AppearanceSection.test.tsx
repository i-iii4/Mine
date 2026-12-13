import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { setTheme as setTauriTheme } from "@tauri-apps/api/app";
import { act } from "@testing-library/react";
import { AppearanceSection } from "./AppearanceSection";

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));

describe("AppearanceSection", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("style");
    vi.mocked(emit).mockClear();
    vi.mocked(setTauriTheme).mockClear();
  });

  it("applies the chosen theme and broadcasts the change", () => {
    render(<AppearanceSection />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Dark" }), { button: 0 });

    expect(localStorage.getItem("theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(setTauriTheme).toHaveBeenLastCalledWith("dark");
    expect(emit).toHaveBeenCalledWith("settings-changed", expect.objectContaining({ key: "theme" }));
  });

  it("only offers the retained appearance controls", () => {
    render(<AppearanceSection />);
    // The top-edge fade is gone with its row (SPEC_MOTION_LEVELS.md, user
    // decision 9 of 12.11.2026).
    for (const label of ["Design", "Compact Detail top menu", "Interface font", "Content font", "Bottom bar buttons", "Fade content under the chrome"]) {
      expect(screen.queryByRole("group", { name: label })).not.toBeInTheDocument();
      expect(screen.queryByRole("checkbox", { name: label })).not.toBeInTheDocument();
    }
    // Spacing moved to the feed's Display panel (SPEC_FEED_DISPLAY.md, Д17).
    expect(screen.queryByRole("group", { name: "Spacing" })).not.toBeInTheDocument();
  });

  describe("Blur content under the top row (SPEC_GLASS_ROW.md, СР12 to СР14)", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("stands after Element corners, off with no key stored, with its caption", () => {
      vi.stubGlobal("CSS", { supports: () => true });
      render(<AppearanceSection />);
      const labels = [...document.querySelectorAll("p.text-base:not(.text-muted-foreground)")].map((label) => label.textContent);
      expect(labels.indexOf("Blur content under the top row")).toBe(labels.indexOf("Element corners") + 1);
      expect(screen.getByRole("checkbox", { name: "Blur content under the top row" })).not.toBeChecked();
      expect(screen.getByText("The feed and the sidebar scroll under the row, as under a macOS toolbar")).toBeInTheDocument();
    });

    it("stores the glass row under its key, broadcasts it, and stores the default as no key", () => {
      vi.stubGlobal("CSS", { supports: () => true });
      render(<AppearanceSection />);
      const checkbox = screen.getByRole("checkbox", { name: "Blur content under the top row" });

      fireEvent.click(checkbox);
      expect(localStorage.getItem("mine.topRowMaterial")).toBe("glass");
      expect(checkbox).toBeChecked();
      expect(emit).toHaveBeenCalledWith("settings-changed", expect.objectContaining({ key: "mine.topRowMaterial" }));

      fireEvent.click(checkbox);
      expect(localStorage.getItem("mine.topRowMaterial")).toBeNull();
      expect(checkbox).not.toBeChecked();
    });

    it("is unavailable where WebKit cannot blur what lies under an element", () => {
      vi.stubGlobal("CSS", { supports: () => false });
      render(<AppearanceSection />);
      expect(screen.getByRole("checkbox", { name: "Blur content under the top row" })).toBeDisabled();
    });
  });

  it("persists the bottom menu visibility flag and broadcasts its key", () => {
    render(<AppearanceSection />);

    fireEvent.click(screen.getByRole("checkbox", { name: "Hide bottom menu" }));

    expect(localStorage.getItem("mine.bottomActionBarHidden")).toBe("true");
    expect(emit).toHaveBeenCalledWith("settings-changed", expect.objectContaining({ key: "mine.bottomActionBarHidden" }));

    fireEvent.click(screen.getByRole("checkbox", { name: "Hide bottom menu" }));
    expect(localStorage.getItem("mine.bottomActionBarHidden")).toBe("false");
  });

  describe("Menus beyond window edges (SPEC_MENU_WINDOW.md, МО33)", () => {
    it("is the last row, after Hide bottom menu, with its caption, on with no key stored", () => {
      render(<AppearanceSection />);
      const labels = [...document.querySelectorAll("p.text-base:not(.text-muted-foreground)")].map((label) => label.textContent);
      expect(labels.slice(-2)).toEqual(["Hide bottom menu", "Menus beyond window edges"]);
      expect(screen.getByText("Menus can open past the edges of the Mine window")).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: "Menus beyond window edges" })).toHaveAttribute("data-state", "checked");
    });

    it("stores Web when turned off and broadcasts it, and drops the key when turned on", () => {
      render(<AppearanceSection />);
      const box = screen.getByRole("checkbox", { name: "Menus beyond window edges" });

      fireEvent.click(box);
      expect(box).toHaveAttribute("data-state", "unchecked");
      expect(localStorage.getItem("mine.menus")).toBe("web");
      expect(emit).toHaveBeenLastCalledWith("settings-changed", { key: "mine.menus", value: "web" });

      fireEvent.click(box);
      expect(box).toHaveAttribute("data-state", "checked");
      expect(localStorage.getItem("mine.menus")).toBeNull();
      expect(emit).toHaveBeenLastCalledWith("settings-changed", { key: "mine.menus", value: null });
    });

    it("is off with Web stored, and on with a value outside the list", () => {
      localStorage.setItem("mine.menus", "web");
      const { unmount } = render(<AppearanceSection />);
      expect(screen.getByRole("checkbox", { name: "Menus beyond window edges" })).toHaveAttribute("data-state", "unchecked");
      unmount();

      localStorage.setItem("mine.menus", "system");
      render(<AppearanceSection />);
      expect(screen.getByRole("checkbox", { name: "Menus beyond window edges" })).toHaveAttribute("data-state", "checked");
    });
  });

  it("applies the element corner radius and broadcasts it", () => {
    render(<AppearanceSection />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "4" }), { button: 0 });

    const root = document.documentElement;
    expect(root.style.getPropertyValue("--radius-element")).toBe("4px");
    // Feed-element media is out of scope and stays square.
    expect(root.style.getPropertyValue("--radius-media")).toBe("");
    expect(localStorage.getItem("mine.elementRadius")).toBe("4");
    expect(emit).toHaveBeenCalledWith("settings-changed", expect.objectContaining({ key: "mine.elementRadius" }));
  });

  it("reflects stored values on mount", () => {
    localStorage.setItem("theme", "light");
    localStorage.setItem("mine.bottomActionBarHidden", "true");

    render(<AppearanceSection />);

    expect(
      screen.getByRole("checkbox", { name: "Hide bottom menu" }),
    ).toHaveAttribute("data-state", "checked");

    expect(screen.getByRole("tab", { name: "Light" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  describe("Motion (SPEC_MOTION_LEVELS.md, НС1–НС4)", () => {
    /** The system's "Reduce motion", flipped on the fly: the only query the
     *  section's page asks (motion.ts names it; motion.test.ts tests it). */
    function systemMotion(reduce: boolean) {
      let matches = reduce;
      const listeners = new Set<() => void>();
      vi.stubGlobal("matchMedia", () => ({
        get matches() {
          return matches;
        },
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
      }));
      return (next: boolean) => {
        matches = next;
        for (const listener of [...listeners]) listener();
      };
    }

    async function freshSection() {
      vi.resetModules();
      const motion = await import("@/lib/motion");
      const { AppearanceSection: Section } = await import("./AppearanceSection");
      motion.installMotionLevel();
      return Section;
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("stands right under Theme as a panel pill of Full, Minimal and Off, with no caption", () => {
      render(<AppearanceSection />);
      const labels = [...document.querySelectorAll("p.text-base:not(.text-muted-foreground)")].map((label) => label.textContent);
      expect(labels.slice(0, 3)).toEqual(["Theme", "Motion", "Element corners"]);
      const pill = screen.getByRole("tablist", { name: "Motion" });
      expect(pill).toHaveAttribute("data-size", "panel");
      expect(screen.getAllByRole("tab").filter((tab) => pill.contains(tab)).map((tab) => tab.textContent)).toEqual(["Full", "Minimal", "Off"]);
      // No caption under the row: its label stands alone.
      const label = labels.indexOf("Motion");
      const row = document.querySelectorAll("p.text-base:not(.text-muted-foreground)")[label]!.parentElement!;
      expect(row.children).toHaveLength(1);
    });

    it("shows the system's level with no choice, and follows it on the fly", async () => {
      const setSystem = systemMotion(true);
      const Section = await freshSection();
      render(<Section />);
      expect(screen.getByRole("tab", { name: "Minimal" })).toHaveAttribute("data-state", "active");
      act(() => setSystem(false));
      expect(screen.getByRole("tab", { name: "Full" })).toHaveAttribute("data-state", "active");
    });

    it("stores the pick, puts it on the root and broadcasts its value", async () => {
      systemMotion(false);
      const Section = await freshSection();
      render(<Section />);
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Off" }), { button: 0 });
      expect(localStorage.getItem("mine.motion")).toBe("off");
      expect(document.documentElement.getAttribute("data-motion")).toBe("off");
      expect(emit).toHaveBeenCalledWith("settings-changed", { key: "mine.motion", value: "off" });
      expect(screen.getByRole("tab", { name: "Off" })).toHaveAttribute("data-state", "active");
    });
  });
});
