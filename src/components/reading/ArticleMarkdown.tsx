import {
  Children,
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import type { Element, ElementContent } from "hast";
import { resolveNoteLink } from "@/lib/commands";
import { logFailure } from "@/lib/appLog";
import { decodeWikilinkHref, markdownSourceByteOffset } from "@/lib/markdownWikilinks";
import { safeMarkdownUrl } from "@/lib/markdownUrl";
import { scrollBehavior } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { isCalloutType, type CalloutFold } from "@/lib/reading/callouts";
import { hastClasses, hastCodeLanguage, hastCodeOfPre, hastNodes, hastText } from "@/lib/reading/hast";
import {
  READING_REHYPE_PLUGINS,
  READING_REMARK_REHYPE_OPTIONS,
} from "@/lib/reading/pipeline";
import { readingParts, type ReadingPart, type ReadingParts } from "@/lib/reading/parts";
import {
  CALLOUT_BODY_PROPERTY,
  CALLOUT_FOLD_PROPERTY,
  CALLOUT_PROPERTY,
  CALLOUT_TITLE_PROPERTY,
} from "@/lib/reading/remarkObsidianCallouts";
import {
  NOTE_EMBED_FRAGMENT_PROPERTY,
  NOTE_EMBED_LABEL_PROPERTY,
  NOTE_EMBED_PROPERTY,
} from "@/lib/reading/remarkNoteEmbeds";
import { ArticleTable } from "./ArticleTable";
import { Callout, CalloutBody, CalloutTitle } from "./Callout";
import { CodeBlock } from "./CodeBlock";
import { DisclosureRoot, DisclosureSummary } from "./Disclosure";
import { MathView } from "./MathView";
import { MermaidDiagram } from "./MermaidDiagram";
import { NoteEmbed, type NoteEmbedLookups } from "./NoteEmbed";
import { InertCheckbox, TaskCheckbox, useTaskState, type TaskBoxes } from "./TaskCheckbox";
import { actOnReadingPart, clickEvent } from "./readingIntents";
import { openPlaceOf, type OpenPlace } from "@/lib/openPlace";
import type { NoteLinkTarget } from "@/lib/reading/intents";

/** The log line of a wikilink whose note could not be looked up. */
export const NOTE_LINK_LOOKUP_FAILED_TITLE = "Could not resolve the note link";
/** The prefix the sanitizer puts on every `id` of the article (Ч4, Ч10). */
const USER_CONTENT_ID_PREFIX = "user-content-";

/** The article's own classes: the reading styles (`article.css`) over
 *  Tailwind Typography, the design system's line heights. */
export const ARTICLE_ROOT_CLASSES =
  "mine-article prose prose-sm max-w-none [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_li]:leading-5 [&_p]:leading-5";
/** Article headings on the design system's scale instead of Typography's. */
export const ARTICLE_H1_CLASSES = "mt-0 mb-4 text-lg leading-6 font-semibold";
export const ARTICLE_SECTION_HEADING_CLASSES = "mt-6 mb-2 text-base leading-5 font-semibold";

/** What the article's components read: the body, the element it belongs to and
 *  what the host lends them. */
interface ArticleState {
  body: string;
  sourceSlug: string | undefined;
  vaultPath: string;
  thumbsRootPath: string | undefined;
  noteEmbeds: NoteEmbedLookups;
  tasks: TaskBoxes | null;
  Image: ComponentType<ComponentProps<"img"> & ExtraProps>;
  onOpenNote: (slug: string, place?: OpenPlace) => void;
  /** The line of the heading the host's lead stands under, and the lead;
   *  `null` when it stands first or there is none (`ArticleLead`). */
  leadUnderLine: number | null;
  lead: ReactNode;
}

const ArticleContext = createContext<ArticleState | null>(null);

function useArticle(): ArticleState {
  const state = useContext(ArticleContext);
  if (!state) throw new Error("An article element is drawn outside ArticleMarkdown");
  return state;
}

type TagProps<Tag extends "a" | "blockquote" | "code" | "details" | "div" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "img" | "input" | "li" | "p" | "pre" | "span" | "summary" | "table"> =
  ComponentProps<Tag> & ExtraProps;

/** `data-mine-md-start` and `data-mine-md-end`: where a Markdown block stands in the
 *  rendered Markdown (Ч0.3). Selection extraction, the jump to `^id` and
 *  task boxes stand on them. */
export function markdownBlockPositionProps(
  node: Element | undefined,
): { "data-mine-md-start"?: string; "data-mine-md-end"?: string } {
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (
    typeof start !== "number"
    || typeof end !== "number"
    || !Number.isFinite(start)
    || !Number.isFinite(end)
    || end <= start
  ) {
    return {};
  }
  return { "data-mine-md-start": String(start), "data-mine-md-end": String(end) };
}

function isNoteEmbed(node: ElementContent): boolean {
  return node.type === "element" && node.tagName === "span" && node.properties?.[NOTE_EMBED_PROPERTY] !== undefined;
}

/** Whether some content holds media (pictures, videos, note embeds) and
 *  whether anything else: spaces and line breaks, soft or hard, only part
 *  the media (Р5). */
function mediaLayout(children: readonly ElementContent[]): "none" | "media-only" | "mixed-media" {
  let hasMedia = false;
  let hasOther = false;
  for (const child of children) {
    if (child.type === "element" && (child.tagName === "img" || child.tagName === "video" || isNoteEmbed(child))) {
      hasMedia = true;
      continue;
    }
    if (child.type === "element" && child.tagName === "br") continue;
    if (child.type === "text" && !/\S/.test(child.value)) continue;
    hasOther = true;
  }
  if (!hasMedia) return "none";
  return hasOther ? "mixed-media" : "media-only";
}

/** Whether a paragraph holds media (pictures, videos, note embeds) and
 *  whether anything else. */
export function paragraphMediaLayout(node: Element | undefined): "none" | "media-only" | "mixed-media" {
  return mediaLayout(node?.children ?? []);
}

/** Whether a list item's own content, its nested lists apart, is media
 *  only: the item of a tight list holds it with no paragraph round it, and
 *  it is drawn as a paragraph of media is (Р5). */
function listItemMediaLayout(node: Element | undefined): "none" | "media-only" | "mixed-media" {
  const own = (node?.children ?? []).filter((child) => !(child.type === "element" && (child.tagName === "ul" || child.tagName === "ol")));
  return mediaLayout(own);
}

/** Whether a list item's first Markdown block is a paragraph of media only: an
 *  item of a loose list that starts with pictures (Ч15). */
function startsWithMediaParagraph(node: Element | undefined): boolean {
  const [first] = hastNodes(node);
  return first?.tagName === "p" && paragraphMediaLayout(first) === "media-only";
}

/** The classes of media on rows of their own: centred in the column, with
 *  the vertical margins of a paragraph of media, `my-5` (Р5). */
export const MEDIA_STACK_CLASSES = "not-prose my-5 leading-none";

function Paragraph({ node, className, ...props }: TagProps<"p">) {
  const layout = paragraphMediaLayout(node);
  if (layout === "media-only") {
    return (
      <div
        {...markdownBlockPositionProps(node)}
        {...props}
        className={cn(MEDIA_STACK_CLASSES, className)}
        data-article-media-stack=""
      />
    );
  }
  if (layout === "mixed-media") {
    return <div {...markdownBlockPositionProps(node)} {...props} className={cn("my-5 leading-5", className)} />;
  }
  return <p {...markdownBlockPositionProps(node)} {...props} className={className} />;
}

/** The GFM box of a task item: an `input` the Markdown made (it has no
 *  place in the source), first in the item or in its first paragraph. A
 *  checkbox from the note's HTML has one and is no task (Ч4, Ч12.5). */
function gfmTaskInput(item: Element | undefined): Element | null {
  if (!item || !hastClasses(item).includes("task-list-item")) return null;
  const [first] = hastNodes(item);
  const candidate = first?.tagName === "p" ? hastNodes(first)[0] : first;
  return candidate?.tagName === "input" && candidate.position === undefined ? candidate : null;
}

/** A nested list among an item's children: it stands under the task's
 *  text, outside its label. */
function isListJsx(child: ReactNode): boolean {
  return isValidElement(child) && (child.type === "ul" || child.type === "ol");
}

function ListItem({ node, children, className, ...props }: TagProps<"li">) {
  const article = useArticle();
  const labelId = useId();
  const input = gfmTaskInput(node);
  const ownMedia = !input && listItemMediaLayout(node) === "media-only";
  if (ownMedia || (!input && startsWithMediaParagraph(node))) {
    // An item that starts with media stands as a paragraph of media does,
    // its marker beside their first row (Ч15): an item of a tight list
    // holds the bare media, one of a loose list a paragraph of them. The
    // item's content is one box of its first line, at its top.
    const parts = Children.toArray(children);
    return (
      <li {...markdownBlockPositionProps(node)} {...props} className={className}>
        <div data-list-item-media="">
          {ownMedia ? (
            <>
              <div className={MEDIA_STACK_CLASSES} data-article-media-stack="">
                {parts.filter((child) => !isListJsx(child))}
              </div>
              {parts.filter(isListJsx)}
            </>
          ) : children}
        </div>
      </li>
    );
  }
  if (!input) {
    return (
      <li {...markdownBlockPositionProps(node)} {...props} className={className}>
        {children}
      </li>
    );
  }
  const inBody = input.properties?.checked === true;
  const rendered = node?.position?.start.offset;
  const itemStart = typeof rendered === "number" ? markdownSourceByteOffset(article.body, rendered) : null;
  return (
    <TaskItem
      {...props}
      node={node}
      className={className}
      tasks={article.tasks}
      itemStart={itemStart}
      inBody={inBody}
      labelId={labelId}
    >
      {children}
    </TaskItem>
  );
}

function TaskItem({
  node,
  className,
  tasks,
  itemStart,
  inBody,
  labelId,
  children,
  ...props
}: TagProps<"li"> & { tasks: TaskBoxes | null; itemStart: number | null; inBody: boolean; labelId: string }) {
  const { checked, pressable } = useTaskState(tasks, itemStart, inBody);
  const parts = Children.toArray(children);
  return (
    <li
      {...markdownBlockPositionProps(node)}
      {...props}
      className={className}
      data-task-item=""
      data-task-checked={checked ? "true" : "false"}
    >
      <TaskCheckbox
        checked={checked}
        pressable={pressable}
        itemStart={itemStart}
        labelledBy={labelId}
        onToggle={() => {
          // A click or Space on the box (Л7.4, Ч12.7), decided with the
          // editor's (Л11.1).
          actOnReadingPart({ kind: "task" }, "click", {
            toggleTask: () => {
              if (pressable && tasks && itemStart !== null) tasks.toggle(itemStart, checked);
            },
          });
        }}
      />
      <span id={labelId} data-task-text="">
        {parts.filter((child) => !isListJsx(child))}
      </span>
      {parts.filter(isListJsx)}
    </li>
  );
}

function Input({ node, type, checked }: TagProps<"input">) {
  // The GFM box is drawn by its list item.
  if (node?.position === undefined && type === "checkbox") return null;
  if (type === "checkbox") return <InertCheckbox checked={Boolean(checked)} />;
  return null;
}

function Blockquote({ node, ...props }: TagProps<"blockquote">) {
  return <blockquote {...markdownBlockPositionProps(node)} {...props} />;
}

function heading(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6", classes: string) {
  return function Heading({ node, className, ...props }: TagProps<typeof Tag>) {
    return <Tag {...markdownBlockPositionProps(node)} {...props} className={cn(classes, className)} />;
  };
}

const ArticleHeading = heading("h1", ARTICLE_H1_CLASSES);

/** A first-level heading; the one the text starts with has the host's lead
 *  under it, when the lead stands there (`ArticleLead`). */
function FirstLevelHeading(props: TagProps<"h1">) {
  const article = useArticle();
  const line = props.node?.position?.start.line;
  if (article.leadUnderLine === null || line !== article.leadUnderLine) return <ArticleHeading {...props} />;
  return (
    <>
      <ArticleHeading {...props} />
      {article.lead}
    </>
  );
}

/** The node an in-article link points to: the sanitizer gave every `id`
 *  the `user-content-` prefix, which a link's `#…` does not carry. */
function inArticleTarget(root: HTMLElement, fragment: string): HTMLElement | null {
  let id: string;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    id = fragment;
  }
  const prefixed = id.startsWith(USER_CONTENT_ID_PREFIX) ? id : `${USER_CONTENT_ID_PREFIX}${id}`;
  const target = root.ownerDocument.getElementById(prefixed);
  return target && root.contains(target) ? target : null;
}

