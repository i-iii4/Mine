// Copies of elements in another space (SPEC_OUTSIDE_WINDOW.md, «Копия в другое
// пространство»; decision of the user 02.12.2026): a drop on a window of another
// space and `Copy to Space` of the element menu and the selection's menu.
//
// The other spaces the menus offer are this page's: read once the page knows
// its space and again when a menu may be shown (`refreshOtherSpaces`), kept
// here for the menus to read as they open, on the page and in the menu panel.

import { useSyncExternalStore } from "react";
import { copyElementsHere, copyElementsToSpace, listSpaces } from "./commands";
import { reportActionFailure, dismissActionFailure } from "./actionFailures";
import { errorMessage } from "./errorMessage";
import type { ElementCopyFailure, ElementsCopied } from "@/types";

/** A space elements may be copied to. */
export interface SpaceTarget {
  vaultId: string;
  name: string;
}

let others: readonly SpaceTarget[] = [];
const listeners = new Set<() => void>();
let asked = 0;

function publish(next: readonly SpaceTarget[]): void {
  const same = next.length === others.length && next.every((space, index) => space.vaultId === others[index]?.vaultId && space.name === others[index]?.name);
  if (same) return;
  others = next;
  for (const listener of listeners) listener();
}

/** Read the spaces other than the one at `currentPath` that can be opened. */
export function refreshOtherSpaces(currentPath: string | null): void {
  asked += 1;
  const mine = asked;
  void listSpaces().then(
    (spaces) => {
      if (mine !== asked) return;
      publish(
        spaces
          .filter((space) => space.available && space.vault_id !== null && space.path !== currentPath)
          .map((space) => ({ vaultId: space.vault_id as string, name: space.name })),
      );
    },
    () => undefined,
  );
}

/** The other spaces as read last. */
export function otherSpaces(): readonly SpaceTarget[] {
  return others;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOtherSpaces(): readonly SpaceTarget[] {
  return useSyncExternalStore(subscribe, otherSpaces, otherSpaces);
}

/** The menu entry id of a copy to the space `vaultId`. */
export const COPY_TO_SPACE_PREFIX = "copy-to:";

/** The space a menu entry `id` copies to, or null for another entry's. */
export function copyToSpaceId(id: string): string | null {
  return id.startsWith(COPY_TO_SPACE_PREFIX) ? id.slice(COPY_TO_SPACE_PREFIX.length) : null;
}

/** The title of elements that could not be copied. */
export function copyFailureTitle(count: number): string {
  return count === 1 ? "Could not copy the element" : `Could not copy ${count} elements`;
}

/** The title of elements the target space already holds: they were not
 *  copied again. */
export function alreadyThereTitle(count: number, spaceName: string): string {
  return count === 1 ? `Already in “${spaceName}”` : `${count} elements already in “${spaceName}”`;
}

/** What a refused copy says to the person. */
export function copyFailureMessage(error: unknown): string {
  const failure = error as Partial<ElementCopyFailure> | null;
  switch (failure?.kind) {
    case "in_cloud": {
      const names = (failure as { names: string[] }).names;
      return `${names.join(", ")} ${names.length === 1 ? "is" : "are"} still in iCloud. Mine asked iCloud for ${names.length === 1 ? "it" : "them"}; copy again once ${names.length === 1 ? "it is" : "they are"} here.`;
    }
    case "space_unavailable":
      return "The space is not available.";
    case "space_identity_in_cloud":
      return "The space is still coming down from iCloud. Copy again once it is here.";
    case "collection_not_found":
      return `The collection “${(failure as { collection: string }).collection}” is not in the space.`;
    case "not_found":
      return "The element is no longer in its space.";
    default:
      return errorMessage(error);
  }
}

/** Say what came of a copy: elements the space already held, in the tab's
 *  notices; a copy that went through says nothing more than its feed. */
function told(outcome: ElementsCopied): void {
  if (outcome.already_there === 0) {
    dismissActionFailure("copy-to-space");
    return;
  }
  reportActionFailure({
    kind: "copy-to-space",
    title: alreadyThereTitle(outcome.already_there, outcome.space_name),
    summary: outcome.copied > 0 ? `${outcome.copied} copied.` : undefined,
    messages: [],
  });
}

function failed(count: number, error: unknown): void {
  reportActionFailure({ kind: "copy-to-space", title: copyFailureTitle(count), messages: [copyFailureMessage(error)] });
}

/** Elements dragged from the space `fromVaultId` were let go over this page:
 *  copies of them here, in `collection` or in none. */
export async function copyHere(fromVaultId: string, slugs: string[], collection: string | null): Promise<void> {
  try {
    told(await copyElementsHere(fromVaultId, slugs, collection));
  } catch (error) {
    failed(slugs.length, error);
  }
}

/** `Copy to Space`: copies of `slugs` of this page's space in `toVaultId`. */
export async function copyToSpace(toVaultId: string, slugs: string[]): Promise<void> {
  try {
    told(await copyElementsToSpace(toVaultId, slugs));
  } catch (error) {
    failed(slugs.length, error);
  }
}
