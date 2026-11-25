import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  GRAPH_PREFERENCES_STORAGE_KEY,
  reloadGraphPreferences,
  setGraphPreference,
} from "@/lib/graphPreferences";
import {
  getGraphCollectionEntry,
  GRAPH_COLLECTION_ENTRY_STORAGE_KEY,
  reloadGraphCollectionEntry,
} from "@/lib/graphCollectionEntry";
import { GraphSection } from "./GraphSection";

const emitMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@tauri-apps/api/event", () => ({
  emit: emitMock,
}));

describe("GraphSection (SPEC_GRAPH_VIEW.md, «Панель графа»)", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadGraphPreferences();
    reloadGraphCollectionEntry();
    emitMock.mockClear();
  });

  afterEach(() => {
    localStorage.clear();
    reloadGraphPreferences();
    reloadGraphCollectionEntry();
  });

  it("offers the two extra links, both on by default, and no switch for collections", () => {
    render(<GraphSection />);

    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByRole("checkbox", { name: "Wikilinks" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Related notes" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Collections" })).not.toBeInTheDocument();
    expect(screen.queryByText("Collections")).not.toBeInTheDocument();
  });

  it("updates the one shared preference object and broadcasts its key", () => {
    render(<GraphSection />);

    fireEvent.click(screen.getByRole("checkbox", { name: "Wikilinks" }));

    expect(screen.getByRole("checkbox", { name: "Wikilinks" })).not.toBeChecked();
    expect(JSON.parse(localStorage.getItem(GRAPH_PREFERENCES_STORAGE_KEY)!)).toEqual({
      include_wikilinks: false,
      include_related_notes: true,
    });
    expect(emitMock).toHaveBeenCalledWith(
      "settings-changed",
      expect.objectContaining({ key: GRAPH_PREFERENCES_STORAGE_KEY }),
    );
  });

  it("follows a change made through the graph's panel at once", () => {
    render(<GraphSection />);

    act(() => setGraphPreference("include_related_notes", false));

    expect(screen.getByRole("checkbox", { name: "Related notes" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Wikilinks" })).toBeChecked();
  });

  describe("Opening a collection (SPEC_SETTINGS_WINDOW.md, «Opening a collection»; SPEC_GRAPH_VIEW.md, ВК1–ВК8)", () => {
    it("offers Center and Pan to it under the links, Center by default", () => {
      render(<GraphSection />);

      const pill = screen.getByRole("tablist", { name: "Opening a collection" });
      expect(pill).toBeInTheDocument();
      expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Center", "Pan to it"]);
      expect(screen.getByRole("tab", { name: "Center" })).toHaveAttribute("data-state", "active");
      expect(screen.getByText("When the graph does not show it yet")).toBeInTheDocument();
      // Under the two link switches.
      const related = screen.getByRole("checkbox", { name: "Related notes" });
      expect(related.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("stores the way chosen and announces its key once", () => {
      render(<GraphSection />);

      fireEvent.mouseDown(screen.getByRole("tab", { name: "Pan to it" }), { button: 0 });

      expect(screen.getByRole("tab", { name: "Pan to it" })).toHaveAttribute("data-state", "active");
      expect(getGraphCollectionEntry()).toBe("pan");
      expect(localStorage.getItem(GRAPH_COLLECTION_ENTRY_STORAGE_KEY)).toBe("pan");
      expect(emitMock).toHaveBeenCalledExactlyOnceWith("settings-changed", {
        key: GRAPH_COLLECTION_ENTRY_STORAGE_KEY,
        value: "pan",
      });
    });
  });
});
