import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useContext, type ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";
import { EditorView } from "@codemirror/view";
import { beginNoteEdit, noteBodyState, saveNoteBody } from "@/lib/commands";
import { ArticleMarkdown } from "@/components/reading/ArticleMarkdown";
import { NoteEmbedLookups } from "@/components/reading/NoteEmbed";
import type { TaskBoxes } from "@/components/reading/TaskCheckbox";
import { indexedElement } from "@/test/elements";
import { installCodeMirrorLayoutStubs } from "@/test/codemirror";
import { EditorImagePlacementContext } from "./editorImagePlacement";
import { WidgetPortals } from "./EditorWidgets";
import { NoteEditor } from "./NoteEditor";

vi.mock("@/lib/commands", () => ({
  beginNoteEdit: vi.fn(),
  endNoteEdit: vi.fn(async () => undefined),
  noteBodyState: vi.fn(),
  reportEditsFlushed: vi.fn(async () => undefined),
  reportNoteEdits: vi.fn(async () => undefined),
  reportFocusedEditor: vi.fn(async () => undefined),
  saveNoteBody: vi.fn(() => new Promise(() => undefined)),
  getElement: vi.fn(async () => null),
  resolveNoteLink: vi.fn(async () => null),
  toggleTaskItem: vi.fn(),
}));

vi.mock("@/lib/reading/mermaid", () => ({
  readMermaidLayout: vi.fn(() => ({ fontFamily: "system-ui", fontFamilyMono: "ui-monospace", width: 680 })),
  renderMermaid: vi.fn(() => new Promise(() => undefined)),
}));

const SLUG = "Elements/Widgets";

/** The reading mode's boxes of a whole element: pressable, as the editor's. */
const PRESSABLE_BOXES: TaskBoxes = {
  active: true,
  visible: (_itemStart, inBody) => inBody,
  subscribe: () => () => undefined,
  toggle: () => undefined,
};

beforeAll(() => {
  installCodeMirrorLayoutStubs();
});

beforeEach(() => {
  vi.mocked(saveNoteBody).mockClear();
});

function TestImage({ src, alt, node }: ComponentProps<"img"> & ExtraProps) {
  const placement = useContext(EditorImagePlacementContext);
  return (
    <img
      data-test-image=""
      data-offset={node?.position?.start.offset}
      data-occurrence={placement?.occurrenceIndex() ?? undefined}
      src={src}
      alt={alt}
    />
  );
}

/** The editor blocks of the reading mode's fixture, one of each kind. */
const EDITOR_BLOCKS = {
  callout: "> [!todo] Todo\n> - [ ] Задача в выноске\n> - [x] Выполненная задача в выноске",
  table: "| Слева | По центру | Справа |\n|:---|:---:|---:|\n| текст | текст | 1 234 |",
  code: "```typescript\ninterface Element {\n  slug: string;\n}\n```",
  math: "$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$",
  html: "<details>\n<summary>Раскрывающийся блок HTML</summary>\n\nСкрытое содержимое с **разметкой**.\n\n</details>",
  mermaid: "```mermaid\nflowchart LR\n  A --> B\n```",
  media: "![[photo.png]]",
};

/** A body of `kinds`, between two paragraphs. jsdom lays nothing out, so
 *  CodeMirror draws only the first screen it estimates: a short body. */
function bodyOf(kinds: Array<keyof typeof EDITOR_BLOCKS>): string {
  return ["Intro.", ...kinds.map((kind) => EDITOR_BLOCKS[kind]), "End."].join("\n\n");
}

/** A node's markup without what depends on where its source starts or
 *  on React's ids. */
function normalized(node: Element | null): string {
  if (!node) return "";
  const copy = node.cloneNode(true) as Element;
  for (const node of [copy, ...copy.querySelectorAll("*")]) {
    // The table editor tells its rows and cells apart (Л9): the editor's
    // own marks, not the reading mode's look.
    for (const name of ["data-mine-md-start", "data-mine-md-end", "data-task-item-start", "id", "aria-labelledby", "data-offset", "data-occurrence", "data-table-row", "data-table-col", "data-table-line-row"]) {
      node.removeAttribute(name);
    }
  }
  return copy.outerHTML;
}

const SELECTORS: Record<keyof typeof EDITOR_BLOCKS, string> = {
  callout: "[data-callout]",
  table: "[data-article-table-scroll]",
  code: "[data-code-block]",
  math: "[data-math-display], [data-math-source]",
  html: "[data-html-details]",
  mermaid: "[data-mermaid]",
  media: "[data-test-image]",
};

