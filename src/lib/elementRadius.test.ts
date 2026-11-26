import { beforeEach, describe, expect, it } from "vitest";
import {
  ELEMENT_RADIUS_OPTIONS,
  ELEMENT_RADIUS_STORAGE_KEY,
  applyElementRadius,
  getStoredElementRadius,
} from "./elementRadius";

describe("element radius", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
  });

  it("defaults to square elements", () => {
    expect(getStoredElementRadius()).toBe(0);
  });

  it("offers square and one rounded step", () => {
    expect(ELEMENT_RADIUS_OPTIONS).toEqual([0, 4]);
  });

  it("drives the element frame only, leaving feed-element media square", () => {
    applyElementRadius(4);
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--radius-element")).toBe("4px");
    // Feed thumbnails stay edge to edge whatever the element corner is.
    expect(root.style.getPropertyValue("--radius-media")).toBe("");
  });

  it("persists the choice", () => {
    applyElementRadius(4);
    expect(localStorage.getItem(ELEMENT_RADIUS_STORAGE_KEY)).toBe("4");
    expect(getStoredElementRadius()).toBe(4);
  });

  it("reads the 3px step used until 06.10.2026 as the current 4px", () => {
    localStorage.setItem(ELEMENT_RADIUS_STORAGE_KEY, "3");
    expect(getStoredElementRadius()).toBe(4);
  });

  it("hands the default back to the stylesheet instead of pinning 0px", () => {
    applyElementRadius(4);
    applyElementRadius(0);
    // Cleared, not set to "0px": the token default stays a single source.
    expect(document.documentElement.style.getPropertyValue("--radius-element")).toBe("");
  });

  it("falls back to the default on an unknown stored value", () => {
    localStorage.setItem(ELEMENT_RADIUS_STORAGE_KEY, "7");
    expect(getStoredElementRadius()).toBe(0);
    localStorage.setItem(ELEMENT_RADIUS_STORAGE_KEY, "nonsense");
    expect(getStoredElementRadius()).toBe(0);
  });
});
