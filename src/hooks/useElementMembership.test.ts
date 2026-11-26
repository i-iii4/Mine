import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getElement } from "@/lib/commands";
import { indexedElement, lightElement } from "@/test/elements";
import { useElementMembership } from "./useElementMembership";

vi.mock("@/lib/commands", () => ({ getElement: vi.fn() }));

const element = lightElement({ slug: "note", collections: ["alpha"] });

/// SPEC_DEEP_AUDIT.md, Е6.12: an element's menu shows the collections the feed
/// knows from the first frame; the file read while the menu is open replaces
/// them, and a read that fails leaves them.
describe("useElementMembership", () => {
  beforeEach(() => {
    vi.mocked(getElement).mockReset();
  });

  it("shows the collections the feed knows while the read has not answered", () => {
    vi.mocked(getElement).mockImplementation(() => new Promise<never>(() => {}));
    const { result } = renderHook(() => useElementMembership(element, true));
    expect(result.current).toEqual(["alpha"]);
    expect(getElement).toHaveBeenCalledWith("note");
  });

  it("replaces them with the collections the element's file names", async () => {
    vi.mocked(getElement).mockResolvedValue(indexedElement({ slug: "note", tags: ["alpha", "beta"] }));
    const { result } = renderHook(() => useElementMembership(element, true));
    await waitFor(() => expect(result.current).toEqual(["alpha", "beta"]));
  });

  it("keeps the collections the feed knows when the read fails", async () => {
    vi.mocked(getElement).mockRejectedValue(new Error("unreadable"));
    const { result } = renderHook(() => useElementMembership(element, true));
    await waitFor(() => expect(getElement).toHaveBeenCalled());
    await Promise.resolve();
    expect(result.current).toEqual(["alpha"]);
  });

  it("reads nothing while the menu is closed", () => {
    const { result } = renderHook(() => useElementMembership(element, false));
    expect(result.current).toEqual(["alpha"]);
    expect(getElement).not.toHaveBeenCalled();
  });

  it("never shows the answer for another element", async () => {
    vi.mocked(getElement).mockResolvedValueOnce(indexedElement({ slug: "note", tags: ["beta"] }));
    const { result, rerender } = renderHook(({ element }) => useElementMembership(element, true), { initialProps: { element } });
    await waitFor(() => expect(result.current).toEqual(["beta"]));
    vi.mocked(getElement).mockImplementation(() => new Promise<never>(() => {}));
    rerender({ element: lightElement({ slug: "other", collections: ["gamma"] }) });
    expect(result.current).toEqual(["gamma"]);
  });
});
