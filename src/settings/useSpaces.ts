// The spaces the settings window lists, and what is done to the list itself:
// add, remove, move (SPEC_VAULT_LIFECYCLE.md, П25, П26; SPEC_TABS.md, В69 to
// В73). The window's one reading of it: the navigation and the space's page
// show the same answer.

import { useCallback, useEffect, useRef, useState } from "react";
import { arrayMove } from "@dnd-kit/sortable";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  addKnownVault,
  forgetKnownVault,
  listSpaces,
  renameSpaceFolder,
  reorderKnownVaults,
  spacesInTabs,
} from "@/lib/commands";
import { errorMessage } from "@/lib/errorMessage";
import type { SpaceEntry } from "@/types";

/** What names a space through a move of its folder: its identity, and its
 *  path while the registry knows none. */
export function spaceKey(space: SpaceEntry): string {
  return space.vault_id ?? space.path;
}

/** The space whose settings the search finds: the one the tab last looked at
 *  shows, which the backend keeps as the current one (SPEC_TABS.md, В74), else
 *  the first. */
export function askedSpace(spaces: readonly SpaceEntry[]): SpaceEntry | null {
  return spaces.find((space) => space.current) ?? spaces[0] ?? null;
}

/** The list after the space at `activePath` is let go over the one at
 *  `overPath`; null when the drop changes nothing. */
export function reorderedSpaces(
  spaces: readonly SpaceEntry[],
  activePath: string,
  overPath: string,
): SpaceEntry[] | null {
  const from = spaces.findIndex((space) => space.path === activePath);
  const to = spaces.findIndex((space) => space.path === overPath);
  if (from < 0 || to < 0 || from === to) return null;
  return arrayMove([...spaces], from, to);
}

export interface Spaces {
  /** Every known space in the person's order; null until the first answer. */
  spaces: readonly SpaceEntry[] | null;
  /** Identities of the spaces some tab shows. */
  openIds: ReadonlySet<string>;
  /** Why the list could not be read or changed. */
  error: string | null;
  /** Read the list again; null when it could not be read. */
  reload: () => Promise<readonly SpaceEntry[] | null>;
  /** Ask for a folder and add it as a space; it is not opened. */
  add: () => Promise<void>;
  /** Take the space off the list. The backend sends its tabs to the space
   *  picker (В70). */
  remove: (path: string) => Promise<void>;
  /** Give the space's folder another name; rejects when it is refused. */
  rename: (vaultId: string, name: string) => Promise<void>;
  /** The space at `activePath` was let go over the one at `overPath`. */
  move: (activePath: string, overPath: string) => void;
}

export function useSpaces(): Spaces {
  const [spaces, setSpaces] = useState<readonly SpaceEntry[] | null>(null);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  // The latest reading or change: an answer asked for before it is stale.
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const asked = ++latest.current;
    try {
      const [list, shown] = await Promise.all([listSpaces(), spacesInTabs()]);
      if (asked === latest.current) {
        setSpaces(list);
        setOpenIds(new Set(shown));
      }
      return list;
    } catch (reason) {
      if (asked === latest.current) {
        setError(errorMessage(reason));
        setSpaces((previous) => previous ?? []);
      }
      return null;
    }
  }, []);

  useEffect(() => {
    void reload();
    // Tabs open and close spaces from any window, and may have created one.
    const stopOpen = listen<string[]>("spaces-open-changed", (event) => {
      setOpenIds(new Set(event.payload));
      void reload();
    });
    // The space's folder moved (В73).
    const stopMoved = listen("space-moved", () => void reload());
    return () => {
      void stopOpen.then((stop) => stop());
      void stopMoved.then((stop) => stop());
    };
  }, [reload]);

  /** Change the list through the backend and read it anew. */
  const change = useCallback(async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
      await reload();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, [reload]);

  const add = useCallback(async () => {
    const selected = await open({ directory: true, multiple: false, canCreateDirectories: true });
    if (selected) await change(() => addKnownVault(selected));
  }, [change]);

  const remove = useCallback((path: string) => change(() => forgetKnownVault(path)), [change]);

  const rename = useCallback(async (vaultId: string, name: string) => {
    await renameSpaceFolder(vaultId, name);
    await reload();
  }, [reload]);

  const move = useCallback((activePath: string, overPath: string) => {
    const next = spaces && reorderedSpaces(spaces, activePath, overPath);
    if (!next) return;
    setError(null);
    // Shown at once; the config is written after.
    latest.current += 1;
    setSpaces(next);
    void reorderKnownVaults(next.map((space) => space.path)).catch((reason: unknown) => {
      setError(errorMessage(reason));
      void reload();
    });
  }, [reload, spaces]);

  return { spaces, openIds, error, reload, add, remove, rename, move };
}