async function renderBoth(kinds: Array<keyof typeof EDITOR_BLOCKS>) {
  const BODY = bodyOf(kinds);
  vi.mocked(beginNoteEdit).mockResolvedValue(indexedElement({ slug: SLUG, body: BODY, body_hash: "hash-0" }));
  // The writes never answer: the file keeps the body the session read.
  vi.mocked(noteBodyState).mockResolvedValue({ body: BODY, body_hash: "hash-0" });
  const lookups = new NoteEmbedLookups(SLUG);
  const reading = render(
    <ArticleMarkdown
      body={BODY}
      sourceSlug={SLUG}
      vaultPath="/vault"
      thumbsRootPath="/thumbs"
      noteEmbeds={lookups}
      tasks={PRESSABLE_BOXES}
      image={TestImage}
      onOpenNote={vi.fn()}
    />,
  );
  const editing = render(
    <NoteEditor
      slug={SLUG}
      body={BODY}
      bodyHash="hash-0"
      fileName="Widgets.md"
      vaultPath="/vault"
      thumbsRootPath="/thumbs"
      noteEmbeds={lookups}
      image={TestImage}
      onOpenNote={vi.fn()}
      onSaved={vi.fn()}
      fallback={null}
    />,
  );
  await waitFor(() => expect(editing.container.querySelectorAll("[data-editor-block] .mine-article").length).toBe(kinds.length));
  return { reading: reading.container, editing: editing.container };
}

describe("editor block widgets (SPEC_EDITING.md, Л8)", () => {
  it.each(Object.keys(EDITOR_BLOCKS) as Array<keyof typeof EDITOR_BLOCKS>)("draws the %s as the reading mode does", async (kind) => {
    const { reading, editing } = await renderBoth([kind]);
    const widget = editing.querySelector(`[data-editor-block="${kind}"]`);
    expect(widget).not.toBeNull();
    // Highlighting and KaTeX come on demand in both surfaces: the two are
    // compared once both have drawn.
    await waitFor(() => {
      const own = widget?.querySelector(SELECTORS[kind]) ?? null;
      expect(own).not.toBeNull();
      expect(normalized(own)).toBe(normalized(reading.querySelector(SELECTORS[kind])));
    }, { timeout: 4000 });
  });

  it("tells the host's picture its place among the body's pictures, counted from the document when asked (Л11.3, Л14)", async () => {
    const { editing } = await renderBoth(["media", "code", "media"]);
    const pictures = [...editing.querySelectorAll("[data-editor-block='media'] [data-test-image]")];
    expect(pictures.map((picture) => picture.getAttribute("data-occurrence"))).toEqual(["0", "1"]);
    // Not a parse of the body: the reading mode's offset is not asked.
    expect(pictures.every((picture) => picture.getAttribute("data-offset") === "0")).toBe(true);
  });

  // SPEC_OBSIDIAN_WIKILINKS.md: an embed is read whole, the signs of Markdown
  // in its name included, by the reading mode and the editor alike. The post
  // X saved on 25.11.2026: `` `gpui` `` in both pictures' names, the second
  // in a quote.
  it("draws an embed whose name holds backticks, in text and in a quote, as the reading mode does", async () => {
    const name = "Less than 48 hours after we announced that `gpui` was getting its own repo, it b";
    const body = `Intro.\n\n![[${name} (image 1).jpg]]\n\n> Quote\n>\n> ![[${name} (image 2).jpg]]\n\nEnd.`;
    vi.mocked(beginNoteEdit).mockResolvedValue(indexedElement({ slug: SLUG, body, body_hash: "hash-0" }));
    vi.mocked(noteBodyState).mockResolvedValue({ body, body_hash: "hash-0" });
    const lookups = new NoteEmbedLookups(SLUG);
    const props = { sourceSlug: SLUG, vaultPath: "/vault", thumbsRootPath: "/thumbs", noteEmbeds: lookups, image: TestImage, onOpenNote: vi.fn() };
    const reading = render(<ArticleMarkdown body={body} tasks={PRESSABLE_BOXES} {...props} />).container;
    const editing = render(
      <NoteEditor slug={SLUG} body={body} bodyHash="hash-0" fileName="Post.md" {...props} onSaved={vi.fn()} fallback={null} />,
    ).container;
    const sources = (container: Element) => [...container.querySelectorAll("[data-test-image]")].map((image) => image.getAttribute("src"));
    expect(sources(reading)).toHaveLength(2);
    expect(sources(reading).every((src) => src?.includes("gpui"))).toBe(true);
    await waitFor(() => expect(sources(editing)).toEqual(sources(reading)));
  });

  it("changes a task inside a callout as an edit of the document (Л7.4)", async () => {
    const { editing } = await renderBoth(["callout"]);
    const box = editing.querySelector<HTMLButtonElement>("[data-editor-block='callout'] [data-task-checkbox]");
    expect(box).not.toBeNull();
    expect(box).not.toBeDisabled();
    const content = editing.querySelector<HTMLElement>(".cm-content");
    const view = content ? EditorView.findFromDOM(content) : null;
    if (!box || !view) throw new Error("a box and a view");
    await act(async () => box.click());
    expect(view.state.doc.toString()).toContain("> - [x] Задача в выноске");
    expect(saveNoteBody).toHaveBeenCalledTimes(1);
  });

  it("shows a code block's source at a click on it (Л5.3)", async () => {
    const { editing } = await renderBoth(["code"]);
    const code = editing.querySelector<HTMLElement>("[data-editor-block='code'] pre");
    const content = editing.querySelector<HTMLElement>(".cm-content");
    const view = content ? EditorView.findFromDOM(content) : null;
    if (!code || !view) throw new Error("code and a view");
    await act(async () => code.click());
    expect(editing.querySelector("[data-editor-block='code']")).toBeNull();
    expect(editing.querySelector(".cm-md-source")).not.toBeNull();
  });

  it("keeps one portal per container and lets an unmounted one go", () => {
    const portals = new WidgetPortals();
    const first = document.createElement("div");
    const second = document.createElement("span");
    portals.mount(first, { type: "math", source: "x" });
    portals.mount(second, { type: "task", checked: false, labelledBy: "label" });
    portals.update(first, { type: "math", source: "y" });
    expect(portals.current().map(([dom, entry]) => [dom.tagName, entry.widget])).toEqual([
      ["DIV", { type: "math", source: "y" }],
      ["SPAN", { type: "task", checked: false, labelledBy: "label" }],
    ]);
    portals.unmount(first);
    expect(portals.current().map(([dom]) => dom)).toEqual([second]);
  });
});

