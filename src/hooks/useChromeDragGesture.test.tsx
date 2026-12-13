import { fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { windowDragPlaceAt } from "@/lib/windowDragPlaces";
import { useChromeDragGesture } from "./useChromeDragGesture";
import { DEFAULT_CHROME_DRAG_THRESHOLD_PX } from "./usePressDragGesture";

const commands = vi.hoisted(() => ({
  startWindowDrag: vi.fn(async () => {}),
  chromeDoubleClick: vi.fn(async () => {}),
}));

vi.mock("@/lib/commands", () => ({
  startWindowDrag: commands.startWindowDrag,
  chromeDoubleClick: commands.chromeDoubleClick,
}));

function ChromeButton({ onClick }: { onClick: () => void }) {
  const chromeGesture = useChromeDragGesture();
  return (
    <button type="button" {...chromeGesture} onClick={onClick}>
      Space
    </button>
  );
}

/** A place as the page's rows are: empty room, a button, a name that acts on
 *  a click, a field, and a menu the button portals out of the place. */
function Place({
  onButton = () => undefined,
  onName = () => undefined,
  within,
  doubleClick,
  disabled,
}: {
  onButton?: () => void;
  onName?: () => void;
  within?: () => boolean;
  doubleClick?: boolean;
  disabled?: boolean;
}) {
  const place = useChromeDragGesture({ within, doubleClick, disabled });
  return (
    <div data-testid="place" {...place}>
      <span data-testid="empty">room</span>
      <div data-testid="name" onClick={onName}>Name</div>
      <button type="button" onClick={onButton}>Act</button>
      <input aria-label="Field" defaultValue="text" />
      <div contentEditable suppressContentEditableWarning data-testid="editor">note</div>
      {createPortal(<div data-testid="menu">menu</div>, document.body)}
    </div>
  );
}

function press(node: Element, pointerId = 1) {
  fireEvent.pointerDown(node, { button: 0, pointerId, clientX: 10, clientY: 10 });
  return {
    drag: () => {
      fireEvent.pointerMove(window, { pointerId, clientX: 10 + DEFAULT_CHROME_DRAG_THRESHOLD_PX, clientY: 10 });
      fireEvent.pointerUp(window, { pointerId, clientX: 10 + DEFAULT_CHROME_DRAG_THRESHOLD_PX, clientY: 10 });
      fireEvent.click(node);
    },
    click: () => {
      fireEvent.pointerMove(window, { pointerId, clientX: 10 + DEFAULT_CHROME_DRAG_THRESHOLD_PX - 1, clientY: 10 });
      fireEvent.pointerUp(window, { pointerId, clientX: 10 + DEFAULT_CHROME_DRAG_THRESHOLD_PX - 1, clientY: 10 });
      fireEvent.click(node);
    },
  };
}

describe("a place the window is dragged by (В88)", () => {
  beforeEach(() => {
    commands.startWindowDrag.mockClear();
    commands.chromeDoubleClick.mockClear();
  });

  it("drags the window from its empty room at the tab bar's threshold", () => {
    render(<Place />);
    press(screen.getByTestId("empty")).drag();
    expect(commands.startWindowDrag).toHaveBeenCalledTimes(1);
  });

  it("keeps a press below the threshold the control's click", () => {
    const onButton = vi.fn();
    const onName = vi.fn();
    render(<Place onButton={onButton} onName={onName} />);
    press(screen.getByRole("button", { name: "Act" })).click();
    press(screen.getByTestId("name"), 2).click();
    expect(commands.startWindowDrag).not.toHaveBeenCalled();
    expect(onButton).toHaveBeenCalledTimes(1);
    expect(onName).toHaveBeenCalledTimes(1);
  });

  it("drags the window from a control and drops the control's click", () => {
    const onButton = vi.fn();
    const onName = vi.fn();
    render(<Place onButton={onButton} onName={onName} />);
    press(screen.getByRole("button", { name: "Act" })).drag();
    press(screen.getByTestId("name"), 2).drag();
    expect(commands.startWindowDrag).toHaveBeenCalledTimes(2);
    expect(onButton).not.toHaveBeenCalled();
    expect(onName).not.toHaveBeenCalled();
  });

  it("never drags the window from a field or an editor", () => {
    render(<Place />);
    press(screen.getByRole("textbox", { name: "Field" })).drag();
    press(screen.getByTestId("editor"), 2).drag();
    expect(commands.startWindowDrag).not.toHaveBeenCalled();
  });

  it("leaves alone what its children show outside it", () => {
    render(<Place />);
    press(screen.getByTestId("menu")).drag();
    fireEvent.doubleClick(screen.getByTestId("menu"));
    expect(commands.startWindowDrag).not.toHaveBeenCalled();
    expect(commands.chromeDoubleClick).not.toHaveBeenCalled();
  });

  it("drags only where its own rule lets it", () => {
    let inside = false;
    render(<Place within={() => inside} />);
    press(screen.getByTestId("empty")).drag();
    expect(commands.startWindowDrag).not.toHaveBeenCalled();
    inside = true;
    press(screen.getByTestId("empty"), 2).drag();
    expect(commands.startWindowDrag).toHaveBeenCalledTimes(1);
  });

  it("passes a double click on its empty room to the window", () => {
    render(<Place />);
    fireEvent.doubleClick(screen.getByTestId("empty"));
    fireEvent.doubleClick(screen.getByTestId("place"));
    expect(commands.chromeDoubleClick).toHaveBeenCalledTimes(2);
  });

  it("keeps a double click on a control or in a field theirs", () => {
    render(<Place />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Act" }));
    fireEvent.doubleClick(screen.getByRole("textbox", { name: "Field" }));
    fireEvent.doubleClick(screen.getByTestId("editor"));
    expect(commands.chromeDoubleClick).not.toHaveBeenCalled();
  });

  it("passes no double click where the place has none", () => {
    render(<Place doubleClick={false} />);
    fireEvent.doubleClick(screen.getByTestId("empty"));
    expect(commands.chromeDoubleClick).not.toHaveBeenCalled();
  });
});

/** The page finds `node` at any point: jsdom has no layout. */
function pointerOver(node: Element): void {
  document.elementFromPoint = vi.fn(() => node);
}

describe("a place in a window that is not active (В88): what the native side is answered", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("answers yes on its empty room, its name and its button, as a press there drags", () => {
    render(<Place />);
    for (const node of [screen.getByTestId("empty"), screen.getByTestId("name"), screen.getByRole("button", { name: "Act" })]) {
      pointerOver(node);
      expect(window.__MINE_WINDOW_DRAG_PLACE_AT__?.(10, 10)).toBe(true);
    }
  });

  it("answers no in a field, in an editor and on what its children show outside it", () => {
    render(<Place />);
    for (const node of [screen.getByRole("textbox", { name: "Field" }), screen.getByTestId("editor"), screen.getByTestId("menu")]) {
      pointerOver(node);
      expect(windowDragPlaceAt(10, 10)).toBe(false);
    }
  });

  it("follows the place's own rule as it stands when asked", () => {
    let inside = false;
    render(<Place within={() => inside} />);
    pointerOver(screen.getByTestId("empty"));
    expect(windowDragPlaceAt(10, 10)).toBe(false);
    inside = true;
    expect(windowDragPlaceAt(10, 10)).toBe(true);
  });

  it("answers no for a place that is switched off, and for one that is gone", () => {
    const { rerender, unmount } = render(<Place disabled />);
    const room = screen.getByTestId("empty");
    pointerOver(room);
    expect(windowDragPlaceAt(10, 10)).toBe(false);
    rerender(<Place />);
    expect(windowDragPlaceAt(10, 10)).toBe(true);
    unmount();
    document.body.append(room);
    expect(windowDragPlaceAt(10, 10)).toBe(false);
    room.remove();
  });
});

describe("useChromeDragGesture", () => {
  beforeEach(() => {
    commands.startWindowDrag.mockClear();
  });

  it("keeps a short pointer gesture as a normal click", () => {
    const onClick = vi.fn();
    render(<ChromeButton onClick={onClick} />);

    const button = screen.getByRole("button", { name: "Space" });
    fireEvent.pointerDown(button, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerUp(window, {
      pointerId: 1,
      clientX: 11,
      clientY: 10,
    });
    fireEvent.click(button);

    expect(commands.startWindowDrag).not.toHaveBeenCalled();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("asks the backend to drag the tab's window after threshold movement and suppresses click (В23)", () => {
    const onClick = vi.fn();
    render(<ChromeButton onClick={onClick} />);

    const button = screen.getByRole("button", { name: "Space" });
    fireEvent.pointerDown(button, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      clientX: 20,
      clientY: 10,
    });
    fireEvent.pointerUp(window, {
      pointerId: 1,
      clientX: 20,
      clientY: 10,
    });
    fireEvent.click(button);

    expect(commands.startWindowDrag).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("keeps the click of a new press after a drag whose pointer was cancelled", () => {
    const onClick = vi.fn();
    render(<ChromeButton onClick={onClick} />);

    const button = screen.getByRole("button", { name: "Space" });
    fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 10 });
    // No click follows a cancelled pointer.
    fireEvent.pointerCancel(window, { pointerId: 1, clientX: 20, clientY: 10 });
    fireEvent.pointerDown(button, { button: 0, pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.click(button);

    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