/** Where a link of the article leads, read from its `href` as the reading
 *  pipeline wrote it (SPEC_EDITING.md, Л11.1). */
export function articleLinkTarget(href: string | undefined): NoteLinkTarget {
  const wikilinkTarget = decodeWikilinkHref(href);
  if (wikilinkTarget !== null) return { kind: "note", target: wikilinkTarget };
  if (href?.startsWith("#")) return { kind: "anchor", fragment: href.slice(1) };
  return { kind: "external", href: href ?? "" };
}

function Link({ node: _node, href, children, ...props }: TagProps<"a">) {
  const article = useArticle();
  const to = articleLinkTarget(href);
  // What a click means is decided with the editor's (Л11.1). A wikilink
  // opens its note; a place in the article (a footnote, its way back, any
  // `#…`) is a jump inside it, as to a Markdown block, with the address and the route
  // kept (Ч10); an address outside the note is followed by the link itself.
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    const root = event.currentTarget.closest<HTMLElement>(".mine-article");
    // ⌘ opens the note in a new tab, ⇧⌘ in a new window (В82).
    const place = openPlaceOf(event);
    const handled = actOnReadingPart({ kind: "link", to }, clickEvent(event), {
      openNote: (target) => {
        const sourceSlug = article.sourceSlug;
        if (!sourceSlug) return;
        void resolveNoteLink(sourceSlug, target)
          .then((slug) => { if (slug) article.onOpenNote(slug, place); })
          .catch((error: unknown) => logFailure(NOTE_LINK_LOOKUP_FAILED_TITLE, error));
      },
      jumpToAnchor: (fragment) => {
        const target = root ? inArticleTarget(root, fragment) : null;
        // A link the pointer clicked scrolls by the level; one ↵ followed
        // (a click with no press count) lands at once (В5, УД4).
        target?.scrollIntoView?.({ block: "center", behavior: scrollBehavior({ byKey: event.detail === 0 }) });
      },
    });
    if (handled) event.preventDefault();
  };
  if (to.kind === "external") {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" {...props} onClick={click}>
        {children}
      </a>
    );
  }
  return <a href={href} {...props} onClick={click}>{children}</a>;
}