/** The host's medium in the frame the open element stands it in: the system's
 *  player for a video, a picture otherwise. */
function FramedMedium({ src }: ComponentProps<"img"> & ExtraProps) {
  return (
    <div data-detail-media-action-frame="">
      {src?.endsWith(".mp4") ? <video src={src} controls tabIndex={-1} /> : <img src={src} alt="" />}
    </div>
  );
}

describe("a press on a video of the text (Л5.3, Л11.3)", () => {
  const PLACES = [
    ["on its own line", (name: string) => `Intro.\n\n![[${name}]]\n\nEnd.`],
    ["among words", (name: string) => `Intro.\n\nWords ![[${name}]] go on.\n\nEnd.`],
  ] as const;

  /** The note in the editor, the caret and the focus in its last paragraph. */
  async function openWith(body: string, medium: "video" | "img") {
    vi.mocked(beginNoteEdit).mockResolvedValue(indexedElement({ slug: SLUG, body, body_hash: "hash-0" }));
    vi.mocked(noteBodyState).mockResolvedValue({ body, body_hash: "hash-0" });
    const { container } = render(
      <NoteEditor
        slug={SLUG}
        body={body}
        bodyHash="hash-0"
        fileName="Widgets.md"
        vaultPath="/vault"
        thumbsRootPath="/thumbs"
        noteEmbeds={new NoteEmbedLookups(SLUG)}
        image={FramedMedium}
        onOpenNote={vi.fn()}
        onSaved={vi.fn()}
        fallback={null}
      />,
    );
    const node = await waitFor(() => {
      const found = container.querySelector<HTMLElement>(`.cm-content [data-detail-media-action-frame] ${medium}`);
      if (!found) throw new Error(`no ${medium} yet`);
      return found;
    });
    const content = container.querySelector<HTMLElement>(".cm-content");
    const view = content ? EditorView.findFromDOM(content) : null;
    const beside = node.closest<HTMLElement>("[data-detail-media-action-frame]")?.parentElement;
    if (!content || !view || !beside) throw new Error("an editor and the room beside its medium");
    const caret = view.state.doc.length;
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: caret }, userEvent: "select" });
    });
    return { node, content, view, beside, caret };
  }

  // `fireEvent` answers `false` for an event whose default action was cancelled.
  it.each(PLACES)("leaves the press and the click to the player of a video %s", async (_place, body) => {
    const { node: video, content, view, caret } = await openWith(body("clip.mp4"), "video");
    expect(fireEvent.mouseDown(video)).toBe(true);
    // The press's default action focuses the player: the text has it back.
    act(() => video.focus());
    expect(document.activeElement).toBe(content);
    fireEvent.mouseUp(video);
    expect(fireEvent.click(video)).toBe(true);
    expect(view.state.selection.main.head).toBe(caret);
  });

  it.each(PLACES)("puts no caret by a slider let go beside a video %s", async (_place, body) => {
    const { node: video, view, beside, caret } = await openWith(body("clip.mp4"), "video");
    fireEvent.mouseDown(video);
    // The browser's click goes to what holds both ends of the press.
    fireEvent.mouseUp(beside);
    fireEvent.click(beside);
    expect(view.state.selection.main.head).toBe(caret);
  });

  it.each(PLACES)("puts the caret on the line by a press beside a video %s", async (_place, body) => {
    const { node: video, view, beside } = await openWith(body("clip.mp4"), "video");
    // After a press on the player, too: each press is judged by itself.
    fireEvent.mouseDown(video);
    fireEvent.click(video);
    expect(fireEvent.mouseDown(beside)).toBe(false);
    fireEvent.click(beside);
    expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf("![["));
  });

  it("lets the keyboard focus the player", async () => {
    const { node: video } = await openWith(PLACES[0][1]("clip.mp4"), "video");
    fireEvent.mouseDown(video);
    await new Promise((resolve) => setTimeout(resolve, 0));
    act(() => video.focus());
    expect(document.activeElement).toBe(video);
  });

  it.each(PLACES)("holds a press on a picture %s", async (_place, body) => {
    const { node: picture } = await openWith(body("photo.png"), "img");
    expect(fireEvent.mouseDown(picture)).toBe(false);
  });
});
