import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, memo, createContext, useContext, forwardRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { holdScrollUnderElementPress } from "@/lib/elementPressScroll";
import { useDraggable } from "@dnd-kit/core";
import type { IndexedElement, LightElement } from "@/types";
import {
  previewAssetUrl,
  fallbackThumbsRoot,
} from "@/lib/assets";
import { useElementPicturesVersion } from "@/lib/pictureVersions";
import { notePreviewLoaded, notePreviewMiss, previewGivenUp } from "@/lib/previewMisses";
import {
  deriveElementLayoutDescriptor,
  hasElementText,
  parsePreviewManifest,
  type ElementLayoutDescriptor,
  type ElementLayoutMedia,
  type ElementLayoutMediaItem,
  type ElementShownText,
} from "@/lib/elementLayout";
import { ElementColumnWidthContext, FeedShowContext, FeedTextPartsContext, useFeedDisplay } from "@/lib/feedDisplay";
import { withoutRepeatedName } from "@/lib/repeatedName";
import { provisionalMediaAspect } from "@/lib/elementAspect";
import {
  PreviewsPendingContext,
  elementPreviewState,
  type ElementPreviewState,
} from "@/lib/elementPreviewState";
import { normalizeFeedPlayback } from "@/lib/feedPlayback";
import {
  CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX,
  CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX,
  CONTENT_ELEMENT_TITLE_CLASSES,
  EDGE_TEXT_SIDE_PX,
  elementTextGap,
  elementTextStackHeight,
  EDGE_VISUAL_GAP_PX,
  edgeTextBottom,
  edgeTextTop,
  type ElementTextLine,
} from "@/lib/elementTypography";
import { ELEMENT_HOVER_ACTION_MIN_HEIGHT, elementTextMaxLines, computeElementHeight } from "@/lib/elementHeight";
import { buildFeedVideoPosterCandidates } from "@/lib/feedVideoPoster";
import { getNavigationLabel } from "@/lib/displayTitle";
import { renderSearchHighlightedText, searchExcerptText } from "@/lib/searchHighlight";
import {
  lightElementFromIndexed,
  uniqueDragElements,
  type ElementDragData,
} from "@/lib/elementDrag";
import { cn } from "@/lib/utils";
import { ElementCollectionsRow, ElementHoverMenu, ElementRaisedParts, type ElementMenuBadgeCommand } from "./ElementHoverMenu";
import { EDGE_FADE_WIDTH, createLiftFadeMaskStyle } from "@/lib/edgeFade";
import { useCollectionOrder } from "@/lib/elementCollections";
import { FeedVideoSurface } from "./FeedVideoSurface";
import { FeedVideoPoster } from "./FeedVideoPoster";
import { usePreparedPicture } from "@/hooks/usePreparedPicture";
import { PlayBadge } from "./PlayBadge";
import { CloudBadge } from "./CloudBadge";

const PriorityContext = createContext(false);
const usePriority = () => useContext(PriorityContext);
/// What the element's media slots paint when they have no preview to show,
/// resolved once per element in `ElementContentParts` (see `elementPreviewState`).
const PreviewStateContext = createContext<ElementPreviewState>("missing");
const usePreviewState = () => useContext(PreviewStateContext);
const contentElementPreviewTextStyle = {
  lineHeight: `${CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX}px`,
} as const;
const contentElementSingleLineTextStyle = {
  lineHeight: "16px",
} as const;
const elementFrameRenderStyle = {
  minHeight: ELEMENT_HOVER_ACTION_MIN_HEIGHT,
  contain: "layout paint style",
  transform: "translateZ(0)",
  backfaceVisibility: "hidden",
} as const;

