// What the editor shows as source (SPEC_EDITING.md, Л5.2, Л5.3, Л5.5): the
// part of the note under the caret or inside the selection, one part and not its
// whole line, and only after the person acted (the caret the editor opens
// with reveals nothing); a paragraph of pictures while the caret stands on
// its lines or a selection crosses it, its source over the pictures (the
// user's decision of 27.10.2026, as Obsidian's Live Preview); any other editor block
// drawn as a widget only when it was opened by a click or Enter, until the
// caret leaves it. While a change of what is shown
// must wait (a pressed mouse button over a selection, a composition, an
// external change being applied), the selection reveal follows is carried
// through the changes and not taken anew: what is drawn stays as it was until
// the safe moment.

import { EditorSelection, StateEffect, StateField, type EditorState, type Transaction } from "@codemirror/state";
import { editorBlocksOf, type EditorBlock } from "./editorBlocks";
import { externalChange } from "./reloadDiff";

/** Why a change of what is revealed waits (Л5.5). */
export type RevealWait = "pointer" | "composition" | "external";

/** What the editor shows as source. */
export interface RevealState {
  /** Whether the person has acted in the editor: until then nothing is
   *  revealed (Л5.2). */
  interacted: boolean;
  /** The selection reveal follows: the editor's own, carried through the
   *  changes while a rebuild waits. */
  selection: EditorSelection;
  /** The starts of the editor blocks opened as source by a click or Enter (Л5.3). */
  editorBlocks: readonly number[];
  /** The starts of the paragraphs of pictures the selection stands on: they
   *  show their source over their pictures (Л5.3). */
  pictures: readonly number[];
  /** Why the shown set waits now. */
  waits: ReadonlySet<RevealWait>;
  /** Whether the caret left the text with the focus (Л16): the editor keeps
   *  its selection for the focus coming back, and reveals nothing by it
   *  meanwhile (Л5.3: the caret left the line, the source hides). */
  away: boolean;
}

/** Show the editor block that starts at this position as source. */
export const revealEditorBlockEffect = StateEffect.define<number>({ map: (value, mapping) => mapping.mapPos(value, -1) });
/** Draw the editor block that starts at this position again. */
export const concealEditorBlockEffect = StateEffect.define<number>({ map: (value, mapping) => mapping.mapPos(value, -1) });
/** A reason to wait started or ended (Л5.5). */
export const revealWaitEffect = StateEffect.define<{ reason: RevealWait; waiting: boolean }>();
/** The caret left the text with the focus (`true`), or came back with it. */
export const textLeftEffect = StateEffect.define<boolean>();

const NO_WAITS: ReadonlySet<RevealWait> = new Set();

/** The user events that mean the person acted in the editor. */
const INTERACTIONS = ["select", "input", "delete", "move", "undo", "redo"];

function interacts(tr: Transaction): boolean {
  return INTERACTIONS.some((event) => tr.isUserEvent(event));
}

/** Whether `tr` itself must not change what is shown: a step of a
 *  composition or an external change. */
function transactionWaits(tr: Transaction): boolean {
  return tr.isUserEvent("input.type.compose") || tr.annotation(externalChange) === true;
}

/** The revealed editor blocks the caret is still in. */
function editorBlocksKeptBy(state: EditorState, starts: readonly number[], selection: EditorSelection): number[] {
  if (starts.length === 0) return [];
  const head = selection.main.head;
  const editorBlocks = editorBlocksOf(state, Math.min(...starts), Math.max(...starts));
  return starts.filter((start) => {
    const editorBlock = editorBlocks.find((candidate) => candidate.from === start);
    return editorBlock !== undefined && editorBlock.from <= head && head <= editorBlock.to;
  });
}

/** The paragraphs of pictures `selection` stands on: a caret on one of their
 *  lines, from its start to its end, or a selection over them. Every line of
 *  such a paragraph holds `![`, so a caret on a line without it looks no
 *  further. */
