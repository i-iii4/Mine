// What a menu described as data measures (SPEC_MENU_WINDOW.md, МО28).
//
// A menu opened in the menu panel is placed by the backend the moment a page
// asks (src-tauri/src/menu_panel/geometry.rs): it needs the menu's size
// then, before the panel's page has drawn the menu. The size follows from
// the description alone (`MenuSpec`, src-tauri/src/menu_panel/spec.rs), as
// the menu's surface lays its entries out: every row 32 px, every separator
// 9 px, the surface's inset and border round them; a menu of actions is as
// wide as its longest row, a list under a search field has its role's width. A
// widget whose height changes while the menu is open counts at its largest:
// the panel's frame is set once for an opening and must hold the menu
// whatever it grows to. The browser check of the panel's page holds the
// count to the menu drawn (scripts/menu-panel-audit.mjs), and the constants
// the backend shares are held to its file by the tests.

import { MENU_LIST_PADDING_Y_PX, MENU_MAX_VISIBLE_ROWS, MENU_ROW_HEIGHT_PX as MENU_ROW_HEIGHTS_PX } from "@/components/QuantizedMenuScrollArea";
import type { MenuAction, MenuEntry, MenuPanelSize, MenuSpec, MenuWidget, MenuWidthRole, SubmenuSize } from "@/types";

/** The width of a list under a search field, by its role (global.css,
 *  `[data-floating-menu]`). */
export const MENU_LIST_WIDTH_PX: Record<Exclude<MenuWidthRole, "action">, number> = { list: 240, search: 300 };
/** A menu of actions is as wide as its longest row, between these. */
export const MENU_ACTION_MIN_WIDTH_PX = 160;
export const MENU_ACTION_MAX_WIDTH_PX = 240;

/** What a row holds beside its words: `px-plate` on both sides, a 13 px sign
 *  (an icon, a check, a submenu's arrow) and the `gap-2` between them. */
const MENU_ROW_PADDING_X_PX = 8;
const MENU_ROW_SIGN_PX = 13;
const MENU_ROW_GAP_PX = 8;

/** A menu row: `min-h-row`, `--spacing-row`. */
export const MENU_ROW_HEIGHT_PX = MENU_ROW_HEIGHTS_PX.default;
/** A separator: one pixel and `my-surface` above and below it. */
export const MENU_SEPARATOR_HEIGHT_PX = 1 + 2 * 4;
/** The surface's inset (`p-surface`) and border round the rows. */
export const MENU_SURFACE_INSET_PX = 4;
export const MENU_BORDER_PX = 1;

/** The field of a menu's search (`SearchMenuInput`): the field 32 px, the
 *  surface's inset above and below it, the line under it. */
export const MENU_SEARCH_FIELD_HEIGHT_PX = 2 * MENU_SURFACE_INSET_PX + 32 + 1;

/** A command's row with a second line of text: two lines of `text-base`,
 *  20 px each (global.css, `--text-base--line-height`), taller than the
 *  row's least height. */
export const MENU_DETAIL_ROW_HEIGHT_PX = 2 * 20;

/** A caption or a line of text with no action: `text-sm`, 16 px a line, with
 *  `py-1.5` above and below. A caption is one line, a note wraps. */
const MENU_TEXT_HEIGHT_PX = 16;
export const MENU_TEXT_LINE_HEIGHT_PX = MENU_TEXT_HEIGHT_PX + 2 * 6;

/** A collection picker at its tallest: the search field and a list of the
 *  most rows a menu's list shows, with the list's own inset. A typed name's
 *  refusal shows over a list of one row, and is lower than this; the words
 *  of an element that could not be made stand under the list, which gives them
 *  its rows (`QuantizedMenuScrollArea` counts what stands beside it). */
export const COLLECTION_PICKER_MAX_HEIGHT_PX =
  MENU_SEARCH_FIELD_HEIGHT_PX + MENU_MAX_VISIBLE_ROWS * MENU_ROW_HEIGHT_PX + MENU_LIST_PADDING_Y_PX;

