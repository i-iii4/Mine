import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emit } from "@tauri-apps/api/event";
import {
  TOP_ROW_MATERIAL_ATTRIBUTE,
  TOP_ROW_MATERIAL_STORAGE_KEY,
  appliedTopRowMaterial,
  applyTopRowMaterial,
  chooseTopRowMaterial,
  getStoredTopRowMaterial,
  parseTopRowMaterial,
  subscribeTopRowMaterial,
  topRowGlassSupported,
} from "./topRowMaterial";

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));

/** A WebKit that answers `CSS.supports` for the blur of what lies under an
 *  element as `supported` says. */
function stubBackdropFilter(supported: boolean) {
  vi.stubGlobal("CSS", { supports: (property: string) => supported && property.endsWith("backdrop-filter") });
}

describe("top row material (SPEC_GLASS_ROW.md)", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(TOP_ROW_MATERIAL_ATTRIBUTE);
    vi.mocked(emit).mockClear();
    stubBackdropFilter(true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute(TOP_ROW_MATERIAL_ATTRIBUTE);
  });

  it("is solid with no choice stored and on an unknown value (СР12)", () => {
    expect(getStoredTopRowMaterial()).toBe("solid");
    expect(parseTopRowMaterial("frosted")).toBe("solid");
    expect(parseTopRowMaterial("glass")).toBe("glass");
  });

  it("stores glass under its key, the default as no key, and tells every page (СР13)", () => {
    chooseTopRowMaterial("glass");
    expect(localStorage.getItem(TOP_ROW_MATERIAL_STORAGE_KEY)).toBe("glass");
    expect(getStoredTopRowMaterial()).toBe("glass");
    expect(emit).toHaveBeenLastCalledWith("settings-changed", expect.objectContaining({ key: TOP_ROW_MATERIAL_STORAGE_KEY }));

    chooseTopRowMaterial("solid");
    expect(localStorage.getItem(TOP_ROW_MATERIAL_STORAGE_KEY)).toBeNull();
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it("marks the root for glass and leaves no mark for solid", () => {
    applyTopRowMaterial("glass");
    expect(document.documentElement.getAttribute(TOP_ROW_MATERIAL_ATTRIBUTE)).toBe("glass");
    expect(appliedTopRowMaterial()).toBe("glass");

    applyTopRowMaterial("solid");
    expect(document.documentElement.hasAttribute(TOP_ROW_MATERIAL_ATTRIBUTE)).toBe(false);
    expect(appliedTopRowMaterial()).toBe("solid");
  });

  it("tells its listeners when the drawn material changes, and only then", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTopRowMaterial(listener);

    applyTopRowMaterial("glass");
    applyTopRowMaterial("glass");
    expect(listener).toHaveBeenCalledTimes(1);

    applyTopRowMaterial("solid");
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    applyTopRowMaterial("glass");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stays solid where WebKit cannot blur what lies under an element (СР14)", () => {
    stubBackdropFilter(false);
    expect(topRowGlassSupported()).toBe(false);
    applyTopRowMaterial("glass");
    expect(appliedTopRowMaterial()).toBe("solid");
  });

  it("takes the prefixed property for support", () => {
    vi.stubGlobal("CSS", { supports: (property: string) => property === "-webkit-backdrop-filter" });
    expect(topRowGlassSupported()).toBe(true);
  });
});
