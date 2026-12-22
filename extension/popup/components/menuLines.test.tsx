import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MenuSpecView, menuSurfaceClass } from "@/components/MenuSpecView";
import { SearchMenuInput } from "@/components/SearchMenuInput";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { elementConnectSpec } from "@/lib/elementMenuEntries";
import { groupConnectSpec, groupSelectionSpec } from "@/lib/groupSelectionMenu";
import { newElementSpec } from "@/lib/openElementMenus";
import type { MenuSpec } from "@/types";
import { VaultSelect } from "./VaultSelect";

// Every line drawn inside a menu, in the app and in the clipper, is one: its
// colour is the token `menu-line` (SPEC_GLASS_MENUS.md, ГМ9). A line is known
// here by the class that draws it, a border or a strip, whatever its element
// is called; what the styles make of it the two audits read in a browser
// (glass-menu-audit.mjs, menu-panel-audit.mjs).

const BORDER = /^border(-[trblxyse])?(-\d+)?$/;
const BORDER_COLOR = /^border-(?!none$|solid$|dashed$|[trblxyse]$|\d+$)/;
const STRIP = /^(h|w|size)-(px|0\.5)$/;

/** The lines inside every open menu surface: each one's classes and the
 *  colour it names. The frame of a button or a field is that control's. */
function linesOnPage() {
  return Array.from(document.querySelectorAll("[data-floating-menu] *")).flatMap((node) => {
    if (node.closest("button, input, textarea, svg") !== null) return [];
    const classes = (node.getAttribute("class") ?? "").split(/\s+/);
    const named = classes.some((name) => BORDER.test(name)) ? classes.filter((name) => BORDER_COLOR.test(name))
      : classes.some((name) => STRIP.test(name)) ? classes.filter((name) => name.startsWith("bg-"))
      : null;
    return named === null ? [] : [named.map((name) => name.replace(/^(border|bg)-/, "")).join(" ")];
  });
}

const TAGS = [{ tag: "Web", count: 1 }, { tag: "Read", count: 2 }];
const GROUP = { elements: ["one", "two"], tags: TAGS, lookup: new Map([["one", ["Web"]], ["two", ["Web"]]]) };
const MENUS: readonly (readonly [string, number, MenuSpec])[] = [
  ["the menu of a selection", 1, groupSelectionSpec({ count: 2, inCollection: true, error: null, picker: GROUP })],
  ["an element's Connect", 1, elementConnectSpec({ element: "one", selected: ["Web"], tags: TAGS, currentTag: "Web" })],
  ["a selection's Connect", 1, groupConnectSpec(GROUP)],
  ["a new element's collections", 1, newElementSpec(TAGS, "Web")],
  ["the space menu", 2, {
    role: "search",
    entries: [{
      kind: "widget",
      id: "spaces",
      widget: { kind: "space_list", spaces: [{ path: "/a", name: "A", tab: false }], unavailable: [{ path: "/b", name: "B", tab: false }], tabs: true },
    }],
  }],
];

describe("the lines of a menu (ГМ9)", () => {
  afterEach(cleanup);

  for (const [name, count, spec] of MENUS) {
    it(`${name}: each takes the menu's line`, () => {
      render(
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent widthRole={spec.role} className={menuSurfaceClass(spec.role)}>
            <MenuSpecView spec={spec} dispatch={() => Promise.resolve({ kind: "done" })} open />
          </DropdownMenuContent>
        </DropdownMenu>,
      );
      expect(linesOnPage()).toEqual(Array.from({ length: count }, () => "menu-line"));
    });
  }

  it("the search field keeps the menu's line under its caller's classes", () => {
    render(<div data-floating-menu><SearchMenuInput aria-label="Search" wrapperClassName="p-0" /></div>);
    expect(linesOnPage()).toEqual(["menu-line"]);
  });

  it("the clipper's space menu: each takes the menu's line", async () => {
    render(<VaultSelect value="/a" options={["/a", "/b"]} onChange={vi.fn()} onReveal={vi.fn()} onAddSpace={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: /Switch space/ });
    fireEvent.pointerDown(trigger, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(trigger, { button: 0, pointerId: 1 });
    fireEvent.click(trigger, { detail: 1 });
    await screen.findByRole("menuitem", { name: "b" });
    expect(linesOnPage()).toEqual(["menu-line", "menu-line"]);
  });
});
