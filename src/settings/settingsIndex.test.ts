import { expect, it } from "vitest";
import type { SpaceEntry } from "@/types";
import { searchSettings } from "./settingsIndex";

const space = (name: string, extra: Partial<SpaceEntry> = {}): SpaceEntry =>
  ({ path: `/${name}`, name, vault_id: name, available: true, current: false, ...extra });
const spaces = [space("Notes"), space("Material", { current: true })];
const found = (query: string, listed = spaces) => {
  const results = searchSettings(query, listed);
  return results && [
    ...results.pages.map(({ label }) => label),
    ...results.groups.flatMap(({ heading, results: rows }) => rows.map(({ label }) => `${heading}: ${label}`)),
  ];
};

it("finds a setting by its name, by its values and by what a person calls it", () => {
  expect(found("mot")).toEqual(["General: Motion"]);
  expect(found("dark")).toEqual(["General: Theme"]);
  // The width has its own row only while elements open in Peek: the search
  // leads to the choice above it.
  expect(found("peek width")).toEqual(["General: Open elements in"]);
  // A name that says it comes before a word that stands for it.
  expect(found("folder")).toEqual(["Material: Folder", "Material: New files go to"]);
});

it("finds a page by its name, and only the start of a word", () => {
  expect(found("gene")).toEqual(["General"]);
  expect(found("Material")).toEqual(["Material"]);
  expect(found("eneral")).toEqual([]);
});

it("finds a command by its name and by its keys, as signs and as words", () => {
  expect(found("copy path")).toContain("Shortcuts: Copy path");
  for (const query of ["cmd+f", "⌘F", "find cmd"]) expect(found(query)).toContain("Shortcuts: Find elements");
  expect(found("control+tab")).toContain("Shortcuts: Show Next Tab");
});

it("offers the settings of the space the asking tab shows, and none of one that is not there", () => {
  expect(found("unused")).toEqual(["Material: Unused media"]);
  expect(found("unused", [space("Material", { available: false })])).toEqual([]);
  // A folder the app has not read yet has no folders to choose.
  expect(found("new files", [space("Material", { vault_id: null })])).toEqual([]);
});

it("finds nothing to say about an empty question", () => {
  expect(found("  ")).toBeNull();
});
