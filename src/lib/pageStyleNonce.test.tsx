// The styles libraries insert, under the app's CSP with a nonce
// (ARCHITECTURE.md, 078; SPEC_EDITING.md, Л15). jsdom enforces no CSP, so the
// tests check what the CSP decides by: each `<style>` a library inserts carries
// the page's nonce, and markup a renderer drew gets its inline styles through
// the CSSOM. Where a library offers no nonce, its rules stand in a stylesheet
// of the app.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { Dialog as DialogPrimitive } from "radix-ui";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import { editorStyleNonce } from "@/lib/editing/editorStyleNonce";
import { RenderedMarkup } from "@/components/reading/RenderedMarkup";
import { applyMarkupStyles } from "@/lib/markupStyles";
import { installPageStyleNonce, pageStyleNonce } from "./pageStyleNonce";

/** What Tauri serves: the page's own `<style>`, its nonce put in. */
const NONCE = "3141592653";

let own: HTMLStyleElement;

beforeAll(() => {
  own = document.createElement("style");
  own.setAttribute("nonce", NONCE);
  document.head.appendChild(own);
  installPageStyleNonce();
  installCodeMirrorLayoutStubs();
});

afterAll(() => {
  own.remove();
});

/** The `<style>` nodes in the page other than the page's own. */
function insertedStyles(): HTMLStyleElement[] {
  return [...document.querySelectorAll("style")].filter((style) => style !== own);
}

/** The page's and its pages' sources, tests and the dev server's own pages left in. */
function sources(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) found.push(path);
    }
  };
  walk(root);
  return found;
}

describe("the page's style nonce (ARCHITECTURE.md, 078)", () => {
  it("reads the nonce of the page's own <style>, and none where the page has none", () => {
    expect(pageStyleNonce()).toBe(NONCE);
    const bare = document.implementation.createHTMLDocument("dev server");
    bare.head.appendChild(bare.createElement("style"));
    expect(pageStyleNonce(bare)).toBeUndefined();
  });

  it("gives CodeMirror's <style> the nonce: its base theme and the editors' themes", () => {
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: "Text",
        extensions: [editorStyleNonce(), EditorView.theme({ ".cm-content": { padding: "0" } })],
      }),
    });
    try {
      const codeMirror = insertedStyles().filter((style) => style.textContent?.includes(".cm-content"));
      expect(codeMirror.length).toBeGreaterThan(0);
      for (const style of codeMirror) expect(style.getAttribute("nonce")).toBe(NONCE);
    } finally {
      view.destroy();
    }
  });

  it("gives the scroll lock of Radix's dialogs (react-remove-scroll) the nonce", async () => {
    render(
      <DialogPrimitive.Root open>
        <DialogPrimitive.Portal>
          {/* The overlay mounts the scroll lock, as in Mine's Dialog and AlertDialog. */}
          <DialogPrimitive.Overlay />
          <DialogPrimitive.Content aria-describedby={undefined}>
            <DialogPrimitive.Title>Dialog</DialogPrimitive.Title>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>,
    );
    await screen.findByRole("dialog");
    const lock = insertedStyles().filter((style) => style.textContent?.includes("data-scroll-locked"));
    expect(lock.length).toBeGreaterThan(0);
    for (const style of lock) expect(style.getAttribute("nonce")).toBe(NONCE);
  });

  it("puts the inline styles of a renderer's markup through the CSSOM", () => {
    const { container } = render(
      <RenderedMarkup html={'<span class="strut" style="height:0.6833em;vertical-align:-0.05em"></span>'} />,
    );
    const strut = container.querySelector<HTMLElement>(".strut")!;
    expect(strut.style.height).toBe("0.6833em");
    expect(strut.style.verticalAlign).toBe("-0.05em");
  });

  it("sets each style attribute of markup again, the SVG's custom properties too", () => {
    const host = document.createElement("div");
    host.innerHTML = '<svg style="max-width:100%;--_fg:var(--pele-fg)"><rect style="fill:red"></rect></svg>';
    const svg = host.querySelector("svg")!;
    applyMarkupStyles(host);
    expect(svg.style.maxWidth).toBe("100%");
    expect(svg.style.getPropertyValue("--_fg")).toBe("var(--pele-fg)");
    expect(host.querySelector("rect")!.style.fill).toBe("red");
  });

  it("starts every page with the nonce in place, before its first render", () => {
    for (const entry of ["src/main.tsx", "src/settings/main.tsx", "src/tabbar/main.tsx", "src/menuPanel/main.tsx", "src/outsideWindow/main.tsx"]) {
      const code = readFileSync(entry, "utf8");
      const installed = code.indexOf("installPageStyleNonce();");
      expect(installed, entry).toBeGreaterThan(-1);
      expect(installed, entry).toBeLessThan(code.indexOf("createRoot("));
    }
  });

  it("leaves no way round: every editor, every <style> and every drawn markup of the pages", () => {
    const files = sources("src");
    const problems: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      if (/new EditorView\(/.test(code) && !code.includes("editorStyleNonce()")) problems.push(`${file}: an editor without the nonce`);
      // A `<style>` element of JSX, not one named in a comment.
      for (const match of file.endsWith(".tsx") ? code.matchAll(/(?<!`)<style\b[^>]*>(?!`)/g) : []) {
        if (!match[0].includes("nonce=")) problems.push(`${file}: ${match[0]}`);
      }
      if (/dangerouslySetInnerHTML|\.innerHTML\s*=/.test(code) && !file.endsWith("RenderedMarkup.tsx")) {
        problems.push(`${file}: markup put in past RenderedMarkup`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("holds in the app's stylesheet what force-graph and its tooltip would insert", () => {
    const css = readFileSync("src/styles/global.css", "utf8");
    expect(css).toMatch(/\[data-graph-view\] \.force-graph-container canvas \{\s*display: block;/);
    expect(css).toMatch(/\[data-graph-view\] \.force-graph-container \.float-tooltip-kap \{\s*position: absolute;\s*pointer-events: none;/);
  });
});