/** The list of spaces at its tallest: the search field, a list of the most
 *  rows a menu's list shows with the surface's inset (8 px), and the pinned
 *  actions in two groups, each under a line and inside the surface's inset:
 *  Reveal in Finder with Copy Path, and Add space. */
export const SPACE_LIST_MAX_HEIGHT_PX =
  MENU_SEARCH_FIELD_HEIGHT_PX
  + MENU_MAX_VISIBLE_ROWS * MENU_ROW_HEIGHT_PX + MENU_LIST_PADDING_Y_PX
  + 2 * (1 + 2 * MENU_SURFACE_INSET_PX) + 3 * MENU_ROW_HEIGHT_PX;

/**
 * The clear field the panel keeps round the menu and its submenu: the page
 * draws the menu's shadow (`shadow-md`, the menu's own on a page), and the
 * panel's edge must not cut it. The shadow reaches 9 px below a surface, 5 px
 * to its sides and 1 px above it (Tailwind's `--shadow-md`, its widest layer
 * `0 4px 6px -1px`); the test reads the token and holds the field to it.
 * Radix in the panel keeps this far from the panel's edges.
 */
export const MENU_SHADOW_FIELD_PX = 12;

/** The height of a widget at its largest. */
function widgetHeight(widget: MenuWidget): number {
  switch (widget.kind) {
    case "collection_picker":
    case "batch_collection_picker":
    case "new_element_picker":
      return COLLECTION_PICKER_MAX_HEIGHT_PX;
    case "space_list":
      return SPACE_LIST_MAX_HEIGHT_PX;
  }
}

function entryHeight(entry: MenuEntry, menuWidth: number): number {
  switch (entry.kind) {
    case "item":
      return entry.detail === null ? MENU_ROW_HEIGHT_PX : MENU_DETAIL_ROW_HEIGHT_PX;
    case "submenu":
    case "checkbox":
      return MENU_ROW_HEIGHT_PX;
    case "radio":
      return entry.options.length * MENU_ROW_HEIGHT_PX;
    case "separator":
      return MENU_SEPARATOR_HEIGHT_PX;
    case "caption":
      return MENU_TEXT_LINE_HEIGHT_PX;
    case "note":
      return MENU_TEXT_LINE_HEIGHT_PX + (noteLines(entry.text, menuWidth) - 1) * MENU_TEXT_HEIGHT_PX;
    case "widget":
      return widgetHeight(entry.widget);
  }
}

/** What stands between a surface's edge and its entries: the border, and
 *  the surface's inset round a menu of commands. A list under a search field
 *  fills its surface to the border. */
function surfaceInset(role: MenuWidthRole): number {
  return role === "action" ? MENU_BORDER_PX + MENU_SURFACE_INSET_PX : MENU_BORDER_PX;
}

type MenuItemEntry = Extract<MenuEntry, { kind: "item" }>;

/** A command's row: an ordinary one that closes its menu, but for what
 *  `more` says of it. */
export function menuItem(
  id: string,
  label: string,
  more: Partial<Pick<MenuItemEntry, "icon" | "variant" | "truncate" | "disabled" | "stays_open" | "detail">> = {},
): MenuItemEntry {
  return {
    kind: "item",
    id,
    label,
    icon: more.icon ?? null,
    variant: more.variant ?? "default",
    truncate: more.truncate ?? false,
    disabled: more.disabled ?? false,
    stays_open: more.stays_open ?? false,
    detail: more.detail ?? null,
  };
}

/**
 * What a menu does with a thing's file on disk: show it, take its path, copy
 * it to another space, rename it. One group, one order and the same icons in
 * every menu that has them (SPEC_MENU_WINDOW.md, 2.3): the more a command
 * changes, the lower it stands. `Copy Path` goes to the clipboard and stands
 * here all the same: it carries nothing of the thing itself, only where its
 * file is.
 */
