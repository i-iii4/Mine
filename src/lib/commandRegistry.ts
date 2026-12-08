/// The single source for every keyboard command: its binding, its name, and
/// the context it belongs to. The bottom bar, the Shortcuts settings section
/// and the keydown handlers all read from here, so a combo cannot drift
/// between the place that shows it and the place that implements it.
///
/// Bindings are data (`CommandBinding`), not hand-written matchers: the label
/// and the match derive from the same record, which is what makes rebinding
/// possible at all.

import {
  bindingLabel,
  bindingMatches,
  gestureBindings,
  gestureLabel,
  type CommandBinding,
  type CommandGesture,
} from "./commandBinding";

export type CommandContext = "global" | "feed" | "element" | "selection" | "sidebar" | "related";

export const COMMAND_CONTEXT_TITLES: Record<CommandContext, string> = {
  global: "Global",
  feed: "Feed",
  element: "Element",
  selection: "Selection",
  sidebar: "Sidebar",
  related: "Related",
};

export interface CommandDefinition {
  id: string;
  name: string;
  context: CommandContext;
  /// The chord, when the command has one.
  binding?: CommandBinding;
  /// A family of keys rather than a chord — shown, never matched, never bound.
  gesture?: CommandGesture;
  /// Why a command cannot be rebound, or absent when it can.
  ///
  /// - `structural`: arrows, Enter, Escape, Tab. These are the language of the
  ///   interface rather than shortcuts; rebinding them breaks the model.
  /// - `system`: macOS owns the combo (⌘, on Settings, ⌘V on Paste, ⌘T and
  ///   the other tab and window chords) and expects it there. Shown, never
  ///   recorded.
  fixed?: "structural" | "system";
  /// More chords for the same fixed command: ⌃Tab beside ⇧⌘], ⌘2 to ⌘8
  /// beside ⌘1. Matched like the binding; a command that can be rebound has
  /// exactly one chord.
  alternates?: readonly CommandBinding[];
  /// The binding and its alternates are one run of keys (⌘1 to ⌘8), shown as
  /// the first and the last joined by "…" rather than one by one.
  run?: true;
}

/// ⌘1 to ⌘8 select a tab by its place; ⌘9 always selects the last one.
function metaDigit(digit: number): CommandBinding {
  return { key: String(digit), meta: true };
}

