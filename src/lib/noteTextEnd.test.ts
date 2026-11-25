import { afterEach, describe, expect, it } from "vitest";
import { noteTextEndWithin, registerNoteTextEnd, type NoteTextEnd } from "./noteTextEnd";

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
