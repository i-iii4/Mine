import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ChromeNameField } from "@/components/ChromeNameField";
import { PanelSection } from "@/components/PanelSection";
import { Checkbox } from "@/components/ui/checkbox";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PageStepsContext } from "./pageHistory";
import { SettingsNav } from "./SettingsNav";
import { SettingsGroup, SettingsPage } from "./SettingsPage";
import type { Spaces } from "./useSpaces";

it("names a page as the navigation does", () => {
  render(<SettingsPage title="General"><p>Row</p></SettingsPage>);
  expect(screen.getByRole("main", { name: "General" })).toBeInTheDocument();
});

it("names the page as the main window's top row names a collection, over a line", () => {
  render(
    <>
      <ChromeNameField name="Notes" title="Notes" fieldLabel="Rename collection" save={vi.fn()} reasonOf={String} resetKey="Notes" marker="place" />
      <SettingsPage title="General"><SettingsGroup heading="Storage"><p>Row</p></SettingsGroup></SettingsPage>
    </>,
  );
  const title = screen.getByRole("heading", { level: 1, name: "General" });
  const type = (node: Element) => [...node.classList].filter((name) => /^(font-(?!normal)|text-|leading-)/.test(name));
  expect(type(title)).toEqual(type(screen.getByText("Notes")));
  // The row stands over what scrolls, and its line closes it.
  const row = title.closest("header.chrome-row")!;
  expect(row.nextElementSibling).toHaveAttribute("data-chrome-divider");
  expect(row.contains(screen.getByRole("heading", { name: "Storage" }))).toBe(false);
  // The row is painted as the main window's (global.css, «The top row's surface»).
  expect(screen.getByRole("heading", { level: 1 }).closest("header")).toHaveAttribute("data-top-row-surface", "");
});

it("puts back and forward before the name, dimmed where there is nowhere to go", () => {
  const back = vi.fn();
  render(
    <PageStepsContext value={{ back, forward: null }}><SettingsPage title="General"><p>Row</p></SettingsPage></PageStepsContext>,
  );
  const row = screen.getByRole("heading", { level: 1 }).closest("header")!;
  expect([...row.querySelectorAll("button, h1")].map((node) => node.getAttribute("aria-label") ?? node.textContent))
    .toEqual(["Back", "Forward", "General"]);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(back).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled();
});

it("stands a group on the box the open element's panel stands on, its name over it", () => {
  render(<><PanelSection data-testid="panel" /><SettingsGroup heading="Feed"><p>Row</p></SettingsGroup></>);
  const surface = (box: Element) => [...box.classList].filter((name) => !name.startsWith("p-"));
  const group = screen.getByRole("region", { name: "Feed" }).querySelector("section")!;
  expect(surface(group)).toEqual(surface(screen.getByTestId("panel")));
  expect(group.contains(screen.getByRole("heading", { name: "Feed" }))).toBe(false);
});

it("marks the page shown and no other", () => {
  const list = { spaces: [], openIds: new Set(), error: null, add: vi.fn(), move: vi.fn() } as unknown as Spaces;
  const onChoose = vi.fn();
  render(<TooltipProvider><SettingsNav page={{ kind: "shortcuts" }} list={list} onChoose={onChoose} onFind={vi.fn()} /></TooltipProvider>);
  expect(screen.getByRole("button", { current: true })).toHaveTextContent("Shortcuts");
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  expect(onChoose).toHaveBeenCalledWith({ kind: "general" });
});

it("is as wide as the glass the backend lays under it", () => {
  const width = /SETTINGS_NAV_WIDTH: f64 = ([\d.]+);/.exec(readFileSync("src-tauri/src/commands/settings.rs", "utf8"))![1];
  expect(readFileSync("src/settings/SettingsNav.tsx", "utf8")).toContain(`w-[${Number(width)}px]`);
});

it("marks some of the files with a dash and all of them with a tick", () => {
  const shown = (box: Element) => [...box.querySelectorAll("svg")]
    .find((icon) => (box.getAttribute("data-state") === "indeterminate") !== icon.classList.contains("lucide-check"));
  const { rerender } = render(<Checkbox checked="indeterminate" />);
  expect(shown(screen.getByRole("checkbox"))).toHaveClass("lucide-minus");
  rerender(<Checkbox checked />);
  expect(shown(screen.getByRole("checkbox"))).toHaveClass("lucide-check");
});
