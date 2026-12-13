// Which surface the open element draws a note's body with (SPEC_EDITING.md, Л1,
// Л2): by the user's decision of 18.10.2026 on ЛВ1 the element opens straight in
// the editor, as in Obsidian, with no switch to a reading view. Every element
// does, whatever it holds (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1): the rule reads
// no kind. Before the editor asks the backend, only the feed's start of the
// body keeps it away: it is no body to edit until the whole element has come
// (Л2.1). What the backend refuses (a collection page, Л2.5; in iCloud,
// read-only, gone) the editor learns from `begin_note_edit`; the reading mode
// stays then, and the tab's notice says why when there is something to say
// (Л2.8).

/** Why a body stays in the reading mode before the backend is asked. */
export type ReadingReason =
  /** The feed's start of the body: the editor waits for the whole element
   *  (Л2.1). */
  | "body_not_read"
  /** A check of the reading surface turned the editor off (the dev pages
   *  and tests of the reading mode); the app never does. */
  | "editing_off";

/** The surface of the open element's body. */
export type NoteSurface =
  | { kind: "editor" }
  | { kind: "reading"; reason: ReadingReason };

/** What the rule reads of the open element. */
export interface NoteSurfaceElement {
  /** The hash of the whole body read from the file; `null` or absent while
   *  the element is the feed's light one (Л2.1). */
  body_hash?: string | null;
}

/**
 * The surface of the body of `element`: the editor once the whole body has
 * come, for every element. A collection page asks too, and the backend's
 * refusal keeps it in the reading mode (Л2.5).
 */
export function noteSurface(element: NoteSurfaceElement, editingOn = true): NoteSurface {
  if (!editingOn) return { kind: "reading", reason: "editing_off" };
  if (!element.body_hash) return { kind: "reading", reason: "body_not_read" };
  return { kind: "editor" };
}