function ArticleImage(props: TagProps<"img">) {
  const { Image } = useArticle();
  return <Image {...props} />;
}

function Code({ node, className, children, ...props }: TagProps<"code">) {
  const classes = hastClasses(node);
  if (classes.includes("math-inline")) return <MathView source={hastText(node)} display={false} />;
  return <code {...props} className={className}>{children}</code>;
}

function Pre({ node, children }: TagProps<"pre">) {
  const code = hastCodeOfPre(node);
  if (!code) return <CodeBlock code={hastText(node).replace(/\n$/, "")}>{children}</CodeBlock>;
  const source = hastText(code).replace(/\n$/, "");
  const classes = hastClasses(code);
  if (classes.includes("math-display")) return <MathView source={source} display />;
  const language = hastCodeLanguage(code);
  if (language === "mermaid") return <MermaidDiagram source={source} />;
  return <CodeBlock code={source} language={language} />;
}

function Division({ node, children, ...props }: TagProps<"div">) {
  const properties = node?.properties ?? {};
  const type = properties[CALLOUT_PROPERTY];
  if (typeof type === "string") {
    const written = properties[CALLOUT_FOLD_PROPERTY];
    const fold: CalloutFold = written === "folded" || written === "unfolded" ? written : null;
    return <Callout type={isCalloutType(type) ? type : "note"} fold={fold}>{children}</Callout>;
  }
  if (properties[CALLOUT_TITLE_PROPERTY] !== undefined) return <CalloutTitle>{children}</CalloutTitle>;
  if (properties[CALLOUT_BODY_PROPERTY] !== undefined) {
    return <CalloutBody empty={hastNodes(node).length === 0}>{children}</CalloutBody>;
  }
  return <div {...props}>{children}</div>;
}