export const DEFAULT_COMMANDS: readonly CommandDefinition[] = [
  // ── Global ────────────────────────────────────────────────────────────
  {
    id: "toggle-sidebar",
    name: "Hide Sidebar",
    context: "global",
    binding: { key: "s", meta: true, ctrl: true },
  },
  {
    id: "new-collection",
    name: "New Collection",
    context: "global",
    binding: { key: "n", meta: true, shift: true },
  },
  {
    id: "settings",
    name: "Settings",
    context: "global",
    binding: { key: ",", meta: true },
    fixed: "system",
  },
  {
    id: "find-elements",
    name: "Find elements",
    context: "global",
    binding: { key: "f", meta: true },
  },
  {
    id: "find-collections",
    name: "Find collections",
    context: "global",
    binding: { key: "f", meta: true, shift: true },
  },
  {
    id: "switch-space",
    name: "Switch space",
    context: "global",
    binding: { key: "o", meta: true, shift: true },
  },
  {
    id: "history-back",
    name: "Back",
    context: "global",
    binding: { key: "[", meta: true },
  },
  {
    id: "history-forward",
    name: "Forward",
    context: "global",
    binding: { key: "]", meta: true },
  },
  {
    id: "commands-overlay",
    name: "Commands",
    context: "global",
    binding: { key: "/", meta: true },
  },
  {
    id: "switch-collection",
    name: "Switch collection",
    context: "global",
    gesture: "meta-alt-arrows",
    fixed: "structural",
  },
  {
    id: "toggle-view",
    name: "Switch view",
    context: "global",
    binding: { key: "Tab" },
    fixed: "structural",
  },
  // The Edit menu's stock Paste holds ⌘V and reaches the page as its `paste`
  // event (SPEC_KEYBOARD.md, «Global»): a rebind would leave ⌘V pasting.
  {
    id: "paste",
    name: "Paste",
    context: "global",
    binding: { key: "v", meta: true },
    fixed: "system",
  },
  // Where ↵ opens the element or the collection the keyboard chose, ⌘↵ opens it
  // in a new tab and ⇧⌘↵ in a new window, as ⌘-click and ⇧⌘-click do
  // (SPEC_KEYBOARD.md, «Открыть в новой вкладке и в новом окне»). They continue
  // the click's rule and are not rebound.
  {
    id: "open-in-new-tab",
    name: "Open in New Tab",
    context: "global",
    binding: { key: "Enter", meta: true },
    fixed: "structural",
  },
  {
    id: "open-in-new-window",
    name: "Open in New Window",
    context: "global",
    binding: { key: "Enter", meta: true, shift: true },
    fixed: "structural",
  },
  // Dev button styles (src/lib/buttonStyle.ts): step the window's buttons
  // through macOS, Retro and Linear. Goes with the tool.
  {
    id: "flip-buttons",
    name: "Cycle Buttons macOS / Retro / Linear",
    context: "global",
    binding: { key: "b", ctrl: true, alt: true },
  },

  // ── Tabs and windows (SPEC_TABS.md, В55, В57) ─────────────────────────
  // macOS keeps these chords for tabs and windows in every app. The ⌘ ones
  // are native menu items; the pages catch ⌃Tab and ⌃⇧Tab.
  {
    id: "new-tab",
    name: "New Tab",
    context: "global",
    binding: { key: "t", meta: true },
    fixed: "system",
  },
  {
    id: "new-window",
    name: "New Window",
    context: "global",
    binding: { key: "n", meta: true },
    fixed: "system",
  },
  {
    id: "close-tab",
    name: "Close Tab",
    context: "global",
    binding: { key: "w", meta: true },
    fixed: "system",
  },
  {
    id: "close-window",
    name: "Close Window",
    context: "global",
    binding: { key: "w", meta: true, shift: true },
    fixed: "system",
  },
  {
    id: "next-tab",
    name: "Show Next Tab",
    context: "global",
    binding: { key: "]", meta: true, shift: true },
    alternates: [{ key: "Tab", ctrl: true }],
    fixed: "system",
  },
  {
    id: "previous-tab",
    name: "Show Previous Tab",
    context: "global",
    binding: { key: "[", meta: true, shift: true },
    alternates: [{ key: "Tab", ctrl: true, shift: true }],
    fixed: "system",
  },
  {
    id: "select-tab",
    name: "Select Tab 1 to 8",
    context: "global",
    binding: metaDigit(1),
    alternates: [2, 3, 4, 5, 6, 7, 8].map(metaDigit),
    run: true,
    fixed: "system",
  },
  {
    id: "select-last-tab",
    name: "Select Last Tab",
    context: "global",
    binding: metaDigit(9),
    fixed: "system",
  },

  // ── Feed ──────────────────────────────────────────────────────────────
  {
    id: "navigate",
    name: "Navigate",
    context: "feed",
    gesture: "arrows",
    fixed: "structural",
  },
  {
    id: "open-focused",
    name: "Focus",
    context: "feed",
    binding: { key: "Enter" },
    fixed: "structural",
  },
  {
    id: "select-focused",
    name: "Select",
    context: "feed",
    binding: { key: "Enter", shift: true },
    fixed: "structural",
  },
  {
    id: "element-menu",
    name: "Command",
    context: "feed",
    binding: { key: "k", meta: true },
  },
  {
    id: "clear-focus",
    name: "Unfocus",
    context: "feed",
    binding: { key: "Escape" },
    fixed: "structural",
  },

  // ── Element (open element) ───────────────────────────────────────────────
  {
    id: "close-element",
    name: "Close",
    context: "element",
    binding: { key: "Escape" },
    fixed: "structural",
  },
  {
    id: "element-menu-open",
    name: "Command",
    context: "element",
    binding: { key: "k", meta: true },
  },
  {
    id: "copy-path",
    name: "Copy path",
    context: "element",
    binding: { key: "l", meta: true },
  },
  // Out of the element and into the sidebar's rows, with the keyboard not in text
  // (SPEC_KEYBOARD.md, М9). Not on the bottom bar.
  // The graph's ArrowLeft is this key too (SPEC_KEYBOARD.md, М10).
  {
    id: "element-to-sidebar",
    name: "Sidebar",
    context: "element",
    binding: { key: "ArrowLeft" },
    fixed: "structural",
  },
  // Out of the very end of the text or off the element's root into its
  // panel, onto the buttons under the metadata first: ↓ for the panel under
  // the text, → for the one beside it (SPEC_KEYBOARD.md, СК2–СК4, СК9, СК10).
  {
    id: "element-to-related-below",
    name: "Panel",
    context: "element",
    binding: { key: "ArrowDown" },
    fixed: "structural",
  },
  {
    id: "element-to-related-beside",
    name: "Panel",
    context: "element",
    binding: { key: "ArrowRight" },
    fixed: "structural",
  },

  // ── Selection ─────────────────────────────────────────────────────────
  {
    id: "clear-selection",
    name: "Clear selection",
    context: "selection",
    binding: { key: "Escape" },
    fixed: "structural",
  },
  {
    id: "toggle-in-selection",
    name: "Select",
    context: "selection",
    binding: { key: "Enter" },
    fixed: "structural",
  },
  {
    id: "batch-menu",
    name: "Command",
    context: "selection",
    binding: { key: "k", meta: true },
  },
  {
    id: "delete-selection",
    name: "Delete selected",
    context: "selection",
    binding: { key: "Backspace" },
    fixed: "structural",
  },

  // ── Sidebar (the keyboard's focus on the collections' rows) ───────────
  // SPEC_KEYBOARD.md, «Sidebar». Excludes the feed: while a row holds the
  // focus no element does. The bar names ↵ by the row's state (М6).
  {
    id: "sidebar-navigate",
    name: "Navigate",
    context: "sidebar",
    gesture: "up-down-arrows",
    fixed: "structural",
  },
  {
    id: "sidebar-open",
    name: "Open",
    context: "sidebar",
    binding: { key: "Enter" },
    fixed: "structural",
  },
  {
    id: "sidebar-menu",
    name: "Command",
    context: "sidebar",
    binding: { key: "k", meta: true },
  },
  {
    id: "sidebar-go",
    name: "Back",
    context: "sidebar",
    binding: { key: "ArrowRight" },
    fixed: "structural",
  },
  {
    id: "sidebar-unfocus",
    name: "Unfocus",
    context: "sidebar",
    binding: { key: "Escape" },
    fixed: "structural",
  },
  // Not in the bottom bar (SPEC_KEYBOARD.md, М11): shown in Shortcuts.
  {
    id: "sidebar-move-up",
    name: "Move up",
    context: "sidebar",
    binding: { key: "ArrowUp", meta: true, shift: true },
    fixed: "structural",
  },
  {
    id: "sidebar-move-down",
    name: "Move down",
    context: "sidebar",
    binding: { key: "ArrowDown", meta: true, shift: true },
    fixed: "structural",
  },

  // ── Related (the keyboard on a button or a row of the open element's
  // panel) ─ The bottom bar's entries while one holds the focus
  // (SPEC_KEYBOARD.md, СК9, СК10). The row's menu is the element's own chord,
  // `element-menu-open`; ↵ on a button is named by the button.
  {
    id: "related-navigate",
    name: "Navigate",
    context: "related",
    gesture: "up-down-arrows",
    fixed: "structural",
  },
  {
    id: "related-buttons-navigate",
    name: "Navigate",
    context: "related",
    gesture: "left-right-arrows",
    fixed: "structural",
  },
  {
    id: "related-to-list",
    name: "Related",
    context: "related",
    binding: { key: "ArrowDown" },
    fixed: "structural",
  },
  {
    id: "related-open",
    name: "Open",
    context: "related",
    binding: { key: "Enter" },
    fixed: "structural",
  },
  {
    id: "related-back",
    name: "Back",
    context: "related",
    binding: { key: "Escape" },
    fixed: "structural",
  },
];

