// Live Preview on CodeMirror 6 (SPEC_EDITING.md, Л5, Л6, Л8): the presentation
// of `presentation.ts` as decorations of the window being drawn, editor blocks drawn
// as widgets from a state field (CodeMirror takes editor block decorations only from
// there), the containers of quotes and lists as editor block wrappers, and the
// rules of the stable frame: what an update does not change it does not
// touch; what changes the layout waits while the mouse button is pressed over
// a selection, during a composition and while an external change is applied,
// and decorations are then only carried through the changes (Л5.5).
//
// Widgets draw nothing themselves: the host (the editor's React side) mounts
// the reading pipeline's own components into their containers.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  Facet,
  Prec,
  RangeSet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
  type Text,
  type Transaction,
} from "@codemirror/state";
import {
  BlockWrapper,
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { noteInteractionIntent, type NotePart, type NoteInteractionIntent } from "@/lib/reading/intents";
import { editorBlockSource, editorBlocksOf, collectEditorBlocks, type EditorBlockKind, type EditorBlock } from "./editorBlocks";
import {
  footnoteNumbers,
  MUTED_SYNTAX_CLASS,
  presentationItems,
  type InlineWidgetSpec,
  type PresentationItem,
} from "./presentation";
import { externalChange } from "./reloadDiff";
import {
  concealEditorBlockEffect,
  isEditorBlockRevealed,
  revealEditorBlockEffect,
  revealField,
  revealWaitEffect,
  textLeftEffect,
  type RevealWait,
} from "./reveal";
import { toggleTaskSpec } from "./lists";
import { enterTableCell, enterTableFromText, tableEditor } from "./tableEditor";

/** Lines drawn around the visible part: the window moves only when the
 *  visible part leaves it, not on every scroll (Л5.6). */
export const PRESENTATION_WINDOW_MARGIN_LINES = 150;
/** How long the first frame may parse, so it is drawn without raw markup
 *  (Л5.4). */
export const INITIAL_PARSE_BUDGET_MS = 100;
/** The height of a line of the article, `leading-5`: an editor block not yet
 *  measured is as tall as its source until an editor block of its kind has been
 *  measured at the column's width (Л8.2). */
export const SOURCE_LINE_HEIGHT_PX = 20;
/** Measured heights kept for editor blocks not drawn now (Л8.2). */
export const EDITOR_BLOCK_HEIGHT_CACHE_LIMIT = 512;

/** What a widget's host draws. */
export type HostedWidget =
  | {
    type: "editorBlock";
    kind: EditorBlockKind;
    /** The editor block's own source, as the reading pipeline draws it. */
    source: string;
    /** Where each line of `source` starts, and where its text starts in the
     *  document, counted from the editor block's start (`editorBlockSource`). */
    lineStarts: readonly number[];
    lineOffsets: readonly number[];
    /** Whether it stands in a quote or a list item: a table there is edited
     *  as its container's source, not by the table editor (Л9.1). */
    nested: boolean;
  }
  | { type: "task"; checked: boolean; labelledBy: string }
  | { type: "math"; source: string }
  | { type: "media"; source: string }
  /** The parts of the earlier form the text does not show yet: the host
   *  draws them (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5). */
  | { type: "lead" };

/** The editor's side that draws widgets: the React portals of
 *  `EditorWidgets`. */
export interface EditorWidgetHost {
  mount(dom: HTMLElement, widget: HostedWidget): void;
  update(dom: HTMLElement, widget: HostedWidget): void;
  unmount(dom: HTMLElement): void;
}

/** What the editor knows of the notes its wikilinks name (Л6). */
export interface EditorLinkStatus {
  missing(note: string): boolean;
  request(note: string): void;
  subscribe(listener: () => void): () => void;
}

/** What one editor shares with its widgets: the host, the width of its
 *  column for measured heights, the prefix of its DOM ids. */
export interface EditorEnvironment {
  host: EditorWidgetHost | null;
  links: EditorLinkStatus | null;
  idPrefix: string;
  columnWidth: number;
}

/** The counters of the stable frame (Л5.4), for tests. */
export interface PresentationCounters {
  added: number;
  removed: number;
  kept: number;
  widgetsAdded: number;
  widgetsRemoved: number;
  widgetsKept: number;
  fullClears: number;
  deferred: Record<RevealWait, number>;
}

/** Fresh counters. */
export function presentationCounters(): PresentationCounters {
  return {
    added: 0,
    removed: 0,
    kept: 0,
    widgetsAdded: 0,
    widgetsRemoved: 0,
    widgetsKept: 0,
    fullClears: 0,
    deferred: { pointer: 0, composition: 0, external: 0 },
  };
}

export const editorEnvironment = Facet.define<EditorEnvironment, EditorEnvironment>({
  combine: (values) => values[0] ?? { host: null, links: null, idPrefix: "mine-editor", columnWidth: 0 },
});

export const counterSink = Facet.define<PresentationCounters, PresentationCounters | null>({
  combine: (values) => values[0] ?? null,
});

/** The links of the window got their answers: draw again. */
const linksAnswered = StateEffect.define<null>();

/** The parts of the earlier form a note's text does not show yet, where the
 *  conversion will write them (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5): `at` is 0,
 *  before the first line, or a position of the line of the first-level heading
 *  the text starts with, after which they stand; `key` names the parts, so
 *  the same parts read again keep their place. They are no text: the caret
 *  passes them as it passes a line. */
export interface LeadParts {
  at: number;
  key: string;
}

/** The parts of the earlier form changed: drawn anew, or gone once the
 *  conversion wrote them into the text (Л4). */
export const setLeadParts = StateEffect.define<LeadParts | null>();

export const leadPartsField = StateField.define<LeadParts | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setLeadParts)) return effect.value;
    }
    if (value === null || value.at === 0 || !tr.docChanged) return value;
    // A line begun at the end of the heading stands above the parts, as it
    // would above their embeds.
    return { ...value, at: tr.changes.mapPos(value.at, 1) };
  },
});

/** What stands between the parts and the line next to them: nothing, or the
 *  distance of a paragraph of media (`my-5`). */
type LeadSpace = "none" | "space";

/** The widget of the parts of the earlier form: what the host draws in it,
 *  and the distance it keeps, as a widget of pictures keeps it (Л8.6): the
 *  converted note and the reading mode stand them where it does. */
class LeadPartsWidget extends WidgetType {
  constructor(readonly key: string, readonly above: LeadSpace, readonly below: LeadSpace) {
    super();
  }

