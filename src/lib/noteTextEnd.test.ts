import { afterEach, describe, expect, it } from "vitest";
import { noteTextEndWithin, registerNoteTextEnd, type NoteTextEnd } from "./noteTextEnd";

// SPEC_KEYBOARD.md, СК3 and СК5: the open card finds the note editor inside it.

function editorIn(parent: HTMLElement): NoteTextEnd {
  const element = document.createElement("div");
  parent.append(element);
  return { element, caretAtEnd: () => true, focusAtEnd: () => undefined };
}

const releases: Array<() => void> = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
  document.body.replaceChildren();
});

describe("the note editor of an open card", () => {
  it("is the one registered inside the card, not one in another card", () => {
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
    const card = document.createElement("section");
    document.body.append(card);
    const editor = editorIn(card);
    const release = registerNoteTextEnd(editor);
    release();
    expect(noteTextEndWithin(card)).toBeNull();
    releases.push(registerNoteTextEnd(editor));
    card.remove();
    expect(noteTextEndWithin(card)).toBeNull();
  });
});
