import { reportElementsRendered, scheduleAfterNextPaint } from "@/lib/startup";
import { tabLocationPath } from "@/lib/tabPage";
import { openPlaceOf, type OpenPlace } from "@/lib/openPlace";
import {
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  memo,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  DeleteElementsPlan,
  ElementFolderMovedPayload,
  LightElement,
  ScrollAnchor as TabScrollAnchor,
  TabLocation,
  TagCount,
} from "@/types";
import { placeKey } from "@/lib/tabPage";
import { listenPage } from "@/lib/pageEvents";
import { ELEMENT_FOLDER_MOVED_EVENT, followElementFolder, followElementFolderSet } from "@/lib/elementFolderMove";
import { onPointerOffMenus } from "@/lib/openMenus";
import { useTabVisible } from "@/lib/tabVisibility";
import { useDensity } from "@/lib/density";
import {
  ElementColumnWidthContext,
  FeedShowContext,
  FeedTextPartsContext,
  useFeedDisplay,
  type FeedShow,
  type FeedTextParts,
} from "@/lib/feedDisplay";
import { FeedElement, ElementSkeleton } from "./FeedElement";
import { EmptySpaceOnboarding } from "./EmptySpaceOnboarding";
import { MeasureFeedElement } from "./MeasureFeedElement";
import { ElementPointMenuHost, type ElementPointMenuHandle } from "./ElementHoverMenu";
import { createPortal } from "react-dom";
import { GroupSelectionCommands } from "./GroupSelectionCommands";
import type { MembershipAnswer } from "./CollectionPicker";
import { GroupSelectionElementMenu } from "./GroupSelectionElementMenu";
import { GroupSelectionPointMenuHost, type GroupSelectionPointMenuHandle } from "./GroupSelectionContextMenu";
import {
  DeleteSelectionWindow,
  type DeleteSelectionAction,
  type DeleteSelectionRequest,
} from "./DeleteSelectedElementsDialog";
import { roleEasing, roleMs } from "@/lib/motion";
import { MergeElementsDialog } from "./MergeElementsDialog";
import {
  createVisibilityIndex,
  getMasonryColumnCount,
  getMasonryColumnWidth,
  getVisibleItemsFromIndex,
  type MasonryPosition,
  type MasonryLayout,
} from "@/lib/masonryLayout";
import { FEED_COLUMN_MIN_WIDTH_PX, computeElementHeight } from "@/lib/elementHeight";
import { computeFeedPlaybackSurfaceEnvelope } from "@/lib/elementHeight";
import { LayoutCache } from "@/lib/layoutCache";
import { fetchWordWidths, measureTopFirst } from "@/lib/fontMetrics";
import { useFeedEdgeJump } from "@/hooks/useFeedEdgeJump";
import { useGridScroll } from "@/hooks/useGridScroll";
import type { FeedKeyboardFocus } from "@/hooks/useSidebarKeyboardFocus";
import type { WordWidths } from "@/types/fontMetrics";
import {
  buildFeedSignature,
  buildLayoutGenerationKey,
  buildLayoutViewKey,
  type FeedSignature,
  type LayoutGenerationKey,
} from "@/lib/layoutGeneration";
import { normalizeFeedPlayback, type NormalizedFeedPlaybackDescriptor } from "@/lib/feedPlayback";
import { fallbackThumbsRoot } from "@/lib/assets";
import {
  computeFeedScrollReadinessWindows,
  carriedRenderEdgeHold,
  heldRenderOverscan,
  sampleFeedScrollSignal,
  shouldPrefetchNextFeedPage,
  type FeedScrollDirection,
  type FeedScrollSignal,
  type FeedScrollSignalSample,
  type RenderEdgeHold,
  type RenderEdgeHoldScope,
} from "@/lib/feedScrollReadiness";
import {
  collectViewportFirstMeasurementBatch,
  computeCommittedEndIndex,
  createGridLayoutReadinessDiagnostics,
  elementHasExactDeterministicHeight,
  type GridLayoutReadinessDiagnostics,
} from "@/lib/gridLayoutReadiness";
import {
  createGridViewportPaintDiagnostics,
  type GridViewportPaintDiagnostics,
} from "@/lib/gridViewportDiagnostics";
import {
  createElementHeightDriftReport,
  type ElementHeightDriftObservation,
  type ElementHeightDriftReport,
} from "@/lib/elementHeightDrift";
import {
  isDialogKeyboardTarget,
  isEditableKeyboardTarget,
  isOverlayKeyboardTarget,
} from "@/lib/keyboardTargets";
import { commandById, commandPressed } from "@/lib/commandRegistry";
import { registerSelectAll } from "@/lib/editMenu";
import {
  offerOf,
  referenceWhile,
  useBarCommands,
  useKeyboardPlace,
  type CommandAct,
} from "@/lib/barCommands";
import { setHoveredElement, setSelectedElements, useElementLitByCollection } from "@/lib/collectionHover";
import { HOVER_INTENT } from "@/lib/hoverIntent";
import { HoverIntentDragWatch, useHoverIntent } from "@/hooks/useHoverIntent";
import { createElementLiftStore, useElementRaised, type ElementLiftStore } from "@/lib/elementLift";
import { ElementCollectionsContext, type ElementCollectionsNavigation } from "@/lib/elementCollections";
import {
  arrowWalkScroll,
  arrowWalkViewportTop,
  type ArrowWalkScroll,
  elementCanRenderFromDeterministicHeight,
  elementSlugFromKeyboardTarget,
  clampedScrollTopForAnchor,
  feedEdgeOfKey,
  feedEndScrollTop,
  feedPointerPosition,
  findLayoutNeighborSlug,
  findMarqueeSelectionSlugs,
  findFirstElementAtOrBelowTop,
  findPositionForSlug,
  findViewportPreservationAnchor,
  firstVisibleSlug,
  horizontalStepBackSlug,
  type HorizontalStep,
  isEmptyGridPointerTarget,
  isGridArrowKey,
  isLiveSlug,
  isPassiveGridKeyboardTarget,
  isPositionVisibleInViewport,
  isSameFeedPointerPosition,
  isStationaryFeedPointerMove,
  layoutPointFromClientPoint,
  layoutPointFromPointerEvent,
  marqueeAutoScrollVelocity,
  marqueeIsActive,
  isShiftMarqueePress,
  rectFromPoints,
  scrollPositionIntoView,
  scrollToArrowWalk,
  type FeedInteractionMode,
  type FeedPointerPosition,
  type LayoutRect,
  type MarqueeSelection,
  type PendingScrollAnchor,
  type ScrollAnchorSnapshot,
} from "./grid/interaction";
import {
  arrivedBeforeHeld,
  columnsKept,
  everyHeightIsExact,
  layFeedOut,
  rememberedColumns,
  rememberedPositionAt,
  type ColumnMemory,
} from "./grid/feedLayout";
import { indexFeed, type FeedIndex } from "./grid/feedIndex";
import {
  createWordMetricsLedger,
  planWordMetrics,
  recordWordMetrics,
  type WordMetricsLedger,
} from "./grid/wordMetrics";

/// The feed's scroll diagnostics for developers and the browser audits
/// (SPEC_FEED_SCROLL_PERFORMANCE.md, «Diagnostics»): never shown in the app.
interface FeedScrollDebug {
  layoutGenerationKey: string;
  scrollDirection: FeedScrollDirection;
  scrollVelocityPxMs: number;
  isFastScrolling: boolean;
  mountedGridItems: number;
  renderWindowPx: { forward: number; backward: number };
  priorityWindowPx: { forward: number; backward: number };
  layout?: GridLayoutReadinessDiagnostics;
  viewport?: GridViewportPaintDiagnostics;
  heightDrift?: ElementHeightDriftReport;
}

declare global {
  interface Window {
    __MINE_REQUEST_HEIGHT_DRIFT_AUDIT__?: () => void;
    __MINE_FEED_SCROLL_DEBUG__?: FeedScrollDebug;
  }
}

/// A window's two sides named by the direction of travel.
function windowByDirection(
  direction: FeedScrollDirection,
  beforePx: number,
  afterPx: number,
): { forward: number; backward: number } {
  return direction === "backward"
    ? { forward: beforePx, backward: afterPx }
    : { forward: afterPx, backward: beforePx };
}

// ─── Layout constants ───────────────────────────────────────────────────────

// One number with the element's narrow text (SPEC_NARROW_WINDOW.md, У14).
const COLUMN_MIN_WIDTH = FEED_COLUMN_MIN_WIDTH_PX;
const EMPTY_WORD_WIDTHS: ReadonlyMap<number, WordWidths> = new Map();
const NO_SELECTED_ELEMENTS: LightElement[] = [];
const NO_ELEMENT_IDS: ReadonlySet<number> = new Set();
// Element gap and container insets both follow the app-wide spacing setting; they
// used to be design-variant constants baked into the alt design. See
// src/lib/density.ts.
const MEASUREMENT_BATCH_SIZE = 24;
const INITIAL_COMMIT_ELEMENTS = 48;
const EMERGENCY_RENDER_OVERSCAN_PX = 128;
const FEED_AUTOPLAY_MIN_VISIBLE_FRACTION = 0.5;
const FEED_AUTOPLAY_VIEWPORT_MARGIN_RATIO = 0.5;
// Heavy autoplay clips play direct-from-disk, so a small bounded pool can run at
// once instead of a single global slot. Keep this small: each active heavy clip
// is a decoding <video> surface, and the backend lifts the heavy file-size cap
// on the assumption that only a few heavy clips are ever live simultaneously.
export const FEED_HEAVY_MAX_ACTIVE = 2;
// A currently-active heavy clip keeps its pool slot until a challenger exceeds
// its viewport-visible fraction by more than this margin. The hysteresis stops
// two similarly-visible heavy clips from swapping the marginal slot on every
// frame during slow scrolling near a pool boundary.
export const FEED_HEAVY_HYSTERESIS_FRACTION = 0.1;
// At (or within a sub-pixel of) the very top of the feed the viewport must keep
// showing the newest content: a prepend (new clip via clipper/import → watcher
// refresh; feed is saved_at DESC) or any batch insert at the head should reveal
// the new elements, not anchor the old first element and push the fresh rows above the
// viewport. Above this threshold the anchor behaves normally.
const TOP_OF_FEED_SCROLL_EPSILON_PX = 0.5;
const EMPTY_CHANNEL_PLACEHOLDER_TEXT =
  "Elements connected to this collection will appear here.";
const EMPTY_FEED_PLACEHOLDER_TEXT = "Elements you save will appear here.";
const INITIAL_FEED_SCROLL_SIGNAL: FeedScrollSignal = {
  scrollTop: 0,
  scrollDirection: "idle",
  scrollVelocityPxMs: 0,
  isFastScrolling: false,
};

function EmptyChannelPlaceholder({
  viewportHeight,
  text = EMPTY_CHANNEL_PLACEHOLDER_TEXT,
}: {
  viewportHeight: number;
  text?: string;
}) {
  return (
    <div
      className="grid place-items-center"
      style={{ minHeight: Math.max(240, viewportHeight) }}
      data-grid-empty-channel-placeholder=""
    >
      <p
        className="max-w-xl text-center text-base leading-relaxed text-muted-foreground italic"
        data-grid-empty-channel-placeholder-text=""
      >
        {text}
      </p>
    </div>
  );
}

// ─── Types ─────────────────────────────────────────────────────────────────

interface GridProps {
  elements: LightElement[];
  /// Whether the feed holds a selection, told again whenever that changes and
  /// taken back when the feed goes: the page's top row and bottom bar read it.
  onSelectionChange?: (hasSelection: boolean) => void;
  /// ArrowLeft at the feed's left edge (SPEC_KEYBOARD.md, М1). True when the
  /// sidebar took the keyboard's focus; the feed then holds none.
  onKeyboardFocusLeave?: () => boolean;
  /// Reports how the feed takes the focus back from the sidebar (М4).
  onKeyboardFocusReturnChange?: (feed: FeedKeyboardFocus | null) => void;
  selectionCommandsHost?: HTMLElement | null;
  vaultPath: string;
  thumbsRootPath?: string;
  /// Start the clipper setup flow from the empty-space onboarding.
  onInstallClipper?: () => void | Promise<void>;
  /// Whether the space never had an element (О14): its empty feed introduces the
  /// clipper. `false` once it had one: an emptied feed says so plainly and
  /// the introduction never returns (О15). `null` while unknown.
  spaceOnboardingOwed?: boolean | null;
  /// The first index in flight: numbers shown instead of the empty-space
  /// onboarding, because "this space is empty" is a falsehood about a space
  /// that is still being read. See SPEC_ONBOARDING.md О13.
  firstIndexProgress?: { processed: number; total: number } | null;
  /// An index pass is running, or it is over and the feed on screen was read
  /// before it. Its progress arrives by event, possibly after the first paint,
  /// so an empty feed is final only once the feed is read after the pass:
  /// until then it may be a space that is still being read. Neither the
  /// first-elements mark nor the empty-space onboarding takes it as final
  /// (SPEC_AUDIT_FIXES.md, Б5.4, В5.6).
  vaultIndexing?: boolean;
  /// Open the Are.na import from the empty-space onboarding.
  /**
   * Per-slug thumbnail cache-buster. Bumped by App on a `thumb:updated` event
   * so the affected element re-renders and refetches its regenerated
   * poster/thumbnail without a full grid reload. Slugs absent from the map are
   * version 0 (unversioned URLs).
   */
  thumbVersions?: ReadonlyMap<string, number>;
  tags: TagCount[];
  currentTag?: string;
  /** The place the feed shows; without it, the collection `currentTag` or
   *  Everything. An author's feed is no collection and no Everything: an
   *  empty one shows the empty collection's line, never the onboarding
   *  (SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора»). */
  location?: TabLocation;
  /** Opens a collection, as its sidebar row does; an element's collection pill
   *  calls it (SPEC_ELEMENT_STATES.md, С9). */
  onNavigateCollection?: (collectionRef?: string) => void;
  /** ⌘-click on a collection's name in an element's row: its route in a new
   *  tab, with ⇧ in a new window (SPEC_TABS.md, В82). */
  onOpenRouteElsewhere?: (to: string, newWindow: boolean) => void;
  routeSnapshotReady?: boolean;
  scrollToTop: number;
  elementDragActive?: boolean;
  detailOpen?: boolean;
  keyboardNavigationDisabled?: boolean;
  restoreFocusSlug?: string | null;
  restoreFocusSequence?: number;
  onElementClick: (element: LightElement) => void;
  /// ⇧⌘-click opens the element in a new window (SPEC_TABS.md, В82). Absent on a
  /// page that is not a tab. ⌘-click selects on every page, as ⇧-click does.
  onOpenElementElsewhere?: (element: LightElement, newWindow: boolean) => void;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onLoadElementTags: (slugs: string[]) => Promise<Map<string, string[]>>;
  onBatchSetTag: (slugs: string[], tag: string, connected: boolean) => MembershipAnswer;
  onCreateAndAssignBatch: (tag: string, slugs: string[]) => void | Promise<unknown>;
  /// The group delete window's plan, read from the index alone
  /// (SPEC_GROUP_SELECTION.md, «Batch Delete», «План»).
  onPrepareDeleteSelectedElements: (slugs: string[]) => Promise<DeleteElementsPlan>;
  /// Deletes the selection in one batch; rejects when nothing was deleted.
  onDeleteSelectedElements: DeleteSelectionAction;
  onMergeSelectedElements: (orderedSlugs: string[]) => void | Promise<void>;
  onGroupSelectionStart?: () => void;
  /// An element's action menu opened or closed. The feed above needs this to keep
  /// the element in place while its menu is open, even after an edit drops it out
  /// of the current collection.
  onElementMenuOpenChange?: (slug: string, open: boolean) => void;
  onRequestRename: (element: LightElement) => void;
  onRequestDelete: (slug: string) => void;
  onColumnCountChange?: (count: number) => void;
  heightDriftAuditMode?: boolean;
  hasMoreElements?: boolean;
  loadingMoreElements?: boolean;
  /** Read on from the last element: a page, or all the `rest` of the feed. */
  onLoadMoreElements?: (part?: { rest: boolean }) => void | Promise<void>;
  /**
   * The feed scrolled or reflowed. `read` tells where it stands now: the
   * first element whose top edge is at or below the feed's top edge and that
   * distance, or null at the very top. Read on demand, so a scroll costs the
   * caller nothing until it reports (SPEC_TABS.md, В31).
   */
  onScrollPositionChange?: (read: () => TabScrollAnchor | null) => void;
  /**
   * Where a restored tab stood (В40): once that element and every element above it
   * have their height, the feed scrolls so the element's top sits `offset_px`
   * below the feed's top, once per request. The caller hands it over only
   * when the element is in `elements`.
   */
  restoreScrollAnchor?: TabScrollAnchor | null;
  onScrollAnchorRestored?: () => void;
  /**
   * Whether the element under the pointer marks its collections in the sidebar
   * (SPEC_ELEMENT_STATES.md, С4). The keyboard-focused element always does.
   */
}