export function fileCommands(
  renameLabel: string,
  { copyToSpace = null, revealDisabled = false, copyPath = true }: { copyToSpace?: MenuEntry | null; revealDisabled?: boolean; copyPath?: boolean } = {},
): MenuEntry[] {
  return [
    menuItem("reveal", "Reveal in Finder", { icon: "folder_open", disabled: revealDisabled }),
    ...(copyPath ? [menuItem("copy-path", "Copy Path", { icon: "copy" })] : []),
    ...(copyToSpace !== null ? [copyToSpace] : []),
    menuItem("rename", renameLabel, { icon: "pencil" }),
  ];
}

type MenuSubmenuEntry = Extract<MenuEntry, { kind: "submenu" }>;

/** A row that opens `content` beside it. */
export function menuSubmenu(
  id: string,
  label: string,
  content: MenuSpec,
  more: Partial<Pick<MenuSubmenuEntry, "icon">> = {},
): MenuSubmenuEntry {
  return { kind: "submenu", id, label, icon: more.icon ?? null, content };
}

/** A menu's entries out of its groups: a separator between two groups, and
 *  no trace of a group with nothing in it (SPEC_MENU_WINDOW.md, 2.3). */
export function menuGroups(...groups: readonly (readonly MenuEntry[])[]): MenuEntry[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index): MenuEntry[] => (index === 0 ? [...group] : [{ kind: "separator" }, ...group]));
}

/** The group of the entry at `index`: what stands with it between two
 *  separators. */
export function menuGroupOf(entries: readonly MenuEntry[], index: number): MenuEntry[] {
  const kinds = entries.map((entry) => entry.kind);
  const end = kinds.indexOf("separator", index);
  return entries.slice(kinds.lastIndexOf("separator", index) + 1, end === -1 ? undefined : end);
}

/** Whether the rows beside the entry at `index` have an icon: only then the
 *  group's rows keep a place for one before their labels (Apple HIG, Menus;
 *  SPEC_MENU_WINDOW.md, 2.3). */
export function menuGroupHasIcons(entries: readonly MenuEntry[], index: number): boolean {
  return menuGroupOf(entries, index).some((entry) => (entry.kind === "item" || entry.kind === "submenu") && entry.icon !== null);
}

/** The entry `id` of `spec` or of a submenu of it, or null. */
function entryOf(spec: MenuSpec, id: string): MenuEntry | null {
  for (const entry of spec.entries) {
    if ("id" in entry && entry.id === id) return entry;
    if (entry.kind === "submenu") {
      const inner = entryOf(entry.content, id);
      if (inner !== null) return inner;
    }
  }
  return null;
}

/**
 * Whether the choice `action` made in the menu `spec` closes the menu
 * (SPEC_MENU_WINDOW.md, МО24): a command does unless its row keeps the menu
 * open, a choice of a value does when its group says so, a switch never
 * does, and a widget's asking does where the asking itself ends the menu.
 */
export function menuActionCloses(spec: MenuSpec, action: MenuAction): boolean {
  if (action.kind === "run") {
    const entry = entryOf(spec, action.id);
    return !(entry?.kind === "item" && entry.stays_open);
  }
  if (action.kind === "choose") {
    const entry = entryOf(spec, action.id);
    return entry?.kind === "radio" && entry.closes;
  }
  if (action.kind === "widget") {
    // The list of spaces: going to a space, the question about taking one
    // off the list and the three pinned actions end the menu; showing a
    // space's folder leaves it for the next folder. A new element's collection
    // leaves it for the element being made: the source closes the menu once
    // the element is made, or says in it why the element could not be.
    switch (action.action.kind) {
      case "switch_space":
      case "forget_space":
      case "reveal_current_space":
      case "copy_current_space_path":
      case "add_space":
        return true;
      default:
        return false;
    }
  }
  return false;
}

let measurer: CanvasRenderingContext2D | null = null;

