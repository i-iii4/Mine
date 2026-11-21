// The blink of a chosen menu item (user's decision of 13.11.2026;
// SPEC_MOTION_LEVELS.md, «Вне ролей»; DESIGN_SYSTEM.md, «Нажатие»): the
// highlight out for half of 150 ms and back for the other half, then the menu
// closes and the command runs, once, on every level, by the pointer, Enter
// and Space alike. An item whose select keeps its menu open blinks too, and
// the menu stays (decisions of 20.11.2026 and 21.11.2026). A check, a choice
// of a value, a submenu's trigger and a disabled item do not blink.
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SearchMenuAction } from "@/components/SearchMenuAction";
import { setMotionLevel } from "@/test/motionLevel";
import { MOTION_LEVELS, MOTION_MENU_BLINK_MS } from "./motion";
import { MENU_BLINK_ATTRIBUTE, menuBlinkMs, setMenuBlinkMsForTests, useMenuRowBlink } from "./menuBlink";

const HALF = MOTION_MENU_BLINK_MS / 2;

beforeEach(() => {
  setMenuBlinkMsForTests(MOTION_MENU_BLINK_MS);
});
afterEach(() => {
  vi.useRealTimers();
});

function Menu({ onAction, onKeep, onCheck, onChoose }: {
  onAction: () => void;
  onKeep?: () => void;
  onCheck?: () => void;
  onChoose?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={onAction}>Action</DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            onKeep?.();
          }}
        >
          Keep
        </DropdownMenuItem>
        <DropdownMenuItem disabled onSelect={onAction}>Unavailable</DropdownMenuItem>
        <DropdownMenuCheckboxItem checked={false} onCheckedChange={onCheck} onSelect={(event) => event.preventDefault()}>
          Check
        </DropdownMenuCheckboxItem>
        <DropdownMenuRadioGroup value="a" onValueChange={onChoose}>
          <DropdownMenuRadioItem value="b" onSelect={(event) => event.preventDefault()}>Choice</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onSelect={onAction}>Nested</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const menu = () => document.querySelector('[data-slot="dropdown-menu-content"]');
const item = (name: string) => screen.getByRole("menuitem", { name });

/** Opens the menu on real time, then holds the clock: the blink is timed
 *  from here on by the test. */
async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByText("Open menu"));
  expect(menu()).not.toBeNull();
  vi.useFakeTimers();
}

/** A choice as the menu hears it: the pointer's click, or Enter or Space on
 *  the focused item, which the menu turns into a click. */