function Span({ node, children, ...props }: TagProps<"span">) {
  const article = useArticle();
  const properties = node?.properties ?? {};
  const target = properties[NOTE_EMBED_PROPERTY];
  if (typeof target === "string") {
    const fragment = properties[NOTE_EMBED_FRAGMENT_PROPERTY];
    const label = properties[NOTE_EMBED_LABEL_PROPERTY];
    return (
      <NoteEmbed
        lookups={article.noteEmbeds}
        target={target}
        fragment={typeof fragment === "string" ? fragment : null}
        label={typeof label === "string" ? label : null}
        sourceSlug={article.sourceSlug}
        vaultPath={article.vaultPath}
        thumbsRootPath={article.thumbsRootPath}
        onOpenNote={article.onOpenNote}
      />
    );
  }
  return <span {...props}>{children}</span>;
}

function Details({ node, children, open: _open, ...props }: TagProps<"details">) {
  return (
    <DisclosureRoot {...props} defaultOpen={node?.properties?.open === true} className="my-5" data-html-details="">
      {children}
    </DisclosureRoot>
  );
}

function Summary({ node: _node, children, ...props }: TagProps<"summary">) {
  return <DisclosureSummary {...props}>{children}</DisclosureSummary>;
}

function Table(props: TagProps<"table">) {
  return <ArticleTable {...props} />;
}