// Per-slug thumbnail cache-buster. On a `thumb:updated` event the feed bumps a
// per-slug version (App → Grid → FeedElement) so a regenerated poster/thumbnail is
// refetched even when its file bytes were rewritten in place — APFS keeps the
// mtime, and the WebView would otherwise serve the stale image (or a
// previously-failed request) from its in-memory cache. `version <= 0` is the
// steady state and leaves the URL untouched, so an unversioned element renders a
// byte-identical URL to before.
function withThumbVersion(url: string, version: number | undefined): string {
  if (!version || version <= 0) return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${version}`;
}

interface FeedElementProps {
  element: LightElement;
  vaultPath: string;
  thumbsRootPath?: string;
  /** Per-slug cache-buster bumped on `thumb:updated`; see {@link withThumbVersion}. */
  thumbVersion?: number;
  priority?: boolean;
  allowPlayback?: boolean;
  openMoreMenuRequestSequence?: number;
  /** The keyboard's element shows the chord of its menu in the top row. */
  menuBadge?: ElementMenuBadgeCommand | null;
  /** The keyboard's element lifts as on hover, with no buttons (С8.5). */
  keyboardLift?: boolean;
  hoverEnabled?: boolean;
  /// Whether the pointer has arrived on this element: only then do its hover
  /// buttons and lift answer `:hover`. The feed arms the element a settling
  /// pointer reached, never one a sweep crosses (SPEC_ELEMENT_STATES.md, С8.6);
  /// outside the feed an element is always armed.
  hoverArmed?: boolean;
  /// A menu a right click opened on this element is up, or has closed and the
  /// pointer has not shown itself off the element since: the element keeps the
  /// look the pointer's hover gives it, though the hover engine answers
  /// nothing meanwhile (SPEC_ELEMENT_STATES.md, С7.8).
  menuHeld?: boolean;
  dragElements?: readonly LightElement[];
  clearSelectionOnDragStart?: () => void;
  onKeyboardMoreMenuOpenChange?: (open: boolean) => void;
  /// Any of the element's menus opened or closed — the overflow menu and Connect
  /// alike. The feed uses this to hold the element in place while a menu is open.
  onMenuOpenChange?: (open: boolean) => void;
  onModifiedClick?: (element: LightElement, event: ReactMouseEvent<HTMLDivElement>) => boolean;
  onClick: (element: LightElement) => void;
  tags?: import("@/types").TagCount[];
  currentTag?: string;
  onToggleTag?: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign?: (tag: string, elementSlug: string) => void;
  onRequestRename?: (element: LightElement) => void;
  onRequestDelete?: (slug: string) => void;
}

// The frame (SPEC_FEED_DISPLAY.md, Д20; DESIGN_SYSTEM.md, «Линия рамки поверх
// содержимого»). Its 1px line is drawn over everything the frame holds
// (`::after`, global.css), and what it holds is clipped at the line's middle:
// the clip sits half a pixel in from the frame's edge with the corner less
// half a pixel, and the content half a pixel further in, so the content box
// is the one a 1px border left. Every edge of the content then lies under
// the line, which is opaque and pixel-snapped: wherever the engine puts a
// picture's edge, the line hides it, and the line's own edges are smoothed
// against the page outside and against the content inside, never against a
// gap. The corner is `--element-frame-radius` (the element radius unless a frame
// sets its own).
const ELEMENT_FRAME_CLASS = "relative p-[0.5px] rounded-[var(--element-frame-outer-radius)]";
const ELEMENT_FRAME_CLIP_CLASS =
  "relative isolate h-full overflow-hidden p-[0.5px] rounded-[var(--element-frame-line-radius)] bg-card";
const PREVIEW_RETRY_DELAYS_MS = [250, 1000] as const;

interface ElementFrameProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

interface GraphicSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  /** Layout of the media plane the children are painted in. */
  contentClassName?: string;
  /** The window's fill under the media: it moves with the window on a lift,
   *  so it never shows behind the text that rises past the slot. */
  windowClassName?: string;
  /** Whether the content is still in iCloud: the badge stays put on a lift. */
  contentInCloud?: boolean;
  /** Media that ends its element: on a lift it rises over what comes up under
   *  it, and its outline rises with it (SPEC_FEED_DISPLAY.md, Д20). At rest
   *  that outline lies on the frame's own line. Media with text under it
   *  takes its outline from the text part instead (`FramedElementBody`). */
  liftOutline?: boolean;
  /** The slot shows a video, playing or as its poster: the window and the
   *  plane keep one compositing layer each for the element's whole life in the
   *  feed, so a lift only moves them (SPEC_ELEMENT_STATES.md, С8.4). */
  videoLayer?: boolean;
}

const ElementFrame = forwardRef<HTMLDivElement, ElementFrameProps>(function ElementFrame(
  { children, className, style, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      data-feed-element-frame=""
      className={cn(ELEMENT_FRAME_CLASS, className)}
      style={{ ...elementFrameRenderStyle, ...style }}
      {...props}
    >
      <div data-element-frame-clip="" className={ELEMENT_FRAME_CLIP_CLASS}>
        <div data-element-frame-content="" className="relative h-full">
          {children}
        </div>
      </div>
    </div>
  );
});

/// The fill a media slot shows while its preview is on the way: the feed
/// skeleton's `bg-accent` (`ElementSkeleton`), no icon and no words, so the element
/// reads as loading. It lies in the picture's plane, under any image that may
/// still arrive, and covers exactly the box the picture would.
function PreviewPendingFill() {
  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 bg-accent"
      data-element-preview-pending=""
    />
  );
}

/// The pending fill, only while the element's preview is on the way: what a
/// video poster or a post's picture leaves when it has nothing to show. In any
/// other state the slot keeps its own surface, as it always has.
function PendingPreviewFallback() {
  return usePreviewState() === "pending" ? <PreviewPendingFill /> : null;
}

/// An image element whose preview is not built yet (SPEC_ELEMENT_MEDIA_GEOMETRY.md,
/// «Элемент без превью»): the same box `ElementSourcelessSurface` fills, the
/// quiet fill instead of the element's name and file. Exported so the
/// design-system showcase draws this state from the product.
export function ElementPreviewPendingSurface({
  contentInCloud,
  style,
  geometryPending,
}: {
  contentInCloud?: boolean;
  style?: CSSProperties;
  geometryPending?: boolean;
}) {
  return (
    <GraphicSurface
      className="h-full w-full"
      liftOutline
      contentInCloud={contentInCloud}
      style={style}
      data-element-preview-geometry={geometryPending ? "pending" : undefined}
    >
      <PreviewPendingFill />
    </GraphicSurface>
  );
}

/// The element's surface when there is no image to paint and none is on the way:
/// the media file is gone, or its preview cannot be read. Exported so the
/// design-system showcase draws this state from the product rather than from a
/// copy of it: a copy is what let the showcase drift out of date unnoticed.
export function ElementSourcelessSurface({
  label,
  mediaFile,
  previewUnreadable,
  contentInCloud,
  style,
  geometryPending,
}: {
  label: string;
  mediaFile?: string | null;
  previewUnreadable?: boolean;
  contentInCloud?: boolean;
  style?: CSSProperties;
  geometryPending?: boolean;
}) {
  return (
    <GraphicSurface
      className="h-full w-full"
      liftOutline
      contentClassName="flex items-center justify-center"
      contentInCloud={contentInCloud}
      style={style}
      data-element-preview-geometry={geometryPending ? "pending" : undefined}
    >
      <SourcelessMessage label={label} mediaFile={mediaFile} previewUnreadable={previewUnreadable} />
    </GraphicSurface>
  );
}

/// What a media slot says when its media is not there and not coming: the
/// file is gone, or its preview cannot be read (SPEC_ELEMENT_UNIFIED.md, Е7).
function SourcelessMessage({
  label,
  mediaFile,
  previewUnreadable,
}: {
  label: string;
  mediaFile?: string | null;
  previewUnreadable?: boolean;
}) {
  return (
    // No icon: a crossed-out picture says nothing the sentence below does
    // not, and this is the state where a name is worth more than a symbol:
    // it is what the person will look for on disk.
    <div className="px-3 text-center">
      <p className="text-sm text-foreground">{label}</p>
      {mediaFile && (
        <p className="mt-1 truncate font-mono text-sm text-muted-foreground" data-element-missing-media="">
          {mediaFile}
        </p>
      )}
      {previewUnreadable && (
        // A damaged cache file, named as such: without its own line this
        // state is indistinguishable from a preview that just is not ready
        // yet. The file it derives from is untouched.
        <p className="mt-1 px-3 text-sm text-muted-foreground" data-element-preview-unreadable="">
          Preview file can’t be read
        </p>
      )}
    </div>
  );
}

/// A media slot: the layout box, the clip the media shows through, the window
/// inside it and the plane the media is painted on. The layout box is the
/// media's visible box, the one the feed reserves. The clip is that box grown
/// by half a pixel on every side, with the corner of the line's middle: every
/// media slot in a frame is bordered by a line drawn over it, the frame's on
/// its top and sides and the frame's or the media's outline at its bottom
/// (SPEC_FEED_DISPLAY.md, Д20), so the media's edge always lies under a line
/// and its visible corner is the line's inner one, at the bottom as at the
/// top. On an element lift (SPEC_ELEMENT_STATES.md, С8) the window rises with the
/// text under it, keeping its corners, while the plane drifts back half that
/// distance: the clip's top edge holds still, the window shrinks from the
/// bottom and the picture inside moves up by half the lift. The clip cuts the
/// rest, so the outer geometry never changes.
function GraphicSurface({
  children,
  className,
  contentClassName,
  windowClassName,
  contentInCloud,
  liftOutline,
  videoLayer,
  ...props
}: GraphicSurfaceProps) {
  return (
    <div
      data-element-graphic-surface=""
      data-element-video-layer={videoLayer ? "" : undefined}
      // No fill of its own: the slot stays put on a lift while its window
      // rises, and a fill here would show behind the risen text as a panel
      // with the slot's corners (С8.3).
      className={cn("relative", className)}
      {...props}
    >
      <div
        data-element-media-clip=""
        className="absolute -inset-[0.5px] overflow-hidden rounded-[var(--element-frame-line-radius)]"
      >
        <div
          data-element-lift="window"
          className={cn("absolute inset-0 overflow-hidden rounded-[inherit] bg-card", windowClassName)}
        >
          <div data-element-lift="plane" className={cn("absolute inset-0", contentClassName)}>
            {children}
          </div>
        </div>
        {/* Over the window: at rest it lies on the frame's own line, on a
            lift it rises with the window (global.css). */}
        {liftOutline && <span aria-hidden="true" data-element-media-outline="on-lift" />}
      </div>
      <CloudBadge active={contentInCloud} />
    </div>
  );
}

export function MeasuredElementFrame({
  children,
  className,
  ...props
}: ElementFrameProps) {
  return (
    <ElementFrame className={cn("h-full", className)} {...props}>
      {children}
    </ElementFrame>
  );
}

export const FeedElement = memo(function FeedElement({ element, vaultPath, thumbsRootPath, thumbVersion, priority, allowPlayback = true, openMoreMenuRequestSequence = 0, menuBadge = null, keyboardLift = false, hoverEnabled = true, hoverArmed = true, menuHeld = false, dragElements: dragElementsProp, clearSelectionOnDragStart, onKeyboardMoreMenuOpenChange, onMenuOpenChange, onModifiedClick, onClick, tags, currentTag, onToggleTag, onCreateAndAssign, onRequestRename, onRequestDelete }: FeedElementProps) {
  // The element draws again when its pictures were written again, loaded in the
  // feed then or not: every address of them takes the new version
  // (SPEC_THUMBNAILS.md, «Адрес картинки»).
  useElementPicturesVersion(element.slug);
  const dragElements = useMemo(() => {
    const candidateElements = dragElementsProp && dragElementsProp.length > 0
      ? dragElementsProp
      : [element];
    const uniqueElements = uniqueDragElements(candidateElements);
    return uniqueElements.length > 0 ? uniqueElements : [element];
  }, [element, dragElementsProp]);
  const dragSlugs = useMemo(
    () => dragElements.map((item) => item.slug),
    [dragElements],
  );
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: element.slug,
    data: {
      type: "element",
      slug: element.slug,
      element,
      dragSlugs,
      dragElements,
      clearSelectionOnDragStart,
    } satisfies ElementDragData,
  });
  const show = useContext(FeedShowContext);
  const textParts = useContext(FeedTextPartsContext);
  const descriptor = useMemo(
    () => deriveElementLayoutDescriptor(element, show, textParts),
    [element, show, textParts],
  );
  // An element with hover actions shows its top buttons on hover (С8.8).
  const hasHoverActions = Boolean(tags && onToggleTag && onCreateAndAssign && onRequestRename && onRequestDelete);
  // It lifts to bring its row of collections up from under the bottom edge
  // (С8), bare media its caption with it (С8.7), in every presentation but
  // `media-only`: there hover brings up the top buttons alone and keyboard
  // focus lifts nothing (SPEC_FEED_DISPLAY.md, Д31).
  const lifts = hasHoverActions && descriptor.lifts;
  const buttonsOnly = hasHoverActions && !descriptor.lifts;
  // The pointer's hover answers on this element (С8.6).
  const hoverAnswers = hoverEnabled && hoverArmed;
  // What the pointer's hover would show, held by a right click's menu: none
  // where the hover shows none (a selection, the keyboard's use).
  const held = menuHeld && hoverEnabled;
  const [actionsPinned, setActionsPinned] = useState(false);

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (onModifiedClick?.(element, event)) {
      return;
    }
    onClick(element);
  };
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick(element);
    }
  };

  return (
    <ElementFrame
      ref={setNodeRef}
      data-element-slug={element.slug}
      data-feed-element-drag-count={dragSlugs.length > 1 ? String(dragSlugs.length) : undefined}
      data-feed-element-drag-slugs={dragSlugs.length > 1 ? dragSlugs.join(" ") : undefined}
      {...attributes}
      {...listeners}
      role="button"
      // The element's own name in every presentation: `media` and `media-only`
      // clear the title and text, pictures carry an empty alt, and the hover
      // menu is always in the tree, so without it a screen reader names the
      // element only by its actions (Г4.7).
      aria-label={getNavigationLabel(element)}
      tabIndex={0}
      // An element held at the feed's edge leaves the feed still: WebKit's own
      // scroll of a pressed box is held off (src/lib/elementPressScroll.ts).
      onMouseDown={holdScrollUnderElementPress}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      // The lift follows the bottom action row exactly: pointer hover while
      // hover is enabled, a pointer-opened menu holding the row, or the
      // keyboard's focus (С8, С8.5).
      data-element-lift-hover={lifts && hoverAnswers ? "" : undefined}
      data-element-lift-pinned={lifts && (actionsPinned || keyboardLift || held) ? "" : undefined}
      // An element that does not lift answers the pointer's hover and a menu the
      // pointer opened with its top buttons alone, on the lift's clock; the
      // keyboard's focus brings up nothing (Д31).
      data-element-buttons-hover={buttonsOnly && hoverAnswers ? "" : undefined}
      data-element-buttons-pinned={buttonsOnly && (actionsPinned || held) ? "" : undefined}
      style={lifts ? elementLiftStyle(descriptor) : undefined}
      className={cn(
        // The element's keyboard focus is the feed's (`data-feed-grid-item-focused`,
        // SPEC_ELEMENT_STATES.md, С1). DOM focus lands here only from a press,
        // and WebKit turns :focus-visible on at the next key, so the element
        // draws no ring of its own.
        "h-full outline-none",
        // `group` scopes the hover buttons' `group-hover`: an unarmed element is
        // no group, so a sweep shows no buttons on it.
        hoverArmed && "group",
        isDragging && "opacity-30",
      )}
    >
      {tags && onToggleTag && onCreateAndAssign && onRequestRename && onRequestDelete && (
        <ElementHoverMenu
          element={element}
          vaultPath={vaultPath}
          tags={tags}
          currentTag={currentTag}
          onToggleTag={onToggleTag}
          onCreateAndAssign={onCreateAndAssign}
          onRequestRename={onRequestRename}
          onRequestDelete={onRequestDelete}
          openMoreMenuRequestSequence={openMoreMenuRequestSequence}
          hoverEnabled={hoverEnabled}
          // Only an element that actually plays video needs its controls lifted
          // into layers of their own.
          videoUnderneath={allowPlayback && element.feed_playback !== null}
          menuBadge={menuBadge}
          lifts={descriptor.lifts}
          keyboardLift={keyboardLift}
          hoverArmed={hoverArmed}
          menuHeld={held}
          onKeyboardMoreMenuOpenChange={onKeyboardMoreMenuOpenChange}
          onInteractiveOpenChange={onMenuOpenChange}
          onActionsPinnedChange={setActionsPinned}
        />
      )}
      <ElementContentParts element={element} vaultPath={vaultPath} thumbsRootPath={thumbsRootPath} thumbVersion={thumbVersion} priority={priority} allowPlayback={allowPlayback} />
      {lifts && <ElementLiftCaption descriptor={descriptor} />}
    </ElementFrame>
  );
});

/// Whether the element shows a text part: its text, in the presentation that
/// keeps it in the element.
function hasTextPart(descriptor: ElementLayoutDescriptor): boolean {
  return descriptor.textShown === "always" && hasElementText(descriptor.text);
}

/// Whether the lift brings up a caption: the presentation keeps the element's
/// text for it (`media`), and the element has text (SPEC_ELEMENT_UNIFIED.md, Е12).
function hasLiftCaption(descriptor: ElementLayoutDescriptor): boolean {
  return descriptor.textShown === "on-lift" && hasElementText(descriptor.text);
}

/// How far a lifting element rises, as the `--element-lift` its frame carries
/// (С8.1): by the room under its last letters, the same rule for every element,
/// or by its caption, which sets the property itself (`MediaLiftCaption`).
function elementLiftStyle(descriptor: ElementLayoutDescriptor): CSSProperties | undefined {
  return hasLiftCaption(descriptor)
    ? undefined
    : collectionsRowLiftStyle(hasTextPart(descriptor));
}

/// An element whose text the presentation keeps for the lift says it there
/// (С8.7); every other element brings up its row alone (Е12).
function ElementLiftCaption({ descriptor }: { descriptor: ElementLayoutDescriptor }) {
  return hasLiftCaption(descriptor) ? <MediaLiftCaption text={descriptor.text} /> : null;
}

/// The row of collections sits 8px above the bottom edge and is 24px
/// tall (its plus is an `xs` button); its 12px text is centred in it, so the
/// letters stand 14px above the edge, the edge-to-edge gap (Д25). From the
/// edge to the gap above the row's letters is this reach: 8 + 24 − 6 + 14.
const COLLECTIONS_ROW_REACH_PX = 8 + 24 - 6 + EDGE_VISUAL_GAP_PX;

/// How far an element rises so the gap from its last line to the row's letters is
/// the same 14px: the reach less the element's own room under its last letters at
/// rest, which is that same gap under a text part (Д25) and nothing under
/// media that fills the element or under an empty element (SPEC_ELEMENT_UNIFIED.md, Е12).
function collectionsRowLiftStyle(textPart: boolean): CSSProperties {
  const ownSpace = textPart ? EDGE_VISUAL_GAP_PX : 0;
  // `--element-lift`: the CSS custom property the lift rules in global.css read.
  return { "--element-lift": `${COLLECTIONS_ROW_REACH_PX - ownSpace}px` } as CSSProperties;
}

/// The most of its element a lift caption takes, the room for the row of
/// collections included: the media keeps the rest (С8.7).
const LIFT_CAPTION_MAX_SHARE = 0.6;

/// The room a lift caption keeps under its last line for the row of
/// collections: the caption's own bottom padding already reads as the gap
/// above the row.
const LIFT_CAPTION_ROW_ROOM_PX = COLLECTIONS_ROW_REACH_PX - EDGE_VISUAL_GAP_PX;

/// A lift caption's text runs to two lines at most (С8.7).
const LIFT_CAPTION_TEXT_MAX_LINES = 2;

const LIFT_CAPTION_TEXT_CLAMP_CLASS: Record<number, string> = {
  1: "line-clamp-1",
  2: "line-clamp-2",
};

/// What a lift caption shows: its name, its title, how many lines of its text
/// and its author.
interface LiftCaptionLines {
  name: boolean;
  title: boolean;
  textLines: number;
  author: boolean;
}

/// The caption's line boxes, top to bottom, as its text stack paints them.
function liftCaptionStack(lines: LiftCaptionLines): Array<{ line: ElementTextLine; height: number }> {
  const stack: Array<{ line: ElementTextLine; height: number }> = [];
  if (lines.name) stack.push({ line: "title", height: CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX });
  if (lines.title) stack.push({ line: "title", height: CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX });
  if (lines.textLines > 0) stack.push({ line: "preview", height: lines.textLines * CONTENT_ELEMENT_PREVIEW_LINE_HEIGHT_PX });
  if (lines.author) stack.push({ line: "author", height: CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX });
  return stack;
}

/// How tall a caption showing these lines stands, the row's room included.
function liftCaptionHeight(lines: LiftCaptionLines): number {
  const stack = liftCaptionStack(lines);
  const first = stack[0];
  const last = stack[stack.length - 1];
  if (!first || !last) return LIFT_CAPTION_ROW_ROOM_PX;
  return edgeTextTop(first.line) + elementTextStackHeight(stack) + edgeTextBottom(last.line) + LIFT_CAPTION_ROW_ROOM_PX;
}

/// The lines of a lift caption that fit under its cap, whole lines from the
/// top: the name, the title, the text a line at a time up to two, the author, until
/// the next one would pass the cap (С8.7). No line is ever cut through: text
/// cut short ends in an ellipsis. The first line stays even when it alone
/// passes the cap, which only a column narrower than the feed's own can
/// make. An element not laid out yet has no cap and shows all.
function fitLiftCaption(text: ElementShownText, capPx: number | null): LiftCaptionLines {
  const growth: LiftCaptionLines[] = [];
  let lines: LiftCaptionLines = { name: false, title: false, textLines: 0, author: false };
  const grow = (next: LiftCaptionLines) => {
    lines = next;
    growth.push(next);
  };
  if (text.name) grow({ ...lines, name: true });
  if (text.title) grow({ ...lines, title: true });
  if (text.text) {
    for (let count = 1; count <= LIFT_CAPTION_TEXT_MAX_LINES; count += 1) grow({ ...lines, textLines: count });
  }
  if (text.author) grow({ ...lines, author: true });
  if (capPx === null) return lines;
  let fitted = growth[0] ?? lines;
  for (const candidate of growth) {
    if (liftCaptionHeight(candidate) > capPx) break;
    fitted = candidate;
  }
  return fitted;
}

/// `media` shows an element's media alone. A lift reveals the element's own text
/// under it, rising with the action row: its name, title, text and author in the
/// feed's choice of parts (Д32), clamped shorter than in `elements` (name, title
/// and author one line, text two) so the media
/// keeps the element (SPEC_ELEMENT_STATES.md, С8.7). Nothing is put in place of a
/// text the element does not have (SPEC_ELEMENT_UNIFIED.md, Е12). The lift is as
/// tall as this caption, so its height is handed to the frame as
/// `--element-lift`; it never takes more than 60% of the element: past that the
/// caption keeps the whole lines that fit (`fitLiftCaption`), never a line
/// cut under the media. Under the caption it keeps room for the row of
/// collections.
function MediaLiftCaption({
  text,
  inFlow = false,
}: {
  text: ElementShownText;
  /** A preview's caption (С10): it stands under the media in the element's
   *  flow, the element taller by it, instead of rising over the media. */
  inFlow?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  // The caption's cap: 60% of the element, once the element has a height. A
  // preview's caption has none, it stands under the media.
  const [capPx, setCapPx] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (inFlow) return;
    const panel = panelRef.current;
    const frame = panel?.closest<HTMLElement>("[data-feed-element-frame]");
    const content = panel?.closest<HTMLElement>("[data-element-frame-content]");
    if (!panel || !frame || !content) return;
    const apply = () => {
      frame.style.setProperty("--element-lift", `${panel.offsetHeight}px`);
      setCapPx(content.clientHeight > 0 ? content.clientHeight * LIFT_CAPTION_MAX_SHARE : null);
    };
    apply();
    if (typeof ResizeObserver === "undefined") {
      return () => frame.style.removeProperty("--element-lift");
    }
    const observer = new ResizeObserver(apply);
    observer.observe(panel);
    observer.observe(content);
    return () => {
      observer.disconnect();
      frame.style.removeProperty("--element-lift");
    };
  }, [inFlow]);

  const fitted = fitLiftCaption(text, capPx);
  const lines = liftCaptionStack(fitted).map(({ line }) => line);
  const first = lines[0];
  const last = lines[lines.length - 1];
  // The gap above each line by its place in the stack: the name and the
  // title are both title lines.
  const gaps = textGapsByIndex(lines);
  let shownLine = 0;
  const gapAbove = () => gaps[shownLine++] ?? 0;

  return (
    <div
      ref={panelRef}
      data-element-caption=""
      data-element-lift={inFlow ? undefined : "caption"}
      className={inFlow ? "relative flex flex-col" : "absolute inset-x-0 bottom-0 flex flex-col"}
    >
      {first && last && (
        <div
          style={{ paddingInline: EDGE_TEXT_SIDE_PX, paddingTop: edgeTextTop(first), paddingBottom: edgeTextBottom(last) }}
        >
          {fitted.name && (
            <p
              data-element-name=""
              className={cn("truncate", CONTENT_ELEMENT_TITLE_CLASSES)}
              style={{ ...contentElementSingleLineTextStyle, marginTop: gapAbove() }}
            >
              {text.name}
            </p>
          )}
          {fitted.title && (
            <p
              className={cn("truncate", CONTENT_ELEMENT_TITLE_CLASSES)}
              style={{ ...contentElementSingleLineTextStyle, marginTop: gapAbove() }}
            >
              {text.title}
            </p>
          )}
          {fitted.textLines > 0 && (
            <p
              className={cn(LIFT_CAPTION_TEXT_CLAMP_CLASS[fitted.textLines], "text-sm text-muted-foreground")}
              style={{ ...contentElementPreviewTextStyle, marginTop: gapAbove() }}
            >
              {text.text}
            </p>
          )}
          {fitted.author && (
            <p
              className="truncate text-sm text-muted-foreground"
              style={{ ...contentElementSingleLineTextStyle, marginTop: gapAbove() }}
            >
              {text.author}
            </p>
          )}
        </div>
      )}
      <div style={{ height: LIFT_CAPTION_ROW_ROOM_PX }} />
    </div>
  );
}

type ElementShadow = "none" | "sm" | "md" | "lg";

const ELEMENT_SHADOW_CLASS: Record<ElementShadow, string | null> = {
  none: null,
  sm: "shadow-sm",
  md: "shadow-md",
  lg: "shadow-lg",
};

/// An element drawn outside the feed is the feed's own element: the presentation the
/// feed shows now (`Show`), the same title rule, media geometry, surface and
/// corner (SPEC_ELEMENT_STATES.md, С10). Nothing in it can be pressed.
/// `unfolded` shows everything the feed element's lift brings up, without the
/// lift (07.10.2026): a preview has no further hover to reveal more, so its
/// content stays whole from its top, a bare media element's caption stands
/// under the media, and the element is taller by the room its row of
/// collections needs, the row at the bottom as text, with no Source, More
/// or Connect. In `media-only` the lift brings up nothing, so an unfolded
/// preview stands at rest as the feed element does (SPEC_FEED_DISPLAY.md, Д31).
/// A dragged element stands at rest, as the feed element does under a drag (С8.5):
/// `raised`, the share of the lift it was taken with, is where it starts from
/// (С10.5, src/styles/dragView.css).
function StaticElement({
  element,
  vaultPath,
  thumbsRootPath,
  width,
  shadow,
  thumbVersion,
  unfolded,
  raised = 0,
}: {
  element: LightElement;
  vaultPath: string;
  thumbsRootPath?: string;
  width: number;
  shadow: ElementShadow;
  thumbVersion?: number;
  unfolded: boolean;
  raised?: number;
}) {
  const { show, text: textParts } = useFeedDisplay();
  const descriptor = useMemo(() => deriveElementLayoutDescriptor(element, show, textParts), [element, show, textParts]);
  // What the feed element's lift brings up, shown without the lift (С10.2).
  const unfolds = unfolded && descriptor.lifts;
  // Media that fills its element takes the box the feed reserves for it at this
  // width; any other element takes its content's own height, the one the feed
  // reserves for it (SPEC_FEED_DISPLAY.md, Д15).
  const reservedHeight = descriptor.media !== null && !descriptor.textUnderMedia
    ? computeElementHeight(element, width, null, show, textParts)
    : undefined;
  const content = (
    <ElementContentParts
      element={element}
      vaultPath={vaultPath}
      thumbsRootPath={thumbsRootPath}
      allowPlayback={false}
      thumbVersion={thumbVersion}
      priority={true}
    />
  );

  return (
    <FeedShowContext.Provider value={show}>
      <FeedTextPartsContext.Provider value={textParts}>
      <ElementColumnWidthContext.Provider value={width}>
      <ElementFrame
        data-element-preview=""
        data-element-preview-unfolded={unfolds ? "" : undefined}
        data-drag-raised={raised > 0 ? (descriptor.lifts ? "lift" : "buttons") : undefined}
        className={cn(
          "pointer-events-none",
          ELEMENT_SHADOW_CLASS[shadow],
        )}
        // Unfolded, the frame takes its height from what it holds: the
        // media's reserved box, then the caption or the row's room.
        style={{
          width,
          height: unfolds ? undefined : reservedHeight,
          ...(raised > 0 ? { ...elementLiftStyle(descriptor), "--drag-raised": raised } as CSSProperties : undefined),
        }}
      >
        {raised > 0 && <ElementRaisedParts element={element} lifts={descriptor.lifts} />}
        {unfolds ? (
          <>
            {reservedHeight === undefined
              ? content
              : <div data-element-preview-media-box="" style={{ height: reservedHeight }}>{content}</div>}
            {hasLiftCaption(descriptor)
              ? <MediaLiftCaption text={descriptor.text} inFlow />
              : <div aria-hidden="true" data-element-preview-row-room="" style={collectionsRowRoomStyle(descriptor)} />}
            <PreviewCollectionsRow collections={element.collections} />
          </>
        ) : content}
        {raised > 0 && descriptor.lifts && <ElementLiftCaption descriptor={descriptor} />}
      </ElementFrame>
      </ElementColumnWidthContext.Provider>
      </FeedTextPartsContext.Provider>
    </FeedShowContext.Provider>
  );
}

/// The room an unfolded preview keeps under its content for the row of
/// collections: exactly the lift the feed element rises by to bring the row up
/// (С8.1), so the gap from the last line to the row's letters is the feed's.
function collectionsRowRoomStyle(descriptor: ElementLayoutDescriptor): CSSProperties {
  return { height: `var(--element-lift)`, ...collectionsRowLiftStyle(hasTextPart(descriptor)) };
}

/// The row of collections an unfolded preview shows where the feed element's
/// row stands after its lift (С8.9): the same names in the sidebar's order,
/// as text, with no Connect plus. It keeps the row's 24px.
function PreviewCollectionsRow({ collections }: { collections: readonly string[] }) {
  const order = useCollectionOrder();
  return (
    <div
      className="absolute bottom-2 left-2 right-2 z-[5] flex h-6 items-center"
      data-element-preview-collections=""
    >
      <ElementCollectionsRow collections={collections} order={order} readOnly />
    </div>
  );
}

/// The frame of a preview window's content that is not an element: a
/// collection over its name in the sidebar (SPEC_ELEMENT_STATES.md, С7.12). The
/// unfolded preview's own frame, `StaticElement`'s: the element's line, corner,
/// fill and shadow, `width` wide, the height its content takes.
export function PreviewElementFrame({
  width,
  children,
  ...props
}: Omit<ElementFrameProps, "style" | "className"> & { width: number }) {
  return (
    <ElementFrame
      data-element-preview=""
      className={cn("pointer-events-none", ELEMENT_SHADOW_CLASS.lg)}
      style={{ width }}
      {...props}
    >
      {children}
    </ElementFrame>
  );
}

/// An element shown on hover (graph, sidebar, related notes) or as the search
/// result's preview: the feed element unfolded, everything its lift would bring
/// up shown without the lift (С10; 07.10.2026). A preview
/// floating over the window carries a shadow; one standing in a pane of its
/// own does not.
export function ReadOnlyElementPreview({
  element: sourceElement,
  vaultPath,
  thumbsRootPath,
  width = 240,
  shadow = "lg",
  thumbVersion,
}: {
  element: LightElement | IndexedElement;
  vaultPath: string;
  thumbsRootPath?: string;
  width?: number;
  shadow?: "none" | "lg";
  thumbVersion?: number;
}) {
  const element: LightElement =
    "related_notes" in sourceElement
      ? lightElementFromIndexed(sourceElement)
      : sourceElement;
  return (
    <StaticElement
      element={element}
      vaultPath={vaultPath}
      thumbsRootPath={thumbsRootPath}
      width={width}
      shadow={shadow}
      thumbVersion={thumbVersion}
      unfolded
    />
  );
}

export function DragElementPreview({
  element,
  vaultPath,
  thumbsRootPath,
  width = 240,
  shadow = "lg",
  thumbVersion,
  raised,
}: {
  element: LightElement;
  vaultPath: string;
  thumbsRootPath?: string;
  width?: number;
  shadow?: "sm" | "md" | "lg";
  thumbVersion?: number;
  /** The share of the feed's lift it was taken with (`DragLift`). */
  raised?: number;
}) {
  return (
    <StaticElement
      element={element}
      vaultPath={vaultPath}
      thumbsRootPath={thumbsRootPath}
      width={width}
      shadow={shadow}
      thumbVersion={thumbVersion}
      unfolded={false}
      raised={raised}
    />
  );
}

const DRAG_STACK_LAYERS = [
  { index: 0, x: 0, y: 0, rotate: 0, shadow: "lg" },
  { index: 1, x: -6, y: -6, rotate: -0.9, shadow: "md" },
  { index: 2, x: 7, y: -11, rotate: 0.75, shadow: "sm" },
  { index: 3, x: -2, y: -16, rotate: -0.45, shadow: "sm" },
] as const;

/** How many elements the dragged stack draws: its layers. The outside window
 *  gets as many (SPEC_OUTSIDE_WINDOW.md, ПК1). */
export const DRAG_STACK_DEPTH = DRAG_STACK_LAYERS.length;

function DragStackElementPreview({
  element,
  vaultPath,
  thumbsRootPath,
  width,
  shadow,
  thumbVersion,
  raised,
}: {
  element: LightElement;
  vaultPath: string;
  thumbsRootPath?: string;
  width: number;
  shadow: "sm" | "md" | "lg";
  thumbVersion?: number;
  raised?: number;
}) {
  return (
    <div data-feed-drag-stack-element="">
      <DragElementPreview
        element={element}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath}
        width={width}
        shadow={shadow}
        thumbVersion={thumbVersion}
        raised={raised}
      />
    </div>
  );
}

export function DragElementStackPreview({
  elements,
  vaultPath,
  thumbsRootPath,
  width = 240,
  raised,
  thumbVersions,
}: {
  elements: readonly LightElement[];
  vaultPath: string;
  thumbsRootPath?: string;
  width?: number;
  /** The share of the feed's lift its front element was taken with. */
  raised?: number;
  thumbVersions?: ReadonlyMap<string, number>;
}) {
  const visibleElements = elements.slice(0, DRAG_STACK_LAYERS.length);
  const visibleCount = visibleElements.length;
  const frontElement = elements[0];
  if (!frontElement) return null;
  if (visibleCount === 1) {
    return (
      <DragElementPreview
        element={frontElement}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath}
        width={width}
        raised={raised}
        thumbVersion={thumbVersions?.get(frontElement.slug)}
      />
    );
  }

  const visibleLayers = visibleElements
    .map((element, index) => ({
      element,
      layer: DRAG_STACK_LAYERS[index] ?? DRAG_STACK_LAYERS[0],
    }))
    .reverse();

  return (
    <div
      className="pointer-events-none relative"
      style={{ width }}
      data-feed-drag-stack=""
      data-feed-drag-stack-count={String(elements.length)}
      data-feed-drag-stack-visible-count={String(visibleCount)}
    >
      {visibleLayers.map(({ element, layer }) => (
        <div
          key={element.slug}
          className={cn(layer.index === 0 ? "relative" : "absolute inset-0")}
          style={{
            zIndex: DRAG_STACK_LAYERS.length - layer.index,
            transform:
              layer.index === 0
                ? undefined
                : `translate3d(${layer.x}px, ${layer.y}px, 0) rotate(${layer.rotate}deg)`,
            transformOrigin: "center center",
          }}
          data-feed-drag-stack-layer=""
          data-feed-drag-stack-layer-index={String(layer.index)}
          data-feed-drag-stack-front={layer.index === 0 ? "" : undefined}
        >
          <DragStackElementPreview
            element={element}
            vaultPath={vaultPath}
            thumbsRootPath={thumbsRootPath}
            width={width}
            shadow={layer.shadow}
            raised={layer.index === 0 ? raised : undefined}
            thumbVersion={thumbVersions?.get(element.slug)}
          />
        </div>
      ))}
      {elements.length > visibleCount && (
        <div
          className="absolute -right-2 -top-2 z-10 flex h-5 min-w-5 items-center justify-center rounded-full border border-background bg-foreground px-1.5 font-mono text-[11px] leading-none text-background shadow-sm"
          data-feed-drag-stack-count-badge=""
        >
          {elements.length}
        </div>
      )}
    </div>
  );
}

export const ElementSkeleton = memo(function ElementSkeleton({
  element,
}: {
  element: LightElement;
}) {
  const show = useContext(FeedShowContext);
  const textParts = useContext(FeedTextPartsContext);
  const descriptor = useMemo(() => deriveElementLayoutDescriptor(element, show, textParts), [element, show, textParts]);
  const textShown = descriptor.textShown === "always";

  return (
    <MeasuredElementFrame className="h-full">
      <div className="flex h-full flex-col p-4">
        <div className="h-4 w-2/3 rounded-[2px] bg-accent" />
        {textShown && descriptor.text.text && (
          <>
            <div className="mt-2 h-3 w-full rounded-[2px] bg-accent" />
            <div className="mt-1.5 h-3 w-5/6 rounded-[2px] bg-accent" />
          </>
        )}
        {descriptor.media && (
          <div
            className="mt-3 w-full rounded-[2px] bg-accent"
            style={{ aspectRatio: `${descriptor.media.aspectRatio ?? provisionalMediaAspect(descriptor.media.declaredAspectRatio)}` }}
          />
        )}
        {textShown && descriptor.text.author && (
          <div className="mt-2 h-3 w-1/3 rounded-[2px] bg-accent" />
        )}
      </div>
    </MeasuredElementFrame>
  );
});

export function ElementContentParts({
  element,
  vaultPath,
  thumbsRootPath,
  thumbVersion,
  priority,
  allowPlayback = false,
  measurementMode = false,
}: {
  element: LightElement;
  vaultPath: string;
  thumbsRootPath?: string;
  thumbVersion?: number;
  priority?: boolean;
  allowPlayback?: boolean;
  measurementMode?: boolean;
}) {
  const resolvedThumbsRoot = thumbsRootPath ?? fallbackThumbsRoot(vaultPath);
  const show = useContext(FeedShowContext);
  const textParts = useContext(FeedTextPartsContext);
  const descriptor = useMemo(
    () => deriveElementLayoutDescriptor(element, show, textParts),
    [element, show, textParts],
  );
  const previewManifest = useMemo(
    () => parsePreviewManifest(element),
    [element],
  );
  const playback = useMemo(
    () => normalizeFeedPlayback(element.feed_playback),
    [element.feed_playback],
  );
  const previewsPending = useContext(PreviewsPendingContext);
  const previewState = elementPreviewState(element, previewsPending);
  return (
    <PriorityContext.Provider value={!!priority}>
      <PreviewStateContext.Provider value={previewState}>
        <ElementBody
          element={element}
          descriptor={descriptor}
          previewManifest={previewManifest}
          vaultPath={vaultPath}
          thumbsRootPath={resolvedThumbsRoot}
          thumbVersion={thumbVersion}
          playback={playback}
          allowPlayback={allowPlayback}
          measurementMode={measurementMode}
        />
      </PreviewStateContext.Provider>
    </PriorityContext.Provider>
  );
}

function uniqueUrls(urls: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of urls) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    result.push(url);
  }
  return result;
}

/// What a media slot needs to paint its media, whatever the media is.
interface ElementMediaProps {
  element: LightElement;
  previewManifest: ReturnType<typeof parsePreviewManifest>;
  vaultPath: string;
  thumbsRootPath: string;
  thumbVersion?: number;
  playback: ReturnType<typeof normalizeFeedPlayback>;
  allowPlayback: boolean;
  measurementMode: boolean;
}

/// The clamp of the text under an element's title, by the lines `elementTextMaxLines`
/// gives: each class spelled out whole so Tailwind finds it.
const ELEMENT_TEXT_CLAMP_CLASS: Readonly<Record<number, string>> = {
  2: "line-clamp-2",
  3: "line-clamp-3",
  8: "line-clamp-8",
};

/// The body of every element (SPEC_ELEMENT_UNIFIED.md, Е5, Е8): the shown media on
/// top, across the frame's inner width, and the text part under it. Either
/// part may be absent: media with no text part under it fills the element, text
/// without media is the whole body, and an element without content is the frame
/// alone, with nothing put in its place. No part of it depends on the kind of
/// record the content comes from.
const ElementBody = memo(function ElementBody({
  descriptor,
  ...mediaProps
}: ElementMediaProps & { descriptor: ElementLayoutDescriptor }) {
  const { element } = mediaProps;
  // The column the element stands in decides how much text it keeps under its
  // media; the reserved height reads the same width (SPEC_NARROW_WINDOW.md, У14).
  const columnWidth = useContext(ElementColumnWidthContext);
  if (descriptor.mode === "empty") return null;
  const { media } = descriptor;
  const textMaxLines = elementTextMaxLines(media !== null, columnWidth ?? Number.POSITIVE_INFINITY);
  const text = descriptor.textShown === "always" ? descriptor.text : null;
  const name = text?.name ?? "";
  const title = text?.title ?? "";
  const author = text?.author ?? "";
  const shown = shownSearchText(element, text);

  // The lines this element paints, in order: an absent part takes no line and no
  // gap with it, exactly as the reserved height counts it (elementHeight.ts).
  const lines: ElementTextLine[] = [];
  if (name) lines.push("title");
  if (title) lines.push("title");
  if (shown.text) lines.push("preview");
  if (author) lines.push("author");
  // The gap above each line by its place: the name and the title are both
  // title lines (Д25, Д32).
  const gaps = textGapsByIndex(lines);
  let shownLine = 0;
  const gapAbove = () => gaps[shownLine++] ?? 0;

  const mediaSlot = media ? (
    <ElementMediaSlot media={media} fills={!descriptor.textUnderMedia} {...mediaProps} />
  ) : null;
  if (mediaSlot && lines.length === 0) return mediaSlot;

  return (
    <PostElementBody
      media={mediaSlot}
      textUnderMedia={descriptor.textUnderMedia}
      textLines={lines}
      textStack={lines.length > 0 ? (
        <>
          {name && (
            <p
              data-element-name=""
              className={cn("line-clamp-2", CONTENT_ELEMENT_TITLE_CLASSES)}
              style={{ ...contentElementSingleLineTextStyle, marginTop: gapAbove() }}
            >
              {renderSearchHighlightedText(name, shown.nameMatch)}
            </p>
          )}
          {title && (
            <p
              className={cn("line-clamp-2", CONTENT_ELEMENT_TITLE_CLASSES)}
              style={{ ...contentElementSingleLineTextStyle, marginTop: gapAbove() }}
            >
              {title}
            </p>
          )}
          {shown.text && (
            <p
              className={cn("text-sm text-muted-foreground", ELEMENT_TEXT_CLAMP_CLASS[textMaxLines])}
              style={{ ...contentElementPreviewTextStyle, marginTop: gapAbove() }}
            >
              {renderSearchHighlightedText(shown.text, shown.textMatch)}
            </p>
          )}
          {author && (
            // One line, as the height reserves it: a longer name ends in an
            // ellipsis instead of wrapping under the frame's edge (Г4.6).
            <p
              className="truncate text-sm text-muted-foreground"
              style={{ ...contentElementSingleLineTextStyle, marginTop: gapAbove() }}
            >
              {author}
            </p>
          )}
        </>
      ) : null}
    />
  );
});

/// An element's media slot (SPEC_ELEMENT_UNIFIED.md, Е5, Е7). Its shape is the
/// painted artifact's, the provisional envelope while that is not measured
/// (SPEC_ELEMENT_MEDIA_GEOMETRY.md), and the layout reserved its height from the
/// same number. Media with no text part under it fills the element, the box the
/// layout reserved, and the shape only shapes it where no box is given
/// (measurement). Width is claimed explicitly all the same: with height alone,
/// `aspect-ratio` would derive the width from whatever height the layout hands
/// down and shrink the media away from the element's edge.
function ElementMediaSlot({
  media,
  fills,
  ...props
}: ElementMediaProps & { media: ElementLayoutMedia; fills: boolean }) {
  const { element } = props;
  return (
    <GraphicSurface
      className={fills ? "h-full w-full" : "w-full"}
      contentClassName="flex items-center justify-center"
      liftOutline={fills}
      // A measuring element paints no video and is never lifted.
      videoLayer={media.paint.kind === "video" && !props.measurementMode}
      style={{ aspectRatio: `${media.aspectRatio ?? provisionalMediaAspect(media.declaredAspectRatio)}` }}
      data-element-preview-geometry={media.aspectRatio === null ? "pending" : undefined}
      contentInCloud={element.content_in_cloud}
    >
      <ElementMediaPaint media={media} {...props} />
    </GraphicSurface>
  );
}

/// What the slot paints, by what the media is: a picture from the element's
/// whole preview, a picture from its own tile, a video, or a gallery.
function ElementMediaPaint({ media, ...props }: ElementMediaProps & { media: ElementLayoutMedia }) {
  const paint = media.paint;
  switch (paint.kind) {
    case "gallery":
      return (
        <GalleryTiles
          items={media.items}
          thumbsRootPath={props.thumbsRootPath}
          thumbVersion={props.thumbVersion}
          measurementMode={props.measurementMode}
        />
      );
    case "video":
      return <VideoMedia media={media} {...props} />;
    case "preview":
      return <PreviewPicture {...props} />;
    case "tile":
      return <TilePicture item={paint.item} {...props} />;
  }
}

/// One video: playing when the feed lets it, its poster otherwise
/// (SPEC_FEED_VIDEO.md).
function VideoMedia({
  media,
  previewManifest,
  vaultPath,
  thumbsRootPath,
  thumbVersion,
  playback,
  allowPlayback,
  measurementMode,
}: ElementMediaProps & { media: ElementLayoutMedia }) {
  const imgLoading = usePriority() ? "eager" as const : "lazy" as const;
  const shouldAutoplay = !measurementMode && allowPlayback && playback !== null;
  const posterCandidates = buildFeedVideoPosterCandidates({
    thumbsRootPath,
    previewManifest,
    playback,
    primaryMedia: media.items[0],
  }).map((url) => withThumbVersion(url, thumbVersion));

  if (measurementMode) return <div className="absolute inset-0 bg-card" />;
  return (
    <>
      {shouldAutoplay ? (
        <FeedVideoSurface
          playback={playback}
          allowPlayback={allowPlayback}
          vaultPath={vaultPath}
          thumbsRootPath={thumbsRootPath}
          posterCandidates={posterCandidates}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <FeedVideoPoster
          candidateUrls={posterCandidates}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          loading={imgLoading}
          fallback={<PendingPreviewFallback />}
        />
      )}
      {!shouldAutoplay && <PlayBadge />}
    </>
  );
}

/// One picture from the element's whole preview: a picture element, a link's page
/// picture. A preview on the way is the quiet fill; a preview that is not
/// coming says so in the slot (Е7).
function PreviewPicture({
  element,
  previewManifest,
  thumbsRootPath,
  thumbVersion,
  measurementMode,
}: ElementMediaProps) {
  const imgLoading = usePriority() ? "eager" as const : "lazy" as const;
  const previewState = usePreviewState();
  const picturesVersion = useElementPicturesVersion(element.slug);
  const [retryCount, setRetryCount] = useState(0);
  useEffect(() => { setRetryCount(0); }, [previewManifest?.primaryPreviewPath, thumbVersion, picturesVersion]);

  const sources = useMemo(() => {
    return uniqueUrls([
      previewManifest?.primaryPreviewPath
        ? withThumbVersion(previewAssetUrl(thumbsRootPath, previewManifest.primaryPreviewPath), thumbVersion)
        : null,
    ]);
  }, [
    previewManifest?.primaryPreviewPath,
    thumbsRootPath,
    thumbVersion,
    picturesVersion,
  ]);

  const [sourceIndex, setSourceIndex] = useState(0);
  const sourcesKey = sources.join("|");

  // Retry transient cache misses twice, using a fresh URL. Never loop forever
  // on a genuinely missing asset, and cancel retries when the element unmounts.
  useEffect(() => {
    const delay = PREVIEW_RETRY_DELAYS_MS[retryCount];
    if (sourceIndex < sources.length || sources.length === 0 || delay === undefined) return;
    const timer = window.setTimeout(() => {
      setRetryCount((count) => count + 1);
      setSourceIndex(0);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [sourceIndex, sources.length, retryCount]);

  // Reset the cascade when the input set changes (new element, vault
  // switch, iCloud refresh). Intentionally does NOT reset on every
  // re-render — the clipper regression taught us that resetting a
  // loading state during unrelated renders produces visible flicker
  // and, in extreme cases, infinite loaders.
  useEffect(() => {
    setSourceIndex(0);
  }, [sourcesKey]);

  useEffect(() => {
    if (sourceIndex < sources.length) return;
    const handler = () => setSourceIndex(0);
    window.addEventListener("vault-refreshed", handler);
    return () => window.removeEventListener("vault-refreshed", handler);
  }, [sourceIndex, sources.length]);

  // An address that failed too often stays the fill until it changes: an
  // announcement of the element's preview no longer asks it again
  // (SPEC_THUMBNAILS.md, «Предел повторов отсутствующего файла»).
  const candidate = sources[sourceIndex] ?? null;
  const source = candidate !== null && previewGivenUp(candidate) ? null : candidate;
  const currentSrc = source && retryCount > 0
    ? `${source}${source.includes("?") ? "&" : "?"}retry=${retryCount}` : source;
  // A picture that does not load and one that cannot be decoded fail the same
  // way: the next candidate, then the retries above.
  const failSource = useCallback(() => {
    if (currentSrc) notePreviewMiss(currentSrc);
    setSourceIndex((i) => i + 1);
  }, [currentSrc]);
  const preparedPicture = usePreparedPicture(measurementMode ? null : currentSrc, failSource);

  if (measurementMode) return null;
  if (currentSrc === null) {
    // A preview on the way is a fill, not an element that names its file: during
    // a space's first preview pass every picture is here, and a file name on
    // each reads as breakage. The name and file stay for a preview that is
    // not coming (SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Элемент без превью»).
    return previewState === "pending" ? (
      <PreviewPendingFill />
    ) : (
      <SourcelessMessage
        label={getNavigationLabel(element)}
        mediaFile={element.media_file}
        previewUnreadable={previewState === "unreadable"}
      />
    );
  }
  return (
    <img
      // Keyed by src so React remounts the `<img>` when we fall through to
      // the next candidate. Without the key the browser would reuse the
      // failed request entry and never re-request.
      key={currentSrc}
      ref={preparedPicture}
      src={currentSrc}
      alt=""
      className="absolute inset-0 h-full w-full object-cover"
      loading={imgLoading}
      decoding="async"
      draggable={false}
      onLoad={() => notePreviewLoaded(currentSrc)}
      onError={failSource}
    />
  );
}

/// One picture from its own tile: a post's picture paints its tile, never the
/// element's whole preview, which may be built from another file
/// (SPEC_ELEMENT_MEDIA_GEOMETRY.md). Without a tile the slot is the pending fill
/// while the preview is on the way and a neutral surface otherwise.
function TilePicture({
  item,
  thumbsRootPath,
  thumbVersion,
  measurementMode,
}: ElementMediaProps & { item: ElementLayoutMediaItem | null }) {
  const imgLoading = usePriority() ? "eager" as const : "lazy" as const;
  const previewState = usePreviewState();
  if (measurementMode) return null;
  if (!item) {
    return previewState === "pending"
      ? <PreviewPendingFill />
      : <div className="absolute inset-0 bg-card" data-preview-unavailable="" />;
  }
  return (
    <>
      <GalleryTileImage
        item={item}
        thumbsRootPath={thumbsRootPath}
        thumbVersion={thumbVersion}
        loading={imgLoading}
      />
      {item.isVideoPoster && <PlayBadge />}
    </>
  );
}

function GalleryTileImage({
  item,
  thumbsRootPath,
  thumbVersion,
  loading,
}: {
  item: ElementLayoutMediaItem;
  thumbsRootPath: string;
  thumbVersion?: number;
  loading: "eager" | "lazy";
}) {
  const [failed, setFailed] = useState(false);
  const previewState = usePreviewState();
  const previewSrc = item.previewPath
    ? withThumbVersion(previewAssetUrl(thumbsRootPath, item.previewPath), thumbVersion)
    : null;

  useEffect(() => {
    setFailed(false);
  }, [previewSrc]);

  const failTile = useCallback(() => setFailed(true), []);
  const preparedPicture = usePreparedPicture(failed ? null : previewSrc, failTile);

  if (!previewSrc || failed) {
    return previewState === "pending"
      ? <PreviewPendingFill />
      : <div className="absolute inset-0 bg-card" data-preview-unavailable="" />;
  }

  return (
    <img
      ref={preparedPicture}
      src={previewSrc}
      alt=""
      className="absolute inset-0 h-full w-full object-cover"
      loading={loading}
      decoding="async"
      draggable={false}
      onError={failTile}
    />
  );
}

function GalleryTiles({
  items,
  thumbsRootPath,
  thumbVersion,
  measurementMode,
}: {
  items: ElementLayoutMediaItem[];
  thumbsRootPath: string;
  thumbVersion?: number;
  measurementMode: boolean;
}) {
  const visibleItems = items.slice(0, 4);
  const count = visibleItems.length;
  const imgLoading = usePriority() ? "eager" as const : "lazy" as const;

  if (count === 0) {
    return null;
  }

  const gridStyle =
    count === 2
      ? { gridTemplateColumns: "1fr 1fr", gridTemplateRows: "1fr" }
      : { gridTemplateColumns: "1fr 1fr", gridTemplateRows: "1fr 1fr" };

  return (
    // The 1px seams between the tiles are the frame's line at rest, `--border`
    // (user's decision of 24.10.2026); a state (keyboard focus, a lit row,
    // selection) colours the outer frame only (25.10.2026).
    <div className="absolute inset-0 grid gap-px bg-border" style={gridStyle}>
      {visibleItems.map((item, index) => {
        const tileStyle = count === 3 && index === 0 ? { gridRow: "1 / span 2" } : undefined;

        return (
          <div
            key={`${item.sourcePath}-${index}`}
            className="relative overflow-hidden bg-card"
            style={tileStyle}
            data-element-media-tile=""
            // The open element's window finds the tile of its own picture by it
            // (SPEC_ELEMENT_PEEK.md, О10, п. 3).
            data-element-media-source={item.sourcePath}
          >
            {!measurementMode && !item.isVideo && (
              <GalleryTileImage
                item={item}
                thumbsRootPath={thumbsRootPath}
                thumbVersion={thumbVersion}
                loading={imgLoading}
              />
            )}
            {!measurementMode && item.isVideo && (
              <>
                <GalleryTileImage
                  item={item}
                  thumbsRootPath={thumbsRootPath}
                  thumbVersion={thumbVersion}
                  loading={imgLoading}
                />
                <PlayBadge />
              </>
            )}
            {!measurementMode && item.isVideoPoster && !item.isVideo && <PlayBadge />}
            {measurementMode && (
              <div className="absolute inset-0 bg-card" />
            )}
          </div>
        );
      })}
    </div>
  );
}

/// The top-edge fade a rising text post dissolves into (global.css slides it
/// into place with the lift).
const TOP_LIFT_FADE_MASK_STYLE = createLiftFadeMaskStyle(EDGE_FADE_WIDTH);

/// The box gap above each line of a text stack: none above the first line,
/// the typography's gap between neighbours otherwise. `computeElementHeight`
/// counts the same gaps (elementHeight.ts, `elementTextStackHeight`).
/// The box gap above each line of a text stack, by its place: none above the
/// first, the Д25 gap between each line and the one above it.
function textGapsByIndex(lines: readonly ElementTextLine[]): number[] {
  return lines.map((line, index) => {
    const above = index > 0 ? lines[index - 1] : undefined;
    return above ? elementTextGap(above, line) : 0;
  });
}

/// A search result's match is in its text: the description, the body or a
/// passage the meaning matched (SPEC_SEARCH.md, Match Metadata).
const TEXT_MATCH_FIELDS = new Set(["description", "body", "semantic"]);
/// Excerpts cut from the body flattened to plain text, which may begin with
/// the note's heading (SPEC_SEARCH_OVERLAY.md, «Повтор имени в тексте»).
const HEADING_LEADS_FIELDS = new Set(["body", "semantic"]);

/// The text an element shows and its marks: the search excerpt where the
/// element is a search result's preview, else its text; under the name, without
/// the start that repeats it, by the search row's rule (Е17). The name carries
/// the title match, whose ranges are over the file name, and the marks the cut
/// moved onto it.
function shownSearchText(
  element: LightElement,
  text: ElementShownText | null,
): { text: string; textMatch: LightElement["search_match"]; nameMatch: LightElement["search_match"] } {
  const match = element.search_match ?? null;
  const titleMatch = match?.field === "title" ? match : null;
  const textMatch = match && TEXT_MATCH_FIELDS.has(match.field) ? match : null;
  if (text === null) return { text: "", textMatch: null, nameMatch: titleMatch };
  const excerpt = searchExcerptText(textMatch, "");
  // The excerpt is shown only with the part it stands for.
  if (!excerpt || !text.headingAndText) {
    return { text: text.text, textMatch: null, nameMatch: titleMatch };
  }
  if (!text.afterName) return { text: excerpt, textMatch, nameMatch: titleMatch };
  const cut = withoutRepeatedName(text.name, excerpt, {
    match: textMatch,
    heading: textMatch && HEADING_LEADS_FIELDS.has(textMatch.field) ? element.content_heading?.trim() || null : null,
  });
  return { text: cut.text ?? "", textMatch: cut.textMatch, nameMatch: titleMatch ?? cut.nameMatch };
}

/// The body of every framed element that may stack text under media: posts,
/// articles, X and Instagram posts, pictures `elements` frames as posts, and
/// links. Its media, when it has one, comes first; its text part follows and
/// rises with the lift (SPEC_ELEMENT_STATES.md, С8.2, С8.3). When the element's
/// descriptor stands text under the media (`textUnderMedia`), the text part
/// opens with the media's outline (SPEC_FEED_DISPLAY.md, Д20): outside the
/// media, hugging its bottom edge and rounded corners, so at the media's
/// sides it lies on the frame's own side lines and under the media it is the
/// line above the text. An overlay: the element's height does not change.
function FramedElementBody({
  media,
  textUnderMedia,
  text,
  textClassName,
  textStyle,
}: {
  /** The media surface, or null for an element without media. */
  media: ReactNode;
  /** The descriptor's `textUnderMedia`: the text part opens with the
   *  media's outline. */
  textUnderMedia: boolean;
  /** The text part's content, or null when the element has none. */
  text: ReactNode;
  /** The text part's own padding. */
  textClassName?: string;
  textStyle?: CSSProperties;
}) {
  return (
    <div>
      {media}
      {text !== null && (
        <div data-element-lift="text" className={cn("relative", textClassName)} style={textStyle}>
          {textUnderMedia && media !== null && (
            <span aria-hidden="true" data-element-media-outline="under-text" />
          )}
          {text}
        </div>
      )}
    </div>
  );
}

/// The body of a framed element with its media on top and its text under it:
/// posts, articles, X and Instagram posts, and pictures `elements` frames as
/// posts. The media spans the frame's inner width from its top edge; the
/// frame's line gives it its top corners and the media's outline, which opens
/// the text part, gives it the same corners at the bottom (Д20). The text is padded 8px at its sides,
/// and every vertical gap reads 14px from letter to letter: the boxes are
/// spaced by the gap less the half-leading of the lines that meet
/// (SPEC_FEED_DISPLAY.md, Д20, Д25). Media with no text under it is the whole
/// body. `computeElementHeight` in elementHeight.ts reserves exactly this.
function PostElementBody({
  media,
  textUnderMedia,
  textLines,
  textStack,
}: {
  /** The media surface, or null for an element without media. */
  media: ReactNode;
  /** The descriptor's `textUnderMedia`. */
  textUnderMedia: boolean;
  /** The lines the text stack paints, top to bottom. */
  textLines: readonly ElementTextLine[];
  /** The text under the media, or null when there is none. */
  textStack: ReactNode;
}) {
  const first = textLines[0];
  const last = textLines[textLines.length - 1];
  const body = (
    <FramedElementBody
      media={media}
      textUnderMedia={textUnderMedia}
      text={textStack !== null && first && last ? textStack : null}
      textStyle={first && last ? {
        paddingInline: EDGE_TEXT_SIDE_PX,
        paddingTop: edgeTextTop(first),
        paddingBottom: edgeTextBottom(last),
      } : undefined}
    />
  );
  // A text post's body rises past the top edge on a lift; it dissolves there
  // with the sidebar strip's fade curve.
  return media === null
    ? <div data-element-lift-fade="" style={TOP_LIFT_FADE_MASK_STYLE}>{body}</div>
    : body;
}
