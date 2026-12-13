// The end of the open element's text, for the keys that cross from it into
// the element's related lists (SPEC_KEYBOARD.md, «Списки элементов открытого
// элемента», СК3, СК5, СК6). The editor is a part of the bundle of its own,
// loaded only for editing (SPEC_EDITING.md, Л14): the open element cannot ask
// CodeMirror. So each note editor of the page registers what the keys need,
// as it does for the Edit menu (`editMenu.ts`), and the element finds the one
// inside it.

/** A note editor of this page as the element's lists see it. */
export interface NoteTextEnd {
  /** The editor's own node: the element finds its editor inside itself. */
  node: HTMLElement;
  /** Whether the main text holds the focus with one caret, no selection, after
   *  the note's last sign, no `[[` menu open and no composition (СК3). */
  caretAtEnd(): boolean;
  /** Focus the main text with the caret after its last sign. `scroll`: the
   *  text scrolled just enough to show the caret (СК5); without it the page
   *  stays where a held ↓ took it (СК6). */
  focusAtEnd(options: { scroll: boolean }): void;
  /** The same before the note's first sign: a held ↑ that reached it scrolls
   *  the page on (СК6). */
  caretAtStart(): boolean;
  focusAtStart(options: { scroll: boolean }): void;
}

const editors = new Set<NoteTextEnd>();

/** Register a note editor; the returned function takes it away. */
export function registerNoteTextEnd(editor: NoteTextEnd): () => void {
  editors.add(editor);
  return () => {
    editors.delete(editor);
  };
}

/** Takes the caret out of an editable text the keyboard has left. The page
 *  moves the focus off the text itself (Escape onto the element's root, an arrow
 *  into the panel), and `focus()` leaves the selection where it was. WebKit, the
 *  engine of Mine's window, sends typing and the arrows to an editable
 *  selection, not to the focused node: with the caret left in the text the next
 *  arrow moves it and a letter is typed into the note, the focus back in the
 *  editor, while the bar already shows the root's commands. The editor keeps
 *  its own selection and puts it back with the focus, so nothing of the
 *  caret's place is lost (SPEC_EDITING.md, Л16; SPEC_KEYBOARD.md, СК4). A
 *  selection of text that is not editable, and one whose text still holds the
 *  focus, stay. */
export function releaseTextCaret(): void {
  const selection = document.getSelection();
  const anchor = selection?.anchorNode ?? null;
  if (!selection || anchor === null) return;
  const from = anchor instanceof Element ? anchor : anchor.parentElement;
  const editable = from?.closest("[contenteditable='true']") ?? null;
  if (editable === null || editable.contains(document.activeElement)) return;
  selection.removeAllRanges();
}

/** The note editor inside `container`, if one is there. */
export function noteTextEndWithin(container: Element): NoteTextEnd | null {
  for (const editor of editors) {
    if (editor.node.isConnected && container.contains(editor.node)) return editor;
  }
  return null;
}