  eq(other: LeadPartsWidget): boolean {
    return other.key === this.key && other.above === this.above && other.below === this.below;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = "cm-md-lead";
    dom.setAttribute("data-lead-above", this.above);
    dom.setAttribute("data-lead-below", this.below);
    mountHosted(view, dom, { type: "lead" });
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => view.requestMeasure());
      observer.observe(dom);
      resizeObservers.set(dom, observer);
    }
    return dom;
  }

  ignoreEvent(): boolean {
    return true;
  }

  destroy(dom: HTMLElement): void {
    unmountHosted(dom);
  }
}

/** The space the parts keep from the line under them: none past the end of
 *  the text or from a blank line that parts them from the next Markdown block, the
 *  paragraph's distance otherwise, the blank last line included. */
function leadSpaceBelow(doc: Text, number: number): LeadSpace {
  if (number > doc.lines || partingBlankLine(doc, number)) return "none";
  return "space";
}

/** The widget of the parts of the earlier form, before the first line or
 *  under the heading's line. */
function leadDecorations(state: EditorState): DecorationSet {
  const lead = state.field(leadPartsField);
  if (lead === null) return Decoration.none;
  const { doc } = state;
  if (lead.at === 0) {
    const widget = new LeadPartsWidget(lead.key, "none", leadSpaceBelow(doc, 1));
    return Decoration.set([Decoration.widget({ widget, block: true, side: -1 }).range(0)]);
  }
  const line = doc.lineAt(Math.min(lead.at, doc.length));
  const widget = new LeadPartsWidget(lead.key, "space", leadSpaceBelow(doc, line.number + 1));
  return Decoration.set([Decoration.widget({ widget, block: true, side: 1 }).range(line.to)]);
}

/** A measured editor block: its height, and what it says of the editor blocks of its
 *  kind. */
interface MeasuredEditorBlock {
  height: number;
  kind: EditorBlockKind;
  lines: number;
  width: number;
}

// Measured heights by column width and source (Л8.2).
const editorBlockHeights = new Map<string, MeasuredEditorBlock>();
// The measured editor blocks of each kind at each column width, summed: how tall a
// line of their source is drawn. A long note of tables or diagrams keeps
// its height when they are drawn, and its scroll does not jump (Л8.2).
const kindHeights = new Map<string, { height: number; lines: number }>();