/** One map for every article: the components read what changes from the
 *  context, so a new body does not remount the article. */
const ARTICLE_COMPONENTS: Components = {
  p: Paragraph,
  li: ListItem,
  input: Input,
  blockquote: Blockquote,
  h1: FirstLevelHeading,
  h2: heading("h2", ARTICLE_SECTION_HEADING_CLASSES),
  h3: heading("h3", ARTICLE_SECTION_HEADING_CLASSES),
  h4: heading("h4", ARTICLE_SECTION_HEADING_CLASSES),
  h5: heading("h5", ARTICLE_SECTION_HEADING_CLASSES),
  h6: heading("h6", ARTICLE_SECTION_HEADING_CLASSES),
  a: Link,
  img: ArticleImage,
  code: Code,
  pre: Pre,
  div: Division,
  span: Span,
  details: Details,
  summary: Summary,
  table: Table,
};

/** What the host draws among the Markdown blocks of the body without it being
 *  in the body: the parts of the earlier form of a note, where the
 *  conversion will write them (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5). */
export interface ArticleLead {
  /** Where it stands in the body as written: 0, before the first Markdown
   *  Markdown block, or the end of the line of the first-level heading the body
   *  starts with, under that heading. */
  offset: number;
  node: ReactNode;
}

export interface ArticleMarkdownProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** The body as written, wikilinks and all. */
  body: string;
  /** The element the body is of: wikilinks and embeds resolve from it. */
  sourceSlug?: string;
  vaultPath: string;
  thumbsRootPath?: string;
  noteEmbeds: NoteEmbedLookups;
  /** The task writes of the element; `null` where boxes cannot be pressed. */
  tasks: TaskBoxes | null;
  /** The host's picture and video of the body (media actions, Р5, Р6). */
  image: ComponentType<ComponentProps<"img"> & ExtraProps>;
  /** Opens a note a wikilink resolved to, or an embed's note with the place
   *  after its `#` (`slug#Heading`, `slug#^id`). */
  onOpenNote: (slug: string, place?: OpenPlace) => void;
  rootRef?: Ref<HTMLDivElement>;
  /** Components a host draws in place of the article's own: the note's
   *  editor draws its tables (SPEC_EDITING.md, Л9). One object for the
   *  host's life, or the article's components would mount anew. */
  components?: Components;
  /** Drawn after the article, inside its root. */
  children?: ReactNode;
  /** Drawn before the article or under its leading heading. */
  lead?: ArticleLead | null;
  /** Told whether the article shows its whole body, each time that changes:
   *  a long body is drawn in parts, and the rest of it comes in the frames
   *  after its start (Ч0.7). */
  onWholeChange?: (whole: boolean) => void;
}

