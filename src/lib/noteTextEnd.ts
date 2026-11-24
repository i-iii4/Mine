// The end of the open card's text, for the keys that cross from it into the
// card's lists of cards (SPEC_KEYBOARD.md, «Списки карточек открытой
// карточки», СК3, СК5). The editor is a part of the bundle of its own, loaded
// only for editing (SPEC_EDITING.md, Л14): the open card cannot ask
// CodeMirror. So each note editor of the page registers what the keys need,
// as it does for the Edit menu (`editMenu.ts`), and the card finds the one
// inside it.

/** A note editor of this page as the card's lists see it. */
export interface NoteTextEnd {
  /** The editor's own element: the card finds its editor inside itself. */
  element: HTMLElement;
  /** Whether the main text holds the focus with one caret, no selection, after
   *  the note's last sign, no `[[` menu open and no composition (СК3). */
  caretAtEnd(): boolean;
  /** Focus the main text with the caret after its last sign, the text scrolled
   *  just enough to show it (СК5). */
  focusAtEnd(): void;
}

const editors = new Set<NoteTextEnd>();

/** Register a note editor; the returned function takes it away. */
export function registerNoteTextEnd(editor: NoteTextEnd): () => void {
  editors.add(editor);
  return () => {
    editors.delete(editor);
  };
}

/** The note editor inside `container`, if one is there. */
export function noteTextEndWithin(container: Element): NoteTextEnd | null {
  for (const editor of editors) {
    if (editor.element.isConnected && container.contains(editor.element)) return editor;
  }
  return null;
}