/// Overrides applied on top of the defaults, by command id. Owned by the
/// Shortcuts settings section; empty until the user rebinds something.
export type CommandOverrides = Readonly<Record<string, CommandBinding>>;

let overrides: CommandOverrides = {};
const listeners = new Set<() => void>();

export function setCommandOverrides(next: CommandOverrides) {
  overrides = next;
  for (const listener of listeners) listener();
}

export function getCommandOverrides(): CommandOverrides {
  return overrides;
}

export function subscribeToCommands(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/// A command with its binding resolved: the user's override when there is one,
/// the default otherwise.
export interface ResolvedCommand extends CommandDefinition {
  /// What the interface shows — chord label or gesture hint.
  combo: string;
  /// The same, one entry per key a fixed command answers to (⇧⌘] and ⌃⇥).
  combos: readonly string[];
  /// Whether this command's binding differs from the shipped default.
  rebound: boolean;
  /// Matches the physical keydown. Absent for a gesture that names a family of
  /// keys (arrows); a gesture of fixed chords (⌘⌥↑↓) matches them exactly.
  matches?: (e: KeyboardEvent) => boolean;
}

/// Every chord a command answers to: its binding, then its alternates.
export function commandBindings(
  command: Pick<CommandDefinition, "binding" | "alternates">,
): CommandBinding[] {
  return command.binding ? [command.binding, ...(command.alternates ?? [])] : [];
}

function comboLabels(definition: CommandDefinition, bindings: readonly CommandBinding[]): string[] {
  if (bindings.length === 0) {
    return definition.gesture ? [gestureLabel(definition.gesture)] : [];
  }
  const labels = bindings.map(bindingLabel);
  return definition.run ? [`${labels[0]}…${labels[labels.length - 1]}`] : labels;
}

function resolve(definition: CommandDefinition): ResolvedCommand {
  const override = definition.fixed ? undefined : overrides[definition.id];
  const binding = override ?? definition.binding;
  const bindings = commandBindings({ binding, alternates: definition.alternates });
  const combos = comboLabels(definition, bindings);
  const matched = bindings.length > 0
    ? bindings
    : definition.gesture ? gestureBindings(definition.gesture) : [];
  return {
    ...definition,
    binding,
    combo: combos.join(" "),
    combos,
    rebound: override !== undefined,
    matches: matched.length > 0
      ? (e: KeyboardEvent) => matched.some((candidate) => bindingMatches(candidate, e))
      : undefined,
  };
}

export function allCommands(): ResolvedCommand[] {
  return DEFAULT_COMMANDS.map(resolve);
}

export function commandById(id: string): ResolvedCommand {
  const found = DEFAULT_COMMANDS.find((command) => command.id === id);
  if (!found) throw new Error(`Unknown command id: ${id}`);
  return resolve(found);
}

/// Whether the key is the command's, the user's rebinding included: a rebound
/// command no longer answers its old chord (SPEC_AUDIT_FIXES.md, Ф11).
export function commandPressed(id: string, e: KeyboardEvent): boolean {
  return commandById(id).matches?.(e) ?? false;
}

export function commandsForContext(context: CommandContext): ResolvedCommand[] {
  return DEFAULT_COMMANDS.filter((command) => command.context === context).map(resolve);
}
