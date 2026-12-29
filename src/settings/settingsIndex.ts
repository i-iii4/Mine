// What the settings window's search looks through: the pages, the settings of
// General and of the space the asking tab shows, and every command. A
// setting's name stands here once: its row reads it from the same place, so
// what the search finds is what the page says.

import { bindingId } from "@/lib/commandBinding";
import { allCommands, commandBindings, type ResolvedCommand } from "@/lib/commandRegistry";
import type { SpaceEntry } from "@/types";
import { askedSpace, spaceKey } from "./useSpaces";

/** `words` are what a person may type for the setting besides its name. */
export const SETTINGS = {
  theme: { label: "Theme", words: "appearance system light dark mode colors" },
  motion: { label: "Motion", words: "animation full minimal off reduce" },
  toolbarButtons: { label: "Toolbar buttons", words: "flat raised style" },
  bottomBar: { label: "Bottom bar", words: "show hide shortcuts hints keys" },
  spacing: { label: "Spacing", words: "density gap distance elements feed grid" },
  corners: { label: "Corners", words: "square round radius elements grid" },
  openIn: { label: "Open elements in", words: "full page peek width fit fill window view grid" },
  // On the page only while elements open in Peek: the search leads to the
  // choice of Peek above it instead.
  peekWidth: { label: "Peek width", words: "" },
  version: { label: "Version", words: "updates check install" },
  folder: { label: "Folder", words: "path location storage rename name" },
  contents: { label: "Contents", words: "elements media files size storage" },
  newFiles: { label: "New files go to", words: "folders elements media collections write" },
  unusedMedia: { label: "Unused media", words: "orphans files delete convert clean" },
  removeSpace: { label: "Remove from Mine", words: "forget delete space" },
} as const satisfies Record<string, { label: string; words: string }>;

export type SettingId = keyof typeof SETTINGS;

const GENERAL_SETTINGS: readonly SettingId[] =
  ["theme", "motion", "toolbarButtons", "bottomBar", "spacing", "corners", "openIn", "version"];
const SPACE_SETTINGS: readonly SettingId[] = ["folder", "contents", "newFiles", "unusedMedia", "removeSpace"];

export type SettingsNavPage = { kind: "general" } | { kind: "shortcuts" } | { kind: "space"; key: string };

export interface SearchResult {
  label: string;
  page: SettingsNavPage;
  /** The row the result leads to; none for a page itself. */
  setting?: string;
  /** The page is a space whose folder is not there. */
  unavailable?: boolean;
}

export interface SearchResults {
  /** Pages whose own name matches. */
  pages: SearchResult[];
  /** Settings, under the name of their page. */
  groups: { heading: string; results: SearchResult[] }[];
}

const termsOf = (text: string) => text.toLocaleLowerCase().split(/\s+/).filter(Boolean);

/** Every term begins some word of `text`. */
function matches(terms: readonly string[], text: string): boolean {
  const words = termsOf(text);
  return terms.every((term) => words.some((word) => word.startsWith(term)));
}

/** A command is found by its name's words and by its keys, as signs ("⌘F") or
 *  as words ("cmd+f"). */
function commandMatches(terms: readonly string[], command: ResolvedCommand): boolean {
  const names = termsOf(command.name);
  const keys = [
    ...command.combos,
    ...commandBindings(command).map(bindingId).flatMap((id) => [
      id,
      id.replaceAll("meta", "cmd").replaceAll("alt", "option").replaceAll("ctrl", "control"),
    ]),
  ].map((value) => value.toLocaleLowerCase());
  return terms.every((term) =>
    names.some((word) => word.startsWith(term)) || keys.some((value) => value.includes(term)));
}

export const shortcutSetting = (commandId: string) => `shortcut:${commandId}`;

export function searchSettings(
  query: string,
  spaces: readonly SpaceEntry[],
): SearchResults | null {
  const terms = termsOf(query);
  if (terms.length === 0) return null;

  const settings = (ids: readonly SettingId[], page: SettingsNavPage): SearchResult[] => {
    const found = ids.filter((id) => matches(terms, `${SETTINGS[id].label} ${SETTINGS[id].words}`));
    // A name says what was typed before a word standing for it does.
    const named = (id: SettingId) => matches(terms, SETTINGS[id].label);
    return [...found.filter(named), ...found.filter((id) => !named(id))]
      .map((id) => ({ label: SETTINGS[id].label, page, setting: id }));
  };

  const pages: SearchResult[] = [
    { label: "General", page: { kind: "general" } },
    { label: "Shortcuts", page: { kind: "shortcuts" } },
    ...spaces.map((space): SearchResult => (
      { label: space.name, page: { kind: "space", key: spaceKey(space) }, unavailable: !space.available }
    )),
  ];

  const groups = [
    { heading: "General", results: settings(GENERAL_SETTINGS, { kind: "general" }) },
    {
      heading: "Shortcuts",
      results: allCommands()
        // Structural keys have no row on the page.
        .filter((command) => command.fixed !== "structural" && commandMatches(terms, command))
        .map((command): SearchResult => (
          { label: command.name, page: { kind: "shortcuts" }, setting: shortcutSetting(command.id) }
        )),
    },
  ];
  const space = askedSpace(spaces);
  if (space?.available) {
    groups.push({
      heading: space.name,
      results: settings(
        // A folder the app has not read yet has no such row (SpacePage).
        SPACE_SETTINGS.filter((id) => id !== "newFiles" || space.vault_id !== null),
        { kind: "space", key: spaceKey(space) },
      ),
    });
  }
  return {
    pages: pages.filter((page) => matches(terms, page.label)),
    groups: groups.filter(({ results }) => results.length > 0),
  };
}