/** Runs `callback` in a task of its own after the next frame is drawn:
 *  queued from the frame's callback, it runs once the frame's drawing is
 *  done. Returns what cancels it. */
function afterNextFrame(callback: () => void): () => void {
  let cancelled = false;
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    if (!cancelled) callback();
  };
  const frame = window.requestAnimationFrame(() => channel.port2.postMessage(null));
  return () => {
    cancelled = true;
    window.cancelAnimationFrame(frame);
    channel.port1.close();
  };
}

/** Whether a value of `overflow` clips what overflows the box. */
function scrolls(overflow: string): boolean {
  return overflow === "auto" || overflow === "scroll" || overflow === "hidden" || overflow === "overlay";
}

/** Whether what is drawn under `root` reaches past the bottom of the part of
 *  the page that shows it: the nearest box that scrolls it, within the
 *  window. Without a box laid out (no layout at all, or the article hidden)
 *  nothing reaches anywhere, and the article is drawn whole. */
function drawnPastView(root: HTMLElement): boolean {
  const box = root.getBoundingClientRect();
  if (box.height === 0) return false;
  let shown = window.innerHeight;
  for (let node = root.parentElement; node; node = node.parentElement) {
    if (scrolls(getComputedStyle(node).overflowY)) {
      shown = Math.min(shown, node.getBoundingClientRect().bottom);
      break;
    }
  }
  return box.bottom >= shown;
}

/** One part of the article: its Markdown blocks, siblings of the other parts'
 *  in the article's root. Drawn once; the parts after it do not draw it again.
 *  A part after the first starts with the line ending the pipeline puts
 *  between two Markdown blocks, so the parts make the markup the whole body makes. */
const ArticlePart = memo(function ArticlePart({
  part,
  components,
  follows,
}: {
  part: ReadingPart;
  components: Components;
  follows: boolean;
}) {
  return (
    <>
      {follows ? "\n" : null}
      <ReactMarkdown
        remarkPlugins={part.plugins}
        remarkRehypeOptions={READING_REMARK_REHYPE_OPTIONS}
        rehypePlugins={READING_REHYPE_PLUGINS}
        urlTransform={safeMarkdownUrl}
        components={components}
      >
        {part.text}
      </ReactMarkdown>
    </>
  );
});

/**
 * How many parts of the body are drawn (Ч0.7). The first frame holds the
 * start of the body down past the bottom of what shows it: the parts it needs
 * are drawn before that frame is drawn. Every frame after it adds one part,
 * read and drawn in a task after the frame, sized to take half a frame. Parts
 * are only added after the ones that stand, so nothing drawn moves. A new
 * body of the same article (a task box written) is drawn at once as far as
 * the one before it was. Called by the component that holds `root`: its
 * layout effects run once the root is in place.
 */
function useDrawnParts(
  parts: ReadingParts,
  root: RefObject<HTMLDivElement | null>,
  onWholeChange: ((whole: boolean) => void) | undefined,
): number {
  const [drawn, setDrawn] = useState({ parts, count: 1 });
  let count = drawn.count;
  if (drawn.parts !== parts) {
    count = parts.countReaching(drawn.parts.endOf(drawn.count));
    setDrawn({ parts, count });
  }
  // The body whose start was drawn past the bottom of the view: its later
  // parts come one a frame.
  const filled = useRef<ReadingParts | null>(null);
  const reported = useRef<boolean | null>(null);
  const report = useRef(onWholeChange);
  useLayoutEffect(() => {
    report.current = onWholeChange;
  });
  useLayoutEffect(() => {
    const whole = !parts.hasMore(count);
    if (reported.current !== whole) {
      reported.current = whole;
      report.current?.(whole);
    }
    if (whole) {
      parts.finish();
      return undefined;
    }
    if (filled.current !== parts) {
      const node = root.current;
      if (!node || !drawnPastView(node)) {
        // Still within this frame: twice the parts, so a body of any length
        // reaches the bottom in a few renders.
        setDrawn({ parts, count: count * 2 });
        return undefined;
      }
      filled.current = parts;
    }
    return afterNextFrame(() => {
      const started = performance.now();
      flushSync(() => setDrawn((current) => (current.parts === parts ? { parts, count: current.count + 1 } : current)));
      parts.measured(count, performance.now() - started);
    });
  }, [count, parts, root]);
  return count;
}

