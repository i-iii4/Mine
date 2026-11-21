import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MetadataLinkValue } from "./MetadataRow";

describe("a metadata link value (DESIGN_SYSTEM.md, «Своя рамка фокуса у каждого элемента»)", () => {
  it("has a focus look of its own, the hover's underline, and no ring of the browser", () => {
    const open = vi.fn();
    render(<MetadataLinkValue value="example.com" onClick={open} />);
    const value = screen.getByRole("button", { name: "example.com" });
    expect(value.className.split(" ")).toEqual(expect.arrayContaining(["outline-none", "hover:underline", "focus-visible:underline"]));
    fireEvent.click(value);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
