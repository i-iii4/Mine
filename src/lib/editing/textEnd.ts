// The very end and the very start of the note's text: ↓ and → cross from its
// end into the open element's panel, and a held ↓ or ↑ that reaches an edge
// scrolls the page on (SPEC_KEYBOARD.md, СК3, СК6).

import { completionStatus } from "@codemirror/autocomplete";
import { EditorSelection, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** Whether the editor's state holds one caret, no selection, after the note's
 *  last sign, with no `[[` menu open or about to open (Л10.2): the menu keeps
 *  its arrows. A chosen editor block is a selection and does not count (Л5.3). */
export function caretAtTextEnd(state: EditorState): boolean {
  return caretAlone(state, state.doc.length);
}

/** Whether the editor's state holds one caret, no selection, before the
 *  note's first sign, with no `[[` menu open or about to open. */
export function caretAtTextStart(state: EditorState): boolean {
  return caretAlone(state, 0);
}

function caretAlone(state: EditorState, at: number): boolean {
  const { ranges, main } = state.selection;
  return ranges.length === 1 && main.empty && main.head === at && completionStatus(state) === null;
}

/** Focus the main text with the caret after its last sign; with `scroll`,
 *  scrolled just enough to show it, at once (CodeMirror's scrolling is
 *  instant). The focus itself never scrolls. */
export function focusTextEnd(view: EditorView, scroll: boolean): void {
  focusTextAt(view, view.state.doc.length, scroll);
}

/** The same at the text's start. */
export function focusTextStart(view: EditorView, scroll: boolean): void {
  focusTextAt(view, 0, scroll);
}

function focusTextAt(view: EditorView, at: number, scroll: boolean): void {
  view.focus();
  view.dispatch({
    selection: EditorSelection.cursor(at),
    scrollIntoView: scroll,
    userEvent: "select",
  });
}