function hashText(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function heightKey(width: number, source: string): string {
  return `${Math.round(width)}|${source.length}|${hashText(source)}`;
}

function kindKey(width: number, kind: EditorBlockKind): string {
  return `${Math.round(width)}|${kind}`;
}

/** Add a measured editor block to the sums of its kind, or take it away. */
function countKind(editorBlock: MeasuredEditorBlock, sign: 1 | -1) {
  const key = kindKey(editorBlock.width, editorBlock.kind);
  const sums = kindHeights.get(key) ?? { height: 0, lines: 0 };
  const next = { height: sums.height + sign * editorBlock.height, lines: sums.lines + sign * editorBlock.lines };
  if (next.lines > 0) kindHeights.set(key, next);
  else kindHeights.delete(key);
}

/** The height an editor block with `source` measured at `width`, if known. */
export function knownEditorBlockHeight(width: number, source: string): number | null {
  return editorBlockHeights.get(heightKey(width, source))?.height ?? null;
}

/** The height an editor block of `kind` with `lines` lines of source is expected to
 *  take at `width` before it is measured: its lines at the height a line of
 *  the measured editor blocks of its kind takes, else at the article's line. */
export function expectedEditorBlockHeight(width: number, kind: EditorBlockKind, lines: number): number {
  const sums = kindHeights.get(kindKey(width, kind));
  const perLine = sums && sums.lines > 0 ? sums.height / sums.lines : SOURCE_LINE_HEIGHT_PX;
  return Math.round(lines * perLine);
}

/** Keep the measured height of an editor block of `kind` with `lines` lines of
 *  source for when it is drawn again, and for the editor blocks of its kind not
 *  measured yet. */
export function rememberEditorBlockHeight(width: number, source: string, height: number, kind: EditorBlockKind, lines: number): void {
  const key = heightKey(width, source);
  const previous = editorBlockHeights.get(key);
  if (previous) {
    countKind(previous, -1);
    editorBlockHeights.delete(key);
  }
  const measured: MeasuredEditorBlock = { height, kind, lines, width };
  editorBlockHeights.set(key, measured);
  countKind(measured, 1);
  while (editorBlockHeights.size > EDITOR_BLOCK_HEIGHT_CACHE_LIMIT) {
    const oldest = editorBlockHeights.entries().next().value;
    if (oldest === undefined) break;
    editorBlockHeights.delete(oldest[0]);
    countKind(oldest[1], -1);
  }
}

const resizeObservers = new WeakMap<HTMLElement, ResizeObserver>();
const drawnObservers = new WeakMap<HTMLElement, MutationObserver>();
const mountedHosts = new WeakMap<HTMLElement, EditorWidgetHost>();

function mountHosted(view: EditorView, dom: HTMLElement, widget: HostedWidget) {
  const host = view.state.facet(editorEnvironment).host;
  if (!host) return;
  mountedHosts.set(dom, host);
  host.mount(dom, widget);
}

function unmountHosted(dom: HTMLElement) {
  mountedHosts.get(dom)?.unmount(dom);
  mountedHosts.delete(dom);
  resizeObservers.get(dom)?.disconnect();
  resizeObservers.delete(dom);
  drawnObservers.get(dom)?.disconnect();
  drawnObservers.delete(dom);
}

/** Until the host has drawn into an editor block's container, the container keeps
 *  the height the editor block is expected to take. CodeMirror measures a new
 *  widget in the frame it makes it, before the host's nodes are in it:
 *  an empty container would tell it the editor block has no height, and a note of
 *  many editor blocks would jump as they enter the view (Л5.6, Л8.2). */
function holdExpectedHeight(dom: HTMLElement, height: number) {
  if (height <= 0 || typeof MutationObserver === "undefined") return;
  dom.style.minHeight = `${height}px`;
  const drawn = new MutationObserver(() => {
    if (!dom.firstChild) return;
    dom.style.minHeight = "";
    drawn.disconnect();
    drawnObservers.delete(dom);
  });
  drawn.observe(dom, { childList: true });
  drawnObservers.set(dom, drawn);
}

function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** How a widget of pictures stands among the lines (SPEC_READING_MODE.md,
 *  Ч15; SPEC_EDITING.md, Л8.6). Lines have no margins, a blank line is what
 *  parts editor blocks: a widget keeps the distance of a paragraph of media,
 *  `my-5`, from a line above or below it that is not blank, once between
 *  two such widgets, and shows the marker of the list item it starts, so it
 *  stands where the reading mode stands it. The blank last line of the
 *  note parts nothing: it is where the text goes on, and the widget above it
 *  keeps its distance from it too, so the first letter under a lone picture
 *  moves nothing (SPEC_OPEN_ELEMENT_UNIFIED.md, «Расстояния у
 *  виджета медиа»). */
export interface MediaPlacement {
  spaceBefore: boolean;
  spaceAfter: boolean;
  listItem: boolean;
}

const NO_PLACEMENT: MediaPlacement = { spaceBefore: false, spaceAfter: false, listItem: false };

/** Whether line `number` of `doc` shows nothing but quote markers: a blank
 *  line, a line's height between editor blocks. */
function blankLine(doc: Text, number: number): boolean {
  return /^[ \t>\r]*$/.test(doc.line(number).text);
}

/** Whether line `number` of `doc` is a blank line that parts two Markdown blocks:
 *  any blank line but the last line of the note. The last line, blank, is
 *  where the text goes on: a widget keeps its distance from it as from a
 *  line of text. Enter there leaves the caret where it stood: the line it
 *  leaves turns a parting blank line, and the widget's distance becomes its
 *  height. */
function partingBlankLine(doc: Text, number: number): boolean {
  return number < doc.lines && blankLine(doc, number);
}

/**
 * Where a widget of pictures `editorBlock` keeps its distance (Л8.6): above,
 * unless it starts the note, the line above is blank or its source shows
 * above it; below, unless it ends the note, the line below is a blank line
 * that parts it from the next Markdown block or starts another widget of pictures,
 * which keeps the distance itself.
 * `widgetOfPicturesAt` tells whether a widget of pictures drawn as one
 * starts at a position.
 */
export function mediaPlacement(
  doc: Text,
  editorBlock: EditorBlock,
  revealed: boolean,
  widgetOfPicturesAt: (pos: number) => boolean,
): MediaPlacement {
  if (editorBlock.kind !== "media") return NO_PLACEMENT;
  const first = doc.lineAt(editorBlock.from).number;
  const last = doc.lineAt(editorBlock.to).number;
  const spaceBefore = !revealed && first > 1 && !blankLine(doc, first - 1);
  const spaceAfter = last < doc.lines && !partingBlankLine(doc, last + 1) && !widgetOfPicturesAt(doc.line(last + 1).from);
  // A revealed item shows its marker in its source line.
  return { spaceBefore, spaceAfter, listItem: editorBlock.startsItem && !revealed };
}

function samePlacement(left: MediaPlacement, right: MediaPlacement): boolean {
  return left.spaceBefore === right.spaceBefore && left.spaceAfter === right.spaceAfter && left.listItem === right.listItem;
}

/** An editor block drawn by the reading pipeline in place of its lines (Л8.1). */
export class EditorBlockWidget extends WidgetType {
  constructor(
    readonly widget: Extract<HostedWidget, { type: "editorBlock" }>,
    readonly environment: EditorEnvironment,
    readonly lines: number,
    readonly inList: boolean,
    readonly placement: MediaPlacement = NO_PLACEMENT,
  ) {
    super();
  }

  eq(other: EditorBlockWidget): boolean {
    return other.widget.kind === this.widget.kind
      && other.widget.source === this.widget.source
      && other.inList === this.inList
      && samePlacement(other.placement, this.placement)
      && sameNumbers(other.widget.lineOffsets, this.widget.lineOffsets);
  }

  /** What its measured height is kept by: its source, and the distance it
   *  keeps from the lines round it. */
  private get heightSource(): string {
    const { spaceBefore, spaceAfter } = this.placement;
    return spaceBefore || spaceAfter ? `${spaceBefore ? 1 : 0}${spaceAfter ? 1 : 0}\u0000${this.widget.source}` : this.widget.source;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = "cm-md-editor-block";
    dom.setAttribute("data-editor-block", this.widget.kind);
    if (this.inList) dom.setAttribute("data-in-list", "");
    if (this.placement.spaceBefore) dom.setAttribute("data-space-before", "");
    if (this.placement.spaceAfter) dom.setAttribute("data-space-after", "");
    if (this.placement.listItem) dom.setAttribute("data-list-item", "");
    holdExpectedHeight(dom, this.estimatedHeight);
    mountHosted(view, dom, this.widget);
    if (typeof ResizeObserver !== "undefined") {
      const { kind } = this.widget;
      const source = this.heightSource;
      const { environment, lines } = this;
      const observer = new ResizeObserver(() => {
        const height = dom.getBoundingClientRect().height;
        if (height > 0) rememberEditorBlockHeight(environment.columnWidth, source, height, kind, lines);
        view.requestMeasure();
      });
      observer.observe(dom);
      resizeObservers.set(dom, observer);
    }
    return dom;
  }

  /** A table of the top level keeps its DOM node through edits: its editor,
   *  its sideways scroll and its frozen widths live there (Л9.2, Л9.5). */
  updateDOM(dom: HTMLElement, view: EditorView, from: EditorBlockWidget): boolean {
    if (this.widget.kind !== "table" || this.widget.nested || from.widget.kind !== "table" || from.widget.nested) return false;
    (mountedHosts.get(dom) ?? view.state.facet(editorEnvironment).host)?.update(dom, this.widget);
    return true;
  }

  get estimatedHeight(): number {
    const width = this.environment.columnWidth;
    return knownEditorBlockHeight(width, this.heightSource) ?? expectedEditorBlockHeight(width, this.widget.kind, this.lines);
  }

  ignoreEvent(): boolean {
    return true;
  }

  destroy(dom: HTMLElement): void {
    unmountHosted(dom);
  }
}

/** A widget in a line drawn by the host: a task's box, a formula, a
 *  picture or a note embed among words. */
class HostedInlineWidget extends WidgetType {
  constructor(readonly widget: Exclude<HostedWidget, { type: "editorBlock" }>) {
    super();
  }

  eq(other: HostedInlineWidget): boolean {
    return JSON.stringify(other.widget) === JSON.stringify(this.widget);
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = `cm-md-inline-${this.widget.type}`;
    mountHosted(view, dom, this.widget);
    return dom;
  }

  updateDOM(dom: HTMLElement, view: EditorView, from: HostedInlineWidget): boolean {
    if (from.widget.type !== this.widget.type) return false;
    const host = mountedHosts.get(dom) ?? view.state.facet(editorEnvironment).host;
    host?.update(dom, this.widget);
    return true;
  }

  ignoreEvent(): boolean {
    return true;
  }

  destroy(dom: HTMLElement): void {
    unmountHosted(dom);
  }
}

/** A footnote's number, as the reading mode draws the reference (Ч10). */
class FootnoteWidget extends WidgetType {
  constructor(readonly number: number) {
    super();
  }

  eq(other: FootnoteWidget): boolean {
    return other.number === this.number;
  }

  toDOM(): HTMLElement {
    const sup = document.createElement("sup");
    sup.className = "cm-md-footnote";
    const link = document.createElement("a");
    link.textContent = String(this.number);
    sup.appendChild(link);
    return sup;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** A rule, `---` (Л6). */
class RuleWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-rule";
    wrapper.appendChild(document.createElement("hr"));
    return wrapper;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

const CONCEAL = Decoration.replace({});
const MUTE = Decoration.mark({ class: MUTED_SYNTAX_CLASS });

/** The id of the label of the task whose line starts at `lineFrom`. */
export function taskLabelId(environment: EditorEnvironment, lineFrom: number): string {
  return `${environment.idPrefix}-task-${lineFrom}`;
}

function inlineWidget(spec: InlineWidgetSpec, environment: EditorEnvironment, state: EditorState): WidgetType {
  switch (spec.kind) {
    case "task":
      return new HostedInlineWidget({
        type: "task",
        checked: spec.checked,
        labelledBy: taskLabelId(environment, state.doc.lineAt(spec.item).from),
      });
    case "math":
      return new HostedInlineWidget({ type: "math", source: spec.source });
    case "media":
      return new HostedInlineWidget({ type: "media", source: spec.source });
    case "footnote":
      return new FootnoteWidget(spec.number);
    case "rule":
      return new RuleWidget();
  }
}

/** The decorations, wrappers and atomic ranges of a list of items. Items
 *  that would hide or replace a line break become muted source: inline
 *  decorations of a plugin may not cross lines. */
export function itemsToDecorations(items: readonly PresentationItem[], state: EditorState) {
  const environment = state.facet(editorEnvironment);
  const decorations: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const wrappers: Range<BlockWrapper>[] = [];
  const crossesLine = (from: number, to: number) => state.doc.lineAt(from).to < to;
  for (const item of items) {
    switch (item.type) {
      case "conceal":
        if (crossesLine(item.from, item.to)) decorations.push(MUTE.range(item.from, item.to));
        else {
          decorations.push(CONCEAL.range(item.from, item.to));
          if (state.sliceDoc(item.from, item.to) === "\r") atomic.push(CONCEAL.range(item.from, item.to));
        }
        break;
      case "mute":
        decorations.push(MUTE.range(item.from, item.to));
        break;
      case "mark":
        decorations.push(Decoration.mark({
          tagName: item.tagName,
          class: item.className,
          attributes: item.attributes,
        }).range(item.from, item.to));
        break;
      case "line": {
        const attributes: Record<string, string> = { ...item.attributes, class: item.className };
        if (item.attributes && "data-task-item" in item.attributes) attributes.id = taskLabelId(environment, item.from);
        decorations.push(Decoration.line({ attributes }).range(item.from));
        break;
      }
      case "widget":
        if (crossesLine(item.from, item.to)) decorations.push(MUTE.range(item.from, item.to));
        else decorations.push(Decoration.replace({ widget: inlineWidget(item.widget, environment, state) }).range(item.from, item.to));
        break;
      case "wrapper":
        wrappers.push(BlockWrapper.create({ tagName: item.tagName, attributes: item.attributes, rank: item.rank }).range(item.from, item.to));
        break;
    }
  }
  return {
    decorations: Decoration.set(decorations, true),
    atomic: Decoration.set(atomic, true),
    wrappers: BlockWrapper.set(wrappers, true),
  };
}

/** The decorations of the editor blocks drawn as widgets (Л8): an editor block in place of
 *  its lines; a revealed picture or embed under its source line (Л6).
 *  `editorBlocks` are every editor block that touches the document up to `coveredTo`. */
function editorBlockDecorations(state: EditorState, editorBlocks: readonly EditorBlock[], coveredTo = state.doc.length): Range<Decoration>[] {
  const reveal = state.field(revealField);
  const environment = state.facet(editorEnvironment);
  const ranges: Range<Decoration>[] = [];
  const picturesAt = new Set(editorBlocks.filter((editorBlock) => editorBlock.kind === "media" && !isEditorBlockRevealed(reveal, editorBlock)).map((editorBlock) => editorBlock.from));
  const widgetOfPicturesAt = (pos: number) => (pos <= coveredTo
    ? picturesAt.has(pos)
    : editorBlocksOf(state, pos, pos).some((editorBlock) => editorBlock.kind === "media" && editorBlock.from === pos && !isEditorBlockRevealed(reveal, editorBlock)));
  for (const editorBlock of editorBlocks) {
    const revealed = isEditorBlockRevealed(reveal, editorBlock);
    if (revealed && editorBlock.kind !== "media") continue;
    const source = editorBlockSource(state.doc, editorBlock);
    const lineStarts: number[] = [];
    const lineOffsets: number[] = [];
    let offset = 0;
    for (const line of source.text.split("\n")) {
      lineStarts.push(offset);
      lineOffsets.push(source.toDocument(offset) - editorBlock.from);
      offset += line.length + 1;
    }
    const widget = new EditorBlockWidget(
      { type: "editorBlock", kind: editorBlock.kind, source: source.text, lineStarts, lineOffsets, nested: editorBlock.containers.length > 0 },
      environment,
      state.doc.lineAt(editorBlock.to).number - state.doc.lineAt(editorBlock.from).number + 1,
      editorBlock.containers.some((container) => container.kind === "item"),
      mediaPlacement(state.doc, editorBlock, revealed, widgetOfPicturesAt),
    );
    if (revealed) ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(editorBlock.to));
    else ranges.push(Decoration.replace({ widget, block: true }).range(editorBlock.from, editorBlock.to));
  }
  return ranges;
}

/** The changed range of a transaction in the new document, grown to whole
 *  top-level editor blocks. */
function changedRegion(tr: Transaction): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    from = Math.min(from, fromB);
    to = Math.max(to, toB);
  });
  if (from > to) return null;
  const tree = syntaxTree(tr.state);
  const top = tree.topNode;
  const start = top.childBefore(from + 1) ?? top.childAfter(from);
  const end = top.childAfter(to - 1) ?? top.childBefore(to);
  return {
    from: Math.min(from, start ? tr.state.doc.lineAt(start.from).from : from),
    to: Math.max(to, end ? tr.state.doc.lineAt(Math.min(end.to, tr.state.doc.length)).to : to),
  };
}