interface GridContext {
  vaultPath: string;
  thumbsRootPath?: string;
  /** Design-variant top inset between the chrome and the first element row. */
  gridTopInset: number;
  focusedSlug: string | null;
  /** An arrow key is held: the focus walks without lifting (С8.5). */
  arrowHeld: boolean;
  pinnedActionMenuSlug: string | null;
  /** The element a right click's menu holds in its hover look (С7.8). */
  menuHeldSlug: string | null;
  selectedSlugs: ReadonlySet<string>;
  selectedElements: readonly LightElement[];
  actionMenuRequest: { slug: string; sequence: number } | null;
  selectionBatchMenuRequest: { slug: string; sequence: number } | null;
  hoverEnabled: boolean;
  /** The element the pointer has arrived on, for its lift (SPEC_ELEMENT_STATES.md, С8.6). */
  elementLift: ElementLiftStore;
  onGridItemPointerMove: (slug: string, event: ReactPointerEvent<HTMLDivElement>) => void;
  onKeyboardActionMenuOpenChange: (slug: string, open: boolean) => void;
  onElementMenuOpenChange?: (slug: string, open: boolean) => void;
  onClearSelection: () => void;
  onModifiedElementClick: (element: LightElement, event: ReactMouseEvent<HTMLDivElement>) => boolean;
  onElementClick: (element: LightElement) => void;
  tags: TagCount[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onLoadElementTags: (slugs: string[]) => Promise<Map<string, string[]>>;
  onBatchSetTag: (slugs: string[], tag: string, connected: boolean) => MembershipAnswer;
  onCreateAndAssignBatch: (tag: string, slugs: string[]) => void | Promise<unknown>;
  /** `requestDeleteSelection()` of the feed: the ⌘K menu's `Delete`. */
  onRequestDeleteSelection: () => void;
  onMergeSelectedElements: () => void;
  onRequestRename: (element: LightElement) => void;
  onRequestDelete: (slug: string) => void;
}

// ─── Layout cache (module-level, persists across channel switches) ─────────

const layoutCache = new LayoutCache(10);

// ─── Deterministic layout computation ──────────────────────────────────────

function deriveColumnWidth(parentWidth: number, gap: number): number {
  return getMasonryColumnWidth(parentWidth, COLUMN_MIN_WIDTH, gap);
}

function scheduleIdleTask(callback: () => void): number {
  if (typeof window === "undefined") return -1;
  if (typeof window.requestIdleCallback === "function") {
    return window.requestIdleCallback(callback, { timeout: 1000 });
  }
  return window.setTimeout(callback, 0);
}

function cancelIdleTask(handle: number): void {
  if (handle < 0 || typeof window === "undefined") return;
  if (typeof window.cancelIdleCallback === "function") {
    window.cancelIdleCallback(handle);
    return;
  }
  window.clearTimeout(handle);
}

/** The feed's side insets follow a new Spacing as Перемещение (Л5;
 *  SPEC_MOTION_LEVELS.md, РД1): the role's tokens, Off at once by them. */
const FEED_INSET_TRANSITION =
  "padding-left var(--motion-move) var(--motion-move-ease), padding-right var(--motion-move) var(--motion-move-ease)";
/** At most this many elements move smoothly at once; past it they jump. */
const ELEMENT_MOVE_LIMIT = 120;

// ─── Heavy autoplay pool arbitration ───────────────────────────────────────

export interface HeavyPlaybackCandidate {
  slug: string;
  /** Whether the playback surface overlaps the strict viewport at all. */
  inViewport: boolean;
  /** Surface fraction covered by the strict viewport. */
  viewportVisibleFraction: number;
  /** Surface fraction covered by the expanded autoplay window. */
  windowVisibleFraction: number;
  /** Distance of the surface center from the viewport center. */
  centerDistance: number;
  /** Surface top in layout coordinates; smaller wins ties (top-most first). */
  top: number;
}

// Strict, total ordering of heavy candidates from strongest to weakest. The
// final slug tie-break makes the order independent of visibleItems iteration
// order, so the pool never flickers on incidental reordering.
function compareHeavyPlaybackStrength(
  a: HeavyPlaybackCandidate,
  b: HeavyPlaybackCandidate,
): number {
  if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
  if (Math.abs(a.viewportVisibleFraction - b.viewportVisibleFraction) > 0.001) {
    return b.viewportVisibleFraction - a.viewportVisibleFraction;
  }
  if (Math.abs(a.windowVisibleFraction - b.windowVisibleFraction) > 0.001) {
    return b.windowVisibleFraction - a.windowVisibleFraction;
  }
  if (Math.abs(a.top - b.top) > 0.5) return a.top - b.top;
  if (Math.abs(a.centerDistance - b.centerDistance) > 0.5) {
    return a.centerDistance - b.centerDistance;
  }
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/**
 * Pick which heavy autoplay clips play, bounded to `maxActive`, with hysteresis
 * against the currently-active set so a marginal challenger cannot displace an
 * incumbent unless it is decisively more visible.
 *
 * The ranking is deterministic (see {@link compareHeavyPlaybackStrength}). An
 * incumbent that just fell out of the winner set reclaims its slot from the
 * weakest non-incumbent winner unless that winner beats it by more than
 * `hysteresisFraction` on viewport-visible fraction.
 */
export function selectActiveHeavyPlaybackSlugs(
  candidates: readonly HeavyPlaybackCandidate[],
  previousActive: ReadonlySet<string>,
  maxActive: number = FEED_HEAVY_MAX_ACTIVE,
  hysteresisFraction: number = FEED_HEAVY_HYSTERESIS_FRACTION,
): Set<string> {
  if (maxActive <= 0 || candidates.length === 0) return new Set<string>();

  const ranked = [...candidates].sort(compareHeavyPlaybackStrength);
  const keep = new Set(ranked.slice(0, maxActive).map((candidate) => candidate.slug));

  // No boundary contention: either nothing was active before, or every
  // candidate already fits, so hysteresis cannot change the outcome.
  if (previousActive.size === 0 || ranked.length <= maxActive) {
    return keep;
  }

  const bySlug = new Map(ranked.map((candidate) => [candidate.slug, candidate]));
  const atRiskIncumbents = ranked.filter(
    (candidate) => previousActive.has(candidate.slug) && !keep.has(candidate.slug),
  );

  for (const incumbent of atRiskIncumbents) {
    // Weakest challenger (non-incumbent) currently holding a slot.
    let weakestChallenger: HeavyPlaybackCandidate | null = null;
    for (const slug of keep) {
      if (previousActive.has(slug)) continue;
      const challenger = bySlug.get(slug);
      if (!challenger) continue;
      if (
        weakestChallenger === null ||
        compareHeavyPlaybackStrength(challenger, weakestChallenger) > 0
      ) {
        weakestChallenger = challenger;
      }
    }
    if (!weakestChallenger) break;
    // Hysteresis must not carry across the inViewport boundary: an incumbent
    // that has scrolled out of the strict viewport cannot hold its slot against
    // a challenger that is already inside it, however small the challenger's
    // visible fraction. The fraction-margin protection only applies when both
    // are on the same side of the boundary.
    if (weakestChallenger.inViewport && !incumbent.inViewport) {
      continue;
    }
    if (
      weakestChallenger.viewportVisibleFraction <=
      incumbent.viewportVisibleFraction + hysteresisFraction
    ) {
      keep.delete(weakestChallenger.slug);
      keep.add(incumbent.slug);
    }
  }

  return keep;
}

// ─── Grid component ────────────────────────────────────────────────────────

export function Grid({
  elements,
  onSelectionChange,
  onKeyboardFocusLeave,
  onKeyboardFocusReturnChange,
  selectionCommandsHost,
  vaultPath,
  thumbsRootPath,
  onInstallClipper,
  spaceOnboardingOwed = true,
  firstIndexProgress = null,
  vaultIndexing = false,
  thumbVersions,
  tags,
  currentTag,
  location,
  onNavigateCollection,
  onOpenRouteElsewhere,
  routeSnapshotReady = true,
  scrollToTop,
  elementDragActive = false,
  detailOpen = false,
  keyboardNavigationDisabled = false,
  restoreFocusSlug = null,
  restoreFocusSequence = 0,
  onElementClick,
  onOpenElementElsewhere,
  onToggleTag,
  onCreateAndAssign,
  onLoadElementTags,
  onBatchSetTag,
  onCreateAndAssignBatch,
  onPrepareDeleteSelectedElements,
  onDeleteSelectedElements,
  onMergeSelectedElements,
  onGroupSelectionStart,
  onElementMenuOpenChange,
  onRequestRename,
  onRequestDelete,
  onColumnCountChange,
  heightDriftAuditMode = false,
  hasMoreElements = false,
  loadingMoreElements = false,
  onLoadMoreElements,
  onScrollPositionChange,
  restoreScrollAnchor = null,
  onScrollAnchorRestored,
}: GridProps) {
  // The place this feed shows: the key of its layout, scroll and selection
  // memory, and whether it is Everything (the only place with onboarding).
  const routeKey = location ? placeKey(location) : (currentTag ?? "__all__");
  const onEverything = location ? location.kind === "everything" : !currentTag;
  // A hidden tab plays nothing; shown again, the feed's own rules decide
  // what plays (SPEC_TABS.md, В41).
  const tabVisible = useTabVisible();
  const spacing = useDensity();
  const layoutGap = spacing;
  // Presentation of the elements (SPEC_FEED_DISPLAY.md, Д10 to Д16): read by the
  // layout, the heights and every element below.
  const { show, text: textParts } = useFeedDisplay();
  const gridXInset = spacing;
  const gridTopInset = spacing;
  const parentRef = useRef<HTMLDivElement>(null);
  const [parentWidth, setParentWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [feedScrollSignal, setFeedScrollSignal] = useState<FeedScrollSignal>(
    INITIAL_FEED_SCROLL_SIGNAL,
  );
  /// The menus a right click opens, an element's and the selection's: each is a
  /// permanent owner opened through its handle in the click's own handler,
  /// in the menu panel or on the page, the menu's corner on the point either
  /// way (SPEC_MENU_WINDOW.md, МО10, МО19, МО41, МО68; А2, Б1). Which of the
  /// two opens is decided when the menu is summoned: that is the only moment
  /// the clicked element and the selection are both known.
  const elementPointMenuRef = useRef<ElementPointMenuHandle<LightElement>>(null);
  const selectionPointMenuRef = useRef<GroupSelectionPointMenuHandle>(null);
  /// The group delete window: the request it answers, and whether it is open.
  /// A closed window keeps its request while it leaves.
  const [deleteSelection, setDeleteSelection] = useState<{
    request: DeleteSelectionRequest;
    open: boolean;
  } | null>(null);
  const deleteSelectionSequenceRef = useRef(0);
  const [focusedSlug, setFocusedSlug] = useState<string | null>(null);

  const [selectedSlugs, setSelectedSlugs] = useState<Set<string>>(() => new Set());
  // The folder of elements moved (SPEC_ELEMENT_NAMING.md, ЭН7.4, step 6):
  // the selection and the focus follow their elements to the new paths
  // before the feed reads again. Outside a Tauri page nothing is heard.
  useEffect(() => {
    const subscription = listenPage<ElementFolderMovedPayload>(ELEMENT_FOLDER_MOVED_EVENT, ({ payload }) => {
      setSelectedSlugs((current) => {
        const next = followElementFolderSet(current, payload);
        return next === current ? current : new Set(next);
      });
      setFocusedSlug((current) => (current === null ? current : followElementFolder(current, payload)));
    });
    subscription.catch(() => {});
    return () => {
      void subscription.then((stop) => stop()).catch(() => {});
    };
  }, []);
  /** Select All took the whole feed, and a part of it is not read yet: what
   *  comes in is selected too, until any other choice (SPEC_GROUP_SELECTION.md,
   *  «Select All»). */
  const [selectingAll, setSelectingAll] = useState(false);
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  const [marqueeSelection, setMarqueeSelection] = useState<MarqueeSelection | null>(null);
  // Last pointer position of the held marquee drag, in client coordinates. The
  // autoscroll loop needs it every frame while the pointer itself stays still.
  const marqueePointerClientRef = useRef<{ x: number; y: number } | null>(null);
  const [feedInteractionMode, setFeedInteractionMode] = useState<FeedInteractionMode>("pointer");
  const [actionMenuRequest, setActionMenuRequest] = useState<{
    slug: string;
    sequence: number;
  } | null>(null);
  const [selectionBatchMenuRequest, setSelectionBatchMenuRequest] = useState<{
    slug: string;
    sequence: number;
  } | null>(null);
  const [pinnedActionMenuSlug, setPinnedActionMenuSlug] = useState<string | null>(null);
  // The element a right click opened a menu on keeps the look the pointer's
  // hover gives it, though the context menu holds every hover answer: while
  // the menu is up, and after it closed until the pointer shows itself off
  // the element (SPEC_ELEMENT_STATES.md, С7.8; user's decision of 16.11.2026).
  const [menuHeldSlug, setMenuHeldSlug] = useState<string | null>(null);
  const [elementPointMenuOpen, setElementPointMenuOpen] = useState(false);
  const [selectionPointMenuOpen, setSelectionPointMenuOpen] = useState(false);
  const pointMenuOpen = elementPointMenuOpen || selectionPointMenuOpen;
  useEffect(() => {
    if (menuHeldSlug === null || pointMenuOpen) return;
    return onPointerOffMenus((event) => {
      const under = event.target instanceof Element ? event.target.closest("[data-element-slug]") : null;
      if (under?.getAttribute("data-element-slug") !== menuHeldSlug) setMenuHeldSlug(null);
    });
  }, [menuHeldSlug, pointMenuOpen]);
  const lastRestoreFocusSequenceRef = useRef(0);
  const lastPointerPositionRef = useRef<FeedPointerPosition | null>(null);
  const blockedPointerPositionRef = useRef<FeedPointerPosition | null>(null);
  // The element the focus left for the sidebar, until the collection changes (М4).
  const sidebarReturnSlugRef = useRef<string | null>(null);
  const horizontalStepRef = useRef<HorizontalStep | null>(null);
  // The scroll the last arrow's step set going, and whether an arrow is held:
  // the key repeats (SPEC_KEYBOARD.md, «Feed»; SPEC_ELEMENT_STATES.md, С8.5).
  const arrowWalkScrollRef = useRef<ArrowWalkScroll | null>(null);
  const [arrowHeld, setArrowHeld] = useState(false);
  // Which element the pointer attends to reaches the sidebar through the
  // hover-intent engine, which ignores a pointer passing through, a scroll and
  // elements sliding under a still pointer (SPEC_ELEMENT_STATES.md, С4, С7). Under
  // the arrow keys the sidebar hears about the focused element instead, at once.
  const pointerDrivesElementHoverRef = useRef(true);
  const keyboardAnswerTimerRef = useRef<number | null>(null);
  const clearKeyboardAnswerTimer = useCallback(() => {
    if (keyboardAnswerTimerRef.current !== null) window.clearTimeout(keyboardAnswerTimerRef.current);
    keyboardAnswerTimerRef.current = null;
  }, []);
  const [elementLift] = useState(createElementLiftStore);
  const elementIntent = useHoverIntent(({ raised }) => {
    elementLift.set(raised);
    if (!pointerDrivesElementHoverRef.current) return;
    clearKeyboardAnswerTimer();
    // The pointer marks no collections in the sidebar: only the keyboard's
    // focused element and a selection do (SPEC_ELEMENT_STATES.md, С4).
    setHoveredElement(null);
  });
  const elementIntentRef = useRef(elementIntent);
  elementIntentRef.current = elementIntent;
  const latestScrollTopRef = useRef(0);
  const scrollSignalSampleRef = useRef<FeedScrollSignalSample | null>(null);
  const scrollAnchorSnapshotRef = useRef<ScrollAnchorSnapshot | null>(null);
  const pendingScrollAnchorRef = useRef<PendingScrollAnchor | null>(null);
  const suppressedFocusedScrollSlugRef = useRef<string | null>(null);
  const lastViewportBlankWarningRef = useRef<string | null>(null);
  const heightDriftReportRef = useRef<ElementHeightDriftReport | null>(null);
  const heightDriftIdleTaskRef = useRef<number | null>(null);
  const heightDriftAuditInputRef = useRef<{
    canMeasure: boolean;
    elements: readonly LightElement[];
    positions: readonly MasonryPosition[];
    visibleItems: readonly MasonryPosition[];
    scrollTop: number;
    viewportHeight: number;
    targetEndIndex: number;
  } | null>(null);

  // Grid production geometry is deterministic: layout is derived from element
  // data, the current column width and precomputed word metrics. DOM
  // measurement is no longer a production source of element height; it exists
  // only as an explicit drift-audit probe in development.
  const [wordWidthsMap, setWordWidthsMap] = useState<Map<number, WordWidths>>(new Map());
  const [wordMetricsSettled, setWordMetricsSettled] = useState(elements.length === 0);
  const [heightDriftAuditBatch, setHeightDriftAuditBatch] = useState<LightElement[]>([]);
  // Which measured text each entry of the map was computed for, and which
  // elements still wait for theirs (src/components/grid/wordMetrics.ts). Lets the
  // metrics effect ask only for genuinely new or edited elements, and look only
  // at the elements that are new objects.
  const wordMetricsLedgerRef = useRef<WordMetricsLedger | null>(null);

  const readGridScrollMetrics = useCallback((
    node: HTMLElement,
    fallbackContentRect?: DOMRectReadOnly,
  ) => {
    const style = window.getComputedStyle(node);
    const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
    const paddingRight = Number.parseFloat(style.paddingRight) || 0;
    const layoutWidth = node.clientWidth > 0
      ? Math.max(0, node.clientWidth - paddingLeft - paddingRight)
      : Math.max(0, fallbackContentRect?.width ?? 0);
    const measuredViewportHeight = node.clientHeight > 0
      ? node.clientHeight
      : Math.max(0, fallbackContentRect?.height ?? 0);
    return {
      layoutWidth,
      viewportHeight: measuredViewportHeight,
    };
  }, []);

  // Scroll to top on explicit signal or channel change. A feed just mounted
  // already stands at its top, so mounting is neither: only a signal or a
  // place that changed since moves it, and nothing at mount can undo a return
  // to a remembered element (SPEC_GRAPH_VIEW.md, «Возврат из графа»).
  const scrollToTopSeenRef = useRef({ scrollToTop, routeKey });
  useEffect(() => {
    const seen = scrollToTopSeenRef.current;
    if (seen.scrollToTop === scrollToTop && seen.routeKey === routeKey) return;
    scrollToTopSeenRef.current = { scrollToTop, routeKey };
    parentRef.current?.scrollTo(0, 0);
  }, [scrollToTop, routeKey]);

  // Measure parent dimensions.
  useEffect(() => {
    const el = parentRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const metrics = readGridScrollMetrics(el, entry.contentRect);
      if (metrics.layoutWidth > 0) setParentWidth(metrics.layoutWidth);
      if (metrics.viewportHeight > 0) setViewportHeight(metrics.viewportHeight);
    });
    const metrics = readGridScrollMetrics(el);
    setParentWidth(metrics.layoutWidth);
    setViewportHeight(metrics.viewportHeight);
    setScrollTop(el.scrollTop);
    latestScrollTopRef.current = el.scrollTop;
    scrollSignalSampleRef.current = {
      scrollTop: el.scrollTop,
      timeMs: performance.now(),
      scrollVelocityPxMs: 0,
      isFastScrolling: false,
    };
    setFeedScrollSignal({
      ...INITIAL_FEED_SCROLL_SIGNAL,
      scrollTop: el.scrollTop,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [readGridScrollMetrics]);

  useEffect(() => {
    const el = parentRef.current;
    if (!el) return;

    let rafId: number | null = null;

    const updateScrollTop = () => {
      rafId = null;
      const next = el.scrollTop;
      latestScrollTopRef.current = next;
      const sampled = sampleFeedScrollSignal({
        previous: scrollSignalSampleRef.current,
        scrollTop: next,
        timeMs: performance.now(),
      });
      scrollSignalSampleRef.current = sampled.sample;
      setFeedScrollSignal(sampled.signal);
      setScrollTop((current) => {
        return current === next ? current : next;
      });
    };

    const handleScroll = () => {
      // Elements slide under the pointer: nothing answers until they settle (С7.5).
      elementIntentRef.current.displace();
      latestScrollTopRef.current = el.scrollTop;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(updateScrollTop);
    };

    setScrollTop(el.scrollTop);
    latestScrollTopRef.current = el.scrollTop;
    scrollSignalSampleRef.current = {
      scrollTop: el.scrollTop,
      timeMs: performance.now(),
      scrollVelocityPxMs: 0,
      isFastScrolling: false,
    };
    setFeedScrollSignal({
      ...INITIAL_FEED_SCROLL_SIGNAL,
      scrollTop: el.scrollTop,
    });
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", handleScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    // An element needs (re)measuring only when we have no word widths recorded for
    // its id, or the recorded widths were computed for a different text slice
    // (cacheKey mismatch after an in-place edit). Elements whose widths are still
    // valid keep their exact height and stay rendered — no map reset, no
    // skeleton flash, no O(N) IndexedDB re-query on every pagination page.
    const ledger = (wordMetricsLedgerRef.current ??= createWordMetricsLedger());
    const plan = planWordMetrics(ledger, elements);

    // Drop the widths that no longer apply, before the early return so a
    // removal-only change still frees the entries: the element left the feed
    // (channel switch, pagination reset) or was edited in place. Dropping the
    // stale entry makes the edited element fall back to the skeleton until its
    // recomputed widths arrive instead of being laid out at its pre-edit
    // height, and bounds the map to the live element set across a long session.
    if (plan.dropped.length > 0) {
      setWordWidthsMap((prev) => {
        let next: Map<number, WordWidths> | null = null;
        for (const id of plan.dropped) {
          if (!prev.has(id)) continue;
          next ??= new Map(prev);
          next.delete(id);
        }
        return next ?? prev;
      });
    }

    if (plan.needsCompute.length === 0) {
      setWordMetricsSettled(true);
      return () => {
        cancelled = true;
      };
    }

    // New or edited elements have no exact height yet; hold them in the skeleton
    // state until their widths arrive rather than flashing a fallback height.
    setWordMetricsSettled(false);
    const publish = (computed: Map<number, WordWidths>) => {
      if (cancelled || computed.size === 0) return;
      recordWordMetrics(ledger, plan, computed.keys());
      setWordWidthsMap((prev) => {
        const next = new Map(prev);
        for (const [id, widths] of computed) {
          next.set(id, widths);
        }
        return next;
      });
    };
    void measureTopFirst(plan.needsCompute, fetchWordWidths, publish, () => cancelled)
      .finally(() => {
        if (!cancelled) {
          setWordMetricsSettled(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [elements]);

  // Exact masonry column geometry. The layout is a pure function of these plus
  // the gap and element heights, so the generation key changes only when the
  // layout would actually change — not on every pixel of a sidebar/scrollbar
  // resize. That keeps VirtualMasonryLayout mounted and the module-level
  // layoutCache warm across sub-column-width width changes.
  const columnWidth = useMemo(
    () => deriveColumnWidth(parentWidth, layoutGap),
    [layoutGap, parentWidth],
  );
  const columnCount = useMemo(
    () => getMasonryColumnCount(parentWidth, COLUMN_MIN_WIDTH, layoutGap),
    [layoutGap, parentWidth],
  );
  // The elements' signatures folded in order, continued from the list before:
  // a page added to the end hashes its own elements alone, and a new width
  // hashes none (SPEC_GRID.md, «Кэш при элементе и продолжение раскладки»).
  const feedSignatureRef = useRef<FeedSignature | null>(null);
  const feedSignature = useMemo(
    () => buildFeedSignature(elements, feedSignatureRef.current),
    [elements],
  );
  feedSignatureRef.current = feedSignature;
  const generationKey = useMemo<LayoutGenerationKey>(
    () => buildLayoutGenerationKey({
      elements,
      signature: feedSignature,
      routeKey,
      columnWidth,
      columnCount,
      // The module-level layoutCache must never serve a layout computed with
      // a different gap (design variants change it) or presentation.
      layoutGap,
      show,
      textParts: textParts.key,
    }),
    [elements, columnCount, columnWidth, feedSignature, routeKey, layoutGap, show, textParts],
  );
  const layoutViewKey = useMemo(
    () => buildLayoutViewKey({ routeKey, columnWidth, columnCount, layoutGap, show, textParts: textParts.key }),
    [columnCount, columnWidth, routeKey, layoutGap, show, textParts],
  );
  const heightDriftContextRef = useRef<{
    elements: readonly LightElement[];
    generationKey: LayoutGenerationKey;
    parentWidth: number;
    wordWidthsMap: Map<number, WordWidths>;
    show: FeedShow;
    textParts: FeedTextParts;
  }>({
    elements,
    generationKey,
    parentWidth,
    wordWidthsMap,
    show,
    textParts,
  });
  heightDriftContextRef.current = {
    elements,
    generationKey,
    parentWidth,
    wordWidthsMap,
    show,
    textParts,
  };
  useEffect(() => {
    return () => {
      if (heightDriftIdleTaskRef.current !== null) {
        cancelIdleTask(heightDriftIdleTaskRef.current);
        heightDriftIdleTaskRef.current = null;
      }
    };
  }, []);
  const resolvedThumbsRootPath = useMemo(
    () => thumbsRootPath ?? fallbackThumbsRoot(vaultPath),
    [thumbsRootPath, vaultPath],
  );

  // Exactness is stricter than "settled": after the metrics promise resolves,
  // every element becomes render-ready (fallback heights keep the feed usable),
  // but a generation is only cacheable when no element sits on the worst-clamped
  // text fallback — otherwise the oversized fallback layout gets pinned in the
  // module-level cache and survives the later arrival of exact word widths.
  const allElementsHaveExactHeights = useMemo(
    () => everyHeightIsExact(elements, wordWidthsMap, show, textParts),
    [elements, show, textParts, wordWidthsMap],
  );

  // The feed's elements by id and by slug, grown out of the index of the list
  // before (src/components/grid/feedIndex.ts).
  const feedIndexRef = useRef<FeedIndex | null>(null);
  const feedIndex = useMemo(() => indexFeed(elements, feedIndexRef.current), [elements]);
  feedIndexRef.current = feedIndex;
  // Every element of the feed. While all of them can render it is the set of
  // the render-ready ones itself, the same object whatever else changes.
  const allElementIds = feedIndex.ids;
  const elementsBySlug = feedIndex.bySlug;
  const elementsBySlugRef = useRef(elementsBySlug);
  elementsBySlugRef.current = elementsBySlug;
  const renderReadyElementIds = useMemo(() => {
    if (parentWidth <= 0) return NO_ELEMENT_IDS;
    if (wordMetricsSettled || allElementsHaveExactHeights) return allElementIds;
    const ids = new Set<number>();
    for (const element of elements) {
      if (elementCanRenderFromDeterministicHeight(element, wordWidthsMap, wordMetricsSettled, show, textParts)) {
        ids.add(element.id);
      }
    }
    return ids;
  }, [allElementIds, allElementsHaveExactHeights, elements, parentWidth, show, textParts, wordMetricsSettled, wordWidthsMap]);

  const committedEndIndex = useMemo(
    () => (parentWidth > 0 && renderReadyElementIds === allElementIds
      ? elements.length - 1
      : computeCommittedEndIndex(elements, renderReadyElementIds, parentWidth > 0)),
    [allElementIds, elements, parentWidth, renderReadyElementIds],
  );

  // The first real elements on screen: the startup milestone waits for them,
  // not for the skeletons painted while word widths are measured. An empty
  // feed is the final picture only once no index pass can still fill it: a
  // new space or a reset cache shows an empty snapshot, then the first index
  // (SPEC_AUDIT_FIXES.md, Б5.4).
  const hasRenderedElements = committedEndIndex >= 0
    || (routeSnapshotReady && elements.length === 0 && !vaultIndexing);
  useEffect(() => {
    if (!hasRenderedElements || typeof window === "undefined") return;
    return scheduleAfterNextPaint(reportElementsRendered);
  }, [hasRenderedElements]);

  const allCurrentGenerationDeterministic =
    wordMetricsSettled &&
    parentWidth > 0 &&
    elements.length > 0 &&
    committedEndIndex === elements.length - 1 &&
    allElementsHaveExactHeights;

  const publishHeightDriftReport = useCallback(
    (results: Array<{ id: number; height: number }>) => {
      const driftContext = heightDriftContextRef.current;
      if (
        driftContext.generationKey === generationKey &&
        driftContext.parentWidth > 0 &&
        results.length > 0 &&
        typeof window !== "undefined"
      ) {
        if (heightDriftIdleTaskRef.current !== null) {
          cancelIdleTask(heightDriftIdleTaskRef.current);
        }
        const measuredResults = results.slice();
        heightDriftIdleTaskRef.current = scheduleIdleTask(() => {
          heightDriftIdleTaskRef.current = null;
          const debug = window.__MINE_FEED_SCROLL_DEBUG__;
          if (!debug || debug.layoutGenerationKey !== generationKey) return;

          // generationKey embeds the gap, so a matching driftContext is
          // guaranteed to have been built with the current layoutGap.
          const columnWidth = deriveColumnWidth(driftContext.parentWidth, layoutGap);
          const observations: ElementHeightDriftObservation[] = [];
          const elementsById = new Map(driftContext.elements.map((element) => [element.id, element]));
          for (const result of measuredResults) {
            const element = elementsById.get(result.id);
            if (!element) continue;
            const wordWidths = driftContext.wordWidthsMap.get(result.id) ?? null;
            const wordMetricsRequired = !elementHasExactDeterministicHeight(element, EMPTY_WORD_WIDTHS, driftContext.show, driftContext.textParts);
            observations.push({
              element,
              measuredHeight: result.height,
              deterministicHeight: Math.ceil(
                computeElementHeight(element, columnWidth, wordWidths, driftContext.show, driftContext.textParts),
              ),
              wordMetricsReady: !wordMetricsRequired || wordWidths !== null,
            });
          }
          if (observations.length === 0) return;

          const report = createElementHeightDriftReport({
            layoutGenerationKey: generationKey,
            columnWidth,
            observations,
          });
          heightDriftReportRef.current = report;
          debug.heightDrift = report;
        });
      }
    },
    [generationKey],
  );

  // The columns of the layout on screen: an element keeps its column while the
  // view is the same, so a height change moves only its own column (К1).
  // Elements that arrive before the remembered ones while the feed stands at its
  // top are laid out with the whole feed anew, as a reopened feed lays them out:
  // kept columns stacked them in the first column (К6). Read at the change
  // itself, as the scroll anchor reads it.
  const columnMemoryRef = useRef<ColumnMemory | null>(null);
  const columns = useMemo(() => {
    const memory = columnMemoryRef.current;
    if (
      memory !== null
      && latestScrollTopRef.current <= TOP_OF_FEED_SCROLL_EPSILON_PX
      && arrivedBeforeHeld(memory, elements)
    ) {
      return null;
    }
    return rememberedColumns(memory, elements, routeKey, parentWidth, show, textParts);
  }, [elements, parentWidth, routeKey, show, textParts]);
  // The layout made last: an element that comes out where it stands in it keeps
  // its position object, so it is not drawn again.
  const lastLayoutRef = useRef<MasonryLayout | null>(null);
  // The visible layout always belongs to the current generation. Production
  // heights come from deterministic element geometry only; measured DOM heights
  // are never fed back into layout because that feedback loop is what caused
  // scroll jumps and blank/skeleton windows during fast scroll.
  const layout = useMemo((): MasonryLayout => {
    // Nothing to place, or no width yet (before the first measure): no
    // positions, and the column geometry the rule gives this width, so the
    // reported count is never below the two-column minimum.
    if (parentWidth <= 0 || elements.length === 0) {
      return {
        columnCount,
        columnWidth,
        totalHeight: 0,
        positions: [],
      };
    }

    const layFeed = () => layFeedOut({
      elements,
      parentWidth,
      layoutGap,
      show,
      parts: textParts,
      wordWidths: wordWidthsMap,
      columns,
      last: lastLayoutRef.current,
    });
    if (!allCurrentGenerationDeterministic) {
      return layFeed();
    }

    const cached = layoutCache.get(generationKey);
    if (cached) return cached;

    const fresh = layFeed();
    layoutCache.set(generationKey, fresh);
    return fresh;
  }, [allCurrentGenerationDeterministic, elements, columnCount, columns, columnWidth, generationKey, layoutGap, parentWidth, show, textParts, wordWidthsMap]);
  lastLayoutRef.current = layout;
  // A layout of the same view moves the mounted elements that shifted over
  // 200ms, each from where it stood; a new view stands at once (К3). Only
  // those elements are touched: switching a transition on for the whole feed
  // made every change restyle every element, and cost the scroll its frames.
  const layoutMovesSmoothly = columns !== null;
  // The items this render mounts (`visibleItems` below), for the effect
  // that moves them: it asks the page for their nodes only when one of
  // them stands elsewhere than it stood.
  const mountedItemsRef = useRef<readonly MasonryPosition[]>([]);
  useLayoutEffect(() => {
    const previous = columnMemoryRef.current;
    const scrollNode = parentRef.current;
    // An element moves to its new place as Перемещение (К3, Л4), by the level
    // whoever changed the data, a key included: the same move comes of an
    // outside edit, which has no key (УД4, п. 6).
    const moveMs = roleMs("move", "enter");
    // The same array of positions: no element moved.
    if (
      previous !== null
      && layoutMovesSmoothly
      && scrollNode !== null
      && moveMs > 0
      && previous.layout.positions !== layout.positions
      // A page added to the end moves no mounted element: asking the page
      // for their nodes cost each such change 0.5 ms in WebKit
      // (SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты»).
      && mountedItemsRef.current.some(({ index }) => {
        const position = layout.positions[index];
        if (position === undefined) return false;
        const was = rememberedPositionAt(previous, columns, elements, index)?.top;
        return was !== undefined && was !== position.top;
      })
    ) {
      const moveEasing = roleEasing("move");
      // Only an element on the page can move before the eyes: the shown elements,
      // in the feed's order.
      const shown = [...scrollNode.querySelectorAll<HTMLElement>("[data-feed-grid-item-slug]")]
        .map((node) => ({ node, index: Number(node.dataset.feedGridItemIndex) }))
        .sort((first, second) => first.index - second.index);
      // An element that changed its column means the feed was laid out anew in
      // spite of the memory: it stands at once, like any new view (SPEC_GRID.md,
      // «Форма ленты»). Asked once, when the first shown element has moved.
      let kept: boolean | null = null;
      let moving = 0;
      for (const { node, index } of shown) {
        if (moving >= ELEMENT_MOVE_LIMIT) break;
        const position = layout.positions[index];
        if (position === undefined) continue;
        const was = rememberedPositionAt(previous, columns, elements, index)?.top;
        if (was === undefined || was === position.top) continue;
        kept ??= columnsKept(previous, columns, elements, layout);
        if (!kept) break;
        if (typeof node.animate !== "function") continue;
        moving += 1;
        node.animate(
          [
            { transform: `translate3d(${position.left}px, ${was}px, 0)` },
            { transform: `translate3d(${position.left}px, ${position.top}px, 0)` },
          ],
          { duration: moveMs, easing: moveEasing },
        );
      }
    }
    columnMemoryRef.current = {
      routeKey: routeSnapshotReady ? routeKey : null,
      parentWidth,
      layoutGap,
      show,
      parts: textParts,
      elements,
      layout,
      wordWidths: wordWidthsMap,
      exact: allCurrentGenerationDeterministic,
    };
  }, [allCurrentGenerationDeterministic, elements, columns, layout, layoutGap, layoutMovesSmoothly, parentWidth, routeKey, routeSnapshotReady, show, textParts, wordWidthsMap]);

  useEffect(() => {
    onColumnCountChange?.(layout.columnCount);
  }, [layout.columnCount, onColumnCountChange]);

  // By the positions, not by the layout object: a layout made anew whose
  // elements did not move keeps its array of positions.
  const { positions: layoutPositions, totalHeight: layoutTotalHeight } = layout;
  const visibilityIndex = useMemo(
    () => createVisibilityIndex({ positions: layoutPositions, totalHeight: layoutTotalHeight }),
    [layoutPositions, layoutTotalHeight],
  );
  const scrollReadinessWindows = useMemo(
    () => computeFeedScrollReadinessWindows({
      viewportHeight,
      scrollVelocityPxMs: feedScrollSignal.scrollVelocityPxMs,
      scrollDirection: feedScrollSignal.scrollDirection,
      visibleItemCount: 0,
    }),
    [
      feedScrollSignal.scrollDirection,
      feedScrollSignal.scrollVelocityPxMs,
      viewportHeight,
    ],
  );

  // The render window's edge ahead of the scroll, held while the scroll keeps
  // its direction (heldRenderOverscan). A page added to the end keeps it;
  // another view or a changed element among those laid out drops it
  // (carriedRenderEdgeHold).
  const renderEdgeHoldScope = useMemo<RenderEdgeHoldScope>(
    () => ({ view: layoutViewKey, signature: feedSignature }),
    [feedSignature, layoutViewKey],
  );
  const renderEdgeHoldRef = useRef<{ scope: RenderEdgeHoldScope; hold: RenderEdgeHold | null }>({ scope: renderEdgeHoldScope, hold: null });
  // The direction the scroll last went: only a reversal changes the hold. A
  // sample that did not move (idle) keeps it either way, and a callback made
  // anew at every pause between two frames of scroll would render the feed
  // again for nothing.
  const holdTravelRef = useRef<"forward" | "backward">("forward");
  if (feedScrollSignal.scrollDirection !== "idle") holdTravelRef.current = feedScrollSignal.scrollDirection;
  const scrollsBackward = holdTravelRef.current === "backward";

  // Visible-items computation callback for useGridScroll. Closes over the
  // current visibility index. When layout changes, identity of the callback
  // changes, triggering an immediate recompute in useGridScroll.
  const getVisibleItems = useCallback(
    (scrollTop: number): MasonryPosition[] => {
      if (viewportHeight <= 0) return [];
      const overscan = heldRenderOverscan({
        hold: carriedRenderEdgeHold(renderEdgeHoldRef.current, renderEdgeHoldScope),
        scrollTop,
        viewportHeight,
        beforePx: scrollReadinessWindows.renderBeforePx,
        afterPx: scrollReadinessWindows.renderAfterPx,
        direction: scrollsBackward ? "backward" : "forward",
      });
      renderEdgeHoldRef.current = { scope: renderEdgeHoldScope, hold: overscan.hold };
      return getVisibleItemsFromIndex(
        visibilityIndex,
        scrollTop,
        viewportHeight,
        overscan.beforePx,
        overscan.afterPx,
      );
    },
    [
      renderEdgeHoldScope,
      scrollsBackward,
      scrollReadinessWindows.renderAfterPx,
      scrollReadinessWindows.renderBeforePx,
      visibilityIndex,
      viewportHeight,
    ],
  );

  const getEmergencyVisibleItems = useCallback(
    (scrollTop: number): MasonryPosition[] => {
      if (viewportHeight <= 0) return [];
      return getVisibleItemsFromIndex(
        visibilityIndex,
        scrollTop,
        viewportHeight,
        EMERGENCY_RENDER_OVERSCAN_PX,
        EMERGENCY_RENDER_OVERSCAN_PX,
      );
    },
    [visibilityIndex, viewportHeight],
  );

  const landAtFeedEdge = (scrollTop: number) => {
    const scrollNode = parentRef.current;
    if (!scrollNode || Math.abs(scrollNode.scrollTop - scrollTop) <= 0.5) return;
    scrollNode.scrollTop = scrollTop;
    latestScrollTopRef.current = scrollNode.scrollTop;
    // A jump has no speed and no direction: measured from where it began it
    // would be the fastest scroll there is, with the widest window.
    scrollSignalSampleRef.current = {
      scrollTop: scrollNode.scrollTop,
      timeMs: performance.now(),
      scrollVelocityPxMs: 0,
      isFastScrolling: false,
    };
    renderEdgeHoldRef.current = { scope: renderEdgeHoldScope, hold: null };
    // The keyboard's focus stays on its element and does not call the feed back.
    arrowWalkScrollRef.current = null;
    suppressedFocusedScrollSlugRef.current = focusedSlug;
    scrollNode.dispatchEvent(new Event("scroll"));
  };
  const { stagedScrollTop, jumpTo: jumpToFeedEdge, cancelJump: cancelFeedEdgeJump } = useFeedEdgeJump({
    endScrollTop: feedEndScrollTop(layout, viewportHeight, gridTopInset),
    // «Settled» of a list whose widths are not asked for yet is the list before.
    laidOut: allElementsHaveExactHeights
      || (wordMetricsSettled && wordMetricsLedgerRef.current?.elements === elements),
    hasMoreElements,
    loadingMoreElements,
    onLoadMoreElements,
    land: landAtFeedEdge,
  });

  const visibleItems = useGridScroll(parentRef, {
    getVisibleItems,
    getEmergencyVisibleItems,
    resetKey: generationKey,
    viewportHeight,
    stagedScrollTop,
  });
  mountedItemsRef.current = visibleItems;

  const maxVisibleIndex = useMemo(
    () => visibleItems.reduce((max, item) => Math.max(max, item.index), -1),
    [visibleItems],
  );

  const targetCommittedEndIndex = useMemo(() => {
    if (elements.length === 0) return -1;
    const commitLookaheadElements = Math.max(
      scrollReadinessWindows.commitLookaheadElements,
      visibleItems.length * 2,
    );
    const baseEnd = maxVisibleIndex >= 0
      ? maxVisibleIndex + commitLookaheadElements
      : INITIAL_COMMIT_ELEMENTS - 1;
    return Math.min(elements.length - 1, baseEnd);
  }, [
    elements.length,
    maxVisibleIndex,
    scrollReadinessWindows.commitLookaheadElements,
    visibleItems.length,
  ]);

  heightDriftAuditInputRef.current = {
    canMeasure:
      heightDriftAuditMode &&
      wordMetricsSettled &&
      targetCommittedEndIndex >= 0 &&
      renderReadyElementIds.size > 0,
    elements,
    positions: layout.positions,
    visibleItems,
    scrollTop,
    viewportHeight,
    targetEndIndex: targetCommittedEndIndex,
  };
  useEffect(() => {
    const canMeasure = heightDriftAuditInputRef.current?.canMeasure ?? false;
    if (!heightDriftAuditMode || typeof window === "undefined" || !canMeasure) {
      if (typeof window !== "undefined") {
        delete window.__MINE_REQUEST_HEIGHT_DRIFT_AUDIT__;
      }
      return;
    }
    window.__MINE_REQUEST_HEIGHT_DRIFT_AUDIT__ = () => {
      const input = heightDriftAuditInputRef.current;
      if (!input?.canMeasure) return;
      setHeightDriftAuditBatch(
        collectViewportFirstMeasurementBatch({
          elements: input.elements,
          positions: input.positions,
          visibleItems: input.visibleItems,
          measuredElementIds: new Set<number>(),
          scrollTop: input.scrollTop,
          viewportHeight: input.viewportHeight,
          targetEndIndex: input.targetEndIndex,
          batchSize: MEASUREMENT_BATCH_SIZE,
        }),
      );
    };
    return () => {
      delete window.__MINE_REQUEST_HEIGHT_DRIFT_AUDIT__;
    };
  }, [
    heightDriftAuditMode,
    renderReadyElementIds.size,
    targetCommittedEndIndex,
    wordMetricsSettled,
    wordWidthsMap.size,
  ]);

  const showEmptyChannelPlaceholder = Boolean(
    !onEverything &&
    routeSnapshotReady &&
    elements.length === 0,
  );
  // Everything with nothing in it is a new space, not an empty filter: it is
  // the first screen a new user sees and the only place the clipper can be
  // introduced. See SPEC_ONBOARDING.md О14.
  const showEmptySpaceOnboarding = Boolean(
    onEverything &&
    routeSnapshotReady &&
    elements.length === 0 &&
    !firstIndexProgress &&
    !vaultIndexing &&
    spaceOnboardingOwed === true &&
    onInstallClipper,
  );
  // The space had elements and they are all gone: an empty feed, not a new space.
  const showEmptyFeedPlaceholder = Boolean(
    onEverything &&
    routeSnapshotReady &&
    elements.length === 0 &&
    !firstIndexProgress &&
    spaceOnboardingOwed === false,
  );

  useLayoutEffect(() => {
    const scrollNode = parentRef.current;
    const previous = scrollAnchorSnapshotRef.current;

    if (
      scrollNode &&
      previous &&
      previous.routeKey === routeKey &&
      Math.abs(previous.parentWidth - parentWidth) <= 0.5 &&
      viewportHeight > 0 &&
      // At the very top of the feed, do not anchor: a head insert must reveal the
      // new elements. Anchoring the old first element here (a batch insert of
      // >= columnCount elements) fixes it in place and hides the fresh rows above
      // the viewport. Away from the top this guard is inactive and
      // anchoring keeps the first visible element fixed when content above it moves.
      latestScrollTopRef.current > TOP_OF_FEED_SCROLL_EPSILON_PX &&
      // The layout object is a new one whenever the layout is made anew
      // (elements added/removed, an element's height changed after a preview
      // upgrade, word widths arrived). Re-anchoring on every layout made — not
      // just removals — keeps the first visible element fixed when content above
      // the viewport grows or shrinks. When nothing above shifted, the anchor
      // resolves to the current scrollTop and the apply step below is a no-op.
      previous.layout !== layout
    ) {
      const scrollTopNow = latestScrollTopRef.current;
      const viewportNow = scrollNode.clientHeight || viewportHeight;
      // The anchor is an element on screen whenever one of them is still in the
      // feed: every such element comes before any element off screen. Only without
      // one is the whole previous layout read.
      const onScreen = getVisibleItemsFromIndex(
        previous.visibility,
        scrollTopNow - gridTopInset,
        viewportNow,
        0,
        0,
      ).sort((first, second) => first.index - second.index);
      const anchor = findViewportPreservationAnchor(
        onScreen,
        previous.elements,
        elementsBySlug,
        scrollTopNow,
        viewportNow,
        gridTopInset,
      ) ?? findViewportPreservationAnchor(
        previous.positions,
        previous.elements,
        elementsBySlug,
        scrollTopNow,
        viewportNow,
        gridTopInset,
      );
      if (anchor) {
        pendingScrollAnchorRef.current = { routeKey, anchor };
      }
    }

    const pending = pendingScrollAnchorRef.current;
    if (scrollNode && pending) {
      if (pending.routeKey !== routeKey) {
        pendingScrollAnchorRef.current = null;
      } else {
        const nextPosition = findPositionForSlug(layout.positions, elements, pending.anchor.slug, pending.anchor.place);
        if (!nextPosition) {
          pendingScrollAnchorRef.current = null;
        } else if (renderReadyElementIds.has(elements[nextPosition.index]?.id ?? -1)) {
          const nextScrollTop = clampedScrollTopForAnchor(
            layout,
            scrollNode.clientHeight || viewportHeight,
            nextPosition,
            pending.anchor,
            gridTopInset,
          );
          pendingScrollAnchorRef.current = null;
          suppressedFocusedScrollSlugRef.current = focusedSlug;
          if (Math.abs(scrollNode.scrollTop - nextScrollTop) > 0.5) {
            scrollNode.scrollTop = nextScrollTop;
            latestScrollTopRef.current = nextScrollTop;
            setScrollTop(nextScrollTop);
            scrollNode.dispatchEvent(new Event("scroll"));
          }
        }
      }
    }

    scrollAnchorSnapshotRef.current = {
      routeKey,
      parentWidth,
      elements,
      positions: layout.positions,
      layout,
      visibility: visibilityIndex,
    };
  }, [
    elements,
    elementsBySlug,
    routeKey,
    focusedSlug,
    layout,
    parentWidth,
    renderReadyElementIds,
    viewportHeight,
    visibilityIndex,
  ]);

  // Where the feed stands, for the tab's memory. The reader works from the
  // latest geometry whenever the caller asks, so no anchor is computed per
  // scroll frame.
  const scrollPositionInputRef = useRef({ positions: layout.positions, elements, gridTopInset });
  scrollPositionInputRef.current = { positions: layout.positions, elements, gridTopInset };
  const readScrollPosition = useCallback((): TabScrollAnchor | null => {
    const scrollTopNow = latestScrollTopRef.current;
    if (scrollTopNow <= TOP_OF_FEED_SCROLL_EPSILON_PX) return null;
    const input = scrollPositionInputRef.current;
    const anchor = findFirstElementAtOrBelowTop(input.positions, input.elements, scrollTopNow, input.gridTopInset);
    return anchor ? { slug: anchor.slug, offset_px: anchor.offsetTop } : null;
  }, []);
  const onScrollPositionChangeRef = useRef(onScrollPositionChange);
  onScrollPositionChangeRef.current = onScrollPositionChange;
  useEffect(() => {
    onScrollPositionChangeRef.current?.(readScrollPosition);
  }, [elements, layout.positions, readScrollPosition, scrollTop]);

  // A restored tab returns to its element (SPEC_TABS.md, В40). It waits until
  // the element and every element above it have their height, so the elements above
  // do not move it again, then scrolls once for this request.
  const handledScrollRestoreRef = useRef<TabScrollAnchor | null>(null);
  const onScrollAnchorRestoredRef = useRef(onScrollAnchorRestored);
  onScrollAnchorRestoredRef.current = onScrollAnchorRestored;
  useLayoutEffect(() => {
    const request = restoreScrollAnchor;
    const scrollNode = parentRef.current;
    if (!request || handledScrollRestoreRef.current === request || !scrollNode || viewportHeight <= 0) {
      return;
    }
    const position = findPositionForSlug(layout.positions, elements, request.slug);
    if (!position || committedEndIndex < position.index) return;
    handledScrollRestoreRef.current = request;
    const nextScrollTop = clampedScrollTopForAnchor(
      layout,
      scrollNode.clientHeight || viewportHeight,
      position,
      { slug: request.slug, offsetTop: request.offset_px },
      gridTopInset,
    );
    if (Math.abs(scrollNode.scrollTop - nextScrollTop) > 0.5) {
      scrollNode.scrollTop = nextScrollTop;
      latestScrollTopRef.current = nextScrollTop;
      setScrollTop(nextScrollTop);
      scrollNode.dispatchEvent(new Event("scroll"));
    }
    onScrollAnchorRestoredRef.current?.();
  }, [elements, committedEndIndex, gridTopInset, layout, restoreScrollAnchor, viewportHeight]);

  // Priority zone — elements in this range get eager image loading.
  const priorityZones = useMemo(() => {
    const zones = [{
      start: Math.max(0, scrollTop - scrollReadinessWindows.priorityBeforePx),
      end: scrollTop + viewportHeight + scrollReadinessWindows.priorityAfterPx,
    }];
    // The screen the feed is about to stand at loads its pictures already.
    if (stagedScrollTop !== null) zones.push({ start: stagedScrollTop, end: stagedScrollTop + viewportHeight });
    return zones;
  }, [
    scrollReadinessWindows.priorityAfterPx,
    scrollReadinessWindows.priorityBeforePx,
    scrollTop,
    stagedScrollTop,
    viewportHeight,
  ]);

  // The diagnostics object lives as long as the feed does. The parts the
  // effects below publish (layout, viewport, height drift) stay on it when the
  // scroll signal replaces the rest.
  useEffect(() => {
    return () => {
      delete window.__MINE_FEED_SCROLL_DEBUG__;
    };
  }, []);

  useEffect(() => {
    const previous = window.__MINE_FEED_SCROLL_DEBUG__;
    window.__MINE_FEED_SCROLL_DEBUG__ = {
      layoutGenerationKey: generationKey,
      scrollDirection: feedScrollSignal.scrollDirection,
      scrollVelocityPxMs: feedScrollSignal.scrollVelocityPxMs,
      isFastScrolling: feedScrollSignal.isFastScrolling,
      mountedGridItems: visibleItems.length,
      renderWindowPx: windowByDirection(
        feedScrollSignal.scrollDirection,
        scrollReadinessWindows.renderBeforePx,
        scrollReadinessWindows.renderAfterPx,
      ),
      priorityWindowPx: windowByDirection(
        feedScrollSignal.scrollDirection,
        scrollReadinessWindows.priorityBeforePx,
        scrollReadinessWindows.priorityAfterPx,
      ),
      layout: previous?.layout,
      viewport: previous?.viewport,
      heightDrift: heightDriftReportRef.current ?? previous?.heightDrift,
    };
  }, [
    feedScrollSignal.isFastScrolling,
    feedScrollSignal.scrollDirection,
    feedScrollSignal.scrollVelocityPxMs,
    generationKey,
    scrollReadinessWindows,
    visibleItems.length,
  ]);

  const layoutReadinessDiagnostics = useMemo(
    () => createGridLayoutReadinessDiagnostics({
      layoutGenerationKey: generationKey,
      elements,
      visibleItems,
      measuredElementIds: renderReadyElementIds,
      committedEndIndex,
      targetCommittedEndIndex,
      maxVisibleIndex,
      scrollTop,
      viewportHeight,
      measurementBatchSize: heightDriftAuditBatch.length,
    }),
    [
      elements,
      committedEndIndex,
      generationKey,
      heightDriftAuditBatch.length,
      maxVisibleIndex,
      renderReadyElementIds,
      scrollTop,
      targetCommittedEndIndex,
      viewportHeight,
      visibleItems,
    ],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const debug = window.__MINE_FEED_SCROLL_DEBUG__;
    if (debug) {
      debug.layout = layoutReadinessDiagnostics;
    }
  }, [layoutReadinessDiagnostics]);

  const publishViewportPaintDiagnostics = useCallback(() => {
    if (typeof window === "undefined") return;
    const scrollNode = parentRef.current;
    if (!scrollNode) return;

    const diagnostics = createGridViewportPaintDiagnostics({
      layoutGenerationKey: generationKey,
      positions: layout.positions,
      visibleItemCount: visibleItems.length,
      scrollTop: scrollNode.scrollTop,
      viewportHeight: scrollNode.clientHeight || viewportHeight,
      layoutTotalHeight: layout.totalHeight,
      scrollNode,
      visibility: visibilityIndex,
    });

    const debug = window.__MINE_FEED_SCROLL_DEBUG__;
    if (debug) {
      debug.viewport = diagnostics;
    }

    if (!diagnostics.blankViewportRisk) {
      if (diagnostics.reason === "ok") {
        lastViewportBlankWarningRef.current = null;
      }
      return;
    }

    const signature = [
      diagnostics.layoutGenerationKey,
      Math.round(diagnostics.scrollTop),
      diagnostics.viewportHeight,
      diagnostics.layoutViewportPositionCount,
      diagnostics.visibleItemCount,
      diagnostics.mountedDomItemCount,
    ].join(":");
    if (lastViewportBlankWarningRef.current === signature) return;
    lastViewportBlankWarningRef.current = signature;

    if (import.meta.env.DEV) {
      console.warn("[Mine/Grid] blank viewport risk", diagnostics);
    }
  }, [
    generationKey,
    layout.positions,
    layout.totalHeight,
    viewportHeight,
    visibilityIndex,
    visibleItems.length,
  ]);

  useLayoutEffect(() => {
    publishViewportPaintDiagnostics();
  }, [publishViewportPaintDiagnostics]);

  useEffect(() => {
    const scrollNode = parentRef.current;
    if (!scrollNode) return;
    scrollNode.addEventListener("scroll", publishViewportPaintDiagnostics, { passive: true });
    return () => {
      scrollNode.removeEventListener("scroll", publishViewportPaintDiagnostics);
    };
  }, [publishViewportPaintDiagnostics]);

  useEffect(() => {
    suppressedFocusedScrollSlugRef.current = null;
    sidebarReturnSlugRef.current = null;
    arrowWalkScrollRef.current = null;
    cancelFeedEdgeJump();
    setFocusedSlug(null);
    setFeedInteractionMode("pointer");
    setPinnedActionMenuSlug(null);
    setSelectedSlugs(new Set());
    setSelectingAll(false);
    setMarqueeSelection(null);
  }, [cancelFeedEdgeJump, routeKey]);

  useEffect(() => {
    if (focusedSlug && !elementsBySlug.has(focusedSlug)) {
      suppressedFocusedScrollSlugRef.current = null;
      setFocusedSlug(null);
    }
    if (pinnedActionMenuSlug && !elementsBySlug.has(pinnedActionMenuSlug)) {
      setPinnedActionMenuSlug(null);
    }
    setSelectedSlugs((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const slug of current) {
        if (elementsBySlug.has(slug)) {
          next.add(slug);
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [elementsBySlug, focusedSlug, pinnedActionMenuSlug]);

  useEffect(() => {
    if (!restoreFocusSlug || restoreFocusSequence <= lastRestoreFocusSequenceRef.current) {
      return;
    }
    lastRestoreFocusSequenceRef.current = restoreFocusSequence;
    // The closed element takes the keyboard's focus back only while the feed is
    // worked with the keyboard: an element opened and closed with the pointer
    // lands unlit (user's decision of 26.10.2026).
    if (feedInteractionMode !== "keyboard") return;
    if (elementsBySlug.has(restoreFocusSlug)) {
      setFocusedSlug(restoreFocusSlug);
    }
  }, [elementsBySlug, feedInteractionMode, restoreFocusSequence, restoreFocusSlug]);

  useEffect(() => {
    if (feedInteractionMode !== "keyboard") return;
    if (!focusedSlug) return;
    if (pendingScrollAnchorRef.current) return;
    if (suppressedFocusedScrollSlugRef.current) {
      if (suppressedFocusedScrollSlugRef.current === focusedSlug) return;
      suppressedFocusedScrollSlugRef.current = null;
    }
    const scrollNode = parentRef.current;
    if (!scrollNode) return;
    const position = findPositionForSlug(layout.positions, elements, focusedSlug);
    if (!position) return;
    // An arrow's step scrolls to the viewport it chose, also while the last
    // step's scroll is still on its way: the newer one takes over from where
    // the feed stands. A held arrow's step lands at once: the key repeats
    // faster than a smooth scroll ends (SPEC_KEYBOARD.md, «Feed»).
    const walk = arrowWalkScrollRef.current;
    if (walk && arrowWalkViewportTop(walk, focusedSlug, position, scrollNode.scrollTop) === walk.to) {
      const walkFrame = requestAnimationFrame(() => {
        if (pendingScrollAnchorRef.current) return;
        if (arrowWalkScrollRef.current !== walk) return;
        scrollToArrowWalk(scrollNode, walk);
      });
      return () => cancelAnimationFrame(walkFrame);
    }
    const scheduledScrollTop = scrollNode.scrollTop;
    const rafId = requestAnimationFrame(() => {
      if (pendingScrollAnchorRef.current) return;
      if (Math.abs(scrollNode.scrollTop - scheduledScrollTop) > 0.5) return;
      if (suppressedFocusedScrollSlugRef.current) {
        if (suppressedFocusedScrollSlugRef.current === focusedSlug) return;
        suppressedFocusedScrollSlugRef.current = null;
      }
      scrollPositionIntoView(scrollNode, position, gridTopInset);
    });
    return () => cancelAnimationFrame(rafId);
    // By the layout object, a new one whenever the layout is made anew.
  }, [elements, feedInteractionMode, focusedSlug, layout]);

  const handleGridItemPointerMove = useCallback((
    slug: string,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const nextPointerPosition = feedPointerPosition(event);
    const blockedPointerPosition = blockedPointerPositionRef.current;
    lastPointerPositionRef.current = nextPointerPosition;

    if (isSameFeedPointerPosition(blockedPointerPosition, nextPointerPosition)) {
      return;
    }

    if (
      feedInteractionMode === "keyboard" &&
      !blockedPointerPosition &&
      isStationaryFeedPointerMove(event)
    ) {
      blockedPointerPositionRef.current = nextPointerPosition;
      return;
    }

    blockedPointerPositionRef.current = null;
    setFeedInteractionMode("pointer");
    setFocusedSlug(slug);
  }, [feedInteractionMode]);

  /** The live element under the pointer, as the hover-intent target key. */
  const intentTargetAt = useCallback((target: EventTarget | null): string | null => {
    if (!(target instanceof Element)) return null;
    const item = target.closest<HTMLElement>('[data-feed-grid-item-live="true"]');
    const slug = item?.dataset.feedGridItemSlug;
    const id = slug ? elementsBySlugRef.current.get(slug)?.id : undefined;
    return id === undefined ? null : String(id);
  }, []);

  const handleIntentPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    elementIntent.move(intentTargetAt(event.target), event.clientX, event.clientY);
  }, [elementIntent, intentTargetAt]);

  const handleIntentPointerLeave = useCallback(() => {
    elementIntent.leave();
  }, [elementIntent]);

  const handleElementMenuOpenChange = useCallback((slug: string, open: boolean) => {
    elementIntent.suspend("menu", open);
    onElementMenuOpenChange?.(slug, open);
  }, [elementIntent, onElementMenuOpenChange]);

  const handleKeyboardActionMenuOpenChange = useCallback((slug: string, open: boolean) => {
    setPinnedActionMenuSlug((current) => {
      if (open) return slug;
      return current === slug ? null : current;
    });
    onElementMenuOpenChange?.(slug, open);
  }, [onElementMenuOpenChange]);

  const clearSelection = useCallback(() => {
    setSelectingAll(false);
    setSelectedSlugs(new Set());
    setMarqueeSelection(null);
  }, []);

  // Without a selection the list is the same empty one: a change of the feed
  // then reaches no element through it.
  const selectedElements = useMemo(
    () => (selectedSlugs.size === 0 ? NO_SELECTED_ELEMENTS : elements.filter((element) => selectedSlugs.has(element.slug))),
    [elements, selectedSlugs],
  );

  /// Every `Delete` of the selection comes here: the selection bar's button,
  /// the ⌘K menu, the right-click menu and Backspace (SPEC_GROUP_SELECTION.md,
  /// «Точки входа»). One selected element opens its own `Delete element?`,
  /// as the element's `Delete` does; the selection clears itself once the element
  /// leaves the feed. Two or more open the one group delete window.
  const requestDeleteSelection = useCallback(() => {
    const slugs = selectedElements.map((element) => element.slug);
    const [only, ...rest] = slugs;
    if (only === undefined) return;
    if (rest.length === 0) {
      onRequestDelete(only);
      return;
    }
    deleteSelectionSequenceRef.current += 1;
    setDeleteSelection({
      request: { slugs, sequence: deleteSelectionSequenceRef.current },
      open: true,
    });
  }, [onRequestDelete, selectedElements]);

  useEffect(() => {
    if (selectedSlugs.size > 0) {
      onGroupSelectionStart?.();
    }
  }, [onGroupSelectionStart, selectedSlugs.size]);

  useEffect(() => {
    if (!detailOpen) return;
    clearSelection();
  }, [clearSelection, detailOpen]);

  const toggleSelectedSlug = useCallback((slug: string) => {
    setSelectingAll(false);
    setSelectedSlugs((current) => {
      const next = new Set(current);
      if (next.has(slug)) {
        next.delete(slug);
      } else {
        next.add(slug);
      }
      return next;
    });
  }, []);

  const handleElementClick = useCallback((element: LightElement) => {
    clearSelection();
    onElementClick(element);
  }, [clearSelection, onElementClick]);

  // A grid that goes away takes its way back from the sidebar and its selection
  // with it. Its bar entries leave with it by `useBarCommands`.
  useEffect(() => () => {
    onKeyboardFocusReturnChange?.(null);
    onSelectionChange?.(false);
  }, [onKeyboardFocusReturnChange, onSelectionChange]);

  const handleModifiedElementClick = useCallback((
    element: LightElement,
    event: ReactMouseEvent<HTMLDivElement>,
  ): boolean => {
    // In a tab ⌘ opens the element in a new tab, ⇧⌘ in a new window, and the
    // selection stays as it is; ⇧ selects (В82, user's decision of 02.12.2026,
    // which replaced ⌘ selecting of 06.11.2026).
    if (event.metaKey && onOpenElementElsewhere) {
      event.preventDefault();
      event.stopPropagation();
      onOpenElementElsewhere(element, event.shiftKey);
      return true;
    }
    if (event.metaKey || event.shiftKey || selectedSlugs.size > 0) {
      event.preventDefault();
      event.stopPropagation();
      toggleSelectedSlug(element.slug);
      setFeedInteractionMode("pointer");
      setFocusedSlug(element.slug);
      return true;
    }

    return false;
  }, [onOpenElementElsewhere, selectedSlugs.size, toggleSelectedSlug]);

  const marqueeRect = useMemo(
    () => marqueeSelection?.active
      ? rectFromPoints(marqueeSelection.start, marqueeSelection.current)
      : null,
    [marqueeSelection],
  );


  const applyMarqueeSelection = useCallback((selection: MarqueeSelection) => {
    // Nothing to add to the whole feed.
    if (selection.added && selectingAll) return;
    const rect = rectFromPoints(selection.start, selection.current);
    const kept = selection.added ? [...selection.added].filter((slug) => elementsBySlug.has(slug)) : [];
    setSelectingAll(false);
    setSelectedSlugs(new Set([
      ...kept,
      ...findMarqueeSelectionSlugs(
        layout.positions,
        elements,
        rect,
        renderReadyElementIds,
      ),
    ]));
  }, [elements, elementsBySlug, layout.positions, renderReadyElementIds, selectingAll]);

  // With Shift the marquee starts anywhere, over an element too
  // (SPEC_GROUP_SELECTION.md, «Marquee With Shift»). Heard on the way down: an
  // element's buttons keep their presses from the feed. The press alone changes
  // nothing and captures nothing, so without a drag it is still Shift+click.
  const marqueeClickRef = useRef(false);
  const handleShiftPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    marqueeClickRef.current = false;
    if (!isShiftMarqueePress(event)) return;
    const start = layoutPointFromPointerEvent(event.currentTarget, event);
    if (!start) return;
    marqueePointerClientRef.current = { x: event.clientX, y: event.clientY };
    setMarqueeSelection({
      pointerId: event.pointerId,
      start,
      current: start,
      active: false,
      added: selectedSlugs,
    });
  }, [selectedSlugs]);

  // WebKit's own answer to the press would stretch a text selection or scroll
  // the feed beside the marquee's autoscroll. An element still takes the focus
  // from it by hand (src/lib/elementPressScroll.ts).
  const handleShiftMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (isShiftMarqueePress(event)) event.preventDefault();
  }, []);

  /** The click of a Shift marquee's release belongs to nothing under it. A
   *  click of a key (`detail` 0) is no release. */
  const handleMarqueeClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!marqueeClickRef.current || event.detail === 0) return;
    marqueeClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleGridPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      !isEmptyGridPointerTarget(event.target)
    ) {
      return;
    }

    const start = layoutPointFromPointerEvent(event.currentTarget, event);
    if (!start) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    marqueePointerClientRef.current = { x: event.clientX, y: event.clientY };
    setMarqueeSelection({
      pointerId: event.pointerId,
      start,
      current: start,
      active: false,
      added: null,
    });
    setFeedInteractionMode("pointer");
    setFocusedSlug(null);
  }, []);

  const handleGridPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!marqueeSelection || marqueeSelection.pointerId !== event.pointerId) return;
    // A Shift press not yet a drag captures nothing: let go outside the feed,
    // it is over by the next move.
    if (marqueeSelection.added && !marqueeSelection.active && event.buttons === 0) {
      marqueePointerClientRef.current = null;
      setMarqueeSelection(null);
      return;
    }
    const current = layoutPointFromPointerEvent(event.currentTarget, event);
    if (!current) return;

    event.preventDefault();
    marqueePointerClientRef.current = { x: event.clientX, y: event.clientY };
    const next = {
      ...marqueeSelection,
      current,
      active: marqueeSelection.active || marqueeIsActive(marqueeSelection.start, current),
    };
    setMarqueeSelection(next);
    if (next.active) {
      if (next.added && !marqueeSelection.active) {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setFeedInteractionMode("pointer");
        setFocusedSlug(null);
      }
      applyMarqueeSelection(next);
    }
  }, [applyMarqueeSelection, marqueeSelection]);

  const finishMarqueeSelection = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!marqueeSelection || marqueeSelection.pointerId !== event.pointerId) return;
    event.preventDefault();
    if (marqueeSelection.active) {
      marqueeClickRef.current = marqueeSelection.added !== null;
      applyMarqueeSelection(marqueeSelection);
    } else if (!marqueeSelection.added) {
      clearSelection();
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    marqueePointerClientRef.current = null;
    setMarqueeSelection(null);
  }, [applyMarqueeSelection, clearSelection, marqueeSelection]);

  // A held marquee drag at the scrollport edge pulls the feed. Pointer events
  // stop arriving once the pointer stops moving, so the rectangle has to grow
  // from the scroll itself: each frame scrolls, then recomputes the layout
  // point from the unchanged client position and reselects. Selection is
  // recomputed inside the frame through refs, so the loop is not restarted by
  // the layout and readiness changes it causes.
  const applyMarqueeSelectionRef = useRef(applyMarqueeSelection);
  applyMarqueeSelectionRef.current = applyMarqueeSelection;
  const marqueeSelectionRef = useRef(marqueeSelection);
  marqueeSelectionRef.current = marqueeSelection;

  const marqueeAutoScrollActive = marqueeSelection?.active === true;

  useEffect(() => {
    if (!marqueeAutoScrollActive) return;
    const scrollNode = parentRef.current;
    if (!scrollNode) return;

    let frame = 0;
    let previousTimestamp: number | null = null;

    const step = (timestamp: number) => {
      frame = requestAnimationFrame(step);
      const elapsedMs = previousTimestamp === null ? 0 : timestamp - previousTimestamp;
      previousTimestamp = timestamp;
      if (elapsedMs <= 0) return;

      const pointer = marqueePointerClientRef.current;
      if (!pointer) return;

      const viewport = scrollNode.getBoundingClientRect();
      const velocity = marqueeAutoScrollVelocity(pointer.y, viewport.top, viewport.bottom);
      if (velocity === 0) return;

      const maxScrollTop = Math.max(0, scrollNode.scrollHeight - scrollNode.clientHeight);
      const previousScrollTop = scrollNode.scrollTop;
      const nextScrollTop = Math.min(
        maxScrollTop,
        Math.max(0, previousScrollTop + (velocity * elapsedMs) / 1000),
      );
      if (nextScrollTop === previousScrollTop) return;

      scrollNode.scrollTop = nextScrollTop;

      const current = layoutPointFromClientPoint(scrollNode, pointer.x, pointer.y);
      if (!current) return;

      const selection = marqueeSelectionRef.current;
      if (!selection?.active) return;
      const next = { ...selection, current };
      marqueeSelectionRef.current = next;
      setMarqueeSelection(next);
      applyMarqueeSelectionRef.current(next);
    };

    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [marqueeAutoScrollActive]);

  // ── The feed's commands (SPEC_KEYBOARD.md, «Доступность команд») ────────
  // One function per command says whether its key acts where the keyboard
  // stands and gives the act. The keydown handler below runs that act; the
  // bottom bar shows the command's entry exactly while the act is there.

  /** The feed takes keys from this target: not from a field, a dialog or a
   *  menu over it. */
  const feedHearsKeys = useCallback((target: EventTarget | null) => (
    !keyboardNavigationDisabled
    && !isEditableKeyboardTarget(target)
    && !isOverlayKeyboardTarget(target)
  ), [keyboardNavigationDisabled]);

  /** ↕ ↔: the arrows walk the feed. */
  const navigateAvailable = useCallback((target: EventTarget | null) => (
    elements.length > 0 && feedHearsKeys(target)
  ), [elements.length, feedHearsKeys]);

  /** ↵ opens the element under the keyboard's focus. Keyboard focus only: the
   *  pointer's passing over an element also sets `focusedSlug`, and the entry
   *  would offer an element no focus ring explains. A selection makes ↵ its own. */
  const openFocusedAction = useCallback((target: EventTarget | null): CommandAct | null => {
    if (!feedHearsKeys(target) || selectedSlugs.size > 0) return null;
    if (feedInteractionMode !== "keyboard" || !focusedSlug) return null;
    const element = elementsBySlug.get(focusedSlug);
    if (!element) return null;
    return () => handleElementClick(element);
  }, [elementsBySlug, feedHearsKeys, feedInteractionMode, focusedSlug, handleElementClick, selectedSlugs.size]);

  /** ⌘K opens the menu of the element under the keyboard's focus, or the
   *  selection's menu from it. The menu opens at the element, so the element
   *  must be live and on screen in the viewport `viewportTop` starts. A text
   *  field or a dialog keeps the chord; the element's own menu does not: ⌘K in
   *  it closes it again (SPEC_AUDIT_FIXES.md, Г4.2). */
  const elementMenuAction = useCallback((
    target: EventTarget | null,
    viewportTop: number,
    viewportSpan: number,
  ): CommandAct | null => {
    if (keyboardNavigationDisabled || isEditableKeyboardTarget(target) || isDialogKeyboardTarget(target)) return null;
    if (feedInteractionMode !== "keyboard" || !focusedSlug) return null;
    const focusedPosition = findPositionForSlug(layout.positions, elements, focusedSlug);
    const focusedElement = focusedPosition ? elements[focusedPosition.index] : null;
    if (
      !focusedPosition
      || !focusedElement
      || !renderReadyElementIds.has(focusedElement.id)
      || !isPositionVisibleInViewport(focusedPosition, viewportTop, viewportSpan, gridTopInset)
    ) {
      return null;
    }
    const slug = focusedSlug;
    if (selectedSlugs.size > 0) {
      return () => setSelectionBatchMenuRequest((current) => ({ slug, sequence: (current?.sequence ?? 0) + 1 }));
    }
    return () => setActionMenuRequest((current) => ({ slug, sequence: (current?.sequence ?? 0) + 1 }));
  }, [
    elements,
    feedInteractionMode,
    focusedSlug,
    gridTopInset,
    keyboardNavigationDisabled,
    layout.positions,
    renderReadyElementIds,
    selectedSlugs.size,
  ]);

  // ⌘A comes from the Edit menu, which has its keys first (`editMenu.ts`).
  useEffect(() => registerSelectAll((target) => {
    if (!navigateAvailable(target)) return false;
    setSelectingAll(true);
    return true;
  }), [navigateAvailable]);

  useEffect(() => {
    if (!selectingAll) return;
    setSelectedSlugs(new Set(elements.map((element) => element.slug)));
    if (!hasMoreElements) {
      setSelectingAll(false);
    } else if (!loadingMoreElements) {
      onLoadMoreElements?.({ rest: true });
    }
  }, [elements, hasMoreElements, loadingMoreElements, onLoadMoreElements, selectingAll]);

  /** Escape clears the selection while there is one. */
  const clearSelectionAction = useCallback((target: EventTarget | null): CommandAct | null => (
    feedHearsKeys(target) && selectedSlugs.size > 0 ? () => clearSelection() : null
  ), [clearSelection, feedHearsKeys, selectedSlugs.size]);

  useEffect(() => {
    onSelectionChange?.(selectedSlugs.size > 0);
  }, [onSelectionChange, selectedSlugs.size]);

  const keyboardPlace = useKeyboardPlace();
  useBarCommands({
    navigate: referenceWhile(navigateAvailable(keyboardPlace.target)),
    "open-focused": offerOf(openFocusedAction(keyboardPlace.target)),
    "element-menu": offerOf(
      elementMenuAction(keyboardPlace.target, scrollTop, viewportHeight),
      { command: "open-menu" },
    ),
    "clear-selection": offerOf(clearSelectionAction(keyboardPlace.target)),
  });

  // How the focus comes back from the sidebar (SPEC_KEYBOARD.md, М4): to the element
  // it left on, or to the first visible one of a feed it has not been on. Reported
  // into a ref upward, so a layout change costs no render there.
  useEffect(() => {
    onKeyboardFocusReturnChange?.({
      take: () => {
        if (!routeSnapshotReady) return false;
        const remembered = sidebarReturnSlugRef.current;
        const scrollNode = parentRef.current;
        const slug = remembered !== null
          && isLiveSlug(layout.positions, elements, remembered, renderReadyElementIds)
          ? remembered
          : firstVisibleSlug(
              layout.positions,
              elements,
              scrollNode?.scrollTop ?? scrollTop,
              scrollNode?.clientHeight || viewportHeight,
              renderReadyElementIds,
              gridTopInset,
            );
        if (!slug) return false;
        sidebarReturnSlugRef.current = null;
        blockedPointerPositionRef.current = lastPointerPositionRef.current;
        setFeedInteractionMode("keyboard");
        setFocusedSlug(slug);
        return true;
      },
      release: () => {
        sidebarReturnSlugRef.current = null;
        setFeedInteractionMode("pointer");
      },
    });
  }, [
    elements,
    gridTopInset,
    layout.positions,
    onKeyboardFocusReturnChange,
    renderReadyElementIds,
    routeSnapshotReady,
    scrollTop,
    viewportHeight,
  ]);


  // Any other move of the focus ends the pair of sideways arrows: the pointer,
  // Escape, the sidebar, a new route (SPEC_KEYBOARD.md, «Feed»).
  useEffect(() => {
    if (horizontalStepRef.current?.to !== focusedSlug) {
      horizontalStepRef.current = null;
    }
  }, [focusedSlug]);

  // A hold ends with its key, with the window it was held in, or when the feed
  // stops taking keys (SPEC_ELEMENT_STATES.md, С8.5).
  useEffect(() => {
    if (keyboardNavigationDisabled) return;
    const release = () => setArrowHeld(false);
    const handleKeyUp = (event: KeyboardEvent) => {
      if (isGridArrowKey(event.key)) release();
    };
    window.addEventListener("keyup", handleKeyUp, { capture: true });
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keyup", handleKeyUp, { capture: true });
      window.removeEventListener("blur", release);
      release();
    };
  }, [keyboardNavigationDisabled]);

  // The wheel, the trackpad or the scroll bar move the feed off the walk's
  // way: the next step judges the focus by where the feed stands.
  useEffect(() => {
    const scrollNode = parentRef.current;
    if (!scrollNode) return;
    const leaveWalk = () => {
      arrowWalkScrollRef.current = null;
    };
    scrollNode.addEventListener("wheel", leaveWalk, { passive: true });
    scrollNode.addEventListener("pointerdown", leaveWalk);
    // A press also drops a jump that waits for the feed's rest. The wheel does
    // not: a flick's inertia sends it for a second after the fingers left.
    scrollNode.addEventListener("pointerdown", cancelFeedEdgeJump);
    return () => {
      scrollNode.removeEventListener("wheel", leaveWalk);
      scrollNode.removeEventListener("pointerdown", leaveWalk);
      scrollNode.removeEventListener("pointerdown", cancelFeedEdgeJump);
    };
  }, [cancelFeedEdgeJump]);

  // What takes the keys from the feed drops a jump that still waits.
  useEffect(() => {
    if (keyboardNavigationDisabled) cancelFeedEdgeJump();
  }, [cancelFeedEdgeJump, keyboardNavigationDisabled]);

  useEffect(() => {
    if (keyboardNavigationDisabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      // The menu answers the chord the registry holds at this keypress,
      // rebound or not (SPEC_AUDIT_FIXES.md, Ф11).
      const commandK = commandPressed("open-menu", event);
      const scrollNode = parentRef.current;
      const currentScrollTop = scrollNode?.scrollTop ?? scrollTop;
      const currentViewportHeight = scrollNode?.clientHeight || viewportHeight;

      if (commandK) {
        if (event.defaultPrevented) return;
        const act = elementMenuAction(event.target, currentScrollTop, currentViewportHeight);
        if (act) {
          event.preventDefault();
          event.stopPropagation();
          act("key");
        }
        return;
      }

      if (event.defaultPrevented || !feedHearsKeys(event.target)) return;

      // ⌘↵ opens the keyboard's element in a new tab, ⇧⌘↵ in a new window, as
      // ⌘-click and ⇧⌘-click do, the selection left as it is (SPEC_KEYBOARD.md;
      // SPEC_TABS.md, В82; decision of the user 02.12.2026).
      if (
        (commandPressed("open-in-new-tab", event) || commandPressed("open-in-new-window", event))
        && onOpenElementElsewhere && feedInteractionMode === "keyboard" && focusedSlug
      ) {
        const element = elementsBySlug.get(focusedSlug);
        if (!element) return;
        event.preventDefault();
        event.stopPropagation();
        onOpenElementElsewhere(element, openPlaceOf(event) === "window");
        return;
      }

      // ⌘↑, ⌘↓, Home and End are the feed's own: WebKit would carry the viewport over
      // places with no elements (SPEC_FEED_SCROLL_PERFORMANCE.md).
      const edge = feedEdgeOfKey(event);
      if (edge !== null && navigateAvailable(event.target)) {
        event.preventDefault();
        jumpToFeedEdge(edge);
        return;
      }

      if (event.metaKey || event.altKey || event.ctrlKey) {
        return;
      }

      if (event.key === "Escape") {
        const clear = clearSelectionAction(event.target);
        if (clear) {
          event.preventDefault();
          clear("key");
          return;
        }
        if (feedInteractionMode === "keyboard" && focusedSlug !== null) {
          event.preventDefault();
          setFocusedSlug(null);
          setFeedInteractionMode("pointer");
        }
        return;
      }

      const deleteSelection = commandById("delete-selection");
      if (selectedSlugs.size > 0 && deleteSelection.matches?.(event)) {
        event.preventDefault();
        event.stopPropagation();
        requestDeleteSelection();
        return;
      }

      if (event.key === "Enter") {
        if (selectedSlugs.size > 0) {
          const targetSlug = elementSlugFromKeyboardTarget(event.target);
          const keyboardSlug =
            feedInteractionMode === "keyboard" ? focusedSlug : null;
          const pointerSlug =
            feedInteractionMode === "pointer"
              ? targetSlug ?? (
                isPassiveGridKeyboardTarget(event.target, scrollNode ?? null)
                  ? focusedSlug
                  : null
              )
              : null;
          const selectionSlug = keyboardSlug ?? pointerSlug;
          if (
            !selectionSlug ||
            !isLiveSlug(
              layout.positions,
              elements,
              selectionSlug,
              renderReadyElementIds,
            )
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          toggleSelectedSlug(selectionSlug);
          setFocusedSlug(selectionSlug);
          return;
        }
        if (event.shiftKey) {
          if (feedInteractionMode !== "keyboard" || !focusedSlug || !elementsBySlug.has(focusedSlug)) return;
          event.preventDefault();
          toggleSelectedSlug(focusedSlug);
          return;
        }
        const open = openFocusedAction(event.target);
        if (!open) return;
        event.preventDefault();
        open("key");
        return;
      }

      if (!isGridArrowKey(event.key) || !navigateAvailable(event.target)) return;
      event.preventDefault();
      cancelFeedEdgeJump();
      blockedPointerPositionRef.current = lastPointerPositionRef.current;
      setFeedInteractionMode("keyboard");
      // A held arrow lifts nothing on its way; the element it stops on lifts
      // when the key comes up (SPEC_ELEMENT_STATES.md, С8.5).
      if (event.repeat) setArrowHeld(true);
      if (renderReadyElementIds.size === 0) return;

      if (!focusedSlug) {
        arrowWalkScrollRef.current = null;
        const firstSlug = firstVisibleSlug(
          layout.positions,
          elements,
          currentScrollTop,
          currentViewportHeight,
          renderReadyElementIds,
          gridTopInset,
        );
        if (firstSlug) {
          setFocusedSlug(firstSlug);
        }
        return;
      }

      const focusedPosition = findPositionForSlug(
        layout.positions,
        elements,
        focusedSlug,
      );
      const focusedElement = focusedPosition ? elements[focusedPosition.index] : null;
      // The focus is judged where the last step's scroll lands, not by a frame
      // of its way (SPEC_KEYBOARD.md, «Feed»).
      const walkViewportTop = focusedPosition
        ? arrowWalkViewportTop(arrowWalkScrollRef.current, focusedSlug, focusedPosition, currentScrollTop)
        : currentScrollTop;
      if (
        !focusedPosition ||
        !focusedElement ||
        !renderReadyElementIds.has(focusedElement.id) ||
        !isPositionVisibleInViewport(
          focusedPosition,
          walkViewportTop,
          currentViewportHeight,
          gridTopInset,
        )
      ) {
        arrowWalkScrollRef.current = null;
        const firstSlug = firstVisibleSlug(
          layout.positions,
          elements,
          currentScrollTop,
          currentViewportHeight,
          renderReadyElementIds,
          gridTopInset,
        );
        if (firstSlug) {
          setFocusedSlug(firstSlug);
        }
        return;
      }

      const stepBackSlug = horizontalStepBackSlug(
        horizontalStepRef.current,
        layout.positions,
        elements,
        focusedSlug,
        event.key,
        renderReadyElementIds,
      );
      const nextSlug = stepBackSlug ?? findLayoutNeighborSlug(
        layout.positions,
        elements,
        focusedSlug,
        event.key,
        renderReadyElementIds,
      );
      horizontalStepRef.current =
        stepBackSlug === null && nextSlug !== null && (event.key === "ArrowLeft" || event.key === "ArrowRight")
          ? { from: focusedSlug, to: nextSlug, direction: event.key, positions: layout.positions }
          : null;
      const nextPosition = nextSlug ? findPositionForSlug(layout.positions, elements, nextSlug) : null;
      if (nextSlug && nextPosition) {
        arrowWalkScrollRef.current = arrowWalkScroll(
          nextSlug,
          nextPosition,
          walkViewportTop,
          currentScrollTop,
          currentViewportHeight,
          gridTopInset,
          event.repeat,
        );
        setFocusedSlug(nextSlug);
      } else if (event.key === "ArrowLeft" && selectedSlugs.size === 0 && onKeyboardFocusLeave?.()) {
        // No element holds the focus while the sidebar does (М1). The mode stays
        // the keyboard's, so the element under a still pointer does not rise.
        arrowWalkScrollRef.current = null;
        sidebarReturnSlugRef.current = focusedSlug;
        setFocusedSlug(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [
    elements,
    elementsBySlug,
    cancelFeedEdgeJump,
    clearSelectionAction,
    elementMenuAction,
    feedHearsKeys,
    feedInteractionMode,
    focusedSlug,
    jumpToFeedEdge,
    keyboardNavigationDisabled,
    layout.positions,
    navigateAvailable,
    onKeyboardFocusLeave,
    onOpenElementElsewhere,
    openFocusedAction,
    renderReadyElementIds,
    requestDeleteSelection,
    selectedSlugs.size,
    scrollTop,
    toggleSelectedSlug,
    viewportHeight,
  ]);

  const activeHeavyPlaybackRef = useRef<ReadonlySet<string>>(new Set<string>());

  const activePlaybackSlugs = useMemo(() => {
    if (!tabVisible || renderReadyElementIds.size === 0 || viewportHeight <= 0) {
      return new Set<string>();
    }

    const autoplayViewportMarginPx = Math.round(
      viewportHeight * FEED_AUTOPLAY_VIEWPORT_MARGIN_RATIO,
    );
    const autoplayWindowTop = scrollTop - autoplayViewportMarginPx;
    const autoplayWindowBottom =
      scrollTop + viewportHeight + autoplayViewportMarginPx;
    const viewportBottom = scrollTop + viewportHeight;
    const viewportCenter = scrollTop + viewportHeight / 2;
    const active = new Set<string>();
    const heavyCandidates: HeavyPlaybackCandidate[] = [];

    for (const item of visibleItems) {
      const element = elements[item.index];
      if (!element) continue;
      if (!renderReadyElementIds.has(element.id)) continue;
      const playback = autoplayPlaybackOf(element);
      if (!playback) continue;

      const playbackSurface = computeFeedPlaybackSurfaceEnvelope(
        element,
        item.width,
        show,
        textParts,
      );
      if (!playbackSurface) continue;

      const surfaceTop = item.top + playbackSurface.topOffsetPx;
      const surfaceBottom = surfaceTop + playbackSurface.heightPx;
      const windowVisiblePx =
        Math.min(surfaceBottom, autoplayWindowBottom) -
        Math.max(surfaceTop, autoplayWindowTop);
      if (windowVisiblePx <= 0) continue;

      const viewportVisiblePx =
        Math.min(surfaceBottom, viewportBottom) -
        Math.max(surfaceTop, scrollTop);
      const safeSurfaceHeight = Math.max(playbackSurface.heightPx, 1);
      const windowVisibleFraction = windowVisiblePx / safeSurfaceHeight;
      if (windowVisibleFraction < FEED_AUTOPLAY_MIN_VISIBLE_FRACTION) continue;

      // Standard clips buffer through a size-capped blob, so any number of them
      // may play at once.
      if (playback.profile === "standard") {
        active.add(element.slug);
        continue;
      }

      // Heavy clips compete for the bounded heavy pool.
      heavyCandidates.push({
        slug: element.slug,
        inViewport: viewportVisiblePx > 0,
        viewportVisibleFraction: Math.max(viewportVisiblePx, 0) / safeSurfaceHeight,
        windowVisibleFraction,
        centerDistance: Math.abs(
          surfaceTop + playbackSurface.heightPx / 2 - viewportCenter,
        ),
        top: surfaceTop,
      });
    }

    for (const slug of selectActiveHeavyPlaybackSlugs(
      heavyCandidates,
      activeHeavyPlaybackRef.current,
    )) {
      active.add(slug);
    }

    return active;
  }, [
    elements,
    renderReadyElementIds,
    scrollTop,
    show,
    textParts,
    tabVisible,
    viewportHeight,
    visibleItems,
  ]);

  // Remember which heavy clips are currently active so the next arbitration
  // applies hysteresis against the committed set, not a fresh computation.
  useEffect(() => {
    const heavy = new Set<string>();
    for (const slug of activePlaybackSlugs) {
      const row = elementsBySlug.get(slug);
      if (row !== undefined && autoplayPlaybackOf(row)?.profile === "heavy") {
        heavy.add(slug);
      }
    }
    activeHeavyPlaybackRef.current = heavy;
  }, [activePlaybackSlugs, elementsBySlug]);

  useEffect(() => {
    if (!hasMoreElements || loadingMoreElements || !onLoadMoreElements) {
      return;
    }
    if (shouldPrefetchNextFeedPage({
      loadedItemCount: elements.length,
      maxVisibleIndex,
      visibleItemCount: visibleItems.length,
    })) {
      onLoadMoreElements();
    }
  }, [
    elements.length,
    hasMoreElements,
    loadingMoreElements,
    maxVisibleIndex,
    onLoadMoreElements,
    visibleItems.length,
  ]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      // The menu is asked for here, in the click's handler: the page's own
      // context menu never opens, on an element or off one.
      e.preventDefault();
      const el = (e.target as HTMLElement).closest("[data-element-slug]");
      if (!el) return;
      const slug = el.getAttribute("data-element-slug")!;
      const point = { x: e.clientX, y: e.clientY };
      setMenuHeldSlug(slug);
      // Right-clicking an element that is part of the selection addresses the whole
      // selection, the way Finder does. Right-clicking outside it stays a
      // single-element menu and leaves the selection alone.
      if (selectedSlugs.has(slug)) {
        elementPointMenuRef.current?.close();
        selectionPointMenuRef.current?.open(point);
        return;
      }
      const element = elementsBySlug.get(slug);
      if (element) elementPointMenuRef.current?.open(element, point);
    },
    [elementsBySlug, selectedSlugs],
  );

  const handleRequestDelete = useCallback((slug: string) => {
    onRequestDelete(slug);
  }, [onRequestDelete]);

  const closeDeleteSelection = useCallback(() => {
    setDeleteSelection((current) => current && { ...current, open: false });
  }, []);

  const handleSelectionDeleted = useCallback(() => {
    closeDeleteSelection();
    clearSelection();
  }, [clearSelection, closeDeleteSelection]);

  const openMergeDialog = useCallback(() => {
    if (selectedSlugs.size < 2) return;
    setMergeDialogOpen(true);
  }, [selectedSlugs.size]);

  const handleConfirmMerge = useCallback(
    async (orderedSlugs: string[]) => {
      await onMergeSelectedElements(orderedSlugs);
      clearSelection();
    },
    [clearSelection, onMergeSelectedElements],
  );

  const keyboardFocusedSlug = feedInteractionMode === "keyboard" ? focusedSlug : null;
  const keyboardFocusedElementId =
    keyboardFocusedSlug === null ? null : elementsBySlug.get(keyboardFocusedSlug)?.id ?? null;

  // Under the arrow keys the focused element answers at once (С4, С7.7). Back in
  // pointer mode the keyboard's answer holds until the pointer chooses an element,
  // or for the warm window, instead of blinking off on the first mouse move.
  useEffect(() => {
    const keyboard = feedInteractionMode === "keyboard";
    pointerDrivesElementHoverRef.current = !keyboard;
    clearKeyboardAnswerTimer();
    if (keyboard) {
      setHoveredElement(keyboardFocusedElementId);
      return;
    }
    const { chosen } = elementIntent.current();
    if (chosen !== null) {
      setHoveredElement(null);
      return;
    }
    keyboardAnswerTimerRef.current = window.setTimeout(() => {
      keyboardAnswerTimerRef.current = null;
      if (elementIntent.current().chosen === null) setHoveredElement(null);
    }, HOVER_INTENT.warmMs);
  }, [elementIntent, clearKeyboardAnswerTimer, feedInteractionMode, keyboardFocusedElementId]);


  useEffect(() => () => {
    clearKeyboardAnswerTimer();
    setHoveredElement(null);
  }, [clearKeyboardAnswerTimer]);

  // A new column count or collection moves every element under the pointer (С7.5).
  useEffect(() => {
    elementIntent.displace();
  }, [elementIntent, columnCount, columnWidth, routeKey]);

  // The sidebar describes and edits the whole selection (SPEC_ELEMENT_STATES.md, С6).
  useEffect(() => {
    setSelectedElements(selectedElements.map((element) => ({ id: element.id, slug: element.slug })));
  }, [selectedElements]);
  useEffect(() => () => setSelectedElements([]), []);
  const visualFocusActive = keyboardFocusedSlug !== null || pinnedActionMenuSlug !== null;

  const gridContext: GridContext = useMemo(
    () => ({
      vaultPath,
      thumbsRootPath: resolvedThumbsRootPath,
      gridTopInset,
      focusedSlug: keyboardFocusedSlug,
      arrowHeld,
      pinnedActionMenuSlug,
      menuHeldSlug,
      selectedSlugs,
      selectedElements,
      actionMenuRequest,
      selectionBatchMenuRequest,
      hoverEnabled: feedInteractionMode !== "keyboard" && selectedSlugs.size === 0,
      elementLift,
      onGridItemPointerMove: handleGridItemPointerMove,
      onKeyboardActionMenuOpenChange: handleKeyboardActionMenuOpenChange,
      onElementMenuOpenChange: handleElementMenuOpenChange,
      onClearSelection: clearSelection,
      onModifiedElementClick: handleModifiedElementClick,
      onElementClick: handleElementClick,
      tags,
      currentTag,
      onToggleTag,
      onCreateAndAssign,
      onLoadElementTags,
      onBatchSetTag,
      onCreateAndAssignBatch,
      onRequestDeleteSelection: requestDeleteSelection,
      onMergeSelectedElements: openMergeDialog,
      onRequestRename,
      onRequestDelete: handleRequestDelete,
    }),
    [
      vaultPath,
      resolvedThumbsRootPath,
      gridTopInset,
      keyboardFocusedSlug,
      arrowHeld,
      pinnedActionMenuSlug,
      menuHeldSlug,
      selectedSlugs,
      selectedElements,
      actionMenuRequest,
      selectionBatchMenuRequest,
      feedInteractionMode,
      elementLift,
      handleGridItemPointerMove,
      handleKeyboardActionMenuOpenChange,
      handleElementMenuOpenChange,
      clearSelection,
      handleModifiedElementClick,
      handleElementClick,
      tags,
      currentTag,
      onToggleTag,
      onCreateAndAssign,
      onLoadElementTags,
      onBatchSetTag,
      onCreateAndAssignBatch,
      requestDeleteSelection,
      openMergeDialog,
      onRequestRename,
      handleRequestDelete,
    ],
  );

  // The open collection marks its pill on every element, and a pill opens its
  // collection (С9).
  const elementCollections = useMemo<ElementCollectionsNavigation>(() => ({
    currentTag: currentTag ?? null,
    open: (tag: string, place: OpenPlace = "here") => {
      if (place !== "here" && onOpenRouteElsewhere) {
        onOpenRouteElsewhere(tabLocationPath({ kind: "collection", tag }), place === "window");
        return;
      }
      onNavigateCollection?.(tag);
    },
  }), [currentTag, onNavigateCollection, onOpenRouteElsewhere]);

  return (
    <FeedShowContext.Provider value={show}>
    <FeedTextPartsContext.Provider value={textParts}>
    <ElementColumnWidthContext.Provider value={columnWidth}>
    <ElementCollectionsContext.Provider value={elementCollections}>
    <div className="relative h-full">
    {/* An open right-click menu holds the pointer's answers like the element's
        own menus do (С7.8, useHoverIntent): the element under it drops its hover
        and its lift at once, though WebKit keeps `:hover` until the pointer
        moves. Its owners below report it (src/lib/openMenus.ts). */}
    <div
      ref={parentRef}
      onContextMenu={handleContextMenu}
      onPointerDownCapture={handleShiftPointerDown}
      onMouseDownCapture={handleShiftMouseDown}
      onClickCapture={handleMarqueeClick}
      onPointerDown={handleGridPointerDown}
      onPointerMove={(event) => {
        handleIntentPointerMove(event);
        handleGridPointerMove(event);
      }}
      // A menu going away from over a still pointer: WebKit names what is
      // under it now with this event alone, with no `pointermove` (С7.8).
      onPointerOver={handleIntentPointerMove}
      onPointerLeave={handleIntentPointerLeave}
      onPointerUp={finishMarqueeSelection}
      onPointerCancel={finishMarqueeSelection}
      className="relative h-full overflow-x-hidden overflow-y-auto pb-8"
      style={{
        paddingLeft: gridXInset,
        paddingRight: gridXInset,
        scrollbarGutter: "stable",
        transition: FEED_INSET_TRANSITION,
      }}
      data-grid-scroll
      data-feed-grid-interaction-mode={feedInteractionMode}
      data-feed-grid-focus-mode={visualFocusActive ? "true" : undefined}
    >
      <HoverIntentDragWatch intent={elementIntent} />
      {parentWidth > 0 && elements.length > 0 && (
        <VirtualMasonryLayout
          elements={elements}
          visibleItems={visibleItems}
          totalHeight={layout.totalHeight}
          priorityZones={priorityZones}
          liveElementIds={renderReadyElementIds}
          activePlaybackSlugs={activePlaybackSlugs}
          thumbVersions={thumbVersions}
          marqueeRect={marqueeRect}
          context={gridContext}
        />
      )}
      {parentWidth > 0 && showEmptyChannelPlaceholder && (
        <EmptyChannelPlaceholder viewportHeight={viewportHeight} />
      )}
      {parentWidth > 0 && showEmptyFeedPlaceholder && (
        <EmptyChannelPlaceholder
          viewportHeight={viewportHeight}
          text={EMPTY_FEED_PLACEHOLDER_TEXT}
        />
      )}
      {parentWidth > 0 && showEmptySpaceOnboarding && (
        <EmptySpaceOnboarding
          viewportHeight={viewportHeight}
          onInstallClipper={onInstallClipper!}
        />
      )}
      {parentWidth > 0 && heightDriftAuditBatch.length > 0 && (
        <MeasurementPass
          elements={heightDriftAuditBatch}
          columnWidth={deriveColumnWidth(parentWidth, layoutGap)}
          vaultPath={vaultPath}
          thumbsRootPath={resolvedThumbsRootPath}
          onMeasured={publishHeightDriftReport}
        />
      )}
    </div>

    {/* The selection's commands render in the secondary chrome row — the
        selection itself stays owned here, presentation moves. Without a host
        (unit renders) the row mounts in place. */}
    {!elementDragActive && (() => {
      const commands = (
        <GroupSelectionCommands
          selectedElements={selectedElements}
          tags={tags}
          currentTag={currentTag}
          onLoadElementTags={onLoadElementTags}
          onBatchSetTag={onBatchSetTag}
          onCreateAndAssignBatch={onCreateAndAssignBatch}
          onRequestDeleteSelection={requestDeleteSelection}
          onMergeSelectedElements={openMergeDialog}
          onClearSelection={clearSelection}
          movesWindow={Boolean(selectionCommandsHost)}
        />
      );
      return selectionCommandsHost
        ? createPortal(commands, selectionCommandsHost)
        : commands;
    })()}

    {/* The feed's one group delete window, one instance per request. */}
    {deleteSelection && (
      <DeleteSelectionWindow
        key={deleteSelection.request.sequence}
        open={deleteSelection.open}
        slugs={deleteSelection.request.slugs}
        vaultPath={vaultPath}
        thumbsRootPath={resolvedThumbsRootPath}
        onPrepare={onPrepareDeleteSelectedElements}
        onDelete={onDeleteSelectedElements}
        onClose={closeDeleteSelection}
        onDeleted={handleSelectionDeleted}
      />
    )}

    <MergeElementsDialog
      open={mergeDialogOpen}
      selectedElements={selectedElements}
      thumbsRootPath={resolvedThumbsRootPath}
      onOpenChange={setMergeDialogOpen}
      onConfirm={handleConfirmMerge}
    />
    <GroupSelectionPointMenuHost
      handleRef={selectionPointMenuRef}
      onOpenChange={setSelectionPointMenuOpen}
      selectedElements={selectedElements}
      tags={tags}
      currentTag={currentTag}
      onLoadElementTags={onLoadElementTags}
      onBatchSetTag={onBatchSetTag}
      onCreateAndAssignBatch={onCreateAndAssignBatch}
      onRequestDeleteSelection={requestDeleteSelection}
      onMergeSelectedElements={openMergeDialog}
      onClearSelection={clearSelection}
    />
    <ElementPointMenuHost
      handleRef={elementPointMenuRef}
      onOpenChange={setElementPointMenuOpen}
      vaultPath={vaultPath}
      tags={tags}
      currentTag={currentTag}
      onToggleTag={onToggleTag}
      onCreateAndAssign={onCreateAndAssign}
      onRequestRename={onRequestRename}
      onRequestDelete={onRequestDelete}
    />
    </div>
    </ElementCollectionsContext.Provider>
    </ElementColumnWidthContext.Provider>
    </FeedTextPartsContext.Provider>
    </FeedShowContext.Provider>
  );
}

/// The playback a row lets the feed autoplay, read once for the row object:
/// the feed asks it of the mounted items only. A map of every row with one,
/// made anew for each list, read all 7 000 rows on every page that arrived
/// (SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты», 26.11.2026).
const autoplayPlaybacks = new WeakMap<LightElement, NormalizedFeedPlaybackDescriptor | null>();

function autoplayPlaybackOf(row: LightElement): NormalizedFeedPlaybackDescriptor | null {
  // Most rows have no playback: nothing is asked of them.
  if (!row.feed_playback) return null;
  let playback = autoplayPlaybacks.get(row);
  if (playback === undefined) {
    playback = normalizeFeedPlayback(row.feed_playback);
    autoplayPlaybacks.set(row, playback);
  }
  return playback;
}

// ─── Virtualized JS path (the only layout path, SPEC_GRID.md) ───────────────

/// The layer the mounted elements stand in, beside the box that gives the
/// feed its height rather than inside it. A page that arrives makes the feed
/// taller: inside that box the elements had their box change height with it,
/// and WebKit laid every mounted element out again (their heights are in
/// percent), 4.3 ms with 61 elements mounted. A layer of no size inside the
/// box was still laid out again with its elements, 1.3–2.2 ms; beside it,
/// in the scroll area whose own size stays, 0.28 ms
/// (SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты», 26.11.2026).
/// It stands where that box starts: `top` is the box's margin, and its left
/// edge is where the feed's content starts (its static place), so it follows
/// the side insets as they move. The elements stand by their own offsets.
function feedItemsLayerStyle(topInset: number): CSSProperties {
  return { position: "absolute", top: topInset, width: 0, height: 0 };
}

function VirtualMasonryLayout({
  elements,
  visibleItems,
  totalHeight,
  priorityZones,
  liveElementIds,
  activePlaybackSlugs,
  thumbVersions,
  marqueeRect,
  context,
}: {
  elements: LightElement[];
  visibleItems: MasonryPosition[];
  totalHeight: number;
  priorityZones: readonly { start: number; end: number }[];
  liveElementIds: ReadonlySet<number>;
  activePlaybackSlugs: Set<string>;
  thumbVersions?: ReadonlyMap<string, number>;
  marqueeRect: LayoutRect | null;
  context: GridContext;
}) {
  return (
    <>
      <div style={feedItemsLayerStyle(context.gridTopInset)} data-grid-items-layer="">
      {visibleItems.map((item) => {
        const element = elements[item.index];
        if (!element) return null;
        const isLive = liveElementIds.has(element.id);
        return (
          <GridItem
            key={element.id}
            element={element}
            item={item}
            priority={priorityZones.some((zone) => item.top <= zone.end && item.bottom >= zone.start)}
            isCommitted={isLive}
            allowPlayback={activePlaybackSlugs.has(element.slug)}
            thumbVersion={thumbVersions?.get(element.slug) ?? 0}
            isFocused={
              element.slug === context.focusedSlug ||
              element.slug === context.pinnedActionMenuSlug
            }
            isSelected={context.selectedSlugs.has(element.slug)}
            context={context}
          />
        );
      })}
      </div>
      {/* The feed's height and the marquee. It stands over the elements'
          layer, and the pointer passes through it to them. */}
      <div
        className="pointer-events-none relative"
        style={{ height: totalHeight || 1, marginTop: context.gridTopInset }}
        data-grid-layout
      >
      {marqueeRect && (
        <div
          aria-hidden="true"
          data-feed-grid-marquee-selection=""
          style={{
            left: marqueeRect.left,
            top: marqueeRect.top,
            width: marqueeRect.width,
            height: marqueeRect.height,
          }}
        />
      )}
      </div>
    </>
  );
}

const GridItem = memo(function GridItem({
  element,
  item,
  priority,
  isCommitted,
  allowPlayback,
  thumbVersion,
  isFocused,
  isSelected,
  context,
}: {
  element: LightElement;
  item: MasonryPosition;
  priority: boolean;
  isCommitted: boolean;
  allowPlayback: boolean;
  thumbVersion: number;
  isFocused: boolean;
  isSelected: boolean;
  context: GridContext;
}) {
  const openMoreMenuRequestSequence =
    context.actionMenuRequest?.slug === element.slug
      ? context.actionMenuRequest.sequence
      : 0;
  const openSelectionBatchMenuRequestSequence =
    context.selectionBatchMenuRequest?.slug === element.slug
      ? context.selectionBatchMenuRequest.sequence
      : 0;
  const isPinnedActionMenuAnchor = element.slug === context.pinnedActionMenuSlug;

  // Stabilize the reference-identity props handed to the memoized FeedElement. A fresh
  // dragElements array or a fresh inline callback on every GridItem render defeats
  // FeedElement's memo, so any re-render of GridItem (focus change, gridContext
  // identity churn) would needlessly re-render the whole FeedElement subtree. These
  // deps are all stable during a pure scroll, so scrolling never re-renders FeedElement.
  // A hovered sidebar row lights the elements of its collection (SPEC_ELEMENT_STATES.md, С3).
  const litByCollection = useElementLitByCollection(element.id);
  // Hover answers only on the element a settling pointer reached, so a sweep
  // across the feed lifts nothing (SPEC_ELEMENT_STATES.md, С8.6).
  const hoverArmed = useElementRaised(context.elementLift, element.id);

  const dragElements = useMemo(
    () =>
      isSelected
        ? [
            element,
            ...context.selectedElements.filter((other) => other.slug !== element.slug),
          ]
        : [element],
    [element, isSelected, context.selectedElements],
  );
  const clearSelectionOnDragStart =
    !isSelected && context.selectedSlugs.size > 0
      ? context.onClearSelection
      : undefined;
  const handleKeyboardMoreMenuOpenChange = useCallback(
    (open: boolean) => {
      context.onKeyboardActionMenuOpenChange(element.slug, open);
    },
    [context.onKeyboardActionMenuOpenChange, element.slug],
  );

  // Fires for every menu of the element, opened by pointer or keyboard, unlike the
  // handler above which only covers the keyboard-driven overflow menu.
  const handleMenuOpenChange = useCallback(
    (open: boolean) => {
      context.onElementMenuOpenChange?.(element.slug, open);
    },
    [context.onElementMenuOpenChange, element.slug],
  );

  return (
    <div
      className="relative will-change-transform"
      style={{
        position: "absolute",
        width: item.width,
        // Enforce the measured layout envelope in the visible render path.
        // Without an explicit wrapper height, even a small post-measurement
        // drift (font wrapping, media readiness, browser rounding) lets the
        // element's natural height spill into the next masonry slot and appear
        // as vertical overlap. Heights are already ceil()'d during hidden
        // measurement, so clamping the wrapper here is the safer invariant.
        height: item.height,
        overflow: "visible",
        transform: `translate3d(${item.left}px, ${item.top}px, 0)`,
      }}
      data-feed-grid-item=""
      data-feed-grid-item-index={item.index}
      data-feed-grid-item-top={item.top}
      data-feed-grid-item-bottom={item.bottom}
      data-feed-grid-item-live={isCommitted ? "true" : "false"}
      data-feed-grid-item-focused={isCommitted && isFocused ? "true" : undefined}
      data-feed-grid-item-selected={isCommitted && isSelected ? "true" : undefined}
      data-feed-grid-item-collection-lit={isCommitted && litByCollection ? "true" : undefined}
      data-feed-grid-item-slug={element.slug}
      onPointerMove={(event) => {
        if (isCommitted) {
          context.onGridItemPointerMove(element.slug, event);
        }
      }}
    >
      <div className="relative h-full overflow-hidden" data-feed-grid-element-clip="">
        {isCommitted ? (
          <FeedElement
            element={element}
            vaultPath={context.vaultPath}
            thumbsRootPath={context.thumbsRootPath}
            thumbVersion={thumbVersion}
            priority={priority}
            allowPlayback={allowPlayback}
            openMoreMenuRequestSequence={openMoreMenuRequestSequence}
            hoverEnabled={context.hoverEnabled && !isPinnedActionMenuAnchor}
            menuHeld={element.slug === context.menuHeldSlug}
            hoverArmed={hoverArmed}
            menuBadge={isFocused}
            keyboardLift={isFocused && !isSelected && !context.arrowHeld}
            dragElements={dragElements}
            clearSelectionOnDragStart={clearSelectionOnDragStart}
            onKeyboardMoreMenuOpenChange={handleKeyboardMoreMenuOpenChange}
            onMenuOpenChange={handleMenuOpenChange}
            onModifiedClick={context.onModifiedElementClick}
            onClick={context.onElementClick}
            tags={context.tags}
            currentTag={context.currentTag}
            onToggleTag={context.onToggleTag}
            onCreateAndAssign={context.onCreateAndAssign}
            onRequestRename={context.onRequestRename}
            onRequestDelete={context.onRequestDelete}
          />
        ) : (
          <ElementSkeleton element={element} />
        )}
        {isCommitted &&
          context.selectedSlugs.size > 0 &&
          (element.slug === context.focusedSlug || openSelectionBatchMenuRequestSequence > 0) && (
          <GroupSelectionElementMenu
            selectedElements={context.selectedElements}
            tags={context.tags}
            currentTag={context.currentTag}
            openRequestSequence={openSelectionBatchMenuRequestSequence}
            onLoadElementTags={context.onLoadElementTags}
            onBatchSetTag={context.onBatchSetTag}
            onCreateAndAssignBatch={context.onCreateAndAssignBatch}
            onRequestDeleteSelection={context.onRequestDeleteSelection}
            onMergeSelectedElements={context.onMergeSelectedElements}
            onClearSelection={context.onClearSelection}
          />
        )}
      </div>
    </div>
  );
});

// ─── DOM measurement pass ──────────────────────────────────────────────────
//
// Renders MeasureFeedElements into a hidden off-screen container, reads each
// element's actual pixel height via getBoundingClientRect, and reports the
// results through `onMeasured`. The container is positioned off-screen
// (left: -99999px) so the browser still computes layout but the elements
// are never visible to the user.
//
// Measurement waits for fonts only. It must not wait for images: feed element
// media slots reserve deterministic aspect-ratio boxes and hidden image loads
// can take seconds or fail. Waiting for image load would turn layout readiness
// into media readiness and recreate the fast-scroll blank-viewport problem.

interface MeasurementPassProps {
  elements: LightElement[];
  columnWidth: number;
  vaultPath: string;
  thumbsRootPath?: string;
  onMeasured: (results: Array<{ id: number; height: number }>) => void;
}

function MeasurementPass({
  elements,
  columnWidth,
  vaultPath,
  thumbsRootPath,
  onMeasured,
}: MeasurementPassProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;

    const run = async () => {
      // 1. Wait for fonts to be ready — text widths depend on the interface
      //    font being loaded; the system font always is, a font file
      //    (Departure Mono) may still be on its way.
      if (typeof document !== "undefined" && document.fonts?.ready) {
        try {
          await document.fonts.ready;
        } catch {
          // fonts API failed — proceed anyway
        }
      }
      if (cancelled) return;

      // 2. Force a synchronous layout read. By now fonts are loaded and media
      //    boxes have deterministic aspect-ratio envelopes, so the heights we
      //    read here match what the real visible FeedElements will render.
      const results: Array<{ id: number; height: number }> = [];
      const children = container.children;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i] as HTMLElement | undefined;
        if (!child) continue;
        const idAttr = child.getAttribute("data-measure-id");
        if (idAttr === null) continue;
        const id = Number(idAttr);
        if (!Number.isFinite(id)) continue;
        // Ceil to the nearest integer pixel so the visible wrapper never
        // has a fractional height that the browser rounds down, which would
        // otherwise clip the last row of pixels of the rendered element.
        const rect = child.getBoundingClientRect();
        results.push({ id, height: Math.ceil(rect.height) });
      }
      if (!cancelled) onMeasured(results);
    };

    void run();
    return () => {
      cancelled = true;
    };
    // Deps intentionally covers the full measurement input: a new element
    // list or new columnWidth means we need to re-measure.
  }, [elements, columnWidth, onMeasured]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      style={{
        position: "fixed",
        left: "-99999px",
        top: 0,
        // Use the exact pixel-snapped columnWidth from the layout engine.
        // Measurement and visible render must share the same width or text
        // wrapping drifts and cached heights become invalid.
        width: Math.max(1, columnWidth),
        visibility: "hidden",
        pointerEvents: "none",
      }}
    >
      {elements.map((element) => (
        <div
          key={element.id}
          data-measure-id={element.id}
          style={{ width: Math.max(1, columnWidth) }}
        >
          <MeasureFeedElement
            element={element}
            vaultPath={vaultPath}
            thumbsRootPath={thumbsRootPath}
          />
        </div>
      ))}
    </div>
  );
}