/** Text of a menu by its size and font: a row's, a caption's, a note's. */
type MenuText = "row" | "caption" | "note";

/** Measures words as the page draws them in a menu. */
function wordsMeasure(): (words: string, text?: MenuText) => number {
  measurer ??= document.createElement("canvas").getContext("2d");
  const canvas = measurer;
  if (canvas === null) return () => 0;
  const page = getComputedStyle(document.body);
  const font = (size: number, family: string) => `${size}px ${page.getPropertyValue(family).trim() || "system-ui"}`;
  const fonts: Record<MenuText, string> = {
    row: font(13, "--font-sans"),
    caption: font(12, "--font-mono"),
    note: font(12, "--font-sans"),
  };
  return (words, text = "row") => {
    canvas.font = fonts[text];
    return canvas.measureText(words).width;
  };
}

/** The lines a note takes in a menu `menuWidth` wide. */
function noteLines(text: string, menuWidth: number): number {
  const measure = wordsMeasure();
  const room = menuWidth - 2 * (surfaceInset("action") + MENU_ROW_PADDING_X_PX);
  let lines = 1;
  let line = "";
  for (const word of text.split(" ")) {
    const longer = line === "" ? word : `${line} ${word}`;
    if (line !== "" && measure(longer, "note") > room) {
      lines += 1;
      line = word;
    } else {
      line = longer;
    }
  }
  return lines;
}

/** The width of the entry at `index`, its padding in; none for what takes the
 *  menu's width as it is. */
function entryWidth(entries: readonly MenuEntry[], index: number, measure: ReturnType<typeof wordsMeasure>): number {
  const entry = entries[index]!;
  const row = (words: number, signs: number) => 2 * MENU_ROW_PADDING_X_PX + words + signs * (MENU_ROW_SIGN_PX + MENU_ROW_GAP_PX);
  switch (entry.kind) {
    case "item":
      return row(
        Math.max(measure(entry.label), entry.detail === null ? 0 : measure(entry.detail)),
        menuGroupHasIcons(entries, index) ? 1 : 0,
      );
    case "submenu":
      return row(measure(entry.label), menuGroupHasIcons(entries, index) ? 2 : 1);
    case "checkbox":
      return row(measure(entry.label), 1);
    case "radio":
      return row(Math.max(0, ...entry.options.map(({ label }) => measure(label))), 1);
    case "caption":
      return row(measure(entry.text, "caption"), 0);
    case "separator":
    case "note":
    case "widget":
      return 0;
  }
}

/** The width of the menu `spec` describes, in whole pixels: a list's by its
 *  role, a menu of actions' by its longest row. */
export function menuSpecWidth(spec: MenuSpec): number {
  if (spec.role !== "action") return MENU_LIST_WIDTH_PX[spec.role];
  const measure = wordsMeasure();
  const longest = Math.max(0, ...spec.entries.map((_, index) => entryWidth(spec.entries, index, measure)));
  return Math.min(MENU_ACTION_MAX_WIDTH_PX, Math.max(MENU_ACTION_MIN_WIDTH_PX, Math.ceil(longest + 2 * surfaceInset(spec.role))));
}

export interface MenuSpecSize {
  /** The menu at its largest. */
  size: MenuPanelSize;
  /** Each of its submenus at its largest, and how far below the menu's top
   *  the row it opens off starts. */
  submenus: SubmenuSize[];
}

/** The size of the menu `spec` describes, as its surface lays it out. */
export function menuSpecSize(spec: MenuSpec): MenuSpecSize {
  const inset = surfaceInset(spec.role);
  const width = menuSpecWidth(spec);
  const submenus: SubmenuSize[] = [];
  let top = inset;
  for (const entry of spec.entries) {
    if (entry.kind === "submenu") {
      const { size } = menuSpecSize(entry.content);
      submenus.push({ row_top: top, width: size.width, height: size.height });
    }
    top += entryHeight(entry, width);
  }
  return { size: { width, height: top + inset }, submenus };
}
