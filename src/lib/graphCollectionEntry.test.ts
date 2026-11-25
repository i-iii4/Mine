import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import {
  chooseGraphCollectionEntry,
  getGraphCollectionEntry,
  GRAPH_COLLECTION_ENTRY_STORAGE_KEY,
  reloadGraphCollectionEntry,
  useGraphCollectionEntry,
} from "./graphCollectionEntry";

describe("graphCollectionEntry (SPEC_GRAPH_VIEW.md, ВК1–ВК8; SPEC_SETTINGS_WINDOW.md, «Opening a collection»)", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadGraphCollectionEntry();
    vi.mocked(emit).mockClear();
  });

  afterEach(() => {
    localStorage.clear();
    reloadGraphCollectionEntry();
  });

  it("puts a collection off the graph in the middle of the frame by default", () => {
    expect(getGraphCollectionEntry()).toBe("center");
  });

  it("reads what is stored, and anything else as the default", () => {
    localStorage.setItem(GRAPH_COLLECTION_ENTRY_STORAGE_KEY, "pan");
    reloadGraphCollectionEntry();
    expect(getGraphCollectionEntry()).toBe("pan");

    localStorage.setItem(GRAPH_COLLECTION_ENTRY_STORAGE_KEY, "spiral");
    reloadGraphCollectionEntry();
    expect(getGraphCollectionEntry()).toBe("center");
  });

  it("stores a choice, applies it on this page at once and announces it to the other windows", () => {
    const { result } = renderHook(() => useGraphCollectionEntry());

    act(() => chooseGraphCollectionEntry("pan"));

    expect(result.current).toBe("pan");
    expect(localStorage.getItem(GRAPH_COLLECTION_ENTRY_STORAGE_KEY)).toBe("pan");
    expect(emit).toHaveBeenCalledExactlyOnceWith("settings-changed", {
      key: GRAPH_COLLECTION_ENTRY_STORAGE_KEY,
      value: "pan",
    });
  });

  it("does nothing when the way in force is chosen again", () => {
    act(() => chooseGraphCollectionEntry("center"));

    expect(localStorage.getItem(GRAPH_COLLECTION_ENTRY_STORAGE_KEY)).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });

  it("follows another window's choice once it re-reads", () => {
    const { result } = renderHook(() => useGraphCollectionEntry());

    localStorage.setItem(GRAPH_COLLECTION_ENTRY_STORAGE_KEY, "pan");
    act(() => reloadGraphCollectionEntry());

    expect(result.current).toBe("pan");
    expect(emit).not.toHaveBeenCalled();
  });
});
