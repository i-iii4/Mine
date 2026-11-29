import { readFileSync } from "node:fs";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";
import { elementOpenArticle } from "@/dev/elementOpenArticle";
import { readingParts, ReadingParts } from "@/lib/reading/parts";
import { parseReadingSyntax } from "@/lib/reading/syntax";
import { ArticleMarkdown } from "./ArticleMarkdown";
import { NoteEmbedLookups } from "./NoteEmbed";

// SPEC_READING_MODE.md, Ч0.7: a long body is drawn in parts. Drawn to its
// end, the article in parts is the article the whole body draws; its start
// is drawn first, and every part after it comes after the parts that stand,
// which stay the same nodes in the same places.

vi.mock("@/lib/reading/parts", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/reading/parts")>();
  return { ...original, readingParts: vi.fn(original.readingParts) };
});

vi.mock("@/lib/reading/syntax", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/reading/syntax")>();
  return { ...original, parseReadingSyntax: vi.fn(original.parseReadingSyntax) };
});

vi.mock("@/lib/commands", () => ({
  getElement: vi.fn(async () => null),
  resolveNoteLink: vi.fn(async () => null),
  toggleTaskItem: vi.fn(),
}));

vi.mock("@/lib/reading/mermaid", () => ({
  readMermaidLayout: vi.fn(() => ({ fontFamily: "system-ui", fontFamilyMono: "ui-monospace", width: 680 })),
  renderMermaid: vi.fn(() => new Promise(() => undefined)),
}));

const SOURCE = "Elements/Source";
const noop = () => undefined;

function TestImage({ src, alt }: ComponentProps<"img"> & ExtraProps) {
  return <img data-test-image="" src={src} alt={alt} />;
}

function article(body: string, onWholeChange?: (whole: boolean) => void) {
  return (
    <ArticleMarkdown
      body={body}
      sourceSlug={SOURCE}
      vaultPath="/vault"
      thumbsRootPath="/thumbs"
      noteEmbeds={new NoteEmbedLookups(SOURCE)}
      tasks={null}
      image={TestImage}
      onOpenNote={noop}
      onWholeChange={onWholeChange}
    />
  );
}

/** How the article reads its body: whole, or in parts of about
 *  `partChars`. */
function readBodies(how: { inParts: boolean; partChars?: number }) {
  vi.mocked(readingParts).mockImplementation((body) => new ReadingParts(body, how));
}

/** The article's markup, its ids of React (`useId`, which differ with the
 *  depth of the tree) left out. */
function markup(container: HTMLElement): string {
  return container.innerHTML.replace(/_r_[0-9a-z]+_|[«:]r[0-9a-z]+[»:]/g, "id");
}

/** The article drawn as far as it goes: in a page without layout the whole
 *  article is drawn before its first frame. */
function drawn(body: string, how: { inParts: boolean; partChars?: number }): string {
  readBodies(how);
  const view = render(article(body));
  const html = markup(view.container);
  view.unmount();
  return html;
}

function fixture(name: string): string {
  return readFileSync(`scripts/fixtures/${name}`, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
}

/** Lets a frame and the task after it run. */
async function nextFrame() {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 40));
  });
}

/** The article's top-level Markdown blocks. */
function markdownBlocks(container: HTMLElement): Element[] {
  return Array.from(container.querySelector(".mine-article")?.children ?? []);
}

beforeEach(() => {
  vi.mocked(parseReadingSyntax).mockClear();
});

afterEach(() => {
  vi.mocked(readingParts).mockReset();
  vi.restoreAllMocks();
});

