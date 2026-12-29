import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { SpaceEntry } from "@/types";
import { NavSearch } from "./NavSearch";
import type { Spaces } from "./useSpaces";

const space = (name: string): SpaceEntry => ({ path: `/${name}`, name, vault_id: name, available: true, current: false });

function setUp() {
  const onChoose = vi.fn();
  const list = { spaces: [space("Notes"), space("Nova")] } as unknown as Spaces;
  render(<NavSearch list={list} onChoose={onChoose}><p>The navigation</p></NavSearch>);
  const field = screen.getByRole("combobox", { name: "Search settings" });
  return {
    field,
    onChoose,
    type: (value: string) => fireEvent.change(field, { target: { value } }),
    press: (key: string) => fireEvent.keyDown(field, { key }),
    lit: () => screen.getByRole("option", { selected: true }),
  };
}

it("walks the results by the arrows from the field and opens the lit one", () => {
  const { field, onChoose, type, press, lit } = setUp();
  type("no");
  expect(screen.queryByText("The navigation")).not.toBeInTheDocument();
  expect(lit()).toHaveTextContent("Notes");
  expect(field).toHaveAttribute("aria-activedescendant", lit().id);
  press("ArrowUp");
  expect(lit()).toHaveTextContent("Notes");
  press("ArrowDown");
  expect(lit()).toHaveTextContent("Nova");
  press("Enter");
  expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ page: { kind: "space", key: "Nova" } }));
  // A new question starts at its first answer.
  type("not");
  expect(lit()).toHaveTextContent("Notes");
});

it("gives the navigation back by Escape and by the cross", () => {
  const { field, type, press } = setUp();
  type("zzz");
  expect(screen.getByText("No results")).toBeInTheDocument();
  press("Escape");
  expect(screen.getByText("The navigation")).toBeInTheDocument();
  type("theme");
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByText("The navigation")).toBeInTheDocument();
  expect(field).toHaveValue("");
  expect(field).toHaveFocus();
});
