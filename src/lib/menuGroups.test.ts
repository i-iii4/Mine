// Every menu's groups, in every state a menu can be in (SPEC_MENU_WINDOW.md,
// 2.3): a group's rows all have icons or none has, and a separator stands
// only between two groups.

import { describe, expect, it } from "vitest";
import { tabMenuSpec } from "@/tabbar/barMenus";
import type { MenuEntry, MenuSpec } from "@/types";
import { collectionRowSpec } from "./collectionRowMenu";
import { elementMenuSpec } from "./elementMenuEntries";
import { groupSelectionSpec } from "./groupSelectionMenu";
import { menuGroupHasIcons, menuGroupOf, menuGroups, menuItem } from "./menuSpec";
import { mediaAssetSpec, sourceVideoSpec } from "./openElementMenus";

const YES_NO = [true, false];
const NOTE = { text: "Downloading from iCloud", tone: "waiting" } as const;
const SPACES = [{ vaultId: "v2", name: "Work" }];
const TABLE = [
  { id: "insert-row-below", label: "Insert Row Below", destructive: false, separatorBefore: false },
  { id: "delete-row", label: "Delete Row", destructive: true, separatorBefore: true },
  { id: "edit-as-markdown", label: "Edit as Markdown", destructive: false, separatorBefore: true },
];

function everyMenu(): [string, MenuSpec][] {
  const menus: [string, MenuSpec][] = [
    ["a tab", tabMenuSpec(1, 3)],
  ];
  const elementPicker = { element: "element", selected: [], tags: [], currentTag: null };
  for (const hasUrl of YES_NO) for (const hasText of YES_NO) for (const hasMedia of YES_NO) for (const note of YES_NO)
    for (const spaces of YES_NO) for (const opensElsewhere of YES_NO) for (const inCollection of YES_NO) for (const table of YES_NO) {
      const state = { hasUrl, hasText, hasMedia, opensElsewhere };
      menus.push([`an element ${JSON.stringify({ ...state, note, spaces, inCollection, table })}`, elementMenuSpec({
        ...state,
        copyNote: note ? NOTE : null,
        spaces: spaces ? SPACES : [],
        disconnectFrom: inCollection ? "Web" : null,
        tableCommands: table ? TABLE : [],
        picker: elementPicker,
      })]);
    }
  for (const count of [1, 2]) for (const inCollection of YES_NO) for (const failed of YES_NO) for (const spaces of YES_NO) for (const opensElsewhere of YES_NO) {
    menus.push([`a selection ${JSON.stringify({ count, inCollection, failed, spaces, opensElsewhere })}`, groupSelectionSpec({
      count,
      inCollection,
      error: failed ? "The index is busy." : null,
      picker: { elements: ["one"], tags: [], lookup: new Map() },
      spaces: spaces ? SPACES : [],
      opensElsewhere,
    })]);
  }
  for (const yes of YES_NO) {
    menus.push([`a media file, a note ${yes}`, mediaAssetSpec({ tags: [], currentTag: null, copyNote: yes ? NOTE : null })]);
    menus.push([`a video, downloading ${yes}`, sourceVideoSpec({ downloading: yes })]);
    for (const opensElsewhere of YES_NO) menus.push([`a collection ${yes} ${opensElsewhere}`, collectionRowSpec({ pageFound: yes, opensElsewhere })]);
  }
  // A submenu's rows are a menu too.
  return menus.flatMap(([name, spec]): [string, MenuSpec][] => [
    [name, spec],
    ...spec.entries.flatMap((entry): [string, MenuSpec][] => (entry.kind === "submenu" ? [[`${name}, ${entry.label}`, entry.content]] : [])),
  ]);
}

const withIcon = (entries: readonly MenuEntry[]) => entries.flatMap((entry) => (entry.kind === "item" || entry.kind === "submenu" ? [entry.icon !== null] : []));

describe("the groups of every menu", () => {
  it("have icons on all their rows or on none", () => {
    const mixed = everyMenu().filter(([, { entries }]) =>
      entries.some((_, index) => new Set(withIcon(menuGroupOf(entries, index))).size > 1));
    expect(mixed.map(([name]) => name)).toEqual([]);
  });

  it("draw one command alike in every menu", () => {
    const icons = new Map<string, Set<string>>();
    for (const [, { entries }] of everyMenu()) for (const entry of entries) {
      if (entry.kind !== "item" && entry.kind !== "submenu") continue;
      icons.set(entry.label, (icons.get(entry.label) ?? new Set()).add(entry.icon ?? "none"));
    }
    expect([...icons].filter(([, drawn]) => drawn.size > 1).map(([label]) => label)).toEqual([]);
  });

  // A group is what its commands do, not the first word of their labels
  // (user's decision of 29.12.2026).
  it("keep what goes to the clipboard apart from what makes files, and without icons", () => {
    const clipboard = new Set(["copy-markdown", "copy-media", "copy-link"]);
    let seen = 0;
    for (const [name, { entries }] of everyMenu()) {
      const index = entries.findIndex((entry) => entry.kind === "item" && clipboard.has(entry.id));
      if (index === -1) continue;
      seen += 1;
      const group = menuGroupOf(entries, index);
      expect(group.some((entry) => "id" in entry && ["copy-to-space", "copy-path", "rename", "reveal", "download"].includes(entry.id)), name).toBe(false);
      expect(withIcon(group), name).not.toContain(true);
    }
    expect(seen).toBeGreaterThan(0);
  });

  // What acts on the file on disk is one group, in one order: the more a
  // command changes, the lower it stands (user's decision of 29.12.2026).
  it("keep the commands of a file together, showing it first and renaming it last", () => {
    for (const [name, { entries }] of everyMenu()) {
      const index = entries.findIndex((entry) => entry.kind === "item" && entry.id === "reveal");
      if (index === -1) continue;
      const ids = menuGroupOf(entries, index).map((entry) => ("id" in entry ? entry.id : entry.kind));
      expect(["reveal,copy-path,copy-to-space,rename", "reveal,copy-path,rename", "reveal,rename"], name).toContain(ids.join());
    }
  });

  it("have a separator between them, and none at an end or beside another", () => {
    const loose = everyMenu().filter(([, { entries }]) => entries.some((entry, index) =>
      entry.kind === "separator" && (index === 0 || index === entries.length - 1 || entries[index + 1]?.kind === "separator")));
    expect(loose.map(([name]) => name)).toEqual([]);
  });

  it("end with what deletes, alone in its group", () => {
    for (const [name, { entries }] of everyMenu()) {
      const index = entries.findIndex((entry) => entry.kind === "item" && entry.id.startsWith("delete") && entry.variant === "destructive");
      if (index === -1) continue;
      expect(menuGroupOf(entries, index), name).toHaveLength(1);
      expect(entries.slice(index + 1).filter((entry) => entry.kind === "item" || entry.kind === "submenu"), name).toEqual([]);
    }
  });
});

describe("menuGroups", () => {
  it("leaves no trace of an empty group", () => {
    const [one, two] = [menuItem("one", "One"), menuItem("two", "Two", { icon: "plus" })];
    expect(menuGroups([], [one], [], [two], [])).toEqual([one, { kind: "separator" }, two]);
    expect(menuGroups([], [])).toEqual([]);
  });

  it("tells each row whether its own group has icons", () => {
    const entries = menuGroups([menuItem("one", "One")], [menuItem("two", "Two", { icon: "plus" }), menuItem("three", "Three")]);
    expect([0, 2, 3].map((index) => menuGroupHasIcons(entries, index))).toEqual([false, true, true]);
  });
});