function countWidgets(before: DecorationSet, after: DecorationSet, counters: PresentationCounters | null) {
  if (!counters) return;
  const keys = (set: DecorationSet) => {
    const found = new Map<string, WidgetType | undefined>();
    const cursor = set.iter();
    for (; cursor.value; cursor.next()) found.set(`${cursor.from}:${cursor.to}`, cursor.value.spec.widget);
    return found;
  };
  const old = keys(before);
  const next = keys(after);
  for (const [key, widget] of next) {
    const previous = old.get(key);
    if (previous && widget && (previous === widget || widget.eq(previous))) counters.widgetsKept += 1;
    else counters.widgetsAdded += 1;
  }
  for (const [key, widget] of old) {
    const now = next.get(key);
    if (!now || !widget || !(now === widget || now.eq(widget))) counters.widgetsRemoved += 1;
  }
}

/** The editor block widgets and whether they wait for a rebuild: changes made
 *  while the presentation waited were only carried through (Л5.5). */
interface EditorBlockWidgets {
  set: DecorationSet;
  stale: boolean;
}

/** The region where the revealed editor blocks changed between `before` and
 *  `after`. */
function revealRegion(state: EditorState, before: readonly number[], after: readonly number[]): { from: number; to: number } | null {
  const changed = [...before.filter((start) => !after.includes(start)), ...after.filter((start) => !before.includes(start))]
    .map((start) => Math.min(start, state.doc.length));
  if (changed.length === 0) return null;
  const from = Math.min(...changed);
  const last = Math.max(...changed);
  const editorBlock = editorBlocksOf(state, last, last).find((candidate) => candidate.from <= last && last <= candidate.to);
  return { from: state.doc.lineAt(from).from, to: Math.max(state.doc.lineAt(last).to, editorBlock?.to ?? 0) };
}

