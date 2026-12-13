import { afterEach, describe, expect, it } from "vitest";
import { noteTextEndWithin, registerNoteTextEnd, releaseTextCaret, type NoteTextEnd } from "./noteTextEnd";

// SPEC_KEYBOARD.md, СК3 and СК5: the open element finds the note editor inside it.

function editorIn(parent: HTMLElement): NoteTextEnd {
  const node = document.createElement("div");
  parent.append(node);
  return { node, caretAtEnd: () => true, focusAtEnd: () => undefined, caretAtStart: () => false, focusAtStart: () => undefined };
}

const releases: Array<() => void> = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
  document.body.replaceChildren();
});

describe("the note editor of an open element", () => {
  it("is the one registered inside the element, not one in another element", () => {
    const first = document.createElement("section");
    const second = document.createElement("section");
    document.body.append(first, second);
    const inFirst = editorIn(first);
    const inSecond = editorIn(second);
    releases.push(registerNoteTextEnd(inFirst), registerNoteTextEnd(inSecond));
    expect(noteTextEndWithin(first)).toBe(inFirst);
    expect(noteTextEndWithin(second)).toBe(inSecond);
  });

  it("is none once it is taken away or out of the page", () => {
    const opened = document.createElement("section");
    document.body.append(opened);
    const editor = editorIn(opened);
    const release = registerNoteTextEnd(editor);
    release();
    expect(noteTextEndWithin(opened)).toBeNull();
    releases.push(registerNoteTextEnd(editor));
    opened.remove();
    expect(noteTextEndWithin(opened)).toBeNull();
  });
});

// SPEC_EDITING.md, Л16; SPEC_KEYBOARD.md, СК4: the focus leaves the text with its caret.
describe("the caret of a text the keyboard left", () => {
  function page() {
    const root = document.createElement("div");
    root.tabIndex = -1;
    const text = document.createElement("div");
    text.setAttribute("contenteditable", "true");
    text.tabIndex = 0;
    text.textContent = "A line of the note";
    const read = document.createElement("p");
    read.textContent = "Words to read";
    root.append(text, read);
    document.body.append(root);
    return { root, text, read };
  }
  function selectIn(node: Node, from: number, to: number) {
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    const range = document.createRange();
    range.setStart(node.firstChild!, from);
    range.setEnd(node.firstChild!, to);
    selection.addRange(range);
  }

  // The engines leave the selection where it was when another node takes the
  // focus; jsdom moves it, so the tests put it back after the focus.
  it("goes once the focus stands outside that text", () => {
    const { root, text } = page();
    root.focus();
    selectIn(text, 3, 3);
    releaseTextCaret();
    expect(document.getSelection()?.rangeCount).toBe(0);
  });

  it("stays while its text holds the focus", () => {
    const { text } = page();
    text.focus();
    selectIn(text, 3, 3);
    releaseTextCaret();
    expect(document.getSelection()?.rangeCount).toBe(1);
  });

  it("stays when the selection is of text that is not editable", () => {
    const { root, read } = page();
    root.focus();
    selectIn(read, 0, 5);
    releaseTextCaret();
    expect(document.getSelection()?.rangeCount).toBe(1);
    expect(document.getSelection()?.anchorNode).toBe(read.firstChild);
  });
});
