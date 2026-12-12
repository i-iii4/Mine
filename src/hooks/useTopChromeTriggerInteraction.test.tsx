import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTopChromeTriggerInteraction } from "./useTopChromeTriggerInteraction";

/** A menu button as Radix has it: its own handler opens on the press. */
function Trigger({ defer, onPressOpen, onPointerOpen }: {
  defer: boolean;
  onPressOpen: () => void;
  onPointerOpen: () => void;
}) {
  const { triggerProps } = useTopChromeTriggerInteraction({ deferPointerOpen: defer, onPointerOpen });
  return (
    <button type="button" {...triggerProps} onPointerDown={onPressOpen}>
      Menu
    </button>
  );
}

describe("useTopChromeTriggerInteraction (SPEC_TABS.md, В88)", () => {
  it("opens on the click, not on the press, in a row that drags the window", () => {
    const onPressOpen = vi.fn();
    const onPointerOpen = vi.fn();
    render(<Trigger defer onPressOpen={onPressOpen} onPointerOpen={onPointerOpen} />);
    const button = screen.getByRole("button", { name: "Menu" });
    fireEvent.pointerDown(button, { button: 0 });
    expect(onPressOpen).not.toHaveBeenCalled();
    expect(onPointerOpen).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onPointerOpen).toHaveBeenCalledTimes(1);
  });

  it("opens nothing when the row dropped the click of a press that became a drag", () => {
    const onPointerOpen = vi.fn();
    render(
      <div onClickCapture={(event) => { event.preventDefault(); event.stopPropagation(); }}>
        <Trigger defer onPressOpen={vi.fn()} onPointerOpen={onPointerOpen} />
      </div>,
    );
    const button = screen.getByRole("button", { name: "Menu" });
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.click(button);
    expect(onPointerOpen).not.toHaveBeenCalled();
  });

  it("leaves the click after a key to the button itself: Enter and Space open as the menu has them", () => {
    const onPointerOpen = vi.fn();
    render(<Trigger defer onPressOpen={vi.fn()} onPointerOpen={onPointerOpen} />);
    const button = screen.getByRole("button", { name: "Menu" });
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button);
    expect(onPointerOpen).not.toHaveBeenCalled();
  });

  it("keeps the press where the menu is not in such a row", () => {
    const onPressOpen = vi.fn();
    const onPointerOpen = vi.fn();
    render(<Trigger defer={false} onPressOpen={onPressOpen} onPointerOpen={onPointerOpen} />);
    const button = screen.getByRole("button", { name: "Menu" });
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.click(button);
    expect(onPressOpen).toHaveBeenCalledTimes(1);
    expect(onPointerOpen).not.toHaveBeenCalled();
  });
});