/** Rebuild the widgets of `region` and of the lines next to it: a widget of
 *  pictures keeps its distance by the lines round it (Л8.6). */
function rebuildRegion(state: EditorState, set: DecorationSet, changed: { from: number; to: number }): DecorationSet {
  const doc = state.doc;
  const region = {
    from: doc.lineAt(Math.max(0, doc.lineAt(changed.from).from - 1)).from,
    to: doc.lineAt(Math.min(doc.length, doc.lineAt(changed.to).to + 1)).to,
  };
  const editorBlocks = collectEditorBlocks(syntaxTree(state), doc, region.from, region.to);
  return set.update({
    filterFrom: region.from,
    filterTo: region.to,
    filter: (from, to) => to < region.from || from > region.to,
    add: editorBlockDecorations(state, editorBlocks, region.to),
    sort: true,
  });
}

/** The editor blocks drawn as widgets (Л5.6, Л8): built from the tree, kept through
 *  edits and rebuilt only where the document changed and where what is
 *  revealed changed; whole again when the parse reaches further or after a
 *  wait. */
export const editorBlockField = StateField.define<EditorBlockWidgets>({
  create(state) {
    return { set: Decoration.set(editorBlockDecorations(state, editorBlocksOf(state)), true), stale: false };
  },
  update(value, tr) {
    const before = tr.startState.field(revealField);
    const after = tr.state.field(revealField);
    const treeChanged = syntaxTree(tr.startState) !== syntaxTree(tr.state);
    const waits = tr.isUserEvent("input.type.compose") || after.waits.size > 0 || tr.annotation(externalChange) === true;
    const counters = tr.state.facet(counterSink);
    const mapped = tr.docChanged ? value.set.map(tr.changes) : value.set;
    if (waits) {
      if (!tr.docChanged && before.editorBlocks === after.editorBlocks && before.pictures === after.pictures) return value;
      return { set: mapped, stale: true };
    }
    const revealChanged = before.editorBlocks !== after.editorBlocks || before.pictures !== after.pictures;
    if (!value.stale && !tr.docChanged && !revealChanged && !treeChanged) return value;
    let next: DecorationSet;
    if (value.stale || (treeChanged && !tr.docChanged)) {
      next = Decoration.set(editorBlockDecorations(tr.state, editorBlocksOf(tr.state)), true);
      if (counters) counters.fullClears += 1;
    } else {
      next = mapped;
      const changed = tr.docChanged ? changedRegion(tr) : null;
      if (changed) next = rebuildRegion(tr.state, next, changed);
      const revealed = revealChanged
        ? revealRegion(tr.state, [...before.editorBlocks, ...before.pictures], [...after.editorBlocks, ...after.pictures])
        : null;
      if (revealed) next = rebuildRegion(tr.state, next, revealed);
    }
    countWidgets(mapped, next, counters);
    return { set: next, stale: false };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.set),
});

/** The window drawn around the visible part (Л5.6). */
function windowAround(view: EditorView): { from: number; to: number } {
  const doc = view.state.doc;
  const { from, to } = view.viewport;
  const first = Math.max(1, doc.lineAt(from).number - PRESENTATION_WINDOW_MARGIN_LINES);
  const last = Math.min(doc.lines, doc.lineAt(to).number + PRESENTATION_WINDOW_MARGIN_LINES);
  return { from: doc.line(first).from, to: doc.line(last).to };
}

function countDecorations(before: DecorationSet, after: DecorationSet, counters: PresentationCounters | null) {
  if (!counters) return;
  const keys = (set: DecorationSet) => {
    const found: Array<{ key: string; value: Decoration }> = [];
    for (const cursor = set.iter(); cursor.value; cursor.next()) found.push({ key: `${cursor.from}:${cursor.to}`, value: cursor.value });
    return found;
  };
  const old = keys(before);
  const next = keys(after);
  const matches = (left: Decoration, right: Decoration) => left === right || left.eq(right);
  const unused = [...old];
  for (const entry of next) {
    const index = unused.findIndex((candidate) => candidate.key === entry.key && matches(candidate.value, entry.value));
    if (index >= 0) {
      counters.kept += 1;
      unused.splice(index, 1);
    } else {
      counters.added += 1;
    }
  }
  counters.removed += unused.length;
}

