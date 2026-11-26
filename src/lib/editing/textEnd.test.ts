import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { caretAtTextEnd, caretAtTextStart } from "./textEnd";

// SPEC_KEYBOARD.md, СК3: the very end of the note's text.

const TEXT = "First line.\n\nLast line.";

function state(selection: EditorSelection): EditorState {
  return EditorState.create({ doc: TEXT, selection, extensions: EditorState.allowMultipleSelections.of(true) });
}

describe("the caret at the text's very end (СК3)", () => {
  it("is one caret after the last sign", () => {
    expect(caretAtTextEnd(state(EditorSelection.single(TEXT.length)))).toBe(true);
  });

  it("is not a caret before the last sign", () => {
    expect(caretAtTextEnd(state(EditorSelection.single(TEXT.length - 1)))).toBe(false);
    expect(caretAtTextEnd(state(EditorSelection.single(0)))).toBe(false);
  });

  it("is not a selection that ends there, as a chosen editor block at the end is", () => {
    expect(caretAtTextEnd(state(EditorSelection.single(TEXT.length - 5, TEXT.length)))).toBe(false);
  });

  it("is not one of several carets", () => {
    const carets = EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(TEXT.length)], 1);
    expect(caretAtTextEnd(state(carets))).toBe(false);
  });
});

describe("the caret at the text's very start (СК6)", () => {
  it("is one caret before the first sign, and not a caret after it", () => {
    expect(caretAtTextStart(state(EditorSelection.single(0)))).toBe(true);
    expect(caretAtTextStart(state(EditorSelection.single(1)))).toBe(false);
    expect(caretAtTextStart(state(EditorSelection.single(0, 4)))).toBe(false);
  });
});