function picturesUnder(state: EditorState, selection: EditorSelection): number[] {
  const starts = new Set<number>();
  for (const range of selection.ranges) {
    if (range.empty && !state.doc.lineAt(range.head).text.includes("![")) continue;
    for (const editorBlock of editorBlocksOf(state, range.from, range.to)) {
      if (editorBlock.kind !== "media") continue;
      const under = range.empty
        ? editorBlock.from <= range.head && range.head <= editorBlock.to
        : range.from < editorBlock.to && range.to > editorBlock.from;
      if (under) starts.add(editorBlock.from);
    }
  }
  return [...starts].sort((a, b) => a - b);
}

function sameStarts(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** The reveal state of the editor. */
export const revealField = StateField.define<RevealState>({
  create(state) {
    return { interacted: false, selection: state.selection, editorBlocks: [], pictures: [], waits: NO_WAITS, away: false };
  },
  update(value, tr) {
    let waits = value.waits;
    let editorBlocks = tr.docChanged
      ? [...new Set(value.editorBlocks.map((start) => tr.changes.mapPos(start, -1)))]
      : value.editorBlocks;
    let pictures = tr.docChanged
      ? [...new Set(value.pictures.map((start) => tr.changes.mapPos(start, -1)))]
      : value.pictures;
    let explicit = false;
    let away = value.away;
    for (const effect of tr.effects) {
      if (effect.is(textLeftEffect)) away = effect.value;
      else if (effect.is(revealWaitEffect)) {
        const next = new Set(waits);
        if (effect.value.waiting) next.add(effect.value.reason);
        else next.delete(effect.value.reason);
        waits = next;
      } else if (effect.is(revealEditorBlockEffect)) {
        if (!editorBlocks.includes(effect.value)) editorBlocks = [...editorBlocks, effect.value].sort((a, b) => a - b);
        explicit = true;
      } else if (effect.is(concealEditorBlockEffect)) {
        editorBlocks = editorBlocks.filter((start) => start !== effect.value);
        explicit = true;
      }
    }
    const interacted = value.interacted || interacts(tr) || explicit;
    const waiting = waits.size > 0 || transactionWaits(tr);
    const selection = waiting ? value.selection.map(tr.changes) : tr.newSelection;
    if (!waiting && !explicit && editorBlocks.length > 0 && (tr.selection || tr.docChanged)) {
      const kept = editorBlocksKeptBy(tr.state, editorBlocks, selection);
      if (!sameStarts(kept, editorBlocks)) editorBlocks = kept;
    }
    if (away) {
      if (pictures.length > 0) pictures = [];
    } else if (!waiting && interacted) {
      const under = picturesUnder(tr.state, selection);
      if (!sameStarts(under, pictures)) pictures = under;
    }
    if (
      interacted === value.interacted
      && selection.eq(value.selection)
      && sameStarts(editorBlocks, value.editorBlocks)
      && sameStarts(pictures, value.pictures)
      && waits === value.waits
      && away === value.away
    ) {
      return value;
    }
    return { interacted, selection, editorBlocks, pictures, waits, away };
  },
});

/** How a position or a selection touches a part of the note for reveal. */
export type RevealReach =
  /** The caret anywhere from its start to its end, both ends included. */
  | "touch"
  /** The caret strictly inside it, or a selection over it: a task's `[ ]`,
   *  so the caret at the start of the task's text keeps the box. */
  | "inside";

/** Whether the part from `from` to `to` shows its source (Л5.2). */
export function isRevealed(reveal: RevealState, from: number, to: number, reach: RevealReach = "touch"): boolean {
  if (!reveal.interacted || reveal.away) return false;
  return reveal.selection.ranges.some((range) => {
    if (range.empty) {
      return reach === "touch" ? from <= range.head && range.head <= to : from < range.head && range.head < to;
    }
    return range.from < to && range.to > from;
  });
}

/** Whether `editorBlock` is shown as source. */
export function isEditorBlockRevealed(reveal: RevealState, editorBlock: EditorBlock): boolean {
  return editorBlock.kind === "media" ? reveal.pictures.includes(editorBlock.from) : reveal.editorBlocks.includes(editorBlock.from);
}

/** Whether the main selection is exactly `editorBlock`: the editor block is chosen
 *  (Л5.3, Л8.4). */
export function isEditorBlockSelected(state: EditorState, editorBlock: EditorBlock): boolean {
  const main = state.selection.main;
  return main.from === editorBlock.from && main.to === editorBlock.to && !main.empty;
}