/** The presentation of the window: inline and line decorations, the
 *  wrappers of quotes and lists, the atomic `\r` of line endings. */
class PresentationView {
  decorations: DecorationSet = Decoration.none;
  atomic: DecorationSet = Decoration.none;
  wrappers: RangeSet<BlockWrapper> = RangeSet.empty;
  private window: { from: number; to: number };
  private pending = false;
  private linksQueued = false;
  private destroyed = false;
  private readonly unsubscribe: (() => void) | null;

  constructor(private readonly view: EditorView) {
    this.window = windowAround(view);
    ensureSyntaxTree(view.state, this.window.to, INITIAL_PARSE_BUDGET_MS);
    this.build(view.state);
    const links = view.state.facet(editorEnvironment).links;
    this.unsubscribe = links?.subscribe(() => {
      if (this.linksQueued) return;
      this.linksQueued = true;
      queueMicrotask(() => {
        this.linksQueued = false;
        if (!this.destroyed) this.view.dispatch({ effects: linksAnswered.of(null) });
      });
    }) ?? null;
  }

  update(update: ViewUpdate) {
    const state = update.state;
    const reveal = state.field(revealField);
    const before = update.startState.field(revealField);
    const composing = update.view.composing || update.transactions.some((tr) => tr.isUserEvent("input.type.compose"));
    const external = update.transactions.some((tr) => tr.annotation(externalChange) === true);
    const counters = state.facet(counterSink);
    if (composing || external || reveal.waits.size > 0) {
      if (update.docChanged) {
        this.decorations = this.decorations.map(update.changes);
        this.atomic = this.atomic.map(update.changes);
        this.wrappers = this.wrappers.map(update.changes);
        this.window = {
          from: update.changes.mapPos(this.window.from, -1),
          to: update.changes.mapPos(this.window.to, 1),
        };
      }
      if (update.docChanged || reveal !== before || update.viewportChanged) {
        this.pending = true;
        if (counters) {
          const reason: RevealWait = composing ? "composition" : external ? "external" : [...reveal.waits][0] ?? "pointer";
          counters.deferred[reason] += 1;
        }
      }
      return;
    }
    const { from, to } = update.view.viewport;
    const outside = from < this.window.from || to > this.window.to;
    if (outside) this.window = windowAround(update.view);
    else if (update.docChanged) {
      this.window = {
        from: update.changes.mapPos(this.window.from, -1),
        to: Math.min(state.doc.length, update.changes.mapPos(this.window.to, 1)),
      };
    }
    const treeChanged = syntaxTree(state) !== syntaxTree(update.startState);
    const linksChanged = update.transactions.some((tr) => tr.effects.some((effect) => effect.is(linksAnswered)));
    const editorBlocksChanged = state.field(editorBlockField).set !== update.startState.field(editorBlockField).set;
    if (this.pending || outside || update.docChanged || treeChanged || reveal !== before || linksChanged || editorBlocksChanged) {
      this.pending = false;
      this.build(state);
    }
  }

  private build(state: EditorState) {
    const environment = state.facet(editorEnvironment);
    const tree = syntaxTree(state);
    let numbers: Map<string, number> | null = null;
    const items = presentationItems({
      state,
      tree,
      reveal: state.field(revealField),
      from: Math.min(this.window.from, state.doc.length),
      to: Math.min(this.window.to, state.doc.length),
      linkMissing: (note) => {
        const links = environment.links;
        if (!links) return false;
        links.request(note);
        return links.missing(note);
      },
      footnoteNumber: (label) => {
        numbers ??= footnoteNumbers(tree, state.doc);
        return numbers.get(label.toLowerCase()) ?? null;
      },
    });
    const built = itemsToDecorations(items, state);
    countDecorations(this.decorations, built.decorations, state.facet(counterSink));
    this.decorations = built.decorations;
    this.atomic = built.atomic;
    this.wrappers = built.wrappers;
  }

  destroy() {
    this.destroyed = true;
    this.unsubscribe?.();
  }
}

export const presentationPlugin = ViewPlugin.fromClass(PresentationView, {
  decorations: (plugin) => plugin.decorations,
});

/** The editor block whose widget stands in `[from, to]` of the editor block field. */
function widgetEditorBlockAt(state: EditorState, pos: number, side: "starts" | "ends"): EditorBlock | null {
  const editorBlocks = editorBlocksOf(state, Math.max(0, pos - 1), Math.min(state.doc.length, pos + 1));
  const reveal = state.field(revealField);
  return editorBlocks.find((editorBlock) => !isEditorBlockRevealed(reveal, editorBlock) && (side === "starts" ? editorBlock.from === pos : editorBlock.to === pos)) ?? null;
}

/** The editor block the main selection holds exactly, if it does (Л5.3). */
export function selectedEditorBlock(state: EditorState): EditorBlock | null {
  const main = state.selection.main;
  if (main.empty) return null;
  return editorBlocksOf(state, main.from, main.to).find((editorBlock) => editorBlock.from === main.from && editorBlock.to === main.to) ?? null;
}

function selectEditorBlock(view: EditorView, editorBlock: EditorBlock): boolean {
  view.dispatch({ selection: EditorSelection.range(editorBlock.from, editorBlock.to), scrollIntoView: true, userEvent: "select" });
  return true;
}

function placeCaret(view: EditorView, pos: number): boolean {
  view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true, userEvent: "select" });
  return true;
}

/** What an editor block widget is as a part of the note (Л11.1). */
export function editorBlockPart(kind: EditorBlockKind): NotePart {
  switch (kind) {
    case "code":
      return { kind: "code" };
    case "mermaid":
      return { kind: "mermaid" };
    case "math":
      return { kind: "math" };
    case "callout":
      return { kind: "callout" };
    case "table":
      return { kind: "table" };
    case "html":
      return { kind: "html" };
    case "media":
      return { kind: "image" };
  }
}

/**
 * The editor carries out what an event on an editor block means (Л11.1): the editor block's
 * source, its choice or the caret. Every intent is handled; the ones the
 * editor has no part in say why.
 */