describe("an article drawn in parts (SPEC_READING_MODE.md, Ч0.7)", () => {
  it.each(["list-of-images.md", "media-shapes.md", "editing-tables.md"])("draws the fixture %s in parts as it draws it whole", (name) => {
    const body = fixture(name);
    expect(drawn(body, { inParts: true, partChars: 1 })).toBe(drawn(body, { inParts: false }));
  });

  it("draws the opening check's article in parts as it draws it whole", () => {
    const body = elementOpenArticle(100 * 1024);
    expect(drawn(body, { inParts: true })).toBe(drawn(body, { inParts: false }));
  });

  it("draws bodies of every kind of Markdown block in parts as it draws them whole", () => {
    const markdownBlocks = [
      "Plain paragraph with **bold**, `code` and a [link](https://example.com).",
      "A paragraph with [[link]] and ![[picture.png]] in it.",
      "## Heading [[h]]",
      "- item [[a]]\n- [ ] task\n  - nested",
      "- loose\n\n- items",
      "> quote\n> more",
      "> [!tip]- Folded\n> body",
      "| a | b |\n| :-- | --: |\n| 1 | [[x]] |",
      "```js\nconst a = 1;\n\nconst b = 2;\n```",
      "    indented code",
      "$$\nx^2\n$$",
      "Inline $x$ and ==mark==.",
      "<details>\n<summary>More</summary>",
      "Inside the details.",
      "</details>",
      "<b>bold over",
      "paragraphs</b>",
      "<kbd>K</kbd> and <sub>s</sub>",
      "---",
      "10. ordered",
    ];
    let state = 3;
    const next = () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
    for (let index = 0; index < 60; index += 1) {
      const count = 3 + Math.floor(next() * 8);
      const body = Array.from({ length: count }, () => markdownBlocks[Math.floor(next() * markdownBlocks.length)] ?? "").join("\n\n");
      expect(drawn(body, { inParts: true, partChars: 1 })).toBe(drawn(body, { inParts: false }));
    }
  });

  describe("in a page laid out", () => {
    beforeEach(() => {
      // The article reaches past the bottom of the window with any of its
      // parts drawn: its start fills the view.
      const own = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("mine-article")) return new DOMRect(0, 0, 680, 2 * window.innerHeight);
        return own.call(this);
      });
    });

    it("draws the start first, then a part a frame after those that stand, to the whole article", async () => {
      const body = elementOpenArticle(40 * 1024);
      // The whole article once its code is highlighted, which comes later.
      readBodies({ inParts: false });
      const reference = render(article(body));
      await nextFrame();
      const whole = markup(reference.container);
      const wholeMarkdownBlocks = markdownBlocks(reference.container).length;
      reference.unmount();
      vi.mocked(parseReadingSyntax).mockClear();
      readBodies({ inParts: true, partChars: 2048 });
      const told: boolean[] = [];
      const view = render(article(body, (isWhole) => told.push(isWhole)));
      const first = markdownBlocks(view.container);
      expect(first.length).toBeGreaterThan(0);
      expect(first.length).toBeLessThan(wholeMarkdownBlocks);
      expect(view.container.textContent).not.toContain("The article ends here.");
      // The body as written is parsed in parts, never whole.
      expect(vi.mocked(parseReadingSyntax).mock.calls.every(([text]) => text.length < body.length / 2)).toBe(true);
      let before = first;
      for (let frame = 0; frame < 200 && !told.includes(true); frame += 1) {
        await nextFrame();
        const now = markdownBlocks(view.container);
        // What stood stays, the same nodes in the same places; the new part
        // comes after it.
        expect(now.length).toBeGreaterThanOrEqual(before.length);
        before.forEach((node, index) => expect(now[index]).toBe(node));
        before = now;
      }
      expect(told).toEqual([false, true]);
      await nextFrame();
      expect(markup(view.container)).toBe(whole);
    });

    it("draws a new body of the article at once as far as the one before was drawn", async () => {
      const body = elementOpenArticle(40 * 1024);
      readBodies({ inParts: true, partChars: 2048 });
      const told: boolean[] = [];
      const view = render(article(body, (isWhole) => told.push(isWhole)));
      await nextFrame();
      const before = markdownBlocks(view.container);
      expect(told).toEqual([false]);
      view.rerender(article(body.replace("The article ends here.", "The article ends now."), (isWhole) => told.push(isWhole)));
      const after = markdownBlocks(view.container);
      expect(after.length).toBeGreaterThanOrEqual(before.length);
      expect(after[0]).toBe(before[0]);
    });
  });
});