/** A text that takes every step of the reading of a note: a heading, an embed
 *  on a line of its own, a line of words with a link to a note under it. */
const WARM_READING_BODY = "# Note\n\n![[picture.png]]\nWords with [[Note]] and *more*.\n";

/** Reads `WARM_READING_BODY` through the whole pipeline an article part takes,
 *  parse, transforms and the tree of elements, and drops the result: the
 *  engine compiles the pipeline's functions when they first run, so the first
 *  article drawn does not pay for it (SPEC_READING_MODE.md, Ч0.6). React
 *  draws nothing of it: `ReactMarkdown` is a function of its options without
 *  hooks, and the elements it returns are never mounted. */
export function warmArticleReading(): void {
  const part = readingParts(WARM_READING_BODY).part(0);
  if (!part) return;
  ReactMarkdown({
    children: part.text,
    remarkPlugins: part.plugins,
    remarkRehypeOptions: READING_REMARK_REHYPE_OPTIONS,
    rehypePlugins: READING_REHYPE_PLUGINS,
    urlTransform: safeMarkdownUrl,
    components: ARTICLE_COMPONENTS,
  });
}

/**
 * An article body drawn by the reading pipeline (SPEC_READING_MODE.md, Ч0,
 * Ч13): wikilinks outside code, math and HTML, GFM, highlights, math,
 * callouts, note embeds and the note's sanitized HTML, each by its own
 * component. The body is parsed once: react-markdown is given the kept tree of
 * the rendered text (`readingTree`, Ч0.5), so drawing the article again
 * parses nothing. A long body is read and drawn in parts, its start in the
 * frame that shows the article and the rest a part a frame (Ч0.7). The
 * host (`ArticleBody` in Detail) keeps text selection and media actions and
 * lends its picture component.
 */
export function ArticleMarkdown({
  body,
  sourceSlug,
  vaultPath,
  thumbsRootPath,
  noteEmbeds,
  tasks,
  image,
  onOpenNote,
  rootRef,
  components,
  className,
  children,
  onWholeChange,
  lead = null,
  ...props
}: ArticleMarkdownProps) {
  const parts = useMemo(() => readingParts(body), [body]);
  const elements = useMemo(() => (components ? { ...ARTICLE_COMPONENTS, ...components } : ARTICLE_COMPONENTS), [components]);
  // The heading's line: the body's line breaks before the lead's offset. The
  // pre-processing of wikilinks keeps lines, so the heading's node starts on it.
  const leadUnderLine = lead === null || lead.offset === 0 ? null : body.slice(0, lead.offset).split("\n").length;
  const leadNode = lead?.node ?? null;
  const state = useMemo<ArticleState>(
    () => ({ body, sourceSlug, vaultPath, thumbsRootPath, noteEmbeds, tasks, Image: image, onOpenNote, leadUnderLine, lead: leadNode }),
    [body, image, leadNode, leadUnderLine, noteEmbeds, onOpenNote, sourceSlug, tasks, thumbsRootPath, vaultPath],
  );
  // The root is the host's too (`rootRef`) and the parts' own.
  const ownRoot = useRef<HTMLDivElement | null>(null);
  const setRoot = useCallback((node: HTMLDivElement | null) => {
    ownRoot.current = node;
    if (typeof rootRef === "function") rootRef(node);
    else if (rootRef) rootRef.current = node;
  }, [rootRef]);
  const count = useDrawnParts(parts, ownRoot, onWholeChange);
  const shown: ReactNode[] = [];
  for (let index = 0; index < count; index += 1) {
    const part = parts.part(index);
    if (!part) break;
    shown.push(<ArticlePart key={index} part={part} components={elements} follows={index > 0} />);
  }
  return (
    <div {...props} ref={setRoot} className={cn(ARTICLE_ROOT_CLASSES, className)}>
      <ArticleContext.Provider value={state}>
        {lead !== null && lead.offset === 0 ? lead.node : null}
        {shown}
      </ArticleContext.Provider>
      {children}
    </div>
  );
}
