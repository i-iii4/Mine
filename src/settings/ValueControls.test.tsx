import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { FoundSettingContext } from "./foundSetting";
import { ChoiceRow, FolderRow, SwitchRow } from "./ValueControls";

const OPTIONS = [{ value: 16, label: "16" }, { value: 32, label: "32" }];

it("shows every value and which is in force, and gives the one pressed", async () => {
  const onChoose = vi.fn();
  render(<ChoiceRow setting="spacing" options={OPTIONS} value={32} onChoose={onChoose} />);
  const pill = within(screen.getByRole("tablist", { name: "Spacing" }));
  expect(pill.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["16", "32"]);
  expect(pill.getByRole("tab", { selected: true })).toHaveTextContent("32");
  await userEvent.click(pill.getByRole("tab", { name: "16" }));
  // The number itself, not the pill's word for it.
  expect(onChoose).toHaveBeenCalledExactlyOnceWith(16);
});

it("switches by the setting's name as by the switch", async () => {
  const onChange = vi.fn();
  render(<SwitchRow setting="bottomBar" on onChange={onChange} />);
  expect(screen.getByRole("switch", { name: "Bottom bar" })).toBeChecked();
  await userEvent.click(screen.getByText("Bottom bar"));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(false);
});

it("asks for a folder on a press of its name", () => {
  const onPress = vi.fn();
  render(<FolderRow label="Media" folder="Files" disabled={false} onPress={onPress} />);
  fireEvent.click(screen.getByRole("button", { name: "Media: Files" }));
  expect(onPress).toHaveBeenCalledOnce();
});

it("brings the row the search led to into view, one that comes later too", () => {
  const seen = vi.fn();
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { seen(this.getAttribute("data-setting")); };
  const target = { setting: "bottomBar" };
  const page = (rows: boolean) => (
    <FoundSettingContext value={target}>
      {rows && <SwitchRow setting="bottomBar" on onChange={() => {}} />}
      {rows && <FolderRow label="Media" folder="Files" disabled={false} onPress={() => {}} />}
    </FoundSettingContext>
  );
  const { rerender } = render(page(false));
  expect(seen).not.toHaveBeenCalled();
  rerender(page(true));
  expect(seen.mock.calls).toEqual([["bottomBar"]]);
  expect(document.querySelectorAll("[data-found]")).toHaveLength(1);
});