export function carryOutEditorBlockIntent(view: EditorView, editorBlock: EditorBlock, intent: NoteInteractionIntent): boolean {
  switch (intent.kind) {
    case "RevealEditorBlock":
      view.dispatch({
        selection: EditorSelection.cursor(editorBlock.from),
        effects: revealEditorBlockEffect.of(editorBlock.from),
        scrollIntoView: true,
        userEvent: "select",
      });
      return true;
    // A table of the top level opens its first cell in the table editor;
    // one in a quote or a list item shows its source (Л9.1, Л9.2).
    case "EnterTableCell":
      if (editorBlock.kind === "table" && editorBlock.containers.length === 0) {
        return enterTableCell(view, editorBlock, { row: 0, col: 0 }, { kind: "start" });
      }
      return carryOutEditorBlockIntent(view, editorBlock, { kind: "RevealEditorBlock" });
    case "SelectEditorBlock":
      return selectEditorBlock(view, editorBlock);
    case "PlaceCaret":
      return placeCaret(view, editorBlock.from);
    // An editor block's own links, boxes and buttons act inside it: their events
    // never reach the editor as an editor block's.
    case "OpenNote":
    case "OpenExternal":
    case "JumpToAnchor":
    case "ToggleTask":
    case "OpenEmbed":
    case "OpenImagePreview":
    case "Nothing":
      return false;
    default: {
      const unhandled: never = intent;
      return unhandled;
    }
  }
}

/** A click on an editor block widget's own content carries out what it means
 *  (Л5.3): the editor block's source, its choice, a table's cell, or the caret on
 *  the line of pictures beside them. */
export function activateEditorBlockWidget(view: EditorView, dom: HTMLElement, intent: NoteInteractionIntent): boolean {
  const pos = view.posAtDOM(dom);
  const editorBlock = editorBlocksOf(view.state, pos, pos).find((candidate) => candidate.from === pos)
    ?? editorBlocksOf(view.state, pos, pos).find((candidate) => candidate.from <= pos && pos <= candidate.to);
  if (!editorBlock) return false;
  const handled = carryOutEditorBlockIntent(view, editorBlock, intent);
  view.focus();
  return handled;
}

/** A click on a task's box in the editor (Л7.4): its sign changes, the caret
 *  stays. */
export function toggleTaskWidget(view: EditorView, dom: HTMLElement): boolean {
  const spec = toggleTaskSpec(view.state, view.posAtDOM(dom));
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

/** The caret on the line of a paragraph of pictures, which then shows its
 *  source over them (Л5.3): its first line coming from above, its last
 *  from below, at `column` of that line, or at the line's start from above
 *  and its end from below. */
function placeCaretOnPictures(view: EditorView, editorBlock: EditorBlock, fromAbove: boolean, column: number | null): boolean {
  const line = view.state.doc.lineAt(fromAbove ? editorBlock.from : editorBlock.to);
  const offset = column ?? (fromAbove ? 0 : line.length);
  return placeCaret(view, line.from + Math.min(offset, line.length));
}

/** ↑ and ↓ onto an editor block widget choose it, and onto pictures put the caret
 *  on their line; from a chosen editor block they go on to the line beyond it
 *  (Л5.3). */
function verticalMove(forward: boolean) {
  return (view: EditorView): boolean => {
    const state = view.state;
    const chosen = selectedEditorBlock(state);
    if (chosen && chosen.kind !== "media") {
      if (forward) {
        if (chosen.to >= state.doc.length) return placeCaret(view, chosen.to);
        const next = widgetEditorBlockAt(state, chosen.to + 1, "starts");
        return next ? arriveAtEditorBlock(view, next, true, 0) : placeCaret(view, chosen.to + 1);
      }
      if (chosen.from === 0) return placeCaret(view, 0);
      const previous = widgetEditorBlockAt(state, chosen.from - 1, "ends");
      return previous ? arriveAtEditorBlock(view, previous, false, null) : placeCaret(view, chosen.from - 1);
    }
    const main = state.selection.main;
    if (!main.empty) return false;
    const line = state.doc.lineAt(main.head);
    const column = main.head - line.from;
    const target = view.moveVertically(main, forward);
    if (forward) {
      if (line.to >= state.doc.length || target.head <= line.to) return false;
      const next = widgetEditorBlockAt(state, line.to + 1, "starts");
      return next ? arriveAtEditorBlock(view, next, true, column) : false;
    }
    if (line.from === 0 || target.head >= line.from) return false;
    const previous = widgetEditorBlockAt(state, line.from - 1, "ends");
    return previous ? arriveAtEditorBlock(view, previous, false, column) : false;
  };
}

/** ↑ ↓ onto an editor block: pictures take the caret on their line, at `column`
 *  of the line the caret leaves (Л5.3); a table of the top level opens its
 *  header or its last row in the cell under the caret (Л9.6); any other
 *  editor block is chosen (Л5.3). */
function arriveAtEditorBlock(view: EditorView, editorBlock: EditorBlock, fromAbove: boolean, column: number | null): boolean {
  if (editorBlock.kind === "media") return placeCaretOnPictures(view, editorBlock, fromAbove, column);
  if (editorBlock.kind !== "table" || editorBlock.containers.length > 0) return selectEditorBlock(view, editorBlock);
  const x = view.coordsAtPos(view.state.selection.main.head)?.left ?? null;
  return enterTableFromText(view, editorBlock, fromAbove, x);
}

/** ← and → at the edge of a line next to an editor block widget choose it, and
 *  next to pictures put the caret at the near end of their line (Л5.3). */
function horizontalMove(forward: boolean) {
  return (view: EditorView): boolean => {
    const state = view.state;
    const chosen = selectedEditorBlock(state);
    if (chosen && chosen.kind !== "media") {
      if (forward) return placeCaret(view, Math.min(state.doc.length, chosen.to + (chosen.to < state.doc.length ? 1 : 0)));
      return placeCaret(view, Math.max(0, chosen.from - (chosen.from > 0 ? 1 : 0)));
    }
    const main = state.selection.main;
    if (!main.empty) return false;
    const line = state.doc.lineAt(main.head);
    if (forward && main.head === line.to && line.to < state.doc.length) {
      const next = widgetEditorBlockAt(state, line.to + 1, "starts");
      if (!next) return false;
      return next.kind === "media" ? placeCaretOnPictures(view, next, true, null) : selectEditorBlock(view, next);
    }
    if (!forward && main.head === line.from && line.from > 0) {
      const previous = widgetEditorBlockAt(state, line.from - 1, "ends");
      if (!previous) return false;
      return previous.kind === "media" ? placeCaretOnPictures(view, previous, false, null) : selectEditorBlock(view, previous);
    }
    return false;
  };
}

/** Enter on a chosen editor block shows its source with the caret at its start. */
function enterEditorBlock(view: EditorView): boolean {
  const chosen = selectedEditorBlock(view.state);
  if (!chosen) return false;
  const intent = noteInteractionIntent({ surface: "editing", part: editorBlockPart(chosen.kind), event: "enter", selected: true });
  return carryOutEditorBlockIntent(view, chosen, intent);
}

/** Escape from an editor block's source chooses the editor block; from a chosen editor block it
 *  puts the caret after it (Л5.3). Pictures show their source by the caret
 *  alone, as text does: Escape there is not the editor's. */
function escapeEditorBlock(view: EditorView): boolean {
  const state = view.state;
  const reveal = state.field(revealField);
  const head = state.selection.main.head;
  for (const start of reveal.editorBlocks) {
    const editorBlock = editorBlocksOf(state, start, start).find((candidate) => candidate.from === start);
    if (editorBlock && editorBlock.from <= head && head <= editorBlock.to) {
      view.dispatch({
        selection: EditorSelection.range(editorBlock.from, editorBlock.to),
        effects: concealEditorBlockEffect.of(editorBlock.from),
        userEvent: "select",
      });
      return true;
    }
  }
  const chosen = selectedEditorBlock(state);
  if (!chosen || chosen.kind === "media") return false;
  return placeCaret(view, Math.min(state.doc.length, chosen.to + (chosen.to < state.doc.length ? 1 : 0)));
}

/** The keys of editor blocks (Л5.3). */
export const editorBlockKeymap = [
  { key: "ArrowDown", run: verticalMove(true) },
  { key: "ArrowUp", run: verticalMove(false) },
  { key: "ArrowRight", run: horizontalMove(true) },
  { key: "ArrowLeft", run: horizontalMove(false) },
  { key: "Enter", run: enterEditorBlock },
  { key: "Escape", run: escapeEditorBlock },
];

/** The chosen editor block wears `data-editor-block-selected` (Л8.4); its frame waits for
 *  the user's decision ЛВ7 (д). */
const selectedEditorBlockMarker = ViewPlugin.fromClass(class {
  constructor(view: EditorView) {
    this.mark(view);
  }

  update(update: ViewUpdate) {
    if (update.selectionSet || update.docChanged || update.viewportChanged) this.mark(update.view);
  }

  private mark(view: EditorView) {
    view.requestMeasure({
      read: () => {
        const chosen = selectedEditorBlock(view.state);
        return [...view.contentDOM.querySelectorAll<HTMLElement>("[data-editor-block]")].map((dom) => {
          const pos = view.posAtDOM(dom);
          return { dom, selected: chosen !== null && chosen.from === pos };
        });
      },
      write: (marks) => {
        for (const { dom, selected } of marks) dom.toggleAttribute("data-editor-block-selected", selected);
      },
    });
  }
});

/** The column width widgets measure their heights at (Л8.2). */
const columnWidthTracker = ViewPlugin.fromClass(class {
  constructor(view: EditorView) {
    this.track(view);
  }

  update(update: ViewUpdate) {
    if (update.geometryChanged) this.track(update.view);
  }

  private track(view: EditorView) {
    view.requestMeasure({
      read: () => view.contentDOM.clientWidth,
      write: (width) => {
        view.state.facet(editorEnvironment).columnWidth = width;
      },
    });
  }
});

function setWait(view: EditorView, reason: RevealWait, waiting: boolean) {
  view.dispatch({ effects: revealWaitEffect.of({ reason, waiting }) });
}

/** How long the end of a composition waits for CodeMirror to finish it
 *  before the presentation is rebuilt, at most. */
const COMPOSITION_END_RETRIES = 20;

/** The safe moments (Л5.5): the pointer pressed over the text and let go, a
 *  composition starting and ending. */
const safeMoments = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    const target = event.target;
    if (target instanceof Element && target.closest("[data-editor-block], .cm-md-inline-task, .cm-md-inline-media")) return false;
    setWait(view, "pointer", true);
    const release = () => {
      window.removeEventListener("mouseup", release, true);
      window.removeEventListener("blur", release);
      setWait(view, "pointer", false);
    };
    window.addEventListener("mouseup", release, true);
    window.addEventListener("blur", release);
    return false;
  },
  compositionstart(_event, view) {
    setWait(view, "composition", true);
    return false;
  },
  compositionend(_event, view) {
    let tries = 0;
    const finish = () => {
      tries += 1;
      if (view.composing && tries < COMPOSITION_END_RETRIES) {
        setTimeout(finish, 0);
        return;
      }
      setWait(view, "composition", false);
    };
    setTimeout(finish, 0);
    return false;
  },
});

