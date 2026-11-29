import { readFileSync } from "node:fs";
import { EditorView } from "@codemirror/view";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";

// The editor's own styles (SPEC_EDITING.md, Л15): every colour is a token,
// every rule is scoped to the editor's root, and no line gets a vertical
// margin, which CodeMirror cannot measure.

const CSS = readFileSync("src/styles/editor.css", "utf8");
/** The rules of the file, comments out. */
const RULES = CSS.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((rule) => rule.trim()).filter(Boolean);

/** The selectors of a list, split at the commas outside `:is(…)`. */
function selectorList(text: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      selectors.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) selectors.push(current.trim());
  return selectors;
}

describe("editor.css (SPEC_EDITING.md, Л15)", () => {
  it("names no colour by number, only by token", () => {
    expect(CSS.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|oklab\(/i);
    for (const rule of RULES) {
      for (const declaration of rule.split("{")[1]?.split(";") ?? []) {
        if (/^\s*(color|background-color|border-color)\s*:/.test(declaration)) {
          expect(declaration).toMatch(/var\(--[a-z-]+\)/);
        }
      }
    }
  });

  it("styles only inside the editor's root", () => {
    for (const rule of RULES) {
      const selectors = selectorList(rule.split("{")[0] ?? "");
      expect(selectors.filter((selector) => !selector.startsWith(".mine-note-editor"))).toEqual([]);
    }
  });

  it("draws no ring of the browser round a node of the editor that takes the focus (Л15)", () => {
    // The look of the focus does not hang on CodeMirror's own theme reaching
    // the page (the app's CSP refused it until 29.11.2026), so every node of
    // the editor that can hold the focus has a rule of this file: the text
    // and the scroller, the same in a table's cell, whose editor stands
    // inside the note's.
    installCodeMirrorLayoutStubs();
    const view = new EditorView({
      doc: "Text",
      parent: document.body,
      extensions: [EditorView.editorAttributes.of({ class: "mine-note-editor" })],
    });
    try {
      const focusable = [...view.dom.querySelectorAll<HTMLElement>("[contenteditable='true'], [tabindex]")];
      expect(focusable).toEqual(expect.arrayContaining([view.contentDOM, view.scrollDOM]));
      const ringless = RULES.filter((rule) => /\boutline\s*:\s*none\b/.test(rule.split("{")[1] ?? ""))
        .flatMap((rule) => selectorList(rule.split("{")[0] ?? ""));
      for (const node of focusable) {
        expect(ringless.some((selector) => node.matches(selector)), node.className).toBe(true);
      }
    } finally {
      view.destroy();
    }
  });

  it("gives lines no vertical margin", () => {
    for (const rule of RULES) {
      const [selectors = "", body = ""] = rule.split("{");
      if (!selectors.includes(".cm-line")) continue;
      expect(body).not.toMatch(/margin(-top|-bottom|-element)?\s*:/);
    }
  });
});
