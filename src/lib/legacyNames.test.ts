// SPEC_ELEMENT_NAMING.md, ЭН-Т8: a setting kept under the key of the version
// before the renaming moves under its new key on the first reading (ЭН5.2).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY_STORAGE_KEYS, moveLegacyStorageKey } from "./legacyNames";

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe("the localStorage keys of the version before the renaming (ЭН5.2)", () => {
  it("names the old key of both settings", () => {
    expect(LEGACY_STORAGE_KEYS).toEqual({
      "mine.elementRadius": "mine.cardRadius",
      "mine.detail.elementView": "mine.detail.cardView",
    });
  });

  it("moves `mine.cardRadius` = 4 under `mine.elementRadius` and removes the old key", async () => {
    window.localStorage.setItem("mine.cardRadius", "4");
    const { getStoredElementRadius } = await import("./elementRadius");
    expect(getStoredElementRadius()).toBe(4);
    expect(window.localStorage.getItem("mine.elementRadius")).toBe("4");
    expect(window.localStorage.getItem("mine.cardRadius")).toBeNull();
  });

  it("moves the view an element opens in when the module is read", async () => {
    window.localStorage.setItem("mine.detail.cardView", "peek");
    vi.resetModules();
    const { getElementView } = await import("./elementView");
    expect(getElementView()).toBe("peek");
    expect(window.localStorage.getItem("mine.detail.elementView")).toBe("peek");
    expect(window.localStorage.getItem("mine.detail.cardView")).toBeNull();
  });

  it("keeps the new key's value and leaves the old key when both are there", () => {
    window.localStorage.setItem("mine.elementRadius", "0");
    window.localStorage.setItem("mine.cardRadius", "4");
    moveLegacyStorageKey("mine.elementRadius");
    expect(window.localStorage.getItem("mine.elementRadius")).toBe("0");
    expect(window.localStorage.getItem("mine.cardRadius")).toBe("4");
  });

  it("writes nothing when neither key holds a value, and ignores a key without an old name", () => {
    moveLegacyStorageKey("mine.elementRadius");
    moveLegacyStorageKey("mine.theme");
    expect(window.localStorage.length).toBe(0);
  });

  it("is the same after a second reading", () => {
    window.localStorage.setItem("mine.cardRadius", "4");
    moveLegacyStorageKey("mine.elementRadius");
    moveLegacyStorageKey("mine.elementRadius");
    expect(window.localStorage.getItem("mine.elementRadius")).toBe("4");
    expect(window.localStorage.getItem("mine.cardRadius")).toBeNull();
  });
});
