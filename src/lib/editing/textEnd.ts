// The very end of the note's text, where ↓ and → cross from the text into the
// open card's lists of cards (SPEC_KEYBOARD.md, СК3).

import { completionStatus } from "@codemirror/autocomplete";
import { EditorSelection, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** Whether the editor's state holds one caret, no selection, after the note's
 *  last sign, with no `[[` menu open or about to open (Л10.2): the menu keeps
 *  its arrows. A chosen block is a selection and does not count (Л5.3). */
export function caretAtTextEnd(state: EditorState): boolean {
  const { ranges, main } = state.selection;
  return ranges.length === 1 && main.empty && main.head === state.doc.length && completionStatus(state) === null;
}

/** Focus the main text with the caret after its last sign, scrolled just
 *  enough to show it, at once (CodeMirror's scrolling is instant). */
export function focusTextEnd(view: EditorView): void {
  view.focus();
  view.dispatch({
    selection: EditorSelection.cursor(view.state.doc.length),
    scrollIntoView: true,
    userEvent: "select",
  });
}