function choose(name: string, how: "pointer" | "Enter" | "Space", role = "menuitem") {
  const target = screen.getByRole(role, { name });
  act(() => {
    if (how === "pointer") {
      fireEvent.click(target);
      return;
    }
    target.focus();
    fireEvent.keyDown(target, { key: how === "Enter" ? "Enter" : " " });
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("the blink of a chosen menu item", () => {
  it("is 150 ms long, the new value of the design system", () => {
    expect(MOTION_MENU_BLINK_MS).toBe(150);
    expect(menuBlinkMs()).toBe(MOTION_MENU_BLINK_MS);
  });

  for (const level of MOTION_LEVELS) {
    for (const how of ["pointer", "Enter", "Space"] as const) {
      it(`${level}: chosen by ${how}, it blinks, then the menu closes and the command runs once`, async () => {
        setMotionLevel(level);
        const onAction = vi.fn();
        render(<Menu onAction={onAction} />);
        await openMenu();
        choose("Action", how);
        // The highlight is out for the first half, the menu still open.
        expect(item("Action")).toHaveAttribute(MENU_BLINK_ATTRIBUTE);
        expect(onAction).not.toHaveBeenCalled();
        advance(HALF);
        // Back for the second half.
        expect(item("Action")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
        expect(onAction).not.toHaveBeenCalled();
        expect(menu()).not.toBeNull();
        advance(HALF);
        expect(onAction).toHaveBeenCalledTimes(1);
        expect(menu()).toBeNull();
      });
    }
  }

  it("runs the command once for a double click and for Enter pressed again during the blink", async () => {
    const onAction = vi.fn();
    render(<Menu onAction={onAction} />);
    await openMenu();
    choose("Action", "pointer");
    choose("Action", "pointer");
    choose("Action", "Enter");
    advance(HALF);
    choose("Action", "Space");
    advance(HALF);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
    advance(MOTION_MENU_BLINK_MS);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("runs nothing when the menu closes during the blink", async () => {
    const onAction = vi.fn();
    render(<Menu onAction={onAction} />);
    await openMenu();
    choose("Action", "pointer");
    act(() => {
      fireEvent.keyDown(item("Action"), { key: "Escape" });
    });
    expect(menu()).toBeNull();
    advance(MOTION_MENU_BLINK_MS);
    expect(onAction).not.toHaveBeenCalled();
  });

  for (const how of ["pointer", "Enter"] as const) {
    it(`blinks an item that keeps its menu open, chosen by ${how}, runs it once the blink is over, and the menu stays`, async () => {
      const onKeep = vi.fn();
      render(<Menu onAction={vi.fn()} onKeep={onKeep} />);
      await openMenu();
      choose("Keep", how);
      expect(item("Keep")).toHaveAttribute(MENU_BLINK_ATTRIBUTE);
      expect(onKeep).not.toHaveBeenCalled();
      // A second press during the blink chooses nothing.
      choose("Keep", "pointer");
      advance(HALF);
      expect(item("Keep")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
      expect(onKeep).not.toHaveBeenCalled();
      advance(HALF);
      expect(onKeep).toHaveBeenCalledTimes(1);
      expect(menu()).not.toBeNull();
      advance(MOTION_MENU_BLINK_MS);
      expect(onKeep).toHaveBeenCalledTimes(1);
      expect(item("Keep")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    });
  }

  it("does not blink a check or a choice of a value", async () => {
    const onCheck = vi.fn();
    const onChoose = vi.fn();
    render(<Menu onAction={vi.fn()} onCheck={onCheck} onChoose={onChoose} />);
    await openMenu();
    choose("Check", "Enter", "menuitemcheckbox");
    expect(screen.getByRole("menuitemcheckbox", { name: "Check" })).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    expect(onCheck).toHaveBeenCalledTimes(1);
    choose("Choice", "pointer", "menuitemradio");
    expect(screen.getByRole("menuitemradio", { name: "Choice" })).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(menu()).not.toBeNull();
  });

  it("does not blink a disabled item or a submenu's trigger", async () => {
    const onAction = vi.fn();
    render(<Menu onAction={onAction} />);
    await openMenu();
    choose("Unavailable", "pointer");
    expect(item("Unavailable")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    choose("More", "Enter");
    expect(item("More")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    advance(MOTION_MENU_BLINK_MS);
    expect(onAction).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });
});

// One choice at a time in a menu, its submenus included (21.11.2026): a
// second item pressed during the first one's blink chooses nothing, and an
// item of a closing menu chooses nothing, even when the menu's closing motion
// still holds it. Before, the second item's blink ended on the closing menu
// and Create Element made a second card.
function KeptMenu({ open, onOpenChange, onKeep, onAction, onNested }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onKeep: () => void;
  onAction: () => void;
  onNested: () => void;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            onKeep();
          }}
        >
          Keep
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onAction}>Action</DropdownMenuItem>
        <DropdownMenuSub open>
          <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onSelect={onNested}>Nested</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

describe("one choice at a time in a menu", () => {
  // The menu's closing motion, as in WebKit: Radix keeps a closing menu on
  // the page until its exit animation ends, which jsdom never plays.
  beforeEach(() => {
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      const style = computed(element, pseudo);
      if (!(element instanceof HTMLElement) || element.getAttribute("data-slot") !== "dropdown-menu-content") return style;
      return new Proxy(style, {
        get(target, property) {
          if (property === "animationName") return element.getAttribute("data-state") === "closed" ? "menu-out" : "menu-in";
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderKept() {
    const calls = { keep: vi.fn(), action: vi.fn(), nested: vi.fn() };
    let open = true;
    const onOpenChange = (next: boolean) => {
      open = next;
      view.rerender(<KeptMenu open={open} onOpenChange={onOpenChange} onKeep={calls.keep} onAction={calls.action} onNested={calls.nested} />);
    };
    const view = render(<KeptMenu open={open} onOpenChange={onOpenChange} onKeep={calls.keep} onAction={calls.action} onNested={calls.nested} />);
    vi.useFakeTimers();
    const close = () => act(() => onOpenChange(false));
    return { calls, close };
  }

  it("takes no other item of the menu or its submenu while an item blinks", () => {
    const { calls } = renderKept();
    choose("Keep", "pointer");
    advance(HALF / 2);
    choose("Action", "pointer");
    choose("Nested", "Enter");
    expect(item("Action")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    expect(item("Nested")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    advance(MOTION_MENU_BLINK_MS * 2);
    expect(calls.keep).toHaveBeenCalledTimes(1);
    expect(calls.action).not.toHaveBeenCalled();
    expect(calls.nested).not.toHaveBeenCalled();
    // The blink is over: the menu takes the next choice.
    choose("Action", "pointer");
    advance(MOTION_MENU_BLINK_MS);
    expect(calls.action).toHaveBeenCalledTimes(1);
  });

  it("runs nothing whose blink ends on a closing menu that still holds it", () => {
    const { calls, close } = renderKept();
    choose("Action", "pointer");
    advance(HALF);
    // The owner closes the menu, as a card made closes Create Element's.
    close();
    expect(item("Action")).toBeInTheDocument();
    advance(MOTION_MENU_BLINK_MS);
    expect(calls.action).not.toHaveBeenCalled();
  });

  it("takes no choice in a closing menu", () => {
    const { calls, close } = renderKept();
    close();
    expect(item("Action")).toBeInTheDocument();
    choose("Action", "pointer");
    expect(item("Action")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    advance(MOTION_MENU_BLINK_MS * 2);
    expect(calls.action).not.toHaveBeenCalled();
  });
});

// A row of a menu with a search field, which the menu chooses itself by a
// press or by Enter in the field, blinks the same way (user's decision of
// 15.11.2026; the space menu, VaultSwitcher.test.tsx).
function RowMenu({ onRun }: { onRun: (key: string) => void }) {
  const blink = useMenuRowBlink<string>();
  return (
    <div>
      {["One", "Two"].map((key) => (
        <SearchMenuAction
          key={key}
          active={blink.chosen === key}
          blinkOff={blink.off && blink.chosen === key}
          onPress={() => blink.choose(key, () => onRun(key))}
        >
          {key}
        </SearchMenuAction>
      ))}
      <button type="button" onClick={blink.cancel}>Close</button>
    </div>
  );
}

describe("the blink of a row a menu chooses itself", () => {
  const row = (name: string) => screen.getByRole("menuitem", { name });

  for (const level of MOTION_LEVELS) {
    it(`${level}: holds the chosen row for the whole blink, out then back, and runs once`, () => {
      setMotionLevel(level);
      const onRun = vi.fn();
      render(<RowMenu onRun={onRun} />);
      vi.useFakeTimers();
      fireEvent.click(row("One"));
      expect(row("One")).toHaveAttribute(MENU_BLINK_ATTRIBUTE);
      expect(row("One")).toHaveAttribute("data-search-menu-action-active", "true");
      advance(HALF);
      expect(row("One")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
      expect(row("One")).toHaveAttribute("data-search-menu-action-active", "true");
      expect(onRun).not.toHaveBeenCalled();
      advance(HALF);
      expect(onRun).toHaveBeenCalledTimes(1);
      expect(onRun).toHaveBeenCalledWith("One");
      expect(row("One")).not.toHaveAttribute("data-search-menu-action-active");
    });
  }

  it("chooses nothing a second time during the blink, the same row or another", () => {
    const onRun = vi.fn();
    render(<RowMenu onRun={onRun} />);
    vi.useFakeTimers();
    fireEvent.click(row("One"));
    fireEvent.click(row("One"));
    fireEvent.click(row("Two"));
    expect(row("Two")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    advance(MOTION_MENU_BLINK_MS * 2);
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("One");
  });

  it("drops the command when the menu closes during the blink", () => {
    const onRun = vi.fn();
    render(<RowMenu onRun={onRun} />);
    vi.useFakeTimers();
    fireEvent.click(row("One"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(row("One")).not.toHaveAttribute(MENU_BLINK_ATTRIBUTE);
    advance(MOTION_MENU_BLINK_MS * 2);
    expect(onRun).not.toHaveBeenCalled();
  });

  it("drops the command when the menu goes away during the blink", () => {
    const onRun = vi.fn();
    const { unmount } = render(<RowMenu onRun={onRun} />);
    vi.useFakeTimers();
    fireEvent.click(row("One"));
    unmount();
    advance(MOTION_MENU_BLINK_MS * 2);
    expect(onRun).not.toHaveBeenCalled();
  });
});

// The highlight is a utility of Tailwind's layer: the pointer's
// (`hover:state-active`), the keyboard's (`focus:state-active`) and the
// active row's (`state-active`). An unlayered rule wins over every layered
// one whatever its selector, so the blink puts out each of them.
it("puts the highlight out from an unlayered rule", () => {
  const css = readFileSync("src/styles/global.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = /\[data-menu-blink\]\s*\{\s*background-image:\s*none;\s*\}/.exec(css);
  expect(rule).not.toBeNull();
  const before = css.slice(0, rule?.index ?? 0);
  const depth = (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length;
  expect(depth).toBe(0);
  expect(MENU_BLINK_ATTRIBUTE).toBe("data-menu-blink");
});