/**
 * The caret leaves the text with the focus (SPEC_EDITING.md, Л16): what it
 * revealed hides, as when it leaves the line (Л5.3), and shows again when
 * the focus comes back to the selection the editor kept. The window losing
 * the focus (another app, a system dialog) keeps the caret in the text, and
 * so does a focus that moves into the editor itself (a table's cell). The
 * reveal changes in a microtask: a blur may come while the view updates.
 */
const revealFollowsFocus = EditorView.domEventHandlers({
  blur(event, view) {
    const to = event.relatedTarget;
    if (to instanceof Node && view.dom.contains(to)) return false;
    // Asked once the focus has landed: while it moves the document may say
    // it has none.
    queueMicrotask(() => {
      if (!view.dom.isConnected || !view.dom.ownerDocument.hasFocus() || view.hasFocus) return;
      if (!view.state.field(revealField).away) view.dispatch({ effects: textLeftEffect.of(true) });
    });
    return false;
  },
  focus(_event, view) {
    queueMicrotask(() => {
      if (view.dom.isConnected && view.state.field(revealField).away) view.dispatch({ effects: textLeftEffect.of(false) });
    });
    return false;
  },
});

/** Live Preview: reveal, editor blocks, presentation, wrappers and their keys. */
export function livePreview(): Extension {
  return [
    revealField,
    leadPartsField,
    EditorView.decorations.compute([leadPartsField, "doc"], leadDecorations),
    editorBlockField,
    presentationPlugin,
    EditorView.blockWrappers.of((view) => view.plugin(presentationPlugin)?.wrappers ?? RangeSet.empty),
    EditorView.atomicRanges.of((view) => view.plugin(presentationPlugin)?.atomic ?? Decoration.none),
    selectedEditorBlockMarker,
    columnWidthTracker,
    safeMoments,
    revealFollowsFocus,
    Prec.high(keymap.of(editorBlockKeymap)),
    tableEditor(),
  ];
}
